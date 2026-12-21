import type { JobHandler } from "../../application/agent/job-handler.ts";
import type { AgentSettings } from "../../application/agent/settings.ts";
import type { Logger } from "../../application/ports/logger.ts";
import { COMMANDS_HASH } from "../../domain/argv/command-table.ts";
import type { JobResult } from "../../domain/job.ts";
import { errorKind } from "../../shared/failure.ts";
import { clip } from "../../shared/text.ts";
import { BUILD, VERSION } from "../../shared/version.ts";
import {
  type AgentFrame,
  CloseCode,
  decodeFrame,
  encodeFrame,
  frameToJob,
  type JobFrame,
  jobEnvelopeSchema,
  PROTOCOL_VERSION,
  serverFrameSchema,
} from "./protocol.ts";
import type { ProtocolTimings } from "./timings.ts";
import { UndeliveredResults } from "./undelivered-results.ts";

interface ConnectionDeps {
  readonly settings: () => Pick<
    AgentSettings,
    "server" | "label" | "token" | "allowlistHash" | "maxConcurrent"
  >;
  readonly jobs: Pick<JobHandler, "handle">;
  readonly timings: ProtocolTimings;
  readonly logger: Logger;
  readonly hostname: string;
}

/**
 * Agent end of the link: keeps one outgoing WebSocket open to the server (the agent listens on no
 * port), passes jobs to the handler and reconnects with backoff.
 */
export class AgentConnection {
  private socket: WebSocket | null = null;
  private welcomed = false;
  private stopped = true;
  private attempt = 0;
  private lastHeardAt = 0;
  private lastError = "";
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly undelivered = new UndeliveredResults();

  constructor(private readonly deps: ConnectionDeps) {}

  /** True once the server has accepted our hello. */
  get connected(): boolean {
    return this.welcomed;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  /** No further reconnects; the current connection stays until `close`. */
  pause(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
  }

  close(): void {
    this.drop("agent stopping");
  }

  /** Reconnects right away with the current settings. */
  restart(): void {
    this.drop("agent reloading");
    this.attempt = 0;
    this.scheduleReconnect(0);
  }

  private connect(): void {
    if (this.stopped) return;
    const { server, token } = this.deps.settings();
    // Bun's WebSocket accepts headers; the token never appears in the URL.
    const socket = new WebSocket(server, {
      headers: { Authorization: `Bearer ${token}` },
    } as unknown as string[]);
    this.socket = socket;
    this.welcomed = false;
    socket.addEventListener("open", () => this.onOpen(socket));
    socket.addEventListener("message", (event) => this.onMessage(socket, event.data));
    socket.addEventListener("error", (event) => {
      this.lastError = String((event as ErrorEvent).message ?? "connection error");
    });
    socket.addEventListener("close", (event) => this.onClose(socket, event.code, event.reason));
  }

  private onOpen(socket: WebSocket): void {
    if (socket !== this.socket) return;
    this.lastHeardAt = Date.now();
    const { allowlistHash, maxConcurrent } = this.deps.settings();
    this.send(socket, {
      t: "hello",
      v: PROTOCOL_VERSION,
      agent: VERSION,
      build: BUILD,
      clock: Date.now(),
      commands_hash: COMMANDS_HASH,
      allowlist_hash: allowlistHash,
      host: this.deps.hostname,
      max_concurrent: maxConcurrent,
    });
    this.heartbeat = setInterval(() => this.beat(socket), this.deps.timings.pingIntervalMs);
  }

  private onMessage(socket: WebSocket, data: unknown): void {
    if (socket !== this.socket) return;
    this.lastHeardAt = Date.now();
    const frame = decodeFrame(serverFrameSchema, data);
    if (frame?.t === "welcome") {
      this.welcomed = true;
      this.attempt = 0;
      const { server, label } = this.deps.settings();
      this.deps.logger.info(
        `connected to ${server} as ${label} (server ${clip(frame.server, 16)})`,
      );
      for (const undelivered of this.undelivered.drain()) this.send(socket, undelivered);
    } else if (frame?.t === "job") {
      this.runJob(socket, frame).catch((error) =>
        this.deps.logger.warn(`job failed: ${errorKind(error)}`),
      );
    } else if (!frame) {
      // A job we cannot parse still gets an answer, so the server does not wait for an ack.
      const envelope = decodeFrame(jobEnvelopeSchema, data);
      if (envelope)
        this.deliver(socket, envelope.id, { kind: "bad_request", detail: "malformed job" });
    }
  }

  private onClose(socket: WebSocket, code: number, reason: string): void {
    if (socket !== this.socket) return;
    const wasConnected = this.welcomed;
    this.forget();
    if (this.stopped) return;
    const delay = this.reconnectDelay(code);
    const why = clip(reason || this.lastError || "closed", 120);
    this.deps.logger.warn(
      `${wasConnected ? "disconnected" : "connect failed"} (${code}: ${why}); retry in ${Math.round(delay / 1000)}s`,
    );
    this.lastError = "";
    this.scheduleReconnect(delay);
  }

  private async runJob(socket: WebSocket, job: JobFrame): Promise<void> {
    const begin = () => {
      if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) return false;
      this.send(socket, { t: "started", id: job.id });
      return true;
    };
    const result = await this.deps.jobs.handle(frameToJob(job), begin);
    if (result) this.deliver(socket, job.id, result);
  }

  /** Sends a result on the job's connection, or on its replacement, or keeps it for later. */
  private deliver(origin: WebSocket, id: string, result: JobResult): void {
    const frame: AgentFrame = { t: "result", id, result };
    const target = origin === this.socket || !this.welcomed ? origin : this.socket;
    if (target && target.readyState === WebSocket.OPEN && this.send(target, frame)) return;
    this.undelivered.add(id, frame);
  }

  /** Pings the server; reconnects after too much silence (e.g. when this machine slept). */
  private beat(socket: WebSocket): void {
    if (socket !== this.socket) return;
    if (Date.now() - this.lastHeardAt <= this.deps.timings.silenceTimeoutMs) {
      this.send(socket, { t: "ping" });
      return;
    }
    this.deps.logger.warn("no reply from the server; reconnecting");
    this.forget();
    try {
      socket.close(CloseCode.silence, "silence");
    } catch {
      // Already closed.
    }
    this.scheduleReconnect(0);
  }

  private reconnectDelay(code: number): number {
    if (code === CloseCode.protocolMismatch || code === CloseCode.allowlistMismatch) {
      return this.deps.timings.reconnectMismatchMs;
    }
    const needsHuman = code === CloseCode.revoked || code === CloseCode.clockSkew;
    if (needsHuman || /\b40[13]\b/.test(this.lastError)) return this.deps.timings.reconnectSlowMs;
    const backoff = this.deps.timings.reconnectBaseMs * 2 ** Math.min(this.attempt, 5);
    this.attempt += 1;
    const jitter = 0.8 + Math.random() * 0.4;
    return Math.round(Math.min(this.deps.timings.reconnectMaxMs, backoff) * jitter);
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
  }

  private drop(reason: string): void {
    const socket = this.socket;
    this.forget();
    socket?.close(1000, reason);
  }

  /** Forgets the current socket; its later events are ignored. */
  private forget(): void {
    clearInterval(this.heartbeat);
    this.welcomed = false;
    this.socket = null;
  }

  private send(socket: WebSocket, frame: AgentFrame): boolean {
    try {
      socket.send(encodeFrame(frame));
      return true;
    } catch {
      return false;
    }
  }
}
