/**
 * Text from outside, such as names and prompts. The page's font holds only the syllables of its
 * own text, so anything beyond ASCII is set in the system font as a whole.
 */
export function Said({ children }: { children: string }) {
  return <span className={saidClass(children)}>{children}</span>;
}

export function saidClass(text: string): string | undefined {
  return /^[ -~]*$/.test(text) ? undefined : "said";
}
