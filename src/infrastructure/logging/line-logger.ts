import type { Logger } from "../../application/ports/logger.ts";
import type { Redactor } from "../../application/ports/redactor.ts";
import { timestamp } from "../../shared/time.ts";

export type LogSink = (line: string) => void;

const stderr: LogSink = (line) => {
  process.stderr.write(line);
};

/** Timestamped, redacted log lines. */
export class LineLogger implements Logger {
  constructor(
    private readonly redactor: Redactor,
    private readonly sink: LogSink = stderr,
  ) {}

  info(message: string): void {
    this.emit(message);
  }

  warn(message: string): void {
    this.emit(`warning: ${message}`);
  }

  private emit(message: string): void {
    try {
      this.sink(this.redactor.redact(`${timestamp()} ${message}\n`));
    } catch {
      // Logging must never take the process down.
    }
  }
}
