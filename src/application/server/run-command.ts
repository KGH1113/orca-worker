import { isGated } from "../../domain/argv/command-table.ts";
import { HELP, helpText } from "../../domain/argv/help.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import { checkWait, neededTimeS } from "../../domain/argv/waiting.ts";
import type { JobOutcome } from "../../domain/job.ts";
import type { JobDispatcher } from "../ports/agent-link.ts";
import type { ApprovalService, RequestResult } from "./approval-service.ts";
import { effectiveTimeout, type SettingsSource } from "./settings.ts";

export interface RunCommandRequest {
  readonly argv: readonly string[];
  readonly timeoutS: number | null;
  readonly requestedBy: string;
}

export type RunCommandResult =
  | RequestResult
  | { status: "finished"; outcome: JobOutcome }
  /** The server knew the answer itself. */
  | { status: "answered"; text: string };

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
    const { timeout } = this.deps.settings.current;
    if (argv[0] === HELP) return { status: "answered", text: helpText(argv.slice(1), timeout) };
    const command = validateArgv(argv);
    if (isGated(command.key)) {
      return this.deps.approvals.request(argv, requestedBy, timeoutS);
    }
    const limitS = effectiveTimeout(timeout, timeoutS, neededTimeS(command));
    checkWait(command, limitS);
    const outcome = await this.deps.jobs.dispatch({ mode: "run", argv, timeoutS: limitS });
    return { status: "finished", outcome };
  }
}
