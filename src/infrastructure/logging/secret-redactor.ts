import type { Redactor } from "../../application/ports/redactor.ts";
import { TOKENS_IN_TEXT } from "../../domain/token.ts";

const MARK = "[REDACTED]";

/** Replaces everything shaped like a token and the given secrets, which are read on every call. */
export class SecretRedactor implements Redactor {
  constructor(private readonly secrets: () => Iterable<string> = () => []) {}

  redact(text: string): string {
    let result = text.replace(TOKENS_IN_TEXT, MARK);
    for (const secret of this.secrets()) {
      if (secret && result.includes(secret)) result = result.replaceAll(secret, MARK);
    }
    return result;
  }
}
