/** Permissions to act without asking, as long as the server says they run. */
import type { GrantView } from "../../src/interfaces/dashboard/contract.ts";

export interface RunningGrant extends GrantView {
  /** When it ends on this machine's monotonic clock, so clock skew does not matter. */
  readonly deadline: number;
}

/** Unchanged grants keep their identity, so their countdown does not start over. */
export function runningGrants(
  shown: readonly RunningGrant[],
  grants: readonly GrantView[],
  now: number,
): readonly RunningGrant[] {
  const next = grants.map(
    (grant) =>
      shown.find(
        ({ label, expiresAt }) => label === grant.label && expiresAt === grant.expiresAt,
      ) ?? { ...grant, deadline: now + grant.expiresIn * 1000 },
  );
  const same = next.length === shown.length && next.every((grant, i) => grant === shown[i]);
  return same ? shown : next;
}
