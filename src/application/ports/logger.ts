/** Operational log. Messages must not contain request bodies or tokens. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
}
