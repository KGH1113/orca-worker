import { type CommandKey, isGated } from "./argv/command-table.ts";

/**
 * What the holder of a token may do without asking.
 * - `read`: look, and nothing else
 * - `ask`:  look; whatever acts waits for a person, unless that person allowed it for an hour
 * - `trusted`: the same, but the person's word holds for up to a day. For work the person asks for
 *   directly. It ends as well as soon as the caller reads text from strangers, and never comes back
 *   on its own: a caller that was talked into something would only have to wait.
 * - `full`: act at once. Gated commands wait for a person here as well.
 */
export const ACCESS_LEVELS = ["read", "ask", "trusted", "full"] as const;
export type Access = (typeof ACCESS_LEVELS)[number];

/** How long a person's word lasts at most. */
export type GrantLength = "hour" | "day";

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
 * What a person may allow for a while. Removals are asked about every time, and so is typing into a
 * terminal: whoever can do that can do anything, removals included.
 */
export function isGrantable(command: CommandKey): boolean {
  return !isGated(command) && command !== "terminal send";
}
