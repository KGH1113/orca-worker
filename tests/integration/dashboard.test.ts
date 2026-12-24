import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BootState, Snapshot } from "../../src/interfaces/dashboard/contract.ts";
import {
  AGENT_TOKEN,
  cleanup,
  credential,
  expectNoSecrets,
  Harness,
  type HarnessOptions,
  PASSPHRASE,
  serverDocument,
  TOKEN,
  until,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

/** A browser tab: keeps the cookie and CSRF token and sends Origin like browsers do. */
class Tab {
  cookie = "";
  csrf = "";

  constructor(readonly h: Harness) {}

  post(name: string, body: unknown, headers: Record<string, string> = {}) {
    return this.h.request("POST", `/dashboard/api/${name}`, {
      body,
      headers: {
        origin: this.h.baseUrl,
        cookie: this.cookie,
        "x-csrf-token": this.csrf,
        ...headers,
      },
    });
  }

  async login(passphrase = PASSPHRASE) {
    const response = await this.post("login", { passphrase });
    if (response.status === 200) {
      this.cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      this.csrf = response.json.csrf;
    }
    return response;
  }

  get sessionId(): string {
    return this.cookie.split("=")[1] ?? "";
  }

  /** Opens the event stream and collects its snapshots. */
  async events() {
    const abort = new AbortController();
    const response = await fetch(`${this.h.baseUrl}/dashboard/api/events`, {
      headers: { cookie: this.cookie },
      signal: abort.signal,
    });
    const snapshots: Snapshot[] = [];
    const state = { ended: false };
    const decoder = new TextDecoder();
    const reading = (async () => {
      let buffer = "";
      try {
        for await (const chunk of response.body ?? []) {
          buffer += decoder.decode(chunk, { stream: true });
          const messages = buffer.split("\n\n");
          buffer = messages.pop() ?? "";
          for (const message of messages) {
            if (message.startsWith("data: ")) snapshots.push(JSON.parse(message.slice(6)));
          }
        }
      } catch {
        // Aborted by the test.
      }
      state.ended = true;
    })();
    return {
      response,
      snapshots,
      state,
      last: () => snapshots.at(-1),
      close: async () => {
        abort.abort();
        await reading;
      },
    };
  }
}

function bootOf(html: string): BootState {
  const json = /<script type="application\/json" id="boot">(.*?)<\/script>/s.exec(html)?.[1];
  return JSON.parse(json ?? "null");
}

async function withHarness(options: HarnessOptions, body: (h: Harness) => Promise<void>) {
  const h = await Harness.start(options);
  try {
    await body(h);
  } finally {
    await h.stop();
  }
}

const rm = (h: Harness) => ["worktree", "rm", "--worktree", `path:${h.l.worktree}`];
const requestRm = async (h: Harness) => (await h.run(rm(h))).json.pending as string;

describe("page and assets", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.start({ agent: false });
  });
  afterAll(() => h.stop());

  test("the page runs only its own files and reveals nothing before login", async () => {
    const page = await h.request("GET", "/dashboard");
    expect(page.status).toBe(200);
    expect(bootOf(page.text)).toEqual({ status: "signed_out" });
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("font-src data:");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe");
    expect(page.headers.get("cache-control")).toBe("no-store");
  });

  test("assets are hashed, immutable and precompressed", async () => {
    const { text } = await h.request("GET", "/dashboard");
    const script = /src="([^"]+\.js)"/.exec(text)?.[1] ?? "";
    const style = /href="([^"]+\.css)"/.exec(text)?.[1] ?? "";
    for (const path of [script, style]) {
      const sizes: number[] = [];
      for (const [accept, expected] of [
        ["identity", null],
        ["gzip, deflate", "gzip"],
        ["gzip, deflate, br", "br"],
        ["br;q=0, gzip", "gzip"],
      ] as const) {
        const response = await fetch(h.baseUrl + path, {
          headers: { "accept-encoding": accept },
          decompress: false,
        } as RequestInit);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-encoding")).toBe(expected);
        expect(response.headers.get("cache-control")).toContain("immutable");
        sizes.push((await response.arrayBuffer()).byteLength);
      }
      expect(sizes[1]).toBeLessThan(sizes[0] ?? 0);
      expect(sizes[2]).toBeLessThan(sizes[1] ?? 0);
    }
  });
});

describe("access", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.start();
  });
  afterAll(() => h.stop());

  test("worker and agent tokens can never pass the approval routes", async () => {
    const routes = [
      ["GET", "/dashboard"],
      ["GET", "/dashboard/api/session"],
      ["GET", "/dashboard/api/events"],
      ["POST", "/dashboard/api/approve"],
      ["POST", "/dashboard/api/login"],
      ["GET", "/dashboard/nope"],
    ] as const;
    for (const token of [TOKEN, AGENT_TOKEN]) {
      for (const [method, route] of routes) {
        const body = method === "POST" ? { id: "rm-0000" } : undefined;
        const response = await h.request(method, route, { token, body });
        expect(response.status).toBe(403);
        expect(response.json).toEqual({ ok: false, error: "forbidden" });
      }
    }
    // Nor does a token typed in as the passphrase.
    expect((await new Tab(h).login(TOKEN)).status).toBe(401);
  });

  test("login → approve needs session, CSRF token and origin; it runs once", async () => {
    const tab = new Tab(h);
    expect((await tab.login("wrong passphrase")).status).toBe(401);
    const loggedIn = await tab.login();
    expect(loggedIn.status).toBe(200);
    const setCookie = loggedIn.headers.get("set-cookie") ?? "";
    for (const attribute of ["HttpOnly", "SameSite=Strict", "Path=/dashboard"]) {
      expect(setCookie).toContain(attribute);
    }

    const id = await requestRm(h);
    const page = await h.request("GET", "/dashboard", { headers: { cookie: tab.cookie } });
    expect(bootOf(page.text)).toMatchObject({
      status: "signed_in",
      csrf: tab.csrf,
      snapshot: { pending: [{ id, argv: rm(h) }], agent: { label: "agent-a" } },
    });

    h.resetOrcaCalls();
    const body = { id };
    const refused: [Record<string, string>, number][] = [
      [{ "x-csrf-token": "" }, 403],
      [{ "x-csrf-token": "x" }, 403],
      [{ origin: "http://evil.example" }, 403],
      [{ origin: "null" }, 403],
      [{ origin: "" }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403],
      [{ cookie: "" }, 401],
      [{ cookie: "ow_session=nope" }, 401],
      [{ authorization: `Bearer ${tab.sessionId}` }, 403],
    ];
    for (const [headers, status] of refused) {
      expect((await tab.post("approve", body, headers)).status).toBe(status);
      expect((await tab.post("deny", body, headers)).status).toBe(status);
    }
    expect((await tab.post("approve", { id: "../../x" })).status).toBe(400);
    expect((await tab.post("approve", { id, extra: 1 })).status).toBe(400);
    expect(h.orcaCalls()).toHaveLength(0);

    const done = await tab.post("approve", body);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ status: "executed", id, body: { ok: true, exit: 0 } });
    expect((await tab.post("approve", body)).status).toBe(404);
    expect(h.orcaCalls().map((call) => call.argv)).toEqual([rm(h)]);
    expect(h.auditEntries()).toContainEqual(
      expect.objectContaining({ event: "approve", approver: "dashboard" }),
    );
  });

  test("a session never authorizes /run, and its secrets stay out of the logs", async () => {
    const tab = new Tab(h);
    await tab.login();
    const attempts: Record<string, string>[] = [
      { cookie: tab.cookie, "x-csrf-token": tab.csrf },
      { authorization: `Bearer ${tab.sessionId}` },
      { authorization: `Bearer ${tab.csrf}` },
    ];
    for (const headers of attempts) {
      const response = await h.request("POST", "/run", { body: { argv: ["status"] }, headers });
      expect(response.status).toBe(401);
    }
    expectNoSecrets(h.everything());
    expect(h.everything()).not.toContain(tab.sessionId);
    expect(h.everything()).not.toContain(tab.csrf);
  });

  test("denying runs nothing", async () => {
    const tab = new Tab(h);
    await tab.login();
    const id = await requestRm(h);
    h.resetOrcaCalls();
    expect((await tab.post("deny", { id })).json).toMatchObject({ status: "denied", id });
    expect((await tab.post("deny", { id })).status).toBe(404);
    expect(h.orcaCalls()).toHaveLength(0);
  });
});

describe("asking before acting", () => {
  const asking = { server: { tokens: [{ ...credential("arlo", TOKEN), access: "ask" }] } };
  const create = (name: string) => [
    ...["worktree", "create", "--repo", "id:repo-1", "--name", name, "--prompt", "고쳐 주세요"],
  ];

  test("a card carries the place, and allowing once allows only that", () =>
    withHarness(asking, async (h) => {
      const tab = new Tab(h);
      await tab.login();
      const events = await tab.events();
      const id = (await h.run(create("a"))).json.pending as string;
      await until(() => events.last()?.pending[0]?.id === id, 2000, "pending snapshot");
      expect(events.last()?.pending[0]).toMatchObject({
        argv: create("a"),
        place: "repo",
        grantable: true,
        requestedBy: "arlo",
      });
      expect((await tab.post("approve", { id })).json.status).toBe("executed");
      expect((await h.run(create("b"))).status).toBe(202);
      await events.close();
    }));

  test("allowing for an hour runs it, lets the token act, and can be ended at once", () =>
    withHarness(asking, async (h) => {
      const tab = new Tab(h);
      await tab.login();
      const events = await tab.events();
      const id = (await h.run(create("a"))).json.pending as string;
      expect((await tab.post("approve", { id, grant: true })).json.status).toBe("executed");
      await until(() => events.last()?.grants.length === 1, 2000, "grant snapshot");
      expect(events.last()?.grants[0]).toMatchObject({ label: "arlo", givenBy: "dashboard" });
      expect(events.last()?.grants[0]?.expiresIn).toBeGreaterThan(3500);
      expect((await h.run(create("b"))).status).toBe(200);
      // Deleting is still asked about, and has no hour to give.
      expect((await h.run(rm(h))).status).toBe(202);
      await until(() => events.last()?.pending.length === 1, 2000, "removal snapshot");
      expect(events.last()?.pending[0]?.grantable).toBe(false);

      expect((await tab.post("end-grant", { label: "arlo" }, { "x-csrf-token": "" })).status).toBe(
        403,
      );
      expect((await tab.post("end-grant", { label: "arlo" })).json).toEqual({ ok: true });
      await until(() => events.last()?.grants.length === 0, 2000, "grant to end");
      expect((await tab.post("end-grant", { label: "arlo" })).status).toBe(404);
      expect((await h.run(create("c"))).status).toBe(202);
      const logged = events.last()?.activity.map(({ event }) => event);
      expect(logged).toContain("granted");
      expect(logged).toContain("grant_ended");
      await events.close();
    }));
});

describe("live updates", () => {
  test("the stream pushes new requests, decisions and agent changes", () =>
    withHarness({}, async (h) => {
      const tab = new Tab(h);
      expect((await h.request("GET", "/dashboard/api/events")).status).toBe(401);
      await tab.login();
      const events = await tab.events();
      expect(events.response.headers.get("content-type")).toContain("text/event-stream");
      await until(() => events.snapshots.length > 0, 2000, "first snapshot");
      expect(events.last()?.pending).toEqual([]);

      const id = await requestRm(h);
      await until(() => events.last()?.pending[0]?.id === id, 2000, "pending snapshot");
      await tab.post("approve", { id });
      await until(
        () => events.last()?.activity[0]?.event === "approve" && !events.last()?.pending.length,
        2000,
        "approval snapshot",
      );
      await h.agent?.stop(0);
      await until(() => events.last()?.agent === null, 2000, "agent snapshot");
      const about = events.last()?.activity.filter((item) => item.pending === id);
      expect(about?.map(({ event }) => event)).toEqual(["approve", "pending"]);
      expectNoSecrets(JSON.stringify(events.snapshots));
      expect(JSON.stringify(events.snapshots)).not.toContain(tab.csrf);
      await events.close();
    }));

  test("logging out and changing the passphrase end the session and its streams", () =>
    withHarness({ agent: false }, async (h) => {
      const tab = new Tab(h);
      await tab.login();
      const first = await tab.events();
      const loggedOut = await tab.post("logout", {});
      expect(loggedOut.json).toEqual({ status: "signed_out" });
      expect(loggedOut.headers.get("set-cookie")).toContain("Max-Age=0");
      await until(() => first.state.ended, 2000, "stream to end after logout");
      expect((await tab.post("approve", { id: "rm-0000" })).status).toBe(401);

      await tab.login();
      const second = await tab.events();
      const passphrase_hash = await Bun.password.hash("another passphrase", {
        algorithm: "argon2id",
        memoryCost: 19_456,
        timeCost: 2,
      });
      writeConfig(
        h.configFile,
        serverDocument(h.l, { dashboard: { passphrase_hash, session_ttl_s: 3600 } }),
      );
      expect(h.server.reload().ok).toBe(true);
      await until(() => second.state.ended, 2000, "stream to end after reload");
      expect((await tab.post("approve", { id: "rm-0000" })).status).toBe(401);
    }));

  test("sessions expire", () =>
    withHarness({ agent: false }, async (h) => {
      const tab = new Tab(h);
      await tab.login();
      h.clockOffsetMs = 3_600_000;
      const response = await h.request("GET", "/dashboard/api/session", {
        headers: { cookie: tab.cookie },
      });
      expect(response.json).toEqual({ status: "signed_out" });
      expect((await tab.post("deny", { id: "rm-0000" })).status).toBe(401);
    }));
});

test("login failures are limited to five per client in five minutes", () =>
  withHarness({ agent: false }, async (h) => {
    const tab = new Tab(h);
    for (let i = 0; i < 5; i++) expect((await tab.login(`wrong-${i}`)).status).toBe(401);
    const limited = await tab.login();
    expect(limited.status).toBe(429);
    expect(limited.json.retry_after).toBeGreaterThan(0);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  }));

test("without a passphrase hash the dashboard is disabled (503)", () =>
  withHarness({ server: { dashboard: { passphrase_hash: "" } }, agent: false }, async (h) => {
    const page = await h.request("GET", "/dashboard");
    expect(page.status).toBe(503);
    expect(bootOf(page.text)).toEqual({ status: "disabled" });
    expect((await new Tab(h).login("anything")).status).toBe(503);
  }));
