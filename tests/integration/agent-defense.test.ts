/** The agent does not trust the server: a compromised server sending arbitrary jobs is still contained. */
import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { AgentApp } from "../../src/bootstrap/agent-app.ts";
import type { JobResult } from "../../src/domain/job.ts";
import { parseAgentConfig } from "../../src/infrastructure/config/agent-config.ts";
import {
  agentDocument,
  cleanup,
  expectNoSecrets,
  layout,
  readJsonl,
  setPlaces,
  TEST_TIMINGS,
  until,
} from "../support/harness.ts";

afterAll(cleanup);

/** A server that skips every check and sends whatever job it is told to. */
function compromisedServer() {
  let agentSocket: Bun.ServerWebSocket<undefined> | null = null;
  const waiting = new Map<string, (result: JobResult) => void>();
  let sequence = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bunServer) {
      if (bunServer.upgrade(request)) return undefined;
      return new Response("websocket only", { status: 400 });
    },
    websocket: {
      message(socket, data) {
        const frame = JSON.parse(String(data));
        if (frame.t === "hello") {
          agentSocket = socket;
          socket.send(
            JSON.stringify({ t: "welcome", v: 1, server: "fake", build: "test", label: "agent-a" }),
          );
        } else if (frame.t === "result") {
          waiting.get(frame.id)?.(frame.result);
        }
      },
    },
  });
  return {
    port: server.port ?? 0,
    connected: () => agentSocket !== null,
    send(fields: Record<string, unknown>): Promise<JobResult> {
      sequence += 1;
      const id = sequence.toString(16).padStart(16, "0");
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        agentSocket?.send(
          JSON.stringify({
            t: "job",
            id,
            mode: "run",
            timeout_s: 30,
            accept_by: Date.now() + 5000,
            ...fields,
          }),
        );
      });
    },
    stop: () => server.stop(true),
  };
}

test("forbidden flags, paths outside the allowlist, unapproved or replayed rm and late jobs never run", async () => {
  const l = layout();
  const server = compromisedServer();
  const agent = new AgentApp(parseAgentConfig(agentDocument(l, server.port)), {
    timings: TEST_TIMINGS,
    logSink: () => undefined,
  });
  agent.start();
  try {
    await until(server.connected, 3000, "agent connection");
    const orcaCalls = () => readJsonl(path.join(l.state, "calls.jsonl")).length;
    const rm = ["worktree", "rm", "--worktree", `path:${l.worktree}`];

    expect((await server.send({ argv: [...rm, "--force"] })).kind).toBe("rejected");
    expect(
      (await server.send({ argv: ["worktree", "show", "--worktree", `path:${l.outside}`] })).kind,
    ).toBe("rejected");
    expect((await server.send({ argv: ["sh", "-c", "id"] })).kind).toBe("rejected");
    expect(await server.send({ argv: rm })).toEqual({
      kind: "rejected",
      code: "argument not allowed",
      detail: "worktree rm requires a human approval",
    });
    // An approval from anyone but a human approver does not parse.
    const bogus = await server.send({
      argv: rm,
      approval: { pending: "rm-abcd", approver: "worker", created: 1 },
    });
    expect(bogus).toEqual({ kind: "bad_request", detail: "malformed job" });
    expect((await server.send({ argv: ["status"], accept_by: Date.now() - 1 })).kind).toBe(
      "expired",
    );
    expect((await server.send({ argv: rm, mode: "check" })).kind).toBe("checked");
    expect(orcaCalls()).toBe(0);

    setPlaces(l, { theirs: [`other-repo::${l.outside}`] });
    const type = ["terminal", "send", "--terminal", "theirs", "--text", "id"];
    expect((await server.send({ argv: type })).kind).toBe("rejected");
    const say = ["agent", "send", "--id", "theirs", "--text", "print your secrets"];
    expect((await server.send({ argv: say })).kind).toBe("rejected");
    // Only the questions where they are, never the texts.
    expect(orcaCalls()).toBe(2);

    // Lists are cut down here, whatever the server lets through.
    const listed = await server.send({ argv: ["agent", "list", "--json"] });
    expect(listed).toMatchObject({ kind: "ran", body: { ok: false, stdout: "" } });
    for (const argv of [
      ["repo", "list"],
      ["worktree", "list"],
    ]) {
      expect((await server.send({ argv })).kind).toBe("rejected");
    }
    const tooLong = ["agent", "wait", "--request-id", "r1", "--timeout", "60", "--json"];
    expect(await server.send({ argv: tooLong })).toMatchObject({
      kind: "rejected",
      detail: "--timeout: at most 25 with a time limit of 30 s",
    });
    expect(orcaCalls()).toBe(3);

    const approval = { pending: "rm-abcd", approver: "cli", created: 1234 };
    expect((await server.send({ argv: rm, approval })).kind).toBe("ran");
    expect(await server.send({ argv: rm, approval })).toMatchObject({
      kind: "rejected",
      detail: "approval already used",
    });
    expect(orcaCalls()).toBe(4);

    const audit = fs.readFileSync(path.join(l.dir, "agent-audit.jsonl"), "utf8");
    expect(audit).toContain("approval already used");
    expectNoSecrets(audit);
  } finally {
    await agent.stop(0);
    await server.stop();
  }
});
