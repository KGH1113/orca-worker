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

/** The folder name behind `--worktree path:/a/b` or `--worktree id:<repo>::/a/b`. */
export function worktreeName(argv: Argv): string | undefined {
  const selector = flagValue(argv, "--worktree");
  return selector
    ?.replace(/^path:|^id:.*?::/, "")
    .split("/")
    .findLast(Boolean);
}

/** The arguments quoted the way a shell would need them. */
export function shellWords(argv: Argv): string[] {
  return argv.map((token) =>
    /^[\w@%+=:,./~-]+$/.test(token) ? token : `'${token.replaceAll("'", "'\\''")}'`,
  );
}
