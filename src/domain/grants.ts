import type { Approver } from "./approval.ts";
import { GRANT_TTL_S } from "./limits.ts";

/** A person's word that a token may act without asking until then. */
export interface Grant {
  readonly label: string;
  readonly givenBy: Approver;
  readonly givenAt: number;
  readonly expiresAt: number;
}

/** Kept in memory only, so a restart takes every grant back. */
export class Grants {
  private readonly items = new Map<string, Grant>();
  private readonly ends = new Map<string, number>();

  constructor(private readonly now: () => number) {}

  /** A second grant starts the time again. */
  give(label: string, givenBy: Approver): Grant {
    const givenAt = this.now();
    const grant = { label, givenBy, givenAt, expiresAt: givenAt + GRANT_TTL_S * 1000 };
    this.items.set(label, grant);
    return grant;
  }

  find(label: string): Grant | undefined {
    const grant = this.items.get(label);
    return grant && this.isLive(grant) ? grant : undefined;
  }

  holds(label: string): boolean {
    return this.find(label) !== undefined;
  }

  /** How often grants of this token were ended. Another number means: ended since. */
  revision(label: string): number {
    return this.ends.get(label) ?? 0;
  }

  /** False when there was nothing to end. */
  end(label: string): boolean {
    const held = this.holds(label);
    this.ends.set(label, this.revision(label) + 1);
    this.items.delete(label);
    return held;
  }

  list(): Grant[] {
    return [...this.items.values()].filter((grant) => this.isLive(grant));
  }

  removeExpired(): Grant[] {
    const expired = [...this.items.values()].filter((grant) => !this.isLive(grant));
    for (const { label } of expired) this.items.delete(label);
    return expired;
  }

  private isLive(grant: Grant): boolean {
    return this.now() < grant.expiresAt;
  }
}
