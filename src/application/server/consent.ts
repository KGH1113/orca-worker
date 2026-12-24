import type { Approver } from "../../domain/approval.ts";
import { Grants } from "../../domain/grants.ts";
import { EXPOSURE_MS } from "../../domain/limits.ts";
import { timestamp } from "../../shared/time.ts";
import type { AuditTrail } from "../ports/audit.ts";
import type { Clock } from "../ports/clock.ts";
import type { ExposureCheck } from "../ports/exposure.ts";
import type { Logger } from "../ports/logger.ts";

/** A running grant as shown to people. */
export interface GrantView {
  readonly label: string;
  readonly givenBy: Approver;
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

/** Remembers for which tokens a person said "go ahead for an hour". */
export class Consent implements GrantDesk {
  private readonly grants: Grants;

  constructor(private readonly deps: ConsentDeps) {
    this.grants = new Grants(deps.now);
  }

  /**
   * Whether this token may act right now without asking. The person allowed what the caller was
   * going to do on its own, not what a stranger has told it since: reading that ends the grant,
   * or a caller that was talked into something would only have to wait.
   */
  async covers(label: string): Promise<boolean> {
    const grant = this.grants.find(label);
    if (!grant) return false;
    const read = await this.deps.exposure.lastRead();
    if (read === undefined || this.grants.find(label) !== grant) return false;
    if (read === null) return true;
    if (read >= grant.givenAt) {
      this.grants.end(label);
      const detail = "read messages from others";
      this.deps.audit.record("grant_ended", { tokenLabel: label, detail });
      this.deps.logger.info(`grant_ended ${label}: ${detail}`);
      this.deps.changed();
      return false;
    }
    return this.deps.now() - read >= EXPOSURE_MS;
  }

  revision(label: string): number {
    return this.grants.revision(label);
  }

  /** Does nothing when the grants of this token were ended after `since`, a revision from before. */
  give(label: string, by: Approver, since = this.revision(label)): void {
    if (since !== this.revision(label)) return;
    this.grants.give(label, by);
    this.note("granted", label, by);
  }

  end(label: string, by: Approver): boolean {
    if (!this.grants.end(label)) return false;
    this.note("grant_ended", label, by);
    return true;
  }

  endAll(by: Approver): void {
    for (const { label } of this.grants.list()) this.end(label, by);
  }

  sweep(): void {
    if (this.grants.removeExpired().length > 0) this.deps.changed();
  }

  list(): GrantView[] {
    const now = this.deps.now();
    return this.grants.list().map(({ label, givenBy, expiresAt }) => ({
      label,
      givenBy,
      expiresAt: timestamp(expiresAt),
      expiresIn: Math.ceil((expiresAt - now) / 1000),
    }));
  }

  private note(event: "granted" | "grant_ended", tokenLabel: string, approver: Approver): void {
    this.deps.audit.record(event, { tokenLabel, approver });
    this.deps.logger.info(`${event} ${tokenLabel} by ${approver}`);
    this.deps.changed();
  }
}
