import { z } from "zod";
import type { Credential } from "../../application/server/credentials.ts";
import type { ServerSettings } from "../../application/server/settings.ts";
import { MAX_CREDENTIALS, TIMEOUT_DEFAULT_S, TIMEOUT_MAX_S } from "../../domain/limits.ts";
import { readPrivateJson } from "../filesystem/private-json.ts";
import { resolveUserPath } from "../filesystem/user-path.ts";
import { isPassphraseHash } from "../security/argon2-passphrases.ts";
import { DEFAULT_PORT, RESERVED_PORTS } from "./defaults.ts";
import {
  addressSchema,
  intInRange,
  labelSchema,
  parseConfig,
  requireUniqueCredentials,
  statePathSchema,
  tokenDigestSchema,
} from "./schemas.ts";

const credentialSchema = z.strictObject({ label: labelSchema, sha256: tokenDigestSchema });

export const agentEntrySchema = z.strictObject({
  label: labelSchema,
  sha256: tokenDigestSchema,
  allow_from: z.array(addressSchema).min(1).max(8),
});
export type AgentEntry = z.input<typeof agentEntrySchema>;

const portSchema = z
  .number()
  .int()
  .refine((port) => port === 0 || (port >= 1024 && port <= 65535), "must be between 1024 and 65535")
  .refine((port) => !RESERVED_PORTS.includes(port), "is reserved for orca serve");

const serverConfigSchema = z
  .strictObject({
    bind: z.array(addressSchema).min(1).default(["127.0.0.1"]),
    port: portSchema.default(DEFAULT_PORT),
    tokens: z.array(credentialSchema).max(MAX_CREDENTIALS).default([]),
    agents: z.array(agentEntrySchema).max(MAX_CREDENTIALS).default([]),
    dashboard: z
      .strictObject({
        passphrase_hash: z
          .string()
          .refine((hash) => hash === "" || isPassphraseHash(hash), {
            error: "must come from `orca-worker hash-passphrase`",
          })
          .default(""),
        session_ttl_s: intInRange(60, 86_400).default(3600),
      })
      .prefault({}),
    audit_path: statePathSchema("audit.jsonl"),
    admin_socket: statePathSchema("admin.sock").refine(
      (file) => Buffer.byteLength(file) <= 100,
      "is too long for a Unix socket path (100 bytes)",
    ),
    timeout: z
      .strictObject({
        default_s: intInRange(1, TIMEOUT_MAX_S).optional(),
        max_s: intInRange(1, TIMEOUT_MAX_S).default(TIMEOUT_MAX_S),
      })
      .prefault({}),
    verify_tailscale: z.boolean().default(true),
  })
  .superRefine((raw, ctx) => {
    requireUniqueCredentials({ tokens: raw.tokens, agents: raw.agents }, ctx);
    if (raw.timeout.default_s !== undefined && raw.timeout.default_s > raw.timeout.max_s) {
      ctx.addIssue({ code: "custom", path: ["timeout", "default_s"], message: "exceeds max_s" });
    }
  })
  .transform((raw) => ({
    bind: [...new Set(raw.bind)],
    port: raw.port,
    tokens: raw.tokens.map(toCredential),
    agents: raw.agents.map((entry) => ({
      ...toCredential(entry),
      allowFrom: [...new Set(entry.allow_from)],
    })),
    dashboard: {
      passphraseHash: raw.dashboard.passphrase_hash,
      sessionTtlS: raw.dashboard.session_ttl_s,
    },
    auditPath: raw.audit_path,
    adminSocket: raw.admin_socket,
    timeout: {
      defaultS: raw.timeout.default_s ?? Math.min(TIMEOUT_DEFAULT_S, raw.timeout.max_s),
      maxS: raw.timeout.max_s,
    },
    verifyTailscale: raw.verify_tailscale,
  }));

function toCredential({ label, sha256 }: z.output<typeof credentialSchema>): Credential {
  return { label, digest: Buffer.from(sha256, "hex") };
}

export function parseServerConfig(raw: unknown, path = "(inline)"): ServerSettings {
  return { path, ...parseConfig(serverConfigSchema, raw) };
}

export function loadServerConfig(file: string): ServerSettings {
  const path = resolveUserPath(file);
  return parseServerConfig(readPrivateJson(path, "create it with `orca-worker init`"), path);
}
