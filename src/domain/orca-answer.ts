/** Reading what orca prints with --json, for commands whose output has to be checked first. */
import { isRecord, parseJson } from "../shared/json.ts";
import { clip } from "../shared/text.ts";
import { ErrorCode } from "./errors.ts";
import type { RunReport } from "./job.ts";

export type OrcaAnswer =
  | { readonly ok: true; readonly result: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/**
 * orca's answer, or undefined when it does not look like one. Of an error only the code and the
 * message are kept: its `data` may name things of other repos.
 */
export function readAnswer(stdout: string): OrcaAnswer | undefined {
  const document = parseJson(stdout);
  if (!isRecord(document)) return undefined;
  const { ok, result, error } = document;
  if (ok === true && isRecord(result)) return { ok, result };
  if (ok !== false || !isRecord(error)) return undefined;
  const { code, message } = error;
  if (typeof code !== "string") return undefined;
  return { ok, error: { code: clip(code), message: clip(message ?? code, 500) } };
}

/** The report with `answer` in place of everything orca printed. */
export function replaceOutput(report: RunReport, answer: OrcaAnswer): RunReport {
  const { ok, exit, ms, error } = report;
  const stdout = JSON.stringify(answer);
  const replaced = { ok: ok && answer.ok, exit, stdout, stderr: "", ms, json_valid: true };
  return error === undefined ? replaced : { ...replaced, error };
}

/** The report without anything orca printed, because it could not be checked. */
export function withhold(report: RunReport): RunReport {
  const { exit, ms, error = ErrorCode.unexpectedOutput } = report;
  return { ok: false, exit, stdout: "", stderr: "", ms, error };
}
