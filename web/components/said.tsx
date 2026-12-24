import { reveal } from "../lib/hidden.ts";

/** A string with what cannot be seen in it written out. */
export function Revealed({ children }: { children: string }) {
  return reveal(children).map((piece, i) =>
    typeof piece === "string" ? (
      piece
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: a text never changes in place.
      <span key={i} className="unseen" title="보이지 않는 문자">
        {piece.code}
      </span>
    ),
  );
}

/**
 * Text from outside, such as names and prompts. The page's font holds only the syllables of its
 * own text, so anything beyond ASCII is set in the system font as a whole.
 */
export function Said({ children }: { children: string }) {
  return (
    <span className={saidClass(children)}>
      <Revealed>{children}</Revealed>
    </span>
  );
}

export function saidClass(text: string): string | undefined {
  return /^[ -~]*$/.test(text) ? undefined : "said";
}
