/** Running and checking the agent. */
import * as fs from "node:fs";
import type { AgentSettings } from "../../application/agent/settings.ts";
import { AgentApp } from "../../bootstrap/agent-app.ts";
import { COMMANDS_HASH } from "../../domain/argv/command-table.ts";
import { loadAgentConfig } from "../../infrastructure/config/agent-config.ts";
import { isExecutable } from "../../infrastructure/filesystem/user-path.ts";
import { OrcaProcess } from "../../infrastructure/orca/orca-process.ts";
import { errorMessage } from "../../shared/failure.ts";
import { BUILD, VERSION } from "../../shared/version.ts";
import type { Command } from "../command.ts";
import { agentConfigPath, fail, runUntilSignal } from "../io.ts";

export const agent: Command = {
  name: "agent",
  side: "agent",
  summary: "connect to the server and run the jobs it sends (opens no port)",
  run(input) {
    process.umask(0o077);
    const file = agentConfigPath(input);
    let config: AgentSettings;
    try {
      config = loadAgentConfig(file);
    } catch (error) {
      return fail(`refusing to start: ${errorMessage(error)}`);
    }
    const instance = new AgentApp(config);
    const { logger } = instance;
    logger.info(`orca-worker agent ${VERSION} (${BUILD}) → ${config.server} as ${config.label}`);
    logger.info(`repos=${config.policy.repos.size} allowlist=${config.allowlistHash}`);
    if (!new OrcaProcess(config.orcaBin).listRepos()) {
      logger.warn(`\`${config.orcaBin} repo list\` failed; is Orca running?`);
    }
    instance.start();
    return runUntilSignal({
      stop: async () => {
        logger.info("shutting down");
        await instance.stop();
      },
      reload: () => {
        try {
          instance.reload(loadAgentConfig(file));
        } catch (error) {
          logger.warn(`reload failed, previous config kept: ${errorMessage(error)}`);
        }
      },
    });
  },
};

export const agentCheck: Command = {
  name: "agent-check",
  side: "agent",
  summary: "validate the agent config and compare repos with `orca repo list`",
  run(input) {
    let config: AgentSettings;
    try {
      config = loadAgentConfig(agentConfigPath(input));
    } catch (error) {
      return fail(errorMessage(error));
    }
    const runner = new OrcaProcess(config.orcaBin);
    const executable = runner.resolve();
    const found = executable !== null && isExecutable(executable);
    const registered = runner.listRepos();
    let problems = found ? 0 : 1;

    console.log(`config         ${config.path}`);
    console.log(`server         ${config.server}`);
    console.log(`label          ${config.label}`);
    console.log(`orca           ${config.orcaBin}${found ? "" : "  (not found)"}`);
    console.log(`repos          ${config.policy.repos.size}`);
    if (!registered) console.log("  (could not run `orca repo list`; is Orca running?)");
    for (const repo of [...config.policy.repos.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      let state = "";
      if (registered && !registered.has(repo.id))
        state = "  ✗ unknown to Orca (use the id from `orca repo list --json`)";
      else if (registered && registered.get(repo.id) !== repo.path)
        state = `  ✗ Orca has it at ${registered.get(repo.id)}`;
      if (state) problems += 1;
      console.log(`  ${repo.id}  ${repo.path}${state || (registered ? "  ok" : "")}`);
      for (const root of repo.roots.slice(1)) {
        console.log(
          `    worktrees under ${root}${fs.existsSync(root) ? "" : " (not created yet)"}`,
        );
      }
    }
    console.log(`allowlist      ${config.allowlistHash}`);
    console.log(`commands       ${COMMANDS_HASH}`);
    console.log(`audit log      ${config.auditPath}`);
    return problems > 0 ? 1 : 0;
  },
};
