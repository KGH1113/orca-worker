import type { Approver, PendingApproval } from "../../domain/approval.ts";

/** How a request that waited for a person ended. */
export type ApprovalEnding =
  /** A person approved it: orca did it, failed, or nobody knows because the connection dropped. */
  | {
      readonly kind: "done" | "failed" | "unclear";
      readonly approver: Approver;
      /** Whether the token may go on without asking, when the person wanted that. */
      readonly granted?: boolean;
    }
  /** A person approved it, but it was not allowed any more. Nothing ran. */
  | { readonly kind: "refused"; readonly approver: Approver }
  | { readonly kind: "denied"; readonly approver: Approver }
  | { readonly kind: "expired" }
  /** The server stopped while it was waiting. */
  | { readonly kind: "dropped" };

/**
 * Tells a person about requests that wait for them. It only informs: nothing can be approved
 * through it. Both calls return at once, and whatever goes wrong stays inside.
 */
export interface ApprovalNotifier {
  waiting(item: PendingApproval): void;
  ended(item: PendingApproval, ending: ApprovalEnding): void;
}
