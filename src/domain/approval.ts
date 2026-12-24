import type { GrantLength } from "./access.ts";
import type { Exposure } from "./exposure.ts";
import { MAX_PENDING, MAX_PENDING_PER_TOKEN, PENDING_TTL_S } from "./limits.ts";

/** `rm-` for what a person always decides, `do-` for what a token has to ask for. */
export const PENDING_ID_PATTERN = /^(?:rm|do)-[0-9a-f]{4}$/;

/** The only parties that can approve. Worker tokens are deliberately not among them. */
export const APPROVERS = ["cli", "dashboard", "discord"] as const;
export type Approver = (typeof APPROVERS)[number];

export interface ApproveOptions {
  /** The person also lets this token go on without asking, as `PendingApproval.grant` says. */
  readonly grant?: boolean;
}

/** Proof of a human decision that travels with the job to the agent. */
export interface Approval {
  readonly pending: string;
  readonly approver: Approver;
  readonly created: number;
}

export interface PendingApproval {
  readonly id: string;
  readonly argv: readonly string[];
  /** The repo and workspace it is about, as far as the agent could tell. */
  readonly place: string | null;
  /** What the caller had read by then, which the person is told. Undefined when nobody could tell. */
  readonly read: Exposure | undefined;
  /** What the person may allow beyond this one request, if anything. */
  readonly grant: GrantLength | null;
  /** `Consent.epoch` when it was asked. */
  readonly epoch: number;
  readonly requestedBy: string;
  readonly requestedTimeoutS: number | null;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/**
 * Requests waiting for a human, in memory only. An item is handed out by `take` at most once and
 * never after it expired.
 */
export class ApprovalQueue {
  private readonly items = new Map<string, PendingApproval>();

  constructor(
    private readonly now: () => number,
    private readonly newId: (argv: readonly string[]) => string,
  ) {}

  get size(): number {
    return this.items.size;
  }

  /** Whether this token has to wait before it may ask for more. */
  fullFor(requestedBy: string): boolean {
    const own = this.list().filter((item) => item.requestedBy === requestedBy);
    return this.items.size >= MAX_PENDING || own.length >= MAX_PENDING_PER_TOKEN;
  }

  add(request: Omit<PendingApproval, "id" | "createdAt" | "expiresAt">): PendingApproval {
    const createdAt = this.now();
    let id = this.newId(request.argv);
    while (this.items.has(id)) id = this.newId(request.argv);
    const item: PendingApproval = {
      id,
      argv: [...request.argv],
      place: request.place,
      read: request.read,
      grant: request.grant,
      epoch: request.epoch,
      requestedBy: request.requestedBy,
      requestedTimeoutS: request.requestedTimeoutS,
      createdAt,
      expiresAt: createdAt + PENDING_TTL_S * 1000,
    };
    this.items.set(id, item);
    return item;
  }

  peek(id: string): PendingApproval | undefined {
    const item = this.items.get(id);
    return item && this.isLive(item) ? item : undefined;
  }

  take(id: string): PendingApproval | undefined {
    const item = this.peek(id);
    if (item) this.items.delete(id);
    return item;
  }

  /** Puts back an item that certainly did not run. False when it expired in the meantime. */
  restore(item: PendingApproval): boolean {
    if (!this.isLive(item) || this.items.has(item.id)) return false;
    this.items.set(item.id, item);
    return true;
  }

  /** Live items, oldest first. */
  list(): PendingApproval[] {
    return [...this.items.values()]
      .filter((item) => this.isLive(item))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  removeExpired(): PendingApproval[] {
    const expired = [...this.items.values()].filter((item) => !this.isLive(item));
    for (const item of expired) this.items.delete(item.id);
    return expired;
  }

  /** Takes out what one token asked for. */
  removeOf(requestedBy: string): PendingApproval[] {
    const items = [...this.items.values()].filter((item) => item.requestedBy === requestedBy);
    for (const item of items) this.items.delete(item.id);
    return items;
  }

  clear(): PendingApproval[] {
    const items = [...this.items.values()];
    this.items.clear();
    return items;
  }

  private isLive(item: PendingApproval): boolean {
    return this.now() < item.expiresAt;
  }
}
