import { Mutex } from "../../shared/concurrency.ts";
import type { Clock } from "../ports/clock.ts";
import type { PassphraseVerifier } from "../ports/passphrase.ts";
import { LoginLimiter } from "./login-limiter.ts";
import { type Session, SessionStore } from "./session-store.ts";
import type { SettingsSource } from "./settings.ts";

export type LoginResult =
  | { status: "ok"; session: Session; ttlS: number }
  | { status: "wrong" }
  | { status: "limited"; retryAfterS: number };

/** Who may use the dashboard: a passphrase login creates a session, unrelated to worker tokens. */
export class DashboardAccess {
  private readonly sessions: SessionStore;
  private readonly limiter: LoginLimiter;
  /** Serializes "check limit → verify → record" so guesses cannot run in parallel. */
  private readonly loginLock = new Mutex();

  constructor(
    private readonly deps: {
      readonly now: Clock;
      readonly settings: SettingsSource;
      readonly passphrases: PassphraseVerifier;
    },
  ) {
    this.sessions = new SessionStore(deps.now);
    this.limiter = new LoginLimiter(deps.now);
  }

  /** Without a passphrase hash the dashboard is off entirely. */
  get enabled(): boolean {
    return this.deps.settings.current.dashboard.passphraseHash !== "";
  }

  login(passphrase: string, client: string): Promise<LoginResult> {
    return this.loginLock.run(async () => {
      const retryAfterS = this.limiter.retryAfterS(client);
      if (retryAfterS > 0) return { status: "limited", retryAfterS };
      const { passphraseHash, sessionTtlS } = this.deps.settings.current.dashboard;
      if (!passphraseHash || !(await this.deps.passphrases.verify(passphrase, passphraseHash))) {
        this.limiter.recordFailure(client);
        return { status: "wrong" };
      }
      this.limiter.recordSuccess(client);
      return { status: "ok", session: this.sessions.create(sessionTtlS), ttlS: sessionTtlS };
    });
  }

  find(sessionId: string): Session | undefined {
    return this.enabled ? this.sessions.find(sessionId) : undefined;
  }

  logout(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** Ends every session, e.g. after the passphrase changed. */
  revokeAll(): void {
    this.sessions.clear();
  }

  /** Live session ids and CSRF tokens, for log redaction. */
  secrets(): string[] {
    return this.sessions.secrets();
  }
}
