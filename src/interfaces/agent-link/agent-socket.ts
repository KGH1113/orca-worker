/** Per-connection data: which agent credential it used and where it came from. */
export interface AgentSocketData {
  readonly label: string;
  readonly digest: Buffer;
  readonly ip: string;
  ready: boolean;
  helloTimer?: ReturnType<typeof setTimeout>;
}

export type AgentSocket = Bun.ServerWebSocket<AgentSocketData>;

export function closeQuietly(socket: AgentSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed.
  }
}

/** False when the frame certainly did not leave. */
export function sendQuietly(socket: AgentSocket, data: string): boolean {
  try {
    return socket.send(data) !== 0;
  } catch {
    return false;
  }
}
