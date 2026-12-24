/**
 * End-to-end smoke test through a running server, the same path a caller takes: worktree create →
 * terminal send → worktree show, and with --request-rm also terminal close and a `worktree rm`
 * that must only be queued (202).
 *
 *   bun run smoke --repo id:<Orca repo id> [--name <name>] [--agent claude] [--request-rm]
 *                 [--url http://<server>:47831] [--token-stdin]
 *   bun run smoke --read-only [--url …] [--token-stdin]
 *
 * Token: --token-stdin (first line of stdin), else $ORCA_WORKER_TOKEN. The config only has hashes.
 * URL: --url, else $ORCA_WORKER_URL, else the first bind address and port of $ORCA_WORKER_CONFIG /
 * ~/.config/orca-worker/config.json.
 *
 * With --repo this creates a real worktree and starts an agent in it. Use a throwaway test repo.
 * --read-only changes nothing: it checks that server, agent and Orca answer, e.g. after an update.
 */
import * as fs from "node:fs";
import { parseArgs } from "node:util";
import { resolveUserPath } from "../src/infrastructure/filesystem/user-path.ts";
import { isRecord } from "../src/shared/json.ts";

type Json = Record<string, unknown>;

interface Response {
  status: number;
  body: Json;
}

const { values: options } = parseArgs({
  options: {
    repo: { type: "string" },
    name: { type: "string", default: `orca-worker-smoke-${Date.now().toString(36)}` },
    agent: { type: "string", default: "claude" },
    prompt: {
      type: "string",
      default:
        "This is an automated orca-worker smoke test. Do not edit, create or delete files and " +
        "do not run commands. Reply only with: smoke ok",
    },
    text: {
      type: "string",
      default: "orca-worker smoke test steering message. Reply only with: ack",
    },
    "create-timeout": { type: "string", default: "600" },
    "request-rm": { type: "boolean", default: false },
    "read-only": { type: "boolean", default: false },
    url: { type: "string" },
    "token-stdin": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (options.help || (!options.repo && !options["read-only"])) {
  const header = fs.readFileSync(import.meta.path, "utf8").split("*/")[0] ?? "";
  console.log(header.replace(/^\/\*\*|^ \* ?/gm, "").trim());
  process.exit(options.help ? 0 : 2);
}
const config = readConfig();
const token = await readToken();
const baseUrl = (options.url ?? process.env.ORCA_WORKER_URL ?? defaultUrl()).replace(/\/$/, "");

if (options["read-only"]) {
  console.log(`orca-worker ${baseUrl}  read-only`);
  await count("server", ["help"]);
  await count("agent and Orca", ["repo", "list", "--json"], "repos");
  await count("worktrees", ["worktree", "list", "--json"], "worktrees");
  await count("agents", ["agent", "list", "--json"], "agents");
  console.log("\n✓ everything answers");
  process.exit(0);
}
const repo = options.repo as string;

console.log(`orca-worker ${baseUrl}  repo ${repo}  name ${options.name}`);
const created = await step(
  "1/3 worktree create",
  [
    "worktree",
    "create",
    "--repo",
    repo,
    "--name",
    options.name,
    "--agent",
    options.agent,
    "--surface",
    "terminal",
    "--prompt",
    options.prompt,
    "--setup",
    "skip",
    "--json",
  ],
  Number(options["create-timeout"]),
);
const document = parseJson(String(created.stdout ?? ""));
const terminal = findValue(
  document,
  (_, value) => typeof value === "string" && value.startsWith("term_"),
);
const worktree = findValue(
  document,
  (keys, value) =>
    typeof value === "string" &&
    keys.at(-1) === "path" &&
    keys.slice(0, -1).some((key) => String(key).toLowerCase().includes("worktree")),
);
if (typeof terminal !== "string" || typeof worktree !== "string") {
  abort("the create result has no terminal handle or worktree path");
}
console.log(`  → worktree ${worktree}\n  → terminal ${terminal}`);

await step("2/3 terminal send", [
  "terminal",
  "send",
  "--terminal",
  terminal,
  "--text",
  options.text,
  "--enter",
  "--json",
]);
const shown = await step("3/3 worktree show", [
  "worktree",
  "show",
  "--worktree",
  `path:${worktree}`,
  "--json",
]);
if (shown.json_valid === false) abort("worktree show did not return JSON");
console.log("\n✓ smoke test passed: create → send → show");

if (options["request-rm"]) {
  await step("cleanup 1/2 terminal close", ["terminal", "close", "--terminal", terminal, "--json"]);
  const queued = await step(
    "cleanup 2/2 worktree rm (must only be queued)",
    ["worktree", "rm", "--worktree", `path:${worktree}`],
    undefined,
    202,
  );
  const id = String(queued.pending);
  console.log(`\npending ${id} (approve within 600 s)`);
  console.log(`  on the server:  orca-worker approve ${id}`);
  console.log(`  in a browser:   ${baseUrl}/dashboard`);
} else {
  console.log("clean up with --request-rm, or send worktree rm and approve it");
}

/** One read-only call. Prints how much came back, not what: lists quote other conversations. */
async function count(title: string, argv: string[], rows?: string): Promise<void> {
  const { status, body } = await run(argv);
  if (status !== 200 || body.ok !== true) {
    abort(`${title}: HTTP ${status} ${body.error ?? ""} ${body.detail ?? ""}`.trim());
  }
  const answer: unknown = rows ? JSON.parse(String(body.stdout)) : undefined;
  const result = isRecord(answer) && isRecord(answer.result) ? answer.result : {};
  const found = rows && Array.isArray(result[rows]) ? `${result[rows].length} ` : "";
  console.log(`  ${title}: ${found}ok, ${body.ms} ms`);
}

async function step(
  title: string,
  argv: string[],
  timeoutS?: number,
  expected = 200,
): Promise<Json> {
  console.log(`\n▶ ${title}\n  argv ${JSON.stringify(argv)}`);
  const { status, body } = await run(argv, timeoutS);
  const { stdout, stderr, ...rest } = body;
  console.log(`  HTTP ${status} ${JSON.stringify(rest)}`);
  for (const [name, value] of Object.entries({ stdout, stderr })) {
    const text = String(value ?? "").trim();
    if (text) console.log(`  ${name}: ${text.length <= 600 ? text : `${text.slice(0, 600)} …`}`);
  }
  if (status !== expected || (expected === 200 && body.ok !== true)) abort(`${title} failed`);
  return body;
}

async function run(argv: string[], timeoutS?: number): Promise<Response> {
  const response = await fetch(`${baseUrl}/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(timeoutS ? { argv, timeout_s: timeoutS } : { argv }),
    signal: AbortSignal.timeout(((timeoutS ?? 120) + 60) * 1000),
    // Bun's default fetch timeout is shorter than a worktree create may take.
    timeout: false,
  } as RequestInit);
  const body: unknown = await response.json();
  return { status: response.status, body: isRecord(body) ? body : {} };
}

function readConfig(): Json {
  const file = resolveUserPath(
    process.env.ORCA_WORKER_CONFIG ?? "~/.config/orca-worker/config.json",
  );
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function readToken(): Promise<string> {
  if (options["token-stdin"]) return ((await Bun.stdin.text()).split("\n")[0] ?? "").trim();
  return process.env.ORCA_WORKER_TOKEN || abort("no token: use --token-stdin or ORCA_WORKER_TOKEN");
}

function defaultUrl(): string {
  const host =
    Array.isArray(config.bind) && typeof config.bind[0] === "string" ? config.bind[0] : "127.0.0.1";
  const port = typeof config.port === "number" ? config.port : 47831;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return abort("worktree create did not print JSON");
  }
}

/** Depth-first search for the first scalar matching `test`. */
function findValue(
  node: unknown,
  test: (keys: (string | number)[], value: unknown) => boolean,
  keys: (string | number)[] = [],
): unknown {
  if (Array.isArray(node)) {
    for (const [index, child] of node.entries()) {
      const found = findValue(child, test, [...keys, index]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (isRecord(node)) {
    for (const [key, child] of Object.entries(node)) {
      const found = findValue(child, test, [...keys, key]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return test(keys, node) ? node : undefined;
}

function abort(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}
