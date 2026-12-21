import type { AuditTrail } from "../../application/ports/audit.ts";
import type { Logger } from "../../application/ports/logger.ts";
import type { SettingsSource } from "../../application/server/settings.ts";
import { COMMANDS_HASH } from "../../domain/argv/command-table.ts";
import { clip } from "../../shared/text.ts";
import { timestamp } from "../../shared/time.ts";
import { BUILD, VERSION } from "../../shared/version.ts";
import type { AgentGateway } from "./agent-gateway.ts";
import { type AgentSocket, type AgentSocketData, closeQuietly } from "./agent-socket.ts";
import {
  agentFrameSchema,
  CloseCode,
  decodeFrame,
  encodeFrame,
  type HelloFrame,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  WS_IDLE_TIMEOUT_S,
} from "./protocol.ts";
import type { ProtocolTimings } from "./timings.ts";

interface EndpointDeps {
  readonly gateway: AgentGateway;
  readonly settings: SettingsSource;
  readonly timings: ProtocolTimings;
  readonly audit: AuditTrail;
  readonly logger: Logger;
}

interface Refusal {
  readonly code: number;
  readonly reason: string;
}

/** Server end of the agent WebSocket: handshake, frame routing and revocation. */
export class AgentEndpoint {
  constructor(private readonly deps: EndpointDeps) {}

  handlers(): Bun.WebSocketHandler<AgentSocketData> {
    return {
      idleTimeout: WS_IDLE_TIMEOUT_S,
      maxPayloadLength: MAX_FRAME_BYTES,
      perMessageDeflate: false,
      sendPings: true,
      open: (socket) => {
        socket.data.helloTimer = setTimeout(
          () => this.reject(socket, { code: CloseCode.badFrame, reason: "hello timeout" }),
          this.deps.timings.helloTimeoutMs,
        );
      },
      message: (socket, data) => this.receive(socket, data),
      close: (socket, code, reason) => {
        clearTimeout(socket.data.helloTimer);
        this.disconnected(socket, { code, reason: clip(reason, 80) });
      },
    };
  }

  /** Drops the connected agent when its credential or address is no longer allowed. */
  dropRevoked(): void {
    const socket = this.deps.gateway.current;
    if (!socket || this.isAllowed(socket.data)) return;
    this.disconnected(socket, { code: CloseCode.revoked, reason: "token revoked by reload" });
    closeQuietly(socket, CloseCode.revoked, "agent token revoked");
  }

  shutdown(): void {
    const socket = this.deps.gateway.current;
    if (!socket) return;
    this.deps.gateway.detach(socket);
    closeQuietly(socket, CloseCode.serverShutdown, "server shutting down");
  }

  private receive(socket: AgentSocket, data: string | Buffer): void {
    const frame = decodeFrame(agentFrameSchema, data);
    if (!socket.data.ready) {
      clearTimeout(socket.data.helloTimer);
      if (frame?.t === "hello") this.greet(socket, frame);
      else this.reject(socket, { code: CloseCode.badFrame, reason: "expected hello" });
      return;
    }
    if (frame?.t === "ping") socket.send(encodeFrame({ t: "pong" }));
    else if (frame?.t === "started" || frame?.t === "result") {
      this.deps.gateway.receive(socket, frame);
    }
  }

  private greet(socket: AgentSocket, hello: HelloFrame): void {
    const refusal = this.refusalFor(socket, hello);
    if (refusal) {
      this.reject(socket, refusal);
      return;
    }
    const { label, ip } = socket.data;
    const host = clip(hello.host, 64);
    const allowlistHash = hello.allowlist_hash;
    socket.data.ready = true;
    this.deps.gateway.attach(socket, {
      label,
      version: hello.agent,
      build: hello.build,
      host,
      allowlistHash,
      connectedAt: timestamp(),
      ip,
    });
    socket.send(
      encodeFrame({ t: "welcome", v: PROTOCOL_VERSION, server: VERSION, build: BUILD, label }),
    );
    this.deps.audit.record("agent_connect", {
      tokenLabel: label,
      client: ip,
      extra: { agent_version: hello.agent, host, allowlist_hash: allowlistHash },
    });
    this.deps.logger.info(`agent connected label=${label} host=${host} from ${ip}`);
  }

  /** Why a hello is refused, or undefined when the agent may connect. */
  private refusalFor(socket: AgentSocket, hello: HelloFrame): Refusal | undefined {
    if (hello.v !== PROTOCOL_VERSION) {
      return { code: CloseCode.protocolMismatch, reason: `protocol ${PROTOCOL_VERSION} required` };
    }
    if (hello.commands_hash !== COMMANDS_HASH) {
      return {
        code: CloseCode.allowlistMismatch,
        reason: "command table differs; update the agent",
      };
    }
    if (Math.abs(hello.clock - Date.now()) > this.deps.timings.maxClockSkewMs) {
      return { code: CloseCode.clockSkew, reason: "clock skew too large; enable NTP" };
    }
    if (!this.isAllowed(socket.data)) {
      return { code: CloseCode.revoked, reason: "agent token revoked" };
    }
    return undefined;
  }

  private isAllowed(data: AgentSocketData): boolean {
    return this.deps.settings.current.agents.some(
      (credential) =>
        credential.label === data.label &&
        credential.digest.equals(data.digest) &&
        credential.allowFrom.includes(data.ip),
    );
  }

  private reject(socket: AgentSocket, { code, reason }: Refusal): void {
    const { label, ip } = socket.data;
    this.deps.audit.record("agent_rejected", {
      tokenLabel: label,
      client: ip,
      extra: { code, reason },
    });
    this.deps.logger.warn(`agent rejected: ${reason}`);
    closeQuietly(socket, code, reason);
  }

  private disconnected(socket: AgentSocket, { code, reason }: Refusal): void {
    if (!this.deps.gateway.detach(socket)) return;
    const { label, ip } = socket.data;
    this.deps.audit.record("agent_disconnect", {
      tokenLabel: label,
      client: ip,
      extra: { code, reason },
    });
    this.deps.logger.info(`agent disconnected label=${label} code=${code}`);
  }
}
