import type { SettingsSource } from "../../../application/server/settings.ts";
import { ErrorCode } from "../../../domain/errors.ts";
import { AGENT_PATH } from "../../agent-link/protocol.ts";
import { authenticate } from "../authenticate.ts";
import type { Responder } from "../responder.ts";
import type { RouteModule } from "../route.ts";

interface AgentRouteDeps {
  readonly settings: SettingsSource;
  readonly responder: Responder;
}

/** GET /agent: the agent's WebSocket. Needs an agent token and an allow_from address. */
export function agentRoutes({ settings, responder }: AgentRouteDeps): RouteModule {
  return {
    routes: [
      {
        method: "GET",
        path: AGENT_PATH,
        handle(context) {
          // Caller tokens are not agent tokens and fail here.
          const credential = authenticate(context, settings.current.agents);
          if (!credential) return responder.refuse(context, 401, ErrorCode.unauthorized);
          const { label, digest, allowFrom } = credential;
          const ip = context.client;
          if (!ip || !allowFrom.includes(ip)) {
            return responder.refuse(context, 403, ErrorCode.forbidden, {
              audit: { tokenLabel: label, detail: "agent address not in allow_from" },
            });
          }
          if (context.request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
            const body = { ok: false, error: ErrorCode.upgradeRequired };
            return responder.json(426, body, { upgrade: "websocket" });
          }
          if (context.upgrade({ label, digest, ip, ready: false })) return undefined;
          return responder.json(400, { ok: false, error: ErrorCode.badRequest });
        },
      },
    ],
  };
}
