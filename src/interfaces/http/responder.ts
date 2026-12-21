import type { AuditEntry, AuditTrail } from "../../application/ports/audit.ts";
import type { Redactor } from "../../application/ports/redactor.ts";
import type { ErrorCode } from "../../domain/errors.ts";
import type { RequestContext } from "./request-context.ts";

export const BASE_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

interface RefuseOptions {
  /** Shown to the caller as `detail` and audited. */
  readonly detail?: string;
  /** Extra audit fields that are not shown to the caller. */
  readonly audit?: AuditEntry;
  readonly headers?: Readonly<Record<string, string>>;
}

export class Responder {
  constructor(
    private readonly audit: AuditTrail,
    private readonly redactor: Redactor,
  ) {}

  /** JSON response whose `detail` is redacted. */
  json(status: number, body: object, headers: Readonly<Record<string, string>> = {}): Response {
    const safe =
      "detail" in body ? { ...body, detail: this.redactor.redact(String(body.detail)) } : body;
    return Response.json(safe, { status, headers: { ...BASE_HEADERS, ...headers } });
  }

  /** Audits a refused request as `rejected` and answers `{ ok: false, error, detail? }`. */
  refuse(
    context: RequestContext,
    status: number,
    error: ErrorCode,
    { detail, audit, headers }: RefuseOptions = {},
  ): Response {
    this.audit.record("rejected", {
      route: context.route,
      client: context.client,
      detail,
      ...audit,
      httpStatus: status,
      error,
    });
    const body = detail === undefined ? { ok: false, error } : { ok: false, error, detail };
    return this.json(status, body, headers);
  }
}
