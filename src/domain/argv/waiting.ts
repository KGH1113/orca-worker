import { COMMANDS, type CommandSpec } from "./command-table.ts";
import { notAllowed } from "./flags.ts";
import type { ValidCommand } from "./validate-argv.ts";

/** What orca needs besides the wait itself, to start and to answer. */
const OVERHEAD_S = 5;

interface Wait {
  readonly flag: string;
  readonly seconds: number;
  /** How many of the flag's units make a second. */
  readonly perSecond: number;
}

/** How long a command tells orca to wait, or undefined for commands that answer right away. */
function waitOf({ key, flags }: ValidCommand): Wait | undefined {
  const spec: CommandSpec = COMMANDS[key];
  for (const [flag, value] of flags) {
    const kind = spec.flags[flag];
    if (kind !== "seconds" && kind !== "millis") continue;
    const perSecond = kind === "millis" ? 1000 : 1;
    return { flag, seconds: Number(value) / perSecond, perSecond };
  }
  return undefined;
}

export function isWait(command: ValidCommand): boolean {
  return waitOf(command) !== undefined;
}

/** The longest wait that fits into a time limit. */
export function longestWaitS(limitS: number): number {
  return Math.max(0, limitS - OVERHEAD_S);
}

/** The time limit a command needs to finish waiting; 0 when it does not wait. */
export function neededTimeS(command: ValidCommand): number {
  const wait = waitOf(command);
  return wait ? wait.seconds + OVERHEAD_S : 0;
}

/** Refuses a wait that the time limit would cut off before orca can answer. */
export function checkWait(command: ValidCommand, limitS: number): void {
  const wait = waitOf(command);
  if (!wait || wait.seconds <= longestWaitS(limitS)) return;
  const most = Math.floor(longestWaitS(limitS) * wait.perSecond);
  throw notAllowed(`${wait.flag}: at most ${most} with a time limit of ${limitS} s`);
}
