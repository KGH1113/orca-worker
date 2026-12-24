/** The CLI as real processes: serve + agent, signals, refusals and config commands. */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { findCredential } from "../../src/application/server/credentials.ts";
import { loadServerConfig } from "../../src/infrastructure/config/server-config.ts";
import { WEBHOOK_TOKEN, WEBHOOK_URL } from "../support/fake-discord.ts";
import {
  agentDocument,
  BUN,
  cleanup,
  credential,
  ENTRY,
  expectNoSecrets,
  layout,
  serverDocument,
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

    // Rotation: at most two at a time, and a label is never reused silently.
    expect(issue("caller")).toMatchObject({ exitCode: 1, stdout: "" });
    expect(issue("caller-2").exitCode).toBe(0);
    expect(issue("caller-3")).toMatchObject({ exitCode: 1, stdout: "" });
    expect(runCli(["revoke-token", "caller", "--config", config]).exitCode).toBe(0);
    expect(runCli(["revoke-token", "caller", "--config", config]).exitCode).toBe(1);
    expect(findCredential(issued.stdout, loadServerConfig(config).tokens)).toBeUndefined();
    expect(loadServerConfig(config).tokens.map((token) => token.label)).toEqual(["caller-2"]);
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
});
