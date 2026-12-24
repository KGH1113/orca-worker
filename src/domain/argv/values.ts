import { hasControlCharacter } from "../../shared/text.ts";
import type { ArgKind, NamedKind } from "./command-table.ts";
import { notAllowed } from "./flags.ts";
import type { RepoPolicy } from "./repo-policy.ts";
import { checkRepoSelector, checkWorktreeSelector } from "./selectors.ts";

type ValueCheck = (flag: string, value: string, policy?: RepoPolicy) => void;

const NUMBER = /^\d{1,9}(\.\d{1,3})?$/;
const POSITIVE = /^[1-9]\d{0,8}$/;
const LINK = /^(?:null|[1-9]\d{0,8})$/;
const IDENT = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
/** git refuses these characters in ref names; control characters are checked separately. */
const REF = /^[^\s~^:?*[\\]{1,200}$/u;

/** One check per value kind: a new kind is a new entry here and nothing else. */
const CHECKS: Readonly<Record<Exclude<NamedKind, "bool">, ValueCheck>> = {
  text: checkText,
  message: checkMessage,
  clearable: checkText,
  number: matching((value) => NUMBER.test(value)),
  seconds: matching((value) => POSITIVE.test(value)),
  millis: matching((value) => POSITIVE.test(value)),
  link: matching((value) => LINK.test(value)),
  ident: matching((value) => IDENT.test(value)),
  status: matching((value) => IDENT.test(value)),
  name: matching(isWorktreeName),
  ref: matching(isRef),
  repo: checkRepoSelector,
  worktree: checkWorktreeSelector,
  // Shape only: which repo these belong to is known to Orca, so the agent asks it.
  terminal: matching((value) => IDENT.test(value)),
  agent: matching((value) => IDENT.test(value)),
  request: matching((value) => IDENT.test(value)),
};

export function checkValue(
  flag: string,
  kind: Exclude<ArgKind, "bool">,
  value: string,
  policy?: RepoPolicy,
): void {
  if (value === "" && kind !== "clearable") throw notAllowed(`${flag}: empty value`);
  if (typeof kind === "string") CHECKS[kind](flag, value, policy);
  else if (!kind.includes(value)) throw notAllowed(`${flag}: invalid value`);
}

/** Everything but line breaks and tabs: a carriage return is Enter, an escape a terminal command. */
const CONTROL = /[\p{Cc}--[\n\t]]/v;

function checkText(flag: string, value: string): void {
  if (CONTROL.test(value)) throw notAllowed(`${flag}: control character`);
}

/** Also behind spaces and characters nobody sees: agents trim before they look. */
const SHELL_MODE = /^[\s\p{C}\p{Default_Ignorable_Code_Point}]*[!！]/u;

function checkMessage(flag: string, value: string): void {
  checkText(flag, value);
  if (SHELL_MODE.test(value)) {
    throw notAllowed(`${flag}: starts with !, which some agents run in a shell`);
  }
}

function matching(accepts: (value: string) => boolean): ValueCheck {
  return (flag, value) => {
    if (!accepts(value)) throw notAllowed(`${flag}: invalid value`);
  };
}

function isRef(value: string): boolean {
  return (
    REF.test(value) && !hasControlCharacter(value) && !/^[-/]/.test(value) && !value.includes("..")
  );
}

/** The name becomes a directory, so anything that is not a plain path component is refused. */
function isWorktreeName(value: string): boolean {
  const chars = [...value];
  return (
    chars.length <= 100 &&
    value !== "." &&
    value !== ".." &&
    !".-~".includes(chars[0] ?? ".") &&
    !chars.some((ch) => ch === "/" || ch === "\\") &&
    !hasControlCharacter(value)
  );
}
