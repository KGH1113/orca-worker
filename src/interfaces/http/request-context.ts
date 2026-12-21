import type { AgentSocketData } from "../agent-link/agent-socket.ts";

/** One HTTP request as route handlers see it. */
export interface RequestContext {
  readonly request: Request;
  readonly url: URL;
  /** The matched route, or "(unknown)" so arbitrary paths never reach the logs. */
  readonly route: string;
  readonly client: string | null;
  readonly startedAt: number;
  /** Lifts the idle timeout for responses that take long to produce. */
  keepOpen(): void;
  /** Turns the request into an agent WebSocket. False when it is not a valid upgrade. */
  upgrade(data: AgentSocketData): boolean;
}
