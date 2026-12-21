/** The CLI as real processes: serve + agent, signals, refusals and config commands. */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadServerConfig } from "../../src/infrastructure/config/server-config.ts";
import {
  agentDocument,
  BUN,
  cleanup,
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
    const tokens = [
      { label: "primary", token: TOKEN },
      { label: "next", token: TOKEN2 },
    ];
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

      writeConfig(config, serverDocument(l, { tokens: [{ label: "next", token: TOKEN2 }] }));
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

  test("config commands never print tokens", () => {
    const l = layout();
    const config = path.join(l.dir, "cfg", "config.json");
    const agentConfig = path.join(l.dir, "cfg", "agent.json");

    const init = runCli(["init", "--config", config]);
    expect(init.exitCode).toBe(0);
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);
    const callerToken = JSON.parse(fs.readFileSync(config, "utf8")).tokens[0].token;
    expect(callerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(init.stdout + init.stderr).not.toContain(callerToken);
    expect(runCli(["init", "--config", config]).exitCode).toBe(1);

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
    const added = runCli(["add-agent", "--config", config], entry());
    expect(added.exitCode).toBe(0);
    expect(added.stdout).not.toContain(agentToken);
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
