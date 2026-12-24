/** Machine-readable `error` values of `{ ok: false, error }` responses. */
export const ErrorCode = {
  badRequest: "bad request",
  unauthorized: "unauthorized",
  forbidden: "forbidden",
  notFound: "not found",
  methodNotAllowed: "method not allowed",
  upgradeRequired: "upgrade required",
  verbNotAllowed: "verb not allowed",
  argumentNotAllowed: "argument not allowed",
  orcaUnavailable: "orca unavailable",
  timeout: "timeout",
  unexpectedOutput: "unexpected output",
  resultLost: "result lost",
  agentBusy: "agent busy",
  tooManyPending: "too many pending approvals",
  tooManyAttempts: "too many attempts",
  tooManyStreams: "too many streams",
  pendingNotFound: "not found or expired",
  dashboardDisabled: "dashboard disabled",
  internal: "internal error",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export const REJECT_CODES = [
  ErrorCode.verbNotAllowed,
  ErrorCode.argumentNotAllowed,
  ErrorCode.forbidden,
] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

/** Invalid configuration. The process refuses to start, or a reload keeps the previous config. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/** An argv the allowlist refuses. `detail` is short and never contains secrets. */
export class RejectedError extends Error {
  override name = "RejectedError";

  constructor(
    readonly code: RejectCode,
    readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

/** A malformed request. The message is safe to return as `detail`. */
export class BadRequestError extends Error {
  override name = "BadRequestError";
}
