import { z } from "zod";
import type { CallerCredential, Credential } from "../../application/server/credentials.ts";
import type { ServerSettings } from "../../application/server/settings.ts";
import { ACCESS_LEVELS } from "../../domain/access.ts";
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

/** Tokens from before access levels keep what they could do. */
const callerSchema = credentialSchema.extend({ access: z.enum(ACCESS_LEVELS).default("full") });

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

/** The address Discord hands out, and nothing that merely looks like it. */
const WEBHOOK_URL = /^https:\/\/discord\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,100}$/;

const notifySchema = z
  .strictObject({
    discord_webhook: z
      .string()
      .regex(
        WEBHOOK_URL,
        "must be a webhook URL that starts with https://discord.com/api/webhooks/",
      ),
    mention_user_id: z
      .string()
      .regex(/^\d{17,20}$/, "must be a Discord user id")
      .optional(),
    dashboard_url: z
      .string()
      .refine(isPlainWebUrl, "must be an http(s) URL without credentials, query or fragment")
      .optional(),
  })
  .transform((raw) => ({
    webhookUrl: raw.discord_webhook,
    mentionUserId: raw.mention_user_id ?? null,
    dashboardUrl: raw.dashboard_url ?? null,
  }));

const relaySchema = z.strictObject({
  url: z
    .string()
    .refine(isRelayUrl, "must be http://127.0.0.1:<port> or an https:// origin without a path"),
  token: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,128}$/, "must be 32-128 characters of A-Z a-z 0-9 _ -"),
});

const serverConfigSchema = z
  .strictObject({
    bind: z.array(addressSchema).min(1).default(["127.0.0.1"]),
    port: portSchema.default(DEFAULT_PORT),
    tokens: z.array(callerSchema).max(MAX_CREDENTIALS).default([]),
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
    notify: notifySchema.optional(),
    relay: relaySchema.optional(),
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
    tokens: raw.tokens.map(
      (entry): CallerCredential => ({ ...toCredential(entry), access: entry.access }),
    ),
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
    notify: raw.notify ?? null,
    relay: raw.relay ?? null,
    verifyTailscale: raw.verify_tailscale,
  }));

/** It goes into a Markdown link, so characters that end one are refused as well. */
function isPlainWebUrl(value: string): boolean {
  if (value.length > 200 || /[\s()<>[\]]/.test(value) || !URL.canParse(value)) return false;
  const { protocol, username, password, search, hash } = new URL(value);
  return /^https?:$/.test(protocol) && !username && !password && !search && !hash;
}

/** The token goes there with every request, so it may not cross a network in the clear. */
function isRelayUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname, origin } = new URL(value);
  if (value !== origin) return false;
  return protocol === "https:" || (protocol === "http:" && hostname === "127.0.0.1");
}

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
