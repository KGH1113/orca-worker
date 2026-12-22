import { sha256Hex } from "../../shared/crypto.ts";
import { canonicalJson } from "../../shared/json.ts";

/** How a flag's value is checked. `bool` flags take no value; an array lists allowed values. */
export type NamedKind =
  | "bool"
  | "text"
  | "number"
  | "ident"
  | "name"
  | "ref"
  | "repo"
  | "worktree"
  | "terminal"
  | "agent";
export type ArgKind = NamedKind | readonly string[];

export interface CommandSpec {
  readonly flags: Readonly<Record<string, ArgKind>>;
  /** Each group needs at least one of its flags. */
  readonly required?: readonly (readonly string[])[];
  readonly repeatable?: readonly string[];
}

/**
 * Every command a caller may run, with the flags orca 1.4.x accepts for it. Flags that pick a
 * remote host or environment (--environment, --pairing-code, --host, …) are left out on purpose.
 */
export const COMMANDS = {
  "worktree create": {
    flags: {
      "--repo": "repo",
      "--name": "name",
      "--agent": "ident",
      "--prompt": "text",
      "--model": "text",
      "--effort": "text",
      "--surface": ["chat", "terminal"],
      "--setup": ["run", "skip", "inherit"],
      "--base-branch": "ref",
      "--branch": "ref",
      "--reference": "text",
      "--reference-site": "text",
      "--issue": "text",
      "--pr": "text",
      "--linear-issue": "text",
      "--gitlab-issue": "text",
      "--gitlab-mr": "text",
      "--comment": "text",
      "--parent-worktree": "worktree",
      "--no-parent": "bool",
      "--run-hooks": "bool",
      "--activate": "bool",
      "--json": "bool",
    },
    required: [["--repo"], ["--name"]],
    repeatable: ["--reference"],
  },
  "worktree show": {
    flags: { "--worktree": "worktree", "--json": "bool" },
    required: [["--worktree"]],
  },
  "worktree list": {
    flags: { "--repo": "repo", "--limit": "number", "--json": "bool" },
  },
  "worktree rm": {
    flags: {
      "--worktree": "worktree",
      "--delete-branch": "bool",
      "--run-hooks": "bool",
      "--json": "bool",
    },
    required: [["--worktree"]],
  },
  "terminal list": {
    flags: { "--worktree": "worktree", "--limit": "number", "--json": "bool" },
    // Without --worktree orca lists every terminal on the machine.
    required: [["--worktree"]],
  },
  "terminal read": {
    flags: {
      "--terminal": "terminal",
      "--cursor": "number",
      "--limit": "number",
      "--screen": "bool",
      "--json": "bool",
    },
    required: [["--terminal"]],
  },
  "terminal send": {
    flags: {
      "--terminal": "terminal",
      "--text": "text",
      "--enter": "bool",
      "--interrupt": "bool",
      "--wait-submit": "number",
      "--json": "bool",
    },
    // Without --terminal orca guesses "the current terminal".
    required: [["--terminal"]],
  },
  "terminal close": {
    flags: {
      "--terminal": "terminal",
      "--tab": "bool",
      "--worktree": "worktree",
      "--all": "bool",
      "--json": "bool",
    },
    required: [["--terminal", "--worktree"]],
  },
  "agent launch": {
    flags: {
      "--worktree": "worktree",
      "--agent": "ident",
      "--prompt": "text",
      "--model": "text",
      "--effort": "text",
      "--surface": ["chat", "terminal"],
      "--json": "bool",
    },
    required: [["--worktree"], ["--agent"]],
  },
  "agent list": {
    flags: {
      "--worktree": "worktree",
      "--state": ["working", "blocked", "waiting", "done"],
      "--json": "bool",
    },
    // Without --worktree orca lists every agent on the machine.
    required: [["--worktree"]],
  },
  "agent read": {
    flags: { "--id": "agent", "--limit": "number", "--json": "bool" },
    required: [["--id"]],
  },
  "agent send": {
    flags: { "--id": "agent", "--text": "text", "--now": "bool", "--json": "bool" },
    required: [["--id"], ["--text"]],
  },
  status: { flags: { "--json": "bool" } },
  "orchestration status": { flags: { "--json": "bool" } },
} as const satisfies Record<string, CommandSpec>;

export type CommandKey = keyof typeof COMMANDS;

/** Refused anywhere in argv, in any letter case, with or without `=value`. */
export const REJECTED_FLAGS: readonly string[] = ["--force", "--no-verify", "-f"];

/** Never run at request time; queued for a human approval instead. */
export const GATED_COMMANDS: readonly CommandKey[] = ["worktree rm"];

export function isGated(command: CommandKey): boolean {
  return GATED_COMMANDS.includes(command);
}

/** Fingerprint of the command table. The server refuses agents whose table differs. */
export const COMMANDS_HASH = `sha256:${sha256Hex(
  canonicalJson({ commands: COMMANDS, rejected: REJECTED_FLAGS, gated: GATED_COMMANDS }),
)}`;
