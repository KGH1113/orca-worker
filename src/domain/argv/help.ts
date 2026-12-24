/**
 * The answer to `{"argv": ["help"]}`: what a caller may send, written from the command table so it
 * cannot disagree with what is accepted.
 */
import { clip } from "../../shared/text.ts";
import { type Access, isGrantable, reads } from "../access.ts";
import { ErrorCode, RejectedError } from "../errors.ts";
import { GRANT_TTL_S, MAX_ARGV, MAX_PENDING_PER_TOKEN, PENDING_TTL_S } from "../limits.ts";
import {
  type ArgKind,
  COMMANDS,
  type CommandKey,
  type CommandSpec,
  isGated,
  REJECTED_FLAGS,
} from "./command-table.ts";
import { longestWaitS } from "./waiting.ts";

export const HELP = "help";

export interface HelpLimits {
  readonly defaultS: number;
  readonly maxS: number;
  /** Whether somebody tells the server what the caller has read. */
  readonly watched: boolean;
}

const ABOUT: Readonly<Record<CommandKey, string>> = {
  "repo list": "The repos you may use, with the ids --repo takes.",
  "worktree create": "Creates a worktree, and with --agent and --prompt starts an agent in it.",
  "worktree show": "One worktree in full, with its git state and linked issues.",
  "worktree list": "Worktrees of one repo, or of every repo you may use.",
  "worktree set": "Updates what the board shows about a worktree. Changes no files or branches.",
  "worktree rm": "Asks a person to remove a worktree.",
  "terminal list": "Terminals of one worktree, or of every repo you may use.",
  "terminal read": "What a terminal shows.",
  "terminal send": "Types into a terminal.",
  "terminal wait": "Waits until a terminal exits or its agent is idle. A time-out is an error.",
  "terminal close": "Closes a terminal, or all of a worktree with --all.",
  "agent launch": "Starts an agent in an existing worktree.",
  "agent list": "Agents and their state, in one worktree or in every repo you may use.",
  "agent show": "Where an agent is open and what it is doing.",
  "agent read": "The newest messages of an agent's conversation.",
  "agent send":
    "Sends a message to a chat. A busy chat takes it after its turn, with --now at once.",
  "agent wait":
    "Waits for the turn that took a message. Exit 0: it ended. Exit 2: not yet, wait again.",
  "agent installed": "The agents that --agent can start.",
  "agent models": "The models and efforts --model and --effort take for one agent.",
  status: "Whether Orca is running.",
  "orchestration status": "The state of Orca's orchestration.",
};

/** What stands for the value of a flag, and where to get one. */
const VALUES: Readonly<Record<Exclude<ArgKind & string, "bool">, readonly [string, string?]>> = {
  text: ["text"],
  message: ["message", "text for an agent; it must not start with !"],
  clearable: ["text"],
  number: ["n"],
  seconds: ["seconds"],
  millis: ["ms"],
  link: ["number|null", "a GitHub number, or null to remove it"],
  status: ["status", "todo, in-progress, in-review, completed, or a column of your own"],
  ident: ["id", "an id from agent installed"],
  name: ["name", "also becomes the folder name"],
  ref: ["ref"],
  repo: ["repo", "id:<id from repo list>, or path:<absolute path>"],
  worktree: ["worktree", "id:<id from worktree list>, or path:<absolute path>"],
  terminal: ["terminal", "a handle from terminal list"],
  agent: ["agent", "an orcaSessionId from agent list"],
  request: ["request", "receipt.requestId from agent send --json"],
};

/** Where flags of kind `text` get their value. */
const SOURCES: Readonly<Record<string, string>> = {
  "--model": "an id from agent models",
  "--effort": "an effort of that model",
};

/**
 * Help on everything, on one verb ("agent") or on one command ("agent send"), as it applies to
 * the token that asks.
 */
export function helpText(words: readonly string[], limits: HelpLimits, access: Access): string {
  const topic = words.filter((word) => word !== "--json").join(" ");
  const keys = Object.keys(COMMANDS) as CommandKey[];
  if (topic === "") return overview(keys, limits, access);
  const exact = keys.find((key) => key === topic);
  if (exact) return details(exact, limits, access);
  const group = keys.filter((key) => key.startsWith(`${topic} `));
  if (group.length > 0) return group.map((key) => details(key, limits, access)).join("\n\n");
  throw new RejectedError(ErrorCode.verbNotAllowed, `help: no command ${clip(topic)}`);
}

function overview(
  keys: readonly CommandKey[],
  { defaultS, maxS, watched }: HelpLimits,
  access: Access,
): string {
  const values = Object.values(VALUES).flatMap(([name, source]) =>
    source ? [`  ${`<${name}>`.padEnd(13)}  ${source}`] : [],
  );
  const lines = [
    'Send {"argv": [...]} to POST /run. Only these commands and flags are allowed.',
    "[a] is optional, and (a | b) needs at least one of them.",
    "",
    ...keys.map(usage),
    "",
    "Values",
    ...values,
    "",
    "Rules",
    "  A value that starts with -- is written --flag=<value>.",
    `  ${REJECTED_FLAGS.join(", ")} are refused everywhere.`,
    "  Lists without --repo or --worktree cover every repo you may use.",
    ...approvalRules(keys, access, watched),
    `  At most ${MAX_PENDING_PER_TOKEN} requests of one token can wait for that.`,
    `  Commands may take ${defaultS} s, or "timeout_s" next to argv, up to ${maxS}.`,
    `  A wait may last ${longestWaitS(maxS)} s and needs no "timeout_s".`,
    `  At most ${MAX_ARGV} arguments. Nothing is retried for you.`,
    "",
    'More on one command: {"argv": ["help", "agent", "send"]}',
  ];
  return lines.join("\n");
}

/** What waits for a person, so the caller does not take a 202 for a failure and try again. */
function approvalRules(keys: readonly CommandKey[], access: Access, watched: boolean): string[] {
  const gated = keys.filter(isGated).join(", ");
  const acting = keys.filter((key) => !reads(key)).join(", ");
  const always = keys.filter((key) => !reads(key) && !isGrantable(key)).join(", ");
  if (access === "read") {
    return [
      `  This token can only read: ${acting} answer 403 forbidden. Asking again does not help.`,
    ];
  }
  const rules =
    access === "full"
      ? [`  ${gated} answers 202 and runs once a person approves it within ${PENDING_TTL_S} s.`]
      : [
          `  This token has to ask: ${acting} answer 202 and run once a person approves within ${PENDING_TTL_S} s.`,
          `  A person may allow all but ${always} for up to ${GRANT_TTL_S[access === "trusted" && watched ? "day" : "hour"] / 3600} h.` +
            (watched ? " Reading text from strangers ends that." : ""),
        ];
  return [
    ...rules,
    "  After a 202, do not send it again: that only adds a request. Tell the person what and why,",
    "  then look at the result with agent list or worktree list.",
  ];
}

function approvalNote(key: CommandKey, access: Access): string[] {
  if (reads(key)) return [];
  if (access === "read") return ["This token can only read: answered with 403 forbidden."];
  if (access === "full" && !isGated(key)) return [];
  const unless = isGrantable(key) ? ", unless a person has allowed this token to act for now" : "";
  return [
    `Answered with 202: it runs once a person approves it within ${PENDING_TTL_S} s${unless}. Do not send it again.`,
  ];
}

function details(key: CommandKey, { maxS }: HelpLimits, access: Access): string {
  const { flags, repeatable = [] }: CommandSpec = COMMANDS[key];
  const width = Math.max(...Object.keys(flags).map((flag) => flag.length));
  const lines = Object.entries(flags).flatMap(([flag, kind]) => {
    const notes = [
      typeof kind === "string" && kind !== "bool" ? VALUES[kind][1] : undefined,
      SOURCES[flag],
      kind === "clearable" ? `${flag}= clears it` : undefined,
      kind === "seconds" ? `at most ${longestWaitS(maxS)}` : undefined,
      kind === "millis" ? `at most ${longestWaitS(maxS) * 1000}` : undefined,
      repeatable.includes(flag) ? "can be repeated" : undefined,
    ].filter(Boolean);
    return notes.length > 0 ? [`  ${flag.padEnd(width)}  ${notes.join("; ")}`] : [];
  });
  return [usage(key), ABOUT[key], ...approvalNote(key, access), ...lines].join("\n");
}

/** `agent list (--worktree <worktree> | --json) [--state <working|done>]` */
function usage(key: CommandKey): string {
  const { flags, required = [], repeatable = [] }: CommandSpec = COMMANDS[key];
  const write = (flag: string) => {
    const kind = flags[flag] as ArgKind;
    if (kind === "bool") return flag;
    return `${flag} <${typeof kind === "string" ? VALUES[kind][0] : kind.join("|")}>`;
  };
  const needed = required.map((group) =>
    group.length === 1 ? group.map(write).join() : `(${group.map(write).join(" | ")})`,
  );
  const optional = Object.keys(flags)
    .filter((flag) => !required.some((group) => group.includes(flag)))
    .map((flag) => `[${write(flag)}]${repeatable.includes(flag) ? "..." : ""}`);
  return [key, ...needed, ...optional].join(" ");
}
