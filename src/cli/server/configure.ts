/**
 * Commands that create or edit the server config. It holds hashes of tokens and passphrases; the
 * only secret in it is the address of the Discord webhook, if there is one.
 */
import * as fs from "node:fs";
import type { NotifySettings } from "../../application/server/settings.ts";
import {
  MAX_CREDENTIALS,
  MIN_PASSPHRASE_LENGTH,
  TIMEOUT_DEFAULT_S,
  TIMEOUT_MAX_S,
} from "../../domain/limits.ts";
import { createToken } from "../../domain/token.ts";
import { DEFAULT_PORT } from "../../infrastructure/config/defaults.ts";
import {
  agentEntrySchema,
  loadServerConfig,
  parseServerConfig,
} from "../../infrastructure/config/server-config.ts";
import { writePrivateJson } from "../../infrastructure/filesystem/private-json.ts";
import { LineLogger } from "../../infrastructure/logging/line-logger.ts";
import { SecretRedactor } from "../../infrastructure/logging/secret-redactor.ts";
import { tailscaleAddresses } from "../../infrastructure/network/tailscale.ts";
import {
  DiscordNotifier,
  webhookSecrets,
} from "../../infrastructure/notifications/discord-notifier.ts";
import { hashPassphrase } from "../../infrastructure/security/argon2-passphrases.ts";
import { AdminClient } from "../../interfaces/admin/admin-client.ts";
import { sha256Hex } from "../../shared/crypto.ts";
import { errorMessage } from "../../shared/failure.ts";
import { isRecord } from "../../shared/json.ts";
import { type Command, type CommandInput, flagOption, stringOption } from "../command.ts";
import { fail, promptSecret, readLine, serverConfigPath } from "../io.ts";

export const init: Command = {
  name: "init",
  side: "server",
  summary: "create a server config (0600)",
  run(input) {
    const file = serverConfigPath(input);
    if (fs.existsSync(file)) return fail(`${file} already exists; not overwriting`, 1);
    const tailscale = [...(tailscaleAddresses() ?? [])]
      .filter((address) => address.includes("."))
      .sort();
    const document = {
      bind: ["127.0.0.1", ...tailscale.slice(0, 1)],
      port: DEFAULT_PORT,
      tokens: [],
      agents: [],
      dashboard: { passphrase_hash: "", session_ttl_s: 3600 },
      timeout: { default_s: TIMEOUT_DEFAULT_S, max_s: TIMEOUT_MAX_S },
    };
    writePrivateJson(file, document, { exclusive: true });
    console.log(`created ${file} (0600)`);
    console.log(
      `  bind ${document.bind.join(", ")}${tailscale.length > 0 ? "" : " (no Tailscale address found)"}`,
    );
    console.log("next: set a dashboard passphrase with `orca-worker hash-passphrase --write`,");
    console.log("      give a caller access with `orca-worker issue-token <label>`,");
    console.log("      and on the Orca machine run `orca-worker init-agent`, then");
    console.log("      `orca-worker agent-entry | ssh <server> orca-worker add-agent`");
    return 0;
  },
};

export const issueToken: Command = {
  name: "issue-token",
  side: "server",
  args: "<label>",
  summary: "create a caller token: written to stdout once (pipe only), kept as a hash",
  async run(input) {
    const label = input.args[0];
    if (!label) return fail("usage: orca-worker issue-token <label>");
    if (process.stdout.isTTY) {
      return fail(
        "the token is not printed to a terminal; pipe it into a clipboard, a secret store or " +
          "an encryption tool, e.g. orca-worker issue-token <label> | age -r <key> -a > token.age",
      );
    }
    const token = createToken();
    const code = await editServerConfig(
      input,
      (document) => {
        const tokens = entriesOf(document.tokens);
        if (tokens.some((entry) => entry.label === label)) {
          throw new Error(`${label} already has a token; use another label or revoke-token first`);
        }
        if (tokens.length >= MAX_CREDENTIALS) {
          throw new Error(`at most ${MAX_CREDENTIALS} tokens; remove one first with revoke-token`);
        }
        document.tokens = [...tokens, { label, sha256: sha256Hex(token) }];
        return `issued a token for ${label}`;
      },
      console.error,
    );
    if (code === 0) process.stdout.write(token);
    return code;
  },
};

export const revokeToken: Command = {
  name: "revoke-token",
  side: "server",
  args: "<label>",
  summary: "revoke a caller token",
  run(input) {
    const label = input.args[0];
    if (!label) return fail("usage: orca-worker revoke-token <label>");
    return editServerConfig(input, (document) => {
      document.tokens = without(label, entriesOf(document.tokens));
      return `revoked the token of ${label}`;
    });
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
      const agents = entriesOf(document.agents);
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
      document.agents = without(label, entriesOf(document.agents));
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

export const setWebhook: Command = {
  name: "set-webhook",
  side: "server",
  summary: "announce approval requests through a Discord webhook (asks for its URL)",
  options: {
    stdin: { type: "boolean" },
    mention: { type: "string" },
    dashboard: { type: "string" },
  },
  async run(input) {
    if (input.args.length > 0) {
      return fail(
        "the URL is a secret and is not taken as an argument; run set-webhook without it",
      );
    }
    const url = await (flagOption(input, "stdin")
      ? readLine()
      : promptSecret("Discord webhook URL: "));
    return editServerConfig(input, (document) => {
      const previous = isRecord(document.notify) ? document.notify : {};
      const mention = stringOption(input, "mention");
      const dashboard = stringOption(input, "dashboard");
      document.notify = {
        ...previous,
        discord_webhook: url.trim(),
        ...(mention === undefined ? {} : { mention_user_id: mention }),
        ...(dashboard === undefined ? {} : { dashboard_url: dashboard }),
      };
      return "stored the webhook; try it with `orca-worker test-webhook`";
    });
  },
};

export const removeWebhook: Command = {
  name: "remove-webhook",
  side: "server",
  summary: "stop announcing approval requests",
  run: (input) =>
    editServerConfig(input, (document) => {
      if (document.notify === undefined) throw new Error("no webhook is configured");
      delete document.notify;
      return "removed the webhook";
    }),
};

export const testWebhook: Command = {
  name: "test-webhook",
  side: "server",
  summary: "send a test message through the configured webhook",
  async run(input) {
    let settings: NotifySettings | null;
    try {
      settings = loadServerConfig(serverConfigPath(input)).notify;
    } catch (error) {
      return fail(errorMessage(error));
    }
    if (!settings) return fail("no webhook is configured; add one with set-webhook", 1);
    const logger = new LineLogger(new SecretRedactor(() => webhookSecrets(settings)));
    const notifier = new DiscordNotifier({ settings: () => settings, now: Date.now, logger });
    if (!(await notifier.test(settings))) return fail("Discord did not take the message", 1);
    console.log("sent and edited a test message; check the channel");
    return 0;
  },
};

type Entry = Record<string, unknown>;

function entriesOf(list: unknown): Entry[] {
  return Array.isArray(list) ? list.filter(isRecord) : [];
}

function without(label: string, entries: readonly Entry[]): Entry[] {
  const kept = entries.filter((entry) => entry.label !== label);
  if (kept.length === entries.length) throw new Error(`nothing is registered as ${label}`);
  return kept;
}

/** Edits the config file, validates the result, writes it 0600 and reloads a running server. */
async function editServerConfig(
  input: CommandInput,
  edit: (document: Record<string, unknown>) => string,
  say: (line: string) => void = console.log,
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
  say(summary);
  try {
    const result = await new AdminClient(loadServerConfig(file).adminSocket).reload();
    say(result.ok ? "applied to the running server" : `reload failed: ${result.error}`);
  } catch {
    say("no running server; the change applies on next start");
  }
  return 0;
}
