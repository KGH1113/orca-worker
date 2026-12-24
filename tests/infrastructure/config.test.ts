import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { ConfigError } from "../../src/domain/errors.ts";
import { checkAddress } from "../../src/domain/network-address.ts";
import { parseAgentConfig } from "../../src/infrastructure/config/agent-config.ts";
import {
  loadServerConfig,
  parseServerConfig,
} from "../../src/infrastructure/config/server-config.ts";
import { WEBHOOK_TOKEN, WEBHOOK_URL } from "../support/fake-discord.ts";
import {
  AGENT_TOKEN,
  agentDocument,
  cleanup,
  credential,
  expectNoSecrets,
  layout,
  serverDocument,
  TOKEN,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

describe("addresses", () => {
  test("only loopback and Tailscale addresses are accepted", () => {
    const allowed = [
      "127.0.0.1",
      "::1",
      "100.64.0.12",
      "100.127.255.255",
      "fd7a:115c:a1e0::1",
      "fd7a:115c:a1e0:0:0:0:0:2",
    ];
    for (const address of allowed) expect(checkAddress(address).ok).toBe(true);

    const refused = [
      "0.0.0.0",
      "::",
      "192.168.1.10",
      "10.0.0.1",
      "8.8.8.8",
      "100.128.0.1",
      "fd7a:115c:a1e1::1",
      "127.1",
      "localhost",
      "017.0.0.1",
      "fe80::1%en0",
      "::ffff:127.0.0.1",
      47831,
      null,
    ];
    for (const address of refused) expect(checkAddress(address).ok).toBe(false);
  });
});

describe("server config", () => {
  test("a token without an access level keeps full access, and an unknown level is refused", () => {
    const l = layout();
    const parse = (entry: object) =>
      parseServerConfig(serverDocument(l, { tokens: [entry] })).tokens[0]?.access;
    const entry = credential("primary", TOKEN);
    expect(parse(entry)).toBe("full");
    for (const access of ["read", "ask", "full"] as const)
      expect(parse({ ...entry, access })).toBe(access);
    for (const access of ["", "admin", "FULL", null, true]) {
      expect(() => parse({ ...entry, access })).toThrow(ConfigError);
    }
  });

  test("the relay link needs an encrypted or local address and a long token", () => {
    const l = layout();
    const token = "t".repeat(43);
    const parse = (relay: object) => parseServerConfig(serverDocument(l, { relay })).relay;
    expect(parseServerConfig(serverDocument(l)).relay).toBeNull();
    for (const url of ["https://relay.example.com", "http://127.0.0.1:8787"]) {
      expect(parse({ url, token })).toEqual({ url, token });
    }
    const refused = [
      "http://relay.example.com",
      "http://localhost:8787",
      "http://100.64.0.12:8787",
      "https://relay.example.com/",
      "https://relay.example.com/path",
      "https://user:pass@relay.example.com",
      "https://relay.example.com?a=1",
      "relay.example.com",
    ];
    for (const url of refused) expect(() => parse({ url, token })).toThrow(ConfigError);
    for (const bad of ["short", `${token} `, "a".repeat(129)]) {
      expect(() => parse({ url: "https://relay.example.com", token: bad })).toThrow(ConfigError);
    }
  });

  test("refuses unsafe binds, reserved ports, raw or duplicate tokens and unknown keys", () => {
    const l = layout();
    const invalid: Record<string, unknown>[] = [
      { bind: ["0.0.0.0"] },
      { bind: ["::"] },
      { bind: ["192.168.0.2"] },
      { bind: [] },
      { port: 6768 },
      { port: 80 },
      { tokens: [{ label: "x", token: TOKEN }] },
      { tokens: [{ label: "x", sha256: TOKEN }] },
      { tokens: [credential("a", TOKEN), credential("b", TOKEN)] },
      { tokens: ["a", "b", "c", "d", "e"].map((label) => credential(label, TOKEN + label)) },
      { tokens: [{ ...credential("a", TOKEN), access: "root" }] },
      // An agent token equal to a caller token, and a label used twice.
      { agents: [{ ...credential("agent-a", TOKEN), allow_from: ["127.0.0.1"] }] },
      { agents: [{ ...credential("primary", AGENT_TOKEN), allow_from: ["127.0.0.1"] }] },
      { agents: [{ ...credential("agent-a", AGENT_TOKEN), allow_from: ["0.0.0.0"] }] },
      { agents: [{ ...credential("agent-a", AGENT_TOKEN), allow_from: [] }] },
      { agents: [credential("agent-a", AGENT_TOKEN)] },
      { dashboard: { passphrase_hash: "pbkdf2_sha256$1000$x$y" } },
      { surprise: true },
    ];
    for (const overrides of invalid) {
      let error: unknown;
      try {
        parseServerConfig(serverDocument(l, overrides));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expectNoSecrets((error as Error).message);
    }
    expect(() => parseServerConfig(serverDocument(l))).not.toThrow();
  });

  test("applies defaults", () => {
    const l = layout();
    const config = parseServerConfig({});
    expect(config).toMatchObject({
      bind: ["127.0.0.1"],
      port: 47831,
      tokens: [],
      agents: [],
      dashboard: { passphraseHash: "", sessionTtlS: 3600 },
      timeout: { defaultS: 120, maxS: 600 },
      verifyTailscale: true,
    });
    expect(config.auditPath).toEndWith("/.local/state/orca-worker/audit.jsonl");
    expect(parseServerConfig(serverDocument(l, { timeout: { max_s: 60 } })).timeout).toEqual({
      defaultS: 60,
      maxS: 60,
    });
  });

  test("notices go to a Discord webhook only, and the URL is never quoted", () => {
    const l = layout();
    const parse = (notify: unknown) => parseServerConfig(serverDocument(l, { notify })).notify;
    const dashboard = "http://100.64.0.12:47831/dashboard";
    expect(parseServerConfig(serverDocument(l)).notify).toBeNull();
    expect(parse({ discord_webhook: WEBHOOK_URL })).toEqual({
      webhookUrl: WEBHOOK_URL,
      mentionUserId: null,
      dashboardUrl: null,
    });
    expect(
      parse({
        discord_webhook: WEBHOOK_URL,
        mention_user_id: "100000000000000001",
        dashboard_url: dashboard,
      }),
    ).toMatchObject({ mentionUserId: "100000000000000001", dashboardUrl: dashboard });

    const urls = [
      WEBHOOK_URL.replace("https:", "http:"),
      WEBHOOK_URL.replace("discord.com", "discord.com.example"),
      WEBHOOK_URL.replace("discord.com", "ptb.discord.com"),
      WEBHOOK_URL.replace("https://", "https://user@"),
      WEBHOOK_URL.replace("/webhooks/", "/webhooks/../webhooks/"),
      `${WEBHOOK_URL}?wait=true`,
      `${WEBHOOK_URL}/messages/1`,
      `${WEBHOOK_URL}\n`,
      "",
    ];
    const invalid = [
      ...urls.map((discord_webhook) => ({ discord_webhook })),
      {},
      { discord_webhook: WEBHOOK_URL, mention_user_id: "@everyone" },
      ...["javascript:alert(1)", "http://u:p@h/", "http://h/?q=1", "http://h/) [x](y", "nope"].map(
        (dashboard_url) => ({ discord_webhook: WEBHOOK_URL, dashboard_url }),
      ),
    ];
    for (const notify of invalid) {
      let message = "";
      try {
        parse(notify);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toStartWith("notify.");
      expect(message).not.toContain(WEBHOOK_TOKEN);
    }
  });

  test("the file must be ours and 0600, and parse errors do not quote its content", () => {
    const l = layout();
    const file = writeConfig(path.join(l.dir, "config.json"), serverDocument(l));
    expect(() => loadServerConfig(file)).not.toThrow();
    fs.chmodSync(file, 0o644);
    expect(() => loadServerConfig(file)).toThrow(/permissions are too open/);
    fs.chmodSync(file, 0o600);
    fs.writeFileSync(file, `{"tokens": [{"label": "x", "sha256": "${TOKEN}"`);
    expect(() => loadServerConfig(file)).toThrow(/invalid JSON/);
    try {
      loadServerConfig(file);
    } catch (error) {
      expectNoSecrets((error as Error).message);
    }
  });
});

describe("agent config", () => {
  test("the server is addressed by an IP literal ws URL, and / is never a repo root", () => {
    const l = layout();
    expect(() => parseAgentConfig(agentDocument(l, 47831))).not.toThrow();
    const servers = [
      "ws://server:47831/agent",
      "ws://100.64.0.1:47831/",
      "http://127.0.0.1:47831/agent",
      "ws://127.0.0.1:47831/agent?token=x",
      "ws://u:p@127.0.0.1:47831/agent",
      "ws://8.8.8.8:47831/agent",
    ];
    for (const server of servers) {
      expect(() => parseAgentConfig(agentDocument(l, 1, { server }))).toThrow(ConfigError);
    }
    expect(() =>
      parseAgentConfig(agentDocument(l, 1, { repos: [{ id: "r", path: "/" }] })),
    ).toThrow(/cannot be allowed/);
    expect(() =>
      parseAgentConfig(agentDocument(l, 1, { repos: [{ id: "r", path: "relative" }] })),
    ).toThrow(ConfigError);
    expect(() => parseAgentConfig(agentDocument(l, 1, { token: "short" }))).toThrow(ConfigError);
  });

  test("the allowlist fingerprint is stable and follows the repo list", () => {
    const l = layout();
    const hash = parseAgentConfig(agentDocument(l, 1)).allowlistHash;
    expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(parseAgentConfig(agentDocument(l, 1)).allowlistHash).toBe(hash);
    expect(parseAgentConfig(agentDocument(l, 1, { repos: [] })).allowlistHash).not.toBe(hash);
  });
});
