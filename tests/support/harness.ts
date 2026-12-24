/**
 * Test harness: a server and an agent in this process, talking the real protocol over
 * 127.0.0.1. orca is replaced by tests/support/fake-orca.ts.
 */
import { expect } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentSettings } from "../../src/application/agent/settings.ts";
import { AgentApp } from "../../src/bootstrap/agent-app.ts";
import { ServerApp } from "../../src/bootstrap/server-app.ts";
import { COMMANDS_HASH } from "../../src/domain/argv/command-table.ts";
import { parseAgentConfig } from "../../src/infrastructure/config/agent-config.ts";
import { loadServerConfig } from "../../src/infrastructure/config/server-config.ts";
import type { Fetch } from "../../src/infrastructure/notifications/discord-notifier.ts";
import { PROTOCOL_VERSION } from "../../src/interfaces/agent-link/protocol.ts";
import type { ProtocolTimings } from "../../src/interfaces/agent-link/timings.ts";
import { sha256Hex } from "../../src/shared/crypto.ts";

export const ROOT = path.resolve(import.meta.dir, "..", "..");
export const ENTRY = path.join(ROOT, "src", "main.ts");
export const BUN = process.execPath;
const FAKE_ORCA = path.join(ROOT, "tests", "support", "fake-orca.ts");

export const TOKEN = `owt_${"a".repeat(64)}`;
export const TOKEN2 = `owt_${"b".repeat(64)}`;
export const AGENT_TOKEN = `owt_${"c".repeat(64)}`;
export const UNKNOWN_TOKEN = `owt_${"d".repeat(64)}`;
export const PASSPHRASE = "correct horse battery staple";
export const PASS_HASH = await Bun.password.hash(PASSPHRASE, {
  algorithm: "argon2id",
  memoryCost: 19_456,
  timeCost: 2,
});
const SECRETS = [TOKEN, TOKEN2, AGENT_TOKEN, PASSPHRASE];

/** Fast reconnects so tests do not wait on backoff. */
export const TEST_TIMINGS: Partial<ProtocolTimings> = {
  reconnectBaseMs: 30,
  reconnectMaxMs: 150,
  reconnectSlowMs: 150,
  reconnectMismatchMs: 150,
};

/** The session context an agent might inherit; orca must never see it. */
export const PARENT_ENV = {
  ...process.env,
  ORCA_TERMINAL_HANDLE: "term_parent_session",
  ORCA_ENVIRONMENT: "remote-env",
};

const tempDirs: string[] = [];

/** A fresh directory under /tmp (Unix socket paths must stay short). */
export function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync("/tmp/owt-"));
  tempDirs.push(dir);
  return dir;
}

export function cleanup(): void {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

export async function until(
  check: () => boolean | Promise<boolean>,
  ms = 5000,
  what = "condition",
) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export type JsonObject = Record<string, unknown>;

export function readJsonl(file: string): JsonObject[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/**
 * An allowed repo, its Orca worktree root, a directory outside the allowlist, a symlink from the
 * repo pointing outside, and a fake orca wrapper that records calls into `state`.
 */
export function layout() {
  const dir = tempDir();
  const repo = path.join(dir, "repo");
  const worktreeRoot = path.join(dir, "workspaces", "repo");
  const worktree = path.join(worktreeRoot, "wt1");
  const outside = path.join(dir, "outside");
  const state = path.join(dir, "state");
  for (const directory of [repo, worktree, outside, state])
    fs.mkdirSync(directory, { recursive: true });
  fs.symlinkSync(outside, path.join(repo, "escape"));
  const orca = path.join(dir, "bin", "orca");
  fs.mkdirSync(path.dirname(orca));
  fs.writeFileSync(
    orca,
    `#!/bin/sh\nFAKE_ORCA_DIR='${state}' exec '${BUN}' '${FAKE_ORCA}' "$@"\n`,
    {
      mode: 0o755,
    },
  );
  return { dir, repo, worktreeRoot, worktree, outside, state, orca };
}
export type Layout = ReturnType<typeof layout>;

/** Terminals and agents the fake orca knows: id → worktrees as `<repo id>::<path>`. */
export function setPlaces(l: Layout, places: Record<string, readonly string[]>): void {
  fs.writeFileSync(path.join(l.state, "places.json"), JSON.stringify(places));
}

/** A token as the server config lists it. */
export function credential(label: string, token: string) {
  return { label, sha256: sha256Hex(token) };
}

export function serverDocument(l: Layout, overrides: Record<string, unknown> = {}) {
  return {
    bind: ["127.0.0.1"],
    port: 0,
    tokens: [credential("primary", TOKEN)],
    agents: [{ ...credential("agent-a", AGENT_TOKEN), allow_from: ["127.0.0.1"] }],
    dashboard: { passphrase_hash: PASS_HASH, session_ttl_s: 3600 },
    audit_path: path.join(l.dir, "audit.jsonl"),
    admin_socket: path.join(l.dir, "admin.sock"),
    verify_tailscale: false,
    ...overrides,
  };
}

export function agentDocument(l: Layout, port: number, overrides: Record<string, unknown> = {}) {
  return {
    server: `ws://127.0.0.1:${port}/agent`,
    label: "agent-a",
    token: AGENT_TOKEN,
    orca_bin: l.orca,
    repos: [{ id: "repo-1", path: l.repo, worktree_roots: [l.worktreeRoot] }],
    audit_path: path.join(l.dir, "agent-audit.jsonl"),
    ...overrides,
  };
}

export function writeConfig(file: string, document: unknown): string {
  fs.writeFileSync(file, JSON.stringify(document, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

export interface HarnessOptions {
  server?: Record<string, unknown>;
  /** Agent config overrides, or false to start without an agent. */
  agent?: Record<string, unknown> | false;
  timings?: Partial<ProtocolTimings>;
  /** Stands in for Discord. */
  fetch?: Fetch;
}

/** A server plus an agent connected to it. */
export class Harness {
  readonly l = layout();
  readonly logs: string[] = [];
  /** Moves the server clock forward to test expiry. */
  clockOffsetMs = 0;
  server!: ServerApp;
  agent: AgentApp | null = null;
  agentConfig: AgentSettings | null = null;
  configFile = "";
  baseUrl = "";
  private timings: Partial<ProtocolTimings> = TEST_TIMINGS;

  static async start(options: HarnessOptions = {}): Promise<Harness> {
    const harness = new Harness();
    harness.timings = { ...TEST_TIMINGS, ...options.timings };
    harness.configFile = writeConfig(
      path.join(harness.l.dir, "config.json"),
      serverDocument(harness.l, options.server),
    );
    harness.server = await ServerApp.create(loadServerConfig(harness.configFile), {
      now: () => Date.now() + harness.clockOffsetMs,
      timings: harness.timings,
      logSink: (line) => harness.logs.push(line),
      fetch: options.fetch,
    });
    await harness.server.start();
    harness.baseUrl = `http://127.0.0.1:${harness.server.port}`;
    if (options.agent !== false) await harness.startAgent(options.agent ?? {});
    return harness;
  }

  async startAgent(overrides: Record<string, unknown> = {}): Promise<AgentApp> {
    this.agentConfig = parseAgentConfig(agentDocument(this.l, this.server.port, overrides));
    const agent = new AgentApp(this.agentConfig, {
      timings: this.timings,
      logSink: (line) => this.logs.push(line),
      env: PARENT_ENV,
    });
    this.agent = agent;
    agent.start();
    await until(() => this.server.gateway.connected && agent.connected, 5000, "agent connection");
    return agent;
  }

  async stop(): Promise<void> {
    await this.agent?.stop(0);
    await this.server.stop();
  }

  behave(behavior: Record<string, unknown>): void {
    fs.writeFileSync(path.join(this.l.state, "behavior.json"), JSON.stringify(behavior));
  }

  /** Invocations the fake orca recorded. */
  orcaCalls(): JsonObject[] {
    return readJsonl(path.join(this.l.state, "calls.jsonl"));
  }

  resetOrcaCalls(): void {
    fs.rmSync(path.join(this.l.state, "calls.jsonl"), { force: true });
  }

  auditEntries(): JsonObject[] {
    return readJsonl(path.join(this.l.dir, "audit.jsonl"));
  }

  async request(
    method: string,
    route: string,
    options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    let body: string | undefined;
    if (options.body !== undefined) {
      body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      headers["content-type"] ??= "application/json";
    }
    const response = await fetch(this.baseUrl + route, {
      method,
      headers,
      body,
      redirect: "manual",
    });
    const text = await response.text();
    // biome-ignore lint/suspicious/noExplicitAny: assertions read arbitrary fields of the response.
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  run(argv: string[], extra: Record<string, unknown> = {}, token = TOKEN) {
    return this.request("POST", "/run", { token, body: { argv, ...extra } });
  }

  /** Every log line and audit record, for secret-leak checks. */
  everything(): string {
    const files = ["audit.jsonl", "agent-audit.jsonl"].map((name) => path.join(this.l.dir, name));
    return [
      ...this.logs,
      ...files.filter(fs.existsSync).map((file) => fs.readFileSync(file, "utf8")),
    ].join("");
  }
}

export function expectNoSecrets(text: string): void {
  for (const secret of SECRETS) expect(text.includes(secret)).toBe(false);
}

/** A hand-driven agent: sends a (possibly altered) hello, or none, and never answers jobs. */
export function rawAgent(port: number, token: string, hello: Record<string, unknown> | null = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/agent`, {
    headers: { Authorization: `Bearer ${token}` },
  } as unknown as string[]);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.addEventListener("close", (event) =>
      resolve({ code: event.code, reason: event.reason }),
    );
    socket.addEventListener("error", () => resolve({ code: -1, reason: "error" }));
  });
  socket.addEventListener("open", () => {
    if (!hello) return;
    socket.send(
      JSON.stringify({
        t: "hello",
        v: PROTOCOL_VERSION,
        agent: "raw",
        build: "test",
        clock: Date.now(),
        commands_hash: COMMANDS_HASH,
        allowlist_hash: null,
        host: "raw",
        max_concurrent: 1,
        ...hello,
      }),
    );
  });
  return { socket, closed };
}
