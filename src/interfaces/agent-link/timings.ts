export interface ProtocolTimings {
  /** How long the server waits for `hello` after the upgrade. */
  readonly helloTimeoutMs: number;
  /** How long the server waits for `started`/`result` before answering 503 and dropping the socket. */
  readonly ackTimeoutMs: number;
  /** The agent refuses jobs older than this (by the server's clock). */
  readonly acceptWindowMs: number;
  readonly maxClockSkewMs: number;
  /** Extra time after `timeout_s` before a started job counts as lost. */
  readonly resultGraceMs: number;
  readonly pingIntervalMs: number;
  /** The agent reconnects when it has heard nothing from the server for this long. */
  readonly silenceTimeoutMs: number;
  readonly reconnectBaseMs: number;
  readonly reconnectMaxMs: number;
  /** Delay after failures a human has to fix (credentials, clock). */
  readonly reconnectSlowMs: number;
  /** Delay after version mismatches (one side needs an update). */
  readonly reconnectMismatchMs: number;
}

export const DEFAULT_TIMINGS: ProtocolTimings = {
  helloTimeoutMs: 10_000,
  ackTimeoutMs: 10_000,
  acceptWindowMs: 6_000,
  maxClockSkewMs: 2_000,
  resultGraceMs: 15_000,
  pingIntervalMs: 15_000,
  silenceTimeoutMs: 45_000,
  reconnectBaseMs: 1_000,
  reconnectMaxMs: 30_000,
  reconnectSlowMs: 30_000,
  reconnectMismatchMs: 60_000,
};
