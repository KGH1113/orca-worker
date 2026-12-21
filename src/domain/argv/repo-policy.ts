import { sha256Hex } from "../../shared/crypto.ts";
import { canonicalJson } from "../../shared/json.ts";
import { COMMANDS_HASH } from "./command-table.ts";

export const REPO_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface Repo {
  readonly id: string;
  /** Real path of the repository root. */
  readonly path: string;
  /** Real paths under which worktrees of this repo may live (the root plus worktree_roots). */
  readonly roots: readonly string[];
}

/** Which repos callers may touch. Only the agent has one: it owns the file system. */
export interface RepoPolicy {
  readonly repos: ReadonlyMap<string, Repo>;
  readonly roots: readonly string[];
  /** Resolves symlinks and `..` of a path that may not exist yet. Throws when it cannot. */
  readonly resolvePath: (file: string) => string;
}

/** Fingerprint of the effective allowlist (command table + repo policy); exposes no paths. */
export function allowlistHash(policy: Pick<RepoPolicy, "repos">): string {
  const repos = [...policy.repos.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((repo) => ({ id: repo.id, path: repo.path, roots: [...repo.roots].sort() }));
  return `sha256:${sha256Hex(canonicalJson({ commands: COMMANDS_HASH, repos }))}`;
}
