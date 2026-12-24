/**
 * The life of an approval request on screen: waiting, decided, ended. Pure functions; the store
 * feeds them the server's snapshots and answers.
 */
import type {
  Activity,
  ApprovalResult,
  DenyResult,
  PendingView,
  Snapshot,
} from "../../src/interfaces/dashboard/contract.ts";
import { explain, failureText, isUnclear } from "../lib/wording.ts";

export type Decision = "approve" | "deny";

export type Outcome =
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly output: string }
  /** It may have run: the agent or the server stopped answering. */
  | { readonly kind: "uncertain" }
  /** Approved, but nothing ran. */
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "denied" }
  | { readonly kind: "expired" }
  /** Ended in a way this page did not see. */
  | { readonly kind: "gone" };

export interface ApprovalRequest extends PendingView {
  /** When it expires on this machine's monotonic clock, so clock skew does not matter. */
  readonly deadline: number;
  readonly decision: { readonly kind: Decision; readonly at: number } | null;
  readonly outcome: Outcome | null;
  /** The last decision had no effect, so the request still waits. */
  readonly failedAttempt: Decision | null;
  /** It was to be allowed for a while, and only this one time counted. */
  readonly onlyOnce: boolean;
}

interface Ending {
  readonly decision: ApprovalRequest["decision"];
  readonly outcome: Outcome;
}
type Answer = ApprovalResult | DenyResult;

export function isWaiting({ decision, outcome }: ApprovalRequest): boolean {
  return !decision && !outcome;
}

/** Nothing about this ending needs the user's attention. */
export function isSettledWell({ outcome, onlyOnce }: ApprovalRequest): boolean {
  return !onlyOnce && ["done", "denied", "expired", "gone"].includes(outcome?.kind ?? "");
}

/**
 * Merges a snapshot into the requests on screen. New ones go last and ended ones keep their
 * place, so a button never moves under the pointer. Unchanged requests keep their identity.
 */
export function reconcile(
  shown: readonly ApprovalRequest[],
  { pending, activity }: Snapshot,
  now: number,
): readonly ApprovalRequest[] {
  const same = (a: PendingView, b: PendingView) => a.id === b.id && a.createdAt === b.createdAt;
  const current = shown.map((request) => {
    const kind = request.outcome?.kind;
    const unclear = kind === "uncertain" || kind === "gone";
    if (pending.some((item) => same(item, request))) {
      // The server still has it, so whatever was tried did not run.
      return unclear ? waitingAgain(request) : request;
    }
    if (isWaiting(request)) return { ...request, ...(endingOf(request, activity) ?? GONE) };
    // The log can learn more later, e.g. when an agent that lost its connection is back.
    const logged = unclear ? endingOf(request, activity) : undefined;
    return logged && logged.outcome.kind !== kind ? { ...request, ...logged } : request;
  });
  const arrived = pending
    .filter((item) => !shown.some((request) => same(item, request)))
    .map((item) => ({
      ...item,
      deadline: now + item.expiresIn * 1000,
      decision: null,
      outcome: null,
      failedAttempt: null,
      onlyOnce: false,
    }));
  const changed = arrived.length > 0 || current.some((request, i) => request !== shown[i]);
  return changed ? [...current, ...arrived] : shown;
}

export function decided(request: ApprovalRequest, kind: Decision, at: number): ApprovalRequest {
  return { ...request, decision: { kind, at }, failedAttempt: null };
}

/** Applies the server's answer to a decision, or null when none came. */
export function answered(
  request: ApprovalRequest,
  answer: Answer | null,
  activity: readonly Activity[],
): ApprovalRequest {
  const onlyOnce = answer !== null && "granted" in answer && answer.granted === false;
  const ended = (outcome: Outcome) => ({ ...request, outcome, onlyOnce });
  if (!answer) return request.decision?.kind === "deny" ? waitingAgain(request) : ended(UNCERTAIN);
  switch (answer.status) {
    case "executed": {
      const { ok, error, stdout, stderr } = answer.body;
      if (ok) return ended({ kind: "done" });
      if (error === "timeout") return ended(UNCERTAIN);
      return ended({
        kind: "failed",
        output: stderr || messageIn(stdout) || explain(error ?? stdout),
      });
    }
    case "unknown":
      return ended(UNCERTAIN);
    case "denied":
      return ended({ kind: "denied" });
    case "not_found":
      return { ...request, ...(endingOf(request, activity) ?? GONE) };
    case "not_executed":
      if (answer.kept) return waitingAgain(request);
      return answer.error === "not found or expired"
        ? { ...request, ...(endingOf(request, activity) ?? GONE) }
        : ended({ kind: "refused", reason: answer.detail ?? answer.error });
  }
}

const UNCERTAIN: Outcome = { kind: "uncertain" };
const GONE: Ending = { decision: null, outcome: { kind: "gone" } };

function waitingAgain(request: ApprovalRequest): ApprovalRequest {
  const failedAttempt = request.decision?.kind ?? null;
  return { ...request, decision: null, outcome: null, failedAttempt };
}

/** How the log says a request ended, for what this page did not decide or see to the end. */
function endingOf(request: ApprovalRequest, activity: readonly Activity[]): Ending | undefined {
  for (const { pending, event, exit, outcome, at } of activity) {
    if (pending !== request.id) continue;
    const by = (kind: Decision) =>
      request.decision?.kind === kind ? request.decision : { kind, at: Date.parse(at) };
    switch (event) {
      case "expired":
        return { decision: null, outcome: { kind: "expired" } };
      case "denied":
        return outcome
          ? { decision: by("approve"), outcome: { kind: "refused", reason: outcome } }
          : { decision: by("deny"), outcome: { kind: "denied" } };
      case "approve":
        return { decision: by("approve"), outcome: outcomeOf(exit, outcome) };
      case "late_result":
        if (exit !== null) return { decision: by("approve"), outcome: outcomeOf(exit, outcome) };
    }
  }
  return undefined;
}

function outcomeOf(exit: number | null, reason: string | null): Outcome {
  if (exit === 0) return { kind: "done" };
  if (exit !== null) return { kind: "failed", output: failureText(exit, reason) };
  return isUnclear(reason) ? UNCERTAIN : { kind: "refused", reason: reason ?? "" };
}

/** orca reports failures as `{"error":{"message":…}}` on stdout when asked for JSON. */
function messageIn(stdout: string): string | undefined {
  try {
    const message = JSON.parse(stdout)?.error?.message;
    return typeof message === "string" ? message : undefined;
  } catch {
    return undefined;
  }
}
