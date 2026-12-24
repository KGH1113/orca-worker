import { isGrantable, reads } from "../../domain/access.ts";
import { isGated } from "../../domain/argv/command-table.ts";
import { HELP, helpText } from "../../domain/argv/help.ts";
import { type ValidCommand, validateArgv } from "../../domain/argv/validate-argv.ts";
import { checkWait, neededTimeS } from "../../domain/argv/waiting.ts";
import { ErrorCode, RejectedError } from "../../domain/errors.ts";
import type { JobOutcome } from "../../domain/job.ts";
import type { JobDispatcher } from "../ports/agent-link.ts";
import type { ApprovalService, RequestResult } from "./approval-service.ts";
import type { Consent } from "./consent.ts";
import type { CallerCredential } from "./credentials.ts";
import { effectiveTimeout, type SettingsSource } from "./settings.ts";

export interface RunCommandRequest {
  readonly argv: readonly string[];
  readonly timeoutS: number | null;
  readonly caller: CallerCredential;
}

export type RunCommandResult =
  | RequestResult
  | { status: "finished"; outcome: JobOutcome }
  /** The server knew the answer itself. */
  | { status: "answered"; text: string };

/** Runs an allowed command once, or queues it when a person has to decide about it. */
export class RunCommand {
  constructor(
    private readonly deps: {
      readonly jobs: JobDispatcher;
      readonly approvals: Pick<ApprovalService, "request">;
      readonly consent: Pick<Consent, "covers">;
      readonly settings: SettingsSource;
    },
  ) {}

  /** Throws RejectedError before anything is sent when the argv is not allowed. */
  async execute(request: RunCommandRequest): Promise<RunCommandResult> {
    const { argv, timeoutS, caller } = request;
    const { timeout, relay } = this.deps.settings.current;
    if (argv[0] === HELP) {
      const limits = { ...timeout, watched: relay !== null };
      return { status: "answered", text: helpText(argv.slice(1), limits, caller.access) };
    }
    const command = validateArgv(argv);
    if (await this.needsPerson(command, caller)) {
      return this.deps.approvals.request(argv, caller, timeoutS);
    }
    const limitS = effectiveTimeout(timeout, timeoutS, neededTimeS(command));
    checkWait(command, limitS);
    const outcome = await this.deps.jobs.dispatch({ mode: "run", argv, timeoutS: limitS });
    return { status: "finished", outcome };
  }

  private async needsPerson(
    { key, flags }: ValidCommand,
    { access, label }: CallerCredential,
  ): Promise<boolean> {
    if (reads(key, flags)) return false;
    if (access === "read") throw new RejectedError(ErrorCode.forbidden, "this token can only read");
    if (isGated(key)) return true;
    if (access === "full") return false;
    return !isGrantable(key) || !(await this.deps.consent.covers(label));
  }
}
