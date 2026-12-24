/** Running and checking the server. */

import type { ServerSettings } from "../../application/server/settings.ts";
import { ServerApp } from "../../bootstrap/server-app.ts";
import { COMMANDS_HASH } from "../../domain/argv/command-table.ts";
import { loadServerConfig } from "../../infrastructure/config/server-config.ts";
import { verifyBindAddresses } from "../../infrastructure/network/tailscale.ts";
import { errorMessage } from "../../shared/failure.ts";
import { BUILD, VERSION } from "../../shared/version.ts";
import type { Command } from "../command.ts";
import { fail, runUntilSignal, serverConfigPath } from "../io.ts";

export const serve: Command = {
  name: "serve",
  side: "server",
  summary: "run the HTTP server (/run, /health, /dashboard, /agent)",
  async run(input) {
    process.umask(0o077);
    let config: ServerSettings;
    try {
      config = loadServerConfig(serverConfigPath(input));
      if (config.verifyTailscale) verifyBindAddresses(config.bind);
    } catch (error) {
      return fail(`refusing to start: ${errorMessage(error)}`);
    }
    const server = await ServerApp.create(config);
    try {
      await server.start();
    } catch (error) {
      await server.stop();
      return fail(`refusing to start: ${errorMessage(error)}`);
    }
    const { logger } = server;
    logger.info(`orca-worker ${VERSION} (${BUILD}) listening on ${server.urls.join(", ")}`);
    logger.info(
      `config ${config.path}, audit ${config.auditPath}, admin socket ${config.adminSocket}`,
    );
    logger.info(
      `tokens=${callers(config.tokens)} agents=${labels(config.agents)} commands=${COMMANDS_HASH} ` +
        `dashboard=${config.dashboard.passphraseHash ? "on" : "off"} ` +
        `notices=${config.notify ? "on" : "off"}`,
    );
    if (config.tokens.length === 0) {
      logger.warn("no caller tokens; /run answers 401 until `issue-token` creates one");
    }
    if (config.agents.length === 0) {
      logger.warn("no agents configured; /run answers 503 until one connects");
    }
    return runUntilSignal({
      stop: async () => {
        logger.info("shutting down");
        await server.stop();
      },
      reload: () => server.reload(),
    });
  },
};

export const check: Command = {
  name: "check",
  side: "server",
  summary: "validate the config and print a summary without secrets",
  run(input) {
    let config: ServerSettings;
    try {
      config = loadServerConfig(serverConfigPath(input));
      if (config.verifyTailscale) verifyBindAddresses(config.bind);
    } catch (error) {
      return fail(errorMessage(error));
    }
    console.log(`config         ${config.path}`);
    console.log(`bind           ${config.bind.join(", ")} port ${config.port}`);
    console.log(
      `tokens         ${config.tokens.length > 0 ? callers(config.tokens) : "none (add one with `issue-token`)"}`,
    );
    console.log(
      `agents         ${config.agents.length > 0 ? "" : "none (add one with `agent-entry | add-agent`)"}`,
    );
    for (const agent of config.agents)
      console.log(`  ${agent.label} from ${agent.allowFrom.join(", ")}`);
    console.log(`commands       ${COMMANDS_HASH}`);
    console.log(`dashboard      ${config.dashboard.passphraseHash ? "on" : "off"}`);
    console.log(`notices        ${config.notify ? "on" : "off (add them with `set-webhook`)"}`);
    console.log(
      `relay          ${config.relay ? config.relay.url : "off (link one with `set-relay`)"}`,
    );
    console.log(`audit log      ${config.auditPath}`);
    console.log(`admin socket   ${config.adminSocket}`);
    return 0;
  },
};

function callers(tokens: ServerSettings["tokens"]): string {
  return tokens.map(({ label, access }) => `${label}(${access})`).join(",") || "-";
}

function labels(credentials: readonly { label: string }[]): string {
  return credentials.map((credential) => credential.label).join(",") || "-";
}
