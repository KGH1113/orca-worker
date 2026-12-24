import type {
  ApprovalEnding,
  ApprovalNotifier,
} from "../../application/ports/approval-notifier.ts";
import type { Clock } from "../../application/ports/clock.ts";
import type { Logger } from "../../application/ports/logger.ts";
import type { NotifySettings } from "../../application/server/settings.ts";
import type { PendingApproval } from "../../domain/approval.ts";
import { errorKind } from "../../shared/failure.ts";
import { isRecord } from "../../shared/json.ts";
import { sleep } from "../../shared/time.ts";
import { endedMessage, testMessage, type WebhookMessage, waitingMessage } from "./messages.ts";

const ATTEMPT_TIMEOUT_MS = 10_000;
/** Before the second and third attempt, unless Discord says how long to wait. */
const RETRY_DELAYS_MS = [1_000, 5_000];
const MAX_RETRY_AFTER_MS = 30_000;
/** Requests that come in together ring the phone once. */
const MENTION_INTERVAL_MS = 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface SentMessage {
  readonly webhookUrl: string;
  readonly id: string;
}

type Attempt =
  | { readonly ok: true; readonly body: unknown }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly retry: boolean;
      readonly afterMs?: number;
    };

interface NotifierDeps {
  /** Read per request, so a reload applies to the next one. Null turns notices off. */
  readonly settings: () => NotifySettings | null;
  readonly now: Clock;
  readonly logger: Logger;
  readonly fetch?: Fetch;
  readonly retryDelaysMs?: readonly number[];
}

/**
 * Posts one message per request to a Discord webhook and edits it when the request ends. A
 * webhook can only write, so nothing can be approved from Discord. Deliveries run on their own:
 * no caller waits for them, and a failed one leaves a line in the log.
 */
export class DiscordNotifier implements ApprovalNotifier {
  private readonly messages = new WeakMap<PendingApproval, Promise<SentMessage | null>>();
  private readonly deliveries = new Set<Promise<unknown>>();
  private lastMentionAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: NotifierDeps) {}

  waiting(item: PendingApproval): void {
    const settings = this.deps.settings();
    if (!settings) return;
    const message = waitingMessage(item, settings, this.mention(settings));
    this.messages.set(item, this.track(this.post(settings.webhookUrl, message)));
  }

  ended(item: PendingApproval, ending: ApprovalEnding): void {
    const message = endedMessage(item, ending, this.deps.now());
    const sent = this.messages.get(item);
    if (sent) this.track(sent.then((target) => target && this.edit(target, message)));
  }

  /** Posts and edits a message, the two things the webhook is needed for. */
  async test(settings: NotifySettings): Promise<boolean> {
    const sent = await this.post(settings.webhookUrl, testMessage("sent", settings.mentionUserId));
    return sent !== null && (await this.edit(sent, testMessage("edited", null)));
  }

  /** Gives deliveries that are under way up to `ms` to finish. */
  async settle(ms: number): Promise<void> {
    const enough = Promise.withResolvers<void>();
    const timer = setTimeout(enough.resolve, ms);
    await Promise.race([Promise.all(this.deliveries), enough.promise]);
    clearTimeout(timer);
  }

  private mention({ mentionUserId }: NotifySettings): string | null {
    const now = this.deps.now();
    if (now - this.lastMentionAt < MENTION_INTERVAL_MS) return null;
    this.lastMentionAt = now;
    return mentionUserId;
  }

  private async post(webhookUrl: string, message: WebhookMessage): Promise<SentMessage | null> {
    // With `wait` Discord answers with the message, whose id is needed to edit it.
    const body = await this.deliver("POST", `${webhookUrl}?wait=true`, message);
    if (body === null) return null;
    const id = isRecord(body) ? body.id : undefined;
    if (typeof id === "string" && /^\d{1,20}$/.test(id)) return { webhookUrl, id };
    this.deps.logger.warn("approval notice: Discord did not say which message it posted");
    return null;
  }

  private async edit({ webhookUrl, id }: SentMessage, message: WebhookMessage): Promise<boolean> {
    return (await this.deliver("PATCH", `${webhookUrl}/messages/${id}`, message)) !== null;
  }

  /** Discord's answer, or null when it did not take the message after a few attempts. */
  private async deliver(method: string, url: string, message: WebhookMessage): Promise<unknown> {
    const delays = this.deps.retryDelaysMs ?? RETRY_DELAYS_MS;
    for (let tries = 0; ; tries += 1) {
      const attempt = await this.attempt(method, url, message);
      if (attempt.ok) return attempt.body;
      const delay = delays[tries];
      if (!attempt.retry || delay === undefined) {
        this.deps.logger.warn(`approval notice not delivered: ${attempt.reason}`);
        return null;
      }
      await sleep(attempt.afterMs ?? delay);
    }
  }

  private async attempt(method: string, url: string, message: WebhookMessage): Promise<Attempt> {
    const send = this.deps.fetch ?? fetch;
    try {
      const response = await send(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message),
        redirect: "error",
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      if (response.ok) return { ok: true, body: await response.json() };
      await response.body?.cancel();
      const { status } = response;
      const reason = `HTTP ${status}`;
      if (status === 429) return { ok: false, reason, retry: true, afterMs: retryAfter(response) };
      // Any other 4xx stays: the webhook was deleted or the message is not acceptable.
      return { ok: false, reason, retry: status >= 500 };
    } catch (error) {
      // Only the kind: the message of a fetch error can contain the URL, which is a secret.
      return { ok: false, reason: errorKind(error), retry: true };
    }
  }

  private track<T>(delivery: Promise<T>): Promise<T> {
    this.deliveries.add(delivery);
    const forget = () => this.deliveries.delete(delivery);
    delivery.then(forget, forget);
    return delivery;
  }
}

/** What has to stay out of every log: the URL, and the token in it on its own. */
export function webhookSecrets(settings: NotifySettings | null): string[] {
  if (!settings) return [];
  const { webhookUrl } = settings;
  return [webhookUrl, webhookUrl.slice(webhookUrl.lastIndexOf("/") + 1)];
}

function retryAfter(response: Response): number | undefined {
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  return seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS) : undefined;
}
