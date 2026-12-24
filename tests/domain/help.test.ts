import { expect, test } from "bun:test";
import type { Access } from "../../src/domain/access.ts";
import { COMMANDS, type CommandSpec } from "../../src/domain/argv/command-table.ts";
import { helpText } from "../../src/domain/argv/help.ts";
import { RejectedError } from "../../src/domain/errors.ts";

const LIMITS = { defaultS: 60, maxS: 90, watched: true };
const help = (...words: string[]) => helpText(words, LIMITS, "full");
const helpFor = (access: Access, ...words: string[]) => helpText(words, LIMITS, access);
const ACTING = "worktree create, worktree set, worktree rm, terminal send, terminal close";

test("the overview has every command with every flag, and what is required stands out", () => {
  const lines = help().split("\n");
  for (const [key, spec] of Object.entries<CommandSpec>(COMMANDS)) {
    const line = lines.find((candidate) => `${candidate} `.startsWith(`${key} `)) ?? "";
    for (const flag of Object.keys(spec.flags)) expect(line).toMatch(new RegExp(`${flag}\\b`));
  }
  expect(lines).toContain("agent send --id <agent> --text <message> [--now] [--json]");
  expect(help()).toContain("it must not start with !");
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

test("a token that has to ask learns which commands wait, and not to send them again", () => {
  const text = helpFor("ask");
  expect(text).toContain(`This token has to ask: ${ACTING}, agent launch, agent send answer 202`);
  expect(text).toContain("A person may allow all but worktree rm, terminal send for up to 1 h.");
  expect(helpFor("trusted")).toContain(
    "all but worktree rm, terminal send for up to 24 h. Reading",
  );
  // Nobody tells this server what was read, so it neither offers a day nor promises an end.
  const unwatched = helpText([], { ...LIMITS, watched: false }, "trusted");
  expect(unwatched).toContain("for up to 1 h.\n");
  expect(unwatched).not.toContain("strangers");
  expect(text).toContain("After a 202, do not send it again");
  expect(help()).toContain("After a 202, do not send it again");
  expect(help()).not.toContain("has to ask");

  expect(helpFor("ask", "agent", "send")).toContain("Answered with 202");
  expect(helpFor("ask", "agent", "send")).toContain("unless a person has allowed this token");
  expect(helpFor("ask", "worktree", "rm")).toContain("Answered with 202");
  for (const always of ["worktree rm", "terminal send"]) {
    expect(helpFor("trusted", always)).toContain("Answered with 202");
    expect(helpFor("trusted", always)).not.toContain("unless a person");
  }
  expect(helpFor("ask", "agent", "list")).not.toContain("202");
  expect(help("agent", "send")).not.toContain("202");
});

test("a token that can only read is told that the rest is forbidden", () => {
  const text = helpFor("read");
  expect(text).toContain(
    `This token can only read: ${ACTING}, agent launch, agent send answer 403`,
  );
  expect(text).not.toContain("202");
  expect(helpFor("read", "worktree", "rm")).toContain("403 forbidden");
  expect(helpFor("read", "agent", "read")).not.toContain("403");
});
