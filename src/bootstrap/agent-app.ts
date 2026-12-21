import * as os from "node:os";
import { JobHandler } from "../application/agent/job-handler.ts";
import type { AgentSettings } from "../application/agent/settings.ts";
import type { Logger } from "../application/ports/logger.ts";
import { JsonlAuditLog } from "../infrastructure/audit/jsonl-audit-log.ts";
import { LineLogger, type LogSink } from "../infrastructure/logging/line-logger.ts";
import { SecretRedactor } from "../infrastructure/logging/secret-redactor.ts";
import { OrcaProcess } from "../infrastructure/orca/orca-process.ts";
import { AgentConnection } from "../interfaces/agent-link/agent-connection.ts";
import { DEFAULT_TIMINGS, type ProtocolTimings } from "../interfaces/agent-link/timings.ts";
import { sleep } from "../shared/time.ts";

export interface AgentOptions {
  readonly timings?: Partial<ProtocolTimings>;
  readonly logSink?: LogSink;
  /** Environment orca inherits (minus ORCA_*). Defaults to process.env. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Composition root of the agent. */
export class AgentApp {
  readonly logger: Logger;
  private readonly audit: JsonlAuditLog;
  private readonly jobs: JobHandler;
  private readonly connection: AgentConnection;
  private orca: OrcaProcess;

  constructor(
    private settings: AgentSettings,
    private readonly options: AgentOptions = {},
  ) {
    const redactor = new SecretRedactor(() => [this.settings.token]);
    const logger = new LineLogger(redactor, options.logSink);
    this.logger = logger;
    this.audit = new JsonlAuditLog(settings.auditPath, redactor);
    this.orca = new OrcaProcess(settings.orcaBin, options.env);
    this.jobs = new JobHandler({
      settings: () => this.settings,
      orca: () => this.orca,
      audit: this.audit,
      logger,
    });
    this.connection = new AgentConnection({
      settings: () => this.settings,
      jobs: this.jobs,
      timings: { ...DEFAULT_TIMINGS, ...options.timings },
      logger,
      hostname: os.hostname(),
    });
  }

  get connected(): boolean {
    return this.connection.connected;
  }

  start(): void {
    this.connection.start();
  }

  /** Stops reconnecting, lets running jobs finish (up to `waitMs`) and closes the connection. */
  async stop(waitMs = 10_000): Promise<void> {
    this.connection.pause();
    const deadline = Date.now() + waitMs;
    while (this.jobs.active > 0 && Date.now() < deadline) await sleep(100);
    this.connection.close();
    this.audit.close();
  }

  /** Applies new settings (SIGHUP) and reconnects with them. */
  reload(settings: AgentSettings): void {
    this.settings = settings;
    this.orca = new OrcaProcess(settings.orcaBin, this.options.env);
    this.logger.info(`config reloaded (allowlist ${settings.allowlistHash}); reconnecting`);
    this.connection.restart();
  }
}
