/**
 * /dashboard: a React page plus the JSON API it uses. A separate passphrase session approves or
 * denies pending requests. Bearer credentials are refused on every path below /dashboard, so a
 * worker token cannot approve anything.
 */
import { z } from "zod";
import type { AuditTrail } from "../../application/ports/audit.ts";
import type { Redactor } from "../../application/ports/redactor.ts";
import type { WebAssets } from "../../application/ports/web-assets.ts";
import type { ApprovalDesk, ApprovalResult } from "../../application/server/approval-service.ts";
import type { GrantDesk } from "../../application/server/consent.ts";
import type { DashboardAccess } from "../../application/server/dashboard-access.ts";
import type { Session } from "../../application/server/session-store.ts";
import { PENDING_ID_PATTERN } from "../../domain/approval.ts";
import { BadRequestError, ErrorCode } from "../../domain/errors.ts";
import { clip } from "../../shared/text.ts";
import { readJson } from "../http/body.ts";
import type { RequestContext } from "../http/request-context.ts";
import { BASE_HEADERS, type Responder } from "../http/responder.ts";
import type { Route, RouteModule } from "../http/route.ts";
import { DASHBOARD_API, DASHBOARD_PATH } from "./contract.ts";
import type { EventStream } from "./event-stream.ts";
import { assetPath, assetResponse, DashboardPage } from "./page.ts";
import { SessionGuard } from "./session-guard.ts";

const MAX_BODY_BYTES = 8192;
const MAX_OUTPUT_CHARS = 4000;

const loginSchema = z.strictObject({ passphrase: z.string().max(1024) });
const idSchema = z.strictObject({ id: z.string().regex(PENDING_ID_PATTERN) });
/** `grant`: this token may go on without asking, as far as the request offers it. */
const approveSchema = idSchema.extend({ grant: z.boolean().optional() });
const grantSchema = z.strictObject({ label: z.string().max(32) });

interface DashboardDeps {
  readonly access: DashboardAccess;
  readonly approvals: ApprovalDesk;
  readonly grants: GrantDesk;
  readonly events: EventStream;
  readonly snapshot: () => string;
  readonly assets: WebAssets;
  readonly audit: AuditTrail;
  readonly redactor: Redactor;
  readonly responder: Responder;
}

export function dashboardRoutes(deps: DashboardDeps): RouteModule {
  const { access, approvals, grants, events, assets, audit, responder } = deps;
  const page = new DashboardPage(assets);
  const guard = new SessionGuard(access, responder);

  const asset = (file: WebAssets[keyof WebAssets]): Route => ({
    method: "GET",
    path: assetPath(file),
    handle: ({ request }) => assetResponse(file, request),
  });

  /** A write with a JSON body, allowed only for a signed-in user of this origin. */
  const write = <T extends z.ZodType>(
    name: string,
    schema: T,
    handle: (body: z.output<T>, context: RequestContext, session: Session) => Promise<Response>,
  ): Route => ({
    method: "POST",
    path: `${DASHBOARD_API}/${name}`,
    async handle(context) {
      const guarded = guard.requireWrite(context);
      if ("refusal" in guarded) return guarded.refusal;
      const body = await parse(context, schema, responder);
      return body instanceof Response ? body : handle(body.value, context, guarded.session);
    },
  });

  return {
    guard: {
      prefix: DASHBOARD_PATH,
      check: (context) =>
        context.request.headers.has("authorization")
          ? responder.refuse(context, 403, ErrorCode.forbidden, {
              audit: { detail: "bearer credentials are not accepted on approval routes" },
            })
          : undefined,
    },
    routes: [
      asset(assets.script),
      asset(assets.style),
      {
        method: "GET",
        path: DASHBOARD_PATH,
        handle: (context) =>
          page.render(access.enabled ? 200 : 503, bootJson(deps, guard.current(context))),
      },
      {
        method: "GET",
        path: `${DASHBOARD_API}/session`,
        handle: (context) => rawJson(bootJson(deps, guard.current(context))),
      },
      {
        method: "GET",
        path: `${DASHBOARD_API}/events`,
        handle(context) {
          const guarded = guard.requireSession(context);
          if ("refusal" in guarded) return guarded.refusal;
          const { id } = guarded.session;
          context.keepOpen();
          return (
            events.open(() => access.find(id) !== undefined) ??
            responder.refuse(context, 429, ErrorCode.tooManyStreams)
          );
        },
      },
      {
        method: "POST",
        path: `${DASHBOARD_API}/login`,
        async handle(context) {
          const foreign = guard.refuseForeignOrigin(context);
          if (foreign) return foreign;
          if (!access.enabled) {
            return responder.refuse(context, 503, ErrorCode.dashboardDisabled);
          }
          const body = await parse(context, loginSchema, responder);
          if (body instanceof Response) return body;

          const client = context.client ?? "unknown";
          const result = await access.login(body.value.passphrase, client);
          if (result.status === "limited") {
            const error = ErrorCode.tooManyAttempts;
            audit.record("dashboard_login", { httpStatus: 429, error, client });
            return responder.json(
              429,
              { ok: false, error, retry_after: result.retryAfterS },
              { "retry-after": String(result.retryAfterS) },
            );
          }
          if (result.status === "wrong") {
            const error = "wrong passphrase";
            audit.record("dashboard_login", { httpStatus: 401, error, client });
            return responder.json(401, { ok: false, error });
          }
          // A fresh session id on every login.
          const previous = guard.current(context);
          if (previous) access.logout(previous.id);
          audit.record("dashboard_login", { httpStatus: 200, client });
          const { session, ttlS } = result;
          return rawJson(bootJson(deps, session), {
            "set-cookie": guard.cookie(session.id, ttlS),
          });
        },
      },
      write("logout", z.strictObject({}), async (_body, _context, session) => {
        access.logout(session.id);
        events.prune();
        return rawJson(bootJson(deps, undefined), { "set-cookie": guard.cookie("", 0) });
      }),
      write("approve", approveSchema, async ({ id, grant }, context) => {
        // An approved command can take a while; keep the connection open.
        context.keepOpen();
        const result = await approvals.approve(id, "dashboard", { grant });
        const missing =
          result.status === "not_executed" && result.error === ErrorCode.pendingNotFound;
        return rawJson(
          deps.redactor.redact(JSON.stringify(shorten(result))),
          {},
          missing ? 404 : 200,
        );
      }),
      write("deny", idSchema, async ({ id }) => {
        const result = approvals.deny(id, "dashboard");
        return responder.json(result.status === "denied" ? 200 : 404, result);
      }),
      write("end-grant", grantSchema, async ({ label }) => {
        const ended = grants.end(label, "dashboard");
        return responder.json(ended ? 200 : 404, { ok: ended });
      }),
    ],
  };
}

/** The BootState JSON. The snapshot is redacted, but the CSRF token next to it must not be. */
function bootJson({ access, snapshot }: DashboardDeps, session: Session | undefined): string {
  if (!access.enabled) return '{"status":"disabled"}';
  if (!session) return '{"status":"signed_out"}';
  return `{"status":"signed_in","csrf":${JSON.stringify(session.csrf)},"snapshot":${snapshot()}}`;
}

function rawJson(json: string, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(json, {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...BASE_HEADERS, ...headers },
  });
}

async function parse<T extends z.ZodType>(
  context: RequestContext,
  schema: T,
  responder: Responder,
): Promise<{ value: z.output<T> } | Response> {
  try {
    return { value: await readJson(context.request, schema, MAX_BODY_BYTES) };
  } catch (error) {
    if (!(error instanceof BadRequestError)) throw error;
    return responder.refuse(context, 400, ErrorCode.badRequest);
  }
}

function shorten(result: ApprovalResult): ApprovalResult {
  if (result.status !== "executed") return result;
  const { stdout, stderr } = result.body;
  return {
    ...result,
    body: {
      ...result.body,
      stdout: clip(stdout, MAX_OUTPUT_CHARS),
      stderr: clip(stderr, MAX_OUTPUT_CHARS),
    },
  };
}
