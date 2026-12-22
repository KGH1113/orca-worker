import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { cleanup, Harness, placeTerminals, TOKEN, until } from "../support/harness.ts";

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

  test("terminal commands only reach terminals of an allowed repo", async () => {
    placeTerminals(h.l, {
      inside: `repo-1::${h.l.worktree}`,
      foreign: `repo-2::${h.l.worktree}`,
      escaped: `repo-1::${h.l.outside}`,
    });
    const send = (handle: string) =>
      h.run(["terminal", "send", "--terminal", handle, "--text", "make test", "--enter"]);
    const ran = () => h.orcaCalls().filter(({ argv }) => (argv as string[])[1] !== "show");

    const refusals = {
      foreign: "--terminal: repo id not in allowlist",
      escaped: "--terminal: path outside repo allowlist",
      missing: "--terminal: no such terminal",
    };
    for (const [handle, detail] of Object.entries(refusals)) {
      const refused = { ok: false, error: "argument not allowed", detail };
      expect(await send(handle)).toMatchObject({ status: 403, json: refused });
      for (const verb of ["read", "close"]) {
        const response = await h.run(["terminal", verb, "--terminal", handle]);
        expect(response).toMatchObject({ status: 403, json: refused });
      }
    }
    expect(ran()).toHaveLength(0);

    expect((await send("inside")).status).toBe(200);
    expect((await h.run(["terminal", "read", "--terminal", "inside", "--json"])).status).toBe(200);
    expect(ran()).toHaveLength(2);
  });

  test("when Orca cannot place a terminal, nothing is sent to it", async () => {
    const send = () => h.run(["terminal", "send", "--terminal", "active", "--text", "x"]);
    const ran = () => h.orcaCalls().filter(({ argv }) => (argv as string[])[1] !== "show");

    // An alias: orca answers for whichever terminal it stands for right now.
    const terminal = { handle: "term_1", worktreeId: `repo-1::${h.l.worktree}` };
    h.behave({ stdout: JSON.stringify({ ok: true, result: { terminal } }) });
    expect((await send()).status).toBe(403);
    h.behave({ stdout: "not json" });
    expect((await send()).status).toBe(403);
    h.behave({ stdout: '{"ok":false,"error":{"code":"runtime_unavailable"}}', exit: 1 });
    expect(await send()).toMatchObject({ status: 503, json: { error: "orca unavailable" } });
    expect(ran()).toHaveLength(0);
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
