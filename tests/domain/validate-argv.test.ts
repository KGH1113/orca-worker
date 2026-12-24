import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { COMMANDS, type CommandKey } from "../../src/domain/argv/command-table.ts";
import { validateArgv } from "../../src/domain/argv/validate-argv.ts";
import { RejectedError } from "../../src/domain/errors.ts";
import { MAX_DETAIL_CHARS } from "../../src/domain/limits.ts";
import { parseAgentConfig } from "../../src/infrastructure/config/agent-config.ts";
import { resolveRealPath } from "../../src/infrastructure/filesystem/real-path.ts";
import { agentDocument, cleanup, layout, tempDir } from "../support/harness.ts";

afterAll(cleanup);

describe("validateArgv with a repo policy", () => {
  const l = layout();
  const { policy } = parseAgentConfig(agentDocument(l, 1));
  const accept = (argv: string[]) => validateArgv(argv, policy);
  const refusal = (argv: string[]): RejectedError => {
    try {
      validateArgv(argv, policy);
    } catch (error) {
      if (error instanceof RejectedError) return error;
      throw error;
    }
    throw new Error(`accepted: ${JSON.stringify(argv)}`);
  };
  const refuseArgument = (argv: string[]) => {
    const error = refusal(argv);
    expect(error.code).toBe("argument not allowed");
    return error.detail;
  };
  const worktree = `path:${l.worktree}`;

  test("a text for an agent cannot open a shell, a terminal takes any text", () => {
    const create = ["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--agent", "codex"];
    const takers = [
      (text: string) => ["agent", "send", "--id", "a", `--text=${text}`],
      (text: string) => [
        "agent",
        "launch",
        "--worktree",
        worktree,
        "--agent=codex",
        `--prompt=${text}`,
      ],
      (text: string) => [...create, `--prompt=${text}`],
    ];
    for (const taker of takers) {
      for (const text of [
        "!ls",
        "  !ls",
        "\n\t! ls",
        "\u200b!ls",
        "\u2060\ufe0f\u00a0!ls",
        "！ls",
      ]) {
        expect(refuseArgument(taker(text))).toContain("starts with !");
      }
      for (const text of ["ls!", "좋아요!", "a\n!ls", "/review", "$skill", "?!"])
        accept(taker(text));
    }
    accept(["terminal", "send", "--terminal", "t", "--text", "!ls"]);
    accept(["worktree", "set", "--worktree", worktree, "--comment", "!중요"]);
  });

  test("accepts the allowed commands", () => {
    const cases: [string[], CommandKey][] = [
      [
        [
          "worktree",
          "create",
          "--repo",
          "id:repo-1",
          "--name",
          "fix-43",
          "--agent",
          "claude",
          "--prompt",
          "investigate #43; rm -rf / $(x) `y` | z",
          "--json",
        ],
        "worktree create",
      ],
      [
        [
          "worktree",
          "create",
          "--repo",
          `path:${l.repo}`,
          "--name",
          "x",
          "--reference",
          "a",
          "--reference",
          "b",
          "--surface",
          "terminal",
          "--setup",
          "skip",
        ],
        "worktree create",
      ],
      [
        ["worktree", "create", "--repo", l.repo, "--name", "x", "--base-branch", "origin/main"],
        "worktree create",
      ],
      [["worktree", "show", "--worktree", worktree, "--json"], "worktree show"],
      [["worktree", "show", "--worktree", `id:repo-1::${l.worktree}`], "worktree show"],
      [["worktree", "show", `--worktree=${worktree}`], "worktree show"],
      [["worktree", "list", "--json"], "worktree list"],
      [["worktree", "list", "--repo", "id:repo-1", "--limit", "20"], "worktree list"],
      [
        ["terminal", "send", "--terminal", "term_abc", "--text", "hello", "--enter", "--json"],
        "terminal send",
      ],
      [
        ["terminal", "send", "--terminal", "term_abc", "--text=--looks-like-a-flag"],
        "terminal send",
      ],
      [["terminal", "close", "--worktree", worktree], "terminal close"],
      [["terminal", "list", "--worktree", worktree, "--limit", "20", "--json"], "terminal list"],
      [
        ["terminal", "read", "--terminal", "term_abc", "--cursor", "1234567", "--screen"],
        "terminal read",
      ],
      [
        ["agent", "launch", "--worktree", worktree, "--agent", "claude", "--surface", "chat"],
        "agent launch",
      ],
      [["agent", "list", "--worktree", worktree, "--state", "working", "--json"], "agent list"],
      [["agent", "read", "--id", "5775445a-4888", "--limit", "20", "--json"], "agent read"],
      [["agent", "send", "--id", "5775445a-4888", "--text", "go on", "--now"], "agent send"],
      [["agent", "show", "--id", "5775445a-4888", "--json"], "agent show"],
      [["agent", "wait", "--request-id", "0d6f-3f0e", "--timeout", "60", "--json"], "agent wait"],
      [["agent", "installed", "--json"], "agent installed"],
      [["agent", "models", "--agent", "claude", "--json"], "agent models"],
      [
        ["terminal", "wait", "--terminal", "term_abc", "--for", "exit", "--timeout-ms", "5000"],
        "terminal wait",
      ],
      // The whole machine, as JSON that the agent can cut down to the allowed repos.
      [["repo", "list", "--json"], "repo list"],
      [["terminal", "list", "--json"], "terminal list"],
      [["agent", "list", "--state=working", "--json"], "agent list"],
      [
        ["worktree", "set", "--worktree", worktree, "--workspace-status", "in-review", "--read"],
        "worktree set",
      ],
      [["worktree", "set", "--worktree", worktree, "--issue", "43", "--pr=null"], "worktree set"],
      [["worktree", "set", "--worktree", worktree, "--comment=", "--unread"], "worktree set"],
      [["status"], "status"],
      [["status", "--json"], "status"],
      [["orchestration", "status"], "orchestration status"],
      [["worktree", "rm", "--worktree", worktree], "worktree rm"],
    ];
    for (const [argv, key] of cases) expect(accept(argv).key).toBe(key);
  });

  test("reports the terminal or agent a command acts on, however it is written", () => {
    const terminal = { kind: "terminal", flag: "--terminal", id: "term_a" } as const;
    const text = "--text=--terminal=other";
    expect(accept(["terminal", "send", "--terminal", "term_a", text]).target).toEqual(terminal);
    expect(accept(["terminal", "send", text, "--terminal=term_a"]).target).toEqual(terminal);
    const agent = { kind: "agent", flag: "--id", id: "orca_session_id:1-a" } as const;
    expect(accept(["agent", "send", "--id", agent.id, "--text=--id=other"]).target).toEqual(agent);
    expect(accept(["terminal", "close", "--worktree", worktree]).target).toBeUndefined();
  });

  test("refuses unknown verbs and subcommands", () => {
    const cases = [
      ["repo", "add", "/x"],
      ["worktree", "delete"],
      ["worktree"],
      ["status", "extra"],
      ["terminal", "create"],
      ["repo", "rm"],
      ["agent", "hooks"],
      ["help"],
      ["--force"],
      ["toString"],
      ["__proto__"],
      ["orchestration", "run"],
    ];
    for (const argv of cases) expect(refusal(argv).code).toBe("verb not allowed");
  });

  test("refuses --force, --no-verify and -f anywhere, in any case, with or without a value", () => {
    const cases = [
      ["worktree", "rm", "--worktree", worktree, "--force"],
      ["worktree", "rm", "--force", "--worktree", worktree],
      ["worktree", "rm", "--worktree", worktree, "-f"],
      ["worktree", "rm", "--worktree", worktree, "--FORCE"],
      ["worktree", "rm", "--worktree", worktree, "--force=true"],
      ["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--no-verify"],
      ["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--No-Verify=1"],
      ["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--prompt", "--force"],
      ["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--prompt=--force"],
      ["terminal", "send", "--terminal", "t", "--text", "-f"],
    ];
    for (const argv of cases) refuseArgument(argv);
  });

  test("enforces the grammar", () => {
    const cases: [string[], string][] = [
      [["worktree", "show", "extra", "--worktree", worktree], "positional"],
      [["worktree", "show", "--worktree", worktree, "--environment", "x"], "flag not allowed"],
      [["worktree", "create", "--repo", "id:repo-1", "--name", "a", "--name", "b"], "duplicate"],
      [["worktree", "show", "--worktree"], "requires a value"],
      [["worktree", "show", "--worktree", worktree, "--json=true"], "does not take a value"],
      [["terminal", "send", "--terminal", "t", "--text", "--enter"], "starts with --"],
      [["worktree", "show"], "requires --worktree"],
      [["terminal", "send", "--text", "x"], "requires --terminal"],
      // orca would fall back to the active terminal.
      [["terminal", "read", "--screen"], "requires --terminal"],
      // Text for the whole machine cannot be cut down to the allowed repos.
      [["repo", "list"], "requires --json"],
      [["worktree", "list", "--limit", "5"], "requires --repo or --json"],
      [["terminal", "list"], "requires --worktree or --json"],
      [["agent", "list", "--state", "done"], "requires --worktree or --json"],
      // Only JSON says whose message it was, and orca has its own idea of how long to wait.
      [["agent", "wait", "--request-id", "1", "--timeout", "5"], "requires --json"],
      [["agent", "wait", "--request-id", "1", "--json"], "requires --timeout"],
      [["terminal", "wait", "--terminal", "t", "--for", "exit"], "requires --timeout-ms"],
      [["agent", "models", "--json"], "requires --agent"],
      [["worktree", "set", "--worktree", worktree], "requires --workspace-status or --comment"],
      [["worktree", "set", "--worktree", worktree, "--read", "--no-parent"], "--no-parent"],
      [["worktree", "set", "--worktree", worktree, "--parent-worktree", worktree], "--parent"],
      [["agent", "launch", "--agent", "claude"], "requires --worktree"],
      [["agent", "launch", "--worktree", worktree, "--agent", "claude", "--focus"], "--focus"],
      [["agent", "read", "5775445a-4888"], "positional"],
      [["agent", "send", "--id", "5775445a-4888", "go on"], "positional"],
      [["agent", "send", "--id", "5775445a-4888"], "requires --text"],
      [["worktree", "create", "--repo", "id:repo-1"], "requires --name"],
      [["terminal", "close", "--all"], "requires --terminal or --worktree"],
      [
        ["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--host", "h"],
        "flag not allowed",
      ],
    ];
    for (const [argv, detail] of cases) expect(refuseArgument(argv)).toContain(detail);
  });

  test("keeps repo and worktree selectors inside the allowlist, resolving symlinks and ..", () => {
    const repos = [
      "id:other",
      "name:repo",
      "relative/path",
      "path:relative",
      "~/repo",
      `path:${l.outside}`,
      `path:${l.repo}/escape`,
    ];
    for (const repo of repos) refuseArgument(["worktree", "create", "--repo", repo, "--name", "x"]);

    const worktrees = [
      "branch:main",
      "active",
      "current",
      "id:repo-1",
      `id:other::${l.worktree}`,
      `id:repo-1::${l.outside}`,
      `path:${l.outside}`,
      `path:${l.repo}/escape/x`,
      `path:${l.repo}/../outside`,
      `path:${l.worktree}/../../../outside`,
      `path:${l.worktree}\n`,
      "path:/",
      "/",
      "path:~/x",
    ];
    for (const selector of worktrees) refuseArgument(["worktree", "show", "--worktree", selector]);
    expect(refuseArgument(["worktree", "show", "--worktree", `path:${l.repo}/escape/x`])).toContain(
      "outside repo allowlist",
    );
  });

  test("checks value kinds", () => {
    for (const name of ["../x", ".hidden", "-x", "a/b", "~x", "a\\b", "a\tb", "x".repeat(101)]) {
      refuseArgument(["worktree", "create", "--repo", "id:repo-1", "--name", name]);
    }
    refuseArgument([
      "worktree",
      "create",
      "--repo",
      "id:repo-1",
      "--name",
      "x",
      "--surface",
      "web",
    ]);
    for (const limit of ["1e5", "-1", "abc", "1234567890"])
      refuseArgument(["worktree", "list", "--limit", limit]);
    for (const wait of ["0", "1.5", "-1", "1m", "1234567890"])
      refuseArgument(["agent", "wait", "--request-id", "1", "--json", `--timeout=${wait}`]);
    for (const link of ["0", "#43", "-1", "NULL", "https://example.com/pull/1", ""])
      refuseArgument(["worktree", "set", "--worktree", worktree, `--pr=${link}`]);
    refuseArgument(["worktree", "set", "--worktree", worktree, "--workspace-status="]);
    for (const ref of ["../x", "-x", "a..b", "a b", "a:b", "/abs", "a\u0001b"]) {
      refuseArgument(["worktree", "create", "--repo", "id:repo-1", "--name", "x", "--branch", ref]);
    }
    for (const handle of ["a b", "$(x)", "-x", ""]) {
      refuseArgument(["terminal", "send", "--terminal", handle, "--text", "x"]);
    }
  });
});

test("a refused flag names the ones that would do, and every refusal fits the agent link", () => {
  const refusalOf = (argv: string[]) => {
    try {
      validateArgv(argv);
    } catch (error) {
      return (error as RejectedError).detail;
    }
    return "";
  };
  expect(refusalOf(["agent", "list", "--all"])).toBe(
    "flag not allowed for agent list: --all (allowed: --worktree, --state, --json)",
  );
  const longest = Object.keys(COMMANDS).map((key) =>
    refusalOf([...key.split(" "), `--${"x".repeat(200)}`]),
  );
  expect(longest.every((detail) => detail.includes("(allowed: --"))).toBe(true);
  expect(Math.max(...longest.map((detail) => detail.length))).toBeLessThan(MAX_DETAIL_CHARS);
});

test("without a policy (server) only shapes are checked; ids and real paths are the agent's job", () => {
  const accepted = [
    ["worktree", "show", "--worktree", "path:/etc"],
    ["worktree", "create", "--repo", "id:any-uuid", "--name", "x"],
  ];
  for (const argv of accepted) expect(() => validateArgv(argv)).not.toThrow();
  const refused = [
    ["worktree", "show", "--worktree", "path:relative"],
    ["worktree", "create", "--repo", "id:../x", "--name", "x"],
    ["worktree", "rm", "--worktree", "path:/x", "--force"],
    ["worktree", "show", "--worktree", "branch:main"],
  ];
  for (const argv of refused) expect(() => validateArgv(argv)).toThrow(RejectedError);
});

test("resolveRealPath resolves symlinks one component at a time and tolerates missing tails", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "a", "b"), { recursive: true });
  fs.symlinkSync(path.join(dir, "a", "b"), path.join(dir, "link"));
  fs.symlinkSync("loop2", path.join(dir, "loop1"));
  fs.symlinkSync("loop1", path.join(dir, "loop2"));
  expect(resolveRealPath(`${dir}/link/c/d`)).toBe(`${dir}/a/b/c/d`);
  // Removing ".." textually first would give `${dir}/x`.
  expect(resolveRealPath(`${dir}/link/../x`)).toBe(`${dir}/a/x`);
  expect(resolveRealPath(`${dir}/nope/../a`)).toBe(`${dir}/a`);
  expect(() => resolveRealPath(`${dir}/loop1/x`)).toThrow();
});
