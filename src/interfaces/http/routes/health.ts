import type { AgentDirectory } from "../../../application/ports/agent-link.ts";
import type { AuditTrail } from "../../../application/ports/audit.ts";
import type { SettingsSource } from "../../../application/server/settings.ts";
import { ErrorCode } from "../../../domain/errors.ts";
import { VERSION } from "../../../shared/version.ts";
import { authenticate } from "../authenticate.ts";
import type { Responder } from "../responder.ts";
import type { RouteModule } from "../route.ts";

interface HealthDeps {
  readonly settings: SettingsSource;
  readonly agents: AgentDirectory;
  readonly audit: AuditTrail;
  readonly responder: Responder;
}

/** GET /health: version, configuration fingerprints and whether the agent is connected. */
export function healthRoutes({ settings, agents, audit, responder }: HealthDeps): RouteModule {
  return {
    routes: [
      {
        method: "GET",
        path: "/health",
        handle(context) {
          const { tokens } = settings.current;
          const credential = authenticate(context, tokens);
          if (!credential) return responder.refuse(context, 401, ErrorCode.unauthorized);
          audit.record("health", {
            httpStatus: 200,
            tokenLabel: credential.label,
            client: context.client,
          });
          return responder.json(200, {
            ok: true,
            version: VERSION,
            token_labels: tokens.map((token) => token.label),
            // Reported by the agent: command table + repo allowlist. Null while disconnected.
            allowlist_hash: agents.info?.allowlistHash ?? null,
            agent: agents.info ? "connected" : "disconnected",
          });
        },
      },
    ],
  };
}
