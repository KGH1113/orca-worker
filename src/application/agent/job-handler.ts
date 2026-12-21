import type { Approval } from "../../domain/approval.ts";
import { type CommandKey, isGated } from "../../domain/argv/command-table.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import { ErrorCode, RejectedError } from "../../domain/errors.ts";
import type { Job, JobResult } from "../../domain/job.ts";
import type { AuditTrail } from "../ports/audit.ts";
import type { Logger } from "../ports/logger.ts";
import type { OrcaExecutor } from "../ports/orca.ts";
import type { AgentSettings } from "./settings.ts";
import { UsedApprovals } from "./used-approvals.ts";

export type JobLimits = Pick<AgentSettings, "policy" | "timeoutMaxS" | "maxConcurrent">;

interface JobHandlerDeps {
  /** Read per job, so a config reload applies to the next one. */
  readonly settings: () => JobLimits;
  readonly orca: () => OrcaExecutor;
  readonly audit: AuditTrail;
  readonly logger: Logger;
}

/**
 * Decides on and runs jobs from the server without trusting it: the argv is validated again
 * against the local repo policy (real paths), gated commands need a human approval that is used
 * only once, and jobs that arrive after `acceptBy` are never started.
 */
export class JobHandler {
  private running = 0;
  private readonly approvals = new UsedApprovals();

  constructor(private readonly deps: JobHandlerDeps) {}

  get active(): number {
    return this.running;
  }

  /**
   * Returns the result to send back. For run jobs `begin` is called right before orca is spawned;
   * when it returns false the connection is gone, nothing runs and the result is null.
   */
  async handle(job: Job, begin: () => boolean): Promise<JobResult | null> {
    if (Date.now() > job.acceptBy) {
      this.deps.audit.record("expired", { ...describe(job), extra: { job: job.id } });
      return { kind: "expired" };
    }
    const settings = this.deps.settings();
    let approval: Approval | undefined;
    try {
      const command = validateArgv(job.argv, settings.policy);
      if (job.mode === "check") return { kind: "checked" };
      if (isGated(command)) approval = this.requireApproval(job, command);
    } catch (error) {
      if (!(error instanceof RejectedError)) throw error;
      const { code, detail } = error;
      this.deps.audit.record("rejected", { ...describe(job), error: code, detail });
      return { kind: "rejected", code, detail };
    }
    if (this.running >= settings.maxConcurrent) return { kind: "busy" };
    if (!begin()) return null;
    if (approval) this.approvals.use(approval);
    return this.run(job, Math.min(job.timeoutS, settings.timeoutMaxS));
  }

  private async run(job: Job, timeoutS: number): Promise<JobResult> {
    this.running += 1;
    try {
      const outcome = await this.deps.orca().run(job.argv, timeoutS);
      if (outcome.kind === "bad_request") return outcome;
      const { exit, ms, stdout, error } = outcome.body;
      this.deps.audit.record("run", {
        ...describe(job),
        exit,
        ms,
        stdout,
        error,
        outcome: outcome.kind,
      });
      if (job.approval) {
        this.deps.logger.info(`ran approved request ${job.approval.pending} exit=${exit}`);
      }
      return outcome;
    } finally {
      this.running -= 1;
    }
  }

  private requireApproval(job: Job, command: CommandKey): Approval {
    if (!job.approval) {
      throw new RejectedError(ErrorCode.argumentNotAllowed, `${command} requires a human approval`);
    }
    if (this.approvals.has(job.approval)) {
      throw new RejectedError(ErrorCode.argumentNotAllowed, "approval already used");
    }
    return job.approval;
  }
}

function describe(job: Job) {
  return { argv: job.argv, approver: job.approval?.approver, pending: job.approval?.pending };
}
