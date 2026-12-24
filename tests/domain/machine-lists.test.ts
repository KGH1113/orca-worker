/** Lists of the whole machine leave the agent with rows of allowed repos only. */
import { afterAll, describe, expect, test } from "bun:test";
import * as path from "node:path";
import { MachineList } from "../../src/domain/argv/machine-lists.ts";
import { validateArgv } from "../../src/domain/argv/validate-argv.ts";
import type { RunReport } from "../../src/domain/job.ts";
import { parseAgentConfig } from "../../src/infrastructure/config/agent-config.ts";
import { agentDocument, cleanup, layout } from "../support/harness.ts";

afterAll(cleanup);

const l = layout();
const { policy } = parseAgentConfig(agentDocument(l, 1));
const SECRET = "secret-project";

/** What a caller gets when orca answers `stdout` to `argv`. */
function scoped(argv: string[], stdout: unknown, report: Partial<RunReport> = {}): RunReport {
  const list = MachineList.of(validateArgv(argv, policy));
  if (!list) throw new Error(`not a list of the whole machine: ${argv.join(" ")}`);
  const text = typeof stdout === "string" ? stdout : JSON.stringify(stdout);
  return list.scope({ ok: true, exit: 0, stdout: text, stderr: SECRET, ms: 7, ...report }, policy);
}
const resultOf = (report: RunReport) => JSON.parse(report.stdout).result;

/** Worktree ids as orca writes them. Only the first two are inside the allowlist. */
const IDS = {
  main: `repo-1::${l.repo}`,
  worktree: `repo-1::${l.worktree}`,
  foreignRepo: `repo-2::${l.worktree}`,
  outside: `repo-1::${l.outside}`,
  throughLink: `repo-1::${l.repo}/escape/x`,
  upwards: `repo-1::${l.repo}/../outside`,
  folder: "folder:3f2a",
  bare: "repo-1",
};
const LISTS = {
  worktrees: { argv: ["worktree", "list", "--json"], owner: "id" },
  agents: { argv: ["agent", "list", "--json"], owner: "worktreeId" },
  terminals: { argv: ["terminal", "list", "--json"], owner: "worktreeId" },
} as const;

describe("rows", () => {
  for (const [name, { argv, owner }] of Object.entries(LISTS)) {
    test(`${name}: only those of an allowed repo and inside its folders`, () => {
      const rows = Object.values(IDS).map((id) => ({ [owner]: id, title: id, displayName: id }));
      const answer = { ok: true, result: { [name]: [...rows, { title: SECRET }] } };
      const report = scoped([...argv], answer);
      expect(report).toMatchObject({ ok: true, exit: 0, stderr: "", ms: 7, json_valid: true });
      const owners = resultOf(report)[name].map((row: Record<string, unknown>) => row[owner]);
      expect(owners).toEqual([IDS.main, IDS.worktree]);
      expect(report.stdout).not.toContain(SECRET);
    });
  }

  test("repos: known by id and by where they are", () => {
    const repos = [
      { id: "repo-1", path: l.repo, displayName: "shop", kind: "git" },
      { id: "repo-1", path: l.outside, displayName: SECRET },
      { id: "repo-2", path: l.repo, displayName: SECRET },
      { id: "repo-1", path: path.join(l.repo, "escape"), displayName: SECRET },
      { id: "repo-1", displayName: SECRET },
    ];
    const report = scoped(["repo", "list", "--json"], { ok: true, result: { repos } });
    expect(resultOf(report)).toEqual({ repos: [repos[0]] });
  });

  test("a list that already names an allowed repo or worktree is passed on as it is", () => {
    const narrow = [
      ["worktree", "list", "--repo", "id:repo-1", "--json"],
      ["agent", "list", "--worktree", `path:${l.worktree}`, "--json"],
      ["terminal", "list", `--worktree=path:${l.worktree}`],
      ["status", "--json"],
    ];
    for (const argv of narrow) expect(MachineList.of(validateArgv(argv, policy))).toBeUndefined();
  });
});

describe("everything else", () => {
  const worktrees = [IDS.foreignRepo, IDS.main, IDS.outside, IDS.worktree].map((id) => ({
    id,
    repoId: id.split("::")[0],
    linkedPR: null,
    parentWorktreeId: IDS.foreignRepo,
    git: { head: "abc" },
  }));

  test("counts and side fields say nothing about other repos; heavy fields are left out", () => {
    const report = scoped(["worktree", "list", "--json"], {
      id: "1",
      ok: true,
      result: {
        worktrees,
        totalCount: 49,
        truncated: false,
        hostScope: { hostIds: ["local"] },
        topologyRevisions: { [`repo-2::/${SECRET}`]: 3 },
      },
      _meta: { runtimeId: SECRET },
    });
    expect(JSON.parse(report.stdout)).toEqual({
      ok: true,
      result: {
        worktrees: [
          { id: IDS.main, repoId: "repo-1" },
          { id: IDS.worktree, repoId: "repo-1" },
        ],
        totalCount: 2,
        truncated: false,
      },
    });
  });

  test("--limit counts rows the caller may see, so orca is asked for all", () => {
    for (const limit of [["--limit", "1"], ["--limit=1"]]) {
      const argv = ["worktree", "list", ...limit, "--json"];
      const list = MachineList.of(validateArgv(argv, policy));
      expect(list?.argvFor(argv)).toEqual(["worktree", "list", "--json"]);
      const result = { worktrees, totalCount: 4, truncated: false };
      expect(resultOf(scoped(argv, { ok: true, result }))).toEqual({
        worktrees: [{ id: IDS.main, repoId: "repo-1" }],
        totalCount: 2,
        truncated: true,
      });
    }
  });

  test("a list orca itself cut short stays marked", () => {
    const report = scoped(["agent", "list", "--json"], {
      ok: true,
      result: { agents: [], truncated: true },
    });
    expect(resultOf(report)).toEqual({ agents: [], truncated: true });
  });

  test("output that is not understood is withheld, never passed on", () => {
    const row = { id: IDS.main, displayName: SECRET };
    const unreadable = [
      "",
      `${SECRET}: not json`,
      JSON.stringify({ ok: true, result: { worktrees: [row] } }).slice(0, -3),
      [row],
      { ok: true, worktrees: [row] },
      { ok: true, result: { items: [row] } },
      { ok: true, result: { worktrees: { 0: row } } },
      { ok: true, result: { worktrees: [row, SECRET] } },
      // The field that names the repo was renamed: an empty list would be a lie.
      { ok: true, result: { worktrees: [{ worktree: IDS.main, displayName: SECRET }] } },
      { ok: false, result: { worktrees: [row] } },
      { ok: false, error: SECRET },
    ];
    for (const stdout of unreadable) {
      expect(scoped(["worktree", "list", "--json"], stdout)).toEqual({
        ok: false,
        exit: 0,
        stdout: "",
        stderr: "",
        ms: 7,
        error: "unexpected output",
      });
    }
  });

  test("of an error only the code and the message are passed on", () => {
    const error = { code: "invalid_argument", message: "bad limit", data: { near: SECRET } };
    const failed = { exit: 1, ok: false };
    const report = scoped(["terminal", "list", "--json"], { ok: false, error }, failed);
    expect(report).toMatchObject({ ok: false, exit: 1, stderr: "" });
    expect(JSON.parse(report.stdout)).toEqual({
      ok: false,
      error: { code: "invalid_argument", message: "bad limit" },
    });
  });
});
