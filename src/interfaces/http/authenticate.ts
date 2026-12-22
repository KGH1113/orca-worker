import { type Credential, findCredential } from "../../application/server/credentials.ts";
import { TOKEN_PATTERN } from "../../domain/token.ts";
import type { RequestContext } from "./request-context.ts";

const SCHEME = "Bearer ";
/** Query keys that look like credentials. Such requests are refused even with a valid header. */
const QUERY_SECRET_KEYS = new Set([
  "token",
  "access_token",
  "bearer",
  "authorization",
  "auth",
  "api_key",
  "apikey",
  "key",
]);

/**
 * The credential from `Authorization: Bearer <token>`, and only from there. Tokens in the query
 * string, cookies or body never count, and a credential-looking query key fails the request.
 * Repeated Authorization headers are joined with ", " and fail the pattern.
 */
export function authenticate<T extends Credential>(
  context: RequestContext,
  credentials: readonly T[],
): T | undefined {
  if (hasQuerySecret(context.url)) return undefined;
  const header = context.request.headers.get("authorization") ?? "";
  const token = header.startsWith(SCHEME) ? header.slice(SCHEME.length) : "";
  return TOKEN_PATTERN.test(token) ? findCredential(token, credentials) : undefined;
}

function hasQuerySecret(url: URL): boolean {
  return url.search
    .slice(1)
    .split(/[&;]/)
    .some((part) => QUERY_SECRET_KEYS.has(decodeQueryKey(part).trim().toLowerCase()));
}

function decodeQueryKey(part: string): string {
  const key = (part.split("=")[0] ?? "").replaceAll("+", " ");
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}
