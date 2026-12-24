export type AuditEvent =
  | "run"
  | "rejected"
  | "pending"
  | "approve"
  | "denied"
  | "expired"
  | "granted"
  | "grant_ended"
  | "dropped"
  | "health"
  | "dashboard_login"
  | "error"
  | "agent_connect"
  | "agent_disconnect"
  | "agent_rejected"
  | "late_result";

export interface AuditEntry {
  readonly tokenLabel?: string;
  readonly approver?: string;
  readonly pending?: string;
  readonly argv?: readonly string[] | null;
  readonly httpStatus?: number;
  readonly exit?: number | null;
  readonly ms?: number;
  /** Only the first 200 characters are kept. */
  readonly stdout?: string;
  readonly error?: string;
  readonly detail?: string;
  readonly outcome?: string;
  readonly route?: string;
  readonly client?: string | null;
  /** Event-specific fields, written as given. */
  readonly extra?: Readonly<Record<string, string | number | boolean | null | undefined>>;
}

/** Records every call and approval event. Implementations must never store tokens. */
export interface AuditTrail {
  record(event: AuditEvent, entry?: AuditEntry): void;
}
