import type { Redactor } from "../../application/ports/redactor.ts";
import { TOKENS_IN_TEXT } from "../../domain/token.ts";

const MARK = "[REDACTED]";
/** Whoever has such a URL can write to a channel, so none is kept, not even one we do not use. */
const WEBHOOKS_IN_TEXT =
  /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+/gi;

/**
 * Replaces everything shaped like a token or a Discord webhook, and the given secrets, which are
 * read on every call.
 */
export class SecretRedactor implements Redactor {
  constructor(private readonly secrets: () => Iterable<string> = () => []) {}

  redact(text: string): string {
    return this.redactOwn(text.replace(TOKENS_IN_TEXT, MARK).replace(WEBHOOKS_IN_TEXT, MARK));
  }

  redactOwn(text: string): string {
    let result = text;
    for (const secret of this.secrets()) {
      if (secret && result.includes(secret)) result = result.replaceAll(secret, MARK);
    }
    return result;
  }
}
