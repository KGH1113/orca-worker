import { isGrantable, reads } from "../../domain/access.ts";
import {
  ApprovalQueue,
  type ApproveOptions,
  type Approver,
  type PendingApproval,
} from "../../domain/approval.ts";
import { isGated } from "../../domain/argv/command-table.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import { ErrorCode, RejectedError } from "../../domain/errors.ts";
import { certainlyNotRun, type JobOutcome, type RunReport, verdictOf } from "../../domain/job.ts";
import { randomHex } from "../../shared/crypto.ts";
import { clip } from "../../shared/text.ts";
import { timestamp } from "../../shared/time.ts";
import type { JobDispatcher } from "../ports/agent-link.ts";
import type { ApprovalEnding, ApprovalNotifier } from "../ports/approval-notifier.ts";
import type { AuditTrail } from "../ports/audit.ts";
import type { Clock } from "../ports/clock.ts";
import type { Logger } from "../ports/logger.ts";
import type { Consent } from "./consent.ts";
import { effectiveTimeout, type SettingsSource } from "./settings.ts";

/** A pending approval as shown to humans (CLI, admin socket, dashboard). */
export interface PendingView {
  readonly id: string;
  readonly argv: readonly string[];
  readonly place: string | null;
  /** Whether the person may also allow this token to act for an hour. */
  readonly grantable: boolean;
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
  | { status: "executed"; id: string; argv: readonly string[]; body: RunReport }
  /** The connection dropped mid-run; orca may have run. */
  | { status: "unknown"; id: string; argv: readonly string[] }
  /** Nothing ran. `kept` means the item is still pending and can be approved again. */
  | {
      status: "not_executed";
      id: string;
      argv?: readonly string[];
      error: ErrorCode;
      detail?: string;
      kept: boolean;
    };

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
  readonly consent: Pick<Consent, "give" | "revision">;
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
    requestedBy: string,
    requestedTimeoutS: number | null,
  ): Promise<RequestResult> {
    if (this.queue.fullFor(requestedBy)) return { status: "full" };
    const before = this.changes.get(requestedBy);
    const outcome = await this.deps.jobs.dispatch({
      mode: "check",
      argv,
      timeoutS: this.timeoutFor(requestedTimeoutS),
    });
    if (outcome.kind !== "checked") return { status: "refused", outcome };
    if (this.changes.get(requestedBy) !== before) {
      const detail = "the token was revoked or changed";
      return {
        status: "refused",
        outcome: { kind: "rejected", code: ErrorCode.forbidden, detail },
      };
    }
    if (this.queue.fullFor(requestedBy)) return { status: "full" };
    const place = outcome.place ?? null;
    const item = this.queue.add({ argv, place, requestedBy, requestedTimeoutS });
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
    // A request that did not run yet, or turned out to be forbidden, is no reason to trust the next.
    const refused = outcome.kind === "rejected" || outcome.kind === "bad_request";
    if (grant && !kept && !refused && isGrantable(validateArgv(item.argv).key)) {
      // It may have been taken back, or the token replaced, while the command was running.
      this.deps.consent.give(item.requestedBy, approver, revision);
    }
    if (kept) this.deps.changed();
    else this.deps.notifier.ended(item, endingOf(outcome, approver));
    this.recordOutcome(item, approver, outcome);
    return toResult(item, outcome, kept);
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
      grantable: isGrantable(validateArgv(item.argv).key),
      requestedBy: item.requestedBy,
      createdAt: timestamp(item.createdAt),
      expiresAt: timestamp(item.expiresAt),
      expiresIn: Math.ceil((item.expiresAt - now) / 1000),
    }));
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

function endingOf(outcome: JobOutcome, approver: Approver): ApprovalEnding {
  if (outcome.kind === "lost" || outcome.kind === "timeout") return { kind: "unclear", approver };
  const { report } = verdictOf(outcome);
  if (!report) return { kind: "refused", approver };
  return { kind: report.ok ? "done" : "failed", approver };
}

function notExecuted(
  item: PendingApproval,
  failure: { readonly error: ErrorCode; readonly detail?: string },
  kept: boolean,
): ApprovalResult {
  return { status: "not_executed", id: item.id, argv: item.argv, ...failure, kept };
}

function toResult(item: PendingApproval, outcome: JobOutcome, kept: boolean): ApprovalResult {
  if (outcome.kind === "lost") return { status: "unknown", id: item.id, argv: item.argv };
  const { report, failure } = verdictOf(outcome);
  return report
    ? { status: "executed", id: item.id, argv: item.argv, body: report }
    : notExecuted(item, failure, kept);
}
