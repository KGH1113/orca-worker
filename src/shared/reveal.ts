/**
 * Text a person decides about has to look like what the computer reads. Characters that show
 * nothing or change the direction of what follows are written out, and long empty stretches, which
 * push the rest out of sight, are counted instead of shown.
 */
const HIDDEN =
  /(?![\n\t ])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** The two invisible characters that ordinary emoji are made of, where they belong to one. */
const IN_EMOJI =
  /(?<=\p{Extended_Pictographic})\uFE0F|(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic})/uy;
const EMPTY_LINES = /\n(?:[ \t]*\n){3,}/g;
const EMPTY_SPACE = /[ \t]{40,}/g;

export function revealed(text: string): string {
  const seen = text.replace(HIDDEN, (character, index: number) => {
    IN_EMOJI.lastIndex = index;
    if (IN_EMOJI.test(text)) return character;
    const code = (character.codePointAt(0) ?? 0).toString(16).toUpperCase();
    return `[U+${code.padStart(4, "0")}]`;
  });
  return seen
    .replace(EMPTY_LINES, (run) => `\n⋯ 빈 줄 ${run.split("\n").length - 2}개 ⋯\n`)
    .replace(EMPTY_SPACE, (run) => ` ⋯ 공백 ${run.length}개 ⋯ `);
}
