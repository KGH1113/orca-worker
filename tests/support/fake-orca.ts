/**
 * Stand-in for `orca`. Each call appends its argv, cwd and visible ORCA_* variable names to
 * $FAKE_ORCA_DIR/calls.jsonl and prints the argv as JSON. $FAKE_ORCA_DIR/behavior.json can change
 * stdout, stderr, the exit code and add a delay or a grandchild process, for all commands or, under
 * `commands`, for one of them ("agent wait"). `terminal show` and `agent show` answer from
 * $FAKE_ORCA_DIR/places.json: id → worktrees as `<repo id>::<path>`.
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface Behavior {
  stdout?: string;
  stderr?: string;
  exit?: number;
  sleep?: number;
  spawn_child?: boolean;
  commands?: Record<string, Behavior>;
}

const state = process.env.FAKE_ORCA_DIR ?? "";
const argv = process.argv.slice(2);
const general = readState<Behavior>("behavior.json");
const behavior = { ...general, ...general.commands?.[argv.slice(0, 2).join(" ")] };
const isLookup = (argv[0] === "terminal" || argv[0] === "agent") && argv[1] === "show";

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
  const id = (argv[3] ?? "").replace("orca_session_id:", "");
  const places = readState<Record<string, string[]>>("places.json")[id];
  const result = places && {
    terminal: { handle: id, worktreeId: places[0] },
    orcaSessionId: id,
    places: places.map((worktreeId) => ({ worktreeId })),
  };
  process.stdout.write(JSON.stringify(result ? { ok: true, result } : { ok: false }));
  process.exit(result ? 0 : 1);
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
