/**
 * Text a person approves has to look like what the computer reads. Characters that show nothing,
 * or that change the direction of what follows, are written out as their code point.
 */

/** A string to show as it is, or the code point of a character that would not be seen. */
export type Piece = string | { readonly code: string };

/** Everything without a shape of its own. Line breaks and tabs do their job in plain sight. */
const HIDDEN =
  /(?![\n\t ])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** The two invisible characters that ordinary emoji are made of, where they belong to one. */
const IN_EMOJI =
  /(?<=\p{Extended_Pictographic})\uFE0F|(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic})/uy;

export function reveal(text: string): readonly Piece[] {
  const source = text.replaceAll("\r\n", "\n");
  const pieces: Piece[] = [];
  let shown = 0;
  for (const { 0: character, index } of source.matchAll(HIDDEN)) {
    IN_EMOJI.lastIndex = index;
    if (IN_EMOJI.test(source)) continue;
    if (index > shown) pieces.push(source.slice(shown, index));
    const hex = (character.codePointAt(0) ?? 0).toString(16).toUpperCase();
    pieces.push({ code: `U+${hex.padStart(4, "0")}` });
    shown = index + character.length;
  }
  const rest = source.slice(shown);
  if (rest) pieces.push(rest);
  return pieces;
}

/** The same for places that only take a string, such as a label for screen readers. */
export function revealed(text: string): string {
  return reveal(text)
    .map((piece) => (typeof piece === "string" ? piece : `[${piece.code}]`))
    .join("");
}
