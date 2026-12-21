import type { Clock } from "../ports/clock.ts";

const LOGIN_WINDOW_MS = 300_000;
const MAX_FAILURES_PER_CLIENT = 5;
const MAX_FAILURES_TOTAL = 30;

/** Limits passphrase guessing per client and overall within a sliding window. */
export class LoginLimiter {
  private readonly failures = new Map<string, number[]>();
  private all: number[] = [];

  constructor(private readonly now: Clock) {}

  /** Seconds the client has to wait, or 0 when it may try now. */
  retryAfterS(client: string): number {
    this.prune();
    const mine = this.failures.get(client) ?? [];
    const blockedSince = [
      mine.length >= MAX_FAILURES_PER_CLIENT ? mine[0] : undefined,
      this.all.length >= MAX_FAILURES_TOTAL ? this.all[0] : undefined,
    ].filter((time): time is number => time !== undefined);
    if (blockedSince.length === 0) return 0;
    const until = Math.max(...blockedSince) + LOGIN_WINDOW_MS;
    return Math.max(1, Math.ceil((until - this.now()) / 1000));
  }

  recordFailure(client: string): void {
    const now = this.now();
    this.failures.set(client, [...(this.failures.get(client) ?? []), now]);
    this.all.push(now);
  }

  recordSuccess(client: string): void {
    this.failures.delete(client);
  }

  private prune(): void {
    const cutoff = this.now() - LOGIN_WINDOW_MS;
    this.all = this.all.filter((time) => time > cutoff);
    for (const [client, times] of this.failures) {
      const recent = times.filter((time) => time > cutoff);
      if (recent.length > 0) this.failures.set(client, recent);
      else this.failures.delete(client);
    }
  }
}
