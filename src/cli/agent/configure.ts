/** Commands that create the agent config and register the agent. */
import * as fs from "node:fs";
import * as os from "node:os";
import type { AgentSettings } from "../../application/agent/settings.ts";
import { TIMEOUT_MAX_S } from "../../domain/limits.ts";
import { loadAgentConfig, parseAgentConfig } from "../../infrastructure/config/agent-config.ts";
import { writePrivateJson } from "../../infrastructure/filesystem/private-json.ts";
import { tailscaleAddresses } from "../../infrastructure/network/tailscale.ts";
import { randomToken } from "../../shared/crypto.ts";
import { errorMessage } from "../../shared/failure.ts";
import { type Command, flagOption, stringOption } from "../command.ts";
import { agentConfigPath, fail } from "../io.ts";

const DEFAULT_ORCA_BIN = "/Applications/Orca.app/Contents/Resources/bin/orca";

export const initAgent: Command = {
  name: "init-agent",
  side: "agent",
  summary:
    "create the agent config (0600) with a generated agent token; --rotate replaces the token",
  options: { server: { type: "string" }, label: { type: "string" }, rotate: { type: "boolean" } },
  run(input) {
    const file = agentConfigPath(input);
    const rotate = flagOption(input, "rotate");
    const label = stringOption(input, "label");
    let document: Record<string, unknown>;
    if (rotate) {
      try {
        loadAgentConfig(file);
        document = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        return fail(errorMessage(error));
      }
      if (!label || label === document.label) {
        return fail("--rotate needs a new --label so both tokens can coexist during the switch");
      }
      document = { ...document, label, token: randomToken() };
    } else {
      if (fs.existsSync(file))
        return fail(`${file} already exists; use --rotate to replace the token`, 1);
      const server = stringOption(input, "server");
      if (!server)
        return fail(
          "usage: orca-worker init-agent --server ws://<server Tailscale IP>:47831/agent",
        );
      document = {
        server,
        label: label ?? defaultLabel(),
        token: randomToken(),
        orca_bin: Bun.which("orca") ?? DEFAULT_ORCA_BIN,
        repos: [],
        timeout_max_s: TIMEOUT_MAX_S,
        max_concurrent: 8,
      };
    }
    try {
      parseAgentConfig(document, file);
    } catch (error) {
      return fail(errorMessage(error));
    }
    writePrivateJson(file, document, { exclusive: !rotate });
    console.log(
      `${rotate ? "rotated the token in" : "created"} ${file} (0600, label ${document.label})`,
    );
    console.log("register it on the server without printing the token:");
    console.log(
      "  orca-worker agent-entry | ssh <user>@<server> '~/.local/bin/orca-worker add-agent'",
    );
    if (rotate) {
      console.log(
        "then restart the agent and run `orca-worker remove-agent <old label>` on the server",
      );
    } else {
      console.log("then add repos ({id, path, worktree_roots}) and run `orca-worker agent-check`");
    }
    return 0;
  },
};

export const agentEntry: Command = {
  name: "agent-entry",
  side: "agent",
  summary: "print this agent's entry for the server as JSON (pipe only: it contains the token)",
  options: { "allow-from": { type: "string" } },
  run(input) {
    if (process.stdout.isTTY) {
      return fail(
        "the entry contains the token and is not printed to a terminal; pipe it: " +
          "orca-worker agent-entry | ssh <server> '~/.local/bin/orca-worker add-agent'",
      );
    }
    let config: AgentSettings;
    try {
      config = loadAgentConfig(agentConfigPath(input));
    } catch (error) {
      return fail(errorMessage(error));
    }
    const given = stringOption(input, "allow-from");
    const allowFrom = given
      ? given
          .split(",")
          .map((address) => address.trim())
          .filter(Boolean)
      : [...(tailscaleAddresses() ?? [])].sort();
    if (allowFrom.length === 0) {
      return fail("cannot find this machine's Tailscale addresses; pass --allow-from <ip>[,<ip>]");
    }
    process.stdout.write(
      `${JSON.stringify({ label: config.label, token: config.token, allow_from: allowFrom })}\n`,
    );
    return 0;
  },
};

function defaultLabel(): string {
  const host = os.hostname().split(".")[0] ?? "";
  return host.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 32) || "agent";
}
