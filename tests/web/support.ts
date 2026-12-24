import type { Activity, PendingView } from "../../src/interfaces/dashboard/contract.ts";

/** Local time, so the tests do not depend on the time zone. */
export const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

export const rm = (name: string, ...flags: string[]) => [
  "worktree",
  "rm",
  "--worktree",
  `path:/w/shop/${name}`,
  ...flags,
];

let seq = 0;
export function event(name: Activity["event"], rest: Partial<Activity> = {}): Activity {
  seq += 1;
  return {
    seq,
    at: at(22, 9).toISOString(),
    event: name,
    argv: null,
    pending: null,
    actor: null,
    tokenLabel: null,
    outcome: null,
    exit: null,
    ms: null,
    ...rest,
  };
}

export function pendingView(id: string, rest: Partial<PendingView> = {}): PendingView {
  return {
    id,
    argv: rm(id),
    place: null,
    grant: null,
    read: { at: null, hold: null },
    requestedBy: "assistant",
    createdAt: at(22, 9).toISOString(),
    expiresAt: at(22, 9, 10).toISOString(),
    expiresIn: 600,
    ...rest,
  };
}
