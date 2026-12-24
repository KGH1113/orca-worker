import { clip } from "../../shared/text.ts";
import { ErrorCode, RejectedError } from "../errors.ts";
import { COMMANDS, type CommandKey, type CommandSpec } from "./command-table.ts";
import { isRejectedFlag, notAllowed, splitFlag } from "./flags.ts";
import type { RepoPolicy } from "./repo-policy.ts";
import { checkValue } from "./values.ts";

/** verb → allowed subcommands; null when the verb is the whole command. */
const VERBS = new Map<string, Set<string> | null>();
for (const key of Object.keys(COMMANDS)) {
  const [verb = key, subcommand] = key.split(" ");
  if (subcommand === undefined) VERBS.set(verb, null);
  else VERBS.set(verb, (VERBS.get(verb) ?? new Set<string>()).add(subcommand));
}

/** Something inside a worktree whose name does not say which one. */
export interface Target {
  readonly kind: "terminal" | "agent";
  readonly flag: string;
  readonly id: string;
}

/** What a valid argv asks for. */
export interface ValidCommand {
  readonly key: CommandKey;
  /** The flags that were given with their values, or true for flags without one. */
  readonly flags: ReadonlyMap<string, string | true>;
  /** The terminal or agent it acts on, if any. */
  readonly target: Target | undefined;
}

/**
 * Validates argv and returns the command it holds, or throws RejectedError.
 *
 * orca treats every token that does not start with `--` as part of the command path and reads a
 * value that starts with `--` as a new flag. Only the strict shape "verb [subcommand], then known
 * flags with their values" is accepted, so the two parsers can never disagree.
 *
 * The server and the agent run this same function. Without a policy (server) selectors are
 * checked for shape only; the agent passes its repo policy so repo ids and real paths are
 * checked as well.
 */
export function validateArgv(argv: readonly string[], policy?: RepoPolicy): ValidCommand {
  const { key, rest } = splitCommand(argv);

  const rejected = argv.find(isRejectedFlag);
  if (rejected !== undefined) throw notAllowed(clip(splitFlag(rejected)[0]));

  const spec: CommandSpec = COMMANDS[key];
  const flags = new Map<string, string | true>();
  let target: Target | undefined;
  for (let i = 0; i < rest.length; ) {
    const token = rest[i] as string;
    if (!token.startsWith("--")) {
      throw notAllowed(`unexpected positional argument at argv[${argv.length - rest.length + i}]`);
    }
    const [name, inline] = splitFlag(token);
    const kind = Object.hasOwn(spec.flags, name) ? spec.flags[name] : undefined;
    if (kind === undefined) {
      const allowed = Object.keys(spec.flags).join(", ");
      throw notAllowed(`flag not allowed for ${key}: ${clip(name)} (allowed: ${allowed})`);
    }
    if (flags.has(name) && !spec.repeatable?.includes(name)) {
      throw notAllowed(`duplicate flag: ${name}`);
    }

    if (kind === "bool") {
      if (inline !== undefined) throw notAllowed(`${name} does not take a value`);
      flags.set(name, true);
      i += 1;
      continue;
    }
    const value = inline ?? separateValue(name, rest[i + 1]);
    checkValue(name, kind, value, policy);
    flags.set(name, value);
    if (kind === "terminal" || kind === "agent") target = { kind, flag: name, id: value };
    if (inline !== undefined && isRejectedFlag(inline))
      throw notAllowed(clip(splitFlag(inline)[0]));
    i += inline === undefined ? 2 : 1;
  }

  for (const group of spec.required ?? []) {
    if (!group.some((flag) => flags.has(flag))) {
      throw notAllowed(`${key} requires ${group.join(" or ")}`);
    }
  }
  return { key, flags, target };
}

function separateValue(name: string, next: string | undefined): string {
  if (next === undefined) throw notAllowed(`${name} requires a value`);
  if (next.startsWith("--")) {
    throw notAllowed(`value of ${name} starts with --; pass it as ${name}=<value>`);
  }
  return next;
}

function splitCommand(argv: readonly string[]): { key: CommandKey; rest: readonly string[] } {
  const [verb = "", next] = argv;
  const subcommands = VERBS.get(verb);
  if (subcommands === undefined) {
    throw new RejectedError(ErrorCode.verbNotAllowed, `verb: ${clip(verb)}`);
  }
  if (subcommands === null) {
    if (next !== undefined && !next.startsWith("--")) {
      throw new RejectedError(ErrorCode.verbNotAllowed, `${verb} takes no subcommand`);
    }
    return { key: verb as CommandKey, rest: argv.slice(1) };
  }
  if (next === undefined || !subcommands.has(next)) {
    throw new RejectedError(
      ErrorCode.verbNotAllowed,
      `${verb}: allowed subcommands are ${[...subcommands].join(", ")}`,
    );
  }
  return { key: `${verb} ${next}` as CommandKey, rest: argv.slice(2) };
}
