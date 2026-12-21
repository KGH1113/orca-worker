import { ErrorCode, RejectedError } from "../errors.ts";
import { REJECTED_FLAGS } from "./command-table.ts";

export function notAllowed(detail: string): RejectedError {
  return new RejectedError(ErrorCode.argumentNotAllowed, detail);
}

export function splitFlag(token: string): [name: string, inline: string | undefined] {
  const eq = token.indexOf("=");
  return eq < 0 ? [token, undefined] : [token.slice(0, eq), token.slice(eq + 1)];
}

export function isRejectedFlag(token: string): boolean {
  const lower = token.toLowerCase();
  return REJECTED_FLAGS.some(
    (flag) => lower === flag || (flag.startsWith("--") && lower.startsWith(`${flag}=`)),
  );
}
