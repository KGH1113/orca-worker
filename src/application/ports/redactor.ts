/** Last line of defense: blanks out known secrets in text that is about to leave the process. */
export interface Redactor {
  redact(text: string): string;
  /** Hides only the secrets of this server, for text a person has to judge. */
  redactOwn(text: string): string;
}
