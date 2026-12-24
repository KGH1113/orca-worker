import { describe, expect, test } from "bun:test";
import { effectiveTimeout } from "../../src/application/server/settings.ts";
import { readWait } from "../../src/domain/argv/agent-wait.ts";
import { validateArgv } from "../../src/domain/argv/validate-argv.ts";
import { checkWait, isWait, neededTimeS } from "../../src/domain/argv/waiting.ts";

const agentWait = (seconds: number) =>
  validateArgv(["agent", "wait", "--request-id", "r1", "--timeout", `${seconds}`, "--json"]);
const terminalWait = (ms: number) =>
  validateArgv(["terminal", "wait", "--terminal", "t1", "--for", "exit", `--timeout-ms=${ms}`]);
const status = validateArgv(["status"]);

describe("time limits", () => {
  test("a wait has to end before the limit; the refusal names the longest one", () => {
    expect(() => checkWait(agentWait(85), 90)).not.toThrow();
    expect(() => checkWait(agentWait(86), 90)).toThrow(
      "--timeout: at most 85 with a time limit of 90 s",
    );
    expect(() => checkWait(terminalWait(85_000), 90)).not.toThrow();
    expect(() => checkWait(terminalWait(85_001), 90)).toThrow("--timeout-ms: at most 85000 with");
    expect(() => checkWait(agentWait(1), 3)).toThrow("at most 0");
    expect(() => checkWait(status, 1)).not.toThrow();
    expect([agentWait(1), terminalWait(1), status].map(isWait)).toEqual([true, true, false]);
  });

  test("a wait gets its time unless the caller set a limit, up to the configured maximum", () => {
    const timeout = { defaultS: 120, maxS: 600 };
    expect(effectiveTimeout(timeout, null, neededTimeS(agentWait(300)))).toBe(305);
    expect(effectiveTimeout(timeout, null, neededTimeS(agentWait(10)))).toBe(120);
    expect(effectiveTimeout(timeout, 60, neededTimeS(agentWait(300)))).toBe(60);
    expect(effectiveTimeout(timeout, null, neededTimeS(agentWait(900)))).toBe(600);
    expect(effectiveTimeout(timeout, null, neededTimeS(status))).toBe(120);
  });
});

describe("whose message it was", () => {
  const read = (stdout: unknown, exit = 0) =>
    readWait({ ok: exit === 0, exit, stdout: JSON.stringify(stdout), stderr: "", ms: 1 });

  test("an answer that names an agent is held back until its repo is checked", () => {
    const done = { requestId: "r1", orcaSessionId: "s1", status: "done", outcome: "success" };
    expect(read({ ok: true, result: done })).toEqual({
      agent: { kind: "agent", flag: "--request-id", id: "s1" },
    });
  });

  test("without an agent only the status and the reason are passed on", () => {
    for (const status of ["unproven", "refused"]) {
      const result = { requestId: "r1", status, reason: "receipt_unavailable" };
      const { report } = read({ ok: true, result: { ...result, message: "about whom?" } }, 1);
      expect(JSON.parse(report?.stdout ?? "")).toEqual({ ok: true, result });
      expect(report).toMatchObject({ ok: false, exit: 1 });
    }
  });

  test("anything else is withheld", () => {
    const unreadable = [
      { ok: true, result: { requestId: "r1", status: "done", outcome: "secret" } },
      { ok: true, result: { status: "timed_out", orcaSessionId: 7, note: "secret" } },
      ["secret"],
      "secret",
    ];
    for (const stdout of unreadable) {
      const { report } = read(stdout);
      expect(report).toMatchObject({ ok: false, stdout: "", error: "unexpected output" });
    }
  });
});
