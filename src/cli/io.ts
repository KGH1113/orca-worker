import {
  DEFAULT_AGENT_CONFIG_PATH,
  DEFAULT_SERVER_CONFIG_PATH,
} from "../infrastructure/config/defaults.ts";
import { resolveUserPath } from "../infrastructure/filesystem/user-path.ts";
import { type CommandInput, stringOption } from "./command.ts";

/** Prints an error and returns the exit code (2: usage or configuration, 1: operation failed). */
export function fail(message: string, code = 2): number {
  process.stderr.write(`orca-worker: ${message}\n`);
  return code;
}

export function serverConfigPath(input: CommandInput): string {
  return resolveUserPath(
    stringOption(input, "config") ?? process.env.ORCA_WORKER_CONFIG ?? DEFAULT_SERVER_CONFIG_PATH,
  );
}

export function agentConfigPath(input: CommandInput): string {
  return resolveUserPath(
    stringOption(input, "config") ??
      process.env.ORCA_WORKER_AGENT_CONFIG ??
      DEFAULT_AGENT_CONFIG_PATH,
  );
}

/** One line from stdin, without the newline. */
export async function readLine(): Promise<string> {
  const reader = Bun.stdin.stream().getReader();
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const newline = value.indexOf(10);
      chunks.push(newline >= 0 ? value.subarray(0, newline) : value);
      if (newline >= 0) break;
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks)).replace(/\r$/, "");
}

/** Reads a secret from the terminal with echo turned off. */
export async function promptSecret(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  const tty = process.stdin.isTTY;
  if (tty) Bun.spawnSync(["stty", "-echo"], { stdin: "inherit" });
  try {
    return await readLine();
  } finally {
    if (tty) {
      Bun.spawnSync(["stty", "echo"], { stdin: "inherit" });
      process.stderr.write("\n");
    }
  }
}

/** Keeps a long-running command alive until SIGINT/SIGTERM; SIGHUP triggers `reload`. */
export function runUntilSignal(handlers: {
  stop: () => Promise<void>;
  reload: () => void;
}): Promise<number> {
  return new Promise((resolve) => {
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await handlers.stop();
      resolve(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    process.on("SIGHUP", handlers.reload);
  });
}
