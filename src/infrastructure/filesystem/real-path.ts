import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Like realpath(3), but tolerates components that do not exist yet.
 *
 * Symlinks and `..` are resolved one component at a time. Removing `..` textually first would let
 * `<allowed>/link/..` appear to stay inside an allowed root while pointing elsewhere.
 * Throws on symlink loops.
 */
export function resolveRealPath(input: string): string {
  const resolved = new Map<string, string | null>();

  const walk = (base: string, rest: string, depth: number): string => {
    if (depth > 40) throw new Error("ELOOP");
    let current = rest.startsWith("/") ? "/" : base;
    for (const name of rest.split("/")) {
      if (name === "" || name === ".") continue;
      if (name === "..") {
        current = path.dirname(current);
        continue;
      }
      const next = current === "/" ? `/${name}` : `${current}/${name}`;
      if (!isSymlink(next)) {
        current = next;
        continue;
      }
      if (resolved.has(next)) {
        const target = resolved.get(next);
        if (target == null) throw new Error("ELOOP");
        current = target;
        continue;
      }
      resolved.set(next, null);
      current = walk(current, fs.readlinkSync(next), depth + 1);
      resolved.set(next, current);
    }
    return current;
  };

  return walk("/", input, 0);
}

function isSymlink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}
