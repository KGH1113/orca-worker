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
import {
  AGENT_TOKEN,
  agentDocument,
  cleanup,
  expectNoSecrets,
  layout,
  serverDocument,
  TOKEN,
  TOKEN2,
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
  test("refuses unsafe binds, reserved ports, weak or duplicate tokens and unknown keys", () => {
    const l = layout();
    const invalid: Record<string, unknown>[] = [
      { bind: ["0.0.0.0"] },
      { bind: ["::"] },
      { bind: ["192.168.0.2"] },
      { bind: [] },
      { port: 6768 },
      { port: 80 },
      { tokens: [{ label: "x", token: "short" }] },
      {
        tokens: [
          { label: "a", token: TOKEN },
          { label: "b", token: TOKEN },
        ],
      },
      {
        tokens: [
          { label: "a", token: TOKEN },
          { label: "b", token: TOKEN2 },
          { label: "c", token: AGENT_TOKEN },
        ],
      },
      // An agent token equal to a caller token, and a label used twice.
      { agents: [{ label: "agent-a", token: TOKEN, allow_from: ["127.0.0.1"] }] },
      { agents: [{ label: "primary", token: AGENT_TOKEN, allow_from: ["127.0.0.1"] }] },
      { agents: [{ label: "agent-a", token: AGENT_TOKEN, allow_from: ["0.0.0.0"] }] },
      { agents: [{ label: "agent-a", token: AGENT_TOKEN, allow_from: [] }] },
      { agents: [{ label: "agent-a", token: AGENT_TOKEN }] },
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
    const config = parseServerConfig({ tokens: [{ label: "primary", token: TOKEN }] });
    expect(config).toMatchObject({
      bind: ["127.0.0.1"],
      port: 47831,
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

  test("the file must be ours and 0600, and parse errors do not quote its content", () => {
    const l = layout();
    const file = writeConfig(path.join(l.dir, "config.json"), serverDocument(l));
    expect(() => loadServerConfig(file)).not.toThrow();
    fs.chmodSync(file, 0o644);
    expect(() => loadServerConfig(file)).toThrow(/permissions are too open/);
    fs.chmodSync(file, 0o600);
    fs.writeFileSync(file, `{"tokens": [{"label": "x", "token": "${TOKEN}"`);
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
