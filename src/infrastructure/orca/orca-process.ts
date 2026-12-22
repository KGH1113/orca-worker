import * as os from "node:os";
import { z } from "zod";
import type { Location, OrcaExecutor, OrcaOutcome } from "../../application/ports/orca.ts";
import type { Target } from "../../domain/argv/validate-argv.ts";
import type { RunReport } from "../../domain/job.ts";
import { errorKind } from "../../shared/failure.ts";
import { isRecord } from "../../shared/json.ts";
import { resolveRealPath } from "../filesystem/real-path.ts";
import { capture } from "./capped-capture.ts";

const STDOUT_LIMIT_BYTES = 4 * 1024 * 1024;
const STDERR_LIMIT_BYTES = 1024 * 1024;
/** After orca exits, how long to wait for pipes a grandchild may still hold. */
const PIPE_DRAIN_MS = 5000;
const LOOKUP_TIMEOUT_S = 10;

/** How to ask orca where something is, and the part of its answer that says so. */
const LOOKUPS = {
  terminal: {
    argv: (handle: string) => ["terminal", "show", "--terminal", handle, "--json"],
    answer: z
      .object({
        result: z.object({ terminal: z.object({ handle: z.string(), worktreeId: z.string() }) }),
      })
      .transform(({ result: { terminal } }) => ({
        id: terminal.handle,
        worktrees: [terminal.worktreeId],
      })),
  },
  agent: {
    argv: (id: string) => ["agent", "show", "--id", id, "--json"],
    answer: z
      .object({
        result: z.object({
          orcaSessionId: z.string(),
          places: z.array(z.object({ worktreeId: z.string() })),
        }),
      })
      .transform(({ result: { orcaSessionId, places } }) => ({
        id: orcaSessionId,
        worktrees: places.map((place) => place.worktreeId),
      })),
  },
} as const;
/** People copy agent ids with this prefix; orca's JSON leaves it out. */
const AGENT_ID_PREFIX = /^orca_session_id:/;

/** orca error codes that mean the runtime is unreachable or not signed in. */
const UNAVAILABLE_CODES = new Set([
  "runtime_unavailable",
  "runtime_open_failed",
  "runtime_open_timeout",
  "app_not_found",
  "cli_not_found",
  "unauthorized",
  "runtime_access_denied",
]);

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Spawns `orca` with argv as an array — never through a shell — exactly once.
 * `ORCA_*` variables are removed and cwd is `/`, so the session context of whatever terminal
 * started the agent cannot leak into orca. On timeout the whole process group is killed.
 */
export class OrcaProcess implements OrcaExecutor {
  private readonly env: Record<string, string>;

  constructor(
    private readonly binary: string,
    baseEnv: Environment = process.env,
  ) {
    this.env = Object.fromEntries(
      Object.entries(baseEnv).filter(
        (entry): entry is [string, string] =>
          !entry[0].startsWith("ORCA_") && entry[1] !== undefined,
      ),
    );
  }

  /** The executable to spawn, or null when it cannot be found. */
  resolve(): string | null {
    return this.binary.includes("/")
      ? this.binary
      : Bun.which(this.binary, { PATH: this.env.PATH ?? "" });
  }

  async run(argv: readonly string[], timeoutS: number): Promise<OrcaOutcome> {
    const unavailable: OrcaOutcome = {
      kind: "unavailable",
      body: { ok: false, exit: null, stdout: "", stderr: "", ms: 0, error: "orca unavailable" },
    };
    const executable = this.resolve();
    if (!executable) return unavailable;

    const startedAt = performance.now();
    let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
      child = Bun.spawn([executable, ...argv], {
        cwd: "/",
        env: this.env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        // Own process group, so a timeout can kill orca and everything it started.
        detached: true,
      });
    } catch (error) {
      if (errorKind(error) === "E2BIG") return { kind: "bad_request", detail: "argv too large" };
      return unavailable;
    }

    const stdout = capture(child.stdout, STDOUT_LIMIT_BYTES);
    const stderr = capture(child.stderr, STDERR_LIMIT_BYTES);
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid);
    }, timeoutS * 1000);
    await child.exited;
    clearTimeout(killer);
    const [out, err] = await Promise.all([
      stdout.finish(PIPE_DRAIN_MS),
      stderr.finish(PIPE_DRAIN_MS),
    ]);

    const exit = timedOut ? null : exitCodeOf(child);
    const body: RunReport = {
      ok: !timedOut && exit === 0,
      exit,
      stdout: out.text,
      stderr: err.text,
      ms: Math.max(1, Math.round(performance.now() - startedAt)),
    };
    if (argv.includes("--json")) body.json_valid = parseJson(body.stdout) !== undefined;
    if (out.truncated || err.truncated) body.truncated = true;

    if (timedOut) return { kind: "timeout", body: { ...body, error: "timeout" } };
    if (reportsUnavailable(body)) {
      return { kind: "unavailable", body: { ...body, ok: false, error: "orca unavailable" } };
    }
    return { kind: "ran", body };
  }

  async locate({ kind, id }: Target): Promise<Location> {
    const lookup = LOOKUPS[kind];
    const outcome = await this.run(lookup.argv(id), LOOKUP_TIMEOUT_S);
    if (outcome.kind === "unavailable" || outcome.kind === "timeout") {
      return { kind: "unavailable", body: { ...outcome.body, error: "orca unavailable" } };
    }
    if (outcome.kind !== "ran" || !outcome.body.ok) return { kind: "unknown" };
    const answer = lookup.answer.safeParse(parseJson(outcome.body.stdout));
    if (!answer.success || answer.data.worktrees.length === 0) return { kind: "unknown" };
    // An alias could stand for something else by the time the command runs.
    if (answer.data.id !== id.replace(AGENT_ID_PREFIX, "")) return { kind: "unknown" };
    return { kind: "found", worktrees: answer.data.worktrees };
  }

  /** Repos registered in Orca as id → real path, or null when orca cannot be asked. */
  listRepos(): Map<string, string> | null {
    const executable = this.resolve();
    if (!executable) return null;
    try {
      const done = Bun.spawnSync([executable, "repo", "list", "--json"], {
        cwd: "/",
        env: this.env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: 30_000,
      });
      const repos = JSON.parse(done.stdout.toString()).result.repos as {
        id: string;
        path: string;
      }[];
      return new Map(repos.map((repo) => [repo.id, resolveRealPath(repo.path)]));
    } catch {
      return null;
    }
  }
}

function killProcessGroup(pid: number): void {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/** The exit code, or the negated signal number when orca was killed. */
function exitCodeOf(child: Bun.Subprocess): number | null {
  if (child.exitCode !== null) return child.exitCode;
  if (!child.signalCode) return null;
  const signals = os.constants.signals as Readonly<Record<string, number>>;
  return -(signals[child.signalCode] ?? 1);
}

/** The parsed document, or undefined when the text is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** orca reports its errors either as `{"error":{"code":…}}` on stdout or `error: <code>: …` on stderr. */
function reportsUnavailable(body: RunReport): boolean {
  if (body.exit === 0 || body.exit === null) return false;
  const document = parseJson(body.stdout);
  const code =
    (isRecord(document) && isRecord(document.error) ? document.error.code : undefined) ??
    /^error: ([a-z_]+):/m.exec(body.stderr)?.[1];
  return typeof code === "string" && UNAVAILABLE_CODES.has(code);
}
