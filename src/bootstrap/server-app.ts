import type { ApprovalNotifier } from "../application/ports/approval-notifier.ts";
import type { AuditTrail } from "../application/ports/audit.ts";
import type { ExposureCheck } from "../application/ports/exposure.ts";
import type { Logger } from "../application/ports/logger.ts";
import type { WebAssets } from "../application/ports/web-assets.ts";
import { ActivityFeed } from "../application/server/activity-feed.ts";
import { ApprovalService } from "../application/server/approval-service.ts";
import { Consent } from "../application/server/consent.ts";
import { changedCallers } from "../application/server/credentials.ts";
import { DashboardAccess } from "../application/server/dashboard-access.ts";
import { RunCommand } from "../application/server/run-command.ts";
import {
  type ReloadResult,
  type ServerSettings,
  SettingsStore,
} from "../application/server/settings.ts";
import { JsonlAuditLog } from "../infrastructure/audit/jsonl-audit-log.ts";
import { loadServerConfig } from "../infrastructure/config/server-config.ts";
import { LineLogger, type LogSink } from "../infrastructure/logging/line-logger.ts";
import { SecretRedactor } from "../infrastructure/logging/secret-redactor.ts";
import {
  DiscordNotifier,
  type Fetch,
  webhookSecrets,
} from "../infrastructure/notifications/discord-notifier.ts";
import { RelayLink, relaySecrets } from "../infrastructure/relay/relay-link.ts";
import { argon2Passphrases } from "../infrastructure/security/argon2-passphrases.ts";
import { loadWebAssets } from "../infrastructure/web-assets/load-web-assets.ts";
import type { AdminStatus } from "../interfaces/admin/admin-api.ts";
import { type AdminHost, AdminSocket } from "../interfaces/admin/admin-socket.ts";
import { AgentEndpoint } from "../interfaces/agent-link/agent-endpoint.ts";
import { AgentGateway } from "../interfaces/agent-link/agent-gateway.ts";
import { PROTOCOL_VERSION } from "../interfaces/agent-link/protocol.ts";
import { DEFAULT_TIMINGS, type ProtocolTimings } from "../interfaces/agent-link/timings.ts";
import { dashboardRoutes } from "../interfaces/dashboard/dashboard-routes.ts";
import { EventStream } from "../interfaces/dashboard/event-stream.ts";
import { snapshotJson } from "../interfaces/dashboard/snapshot.ts";
import { HttpServer } from "../interfaces/http/http-server.ts";
import { Responder } from "../interfaces/http/responder.ts";
import { Router } from "../interfaces/http/router.ts";
import { agentRoutes } from "../interfaces/http/routes/agent.ts";
import { healthRoutes } from "../interfaces/http/routes/health.ts";
import { runRoutes } from "../interfaces/http/routes/run.ts";
import { Signal } from "../shared/concurrency.ts";
import { BUILD, VERSION } from "../shared/version.ts";

const SWEEP_INTERVAL_MS = 2000;
/** How long stopping may take to tell Discord and the relay that waiting requests are gone. */
const LAST_NOTICES_MS = 3000;

export interface ServerOptions {
  readonly now?: () => number;
  readonly timings?: Partial<ProtocolTimings>;
  readonly logSink?: LogSink;
  readonly assets?: WebAssets;
  /** How notices reach Discord. */
  readonly fetch?: Fetch;
  /** Tells whether the caller has just read text from strangers. */
  readonly exposure?: ExposureCheck;
}

/** Composition root of the server: the only place where ports meet their implementations. */
export class ServerApp implements AdminHost {
  readonly logger: Logger;
  readonly gateway: AgentGateway;
  readonly approvals: ApprovalService;
  readonly consent: Consent;
  private readonly settings: SettingsStore;
  private readonly access: DashboardAccess;
  private readonly auditLog: JsonlAuditLog;
  private readonly notifier: DiscordNotifier;
  private readonly relay: RelayLink;
  private readonly agents: AgentEndpoint;
  private readonly events: EventStream;
  private readonly http: HttpServer;
  private readonly admin: AdminSocket;
  private sweeper: ReturnType<typeof setInterval> | undefined;

  static async create(initial: ServerSettings, options: ServerOptions = {}): Promise<ServerApp> {
    return new ServerApp(initial, options.assets ?? (await loadWebAssets()), options);
  }

  private constructor(initial: ServerSettings, assets: WebAssets, options: ServerOptions) {
    const now = options.now ?? Date.now;
    const timings = { ...DEFAULT_TIMINGS, ...options.timings };
    const changes = new Signal();
    const changed = changes.emit;

    const redactor = new SecretRedactor(() => [
      ...this.access.secrets(),
      ...webhookSecrets(this.settings.current.notify),
      ...relaySecrets(this.settings.current.relay),
    ]);
    const logger = new LineLogger(redactor, options.logSink);
    const settings = new SettingsStore(initial, loadServerConfig, logger);
    this.logger = logger;
    this.settings = settings;
    this.access = new DashboardAccess({ now, settings, passphrases: argon2Passphrases });
    this.auditLog = new JsonlAuditLog(initial.auditPath, redactor);
    const activity = new ActivityFeed(this.auditLog, now, changed);
    const audit: AuditTrail = activity;

    this.gateway = new AgentGateway({ timings, audit, logger, changed });
    const { gateway } = this;
    this.agents = new AgentEndpoint({ gateway, settings, timings, audit, logger });
    this.notifier = new DiscordNotifier({
      settings: () => settings.current.notify,
      now,
      logger,
      fetch: options.fetch,
    });
    // Always there, and idle while `relay` is null, so that a reload can turn it on or off.
    this.relay = new RelayLink({
      settings: () => settings.current.relay,
      now,
      logger,
    });
    const { notifier, relay } = this;
    const notifiers: ApprovalNotifier = {
      waiting: (item) => {
        notifier.waiting(item);
        relay.waiting(item);
      },
      ended: (item, ending) => {
        notifier.ended(item, ending);
        relay.ended(item, ending);
      },
    };
    const exposure = options.exposure ?? relay;
    this.consent = new Consent({
      now,
      exposure,
      audit,
      logger,
      changed,
    });
    const { consent } = this;
    this.approvals = new ApprovalService({
      now,
      jobs: gateway,
      settings,
      audit,
      logger,
      notifier: notifiers,
      consent,
      exposure,
      changed,
    });
    const { approvals, access } = this;
    const runCommand = new RunCommand({ jobs: gateway, approvals, consent, settings });

    const snapshot = () =>
      snapshotJson({ approvals, grants: consent, agents: gateway, activity, redactor });
    this.events = new EventStream(changes, snapshot);
    const { events } = this;
    const responder = new Responder(audit, redactor);
    const router = new Router(
      [
        runRoutes({ settings, runCommand, agents: gateway, audit, logger, responder }),
        healthRoutes({ settings, agents: gateway, audit, responder }),
        agentRoutes({ settings, responder }),
        dashboardRoutes({
          access,
          approvals,
          grants: consent,
          events,
          snapshot,
          assets,
          audit,
          redactor,
          responder,
        }),
      ],
      responder,
    );
    const websocket = this.agents.handlers();
    this.http = new HttpServer({ router, responder, websocket, audit, logger });
    this.admin = new AdminSocket(this, initial.adminSocket);
  }

  get port(): number {
    return this.http.port;
  }

  get urls(): string[] {
    return this.http.urls;
  }

  async start(): Promise<void> {
    const { bind, port } = this.settings.current;
    this.http.listen(bind, port);
    await this.admin.start();
    this.relay.start(this.approvals);
    this.warnAboutFullAccess();
    this.sweeper = setInterval(() => {
      this.approvals.sweep();
      void this.consent.sweep();
    }, SWEEP_INTERVAL_MS);
  }

  /** Tokens from before access levels have full access, which should not go unnoticed. */
  private warnAboutFullAccess(): void {
    for (const { label, access } of this.settings.current.tokens) {
      if (access !== "full") continue;
      this.logger.warn(`${label} acts without asking; change it with: set-access ${label} ask`);
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.sweeper);
    this.events.stop();
    this.agents.shutdown();
    await this.http.stop();
    await this.admin.stop();
    this.approvals.dropAll();
    await Promise.all([this.notifier.settle(LAST_NOTICES_MS), this.relay.stop(LAST_NOTICES_MS)]);
    this.auditLog.close();
  }

  /** Re-reads the config (SIGHUP, `orca-worker reload`). On error the previous config stays. */
  reload(): ReloadResult {
    const before = this.settings.current;
    const result = this.settings.reload();
    const { dashboard, tokens, relay } = this.settings.current;
    if (dashboard.passphraseHash !== before.dashboard.passphraseHash) this.access.revokeAll();
    // Grants and requests go by label. They must not pass to another token or another access level.
    for (const label of changedCallers(before.tokens, tokens)) {
      this.consent.end(label, "cli");
      this.approvals.dropFrom(label);
    }
    // Whoever gave a grant relied on this relay to say what the caller reads.
    if (JSON.stringify(relay) !== JSON.stringify(before.relay)) this.consent.endAll("cli");
    this.warnAboutFullAccess();
    this.events.prune();
    this.agents.dropRevoked();
    return result;
  }

  status(): AdminStatus {
    return {
      version: VERSION,
      build: BUILD,
      protocol: PROTOCOL_VERSION,
      listening: this.urls,
      pending: this.approvals.size,
      tokens: this.settings.current.tokens.map(({ label, access }) => ({ label, access })),
      agent: this.gateway.info,
    };
  }
}
