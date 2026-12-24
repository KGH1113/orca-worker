/** The CLI as real processes: serve + agent, signals, refusals and config commands. */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { findCredential } from "../../src/application/server/credentials.ts";
import { loadServerConfig } from "../../src/infrastructure/config/server-config.ts";
import { sha256Hex } from "../../src/shared/crypto.ts";
import { WEBHOOK_TOKEN, WEBHOOK_URL } from "../support/fake-discord.ts";
import { fakeRelay } from "../support/fake-relay.ts";
import {
  agentDocument,
  BUN,
  cleanup,
  credential,
  ENTRY,
  expectNoSecrets,
  Harness,
  layout,
  serverDocument,
  setPlaces,
  TOKEN,
  TOKEN2,
  until,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

async function readUntil(stream: ReadableStream<Uint8Array>, pattern: RegExp, ms = 10_000) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + ms;
  let text = "";
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(deadline - Date.now()).then(() => null),
      ]);
      if (!chunk || chunk.done) break;
      text += decoder.decode(chunk.value);
      const match = pattern.exec(text);
      if (match) return { match, text };
    }
  } finally {
    reader.releaseLock();
  }
  throw new Error(`no ${pattern} in output: ${text}`);
}

function runCli(args: string[], stdin?: string) {
  const done = Bun.spawnSync([BUN, ENTRY, ...args], {
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: done.exitCode,
    stdout: done.stdout.toString(),
    stderr: done.stderr.toString(),
  };
}

describe("CLI processes", () => {
  test("serve + agent: runs, SIGHUP rotates tokens, SIGTERM drops pending approvals", async () => {
    const l = layout();
    const tokens = [credential("primary", TOKEN), credential("next", TOKEN2)];
    const config = writeConfig(path.join(l.dir, "config.json"), serverDocument(l, { tokens }));
    const server = Bun.spawn([BUN, ENTRY, "serve", "--config", config], {
      stdout: "pipe",
      stderr: "pipe",
    });
    let agent: Bun.Subprocess | undefined;
    try {
      const { match, text } = await readUntil(
        server.stderr,
        /listening on http:\/\/127\.0\.0\.1:(\d+)/,
      );
      const port = Number(match[1]);
      const agentConfig = writeConfig(path.join(l.dir, "agent.json"), agentDocument(l, port));
      agent = Bun.spawn([BUN, ENTRY, "agent", "--config", agentConfig], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const run = (token: string, argv: string[]) =>
        fetch(`http://127.0.0.1:${port}/run`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ argv }),
        });

      await until(
        async () => (await run(TOKEN, ["status"])).status === 200,
        10_000,
        "agent process",
      );
      expect((await run(TOKEN2, ["status"])).status).toBe(200);

      writeConfig(config, serverDocument(l, { tokens: [credential("next", TOKEN2)] }));
      server.kill("SIGHUP");
      await until(async () => (await run(TOKEN, ["status"])).status === 401, 5000, "reload");
      expect((await run(TOKEN2, ["status"])).status).toBe(200);

      const queued = (await (
        await run(TOKEN2, ["worktree", "rm", "--worktree", `path:${l.worktree}`])
      ).json()) as {
        pending: string;
      };
      expect(queued.pending).toMatch(/^rm-/);
      server.kill("SIGTERM");
      expect(await server.exited).toBe(0);

      const audit = fs.readFileSync(path.join(l.dir, "audit.jsonl"), "utf8");
      expect(audit).toContain('"event":"dropped"');
      expectNoSecrets(audit + text);
      expect(fs.existsSync(path.join(l.dir, "admin.sock"))).toBe(false);
    } finally {
      server.kill();
      agent?.kill();
    }
  }, 30_000);

  test("serve refuses wildcard binds and loose file permissions", () => {
    const l = layout();
    const config = writeConfig(path.join(l.dir, "config.json"), {
      ...serverDocument(l),
      bind: ["0.0.0.0"],
    });
    const wildcard = runCli(["serve", "--config", config]);
    expect(wildcard.exitCode).toBe(2);
    expect(wildcard.stderr).toContain("wildcard");

    writeConfig(config, serverDocument(l));
    fs.chmodSync(config, 0o640);
    const loose = runCli(["serve", "--config", config]);
    expect(loose.exitCode).toBe(2);
    expect(loose.stderr).toContain("permissions are too open");
  });

  test("tokens leave issue-token once and are stored as hashes", () => {
    const l = layout();
    const config = path.join(l.dir, "cfg", "config.json");
    const init = runCli(["init", "--config", config]);
    expect(init.exitCode).toBe(0);
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);
    expect(loadServerConfig(config).tokens).toEqual([]);
    expect(runCli(["init", "--config", config]).exitCode).toBe(1);

    const issue = (label: string) => runCli(["issue-token", label, "--config", config]);
    const issued = issue("caller");
    expect(issued.exitCode).toBe(0);
    expect(issued.stdout).toMatch(/^owt_[0-9a-f]{64}$/);
    expect(issued.stderr).not.toContain(issued.stdout);
    expect(fs.readFileSync(config, "utf8")).not.toContain(issued.stdout);
    expect(findCredential(issued.stdout, loadServerConfig(config).tokens)?.label).toBe("caller");

    // At most four at a time, and a label is never reused silently.
    expect(issue("caller")).toMatchObject({ exitCode: 1, stdout: "" });
    for (const label of ["caller-2", "caller-3", "caller-4"]) {
      expect(issue(label).exitCode).toBe(0);
    }
    expect(issue("caller-5")).toMatchObject({ exitCode: 1, stdout: "" });
    expect(runCli(["revoke-token", "caller", "--config", config]).exitCode).toBe(0);
    expect(runCli(["revoke-token", "caller", "--config", config]).exitCode).toBe(1);
    expect(findCredential(issued.stdout, loadServerConfig(config).tokens)).toBeUndefined();
    expect(loadServerConfig(config).tokens.map((token) => token.label)).toEqual([
      "caller-2",
      "caller-3",
      "caller-4",
    ]);
  });

  test("the webhook URL goes in through stdin, is never echoed and comes out again", () => {
    const l = layout();
    const config = path.join(l.dir, "cfg", "config.json");
    expect(runCli(["init", "--config", config]).exitCode).toBe(0);
    const notify = () => loadServerConfig(config).notify;
    const set = (stdin: string, ...options: string[]) => {
      const done = runCli(["set-webhook", "--stdin", ...options, "--config", config], stdin);
      expect(done.stdout + done.stderr).not.toContain(WEBHOOK_TOKEN);
      return done;
    };

    const dashboard = "http://100.64.0.12:47831/dashboard";
    expect(set(`${WEBHOOK_URL}\n`, "--dashboard", dashboard).exitCode).toBe(0);
    expect(notify()).toEqual({
      webhookUrl: WEBHOOK_URL,
      mentionUserId: null,
      dashboardUrl: dashboard,
    });
    // Options add to what is there; a bad value changes nothing.
    expect(set(WEBHOOK_URL, "--mention", "100000000000000001").exitCode).toBe(0);
    expect(notify()).toMatchObject({
      mentionUserId: "100000000000000001",
      dashboardUrl: dashboard,
    });
    expect(set(WEBHOOK_URL, "--mention", "someone").exitCode).toBe(1);
    expect(set(WEBHOOK_URL.replace("discord.com", "example.com")).exitCode).toBe(1);
    expect(notify()).toMatchObject({ mentionUserId: "100000000000000001" });
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);

    const check = runCli(["check", "--config", config]);
    expect(check.stdout).toMatch(/notices +on/);
    expect(check.stdout).not.toContain(WEBHOOK_TOKEN);

    // An argument would end up in the shell history.
    const argument = runCli(["set-webhook", WEBHOOK_URL, "--config", config]);
    expect(argument.exitCode).toBe(2);
    expect(argument.stderr).not.toContain(WEBHOOK_TOKEN);

    expect(runCli(["remove-webhook", "--config", config]).exitCode).toBe(0);
    expect(notify()).toBeNull();
    expect(runCli(["remove-webhook", "--config", config]).exitCode).toBe(1);
    expect(runCli(["test-webhook", "--config", config])).toMatchObject({ exitCode: 1, stdout: "" });
  });

  test("an agent is registered, rotated and removed without its token leaving the machine", () => {
    const l = layout();
    const config = path.join(l.dir, "cfg", "config.json");
    const agentConfig = path.join(l.dir, "cfg", "agent.json");
    expect(runCli(["init", "--config", config]).exitCode).toBe(0);

    const server = "ws://127.0.0.1:47831/agent";
    const initAgent = runCli([
      "init-agent",
      "--config",
      agentConfig,
      "--server",
      server,
      "--label",
      "agent-1",
    ]);
    expect(initAgent.exitCode).toBe(0);
    const agentToken = JSON.parse(fs.readFileSync(agentConfig, "utf8")).token;
    expect(initAgent.stdout).not.toContain(agentToken);

    const entry = () =>
      runCli(["agent-entry", "--config", agentConfig, "--allow-from", "127.0.0.1"]).stdout;
    expect(entry()).not.toContain(agentToken);
    const added = runCli(["add-agent", "--config", config], entry());
    expect(added.exitCode).toBe(0);
    expect(findCredential(agentToken, loadServerConfig(config).agents)?.label).toBe("agent-1");
    expect(loadServerConfig(config).agents.map((agent) => [agent.label, agent.allowFrom])).toEqual([
      ["agent-1", ["127.0.0.1"]],
    ]);

    // Rotation: a new label and token coexist with the old one, then the old one is removed.
    expect(
      runCli(["init-agent", "--config", agentConfig, "--rotate", "--label", "agent-2"]).exitCode,
    ).toBe(0);
    expect(runCli(["add-agent", "--config", config], entry()).exitCode).toBe(0);
    expect(loadServerConfig(config).agents.map((agent) => agent.label)).toEqual([
      "agent-1",
      "agent-2",
    ]);
    expect(runCli(["remove-agent", "agent-1", "--config", config]).exitCode).toBe(0);
    expect(loadServerConfig(config).agents.map((agent) => agent.label)).toEqual(["agent-2"]);
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);

    expect(
      runCli(
        ["hash-passphrase", "--stdin", "--write", "--config", config],
        "correct horse battery\n",
      ).exitCode,
    ).toBe(0);
    expect(loadServerConfig(config).dashboard.passphraseHash).toStartWith("$argon2id$");
    expect(runCli(["hash-passphrase", "--stdin"], "short\n").exitCode).toBe(1);
  });

  test("a new token has to ask unless told otherwise, and set-access changes only that", () => {
    const l = layout();
    const config = path.join(l.dir, "cfg", "config.json");
    expect(runCli(["init", "--config", config]).exitCode).toBe(0);
    const access = () =>
      Object.fromEntries(loadServerConfig(config).tokens.map((t) => [t.label, t.access]));

    const asking = runCli(["issue-token", "one", "--config", config]);
    expect(asking.stderr).toContain("issued a token for one (access: ask)");
    const reading = runCli(["issue-token", "two", "--access", "read", "--config", config]);
    expect(reading.stderr).toContain("(access: read)");
    expect(access()).toEqual({ one: "ask", two: "read" });
    expect(runCli(["revoke-token", "two", "--config", config]).exitCode).toBe(0);
    const wrong = runCli(["issue-token", "two", "--access", "admin", "--config", config]);
    expect(wrong).toMatchObject({ exitCode: 2, stdout: "" });
    expect(access()).toEqual({ one: "ask" });

    const before = JSON.parse(fs.readFileSync(config, "utf8"));
    const raised = runCli(["set-access", "one", "full", "--config", config]);
    expect(raised.exitCode).toBe(0);
    expect(raised.stdout).toContain("without asking");
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({
      ...before,
      tokens: [{ ...before.tokens[0], access: "full" }],
    });
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);
    const lowered = runCli(["set-access", "one", "read", "--config", config]);
    expect(lowered.stdout).not.toContain("without asking");
    expect(access()).toEqual({ one: "read" });

    expect(runCli(["set-access", "nobody", "read", "--config", config]).exitCode).toBe(1);
    expect(runCli(["set-access", "one", "root", "--config", config]).exitCode).toBe(2);
    expect(runCli(["check", "--config", config]).stdout).toContain("one(read)");
  });

  test("the relay token stays in the config; --generate prints only its hash", () => {
    const l = layout();
    const config = path.join(l.dir, "cfg", "config.json");
    expect(runCli(["init", "--config", config]).exitCode).toBe(0);
    const relay = () => loadServerConfig(config).relay;
    const url = "https://relay.example.com";

    const token = "r".repeat(43);
    const set = runCli(["set-relay", "--url", url, "--stdin", "--config", config], `${token}\n`);
    expect(set.exitCode).toBe(0);
    expect(set.stdout + set.stderr).not.toContain(token);
    expect(relay()).toEqual({ url, token });

    const generated = runCli(["set-relay", "--url", url, "--generate", "--config", config]);
    expect(generated.exitCode).toBe(0);
    const made = relay()?.token as string;
    expect(made).not.toBe(token);
    expect(generated.stdout).toBe(sha256Hex(made));
    expect(generated.stderr).not.toContain(made);
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);

    // Refusals change nothing and never repeat the token.
    for (const args of [
      ["set-relay", token, "--url", url],
      ["set-relay", "--url", url, "--token", token],
      ["set-relay", "--url", "http://relay.example.com", "--stdin"],
      ["set-relay", "--stdin"],
    ]) {
      const done = runCli([...args, "--config", config], token);
      expect(done.exitCode).not.toBe(0);
      expect(done.stdout + done.stderr).not.toContain(token);
      expect(relay()?.token).toBe(made);
    }
    const failed = runCli(["set-relay", "--url", "nope", "--generate", "--config", config]);
    expect(failed).toMatchObject({ exitCode: 1, stdout: "" });

    expect(runCli(["remove-relay", "--config", config]).exitCode).toBe(0);
    expect(relay()).toBeNull();
    expect(runCli(["remove-relay", "--config", config]).exitCode).toBe(1);
  });

  const asking = (label: string, token: string) => ({ ...credential(label, token), access: "ask" });
  const create = ["worktree", "create", "--repo", "id:repo-1", "--name", "x"];

  /** This process serves the admin socket, so the CLI must not be spawned synchronously. */
  function talkingTo(h: Harness) {
    return async (...args: string[]) => {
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
  }

  test("pending and approve --grant say what the caller had read", async () => {
    const relay = fakeRelay();
    const h = await Harness.start({
      server: { relay: relay.settings, tokens: [asking("primary", TOKEN)] },
    });
    const cli = talkingTo(h);
    try {
      await h.run(create);
      expect((await cli("pending")).stdout).not.toContain("caution");
      relay.memberTextAt = Date.now() - 120_000;
      await h.run(create);
      relay.memberTextAt = "?";
      await h.run(create);
      relay.hold = "reading";
      relay.memberTextAt = null;
      const last = (await h.run(create)).json.pending as string;
      const working = "caution: it is working on text from others right now";
      const listed = (await cli("pending")).stdout;
      expect(listed).toContain("caution: it had read text from others 2 min before");
      expect(listed).toContain("caution: nobody can tell whether it had read text from others");
      expect(listed).toContain(working);
      expect(listed).not.toContain("stopped");
      relay.hold = "stopped";
      await h.run(create);
      expect((await cli("pending")).stdout).toContain("caution: somebody has stopped it for now");
      relay.hold = "reading";
      const approved = await cli("approve", last, "--grant");
      expect(approved.exitCode).toBe(0);
      expect(approved.stdout).toContain(working);
      expect(approved.stdout).toContain("no grant was given to primary");
    } finally {
      await h.stop();
      await relay.stop();
    }
  }, 30_000);

  test("approve --grant, grants, status and end-grant; a changed token loses its grant", async () => {
    const h = await Harness.start({
      server: { tokens: [asking("primary", TOKEN), asking("next", TOKEN2)] },
    });
    setPlaces(h.l, { term_1: [`repo-1::${h.l.worktree}`] });
    const cli = talkingTo(h);
    try {
      const rm = ["worktree", "rm", "--worktree", `path:${h.l.worktree}`];
      const removal = (await h.run(rm)).json.pending as string;
      const refused = await cli("approve", removal, "--grant");
      expect(refused.exitCode).toBe(2);
      expect(refused.stderr).toContain("--grant does not apply to `worktree rm`");
      expect(h.server.approvals.list().map((item) => item.id)).toEqual([removal]);
      expect((await cli("grants")).stdout).toContain("no grants");

      const grant = async () => {
        const id = (await h.run(create)).json.pending as string;
        const approved = await cli("approve", id, "--grant");
        expect(approved.stdout).toContain("primary  may act without asking for 60 min");
      };
      await grant();
      expect((await h.run(create)).status).toBe(200);
      expect((await cli("grants")).stdout).toContain("allowed from cli");
      // That one still runs, but this approval gave none.
      const type = ["terminal", "send", "--terminal=term_1", "--text=x"];
      const typing = (await h.run(type)).json.pending as string;
      expect((await cli("approve", typing, "--grant")).stdout).toContain(
        "no grant was given to primary",
      );
      const status = (await cli("status")).stdout;
      expect(status).toContain("primary (ask), acts without asking for 60 min");
      expect(status).toContain("next (ask)\n");
      expect(JSON.parse((await cli("status", "--json")).stdout)).toMatchObject({
        tokens: [{ label: "primary", access: "ask" }, { label: "next" }],
        grants: [{ label: "primary" }],
      });

      expect((await cli("end-grant", "primary")).exitCode).toBe(0);
      expect((await h.run(create)).status).toBe(202);
      expect((await cli("end-grant", "primary")).exitCode).toBe(1);

      await grant();
      expect((await cli("set-access", "primary", "read")).exitCode).toBe(0);
      expect((await cli("grants")).stdout).toContain("no grants");
      // Raising it again does not bring the grant back.
      expect((await cli("set-access", "primary", "ask")).exitCode).toBe(0);
      expect((await h.run(create)).status).toBe(202);

      await grant();
      expect((await cli("revoke-token", "primary")).exitCode).toBe(0);
      expect((await cli("grants")).stdout).toContain("no grants");
    } finally {
      await h.stop();
    }
  }, 30_000);
});
