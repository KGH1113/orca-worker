/** Building blocks shared by the server and agent config schemas. */
import * as path from "node:path";
import { z } from "zod";
import { ConfigError } from "../../domain/errors.ts";
import { MIN_TOKEN_LENGTH } from "../../domain/limits.ts";
import { checkAddress } from "../../domain/network-address.ts";
import { secretsEqual } from "../../shared/crypto.ts";
import { resolveUserPath } from "../filesystem/user-path.ts";
import { DEFAULT_STATE_DIR } from "./defaults.ts";

/** Validates with a schema; all issues become one ConfigError. zod never echoes input values. */
export function parseConfig<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const problems = result.error.issues.map(
    (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
  );
  throw new ConfigError(problems.join("; "));
}

export const labelSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,32}$/, "must be 1-32 characters of A-Z a-z 0-9 _ . -");

export const tokenSchema = z
  .string()
  .min(MIN_TOKEN_LENGTH, `must be at least ${MIN_TOKEN_LENGTH} characters (openssl rand -hex 32)`)
  .regex(/^[A-Za-z0-9._~+/=-]+$/, "must not contain spaces or punctuation other than ._~+/=-");

export function intInRange(min: number, max: number) {
  return z.number().int().min(min).max(max);
}

/** A loopback or Tailscale IP literal, normalized. */
export const addressSchema = z.string().transform((value, ctx) => {
  const check = checkAddress(value);
  if (check.ok) return check.address;
  ctx.addIssue({ code: "custom", message: check.reason });
  return z.NEVER;
});

/** A file under ~/.local/state/orca-worker unless configured otherwise. */
export function statePathSchema(fileName: string) {
  return z
    .string()
    .min(1)
    .optional()
    .transform((value) => resolveUserPath(value ?? path.join(DEFAULT_STATE_DIR, fileName)));
}

type CredentialLike = { readonly label: string; readonly token: string };

/** Labels and tokens must be unique across every credential list of a config. */
export function requireUniqueCredentials(
  lists: Readonly<Record<string, readonly CredentialLike[]>>,
  ctx: z.RefinementCtx,
): void {
  const seen: CredentialLike[] = [];
  for (const [key, entries] of Object.entries(lists)) {
    entries.forEach((entry, index) => {
      if (seen.some((other) => other.label === entry.label)) {
        ctx.addIssue({ code: "custom", path: [key, index, "label"], message: "duplicate label" });
      }
      if (seen.some((other) => secretsEqual(other.token, entry.token))) {
        ctx.addIssue({ code: "custom", path: [key, index, "token"], message: "duplicate token" });
      }
      seen.push(entry);
    });
  }
}
