/** The worktree a request targets, or the whole command when it names none. */
export function targetOf(argv: readonly string[]): string {
  const index = argv.indexOf("--worktree");
  const inline = argv.find((token) => token.startsWith("--worktree="));
  const selector = index >= 0 ? argv[index + 1] : inline?.slice("--worktree=".length);
  return selector?.replace(/^path:|^(?:id|worktree):.*?::/, "") ?? argv.join(" ");
}

export function baseName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

/** argv as one readable line; only for display, never executed. */
export function commandLine(argv: readonly string[]): string {
  return argv.map((token) => (/^[\w@%+=:,./-]+$/.test(token) ? token : quote(token))).join(" ");
}

export function minutes(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "2030-01-31T05:12:48+09:00" → "05:12:48" */
export function clockTime(timestamp: string): string {
  return timestamp.slice(11, 19);
}

export function duration(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)}초`;
}

function quote(token: string): string {
  return `'${token.replaceAll("'", "'\\''")}'`;
}
