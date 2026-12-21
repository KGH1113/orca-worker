/**
 * Stand-in for `orca`. Each call appends its argv, cwd and visible ORCA_* variable names to
 * $FAKE_ORCA_DIR/calls.jsonl and prints the argv as JSON. $FAKE_ORCA_DIR/behavior.json can change
 * stdout, stderr, the exit code and add a delay or a grandchild process.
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
let behavior: Behavior = {};
try {
  behavior = JSON.parse(fs.readFileSync(path.join(state, "behavior.json"), "utf8"));
} catch {
  // Default behavior.
}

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

process.stdout.write(behavior.stdout ?? JSON.stringify({ argv }));
process.stderr.write(behavior.stderr ?? "");
if (behavior.sleep) await Bun.sleep(behavior.sleep * 1000);
process.exit(behavior.exit ?? 0);
