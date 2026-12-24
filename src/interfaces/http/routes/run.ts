import { z } from "zod";
import type { AgentDirectory } from "../../../application/ports/agent-link.ts";
import type { AuditEntry, AuditTrail } from "../../../application/ports/audit.ts";
import type { Logger } from "../../../application/ports/logger.ts";
import type { RunCommand } from "../../../application/server/run-command.ts";
import type { SettingsSource } from "../../../application/server/settings.ts";
import { BadRequestError, ErrorCode, RejectedError } from "../../../domain/errors.ts";
import { type JobOutcome, verdictOf } from "../../../domain/job.ts";
import { PENDING_TTL_S } from "../../../domain/limits.ts";
import { clip } from "../../../shared/text.ts";
import { argvSchema } from "../../argv-schema.ts";
import { authenticate } from "../authenticate.ts";
import { readJson } from "../body.ts";
import type { RequestContext } from "../request-context.ts";
import type { Responder } from "../responder.ts";
import type { RouteModule } from "../route.ts";

const MAX_BODY_BYTES = 256 * 1024;

const bodySchema = z.strictObject(
  {
    argv: argvSchema,
    timeout_s: z
      .number({ error: "timeout_s must be a positive number" })
      .positive("timeout_s must be a positive number")
      .nullish(),
  },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? `unknown field: ${clip(issue.keys[0], 32)}`
        : "body must be a JSON object",
  },
);

/** The HTTP side of the /run contract. */
const STATUS: Readonly<Record<JobOutcome["kind"], number>> = {
  ran: 200,
  timeout: 200,
  unavailable: 503,
  rejected: 403,
  bad_request: 400,
  busy: 429,
  not_sent: 503,
  no_ack: 503,
  expired: 503,
  lost: 502,
  checked: 502,
};

interface RunRouteDeps {
  readonly settings: SettingsSource;
  readonly runCommand: RunCommand;
  readonly agents: AgentDirectory;
  readonly audit: AuditTrail;
  readonly logger: Logger;
  readonly responder: Responder;
}

/** POST /run: authenticate → parse → run once, or answer 202 when a human has to approve. */
export function runRoutes(deps: RunRouteDeps): RouteModule {
  return { routes: [{ method: "POST", path: "/run", handle: (context) => run(context, deps) }] };
}

async function run(context: RequestContext, deps: RunRouteDeps): Promise<Response> {
  const { responder } = deps;
  const credential = authenticate(context, deps.settings.current.tokens);
  if (!credential) return responder.refuse(context, 401, ErrorCode.unauthorized);

  let base: AuditEntry = { tokenLabel: credential.label, client: context.client };
  try {
    const body = await readJson(context.request, bodySchema, MAX_BODY_BYTES);
    base = { ...base, argv: body.argv };
    // Once more: the token can be gone by the time all of the body has arrived.
    const caller = authenticate(context, deps.settings.current.tokens);
    if (!caller) return responder.refuse(context, 401, ErrorCode.unauthorized);
    // orca calls can take minutes; do not let the idle timeout cut the response.
    context.keepOpen();
    const result = await deps.runCommand.execute({
      argv: body.argv,
      timeoutS: body.timeout_s ?? null,
      caller,
    });
    switch (result.status) {
      case "finished":
        return finished(result.outcome, base, deps);
      case "answered": {
        const ms = Math.round(performance.now() - context.startedAt);
        deps.audit.record("run", { ...base, httpStatus: 200, exit: 0, ms });
        return responder.json(200, { ok: true, exit: 0, stdout: result.text, stderr: "", ms });
      }
      case "pending":
        deps.audit.record("pending", { ...base, httpStatus: 202, pending: result.id });
        deps.logger.info(`pending ${result.id} requested by ${credential.label}`);
        return responder.json(202, { ok: true, pending: result.id, expires_in: PENDING_TTL_S });
      case "full":
        return responder.refuse(context, 429, ErrorCode.tooManyPending, { audit: base });
      case "refused": {
        const { report, failure } = verdictOf(result.outcome);
        return responder.refuse(
          context,
          STATUS[result.outcome.kind],
          failure?.error ?? ErrorCode.orcaUnavailable,
          {
            detail: failure?.detail ?? report?.error,
            audit: { ...base, outcome: result.outcome.kind },
          },
        );
      }
    }
  } catch (error) {
    const audit = { ...base, ms: performance.now() - context.startedAt };
    if (error instanceof BadRequestError) {
      return responder.refuse(context, 400, ErrorCode.badRequest, { detail: error.message, audit });
    }
    if (error instanceof RejectedError) {
      return responder.refuse(context, 403, error.code, { detail: error.detail, audit });
    }
    throw error;
  }
}

function finished(outcome: JobOutcome, base: AuditEntry, deps: RunRouteDeps): Response {
  const { report, failure } = verdictOf(outcome);
  const httpStatus = STATUS[outcome.kind];
  const refused = outcome.kind === "rejected" || outcome.kind === "bad_request";
  deps.audit.record(refused ? "rejected" : "run", {
    ...base,
    httpStatus,
    exit: report?.exit,
    ms: report?.ms,
    stdout: report?.stdout,
    error: report?.error ?? failure?.error,
    detail: failure?.detail,
    outcome: outcome.kind,
    extra: { agent: deps.agents.info?.label },
  });
  return deps.responder.json(httpStatus, report ?? { ok: false, ...failure });
}
