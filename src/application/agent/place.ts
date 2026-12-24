import type { Repo, RepoPolicy } from "../../domain/argv/repo-policy.ts";
import type { ValidCommand } from "../../domain/argv/validate-argv.ts";
import { clip } from "../../shared/text.ts";

const MAX_CHARS = 200;

/** The repo and workspace a command names, in words a person knows: "shop" or "shop / fix-43". */
export function placeOf({ flags }: ValidCommand, policy: RepoPolicy): string | undefined {
  const worktree = flags.get("--worktree");
  if (typeof worktree === "string") return worktreePlace(worktree, policy);
  const repo = flags.get("--repo");
  if (typeof repo !== "string") return undefined;
  const known = repo.startsWith("id:")
    ? policy.repos.get(repo.slice(3))
    : ownerOf(repo.replace(/^path:/, ""), policy);
  return known && clip(folder(known.path), MAX_CHARS);
}

/** `[id:]<repo id>::<path>` or a path. */
export function worktreePlace(selector: string, policy: RepoPolicy): string | undefined {
  const file = selector.replace(/^path:/, "").replace(/^[^/]*?::/, "");
  const repo = ownerOf(file, policy);
  if (!repo) return undefined;
  const name = folder(repo.path);
  const main = policy.resolvePath(file) === repo.path;
  return clip(main ? `${name} (기본 폴더)` : `${name} / ${folder(file)}`, MAX_CHARS);
}

function ownerOf(file: string, policy: RepoPolicy): Repo | undefined {
  let real: string;
  try {
    real = policy.resolvePath(file);
  } catch {
    return undefined;
  }
  return [...policy.repos.values()].find((repo) =>
    repo.roots.some((root) => real === root || real.startsWith(`${root}/`)),
  );
}

function folder(file: string): string {
  return file.split("/").findLast(Boolean) ?? file;
}
