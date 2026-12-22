import type { Target } from "../../domain/argv/validate-argv.ts";
import type { JobResult, RunReport } from "../../domain/job.ts";

export type OrcaOutcome = Extract<
  JobResult,
  { kind: "ran" | "timeout" | "unavailable" | "bad_request" }
>;

export type Location =
  /** Each worktree is `<repo id>::<path>`; an agent can be open in more than one. */
  | { readonly kind: "found"; readonly worktrees: readonly string[] }
  /** Orca does not know it, or cannot say where it is. */
  | { readonly kind: "unknown" }
  | { readonly kind: "unavailable"; readonly body: RunReport };

export interface OrcaExecutor {
  /** Runs orca exactly once with an already validated argv, never through a shell. */
  run(argv: readonly string[], timeoutS: number): Promise<OrcaOutcome>;
  /** Asks Orca where a terminal or agent is. */
  locate(target: Target): Promise<Location>;
}
