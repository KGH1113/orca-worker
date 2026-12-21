import type {
  Activity,
  ApprovalResult,
  BootState,
  DenyResult,
  PendingView,
  Snapshot,
} from "../../src/interfaces/dashboard/contract.ts";
import { ApiFailure, type DashboardApi } from "./api.ts";

const SESSION_RETRY_MS = 2000;

export interface PendingItem extends PendingView {
  /** When it expires on this machine's monotonic clock, so clock skew does not matter. */
  readonly deadline: number;
}

export type DecisionKind = "approve" | "deny";

/** What became of a request the user decided on. */
export interface Decision {
  readonly key: number;
  readonly kind: DecisionKind;
  readonly id: string;
  readonly argv: readonly string[];
  /** Null while the request is being handled. */
  readonly result: ApprovalResult | DenyResult | { readonly status: "failed" } | null;
}

export interface DashboardState {
  readonly view: BootState["status"];
  /** False while the event stream is reconnecting. */
  readonly live: boolean;
  readonly agent: Snapshot["agent"];
  readonly pending: readonly PendingItem[];
  readonly activity: readonly Activity[];
  readonly decisions: readonly Decision[];
}

/**
 * Holds the dashboard state outside React. Unchanged rows keep their object identity between
 * snapshots, so memoized components re-render only for what really changed.
 */
export class DashboardStore {
  private state: DashboardState = {
    view: "signed_out",
    live: true,
    agent: null,
    pending: [],
    activity: [],
    decisions: [],
  };
  private csrf = "";
  private stream: EventSource | undefined;
  private nextKey = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly api: DashboardApi,
    boot: BootState,
  ) {
    this.enter(boot);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): DashboardState => this.state;

  /** Throws ApiFailure when the passphrase is refused. */
  async login(passphrase: string): Promise<void> {
    this.enter(await this.api.login(passphrase));
  }

  readonly logout = async (): Promise<void> => {
    try {
      this.enter(await this.api.logout(this.csrf));
    } catch {
      await this.refreshSession();
    }
  };

  readonly decide = async (item: PendingView, kind: DecisionKind): Promise<void> => {
    const key = this.nextKey++;
    const { id, argv } = item;
    this.update({ decisions: [{ key, kind, id, argv, result: null }, ...this.state.decisions] });
    let result: Decision["result"];
    try {
      result = await this.api[kind](id, this.csrf);
    } catch (error) {
      result = { status: "failed" };
      if (error instanceof ApiFailure && error.status === 401) void this.refreshSession();
    }
    this.update({
      decisions: this.state.decisions.map((decision) =>
        decision.key === key ? { ...decision, result } : decision,
      ),
    });
  };

  readonly dismiss = (key: number): void => {
    this.update({ decisions: this.state.decisions.filter((decision) => decision.key !== key) });
  };

  private enter(boot: BootState): void {
    this.stream?.close();
    this.stream = undefined;
    if (boot.status !== "signed_in") {
      this.csrf = "";
      this.update({ view: boot.status, agent: null, pending: [], activity: [], decisions: [] });
      return;
    }
    this.csrf = boot.csrf;
    this.apply(boot.snapshot);
    this.connect();
  }

  private connect(): void {
    const stream = new EventSource(this.api.eventsUrl);
    this.stream = stream;
    stream.onopen = () => this.update({ live: true });
    stream.onmessage = (event) => this.apply(JSON.parse(event.data) as Snapshot);
    stream.onerror = () => {
      this.update({ live: false });
      // The browser retries dropped connections itself, but gives up on an error status.
      if (stream.readyState === EventSource.CLOSED) void this.refreshSession();
    };
  }

  private async refreshSession(): Promise<void> {
    try {
      this.enter(await this.api.session());
    } catch {
      this.update({ live: false });
      setTimeout(() => void this.refreshSession(), SESSION_RETRY_MS);
    }
  }

  private apply({ pending, agent, activity }: Snapshot): void {
    const now = performance.now();
    const previous = this.state;
    const items = new Map(previous.pending.map((item) => [item.id, item]));
    const rows = new Map(previous.activity.map((row) => [row.seq, row]));
    this.update({
      view: "signed_in",
      agent: agent?.connectedAt === previous.agent?.connectedAt ? previous.agent : agent,
      pending: pending.map((item) => {
        const known = items.get(item.id);
        return known?.createdAt === item.createdAt
          ? known
          : { ...item, deadline: now + item.expiresIn * 1000 };
      }),
      activity: activity.map((row) => {
        const known = rows.get(row.seq);
        return known?.at === row.at ? known : row;
      }),
    });
  }

  private update(patch: Partial<DashboardState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
