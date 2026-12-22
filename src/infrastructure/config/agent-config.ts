import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { AgentSettings } from "../../application/agent/settings.ts";
import {
  allowlistHash,
  REPO_ID_PATTERN,
  type Repo,
  type RepoPolicy,
} from "../../domain/argv/repo-policy.ts";
import { TIMEOUT_MAX_S } from "../../domain/limits.ts";
import { checkAddress } from "../../domain/network-address.ts";
import { TOKEN_PATTERN } from "../../domain/token.ts";
import { readPrivateJson } from "../filesystem/private-json.ts";
import { resolveRealPath } from "../filesystem/real-path.ts";
import { expandHome, resolveUserPath } from "../filesystem/user-path.ts";
import { DEFAULT_PORT } from "./defaults.ts";
import { intInRange, labelSchema, parseConfig, statePathSchema } from "./schemas.ts";

const SERVER_URL_HINT = "must look like ws://<server Tailscale IP>:<port>/agent";

/** IP literals only: a DNS name could resolve outside the tailnet. */
const serverUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: "custom", message: SERVER_URL_HINT });
    return z.NEVER;
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const plain = !url.username && !url.password && !url.search && !url.hash;
  const check = checkAddress(host);
  if ((url.protocol !== "ws:" && url.protocol !== "wss:") || url.pathname !== "/agent" || !plain) {
    ctx.addIssue({ code: "custom", message: SERVER_URL_HINT });
    return z.NEVER;
  }
  if (!check.ok) {
    ctx.addIssue({ code: "custom", message: check.reason });
    return z.NEVER;
  }
  return url.toString();
});

const orcaBinSchema = z
  .string()
  .min(1)
  .refine((value) => !value.includes("\0"), "must not contain NUL")
  .transform((value) => (value.includes("/") ? expandHome(value) : value))
  .refine(
    (value) => !value.includes("/") || path.isAbsolute(value),
    "must be a command name or an absolute path",
  );

const repoSchema = z.strictObject({
  id: z.string().regex(REPO_ID_PATTERN, "must be the repo id from `orca repo list --json`"),
  path: z.string().min(1),
  worktree_roots: z.array(z.string().min(1)).default([]),
});

const agentConfigSchema = z
  .strictObject({
    server: serverUrlSchema,
    label: labelSchema,
    token: z.string().regex(TOKEN_PATTERN, "must come from `orca-worker init-agent`"),
    orca_bin: orcaBinSchema.default("orca"),
    repos: z.array(repoSchema).default([]),
    timeout_max_s: intInRange(1, TIMEOUT_MAX_S).default(TIMEOUT_MAX_S),
    max_concurrent: intInRange(1, 32).default(8),
    audit_path: statePathSchema("agent-audit.jsonl"),
  })
  .transform((raw, ctx) => {
    const repos = new Map<string, Repo>();
    raw.repos.forEach((entry, index) => {
      const at = (...rest: (string | number)[]) => ["repos", index, ...rest];
      if (repos.has(entry.id)) {
        ctx.addIssue({ code: "custom", path: at("id"), message: "duplicate repo id" });
        return;
      }
      const root = realDirectory(entry.path, { mustExist: true });
      if (typeof root !== "string") {
        ctx.addIssue({ code: "custom", path: at("path"), message: root.error });
        return;
      }
      const roots = [root];
      entry.worktree_roots.forEach((item, rootIndex) => {
        const real = realDirectory(item, { mustExist: false });
        if (typeof real === "string") {
          if (!roots.includes(real)) roots.push(real);
        } else {
          ctx.addIssue({
            code: "custom",
            path: at("worktree_roots", rootIndex),
            message: real.error,
          });
        }
      });
      repos.set(entry.id, { id: entry.id, path: root, roots });
    });
    const policy: RepoPolicy = {
      repos,
      roots: [...new Set([...repos.values()].flatMap((repo) => repo.roots))].sort(),
      resolvePath: resolveRealPath,
    };
    return {
      server: raw.server,
      label: raw.label,
      token: raw.token,
      orcaBin: raw.orca_bin,
      policy,
      timeoutMaxS: raw.timeout_max_s,
      maxConcurrent: raw.max_concurrent,
      auditPath: raw.audit_path,
      allowlistHash: allowlistHash(policy),
    };
  });

export function parseAgentConfig(raw: unknown, file = "(inline)"): AgentSettings {
  return { path: file, ...parseConfig(agentConfigSchema, raw) };
}

export function loadAgentConfig(file: string): AgentSettings {
  const resolved = resolveUserPath(file);
  const hint = `create it with \`orca-worker init-agent --server ws://<server>:${DEFAULT_PORT}/agent\``;
  return parseAgentConfig(readPrivateJson(resolved, hint), resolved);
}

/** Real path of an absolute directory. `/` is never allowed as a root. */
function realDirectory(
  value: string,
  { mustExist }: { mustExist: boolean },
): string | { error: string } {
  const expanded = expandHome(value);
  if (!path.isAbsolute(expanded)) return { error: "must be an absolute path" };
  let real: string;
  try {
    real = mustExist ? fs.realpathSync(expanded) : resolveRealPath(expanded);
  } catch {
    return { error: `cannot be resolved: ${expanded}` };
  }
  if (real === "/") return { error: "/ cannot be allowed" };
  if (mustExist && !fs.statSync(real).isDirectory())
    return { error: `is not a directory: ${real}` };
  return real;
}
