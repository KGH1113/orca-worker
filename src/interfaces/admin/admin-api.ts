import type { AgentInfo } from "../../application/ports/agent-link.ts";
import type {
  ApprovalResult,
  DenyResult,
  PendingView,
} from "../../application/server/approval-service.ts";
import type { GrantView } from "../../application/server/consent.ts";
import type { ReloadResult } from "../../application/server/settings.ts";
import type { Access } from "../../domain/access.ts";

export interface AdminStatus {
  readonly version: string;
  readonly build: string;
  readonly protocol: number;
  readonly listening: readonly string[];
  readonly pending: number;
  /** The caller tokens in force and what each may do without asking. */
  readonly tokens: readonly { readonly label: string; readonly access: Access }[];
  readonly agent: AgentInfo | null;
}

/** Admin API routes and their response types, shared by the socket and its client. */
export interface AdminApi {
  "GET /status": AdminStatus;
  "GET /pending": readonly PendingView[];
  "GET /grants": readonly GrantView[];
  "POST /reload": ReloadResult;
  "POST /approve": ApprovalResult;
  "POST /deny": DenyResult;
  "POST /end-grant": { readonly ended: boolean };
}
