import type { Approval } from "./approval.ts";
import { ErrorCode, type RejectCode } from "./errors.ts";

/** What one orca invocation produced. Doubles as the body of a 200 /run response. */
export interface RunReport {
  ok: boolean;
  exit: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  json_valid?: boolean;
  truncated?: boolean;
  error?: string;
}

/** `check` validates an argv against the agent's repo policy without running it. */
export type JobMode = "run" | "check";

export interface JobRequest {
  readonly mode: JobMode;
  readonly argv: readonly string[];
  readonly timeoutS: number;
  readonly approval?: Approval;
}

/** A job as the agent receives it. */
export interface Job extends JobRequest {
  readonly id: string;
  /** The job must not start after this time (epoch ms, server clock). */
  readonly acceptBy: number;
}

/** What the agent decided about a job. */
export type JobResult =
  | { kind: "ran" | "timeout" | "unavailable"; body: RunReport }
  | { kind: "rejected"; code: RejectCode; detail: string }
  | { kind: "bad_request"; detail: string }
  /** `place` names the repo and workspace for the person who has to decide. */
  | { kind: "checked"; place?: string }
  | { kind: "expired" | "busy" };

/**
 * How a dispatched job ended. Besides the agent's own results, the server can conclude:
 * - `not_sent`: no agent connected, or the frame could not be sent (orca did not run)
 * - `no_ack`:   the agent never acknowledged it; it refuses late jobs, so orca did not run
 * - `lost`:     the connection dropped or no result arrived after it started (may have run)
 */
export type JobOutcome = JobResult | { kind: "not_sent" | "no_ack" | "lost" };

/** An outcome reduced to what callers see: a report when orca was started, else an error. */
export type Verdict =
  | { readonly report: RunReport; readonly failure?: undefined }
  | {
      readonly report?: undefined;
      readonly failure: { readonly error: ErrorCode; readonly detail?: string };
    };

export function verdictOf(outcome: JobOutcome): Verdict {
  switch (outcome.kind) {
    case "ran":
      return { report: outcome.body };
    case "timeout":
      return { report: { ...outcome.body, ok: false, exit: null, error: ErrorCode.timeout } };
    case "unavailable":
      return { report: { ...outcome.body, ok: false, error: ErrorCode.orcaUnavailable } };
    case "rejected":
      return { failure: { error: outcome.code, detail: outcome.detail } };
    case "bad_request":
      return { failure: { error: ErrorCode.badRequest, detail: outcome.detail } };
    case "busy":
      return { failure: { error: ErrorCode.agentBusy } };
    case "not_sent":
    case "no_ack":
    case "expired":
      return { failure: { error: ErrorCode.orcaUnavailable } };
    case "lost":
    case "checked":
      return { failure: { error: ErrorCode.resultLost } };
  }
}

/** True when orca certainly did not run, so a consumed approval can be put back. */
export function certainlyNotRun(outcome: JobOutcome): boolean {
  return outcome.kind === "not_sent" || outcome.kind === "expired" || outcome.kind === "busy";
}
