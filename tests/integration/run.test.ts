import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { cleanup, Harness, setPlaces, TOKEN, until } from "../support/harness.ts";

afterAll(cleanup);

describe("POST /run", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.start();
  });
  afterAll(() => h.stop());
  afterEach(() => {
    h.behave({});
    h.resetOrcaCalls();
  });

  test("runs the allowed argv once, as given, without a shell, in / and without ORCA_*", async () => {
    const argv = [
      "worktree",
      "create",
      "--repo",
      "id:repo-1",
      "--name",
      "fix-43",
      "--prompt",
      "a; rm -rf / $(whoami) `id` | cat > /tmp/x && echo '\"' *",
      "--json",
    ];
    const response = await h.run(argv);
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ ok: true, exit: 0, json_valid: true });
    expect(JSON.parse(response.json.stdout)).toEqual({ argv });
    expect(response.json.ms).toBeNumber();
    expect(h.orcaCalls()).toMatchObject([{ argv, cwd: "/", orca_env: [] }]);
  });

  test("argv refused by the server never reaches the agent", async () => {
    const forced = await h.run(["worktree", "rm", "--worktree", `path:${h.l.worktree}`, "--force"]);
    expect(forced.status).toBe(403);
    expect(forced.json).toEqual({ ok: false, error: "argument not allowed", detail: "--force" });
    const verb = await h.run(["repo", "rm"]);
    expect(verb.status).toBe(403);
    expect(verb.json.error).toBe("verb not allowed");
    expect(h.orcaCalls()).toHaveLength(0);
  });

  test("the agent refuses paths outside its repo allowlist", async () => {
    const selectors = [
      `path:${h.l.outside}`,
      `path:${h.l.repo}/escape/x`,
      "path:/etc",
      `id:unknown-repo::${h.l.worktree}`,
    ];
    for (const selector of selectors) {
      const response = await h.run(["worktree", "show", "--worktree", selector]);
      expect(response.status).toBe(403);
      expect(response.json.error).toBe("argument not allowed");
    }
    expect(h.orcaCalls()).toHaveLength(0);
    const refusedByAgent = h.auditEntries().filter((entry) => entry.outcome === "rejected");
    expect(refusedByAgent.length).toBeGreaterThanOrEqual(selectors.length);
  });

  test("returns failures as they are and never retries", async () => {
    h.behave({ exit: 3, stdout: "", stderr: "boom" });
    const response = await h.run(["worktree", "create", "--repo", "id:repo-1", "--name", "dup"]);
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ ok: false, exit: 3, stderr: "boom" });
    expect(h.orcaCalls()).toHaveLength(1);
  });

  test("flags non-JSON output of --json calls and leaves it unchanged", async () => {
    h.behave({ stdout: "warning: not json" });
    const withJson = await h.run(["status", "--json"]);
    expect(withJson.json).toMatchObject({
      ok: true,
      stdout: "warning: not json",
      json_valid: false,
    });
    const withoutJson = await h.run(["status"]);
    expect(withoutJson.json.stdout).toBe("warning: not json");
    expect(withoutJson.json).not.toHaveProperty("json_valid");
  });

  test("a timeout kills the whole process group", async () => {
    h.behave({ sleep: 30, spawn_child: true });
    const startedAt = Date.now();
    const response = await h.run(["status"], { timeout_s: 1 });
    expect(Date.now() - startedAt).toBeLessThan(8000);
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ ok: false, exit: null, error: "timeout" });
    const [call] = h.orcaCalls();
    expect(call?.child_pid).toBeGreaterThan(0);
    await until(() => !isAlive(call?.child_pid), 3000, "grandchild to die");
  });

  test("reports an unreachable Orca runtime as 503 orca unavailable", async () => {
    h.behave({
      exit: 1,
      stdout: JSON.stringify({ ok: false, error: { code: "runtime_unavailable" } }),
    });
    const fromJson = await h.run(["status", "--json"]);
    expect(fromJson.status).toBe(503);
    expect(fromJson.json).toMatchObject({ ok: false, error: "orca unavailable" });

    h.behave({ exit: 1, stdout: "", stderr: "error: unauthorized: sign in first\n" });
    expect((await h.run(["status"])).status).toBe(503);

    h.behave({ exit: 1, stdout: "", stderr: "error: something_else: nope\n" });
    expect((await h.run(["status"])).status).toBe(200);
    expect(h.orcaCalls()).toHaveLength(3);
  });

  test("malformed bodies are 400", async () => {
    const detailOf = async (body: unknown, headers?: Record<string, string>) => {
      const response = await h.request("POST", "/run", { token: TOKEN, body, headers });
      expect(response.status).toBe(400);
      expect(response.json.error).toBe("bad request");
      return response.json.detail as string;
    };
    expect(await detailOf({ argv: ["status"] }, { "content-type": "text/plain" })).toContain(
      "Content-Type",
    );
    expect(await detailOf("{not json")).toContain("JSON");
    expect(await detailOf("[1]")).toContain("object");
    expect(await detailOf({ argv: ["status"], shell: true })).toBe("unknown field: shell");
    expect(await detailOf({ argv: [] })).toContain("argv");
    expect(await detailOf({ argv: "status" })).toContain("argv");
    expect(await detailOf({ argv: ["status", 1] })).toContain("strings");
    expect(await detailOf({ argv: ["status", "a\u0000b"] })).toContain("NUL");
    expect(await detailOf('{"argv":["status","\\ud800"]}')).toContain("Unicode");
    expect(await detailOf({ argv: ["status"], timeout_s: -1 })).toContain("timeout_s");
    expect(await detailOf({ argv: ["status"], timeout_s: "10" })).toContain("timeout_s");
    expect(await detailOf({ argv: Array(300).fill("x") })).toContain("too many");
    expect(await detailOf({ argv: ["status", "x".repeat(300 * 1024)] })).toContain("too large");
    expect(h.orcaCalls()).toHaveLength(0);
  });

  /** Every command that names a terminal or an agent, by the flag that does. */
  const commandsFor = (id: string): Record<string, string[][]> => ({
    "--terminal": [
      ["terminal", "send", "--terminal", id, "--text", "make test", "--enter"],
      ["terminal", "read", "--terminal", id, "--json"],
      ["terminal", "close", "--terminal", id],
    ],
    "--id": [
      ["agent", "send", "--id", id, "--text", "go on"],
      ["agent", "read", "--id", id, "--json"],
    ],
  });
  /** What orca was told to do, without the questions where something is. */
  const ran = () =>
    h
      .orcaCalls()
      .map(({ argv }) => argv as string[])
      .filter(([, verb]) => verb !== "show");

  test("terminals and agents are only reached in an allowed repo", async () => {
    setPlaces(h.l, {
      inside: [`repo-1::${h.l.worktree}`],
      foreign: [`repo-2::${h.l.worktree}`],
      escaped: [`repo-1::${h.l.outside}`],
    });
    const refusals = {
      foreign: () => "repo id not in allowlist",
      escaped: () => "path outside repo allowlist",
      missing: (flag: string) => `no such ${flag === "--id" ? "agent" : "terminal"}`,
    };
    for (const [id, reason] of Object.entries(refusals)) {
      for (const [flag, commands] of Object.entries(commandsFor(id))) {
        const json = { error: "argument not allowed", detail: `${flag}: ${reason(flag)}` };
        for (const argv of commands) expect(await h.run(argv)).toMatchObject({ status: 403, json });
      }
    }
    expect(ran()).toEqual([]);

    const allowed = Object.values(commandsFor("inside")).flat();
    for (const argv of allowed) expect((await h.run(argv)).status).toBe(200);
    expect(ran()).toEqual(allowed);
  });

  test("an agent that is also open outside the allowlist, or nowhere, is out of reach", async () => {
    const here = `repo-1::${h.l.worktree}`;
    setPlaces(h.l, { shared: [here, `repo-2::${h.l.worktree}`], closed: [], mine: [here] });
    const read = (id: string) => h.run(["agent", "read", "--id", id]);
    expect((await read("shared")).status).toBe(403);
    expect((await read("closed")).status).toBe(403);
    expect(ran()).toEqual([]);
    // Orca's "Copy Session ID" adds a prefix.
    expect((await read("orca_session_id:mine")).status).toBe(200);
  });

  test("when Orca cannot say where something is, nothing is sent to it", async () => {
    const commands = Object.values(commandsFor("active")).flat();
    const statuses = async () => {
      const responses = [];
      for (const argv of commands) responses.push((await h.run(argv)).status);
      return new Set(responses);
    };
    // An alias: orca answers for whichever one it stands for right now.
    const worktreeId = `repo-1::${h.l.worktree}`;
    const terminal = { handle: "term_1", worktreeId };
    const result = { terminal, orcaSessionId: "session-1", places: [{ worktreeId }] };
    h.behave({ stdout: JSON.stringify({ ok: true, result }) });
    expect(await statuses()).toEqual(new Set([403]));
    h.behave({ stdout: "not json" });
    expect(await statuses()).toEqual(new Set([403]));
    h.behave({ stdout: '{"ok":false,"error":{"code":"runtime_unavailable"}}', exit: 1 });
    expect(await statuses()).toEqual(new Set([503]));
    expect(ran()).toEqual([]);
  });

  test("unknown routes are 404 and wrong methods 405 with Allow", async () => {
    const unknown = await h.request("GET", "/nope");
    expect(unknown.status).toBe(404);
    expect(unknown.json).toEqual({ ok: false, error: "not found" });
    const wrongMethod = await h.request("GET", "/run", { token: TOKEN });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");
    expect((await h.request("DELETE", "/health", { token: TOKEN })).status).toBe(405);
  });

  test("concurrent requests keep audit lines intact; beyond max_concurrent the agent answers 429", async () => {
    h.behave({ sleep: 0.3 });
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        h.run(["worktree", "create", "--repo=id:repo-1", `--name=${i}`, "--comment=".padEnd(500)]),
      ),
    );
    expect(h.auditEntries().length).toBeGreaterThan(0); // every line parsed
    const ok = responses.filter((response) => response.status === 200);
    const busy = responses.filter((response) => response.status === 429);
    expect(ok).toHaveLength(8);
    expect(busy).toHaveLength(4);
    for (const response of busy) expect(response.json).toEqual({ ok: false, error: "agent busy" });
    expect(h.orcaCalls()).toHaveLength(8);
  });
});

function isAlive(pid: unknown): boolean {
  if (typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
