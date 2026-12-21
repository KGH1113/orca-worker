import type { AgentInfo } from "../../application/ports/agent-link.ts";
import type {
  ApprovalResult,
  DenyResult,
  PendingView,
} from "../../application/server/approval-service.ts";
import type { ReloadResult } from "../../application/server/settings.ts";

export interface AdminStatus {
  readonly version: string;
  readonly build: string;
  readonly protocol: number;
  readonly listening: readonly string[];
  readonly pending: number;
  readonly agent: AgentInfo | null;
}

/** Admin API routes and their response types, shared by the socket and its client. */
export interface AdminApi {
  "GET /status": AdminStatus;
  "GET /pending": readonly PendingView[];
  "POST /reload": ReloadResult;
  "POST /approve": ApprovalResult;
  "POST /deny": DenyResult;
}
