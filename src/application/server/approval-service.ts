import { type Access, type GrantLength, isGrantable, reads } from "../../domain/access.ts";
import {
  ApprovalQueue,
  type ApproveOptions,
  type Approver,
  type PendingApproval,
} from "../../domain/approval.ts";
import { type CommandKey, isGated } from "../../domain/argv/command-table.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import { ErrorCode, RejectedError } from "../../domain/errors.ts";
import type { Exposure, Hold } from "../../domain/exposure.ts";
import { certainlyNotRun, type JobOutcome, type RunReport, verdictOf } from "../../domain/job.ts";
import { EXPOSURE_MS } from "../../domain/limits.ts";
import { randomHex } from "../../shared/crypto.ts";
import { clip } from "../../shared/text.ts";
import { timestamp } from "../../shared/time.ts";
import type { JobDispatcher } from "../ports/agent-link.ts";
import type { ApprovalEnding, ApprovalNotifier } from "../ports/approval-notifier.ts";
import type { AuditTrail } from "../ports/audit.ts";
import type { Clock } from "../ports/clock.ts";
import type { ExposureCheck } from "../ports/exposure.ts";
import type { Logger } from "../ports/logger.ts";
import type { Consent } from "./consent.ts";
import { type CallerCredential, isAmong } from "./credentials.ts";
import { effectiveTimeout, type SettingsSource } from "./settings.ts";

/** A pending approval as shown to humans (CLI, admin socket, dashboard). */
export interface PendingView {
  readonly id: string;
  readonly argv: readonly string[];
  readonly place: string | null;
  /** What the person may allow beyond this one request, if anything. */
  readonly grant: GrantLength | null;
  /** What the caller had read from strangers by then. Left out when nobody could tell. */
  readonly read?: { readonly at: string | null; readonly hold: Hold | null };
  readonly requestedBy: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  /** Seconds left before the item expires. */
  readonly expiresIn: number;
}

export type RequestResult =
  | { status: "pending"; id: string }
  | { status: "refused"; outcome: JobOutcome }
  | { status: "full" };

export type ApprovalResult =
  /** orca ran (its exit code may still be non-zero). */
  | ({ status: "executed"; id: string; argv: readonly string[]; body: RunReport } & WiderWord)
  /** The connection dropped mid-run; orca may have run. */
  | ({ status: "unknown"; id: string; argv: readonly string[] } & WiderWord)
  /** Nothing ran. `kept` means the item is still pending and can be approved again. */
  | {
      status: "not_executed";
      id: string;
      argv?: readonly string[];
      error: ErrorCode;
      detail?: string;
      kept: boolean;
    };

interface WiderWord {
  /** Whether the token may go on without asking. Only there when that was offered and wanted. */
  granted?: boolean;
}

export type DenyResult =
  | { status: "denied"; id: string; argv: readonly string[] }
  | { status: "not_found"; id: string };

/** What a human-facing channel (CLI, dashboard) may do with pending requests. */
export interface ApprovalDesk {
  list(): PendingView[];
  approve(id: string, approver: Approver, options?: ApproveOptions): Promise<ApprovalResult>;
  deny(id: string, approver: Approver): DenyResult;
}

interface ApprovalServiceDeps {
  readonly now: Clock;
  readonly jobs: JobDispatcher;
  readonly settings: SettingsSource;
  readonly audit: AuditTrail;
  readonly logger: Logger;
  readonly notifier: ApprovalNotifier;
  readonly consent: Pick<Consent, "epoch" | "give" | "revision">;
  readonly exposure: ExposureCheck;
  /** Called whenever the list of pending items changed. */
  readonly changed: () => void;
}

/**
 * The approval gate: a request only creates a pending item; orca runs when a human approves it
 * through the local admin socket or the dashboard, at most once.
 */
export class ApprovalService implements ApprovalDesk {
  private readonly queue: ApprovalQueue;
  /** How often the token of a label was revoked or changed. */
  private readonly changes = new Map<string, number>();

  constructor(private readonly deps: ApprovalServiceDeps) {
    this.queue = new ApprovalQueue(
      deps.now,
      (argv) => `${isGated(validateArgv(argv).key) ? "rm" : "do"}-${randomHex(2)}`,
    );
  }

  get size(): number {
    return this.queue.size;
  }

  /**
   * Asks the agent to validate the argv (repo ids, real paths) without running it, then queues
   * it. When the agent cannot confirm, nothing is queued: ambiguity is a refusal.
   */
  async request(
    argv: readonly string[],
    caller: CallerCredential,
    requestedTimeoutS: number | null,
  ): Promise<RequestResult> {
    const { label: requestedBy } = caller;
    if (this.queue.fullFor(requestedBy)) return { status: "full" };
    const outcome = await this.deps.jobs.dispatch({
      mode: "check",
      argv,
      timeoutS: this.timeoutFor(requestedTimeoutS),
    });
    if (outcome.kind !== "checked") return { status: "refused", outcome };
    // After the check, which can take a while: the person should hear the latest.
    const { epoch } = this.deps.consent;
    const read = await this.deps.exposure.last();
    // Whoever has its name now did not ask for this.
    if (!isAmong(caller, this.deps.settings.current.tokens)) {
      const detail = "the token was revoked or changed";
      return {
        status: "refused",
        outcome: { kind: "rejected", code: ErrorCode.forbidden, detail },
      };
    }
    if (this.queue.fullFor(requestedBy)) return { status: "full" };
    const place = outcome.place ?? null;
    const grant = this.offer(caller.access, validateArgv(argv).key, read);
    const item = this.queue.add({
      argv,
      place,
      read,
      grant,
      epoch,
      requestedBy,
      requestedTimeoutS,
    });
    this.deps.changed();
    this.deps.notifier.waiting(item);
    return { status: "pending", id: item.id };
  }

  /** Runs the stored argv exactly once. Called only for a human. */
  async approve(
    id: string,
    approver: Approver,
    { grant = false }: ApproveOptions = {},
  ): Promise<ApprovalResult> {
    const waiting = this.queue.peek(id);
    if (waiting && !this.deps.jobs.connected) {
      // Nowhere to run it: keep the item so it can be approved once the agent is back.
      return notExecuted(waiting, { error: ErrorCode.orcaUnavailable }, true);
    }
    const item = this.queue.take(id);
    if (!item) {
      const error = ErrorCode.pendingNotFound;
      this.deps.audit.record("rejected", { approver, pending: clip(id, 16), error });
      return { status: "not_executed", id, error, kept: false };
    }
    this.deps.changed();

    const refusal = revalidate(item);
    if (refusal) {
      const failure = { error: refusal.code, detail: refusal.detail };
      this.deps.audit.record("denied", { ...describe(item), approver, ...failure });
      this.deps.notifier.ended(item, { kind: "refused", approver });
      return notExecuted(item, failure, false);
    }

    const revision = this.deps.consent.revision(item.requestedBy);
    const before = this.changes.get(item.requestedBy);
    const outcome = await this.deps.jobs.dispatch({
      mode: "run",
      argv: item.argv,
      timeoutS: this.timeoutFor(item.requestedTimeoutS),
      approval: { pending: item.id, approver, created: item.createdAt },
    });
    // Nobody should approve once more what a token asked for that is gone by now.
    const same = this.changes.get(item.requestedBy) === before;
    const kept = certainlyNotRun(outcome) && same && this.queue.restore(item);
    // Something that did not run is no reason to trust what comes next.
    const ran = outcome.kind === "ran" || outcome.kind === "timeout" || outcome.kind === "lost";
    const granted =
      grant && item.grant && !kept
        ? ran && (await this.allowMore(item, approver, revision))
        : undefined;
    if (kept) this.deps.changed();
    else this.deps.notifier.ended(item, endingOf(outcome, approver, granted));
    this.recordOutcome(item, approver, outcome);
    return toResult(item, outcome, kept, granted);
  }

  deny(id: string, approver: Approver): DenyResult {
    const item = this.queue.take(id);
    if (!item) return { status: "not_found", id };
    this.deps.audit.record("denied", { ...describe(item), approver });
    this.deps.logger.info(`deny ${item.id} by ${approver}`);
    this.deps.notifier.ended(item, { kind: "denied", approver });
    this.deps.changed();
    return { status: "denied", id, argv: item.argv };
  }

  /** Drops expired items (they are never executed). */
  sweep(): void {
    const expired = this.queue.removeExpired();
    for (const item of expired) {
      this.deps.audit.record("expired", describe(item));
      this.deps.logger.info(`expired ${item.id}`);
      this.deps.notifier.ended(item, { kind: "expired" });
    }
    if (expired.length > 0) this.deps.changed();
  }

  /** The token was revoked or changed: nobody should approve what it asked for. */
  dropFrom(requestedBy: string): void {
    this.changes.set(requestedBy, (this.changes.get(requestedBy) ?? 0) + 1);
    this.drop(this.queue.removeOf(requestedBy));
  }

  /** On shutdown: pending items live in memory only and are dropped, not executed. */
  dropAll(): void {
    this.drop(this.queue.clear());
  }

  private drop(items: readonly PendingApproval[]): void {
    if (items.length > 0) this.deps.changed();
    for (const item of items) {
      this.deps.audit.record("dropped", describe(item));
      this.deps.notifier.ended(item, { kind: "dropped" });
    }
  }

  list(): PendingView[] {
    const now = this.deps.now();
    return this.queue.list().map((item) => ({
      id: item.id,
      argv: item.argv,
      place: item.place,
      grant: item.grant,
      read: item.read && {
        at: item.read.at === null ? null : timestamp(item.read.at),
        hold: item.read.hold,
      },
      requestedBy: item.requestedBy,
      createdAt: timestamp(item.createdAt),
      expiresAt: timestamp(item.expiresAt),
      expiresIn: Math.ceil((item.expiresAt - now) / 1000),
    }));
  }

  /** Lets the token go on as the person was shown, unless that no longer holds. */
  private async allowMore(
    { requestedBy: label, read: known, grant: length, epoch }: PendingApproval,
    givenBy: Approver,
    revision: string,
  ): Promise<boolean> {
    if (!length || !known || epoch !== this.deps.consent.epoch) return false;
    return this.deps.consent.give({ label, givenBy, length, known }, revision);
  }

  /** What the second button may offer. It is only there when pressing it has an effect. */
  private offer(
    access: Access,
    command: CommandKey,
    read: Exposure | undefined,
  ): GrantLength | null {
    if (!isGrantable(command) || !read || read.hold) return null;
    // Without a relay nobody notices what the caller reads, so an hour is the most there is.
    if (access === "trusted" && this.deps.settings.current.relay) return "day";
    // A caller that is there for strangers' requests gets no hour while their text is fresh.
    const fresh = read.at !== null && this.deps.now() - read.at < EXPOSURE_MS;
    return fresh ? null : "hour";
  }

  private timeoutFor(requestedS: number | null): number {
    return effectiveTimeout(this.deps.settings.current.timeout, requestedS);
  }

  private recordOutcome(item: PendingApproval, approver: Approver, outcome: JobOutcome): void {
    const { report, failure } = verdictOf(outcome);
    this.deps.audit.record(outcome.kind === "rejected" ? "denied" : "approve", {
      ...describe(item),
      approver,
      outcome: outcome.kind,
      exit: report?.exit,
      ms: report?.ms,
      stdout: report?.stdout,
      error: report?.error ?? failure?.error,
      detail: failure?.detail,
    });
    this.deps.logger.info(`approve ${item.id} by ${approver}: ${outcome.kind}`);
  }
}

function describe(item: PendingApproval) {
  return { argv: item.argv, pending: item.id, tokenLabel: item.requestedBy };
}

/** The command table may have changed since the request; the agent re-checks paths as well. */
function revalidate(item: PendingApproval): RejectedError | undefined {
  try {
    const { key, flags } = validateArgv(item.argv);
    if (!reads(key, flags)) return undefined;
    return new RejectedError(ErrorCode.argumentNotAllowed, "not a command to approve");
  } catch (error) {
    if (error instanceof RejectedError) return error;
    throw error;
  }
}

function endingOf(outcome: JobOutcome, approver: Approver, granted?: boolean): ApprovalEnding {
  if (outcome.kind === "lost" || outcome.kind === "timeout") {
    return { kind: "unclear", approver, granted };
  }
  const { report } = verdictOf(outcome);
  if (!report) return { kind: "refused", approver };
  return { kind: report.ok ? "done" : "failed", approver, granted };
}

function notExecuted(
  item: PendingApproval,
  failure: { readonly error: ErrorCode; readonly detail?: string },
  kept: boolean,
): ApprovalResult {
  return { status: "not_executed", id: item.id, argv: item.argv, ...failure, kept };
}

function toResult(
  item: PendingApproval,
  outcome: JobOutcome,
  kept: boolean,
  granted?: boolean,
): ApprovalResult {
  const { id, argv } = item;
  if (outcome.kind === "lost") return { status: "unknown", id, argv, granted };
  const { report, failure } = verdictOf(outcome);
  return report
    ? { status: "executed", id, argv, body: report, granted }
    : notExecuted(item, failure, kept);
}
