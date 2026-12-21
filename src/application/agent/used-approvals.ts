import type { Approval } from "../../domain/approval.ts";
import { PENDING_TTL_S } from "../../domain/limits.ts";

/** Approvals are remembered for twice their lifetime so none can be replayed. */
const MEMORY_MS = 2 * PENDING_TTL_S * 1000;

export class UsedApprovals {
  private readonly usedAt = new Map<string, number>();

  has(approval: Approval): boolean {
    const cutoff = Date.now() - MEMORY_MS;
    for (const [key, at] of this.usedAt) {
      if (at < cutoff) this.usedAt.delete(key);
    }
    return this.usedAt.has(keyOf(approval));
  }

  use(approval: Approval): void {
    this.usedAt.set(keyOf(approval), Date.now());
  }
}

function keyOf(approval: Approval): string {
  return `${approval.pending}@${approval.created}`;
}
