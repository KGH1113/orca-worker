import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function expandHome(file: string): string {
  if (file === "~") return os.homedir();
  return file.startsWith("~/") ? path.join(os.homedir(), file.slice(2)) : file;
}

/** Absolute path with `~` expanded. */
export function resolveUserPath(file: string): string {
  return path.resolve(expandHome(file));
}

export function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
