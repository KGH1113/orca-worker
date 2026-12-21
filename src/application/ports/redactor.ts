/** Last line of defense: blanks out known secrets in text that is about to leave the process. */
export interface Redactor {
  redact(text: string): string;
}
