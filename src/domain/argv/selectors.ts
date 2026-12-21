import { hasControlCharacter } from "../../shared/text.ts";
import { notAllowed } from "./flags.ts";
import { REPO_ID_PATTERN, type RepoPolicy } from "./repo-policy.ts";

/** `id:<repo-id>` or an absolute path; anything else cannot be pinned to a repo. */
export function checkRepoSelector(flag: string, value: string, policy?: RepoPolicy): void {
  if (value.startsWith("id:")) {
    if (!isKnownRepo(value.slice(3), policy)) throw notAllowed(`${flag}: repo id not in allowlist`);
    return;
  }
  const file = pathOf(value);
  if (file === null) throw notAllowed(`${flag}: use id:<allowlisted id> or path:<absolute path>`);
  checkPath(flag, file, policy, policy?.roots);
}

/** `id:<repo-id>::<path>` or an absolute path; not branch:, name:, active, current, … */
export function checkWorktreeSelector(flag: string, value: string, policy?: RepoPolicy): void {
  for (const prefix of ["id:", "worktree:"]) {
    if (!value.startsWith(prefix)) continue;
    const [repoId = "", file] = value.slice(prefix.length).split(/::(.*)/s);
    if (file === undefined || !isKnownRepo(repoId, policy)) {
      throw notAllowed(`${flag}: repo id not in allowlist`);
    }
    checkPath(flag, file, policy, policy?.repos.get(repoId)?.roots);
    return;
  }
  const file = pathOf(value);
  if (file === null) throw notAllowed(`${flag}: use path:<absolute path> or id:<repo-id>::<path>`);
  checkPath(flag, file, policy, policy?.roots);
}

function pathOf(value: string): string | null {
  if (value.startsWith("path:")) return value.slice(5);
  return value.startsWith("/") ? value : null;
}

function isKnownRepo(id: string, policy?: RepoPolicy): boolean {
  return policy ? policy.repos.has(id) : REPO_ID_PATTERN.test(id);
}

/** Without a policy only the shape is checked; with one the real path must be inside a root. */
function checkPath(
  flag: string,
  file: string,
  policy?: RepoPolicy,
  roots: readonly string[] = [],
): void {
  if (!file.startsWith("/")) throw notAllowed(`${flag}: path must be absolute`);
  if (hasControlCharacter(file)) throw notAllowed(`${flag}: control character in path`);
  if (!policy) return;
  let real: string;
  try {
    real = policy.resolvePath(file);
  } catch {
    throw notAllowed(`${flag}: path cannot be resolved`);
  }
  if (!roots.some((root) => real === root || real.startsWith(`${root}/`))) {
    throw notAllowed(`${flag}: path outside repo allowlist`);
  }
}
