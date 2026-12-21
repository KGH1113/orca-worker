import { randomUrlToken, secretsEqual } from "../../shared/crypto.ts";
import type { Clock } from "../ports/clock.ts";

const MAX_SESSIONS = 16;

export interface Session {
  readonly id: string;
  readonly csrf: string;
  readonly expiresAt: number;
}

/** Dashboard sessions: 256-bit ids, in memory only. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly now: Clock) {}

  create(ttlS: number): Session {
    const now = this.now();
    for (const session of this.sessions.values()) {
      if (now >= session.expiresAt) this.sessions.delete(session.id);
    }
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.expiresAt - b.expiresAt)[0];
      if (oldest) this.sessions.delete(oldest.id);
    }
    const session = {
      id: randomUrlToken(32),
      csrf: randomUrlToken(32),
      expiresAt: now + ttlS * 1000,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  /** Looks up a session id in constant time across all sessions. */
  find(id: string): Session | undefined {
    const now = this.now();
    let match: Session | undefined;
    for (const session of this.sessions.values()) {
      if (secretsEqual(session.id, id) && now < session.expiresAt) match = session;
    }
    return match;
  }

  delete(id: string): void {
    this.sessions.delete(id);
  }

  clear(): void {
    this.sessions.clear();
  }

  /** Live session ids and CSRF tokens, for log redaction. */
  secrets(): string[] {
    return [...this.sessions.values()].flatMap((session) => [session.id, session.csrf]);
  }
}
