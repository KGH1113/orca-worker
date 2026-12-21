import type { AgentDirectory } from "../../application/ports/agent-link.ts";
import type { Redactor } from "../../application/ports/redactor.ts";
import type { ActivityFeed } from "../../application/server/activity-feed.ts";
import type { ApprovalDesk } from "../../application/server/approval-service.ts";
import type { Snapshot } from "./contract.ts";

interface SnapshotDeps {
  readonly approvals: Pick<ApprovalDesk, "list">;
  readonly agents: AgentDirectory;
  readonly activity: Pick<ActivityFeed, "recent">;
  readonly redactor: Redactor;
}

/** The current dashboard state as redacted JSON. */
export function snapshotJson({ approvals, agents, activity, redactor }: SnapshotDeps): string {
  const { info } = agents;
  const snapshot: Snapshot = {
    pending: approvals.list(),
    agent: info && {
      label: info.label,
      host: info.host,
      version: info.version,
      connectedAt: info.connectedAt,
    },
    activity: activity.recent(),
  };
  return redactor.redact(JSON.stringify(snapshot));
}
