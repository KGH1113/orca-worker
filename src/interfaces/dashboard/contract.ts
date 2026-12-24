/** JSON contract between the dashboard API and the React front end. Types only. */
import type { Activity } from "../../application/server/activity-feed.ts";
import type {
  ApprovalResult,
  DenyResult,
  PendingView,
} from "../../application/server/approval-service.ts";
import type { GrantView } from "../../application/server/consent.ts";
import type { GrantLength } from "../../domain/access.ts";
import type { Hold } from "../../domain/exposure.ts";

export type { Activity, ApprovalResult, DenyResult, GrantLength, GrantView, Hold, PendingView };

export const DASHBOARD_PATH = "/dashboard";
export const DASHBOARD_API = `${DASHBOARD_PATH}/api`;
export const CSRF_HEADER = "x-csrf-token";
/** Id of the element holding the BootState that comes with the page. */
export const BOOT_ELEMENT = "boot";

/** Everything the dashboard shows. Sent with the page and again on every change. */
export interface Snapshot {
  readonly pending: readonly PendingView[];
  /** Tokens that may act without asking for now. */
  readonly grants: readonly GrantView[];
  readonly agent: {
    readonly label: string;
    readonly host: string;
    readonly version: string;
    readonly connectedAt: string;
  } | null;
  readonly activity: readonly Activity[];
}

export type BootState =
  /** No passphrase is configured on the server. */
  | { readonly status: "disabled" }
  | { readonly status: "signed_out" }
  | { readonly status: "signed_in"; readonly csrf: string; readonly snapshot: Snapshot };

export interface ApiError {
  readonly ok: false;
  readonly error: string;
  readonly retry_after?: number;
}
