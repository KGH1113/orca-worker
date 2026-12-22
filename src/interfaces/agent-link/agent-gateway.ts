import type {
  AgentDirectory,
  AgentInfo,
  JobDispatcher,
} from "../../application/ports/agent-link.ts";
import type { AuditTrail } from "../../application/ports/audit.ts";
import type { Logger } from "../../application/ports/logger.ts";
import type { JobOutcome, JobRequest } from "../../domain/job.ts";
import { randomHex } from "../../shared/crypto.ts";
import { type AgentSocket, closeQuietly, sendQuietly } from "./agent-socket.ts";
import { type AgentFrame, CloseCode, encodeFrame, jobToFrame } from "./protocol.ts";
import type { ProtocolTimings } from "./timings.ts";

const MAX_IN_FLIGHT = 32;
const LOST_JOB_MEMORY_MS = 3_600_000;

interface PendingJob {
  readonly id: string;
  readonly request: JobRequest;
  readonly resolve: (outcome: JobOutcome) => void;
  started: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface GatewayDeps {
  readonly timings: ProtocolTimings;
  readonly audit: AuditTrail;
  readonly logger: Logger;
  /** Called whenever an agent connected or disconnected. */
  readonly changed: () => void;
}

/** Sends jobs to the connected agent and matches its answers to them. Never retries. */
export class AgentGateway implements JobDispatcher, AgentDirectory {
  private socket: AgentSocket | null = null;
  private agent: AgentInfo | null = null;
  private readonly jobs = new Map<string, PendingJob>();
  /** Jobs that were answered as 503/502, so a late result can still be audited. */
  private readonly abandoned = new Map<string, { request: JobRequest; at: number }>();

  constructor(private readonly deps: GatewayDeps) {}

  get connected(): boolean {
    return this.socket !== null;
  }

  get info(): AgentInfo | null {
    return this.agent;
  }

  get current(): AgentSocket | null {
    return this.socket;
  }

  /** Makes a socket that passed `hello` the active agent, replacing any previous one. */
  attach(socket: AgentSocket, info: AgentInfo): void {
    const previous = this.socket;
    if (previous && previous !== socket) {
      this.detach(previous);
      closeQuietly(previous, CloseCode.replaced, "replaced by a newer agent connection");
    }
    this.socket = socket;
    this.agent = info;
    this.deps.changed();
  }

  /**
   * Forgets the active socket. In-flight runs may or may not have happened (`lost`); checks have
   * no side effects (`not_sent`). Returns false when the socket was not the active one.
   */
  detach(socket: AgentSocket): boolean {
    if (this.socket !== socket) return false;
    this.socket = null;
    this.agent = null;
    for (const job of [...this.jobs.values()]) {
      this.settle(job.id, { kind: job.request.mode === "check" ? "not_sent" : "lost" });
    }
    this.deps.changed();
    return true;
  }

  dispatch(request: JobRequest): Promise<JobOutcome> {
    const socket = this.socket;
    if (!socket) return Promise.resolve({ kind: "not_sent" });
    if (this.jobs.size >= MAX_IN_FLIGHT) return Promise.resolve({ kind: "busy" });

    const id = randomHex(8);
    const { timings } = this.deps;
    return new Promise<JobOutcome>((resolve) => {
      const timer = setTimeout(() => this.onAckTimeout(id), timings.ackTimeoutMs);
      this.jobs.set(id, { id, request, resolve, started: false, timer });
      const frame = jobToFrame({ ...request, id, acceptBy: Date.now() + timings.acceptWindowMs });
      if (!sendQuietly(socket, encodeFrame(frame))) this.settle(id, { kind: "not_sent" });
    });
  }

  /** Handles `started` and `result` frames from a connected agent. */
  receive(socket: AgentSocket, frame: Extract<AgentFrame, { t: "started" | "result" }>): void {
    const job = socket === this.socket ? this.jobs.get(frame.id) : undefined;
    if (frame.t === "started") {
      if (!job || job.started) return;
      job.started = true;
      clearTimeout(job.timer);
      const waitMs = job.request.timeoutS * 1000 + this.deps.timings.resultGraceMs;
      job.timer = setTimeout(() => this.settle(job.id, { kind: "lost" }), waitMs);
      return;
    }
    if (job) {
      this.settle(job.id, frame.result);
      return;
    }
    const abandoned = this.abandoned.get(frame.id);
    if (!abandoned) return;
    // The caller already got 503/502; keep a record of what really happened.
    this.abandoned.delete(frame.id);
    const body = "body" in frame.result ? frame.result.body : undefined;
    this.deps.audit.record("late_result", {
      argv: abandoned.request.argv,
      pending: abandoned.request.approval?.pending,
      exit: body?.exit ?? null,
      ms: body?.ms,
      stdout: body?.stdout,
      outcome: frame.result.kind,
      extra: { mode: abandoned.request.mode },
    });
    this.deps.logger.info(`late result for an abandoned job (outcome=${frame.result.kind})`);
  }

  private onAckTimeout(id: string): void {
    const job = this.jobs.get(id);
    if (!job || job.started) return;
    this.settle(id, { kind: "no_ack" });
    // An agent that does not answer (e.g. a sleeping laptop) is dropped so it reconnects cleanly.
    const socket = this.socket;
    if (!socket) return;
    this.deps.logger.warn("agent did not acknowledge a job in time; dropping the connection");
    this.detach(socket);
    closeQuietly(socket, CloseCode.ackTimeout, "ack timeout");
  }

  private settle(id: string, outcome: JobOutcome): void {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    clearTimeout(job.timer);
    if (outcome.kind === "lost" || outcome.kind === "no_ack") this.rememberAbandoned(job);
    job.resolve(outcome);
  }

  private rememberAbandoned(job: PendingJob): void {
    const now = Date.now();
    for (const [id, entry] of this.abandoned) {
      if (now - entry.at > LOST_JOB_MEMORY_MS) this.abandoned.delete(id);
    }
    this.abandoned.set(job.id, { request: job.request, at: now });
  }
}
