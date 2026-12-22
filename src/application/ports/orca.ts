import type { JobResult, RunReport } from "../../domain/job.ts";

export type OrcaOutcome = Extract<
  JobResult,
  { kind: "ran" | "timeout" | "unavailable" | "bad_request" }
>;

export type TerminalLookup =
  /** `worktree` is `<repo id>::<path>`. */
  | { readonly kind: "found"; readonly worktree: string }
  /** Orca has no terminal with this handle, or cannot say where it is. */
  | { readonly kind: "unknown" }
  | { readonly kind: "unavailable"; readonly body: RunReport };

export interface OrcaExecutor {
  /** Runs orca exactly once with an already validated argv, never through a shell. */
  run(argv: readonly string[], timeoutS: number): Promise<OrcaOutcome>;
  /** Asks Orca which worktree a terminal belongs to. */
  findTerminal(handle: string): Promise<TerminalLookup>;
}
