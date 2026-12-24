import { parseArgs } from "node:util";
import {
  DEFAULT_AGENT_CONFIG_PATH,
  DEFAULT_SERVER_CONFIG_PATH,
} from "../infrastructure/config/defaults.ts";
import { PROTOCOL_VERSION } from "../interfaces/agent-link/protocol.ts";
import { errorMessage } from "../shared/failure.ts";
import { BUILD, MIN_BUN_VERSION, VERSION } from "../shared/version.ts";
import { agentEntry, initAgent } from "./agent/configure.ts";
import { agent, agentCheck } from "./agent/lifecycle.ts";
import type { Command, Side } from "./command.ts";
import { fail } from "./io.ts";
import { approve, deny, endGrant, grants, pending, reload, status } from "./server/approvals.ts";
import {
  addAgent,
  hashPassphraseCommand,
  init,
  issueToken,
  removeAgent,
  removeRelay,
  removeWebhook,
  revokeToken,
  setAccess,
  setRelay,
  setWebhook,
  testWebhook,
} from "./server/configure.ts";
import { check, serve } from "./server/lifecycle.ts";

const COMMANDS: readonly Command[] = [
  serve,
  approve,
  deny,
  pending,
  grants,
  endGrant,
  status,
  reload,
  check,
  init,
  issueToken,
  setAccess,
  revokeToken,
  addAgent,
  removeAgent,
  hashPassphraseCommand,
  setWebhook,
  testWebhook,
  removeWebhook,
  setRelay,
  removeRelay,
  agent,
  agentCheck,
  initAgent,
  agentEntry,
];

export async function runCli(argv: readonly string[]): Promise<number> {
  if (Bun.semver.order(Bun.version, MIN_BUN_VERSION) < 0) {
    return fail(`Bun ${MIN_BUN_VERSION} or newer is required (found ${Bun.version})`);
  }
  const [name, ...rest] = argv;
  if (name === "--version" || name === "version") {
    console.log(
      `orca-worker ${VERSION} build ${BUILD} protocol ${PROTOCOL_VERSION} bun ${Bun.version}`,
    );
    return 0;
  }
  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (!command) {
    console.log(usage());
    return name === undefined || name === "help" || name === "--help" || name === "-h" ? 0 : 2;
  }
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...rest],
      options: { config: { type: "string" }, ...command.options },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    return fail(`${command.name}: ${errorMessage(error)}`);
  }
  return command.run({ args: parsed.positionals, options: parsed.values });
}

function usage(): string {
  const width = Math.max(
    ...COMMANDS.map((command) => `${command.name} ${command.args ?? ""}`.length),
  );
  const section = (side: Side) =>
    COMMANDS.filter((command) => command.side === side)
      .map(
        (command) =>
          `  ${`${command.name} ${command.args ?? ""}`.padEnd(width)}  ${command.summary}`,
      )
      .join("\n");
  return [
    `orca-worker ${VERSION}: caller → server → agent → orca`,
    "",
    "server",
    section("server"),
    "",
    "agent",
    section("agent"),
    "",
    "options",
    `  --config <path>  server config (default $ORCA_WORKER_CONFIG or ${DEFAULT_SERVER_CONFIG_PATH})`,
    `                   agent config (default $ORCA_WORKER_AGENT_CONFIG or ${DEFAULT_AGENT_CONFIG_PATH})`,
    "  --version, --help",
  ].join("\n");
}
