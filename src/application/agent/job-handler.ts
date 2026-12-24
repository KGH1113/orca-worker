import type { Approval } from "../../domain/approval.ts";
import { readWait } from "../../domain/argv/agent-wait.ts";
import { type CommandKey, isGated } from "../../domain/argv/command-table.ts";
import { notAllowed } from "../../domain/argv/flags.ts";
import { MachineList } from "../../domain/argv/machine-lists.ts";
import type { RepoPolicy } from "../../domain/argv/repo-policy.ts";
import { checkWorktreeSelector } from "../../domain/argv/selectors.ts";
import { type Target, type ValidCommand, validateArgv } from "../../domain/argv/validate-argv.ts";
import { checkWait, isWait } from "../../domain/argv/waiting.ts";
import { ErrorCode, RejectedError } from "../../domain/errors.ts";
import type { Job, JobResult } from "../../domain/job.ts";
import type { AuditTrail } from "../ports/audit.ts";
import type { Logger } from "../ports/logger.ts";
import type { Location, OrcaExecutor, OrcaOutcome } from "../ports/orca.ts";
import { placeOf, worktreePlace } from "./place.ts";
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
 * against the local repo policy (real paths, and the repo a terminal or agent belongs to), lists
 * of the whole machine are cut down to allowed repos, gated commands need a human approval that is
 * used only once, and jobs that arrive after `acceptBy` are never started.
 */
export class JobHandler {
  private running = 0;
  private waiting = 0;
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
    const { policy, timeoutMaxS, maxConcurrent } = this.deps.settings();
    const timeoutS = Math.min(job.timeoutS, timeoutMaxS);
    try {
      const command = validateArgv(job.argv, policy);
      checkWait(command, timeoutS);
      if (job.mode === "check") return await this.check(command, policy);
      const approval = isGated(command.key) ? this.requireApproval(job, command.key) : undefined;
      if (this.running >= maxConcurrent) return { kind: "busy" };
      // Waits only pass the time: they may fill half of the places, not keep all work out.
      if (isWait(command) && this.waiting >= Math.ceil(maxConcurrent / 2)) return { kind: "busy" };
      if (!begin()) return null;
      if (approval) this.approvals.use(approval);
      return await this.run(job, command, policy, timeoutS);
    } catch (error) {
      if (!(error instanceof RejectedError)) throw error;
      const { code, detail } = error;
      this.deps.audit.record("rejected", { ...describe(job), error: code, detail });
      return { kind: "rejected", code, detail };
    }
  }

  /** Checks what `run` would check, and tells the person who has to decide what it is about. */
  private async check(command: ValidCommand, policy: RepoPolicy): Promise<JobResult> {
    if (!command.target) return { kind: "checked", place: placeOf(command, policy) };
    const location = await requireAllowed(command.target, this.deps.orca(), policy);
    if (location.kind === "unavailable") return location;
    return { kind: "checked", place: location.worktrees.map((id) => worktreePlace(id, policy))[0] };
  }

  private async run(
    job: Job,
    command: ValidCommand,
    policy: RepoPolicy,
    timeoutS: number,
  ): Promise<JobResult> {
    const waits = isWait(command);
    this.running += 1;
    if (waits) this.waiting += 1;
    try {
      const outcome = await this.execute(job.argv, command, policy, timeoutS);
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
      if (waits) this.waiting -= 1;
    }
  }

  /** Spawns orca and passes on its output, once it is certain to be about allowed repos only. */
  private async execute(
    argv: readonly string[],
    command: ValidCommand,
    policy: RepoPolicy,
    timeoutS: number,
  ): Promise<OrcaOutcome> {
    const orca = this.deps.orca();
    const location = command.target && (await requireAllowed(command.target, orca, policy));
    if (location?.kind === "unavailable") return location;

    const list = MachineList.of(command);
    if (list) {
      const outcome = await orca.run(list.argvFor(argv), timeoutS);
      if (outcome.kind === "bad_request") return outcome;
      return { ...outcome, body: list.scope(outcome.body, policy) };
    }

    const outcome = await orca.run(argv, timeoutS);
    if (command.key !== "agent wait" || outcome.kind === "bad_request") return outcome;
    const { agent, report } = readWait(outcome.body);
    if (!agent) return { ...outcome, body: report };
    const place = await requireAllowed(agent, orca, policy);
    return place.kind === "unavailable" ? place : outcome;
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

/** Where a terminal or agent is. It has to be in an allowed repo; Orca may be away. */
async function requireAllowed(
  target: Target,
  orca: OrcaExecutor,
  policy: RepoPolicy,
): Promise<Exclude<Location, { kind: "unknown" }>> {
  const location = await orca.locate(target);
  if (location.kind === "unavailable") return location;
  if (location.kind === "unknown") throw notAllowed(`${target.flag}: no such ${target.kind}`);
  for (const worktree of location.worktrees) {
    checkWorktreeSelector(target.flag, `id:${worktree}`, policy);
  }
  return location;
}

function describe(job: Job) {
  return { argv: job.argv, approver: job.approval?.approver, pending: job.approval?.pending };
}
