/** Shortens untrusted text before it is placed in a message. */
export function clip(text: unknown, limit = 64): string {
  const value = String(text);
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

export function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
