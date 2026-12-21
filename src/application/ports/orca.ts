import type { JobResult } from "../../domain/job.ts";

export type OrcaOutcome = Extract<
  JobResult,
  { kind: "ran" | "timeout" | "unavailable" | "bad_request" }
>;

/** Runs orca exactly once with an already validated argv, never through a shell. */
export interface OrcaExecutor {
  run(argv: readonly string[], timeoutS: number): Promise<OrcaOutcome>;
}
