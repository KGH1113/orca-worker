import type { GrantLength } from "../../domain/access.ts";
import type { Approver } from "../../domain/approval.ts";
import { type Exposure, isOutdated } from "../../domain/exposure.ts";
import { type Grant, Grants } from "../../domain/grants.ts";
import { timestamp } from "../../shared/time.ts";
import type { AuditTrail } from "../ports/audit.ts";
import type { Clock } from "../ports/clock.ts";
import type { ExposureCheck } from "../ports/exposure.ts";
import type { Logger } from "../ports/logger.ts";

/** A running grant as shown to people. */
export interface GrantView {
  readonly label: string;
  readonly givenBy: Approver;
  readonly length: GrantLength;
  readonly expiresAt: string;
  /** Seconds left. */
  readonly expiresIn: number;
}

/** What a human-facing channel may do with grants. */
export interface GrantDesk {
  list(): GrantView[];
  end(label: string, by: Approver): boolean;
}

interface ConsentDeps {
  readonly now: Clock;
  readonly exposure: ExposureCheck;
  readonly audit: AuditTrail;
  readonly logger: Logger;
  /** Called whenever the list of grants changed. */
  readonly changed: () => void;
}

/**
 * Remembers for which tokens a person said "go ahead". Their word covers a caller that has read
 * what they were told about, and nothing after that: a stranger's text ends it for good, or a
 * caller that was talked into something would only have to wait.
 */
export class Consent implements GrantDesk {
  private readonly grants: Grants;

  constructor(private readonly deps: ConsentDeps) {
    this.grants = new Grants(deps.now);
  }

  /** Whether this token may act right now without asking. */
  async covers(label: string): Promise<boolean> {
    const grant = this.grants.find(label);
    if (!grant) return false;
    const read = await this.deps.exposure.last();
    // Without an answer the grant waits. It may also have ended or been replaced in the meantime.
    if (!read || this.grants.find(label) !== grant) return false;
    return !this.lapses(grant, read);
  }

  /** Another one means that every word from before is void, for instance with another relay. */
  get epoch(): number {
    return this.grants.epoch;
  }

  revision(label: string): string {
    return this.grants.revision(label);
  }

  /**
   * False when the word came too late: grants of this token were ended after `revision` was
   * taken, or the caller has read more than the person was told.
   */
  async give(grant: Omit<Grant, "expiresAt">, revision: string): Promise<boolean> {
    const read = await this.deps.exposure.last();
    const { label, givenBy, length, known } = grant;
    if (!read || isOutdated(known, read) || revision !== this.revision(label)) return false;
    this.grants.give(grant);
    this.note("granted", label, givenBy, length);
    return true;
  }

  end(label: string, by: Approver): boolean {
    if (!this.grants.end(label)) return false;
    this.note("grant_ended", label, by);
    return true;
  }

  endAll(by: Approver): void {
    for (const { label } of this.grants.endAll()) this.note("grant_ended", label, by);
  }

  /** Ends grants that are over, also those of a caller that does not try to act again. */
  async sweep(): Promise<void> {
    if (this.grants.removeExpired().length > 0) this.deps.changed();
    if (this.grants.list().length === 0) return;
    const read = await this.deps.exposure.last();
    if (read) for (const grant of this.grants.list()) this.lapses(grant, read);
  }

  list(): GrantView[] {
    const now = this.deps.now();
    return this.grants.list().map(({ label, givenBy, length, expiresAt }) => ({
      label,
      givenBy,
      length,
      expiresAt: timestamp(expiresAt),
      expiresIn: Math.ceil((expiresAt - now) / 1000),
    }));
  }

  /** Ends the grant when the caller has read more than the person knew, or was stopped. */
  private lapses(grant: Grant, read: Exposure): boolean {
    if (!isOutdated(grant.known, read)) return false;
    this.grants.end(grant.label);
    const why = read.hold ?? (read.at === grant.known.at ? "stopped" : "reading");
    const reason = why === "stopped" ? "stopped" : "read messages from others";
    this.note("grant_ended", grant.label, undefined, reason);
    return true;
  }

  private note(
    event: "granted" | "grant_ended",
    tokenLabel: string,
    approver?: Approver,
    detail?: string,
  ): void {
    this.deps.audit.record(event, { tokenLabel, approver, detail });
    this.deps.logger.info(`${event} ${tokenLabel}${approver ? ` by ${approver}` : `: ${detail}`}`);
    this.deps.changed();
  }
}
