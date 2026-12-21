import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { VERSION } from "../../src/shared/version.ts";
import {
  AGENT_TOKEN,
  cleanup,
  expectNoSecrets,
  Harness,
  rawAgent,
  serverDocument,
  TOKEN,
  TOKEN2,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

const TWO_TOKENS = {
  tokens: [
    { label: "primary", token: TOKEN },
    { label: "next", token: TOKEN2 },
  ],
};

describe("authentication", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.start({ server: TWO_TOKENS });
  });
  afterAll(() => h.stop());

  test("only an Authorization: Bearer header counts", async () => {
    const body = { argv: ["status"] };
    const unauthorized = [
      h.request("POST", "/run", { body }),
      h.request("POST", "/run", { token: "x".repeat(40), body }),
      h.request("POST", "/run", {
        body,
        headers: { authorization: `Basic ${btoa(`u:${TOKEN}`)}` },
      }),
      h.request("POST", "/run", { body, headers: { authorization: `bearer ${TOKEN}` } }),
      h.request("POST", `/run?token=${TOKEN}`, { body }),
      // A credential-looking query key fails the request even with a valid header.
      h.request("POST", `/run?access_token=${TOKEN}`, { token: TOKEN, body }),
      h.request("POST", "/run", { token: AGENT_TOKEN, body }),
      h.request("POST", "/run", { body, headers: { cookie: `token=${TOKEN}` } }),
      h.request("POST", "/run", { body: { argv: ["status"], token: TOKEN } }),
    ];
    for (const response of await Promise.all(unauthorized)) expect(response.status).toBe(401);
    expect((await h.request("POST", "/run", { token: TOKEN, body })).status).toBe(200);
    expect((await h.request("POST", "/run", { token: TOKEN2, body })).status).toBe(200);
    expectNoSecrets(h.everything());
  });

  test("/health needs a token and exposes no state, secrets or paths", async () => {
    expect((await h.request("GET", "/health")).status).toBe(401);
    const response = await h.request("GET", "/health", { token: TOKEN });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({
      ok: true,
      version: VERSION,
      token_labels: ["primary", "next"],
      allowlist_hash: h.agentConfig?.allowlistHash,
      agent: "connected",
    });
    expectNoSecrets(response.text);
    expect(response.text).not.toContain(h.l.repo);
  });

  test("caller tokens cannot open the agent endpoint", async () => {
    expect((await rawAgent(h.server.port, TOKEN).closed).code).not.toBe(1000);
    expect(h.auditEntries()).toContainEqual(
      expect.objectContaining({ route: "/agent", http_status: 401 }),
    );
  });
});

describe("rotation and reload", () => {
  test("both tokens work during rotation; reloading without the old one revokes it", async () => {
    const h = await Harness.start({ server: TWO_TOKENS });
    try {
      expect((await h.run(["status"], {}, TOKEN)).status).toBe(200);
      expect((await h.run(["status"], {}, TOKEN2)).status).toBe(200);
      writeConfig(
        h.configFile,
        serverDocument(h.l, { tokens: [{ label: "next", token: TOKEN2 }] }),
      );
      expect(h.server.reload()).toMatchObject({ ok: true, tokenLabels: ["next"] });
      expect((await h.run(["status"], {}, TOKEN)).status).toBe(401);
      expect((await h.run(["status"], {}, TOKEN2)).status).toBe(200);
      expect(h.server.gateway.connected).toBe(true);
    } finally {
      await h.stop();
    }
  });

  test("a broken config on reload keeps the previous one", async () => {
    const h = await Harness.start();
    try {
      fs.writeFileSync(h.configFile, "{ broken");
      expect(h.server.reload().ok).toBe(false);
      expect((await h.run(["status"])).status).toBe(200);
    } finally {
      await h.stop();
    }
  });

  test("removing the agent token disconnects the agent (4001) and keeps it out", async () => {
    const h = await Harness.start();
    try {
      writeConfig(h.configFile, serverDocument(h.l, { agents: [] }));
      h.server.reload();
      expect(h.server.gateway.connected).toBe(false);
      expect((await h.run(["status"])).status).toBe(503);
      await Bun.sleep(400);
      expect(h.server.gateway.connected).toBe(false);
      expect(h.auditEntries()).toContainEqual(
        expect.objectContaining({ event: "agent_disconnect", reason: "token revoked by reload" }),
      );
    } finally {
      await h.stop();
    }
  });

  test("an agent connecting from outside allow_from gets 403", async () => {
    const h = await Harness.start({
      server: { agents: [{ label: "agent-a", token: AGENT_TOKEN, allow_from: ["100.64.0.12"] }] },
      agent: false,
    });
    try {
      expect((await rawAgent(h.server.port, AGENT_TOKEN).closed).code).not.toBe(1000);
      expect(h.server.gateway.connected).toBe(false);
      expect(h.auditEntries()).toContainEqual(
        expect.objectContaining({ route: "/agent", http_status: 403 }),
      );
    } finally {
      await h.stop();
    }
  });
});
