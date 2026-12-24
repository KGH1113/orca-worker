import { type CommandKey, isGated } from "./argv/command-table.ts";

/**
 * What the holder of a token may do without asking.
 * - `read`: look, and nothing else
 * - `ask`:  look; whatever acts waits for a person, unless that person allowed it for a while
 * - `full`: act at once. Gated commands wait for a person here as well.
 */
export const ACCESS_LEVELS = ["read", "ask", "full"] as const;
export type Access = (typeof ACCESS_LEVELS)[number];

/** Commands that only look or wait. One that is missing here counts as acting. */
const READING: ReadonlySet<CommandKey> = new Set<CommandKey>([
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
]);

export function reads(command: CommandKey, flags?: ReadonlyMap<string, unknown>): boolean {
  // Asking for the models inside a worktree may start the provider there, with the hooks it finds.
  if (command === "agent models" && flags?.has("--worktree")) return false;
  return READING.has(command);
}

/**
 * What a person may allow for an hour. Removals are asked about every time, and so is typing into a
 * terminal: whoever can do that can do anything, removals included.
 */
export function isGrantable(command: CommandKey): boolean {
  return !isGated(command) && command !== "terminal send";
}
