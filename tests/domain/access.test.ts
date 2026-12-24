import { expect, test } from "bun:test";
import { isGrantable, reads } from "../../src/domain/access.ts";
import { COMMANDS, type CommandKey } from "../../src/domain/argv/command-table.ts";

const keys = Object.keys(COMMANDS) as CommandKey[];

// Written out so that calling a command harmless takes a second, deliberate edit here.
const LOOKS = [
  "repo list",
  "worktree show",
  "worktree list",
  "terminal list",
  "terminal read",
  "terminal wait",
  "agent list",
  "agent show",
  "agent read",
  "agent wait",
  "agent installed",
  "agent models",
  "status",
  "orchestration status",
];

test("only commands that look or wait count as reading", () => {
  expect(keys.filter((key) => reads(key)).sort()).toEqual([...LOOKS].sort() as CommandKey[]);
});

test("a command nobody has classified counts as acting", () => {
  expect(reads("agent destroy" as CommandKey)).toBe(false);
});

test("asking for the models inside a worktree may run something there", () => {
  expect(reads("agent models", new Map([["--agent", "claude"]]))).toBe(true);
  expect(reads("agent models", new Map([["--worktree", "path:/w"]]))).toBe(false);
});

test("an hour's permission covers no removal and no typing into a terminal", () => {
  expect(keys.filter((key) => !reads(key) && isGrantable(key)).sort()).toEqual([
    "agent launch",
    "agent send",
    "terminal close",
    "worktree create",
    "worktree set",
  ]);
});
