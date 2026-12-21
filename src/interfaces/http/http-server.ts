import type { AuditTrail } from "../../application/ports/audit.ts";
import type { Logger } from "../../application/ports/logger.ts";
import { ErrorCode } from "../../domain/errors.ts";
import { checkAddress, normalizeIp } from "../../domain/network-address.ts";
import { errorKind } from "../../shared/failure.ts";
import type { AgentSocketData } from "../agent-link/agent-socket.ts";
import type { RequestContext } from "./request-context.ts";
import type { Responder } from "./responder.ts";
import type { HandlerResult } from "./route.ts";
import type { Router } from "./router.ts";

/** Slow clients cannot hold a connection; long responses lift this per request. */
const IDLE_TIMEOUT_S = 30;
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

interface HttpServerDeps {
  readonly router: Router;
  readonly responder: Responder;
  readonly websocket: Bun.WebSocketHandler<AgentSocketData>;
  readonly audit: AuditTrail;
  readonly logger: Logger;
}

/** One listener per bind address, all on the same port. */
export class HttpServer {
  private listeners: Bun.Server<AgentSocketData>[] = [];

  constructor(private readonly deps: HttpServerDeps) {}

  /** The bound port (the chosen one when configured as 0). */
  get port(): number {
    return this.listeners[0]?.port ?? 0;
  }

  get urls(): string[] {
    return this.listeners.map(({ hostname = "", port }) => {
      const host = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
      return `http://${host}:${port}`;
    });
  }

  listen(bind: readonly string[], configuredPort: number): void {
    for (const address of bind) {
      // The config already refused wildcards and public addresses; check again before binding.
      const check = checkAddress(address);
      if (!check.ok) throw new Error(`refusing to bind ${address}: ${check.reason}`);
      this.listeners.push(
        Bun.serve<AgentSocketData>({
          hostname: address,
          // With port 0 the first listener picks a port and the others share it.
          port: this.port || configuredPort,
          development: false,
          idleTimeout: IDLE_TIMEOUT_S,
          maxRequestBodySize: MAX_REQUEST_BYTES,
          ...(address.includes(":") ? { ipv6Only: true } : {}),
          fetch: (request, server) => this.handle(request, server),
          error: (error) => {
            this.deps.logger.warn(`unhandled error: ${errorKind(error)}`);
            return this.deps.responder.json(500, { ok: false, error: ErrorCode.internal });
          },
          websocket: this.deps.websocket,
        }),
      );
    }
  }

  async stop(): Promise<void> {
    await Promise.all(this.listeners.map((listener) => listener.stop(true)));
    this.listeners = [];
  }

  private async handle(
    request: Request,
    server: Bun.Server<AgentSocketData>,
  ): Promise<HandlerResult> {
    const { router, responder, audit, logger } = this.deps;
    const url = new URL(request.url);
    const context: RequestContext = {
      request,
      url,
      route: router.nameOf(url.pathname),
      client: normalizeIp(server.requestIP(request)?.address),
      startedAt: performance.now(),
      keepOpen: () => server.timeout(request, 0),
      upgrade: (data) => server.upgrade(request, { data }),
    };
    let response: HandlerResult;
    try {
      response = await router.dispatch(context);
    } catch (error) {
      // Only the error kind is logged: messages may contain request data.
      logger.warn(`internal error on ${context.route}: ${errorKind(error)}`);
      const entry = { httpStatus: 500, error: ErrorCode.internal };
      audit.record("error", { ...entry, route: context.route, client: context.client });
      response = responder.json(500, { ok: false, error: ErrorCode.internal });
    }
    const ms = Math.round(performance.now() - context.startedAt);
    logger.info(`${request.method} ${context.route} ${response?.status ?? 101} ${ms}ms`);
    return response;
  }
}
