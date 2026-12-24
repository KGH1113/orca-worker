import type { RunReport } from "../job.ts";
import { readAnswer, replaceOutput, withhold } from "../orca-answer.ts";
import type { Target } from "./validate-argv.ts";

export type WaitAnswer =
  /** Orca followed the message to this agent, whose repo still has to be checked. */
  | { readonly agent: Target; readonly report?: undefined }
  /** Orca named no agent. The report says no more than that. */
  | { readonly agent?: undefined; readonly report: RunReport };

/**
 * Whose message an `agent wait` was about. A request id does not tell which repo it belongs to
 * and orca has no way to look one up, but its answer names the agent that took the message.
 * Waiting changes nothing, so orca may wait first; the answer stays here until that agent turns
 * out to be in an allowed repo.
 */
export function readWait(report: RunReport): WaitAnswer {
  const answer = readAnswer(report.stdout);
  if (!answer) return { report: withhold(report) };
  if (!answer.ok) return { report: replaceOutput(report, answer) };
  const { orcaSessionId, requestId, status, reason } = answer.result;
  if (typeof orcaSessionId === "string") {
    return { agent: { kind: "agent", flag: "--request-id", id: orcaSessionId } };
  }
  // No usable record of the message, or no chat took it. Orca's own words stay here, because
  // nothing says which repo they are about.
  if (status !== "unproven" && status !== "refused") return { report: withhold(report) };
  return { report: replaceOutput(report, { ok: true, result: { requestId, status, reason } }) };
}
