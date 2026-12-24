import type {
  Activity,
  ApprovalResult,
  BootState,
  DenyResult,
  Snapshot,
} from "../../src/interfaces/dashboard/contract.ts";
import { renderWithTransition } from "../lib/view-transition.ts";
import { ApiFailure, type DashboardApi } from "./api.ts";
import { type RunningGrant, runningGrants } from "./grants.ts";
import {
  type ApprovalRequest,
  answered,
  type Decision,
  decided,
  isWaiting,
  reconcile,
} from "./requests.ts";

const SESSION_RETRY_MS = 2000;

export interface DashboardState {
  readonly view: BootState["status"];
  /** False while the event stream is reconnecting. */
  readonly live: boolean;
  readonly agent: Snapshot["agent"];
  readonly requests: readonly ApprovalRequest[];
  readonly grants: readonly RunningGrant[];
  readonly activity: readonly Activity[];
  /** The request that left the screen for the log last. */
  readonly filed: string | null;
}

const SIGNED_OUT: DashboardState = {
  view: "signed_out",
  live: true,
  agent: null,
  requests: [],
  grants: [],
  activity: [],
  filed: null,
};

/**
 * Holds the dashboard state outside React. Unchanged rows keep their object identity between
 * snapshots, so memoized components re-render only for what really changed.
 */
export class DashboardStore {
  private state = SIGNED_OUT;
  private csrf = "";
  private stream: EventSource | undefined;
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

  readonly decide = async (
    request: ApprovalRequest,
    kind: Decision,
    grant = false,
  ): Promise<void> => {
    if (!this.state.requests.includes(request) || !isWaiting(request)) return;
    const pending = decided(request, kind, Date.now());
    this.replace(request, pending);
    const answer = await this.ask(request.id, kind, grant);
    this.replace(pending, answered(pending, answer, this.state.activity));
  };

  /** Takes an ended request off the screen; from then on the log shows it. */
  readonly dismiss = (request: ApprovalRequest): void => {
    const requests = this.state.requests.filter((other) => other !== request);
    this.update({ requests, filed: request.id }, renderWithTransition);
  };

  /** False when the server could not be told; the next snapshot shows whether it ended. */
  readonly endGrant = async (label: string): Promise<boolean> => {
    try {
      await this.api.endGrant(label, this.csrf);
      return true;
    } catch (error) {
      this.signedOutBy(error);
      return false;
    }
  };

  private async ask(
    id: string,
    kind: Decision,
    grant: boolean,
  ): Promise<ApprovalResult | DenyResult | null> {
    try {
      return kind === "approve"
        ? await this.api.approve(id, this.csrf, grant)
        : await this.api.deny(id, this.csrf);
    } catch (error) {
      this.signedOutBy(error);
      return null;
    }
  }

  private signedOutBy(error: unknown): void {
    if (error instanceof ApiFailure && error.status === 401) void this.refreshSession();
  }

  private replace(old: ApprovalRequest, replacement: ApprovalRequest): void {
    const requests = this.state.requests.map((other) => (other === old ? replacement : other));
    this.update({ requests });
  }

  private enter(boot: BootState): void {
    this.stream?.close();
    this.stream = undefined;
    if (boot.status !== "signed_in") {
      this.csrf = "";
      this.update({ ...SIGNED_OUT, view: boot.status });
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

  private apply(snapshot: Snapshot): void {
    const { agent, activity } = snapshot;
    const previous = this.state;
    const rows = new Map(previous.activity.map((row) => [row.seq, row]));
    const requests = reconcile(previous.requests, snapshot, performance.now());
    const arrived = previous.view === "signed_in" && requests.length > previous.requests.length;
    this.update(
      {
        view: "signed_in",
        agent: agent?.connectedAt === previous.agent?.connectedAt ? previous.agent : agent,
        requests,
        grants: runningGrants(previous.grants, snapshot.grants, performance.now()),
        activity: activity.map((row) => {
          const known = rows.get(row.seq);
          return known?.at === row.at ? known : row;
        }),
      },
      arrived ? renderWithTransition : undefined,
    );
  }

  /** The state changes at once; `render` only decides how the page catches up. */
  private update(
    patch: Partial<DashboardState>,
    render: (notify: () => void) => void = (notify) => notify(),
  ): void {
    this.state = { ...this.state, ...patch };
    render(() => {
      for (const listener of this.listeners) listener();
    });
  }
}
