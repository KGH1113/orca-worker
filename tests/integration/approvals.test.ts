import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { BUN, cleanup, ENTRY, Harness, until } from "../support/harness.ts";

afterAll(cleanup);

describe("approval gate", () => {
  let h: Harness;
  const rm = () => ["worktree", "rm", "--worktree", `path:${h.l.worktree}`];
  const requestRm = async () => (await h.run(rm())).json.pending as string;

  beforeAll(async () => {
    h = await Harness.start();
  });
  afterAll(() => h.stop());
  afterEach(() => {
    h.behave({});
    h.resetOrcaCalls();
    h.clockOffsetMs = 0;
  });

  test("a request only queues: 202 pending, nothing runs", async () => {
    const response = await h.run(rm());
    expect(response.status).toBe(202);
    expect(response.json).toEqual({
      ok: true,
      pending: expect.stringMatching(/^rm-[0-9a-f]{4}$/),
      expires_in: 600,
    });
    expect(h.orcaCalls()).toHaveLength(0);
    expect(h.auditEntries()).toContainEqual(
      expect.objectContaining({ event: "pending", pending: response.json.pending }),
    );
    h.server.approvals.deny(response.json.pending, "cli");
  });

  test("approval runs the stored argv exactly once", async () => {
    const id = await requestRm();
    expect(await h.server.approvals.approve(id, "cli")).toMatchObject({
      status: "executed",
      id,
      argv: rm(),
      body: { ok: true, exit: 0 },
    });
    expect(h.orcaCalls().map((call) => call.argv)).toEqual([rm()]);
    expect(await h.server.approvals.approve(id, "cli")).toMatchObject({
      status: "not_executed",
      error: "not found or expired",
      kept: false,
    });
    expect(h.orcaCalls()).toHaveLength(1);
    expect(h.auditEntries()).toContainEqual(
      expect.objectContaining({ event: "approve", approver: "cli" }),
    );
  });

  test("a denied request never runs", async () => {
    const id = await requestRm();
    expect(h.server.approvals.deny(id, "cli")).toMatchObject({ status: "denied" });
    expect((await h.server.approvals.approve(id, "cli")).status).toBe("not_executed");
    expect(h.orcaCalls()).toHaveLength(0);
  });

  test("after 600 s an approval runs nothing, and the sweep records it as expired", async () => {
    const id = await requestRm();
    h.clockOffsetMs = 600_000;
    expect((await h.server.approvals.approve(id, "cli")).status).toBe("not_executed");
    expect(h.orcaCalls()).toHaveLength(0);
    h.server.approvals.sweep();
    expect(h.auditEntries()).toContainEqual(
      expect.objectContaining({ event: "expired", pending: id }),
    );
  });

  test("rm outside the allowlist is refused at request time and never queued", async () => {
    for (const selector of [`path:${h.l.outside}`, "path:/etc", `path:${h.l.repo}/escape`]) {
      expect((await h.run(["worktree", "rm", "--worktree", selector])).status).toBe(403);
    }
    expect(h.server.approvals.size).toBe(0);
    expect(h.orcaCalls()).toHaveLength(0);
  });

  test("without the agent, requests are 503 and approvals stay pending until it is back", async () => {
    const id = await requestRm();
    await h.agent?.stop(0);
    await until(() => !h.server.gateway.connected, 3000, "disconnect");
    expect((await h.run(rm())).status).toBe(503);
    expect(await h.server.approvals.approve(id, "cli")).toMatchObject({
      status: "not_executed",
      error: "orca unavailable",
      kept: true,
    });
    expect(h.server.approvals.list().map((item) => item.id)).toContain(id);
    await h.startAgent();
    expect(await h.server.approvals.approve(id, "cli")).toMatchObject({
      status: "executed",
      body: { exit: 0 },
    });
    expect(h.orcaCalls()).toHaveLength(1);
  });

  test("a request survives an approval that came while the computer was busy", async () => {
    const id = await requestRm();
    h.behave({ commands: { "status --json": { sleep: 1 } } });
    const work = Array.from({ length: 8 }, () => h.run(["status", "--json"]));
    await until(() => h.orcaCalls().length === 8, 5000, "eight commands");
    expect(await h.server.approvals.approve(id, "cli")).toMatchObject({
      status: "not_executed",
      error: "agent busy",
      kept: true,
    });
    await Promise.all(work);
    expect((await h.server.approvals.approve(id, "cli")).status).toBe("executed");
    expect(h.orcaCalls().filter(({ argv }) => (argv as string[])[1] === "rm")).toHaveLength(1);
  });

  test("the admin socket is 0600 and serves approve, pending, deny and status", async () => {
    expect(fs.statSync(path.join(h.l.dir, "admin.sock")).mode & 0o777).toBe(0o600);
    const first = await requestRm();
    const second = await requestRm();
    // This process serves the admin socket, so the CLI must not be spawned synchronously.
    const cli = async (...args: string[]) => {
      const child = Bun.spawn([BUN, ENTRY, ...args, "--config", h.configFile], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { stdout, stderr, exitCode };
    };
    const listed = await cli("pending");
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(first);
    const approved = await cli("approve", first);
    expect(approved.exitCode).toBe(0);
    expect(approved.stdout).toContain(`approved ${first}`);
    const again = await cli("approve", first);
    expect(again.exitCode).toBe(1);
    expect(again.stderr).toContain("nothing ran");
    expect((await cli("deny", second)).exitCode).toBe(0);
    expect(h.orcaCalls()).toHaveLength(1);
    const status = JSON.parse((await cli("status", "--json")).stdout);
    expect(status).toMatchObject({ pending: 0, agent: { label: "agent-a" } });
  }, 20_000);
});
