import { afterAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "../../src/interfaces/agent-link/protocol.ts";
import { AGENT_TOKEN, cleanup, Harness, rawAgent, TOKEN, until } from "../support/harness.ts";

afterAll(cleanup);

describe("server ↔ agent connection", () => {
  test("without an agent /run is 503 and nothing runs", async () => {
    const h = await Harness.start({ agent: false });
    try {
      const response = await h.run(["status"]);
      expect(response.status).toBe(503);
      expect(response.json).toEqual({ ok: false, error: "orca unavailable" });
      expect(h.orcaCalls()).toHaveLength(0);
      const health = await h.request("GET", "/health", { token: TOKEN });
      expect(health.json).toMatchObject({ agent: "disconnected", allowlist_hash: null });
    } finally {
      await h.stop();
    }
  });

  test("a missing orca binary is 503", async () => {
    const h = await Harness.start({ agent: { orca_bin: "/nonexistent/orca" } });
    try {
      const response = await h.run(["status"]);
      expect(response.status).toBe(503);
      expect(response.json.error).toBe("orca unavailable");
    } finally {
      await h.stop();
    }
  });

  test("a drop mid-run is 502 result lost; the real result is audited after reconnecting", async () => {
    const h = await Harness.start();
    try {
      h.behave({ sleep: 2 });
      const pending = h.run(["status"]);
      await until(() => h.orcaCalls().length === 1, 5000, "orca to start");
      h.server.gateway.current?.close(4000, "test drop");
      const response = await pending;
      expect(response.status).toBe(502);
      expect(response.json).toEqual({ ok: false, error: "result lost" });
      await until(() => h.server.gateway.connected, 5000, "reconnect");
      await until(
        () =>
          h
            .auditEntries()
            .some((entry) => entry.event === "late_result" && entry.outcome === "ran"),
        6000,
        "late result",
      );
      expect(h.orcaCalls()).toHaveLength(1);
    } finally {
      await h.stop();
    }
  }, 15_000);

  test("the late result of an approved command names its request", async () => {
    const h = await Harness.start();
    try {
      const { pending } = (await h.run(["worktree", "rm", "--worktree", `path:${h.l.worktree}`]))
        .json;
      h.resetOrcaCalls();
      h.behave({ sleep: 2 });
      const approval = h.server.approvals.approve(pending, "cli");
      await until(() => h.orcaCalls().length === 1, 5000, "orca to start");
      h.server.gateway.current?.close(4000, "test drop");
      expect((await approval).status).toBe("unknown");
      const late = () => h.auditEntries().find((entry) => entry.event === "late_result");
      await until(() => late() !== undefined, 8000, "late result");
      expect(late()).toMatchObject({ pending, exit: 0 });
      expect(h.orcaCalls()).toHaveLength(1);
    } finally {
      await h.stop();
    }
  }, 15_000);

  test("an agent that never acknowledges jobs gets 503 for the caller and is dropped (4008)", async () => {
    const h = await Harness.start({ agent: false, timings: { ackTimeoutMs: 300 } });
    try {
      const silent = rawAgent(h.server.port, AGENT_TOKEN);
      await until(() => h.server.gateway.connected, 3000, "raw agent");
      expect((await h.run(["status"])).status).toBe(503);
      expect((await silent.closed).code).toBe(4008);
      expect(h.server.gateway.connected).toBe(false);
    } finally {
      await h.stop();
    }
  });

  test("hello checks: protocol 4002, command table 4004, clock 4003, no hello 4005", async () => {
    const h = await Harness.start({ agent: false, timings: { helloTimeoutMs: 200 } });
    try {
      const port = h.server.port;
      expect((await rawAgent(port, AGENT_TOKEN, { v: PROTOCOL_VERSION - 1 }).closed).code).toBe(
        4002,
      );
      expect(
        (await rawAgent(port, AGENT_TOKEN, { commands_hash: `sha256:${"0".repeat(64)}` }).closed)
          .code,
      ).toBe(4004);
      expect((await rawAgent(port, AGENT_TOKEN, { clock: Date.now() + 60_000 }).closed).code).toBe(
        4003,
      );
      expect((await rawAgent(port, AGENT_TOKEN, null).closed).code).toBe(4005);
      expect(h.server.gateway.connected).toBe(false);
    } finally {
      await h.stop();
    }
  });

  test("a newer connection replaces the older one (4006)", async () => {
    const h = await Harness.start({ agent: false });
    try {
      const first = rawAgent(h.server.port, AGENT_TOKEN);
      await until(() => h.server.gateway.connected, 3000, "first connection");
      const second = rawAgent(h.server.port, AGENT_TOKEN);
      expect((await first.closed).code).toBe(4006);
      await until(() => h.server.gateway.connected, 3000, "second connection");
      second.socket.close();
    } finally {
      await h.stop();
    }
  });
});
