import type { JobOutcome, JobRequest } from "../../domain/job.ts";

export interface AgentInfo {
  readonly label: string;
  readonly version: string;
  readonly build: string;
  readonly host: string;
  readonly allowlistHash: string | null;
  readonly connectedAt: string;
  readonly ip: string;
}

/** Sends jobs to the connected agent. Every job is attempted once; nothing is retried. */
export interface JobDispatcher {
  readonly connected: boolean;
  dispatch(request: JobRequest): Promise<JobOutcome>;
}

export interface AgentDirectory {
  /** The connected agent, or null. */
  readonly info: AgentInfo | null;
}
