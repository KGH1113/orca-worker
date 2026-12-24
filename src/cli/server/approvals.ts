/** Commands that talk to the running server through its admin socket. */
import type { ApprovalResult, PendingView } from "../../application/server/approval-service.ts";
import type { GrantView } from "../../application/server/consent.ts";
import { revealed } from "../../shared/reveal.ts";
import { type Command, flagOption } from "../command.ts";
import { fail } from "../io.ts";
import { withAdmin } from "./admin.ts";

export const approve: Command = {
  name: "approve",
  side: "server",
  args: "<id> [--grant]",
  summary: "run a pending request (once); --grant: let that token go on without asking",
  options: { grant: { type: "boolean" } },
  async run(input) {
    const id = input.args[0];
    if (!id) return fail("usage: orca-worker approve <id> [--grant]");
    const wanted = flagOption(input, "grant");
    if (wanted && id.startsWith("rm-")) {
      return fail(
        `${id}: --grant does not apply to \`worktree rm\`, every removal is approved on its own; ` +
          "nothing was approved, run approve without --grant",
      );
    }
    return withAdmin(input, async (admin) => {
      const item = wanted ? (await admin.pending()).find((one) => one.id === id) : undefined;
      if (item) for (const line of cautions(item)) console.log(line);
      const result = await admin.approve(id, wanted);
      const code = reportApproval(result);
      if (item) {
        const { requestedBy } = item;
        const granted = "granted" in result && result.granted;
        const grant = granted && (await admin.grants()).find(({ label }) => label === requestedBy);
        console.log(grant ? describeGrant(grant) : `no grant was given to ${requestedBy}`);
      }
      return code;
    });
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
          `${item.id}  ${left}s left  by ${item.requestedBy}  ${item.place ?? "?"}  ${revealed(JSON.stringify(item.argv))}`,
        );
        for (const line of cautions(item)) console.log(`         ${line}`);
      }
      return 0;
    }),
};

export const grants: Command = {
  name: "grants",
  side: "server",
  summary: "list the tokens that may act without asking for now",
  run: (input) =>
    withAdmin(input, async (admin) => {
      const running = await admin.grants();
      if (running.length === 0) console.log("no grants");
      for (const grant of running) console.log(describeGrant(grant));
      return 0;
    }),
};

export const endGrant: Command = {
  name: "end-grant",
  side: "server",
  args: "<label>",
  summary: "take back a grant before its time is over",
  async run(input) {
    const label = input.args[0];
    if (!label) return fail("usage: orca-worker end-grant <label>");
    return withAdmin(input, async (admin) => {
      const { ended } = await admin.endGrant(label);
      if (!ended) return fail(`${label}: no running grant`, 1);
      console.log(`ended the grant of ${label}`);
      return 0;
    });
  },
};

export const status: Command = {
  name: "status",
  side: "server",
  summary: "show the running server and agent connection",
  options: { json: { type: "boolean" } },
  run: (input) =>
    withAdmin(input, async (admin) => {
      const state = await admin.status();
      const running = await admin.grants();
      if (flagOption(input, "json")) {
        console.log(JSON.stringify({ ...state, grants: running }));
        return 0;
      }
      console.log(
        `orca-worker ${state.version} (build ${state.build}, protocol ${state.protocol})`,
      );
      console.log(`listening  ${state.listening.join(", ")}`);
      console.log(`pending    ${state.pending}`);
      for (const [index, { label, access }] of state.tokens.entries()) {
        const grant = running.find((candidate) => candidate.label === label);
        const note = grant ? `, acts without asking for ${duration(grant.expiresIn)}` : "";
        console.log(`${(index === 0 ? "tokens" : "").padEnd(11)}${label} (${access})${note}`);
      }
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

/** What the dashboard says on the card: the request may be a stranger's idea. */
function cautions({ createdAt, read }: PendingView): string[] {
  if (!read) return ["caution: nobody can tell whether it had read text from others"];
  if (read.hold === "stopped") return ["caution: somebody has stopped it for now"];
  if (read.hold) return ["caution: it is working on text from others right now"];
  if (!read.at) return [];
  const seconds = Math.max(0, (Date.parse(createdAt) - Date.parse(read.at)) / 1000);
  return [`caution: it had read text from others ${duration(seconds)} before`];
}

function duration(seconds: number): string {
  return seconds > 5400 ? `${Math.round(seconds / 3600)} h` : `${Math.ceil(seconds / 60)} min`;
}

function describeGrant(grant: GrantView): string {
  const { label, givenBy } = grant;
  return `${label}  may act without asking for ${duration(grant.expiresIn)}  (allowed from ${givenBy})`;
}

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
        return fail(`${result.id}: ${result.error}; nothing ran, the request is still pending`, 1);
      }
      return fail(
        `${result.id}: ${result.error}${result.detail ? ` (${result.detail})` : ""}; nothing ran`,
        1,
      );
  }
}
