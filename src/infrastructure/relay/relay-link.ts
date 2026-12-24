import type {
  ApprovalEnding,
  ApprovalNotifier,
} from "../../application/ports/approval-notifier.ts";
import type { Clock } from "../../application/ports/clock.ts";
import type { ExposureCheck } from "../../application/ports/exposure.ts";
import type { Logger } from "../../application/ports/logger.ts";
import type { ApprovalDesk } from "../../application/server/approval-service.ts";
import type { RelaySettings } from "../../application/server/settings.ts";
import { PENDING_ID_PATTERN, type PendingApproval } from "../../domain/approval.ts";
import { type Exposure, HOLDS, type Hold, NEVER_EXPOSED } from "../../domain/exposure.ts";
import { PENDING_TTL_S } from "../../domain/limits.ts";
import { errorKind } from "../../shared/failure.ts";
import { isRecord } from "../../shared/json.ts";
import { requestText } from "../notifications/request-text.ts";

export interface RelayTimings {
  readonly attemptMs: number;
  /** How long the relay may hold the question for decisions. */
  readonly pollWaitS: number;
  readonly exposureMs: number;
  /** Before each further attempt. The last one repeats while a waiting request lives. */
  readonly retryDelaysMs: readonly number[];
  /** Between questions that brought nothing new: the relay repeats decisions until they end. */
  readonly pollGapMs: number;
  /** Before an approved command that could not run yet is tried again. */
  readonly rerunMs: number;
}

const DEFAULTS: RelayTimings = {
  attemptMs: 10_000,
  pollWaitS: 25,
  exposureMs: 1_000,
  retryDelaysMs: [1_000, 3_000, 10_000, 30_000, 60_000],
  pollGapMs: 2_000,
  rerunMs: 3_000,
};

interface RelayLinkDeps {
  /** Read per request, so a reload applies to the next one. Null turns the relay off. */
  readonly settings: () => RelaySettings | null;
  readonly now: Clock;
  readonly logger: Logger;
  readonly timings?: Partial<RelayTimings>;
}

type Choice = "once" | "hour" | "deny";

/** An id alone is four hex digits and comes back; with its expiry it names one request. */
interface Name {
  readonly id: string;
  readonly expires_at: number;
}

interface Decision extends Name {
  readonly decision: Choice;
}

interface Ended extends Name {
  readonly outcome: ApprovalEnding["kind"];
  readonly by: string | null;
  /** Whether the token may go on, when the person wanted that. */
  readonly granted?: boolean;
}

interface Waiting {
  readonly item: PendingApproval;
  /** Aborted when the request has ended. */
  readonly over: AbortController;
  /** The delivery of the request itself, so that its ending never overtakes it. */
  posted: Promise<unknown>;
  decided: boolean;
}

type Answer =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reason: string; readonly retry: boolean };

/**
 * The server's side of the relay: the Discord bot that asks the owner in a DM and knows what the
 * caller has read. All requests go from here to the relay. A decision only counts for the very
 * request that is waiting here, once. Nothing it does throws, and its token is never logged.
 */
export class RelayLink implements ApprovalNotifier, ExposureCheck {
  private readonly timings: RelayTimings;
  private readonly waitingItems = new Map<string, Waiting>();
  /** Endings the relay may still ask about, until the request could not be decided anyway. */
  private readonly endings = new Map<string, Ended & { readonly forgetAt: number }>();
  private readonly reporting = new Set<string>();
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly halt = new AbortController();
  private desk: ApprovalDesk | undefined;
  private polling: AbortController | undefined;
  /** Whether the last question about what was read got an answer, so that an outage is logged once. */
  private tells = true;
  private stopping = false;

  constructor(private readonly deps: RelayLinkDeps) {
    this.timings = { ...DEFAULTS, ...deps.timings };
  }

  start(desk: ApprovalDesk): void {
    this.desk = desk;
    this.poll();
  }

  /** Stops asking for decisions and gives deliveries that are under way up to `ms` to finish. */
  async stop(ms = 3000): Promise<void> {
    this.stopping = true;
    this.polling?.abort();
    for (const { over } of this.waitingItems.values()) over.abort();
    const enough = Promise.withResolvers<void>();
    const timer = setTimeout(enough.resolve, ms);
    await Promise.race([Promise.all(this.tasks), enough.promise]);
    clearTimeout(timer);
    this.halt.abort();
  }

  waiting(item: PendingApproval): void {
    if (this.stopping || !this.deps.settings()) return;
    const entry: Waiting = {
      item,
      over: new AbortController(),
      posted: Promise.resolve(),
      decided: false,
    };
    this.waitingItems.set(nameOf(item.id, item.expiresAt), entry);
    entry.posted = this.run(this.announce(entry));
    this.poll();
  }

  ended(item: PendingApproval, ending: ApprovalEnding): void {
    const key = nameOf(item.id, item.expiresAt);
    const entry = this.waitingItems.get(key);
    this.waitingItems.delete(key);
    entry?.over.abort();
    // Nobody is left to decide about: the question that is open can go.
    if (this.waitingItems.size === 0) this.polling?.abort();
    if (!this.deps.settings()) return;

    const now = this.deps.now();
    for (const [old, { forgetAt }] of this.endings) {
      if (forgetAt <= now) this.endings.delete(old);
    }
    const body: Ended = {
      id: item.id,
      expires_at: item.expiresAt,
      outcome: ending.kind,
      by: "approver" in ending ? ending.approver : null,
      ...("granted" in ending && ending.granted !== undefined ? { granted: ending.granted } : {}),
    };
    this.endings.set(key, { ...body, forgetAt: now + PENDING_TTL_S * 1000 });
    this.report(body, entry?.posted);
  }

  async last(): Promise<Exposure | undefined> {
    const settings = this.deps.settings();
    // Without a relay there are no strangers' messages to read.
    if (!settings) return NEVER_EXPOSED;
    const answer = await this.send(settings, "/orca/exposure", {
      signal: AbortSignal.timeout(this.timings.exposureMs),
    });
    const body = answer.ok && isRecord(answer.body) ? answer.body : {};
    const { member_text_at: at, stopped_at: stoppedAt, hold } = body;
    if (isTimeOrNever(at) && isTimeOrNever(stoppedAt) && (hold === null || isHold(hold))) {
      this.tells = true;
      return { at, stoppedAt, hold };
    }
    if (this.tells) {
      const reason = answer.ok ? "unexpected answer" : answer.reason;
      this.deps.logger.warn(`relay: cannot tell what the caller has read: ${reason}`);
    }
    this.tells = false;
    return undefined;
  }

  /** Sends the request until the relay has it, gives it up, or the request is over. */
  private async announce({ item, over }: Waiting): Promise<void> {
    const delays = this.timings.retryDelaysMs;
    for (let tries = 0; !over.signal.aborted && this.deps.now() < item.expiresAt; tries += 1) {
      const settings = this.deps.settings();
      if (!settings) return;
      const answer = await this.post(settings, "/orca/approvals", payload(item));
      if (answer.ok) return;
      if (tries === 0 || !answer.retry) {
        this.deps.logger.warn(`relay: ${item.id} not delivered: ${answer.reason}`);
      }
      const delay = delays[Math.min(tries, delays.length - 1)];
      if (!answer.retry || delay === undefined) return;
      await pause(delay, over.signal);
    }
  }

  /** Tells the relay how a request ended, once at a time per request. */
  private report(body: Ended, after?: Promise<unknown>): void {
    const key = nameOf(body.id, body.expires_at);
    if (this.reporting.has(key)) return;
    this.reporting.add(key);
    const deliver = async () => {
      await after;
      for (let tries = 0; !this.halt.signal.aborted; tries += 1) {
        const settings = this.deps.settings();
        if (!settings) return;
        const answer = await this.post(settings, "/orca/approvals/ended", body);
        if (answer.ok) return;
        const delay = this.timings.retryDelaysMs[tries];
        if (!answer.retry || delay === undefined) {
          this.deps.logger.warn(`relay: end of ${body.id} not delivered: ${answer.reason}`);
          return;
        }
        await pause(delay, this.halt.signal);
      }
    };
    this.run(deliver().finally(() => this.reporting.delete(key)));
  }

  /** Long-polls for decisions for as long as a request is waiting, and not otherwise. */
  private poll(): void {
    if (this.polling || this.stopping || !this.desk || this.waitingItems.size === 0) return;
    const controller = new AbortController();
    this.polling = controller;
    const again = () => {
      this.polling = undefined;
      this.poll();
    };
    this.run(this.listen(controller.signal).finally(again));
  }

  private async listen(signal: AbortSignal): Promise<void> {
    const { pollWaitS, pollGapMs, attemptMs, retryDelaysMs } = this.timings;
    let failures = 0;
    while (!signal.aborted && this.waitingItems.size > 0) {
      const settings = this.deps.settings();
      if (!settings) {
        await pause(pollGapMs, signal);
        continue;
      }
      const askedAt = performance.now();
      const answer = await this.send(settings, `/orca/approvals/decisions?wait=${pollWaitS}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(pollWaitS * 1000 + attemptMs)]),
      });
      if (signal.aborted) return;
      const list = answer.ok && isRecord(answer.body) ? answer.body.decisions : undefined;
      if (!Array.isArray(list)) {
        if (failures === 0) {
          const reason = answer.ok ? "unexpected answer" : answer.reason;
          this.deps.logger.warn(`relay: no decisions: ${reason}`);
        }
        const delay = retryDelaysMs[Math.min(failures, retryDelaysMs.length - 1)];
        failures += 1;
        await pause(delay ?? pollGapMs, signal);
        continue;
      }
      failures = 0;
      const fresh = list.filter(isDecision).filter((decision) => this.take(decision));
      if (fresh.length === 0) await pause(pollGapMs - (performance.now() - askedAt), signal);
    }
  }

  /** Starts what a decision asks for, without waiting for it. True when something was started. */
  private take({ id, expires_at, decision }: Decision): boolean {
    const key = nameOf(id, expires_at);
    const entry = this.waitingItems.get(key);
    if (entry) {
      if (entry.decided) return false;
      entry.decided = true;
      this.run(this.carryOut(entry, decision));
      return true;
    }
    if (this.reporting.has(key)) return false;
    // Ended here already and the relay has not heard, or never a request of this process.
    const known = this.endings.get(key);
    if (known) {
      const { forgetAt: _, ...body } = known;
      this.report(body);
    } else {
      this.report({ id, expires_at, outcome: "dropped", by: null });
    }
    // Not news: should the relay repeat it anyway, that must not set the pace of the questions.
    return false;
  }

  private async carryOut({ item, over }: Waiting, decision: Choice): Promise<void> {
    const desk = this.desk as ApprovalDesk;
    try {
      if (decision === "deny") {
        desk.deny(item.id, "discord");
        return;
      }
      // The relay offers no such button. Whatever sent this, the person cannot have read it all.
      if (!requestText(item).complete) {
        this.deps.logger.warn(`relay: ${item.id} is not shown in full there and was not approved`);
        return;
      }
      // The person has decided: a computer that is away or busy only delays it.
      while (!over.signal.aborted && this.deps.now() < item.expiresAt) {
        const result = await desk.approve(item.id, "discord", { grant: decision === "hour" });
        if (result.status !== "not_executed" || !result.kept) return;
        await pause(this.timings.rerunMs, over.signal);
      }
    } catch (error) {
      this.deps.logger.warn(`relay: decision on ${item.id} failed: ${errorKind(error)}`);
    }
  }

  private post(settings: RelaySettings, path: string, body: object): Promise<Answer> {
    return this.send(settings, path, {
      method: "POST",
      body: JSON.stringify(body),
      signal: AbortSignal.any([this.halt.signal, AbortSignal.timeout(this.timings.attemptMs)]),
    });
  }

  /** A clear answer, or why there is none. A POST only counts with `ok: true`. */
  private async send(settings: RelaySettings, path: string, init: RequestInit): Promise<Answer> {
    try {
      const response = await fetch(settings.url + path, {
        ...init,
        headers: {
          authorization: `Bearer ${settings.token}`,
          "content-type": "application/json",
        },
        redirect: "error",
      });
      const { status } = response;
      if (status !== 200) {
        await response.body?.cancel();
        const retry = status >= 500 || status === 429;
        return { ok: false, reason: `HTTP ${status}`, retry };
      }
      const body: unknown = await response.json();
      if (init.method === "POST" && !(isRecord(body) && body.ok === true)) {
        return { ok: false, reason: "unexpected answer", retry: true };
      }
      return { ok: true, body };
    } catch (error) {
      // Only the kind: a message could repeat what was sent.
      return { ok: false, reason: errorKind(error), retry: true };
    }
  }

  /** Keeps track of work nobody waits for, and keeps its errors inside. */
  private run(task: Promise<unknown>): Promise<unknown> {
    const tracked = task.catch((error) => {
      this.deps.logger.warn(`relay: ${errorKind(error)}`);
    });
    this.tasks.add(tracked);
    tracked.then(() => this.tasks.delete(tracked));
    return tracked;
  }
}

/** What has to stay out of every log. */
export function relaySecrets(settings: RelaySettings | null): string[] {
  return settings ? [settings.token] : [];
}

function nameOf(id: string, expiresAt: number): string {
  return `${id}@${expiresAt}`;
}

function payload(item: PendingApproval): object {
  const { title, fields, complete } = requestText(item);
  return {
    id: item.id,
    requested_by: item.requestedBy,
    title,
    fields,
    expires_at: item.expiresAt,
    can_grant: item.grant !== null,
    ...(item.grant === "day" ? { grant_length: item.grant } : {}),
    complete,
  };
}

function isTimeOrNever(value: unknown): value is number | null {
  return value === null || Number.isSafeInteger(value);
}

function isHold(value: unknown): value is Hold {
  return HOLDS.includes(value as Hold);
}

function isDecision(value: unknown): value is Decision {
  if (!isRecord(value)) return false;
  const { id, expires_at, decision } = value;
  return (
    typeof id === "string" &&
    PENDING_ID_PATTERN.test(id) &&
    Number.isSafeInteger(expires_at) &&
    (decision === "once" || decision === "hour" || decision === "deny")
  );
}

/** Waits `ms`, or less when the signal fires. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
