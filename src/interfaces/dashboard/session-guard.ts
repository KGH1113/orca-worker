import type { DashboardAccess } from "../../application/server/dashboard-access.ts";
import type { Session } from "../../application/server/session-store.ts";
import { ErrorCode } from "../../domain/errors.ts";
import { secretsEqual } from "../../shared/crypto.ts";
import type { RequestContext } from "../http/request-context.ts";
import type { Responder } from "../http/responder.ts";
import { CSRF_HEADER, DASHBOARD_PATH } from "./contract.ts";

const SESSION_COOKIE = "ow_session";

export type Guarded = { session: Session } | { refusal: Response };

/** Session cookies, origin and CSRF checks for the dashboard API. */
export class SessionGuard {
  constructor(
    private readonly access: DashboardAccess,
    private readonly responder: Responder,
  ) {}

  current({ request }: RequestContext): Session | undefined {
    for (const part of (request.headers.get("cookie") ?? "").split(";")) {
      const [name, value] = part.trim().split("=", 2);
      const session = name === SESSION_COOKIE && value ? this.access.find(value) : undefined;
      if (session) return session;
    }
    return undefined;
  }

  /** For reads: a live session. */
  requireSession(context: RequestContext): Guarded {
    if (!this.access.enabled) return this.disabled(context);
    const session = this.current(context);
    if (session) return { session };
    return { refusal: this.responder.refuse(context, 401, ErrorCode.unauthorized) };
  }

  /** For writes: same origin, a live session and its CSRF token. */
  requireWrite(context: RequestContext): Guarded {
    const foreign = this.refuseForeignOrigin(context);
    if (foreign) return { refusal: foreign };
    const guarded = this.requireSession(context);
    if ("refusal" in guarded) return guarded;
    const presented = context.request.headers.get(CSRF_HEADER) ?? "";
    if (secretsEqual(presented, guarded.session.csrf)) return guarded;
    return { refusal: this.forbidden(context, "bad csrf token") };
  }

  /** Browsers send Origin with every POST; a missing or different one is refused. */
  refuseForeignOrigin(context: RequestContext): Response | undefined {
    const { headers } = context.request;
    const site = headers.get("sec-fetch-site");
    const sameOrigin =
      hostOf(headers.get("origin")) === context.url.host &&
      (site === null || site === "same-origin");
    return sameOrigin ? undefined : this.forbidden(context, "cross-origin request");
  }

  cookie(sessionId: string, maxAgeS: number): string {
    return `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=${DASHBOARD_PATH}; Max-Age=${maxAgeS}`;
  }

  private forbidden(context: RequestContext, detail: string): Response {
    return this.responder.refuse(context, 403, ErrorCode.forbidden, { audit: { detail } });
  }

  private disabled(context: RequestContext): Guarded {
    return { refusal: this.responder.refuse(context, 503, ErrorCode.dashboardDisabled) };
  }
}

/** Only the host is compared: a TLS proxy such as `tailscale serve` changes the scheme. */
function hostOf(origin: string | null): string | null {
  return origin !== null && URL.canParse(origin) ? new URL(origin).host : null;
}
