/**
 * The answer to `{"argv": ["help"]}`: what a caller may send, written from the command table so it
 * cannot disagree with what is accepted.
 */
import { clip } from "../../shared/text.ts";
import { ErrorCode, RejectedError } from "../errors.ts";
import { MAX_ARGV, MAX_PENDING, PENDING_TTL_S } from "../limits.ts";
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

/** Help on everything, on one verb ("agent") or on one command ("agent send"). */
export function helpText(words: readonly string[], limits: HelpLimits): string {
  const topic = words.filter((word) => word !== "--json").join(" ");
  const keys = Object.keys(COMMANDS) as CommandKey[];
  if (topic === "") return overview(keys, limits);
  const exact = keys.find((key) => key === topic);
  if (exact) return details(exact, limits);
  const group = keys.filter((key) => key.startsWith(`${topic} `));
  if (group.length > 0) return group.map((key) => details(key, limits)).join("\n\n");
  throw new RejectedError(ErrorCode.verbNotAllowed, `help: no command ${clip(topic)}`);
}

function overview(keys: readonly CommandKey[], { defaultS, maxS }: HelpLimits): string {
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
    `  ${keys.filter(isGated).join(", ")} answers 202 and runs once a person approves it within ${PENDING_TTL_S} s.`,
    `  At most ${MAX_PENDING} requests can wait for that.`,
    `  Commands may take ${defaultS} s, or "timeout_s" next to argv, up to ${maxS}.`,
    `  A wait may last ${longestWaitS(maxS)} s and needs no "timeout_s".`,
    `  At most ${MAX_ARGV} arguments. Nothing is retried for you.`,
    "",
    'More on one command: {"argv": ["help", "agent", "send"]}',
  ];
  return lines.join("\n");
}

function details(key: CommandKey, { maxS }: HelpLimits): string {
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
  const gate = isGated(key)
    ? [`Answered with 202: it runs once a person approves it within ${PENDING_TTL_S} s.`]
    : [];
  return [usage(key), ABOUT[key], ...gate, ...lines].join("\n");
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
