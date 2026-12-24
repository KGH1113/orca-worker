import type { GrantLength } from "./access.ts";
import type { Approver } from "./approval.ts";
import type { Exposure } from "./exposure.ts";
import { GRANT_TTL_S } from "./limits.ts";

/** A person's word that a token may act without asking until then. */
export interface Grant {
  readonly label: string;
  readonly givenBy: Approver;
  readonly length: GrantLength;
  /** What the person was told the caller had read. Their word covers no more than that. */
  readonly known: Exposure;
  readonly expiresAt: number;
}

/** Kept in memory only, so a restart takes every grant back. */
export class Grants {
  private readonly items = new Map<string, Grant>();
  private readonly ends = new Map<string, number>();
  private ended = 0;

  constructor(private readonly now: () => number) {}

  /** A second grant starts the time again. */
  give(grant: Omit<Grant, "expiresAt">): Grant {
    const given = { ...grant, expiresAt: this.now() + GRANT_TTL_S[grant.length] * 1000 };
    this.items.set(grant.label, given);
    return given;
  }

  find(label: string): Grant | undefined {
    const grant = this.items.get(label);
    return grant && this.isLive(grant) ? grant : undefined;
  }

  /** Changes whenever all grants are ended at once. */
  get epoch(): number {
    return this.ended;
  }

  /** Changes whenever grants of this token are ended, whether it held one or not. */
  revision(label: string): string {
    return `${this.ended}.${this.ends.get(label) ?? 0}`;
  }

  /** False when there was nothing to end. */
  end(label: string): boolean {
    const held = this.find(label) !== undefined;
    this.ends.set(label, (this.ends.get(label) ?? 0) + 1);
    this.items.delete(label);
    return held;
  }

  /** Ends every grant and every one that is about to be given. */
  endAll(): Grant[] {
    const ended = this.list();
    this.ended += 1;
    this.items.clear();
    return ended;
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
