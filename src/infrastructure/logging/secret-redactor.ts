import type { Redactor } from "../../application/ports/redactor.ts";

/** Replaces known secrets. They are read on every call, so reloads and new sessions count. */
export class SecretRedactor implements Redactor {
  constructor(private readonly secrets: () => Iterable<string>) {}

  redact(text: string): string {
    let result = text;
    for (const secret of this.secrets()) {
      if (secret && result.includes(secret)) result = result.replaceAll(secret, "[REDACTED]");
    }
    return result;
  }
}
