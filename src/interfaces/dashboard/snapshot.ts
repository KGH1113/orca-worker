import type { AgentDirectory } from "../../application/ports/agent-link.ts";
import type { Redactor } from "../../application/ports/redactor.ts";
import type { ActivityFeed } from "../../application/server/activity-feed.ts";
import type { ApprovalDesk } from "../../application/server/approval-service.ts";
import type { GrantDesk } from "../../application/server/consent.ts";
import type { Snapshot } from "./contract.ts";

interface SnapshotDeps {
  readonly approvals: Pick<ApprovalDesk, "list">;
  readonly grants: Pick<GrantDesk, "list">;
  readonly agents: AgentDirectory;
  readonly activity: Pick<ActivityFeed, "recent">;
  readonly redactor: Redactor;
}

/** The current dashboard state as redacted JSON. */
export function snapshotJson(deps: SnapshotDeps): string {
  const { approvals, grants, activity, redactor } = deps;
  const { info } = deps.agents;
  const rest: Omit<Snapshot, "pending"> = {
    grants: grants.list(),
    agent: info && {
      label: info.label,
      host: info.host,
      version: info.version,
      connectedAt: info.connectedAt,
    },
    activity: activity.recent(),
  };
  // A hidden address in a request would hide from the person where something is sent.
  const pending: Snapshot["pending"] = approvals.list();
  return `{"pending":${redactor.redactOwn(JSON.stringify(pending))},${redactor.redact(JSON.stringify(rest)).slice(1)}`;
}
