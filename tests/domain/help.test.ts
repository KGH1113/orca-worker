import { expect, test } from "bun:test";
import { COMMANDS, type CommandSpec } from "../../src/domain/argv/command-table.ts";
import { helpText } from "../../src/domain/argv/help.ts";
import { RejectedError } from "../../src/domain/errors.ts";

const LIMITS = { defaultS: 60, maxS: 90 };
const help = (...words: string[]) => helpText(words, LIMITS);

test("the overview has every command with every flag, and what is required stands out", () => {
  const lines = help().split("\n");
  for (const [key, spec] of Object.entries<CommandSpec>(COMMANDS)) {
    const line = lines.find((candidate) => `${candidate} `.startsWith(`${key} `)) ?? "";
    for (const flag of Object.keys(spec.flags)) expect(line).toMatch(new RegExp(`${flag}\\b`));
  }
  expect(lines).toContain("agent send --id <agent> --text <text> [--now] [--json]");
  expect(lines).toContain(
    "agent list (--worktree <worktree> | --json) [--state <working|blocked|waiting|done>]",
  );
  expect(help()).toContain("[--reference <text>]...");
});

test("limits and approvals are the ones in force", () => {
  expect(help()).toContain('Commands may take 60 s, or "timeout_s" next to argv, up to 90.');
  expect(help()).toContain("A wait may last 85 s");
  expect(help()).toContain("worktree rm answers 202 and runs once a person approves it");
  expect(help("agent", "wait")).toMatch(/--timeout +at most 85$/m);
  expect(help("terminal", "wait")).toMatch(/--timeout-ms +at most 85000$/m);
  expect(help("worktree", "rm")).toContain("once a person approves it within 600 s");
  expect(help("worktree", "show")).not.toContain("approves");
});

test("one command or a whole verb can be asked for, in one word or several", () => {
  expect(help("agent", "send")).toStartWith("agent send --id <agent>");
  expect(help("agent send", "--json")).toBe(help("agent", "send"));
  const agent = help("agent");
  for (const command of ["launch", "list", "show", "read", "send", "wait", "installed", "models"]) {
    expect(agent).toContain(`agent ${command} `);
  }
  expect(agent).not.toContain("terminal send");
  for (const words of [["nope"], ["agent", "hooks"], ["age"], ["constructor"]]) {
    expect(() => help(...words)).toThrow(RejectedError);
  }
});
