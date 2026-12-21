/** Commands that talk to the running server through its admin socket. */
import type { ApprovalResult } from "../../application/server/approval-service.ts";
import { type Command, flagOption } from "../command.ts";
import { fail } from "../io.ts";
import { withAdmin } from "./admin.ts";

export const approve: Command = {
  name: "approve",
  side: "server",
  args: "<id>",
  summary: "run a pending `worktree rm` (once)",
  async run(input) {
    const id = input.args[0];
    if (!id) return fail("usage: orca-worker approve <id>");
    return withAdmin(input, async (admin) => reportApproval(await admin.approve(id)));
  },
};

export const deny: Command = {
  name: "deny",
  side: "server",
  args: "<id>",
  summary: "discard a pending request without running it",
  async run(input) {
    const id = input.args[0];
    if (!id) return fail("usage: orca-worker deny <id>");
    return withAdmin(input, async (admin) => {
      const result = await admin.deny(id);
      if (result.status === "not_found") return fail(`${id}: not found or expired`, 1);
      console.log(`denied ${result.id} (nothing ran)`);
      return 0;
    });
  },
};

export const pending: Command = {
  name: "pending",
  side: "server",
  summary: "list pending approvals",
  run: (input) =>
    withAdmin(input, async (admin) => {
      const items = await admin.pending();
      if (items.length === 0) console.log("no pending approvals");
      for (const item of items) {
        const left = String(item.expiresIn).padStart(3);
        console.log(
          `${item.id}  ${left}s left  by ${item.requestedBy}  ${JSON.stringify(item.argv)}`,
        );
      }
      return 0;
    }),
};

export const status: Command = {
  name: "status",
  side: "server",
  summary: "show the running server and agent connection",
  options: { json: { type: "boolean" } },
  run: (input) =>
    withAdmin(input, async (admin) => {
      const state = await admin.status();
      if (flagOption(input, "json")) {
        console.log(JSON.stringify(state));
        return 0;
      }
      console.log(
        `orca-worker ${state.version} (build ${state.build}, protocol ${state.protocol})`,
      );
      console.log(`listening  ${state.listening.join(", ")}`);
      console.log(`pending    ${state.pending}`);
      const { agent } = state;
      console.log(
        agent
          ? `agent      ${agent.label} on ${agent.host} (${agent.ip}) since ${agent.connectedAt}, v${agent.version}`
          : "agent      disconnected",
      );
      return 0;
    }),
};

export const reload: Command = {
  name: "reload",
  side: "server",
  summary: "re-read the config in the running server (same as SIGHUP)",
  run: (input) =>
    withAdmin(input, async (admin) => {
      const result = await admin.reload();
      if (!result.ok) return fail(`reload failed, previous config kept: ${result.error}`, 1);
      console.log(
        `reloaded: tokens ${result.tokenLabels.join(", ")}; agents ${result.agentLabels.join(", ")}`,
      );
      if (result.restartNeeded.length > 0)
        console.log(`restart to apply: ${result.restartNeeded.join(", ")}`);
      return 0;
    }),
};

function reportApproval(result: ApprovalResult): number {
  switch (result.status) {
    case "executed": {
      const { body } = result;
      console.log(`approved ${result.id}`);
      console.log(`argv  ${JSON.stringify(result.argv)}`);
      console.log(
        `exit  ${body.exit} (${body.ms} ms)${body.error ? `  error: ${body.error}` : ""}`,
      );
      if (body.stdout) console.log(`--- stdout ---\n${body.stdout.trimEnd()}`);
      if (body.stderr) console.log(`--- stderr ---\n${body.stderr.trimEnd()}`);
      return body.ok ? 0 : 1;
    }
    case "unknown":
      return fail(
        `${result.id}: no result from the agent; it may have run, check \`worktree list\``,
        1,
      );
    case "not_executed":
      if (result.kept) {
        return fail(
          `${result.id}: the agent is not connected; nothing ran and the request is still pending`,
          1,
        );
      }
      return fail(
        `${result.id}: ${result.error}${result.detail ? ` (${result.detail})` : ""}; nothing ran`,
        1,
      );
  }
}
