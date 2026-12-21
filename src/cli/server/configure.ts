/** Commands that create or edit the server config. None of them prints a secret. */
import * as fs from "node:fs";
import {
  MAX_CREDENTIALS,
  MIN_PASSPHRASE_LENGTH,
  TIMEOUT_DEFAULT_S,
  TIMEOUT_MAX_S,
} from "../../domain/limits.ts";
import { DEFAULT_PORT } from "../../infrastructure/config/defaults.ts";
import {
  agentEntrySchema,
  loadServerConfig,
  parseServerConfig,
} from "../../infrastructure/config/server-config.ts";
import { writePrivateJson } from "../../infrastructure/filesystem/private-json.ts";
import { tailscaleAddresses } from "../../infrastructure/network/tailscale.ts";
import { hashPassphrase } from "../../infrastructure/security/argon2-passphrases.ts";
import { AdminClient } from "../../interfaces/admin/admin-client.ts";
import { randomToken } from "../../shared/crypto.ts";
import { errorMessage } from "../../shared/failure.ts";
import { isRecord } from "../../shared/json.ts";
import { type Command, type CommandInput, flagOption } from "../command.ts";
import { fail, promptSecret, readLine, serverConfigPath } from "../io.ts";

export const init: Command = {
  name: "init",
  side: "server",
  summary: "create a server config (0600) with a generated caller token",
  run(input) {
    const file = serverConfigPath(input);
    if (fs.existsSync(file)) return fail(`${file} already exists; not overwriting`, 1);
    const tailscale = [...(tailscaleAddresses() ?? [])]
      .filter((address) => address.includes("."))
      .sort();
    const document = {
      bind: ["127.0.0.1", ...tailscale.slice(0, 1)],
      port: DEFAULT_PORT,
      tokens: [{ label: "primary", token: randomToken() }],
      agents: [],
      dashboard: { passphrase_hash: "", session_ttl_s: 3600 },
      timeout: { default_s: TIMEOUT_DEFAULT_S, max_s: TIMEOUT_MAX_S },
    };
    writePrivateJson(file, document, { exclusive: true });
    console.log(`created ${file} (0600)`);
    console.log(
      `  bind ${document.bind.join(", ")}${tailscale.length > 0 ? "" : " (no Tailscale address found)"}`,
    );
    console.log("  the caller token (label primary) is only in the file; it is not printed");
    console.log("next: on the Orca machine run `orca-worker init-agent`, then");
    console.log("      `orca-worker agent-entry | ssh <server> orca-worker add-agent`,");
    console.log("      and set a dashboard passphrase with `orca-worker hash-passphrase --write`");
    return 0;
  },
};

export const addAgent: Command = {
  name: "add-agent",
  side: "server",
  summary: "register the agent entry read from stdin (pipe `agent-entry` into it)",
  async run(input) {
    let entry: unknown;
    try {
      entry = JSON.parse(await Bun.stdin.text());
    } catch {
      return fail("expected an agent entry on stdin (from `orca-worker agent-entry`)", 1);
    }
    const parsed = agentEntrySchema.safeParse(entry);
    if (!parsed.success || !isRecord(entry)) return fail("stdin is not a valid agent entry", 1);
    const { label } = parsed.data;
    return editServerConfig(input, (document) => {
      const agents = Array.isArray(document.agents) ? document.agents.filter(isRecord) : [];
      const replaced = agents.some((agent) => agent.label === label);
      const next = [...agents.filter((agent) => agent.label !== label), entry];
      if (next.length > MAX_CREDENTIALS) {
        throw new Error(`at most ${MAX_CREDENTIALS} agents; remove one first with remove-agent`);
      }
      document.agents = next;
      return `${replaced ? "replaced" : "added"} agent ${label} (from ${parsed.data.allow_from.join(", ")})`;
    });
  },
};

export const removeAgent: Command = {
  name: "remove-agent",
  side: "server",
  args: "<label>",
  summary: "revoke an agent token",
  run(input) {
    const label = input.args[0];
    if (!label) return fail("usage: orca-worker remove-agent <label>");
    return editServerConfig(input, (document) => {
      const agents = Array.isArray(document.agents) ? document.agents.filter(isRecord) : [];
      const kept = agents.filter((agent) => agent.label !== label);
      if (kept.length === agents.length) throw new Error(`no agent with label ${label}`);
      document.agents = kept;
      return `removed agent ${label}`;
    });
  },
};

export const hashPassphraseCommand: Command = {
  name: "hash-passphrase",
  side: "server",
  summary: "hash a dashboard passphrase (argon2id); --write stores it in the config",
  options: { write: { type: "boolean" }, stdin: { type: "boolean" } },
  async run(input) {
    let passphrase: string;
    if (flagOption(input, "stdin")) {
      passphrase = await readLine();
    } else {
      passphrase = await promptSecret("dashboard passphrase: ");
      if (passphrase !== (await promptSecret("again: "))) return fail("the passphrases differ", 1);
    }
    if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) {
      return fail(`the passphrase needs at least ${MIN_PASSPHRASE_LENGTH} characters`, 1);
    }
    const hash = await hashPassphrase(passphrase);
    if (!flagOption(input, "write")) {
      console.log(hash);
      return 0;
    }
    return editServerConfig(input, (document) => {
      const dashboard = isRecord(document.dashboard) ? document.dashboard : {};
      document.dashboard = { ...dashboard, passphrase_hash: hash };
      return "stored dashboard.passphrase_hash";
    });
  },
};

/** Edits the config file, validates the result, writes it 0600 and reloads a running server. */
async function editServerConfig(
  input: CommandInput,
  edit: (document: Record<string, unknown>) => string,
): Promise<number> {
  const file = serverConfigPath(input);
  let document: Record<string, unknown>;
  let summary: string;
  try {
    loadServerConfig(file);
    document = JSON.parse(fs.readFileSync(file, "utf8"));
    summary = edit(document);
    parseServerConfig(document, file);
  } catch (error) {
    return fail(errorMessage(error), 1);
  }
  writePrivateJson(file, document);
  console.log(summary);
  try {
    const result = await new AdminClient(loadServerConfig(file).adminSocket).reload();
    console.log(result.ok ? "applied to the running server" : `reload failed: ${result.error}`);
  } catch {
    console.log("no running server; the change applies on next start");
  }
  return 0;
}
