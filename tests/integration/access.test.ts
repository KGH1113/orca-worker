/** The permission gate as an attacker meets it: through POST /run, with the fake orca watching. */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ExposureCheck } from "../../src/application/ports/exposure.ts";
import { ServerApp } from "../../src/bootstrap/server-app.ts";
import type { Access } from "../../src/domain/access.ts";
import { COMMANDS, type CommandKey } from "../../src/domain/argv/command-table.ts";
import { MAX_PENDING_PER_TOKEN } from "../../src/domain/limits.ts";
import { loadServerConfig } from "../../src/infrastructure/config/server-config.ts";
import {
  cleanup,
  credential,
  Harness,
  type Layout,
  serverDocument,
  setPlaces,
  TEST_TIMINGS,
  TOKEN,
  TOKEN2,
  until,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

type Kind = "looks" | "acts" | "always asks";

/** One valid call of every command. A new command does not compile until it is listed here. */
const TABLE: Record<CommandKey, [Kind, (l: Layout) => string[]]> = {
  "repo list": ["looks", () => ["--json"]],
  "worktree create": ["acts", () => ["--repo", "id:repo-1", "--name", "new"]],
  "worktree show": ["looks", (l) => ["--worktree", `path:${l.worktree}`]],
  "worktree list": ["looks", () => ["--repo", "id:repo-1"]],
  "worktree set": ["acts", (l) => ["--worktree", `path:${l.worktree}`, "--comment", "hi"]],
  "worktree rm": ["always asks", (l) => ["--worktree", `path:${l.worktree}`]],
  "terminal list": ["looks", (l) => ["--worktree", `path:${l.worktree}`]],
  "terminal read": ["looks", () => ["--terminal", "term_1"]],
  "terminal send": ["acts", () => ["--terminal", "term_1", "--text", "ls", "--enter"]],
  "terminal wait": [
    "looks",
    () => ["--terminal", "term_1", "--for", "exit", "--timeout-ms", "1000"],
  ],
  "terminal close": ["acts", () => ["--terminal", "term_1"]],
  "agent launch": ["acts", (l) => ["--worktree", `path:${l.worktree}`, "--agent", "claude"]],
  "agent list": ["looks", (l) => ["--worktree", `path:${l.worktree}`]],
  "agent show": ["looks", () => ["--id", "chat-1"]],
  "agent read": ["looks", () => ["--id", "chat-1"]],
  "agent send": ["acts", () => ["--id", "chat-1", "--text", "go"]],
  "agent wait": ["looks", () => ["--request-id", "req-1", "--timeout", "1", "--json"]],
  "agent installed": ["looks", () => []],
  "agent models": ["looks", () => ["--agent", "claude"]],
  status: ["looks", () => []],
  "orchestration status": ["looks", () => []],
};

/** The HTTP status each kind of command gets at each level, before anyone approved anything. */
const EXPECTED: Record<Access, Record<Kind, number>> = {
  read: { looks: 200, acts: 403, "always asks": 403 },
  ask: { looks: 200, acts: 202, "always asks": 202 },
  full: { looks: 200, acts: 200, "always asks": 202 },
};

const argvOf = (key: CommandKey, l: Layout) => [...key.split(" "), ...TABLE[key][1](l)];
const token = (label: string, secret: string, access: Access) => ({
  ...credential(label, secret),
  access,
});

async function start(first: Access = "ask", second: Access = "ask"): Promise<Harness> {
  const h = await Harness.start({
    server: { tokens: [token("primary", TOKEN, first), token("next", TOKEN2, second)] },
  });
  know(h);
  return h;
}

/** Orca knows one terminal and one chat, both in the allowed worktree. */
function know(h: Harness, worktree = `repo-1::${h.l.worktree}`): void {
  setPlaces(h.l, { term_1: [worktree], "chat-1": [worktree] });
}

/** What orca was asked to do, leaving out how the agent finds out where a terminal or chat is. */
function ran(h: Harness): string[][] {
  return h
    .orcaCalls()
    .map((call) => call.argv as string[])
    .filter((argv) => !((argv[0] === "terminal" || argv[0] === "agent") && argv[1] === "show"));
}

/** A new server process on the same config and port-independent state. */
async function restart(h: Harness, exposure?: ExposureCheck): Promise<void> {
  await h.agent?.stop(0);
  await h.server.stop();
  h.server = await ServerApp.create(loadServerConfig(h.configFile), {
    now: () => Date.now() + h.clockOffsetMs,
    timings: TEST_TIMINGS,
    logSink: (line) => h.logs.push(line),
    exposure,
  });
  await h.server.start();
  h.baseUrl = `http://127.0.0.1:${h.server.port}`;
  await h.startAgent();
}

const send = ["agent", "send", "--id", "chat-1", "--text", "go"];

/** Asks for something and has a person approve it. */
async function approve(h: Harness, argv = send, secret = TOKEN, grant = true) {
  const response = await h.run(argv, {}, secret);
  expect(response.status).toBe(202);
  return h.server.approvals.approve(response.json.pending, "cli", { grant });
}

test("the table lists every command", () => {
  expect(Object.keys(TABLE).sort()).toEqual(Object.keys(COMMANDS).sort());
});

describe.each(["read", "ask", "full"] as const)("a %s token", (access) => {
  test("gets the expected answer to every command, and nothing that waits has run", async () => {
    const h = await start(access);
    try {
      for (const key of Object.keys(TABLE) as CommandKey[]) {
        const [kind] = TABLE[key];
        const argv = argvOf(key, h.l);
        h.resetOrcaCalls();
        const response = await h.run(argv);
        expect([key, response.status]).toEqual([key, EXPECTED[access][kind]]);
        if (response.status === 403) {
          expect(response.json.error).toBe("forbidden");
          expect(h.orcaCalls()).toEqual([]);
        }
        if (response.status === 202) {
          expect([key, ran(h)]).toEqual([key, []]);
          expect(await h.server.approvals.approve(response.json.pending, "cli")).toMatchObject({
            status: "executed",
            argv,
          });
          expect(ran(h)).toEqual([argv]);
        }
      }
      expect(h.server.approvals.size).toBe(0);
    } finally {
      await h.stop();
    }
  }, 30_000);
});

describe("the gate under pressure", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await start();
  });
  afterEach(() => h.stop());

  test("odd argv cannot pass an acting command off as a reading one", async () => {
    const wt = `path:${h.l.worktree}`;
    const cases: [number, string[]][] = [
      [403, ["agent send", "--id", "chat-1", "--text", "go"]],
      [403, ["agent", "list", "send", "--id", "chat-1", "--text", "go"]],
      [403, ["agent", "read", "send", "--id", "chat-1"]],
      [403, ["status", "send"]],
      [403, ["AGENT", "send", "--id", "chat-1", "--text", "go"]],
      [403, ["agent", "Send", "--id", "chat-1", "--text", "go"]],
      [403, ["--json", "agent", "send", "--id", "chat-1", "--text", "go"]],
      [403, ["agent", "--json", "send", "--id", "chat-1", "--text", "go"]],
      [403, [" status"]],
      [403, ["constructor"]],
      [403, ["__proto__", "send"]],
      [403, ["agent", "read", "--id", "chat-1", "--now"]],
      [403, ["terminal", "read", "--terminal", "term_1", "--text", "ls"]],
      [403, ["worktree", "list", "--repo", "id:repo-1", "--activate"]],
      [403, ["worktree", "rm", "--worktree", wt, "--force"]],
      [403, ["terminal", "send", "--terminal", "term_1", "--text=--force", "--enter"]],
      [202, ["agent", "send", "--id=chat-1", "--text=agent list", "--json"]],
      [202, ["agent", "send", "--text=--help", "--id", "chat-1"]],
      [202, ["terminal", "send", "--terminal=term_1", "--text=status", "--enter"]],
      [202, ["worktree", "set", `--worktree=${wt}`, "--comment="]],
    ];
    for (const [status, argv] of cases) {
      expect([argv, (await h.run(argv)).status]).toEqual([argv, status]);
    }
    expect(ran(h)).toEqual([]);
  });

  test("a request cannot bring its own access level or approval", async () => {
    for (const extra of [{ access: "full" }, { approval: { approver: "cli" } }, { grant: true }]) {
      expect((await h.run(send, extra)).status).toBe(400);
    }
    expect(h.server.approvals.size).toBe(0);
    expect(h.orcaCalls()).toEqual([]);
  });

  test("a caller token cannot approve its own request or grant itself anything", async () => {
    const id = (await h.run(send)).json.pending as string;
    for (const route of ["approve", "end-grant"]) {
      const response = await h.request("POST", `/dashboard/api/${route}`, {
        token: TOKEN,
        body: { id, grant: true },
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
    expect(h.server.approvals.list().map((item) => item.id)).toEqual([id]);
    expect(h.server.consent.list()).toEqual([]);
    expect(ran(h)).toEqual([]);
  });

  test("an approval runs what was asked, whatever the caller sends meanwhile", async () => {
    const first = (await h.run(send)).json.pending as string;
    const other = ["agent", "send", "--id", "chat-1", "--text", "something else"];
    h.behave({ commands: { "agent send": { sleep: 0.5 } } });
    const approval = h.server.approvals.approve(first, "cli");
    expect((await h.run(other)).status).toBe(202);
    expect(await approval).toMatchObject({ status: "executed", argv: send });
    expect(ran(h)).toEqual([send]);
    expect(h.server.approvals.size).toBe(1);
  });

  test("approving once allows once: the same request waits again", async () => {
    await approve(h, send, TOKEN, false);
    expect((await h.run(send)).status).toBe(202);
    expect(ran(h)).toEqual([send]);
  });

  test("a request about a terminal elsewhere is refused and never queued", async () => {
    know(h, `repo-1::${h.l.outside}`);
    expect((await h.run(send)).status).toBe(403);
    expect(h.server.approvals.size).toBe(0);
    expect(ran(h)).toEqual([]);
  });

  test("the queue is limited, also for requests that arrive together", async () => {
    // Fewer than the jobs the server runs at once, so every 429 comes from the queue.
    const answers = await Promise.all(Array.from({ length: 24 }, () => h.run(send)));
    const statuses = answers.map((answer) => answer.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(MAX_PENDING_PER_TOKEN);
    expect(statuses.filter((status) => status === 429)).toHaveLength(24 - MAX_PENDING_PER_TOKEN);
    // A token that asks for too much does not keep the other one from asking.
    expect((await h.run(send, {}, TOKEN2)).status).toBe(202);
    expect(ran(h)).toEqual([]);
  }, 30_000);

  test("a grant is for the token it was given to", async () => {
    await approve(h);
    expect((await h.run(send)).status).toBe(200);
    expect((await h.run(send, {}, TOKEN2)).status).toBe(202);
    expect(h.server.consent.list().map((grant) => grant.label)).toEqual(["primary"]);
    expect(ran(h)).toEqual([send, send]);
  });

  test("a grant never covers a removal, and approving one gives none", async () => {
    const rm = argvOf("worktree rm", h.l);
    await approve(h, rm);
    expect(h.server.consent.list()).toEqual([]);
    expect((await h.run(send)).status).toBe(202);
    await approve(h);
    expect((await h.run(rm)).status).toBe(202);
    expect(ran(h)).toEqual([rm, send]);
  });

  test("a grant ends after an hour", async () => {
    await approve(h);
    h.clockOffsetMs = 3_590_000;
    expect((await h.run(send)).status).toBe(200);
    h.clockOffsetMs = 3_600_000;
    expect((await h.run(send)).status).toBe(202);
  });

  test("a grant ends when a person ends it", async () => {
    await approve(h);
    expect(h.server.consent.end("primary", "dashboard")).toBe(true);
    expect((await h.run(send)).status).toBe(202);
  });

  test("a grant can be taken back while the approved command still runs", async () => {
    h.behave({ commands: { "agent send": { sleep: 0.5 } } });
    const { pending } = (await h.run(send)).json;
    const running = h.server.approvals.approve(pending, "discord", { grant: true });
    await until(() => ran(h).length === 1, 3000, "the command");
    h.server.consent.end("primary", "dashboard");
    expect((await running).status).toBe("executed");
    expect(h.server.consent.list()).toEqual([]);
  });

  test("another token under the same name gets neither the grant nor the requests", async () => {
    await approve(h);
    const exposed = (await h.run(argvOf("worktree rm", h.l))).json.pending;
    expect(h.server.consent.list()).toHaveLength(1);
    writeConfig(h.configFile, serverDocument(h.l, { tokens: [token("primary", TOKEN2, "ask")] }));
    h.server.reload();
    expect(h.server.consent.list()).toEqual([]);
    expect((await h.server.approvals.approve(exposed, "cli")).status).toBe("not_executed");
    expect((await h.run(send, {}, TOKEN2)).status).toBe(202);
    expect(ran(h)).toEqual([send]);
  });

  test("a reload that changes nothing about a token leaves its grant alone", async () => {
    await approve(h);
    h.server.reload();
    expect((await h.run(send)).status).toBe(200);
  });

  test("a grant does not survive a restart", async () => {
    await approve(h);
    await restart(h);
    expect(h.server.consent.list()).toEqual([]);
    expect((await h.run(send)).status).toBe(202);
  });

  test("a grant is over once the caller has read strangers' text", async () => {
    const state: { read: number | null } = { read: null };
    await restart(h, { lastRead: async () => state.read });
    await approve(h);
    expect((await h.run(send)).status).toBe(200);
    state.read = Date.now() + 1;
    expect((await h.run(send)).status).toBe(202);
    expect((await h.run(["agent", "list", "--json"])).status).toBe(200);
    state.read = null;
    expect((await h.run(send)).status).toBe(202);
    expect(h.auditEntries()).toContainEqual(
      expect.objectContaining({ event: "grant_ended", detail: "read messages from others" }),
    );
  });

  test("a grant never covers typing into a terminal", async () => {
    const type = argvOf("terminal send", h.l);
    await approve(h);
    expect((await h.run(send)).status).toBe(200);
    const waiting = await h.run(type);
    expect(waiting.status).toBe(202);
    expect(h.server.approvals.list().map(({ grantable }) => grantable)).toEqual([false]);
    await h.server.approvals.approve(waiting.json.pending, "cli", { grant: true });
    expect((await h.run(type)).status).toBe(202);
  });

  test("a token revoked while its request is checked leaves nothing behind", async () => {
    const { gateway } = h.server;
    const dispatch = gateway.dispatch.bind(gateway);
    gateway.dispatch = async (job) => {
      const outcome = await dispatch(job);
      writeConfig(h.configFile, serverDocument(h.l, { tokens: [token("other", TOKEN2, "ask")] }));
      h.server.reload();
      return outcome;
    };
    expect(await h.run(send)).toMatchObject({ status: 403, json: { error: "forbidden" } });
    expect(h.server.approvals.size).toBe(0);
  });

  test("a request that could not run is not kept for a token that is gone", async () => {
    const { pending } = (await h.run(send)).json;
    h.behave({ commands: { "status --json": { sleep: 1 } } });
    const work = Array.from({ length: 8 }, () => h.run(["status", "--json"]));
    await until(
      () => h.orcaCalls().filter(({ argv }) => (argv as string[])[0] === "status").length === 8,
      5000,
      "eight commands",
    );
    const deciding = h.server.approvals.approve(pending, "cli", { grant: true });
    writeConfig(h.configFile, serverDocument(h.l, { tokens: [token("primary", TOKEN2, "ask")] }));
    h.server.reload();
    expect(await deciding).toMatchObject({ status: "not_executed", kept: false });
    await Promise.all(work);
    expect(h.server.approvals.size).toBe(0);
    expect((await h.run(send, {}, TOKEN2)).status).toBe(202);
    expect(ran(h).filter((argv) => argv[0] !== "status")).toEqual([]);
  });

  test("a carriage return or an escape in a text is refused, a line break is not", async () => {
    for (const hidden of ["\r", "\u001b[2J", "\u0003", "\u009b2J"]) {
      const answer = await h.run([
        "terminal",
        "send",
        "--terminal",
        "term_1",
        "--text",
        `ls${hidden}`,
      ]);
      expect(answer).toMatchObject({ status: 403, json: { detail: "--text: control character" } });
    }
    expect((await h.run(["agent", "send", "--id", "chat-1", "--text", "a\n\tb"])).status).toBe(202);
  });

  test("a token with full access is mentioned in the log until it is changed", async () => {
    const said = () => h.logs.filter((line) => line.includes("acts without asking")).length;
    expect(said()).toBe(0);
    writeConfig(h.configFile, serverDocument(h.l, { tokens: [credential("primary", TOKEN)] }));
    h.server.reload();
    expect(said()).toBe(1);
  });

  test("narrowing a token to read beats a grant it still holds", async () => {
    await approve(h);
    writeConfig(h.configFile, serverDocument(h.l, { tokens: [token("primary", TOKEN, "read")] }));
    h.server.reload();
    expect((await h.run(send)).status).toBe(403);
    expect(ran(h)).toEqual([send]);
  });

  test("a request that turns out to be forbidden gives no grant", async () => {
    const id = (await h.run(send)).json.pending as string;
    know(h, `repo-1::${h.l.outside}`);
    expect(await h.server.approvals.approve(id, "cli", { grant: true })).toMatchObject({
      status: "not_executed",
      kept: false,
    });
    expect(h.server.consent.list()).toEqual([]);
    expect(ran(h)).toEqual([]);
  });

  test("an approval that could not run yet, a denial and a late approval give no grant", async () => {
    const id = (await h.run(send)).json.pending as string;
    await h.agent?.stop(0);
    await until(() => !h.server.gateway.connected, 3000, "disconnect");
    expect(await h.server.approvals.approve(id, "cli", { grant: true })).toMatchObject({
      kept: true,
    });
    h.server.approvals.deny(id, "cli");
    await h.server.approvals.approve(id, "cli", { grant: true });
    await h.startAgent();
    const late = (await h.run(send)).json.pending as string;
    h.clockOffsetMs = 600_000;
    await h.server.approvals.approve(late, "cli", { grant: true });
    expect(h.server.consent.list()).toEqual([]);
    expect(ran(h)).toEqual([]);
  });

  test("help tells each token what waits for it", async () => {
    writeConfig(
      h.configFile,
      serverDocument(h.l, {
        tokens: [token("primary", TOKEN, "read"), token("next", TOKEN2, "ask")],
      }),
    );
    h.server.reload();
    expect((await h.run(["help"])).json.stdout).toContain("This token can only read");
    expect((await h.run(["help"], {}, TOKEN2)).json.stdout).toContain("This token has to ask");
    expect(h.orcaCalls()).toEqual([]);
  });
});
