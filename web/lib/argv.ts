/** Reads orca arguments for display. What may run is decided on the server, never here. */
type Argv = readonly string[];

/** The words before the first flag: "worktree rm", "terminal send", "status". */
export function commandOf(argv: Argv): string {
  const flags = argv.findIndex((token) => token.startsWith("-"));
  return argv.slice(0, flags < 0 ? argv.length : flags).join(" ");
}

/** The value of `--flag value` or `--flag=value`. */
export function flagValue(argv: Argv, flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index >= 0) return argv[index + 1];
  return argv.find((token) => token.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

/** A flag and its value, or true for a flag without one. */
export type Flag = readonly [name: string, value: string | true];

/** Every flag in order, as the server reads them: a separate value never starts with `--`. */
export function flagsOf(argv: Argv): readonly Flag[] {
  const flags: Flag[] = [];
  for (let i = commandOf(argv).split(" ").length; i < argv.length; i++) {
    const token = argv[i] as string;
    const equals = token.indexOf("=");
    const next = argv[i + 1];
    if (equals >= 0) {
      flags.push([token.slice(0, equals), token.slice(equals + 1)]);
    } else if (next !== undefined && !next.startsWith("--")) {
      flags.push([token, next]);
      i += 1;
    } else {
      flags.push([token, true]);
    }
  }
  return flags;
}

/** The last folder of a path, or of a `path:` or `id:<repo>::` selector. */
export function folderName(selector: string): string | undefined {
  return selector
    .replace(/^path:|^id:.*?::/, "")
    .split("/")
    .findLast(Boolean);
}

/** The folder name behind `--worktree path:/a/b` or `--worktree id:<repo>::/a/b`. */
export function worktreeName(argv: Argv): string | undefined {
  const selector = flagValue(argv, "--worktree");
  return selector === undefined ? undefined : folderName(selector);
}

/** The arguments quoted the way a shell would need them. */
export function shellWords(argv: Argv): string[] {
  return argv.map((token) =>
    /^[\w@%+=:,./~-]+$/.test(token) ? token : `'${token.replaceAll("'", "'\\''")}'`,
  );
}
