import { timestamp } from "../../shared/time.ts";
import type { AuditEntry, AuditEvent, AuditTrail } from "../ports/audit.ts";
import type { Clock } from "../ports/clock.ts";

const MAX_ITEMS = 50;
/** Polling noise that would push real activity out of the list. */
const HIDDEN: ReadonlySet<AuditEvent> = new Set(["health"]);

export interface Activity {
  readonly seq: number;
  readonly at: string;
  readonly event: AuditEvent;
  readonly argv: readonly string[] | null;
  /** Id of the approval request the event belongs to. */
  readonly pending: string | null;
  /** Token label or approver. */
  readonly actor: string | null;
  readonly tokenLabel: string | null;
  readonly outcome: string | null;
  readonly exit: number | null;
  readonly ms: number | null;
}

/** An audit trail that also remembers the latest events for the dashboard. */
export class ActivityFeed implements AuditTrail {
  private items: Activity[] = [];
  private seq = 0;

  constructor(
    private readonly next: AuditTrail,
    private readonly now: Clock,
    private readonly changed: () => void,
  ) {}

  record(event: AuditEvent, entry: AuditEntry = {}): void {
    this.next.record(event, entry);
    if (HIDDEN.has(event)) return;
    this.seq += 1;
    const item: Activity = {
      seq: this.seq,
      at: timestamp(this.now()),
      event,
      argv: entry.argv ?? null,
      pending: entry.pending ?? null,
      actor: entry.approver ?? entry.tokenLabel ?? null,
      tokenLabel: entry.tokenLabel ?? null,
      outcome: entry.detail ?? entry.error ?? entry.outcome ?? null,
      exit: entry.exit ?? null,
      ms: entry.ms === undefined ? null : Math.round(entry.ms),
    };
    this.items = [item, ...this.items].slice(0, MAX_ITEMS);
    this.changed();
  }

  /** Newest first. */
  recent(): readonly Activity[] {
    return this.items;
  }
}
