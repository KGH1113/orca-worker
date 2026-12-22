import { isGated } from "../../domain/argv/command-table.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import type { JobOutcome } from "../../domain/job.ts";
import type { JobDispatcher } from "../ports/agent-link.ts";
import type { ApprovalService, RequestResult } from "./approval-service.ts";
import { effectiveTimeout, type SettingsSource } from "./settings.ts";

export interface RunCommandRequest {
  readonly argv: readonly string[];
  readonly timeoutS: number | null;
  readonly requestedBy: string;
}

export type RunCommandResult = RequestResult | { status: "finished"; outcome: JobOutcome };

/** Runs an allowed command once, or queues it when it needs a human approval. */
export class RunCommand {
  constructor(
    private readonly deps: {
      readonly jobs: JobDispatcher;
      readonly approvals: Pick<ApprovalService, "request">;
      readonly settings: SettingsSource;
    },
  ) {}

  /** Throws RejectedError before anything is sent when the argv is not allowed. */
  async execute({ argv, timeoutS, requestedBy }: RunCommandRequest): Promise<RunCommandResult> {
    if (isGated(validateArgv(argv).key)) {
      return this.deps.approvals.request(argv, requestedBy, timeoutS);
    }
    const outcome = await this.deps.jobs.dispatch({
      mode: "run",
      argv,
      timeoutS: effectiveTimeout(this.deps.settings.current.timeout, timeoutS),
    });
    return { status: "finished", outcome };
  }
}
