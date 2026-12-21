import * as fs from "node:fs";
import * as path from "node:path";
import type { AuditEntry, AuditEvent, AuditTrail } from "../../application/ports/audit.ts";
import type { Redactor } from "../../application/ports/redactor.ts";
import { errorKind } from "../../shared/failure.ts";
import { timestamp } from "../../shared/time.ts";

/** Append-only JSON Lines audit log with mode 0600. One write(2) per line. */
export class JsonlAuditLog implements AuditTrail {
  private fd: number | null;

  constructor(
    readonly file: string,
    private readonly redactor: Redactor,
  ) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.fd = fs.openSync(file, "a", 0o600);
    fs.fchmodSync(this.fd, 0o600);
  }

  record(event: AuditEvent, entry: AuditEntry = {}): void {
    if (this.fd === null) return;
    const record = {
      ts: timestamp(),
      event,
      token_label: entry.tokenLabel,
      approver: entry.approver,
      pending: entry.pending,
      argv: entry.argv ?? null,
      http_status: entry.httpStatus,
      exit: entry.exit ?? null,
      ms: Math.trunc(entry.ms ?? 0),
      stdout_head: (entry.stdout ?? "").slice(0, 200),
      error: entry.error,
      detail: entry.detail,
      outcome: entry.outcome,
      route: entry.route,
      client: entry.client ?? undefined,
      ...entry.extra,
    };
    try {
      fs.writeSync(this.fd, `${this.redactor.redact(JSON.stringify(record))}\n`);
    } catch (error) {
      // A full disk must not turn into a failed request; report it and carry on.
      process.stderr.write(`orca-worker: audit write failed: ${errorKind(error)}\n`);
    }
  }

  close(): void {
    if (this.fd === null) return;
    fs.closeSync(this.fd);
    this.fd = null;
  }
}
