import type { RepoPolicy } from "../../domain/argv/repo-policy.ts";

export interface AgentSettings {
  /** File the settings came from. */
  readonly path: string;
  /** ws://<server address>:<port>/agent */
  readonly server: string;
  readonly label: string;
  readonly token: string;
  readonly orcaBin: string;
  /** The repo allowlist lives with the agent, where paths can be resolved. */
  readonly policy: RepoPolicy;
  readonly timeoutMaxS: number;
  readonly maxConcurrent: number;
  readonly auditPath: string;
  readonly allowlistHash: string;
}
