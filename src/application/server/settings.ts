import { errorMessage } from "../../shared/failure.ts";
import type { Logger } from "../ports/logger.ts";
import type { AgentCredential, CallerCredential } from "./credentials.ts";

export interface TimeoutSettings {
  readonly defaultS: number;
  readonly maxS: number;
}

/** Where to announce requests that wait for an approval. */
export interface NotifySettings {
  /** A secret: whoever has the URL can write to the channel. */
  readonly webhookUrl: string;
  readonly mentionUserId: string | null;
  readonly dashboardUrl: string | null;
}

/** The relay that asks the owner in a Discord DM and knows what the caller has read. */
export interface RelaySettings {
  readonly url: string;
  /** A secret: proves to the relay that a request comes from this server. */
  readonly token: string;
}

export interface ServerSettings {
  /** File the settings came from. */
  readonly path: string;
  readonly bind: readonly string[];
  readonly port: number;
  /** Callers: POST /run, GET /health. */
  readonly tokens: readonly CallerCredential[];
  /** Agents: GET /agent. */
  readonly agents: readonly AgentCredential[];
  readonly dashboard: { readonly passphraseHash: string; readonly sessionTtlS: number };
  readonly auditPath: string;
  readonly adminSocket: string;
  readonly timeout: TimeoutSettings;
  /** Null when approval requests are not announced. */
  readonly notify: NotifySettings | null;
  /** Null when requests can only be approved here. */
  readonly relay: RelaySettings | null;
  readonly verifyTailscale: boolean;
}

/** Read access to the settings currently in force. */
export interface SettingsSource {
  readonly current: ServerSettings;
}

export type ReloadResult =
  | {
      readonly ok: true;
      readonly tokenLabels: readonly string[];
      readonly agentLabels: readonly string[];
      readonly restartNeeded: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

/** Listeners and file locations only change on restart. */
const FIXED = { bind: "bind", port: "port", auditPath: "audit_path", adminSocket: "admin_socket" };

/** Holds the settings in force and replaces them on reload; a broken file changes nothing. */
export class SettingsStore implements SettingsSource {
  constructor(
    private settings: ServerSettings,
    private readonly load: (path: string) => ServerSettings,
    private readonly logger: Logger,
  ) {}

  get current(): ServerSettings {
    return this.settings;
  }

  reload(): ReloadResult {
    const previous = this.settings;
    let next: ServerSettings;
    try {
      next = this.load(previous.path);
    } catch (error) {
      this.logger.warn(`reload failed, keeping the previous config: ${errorMessage(error)}`);
      return { ok: false, error: errorMessage(error) };
    }
    const restartNeeded = (Object.keys(FIXED) as (keyof typeof FIXED)[])
      .filter((key) => JSON.stringify(next[key]) !== JSON.stringify(previous[key]))
      .map((key) => FIXED[key]);
    const { bind, port, auditPath, adminSocket } = previous;
    this.settings = { ...next, bind, port, auditPath, adminSocket };

    const tokenLabels = next.tokens.map((credential) => credential.label);
    const agentLabels = next.agents.map((credential) => credential.label);
    const note =
      restartNeeded.length > 0 ? ` (restart needed for ${restartNeeded.join(", ")})` : "";
    this.logger.info(
      `config reloaded: tokens=${tokenLabels.join(",")} agents=${agentLabels.join(",")}${note}`,
    );
    return { ok: true, tokenLabels, agentLabels, restartNeeded };
  }
}

/**
 * Effective orca timeout: what was requested, else the default or the time the command needs,
 * capped at the configured maximum.
 */
export function effectiveTimeout(
  timeout: TimeoutSettings,
  requestedS: number | null,
  neededS = 0,
): number {
  return Math.min(requestedS ?? Math.max(timeout.defaultS, neededS), timeout.maxS);
}
