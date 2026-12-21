import { PENDING_TTL_S } from "../../domain/limits.ts";
import type { AgentFrame } from "./protocol.ts";

const MAX_ITEMS = 100;

/** Results whose connection dropped; sent after reconnecting so the server can audit them. */
export class UndeliveredResults {
  private readonly items = new Map<string, { frame: AgentFrame; at: number }>();

  add(id: string, frame: AgentFrame): void {
    if (this.items.size >= MAX_ITEMS) {
      const oldest = this.items.keys().next().value;
      if (oldest !== undefined) this.items.delete(oldest);
    }
    this.items.set(id, { frame, at: Date.now() });
  }

  /** Removes everything and returns what is recent enough to still matter. */
  drain(): AgentFrame[] {
    const cutoff = Date.now() - PENDING_TTL_S * 1000;
    const recent = [...this.items.values()].filter((item) => item.at > cutoff);
    this.items.clear();
    return recent.map((item) => item.frame);
  }
}
