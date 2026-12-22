/**
 * Stand-in for `orca`. Each call appends its argv, cwd and visible ORCA_* variable names to
 * $FAKE_ORCA_DIR/calls.jsonl and prints the argv as JSON. $FAKE_ORCA_DIR/behavior.json can change
 * stdout, stderr, the exit code and add a delay or a grandchild process. `terminal show` answers
 * from $FAKE_ORCA_DIR/terminals.json, which maps handles to `<repo id>::<path>`.
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface Behavior {
  stdout?: string;
  stderr?: string;
  exit?: number;
  sleep?: number;
  spawn_child?: boolean;
}

const state = process.env.FAKE_ORCA_DIR ?? "";
const argv = process.argv.slice(2);
const behavior = readState<Behavior>("behavior.json");
const isLookup = argv[0] === "terminal" && argv[1] === "show";

const record: Record<string, unknown> = {
  argv,
  pid: process.pid,
  cwd: process.cwd(),
  orca_env: Object.keys(process.env)
    .filter((key) => key.startsWith("ORCA_"))
    .sort(),
};
if (behavior.spawn_child) {
  // A grandchild in the same process group: a timeout must kill it too.
  const child = Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  child.unref();
  record.child_pid = child.pid;
}
fs.appendFileSync(path.join(state, "calls.jsonl"), `${JSON.stringify(record)}\n`);

if (isLookup && behavior.stdout === undefined) {
  const handle = argv[argv.indexOf("--terminal") + 1] ?? "";
  const worktreeId = readState<Record<string, string>>("terminals.json")[handle];
  const answer = worktreeId
    ? { ok: true, result: { terminal: { handle, worktreeId } } }
    : { ok: false, error: { code: "terminal_handle_stale" } };
  process.stdout.write(JSON.stringify(answer));
  process.exit(worktreeId ? 0 : 1);
}

process.stdout.write(behavior.stdout ?? JSON.stringify({ argv }));
process.stderr.write(behavior.stderr ?? "");
if (behavior.sleep) await Bun.sleep(behavior.sleep * 1000);
process.exit(behavior.exit ?? 0);

function readState<T extends object>(name: string): Partial<T> {
  try {
    return JSON.parse(fs.readFileSync(path.join(state, name), "utf8"));
  } catch {
    return {};
  }
}
