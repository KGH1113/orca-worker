export const DEFAULT_PORT = 47831;

/** Ports owned by Orca itself (`orca serve`). */
export const RESERVED_PORTS: readonly number[] = [6768];

export const DEFAULT_SERVER_CONFIG_PATH = "~/.config/orca-worker/config.json";
export const DEFAULT_AGENT_CONFIG_PATH = "~/.config/orca-worker/agent.json";
export const DEFAULT_STATE_DIR = "~/.local/state/orca-worker";
