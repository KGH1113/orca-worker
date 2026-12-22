import { expect, test } from "bun:test";
import { uiLetters } from "../../scripts/ui-letters.ts";

test("the embedded fonts have every letter of the interface (else: bun run fonts)", async () => {
  const letters = new Set(
    await Bun.file(new URL("../../web/fonts/letters.txt", import.meta.url)).text(),
  );
  expect([...uiLetters()].filter((letter) => !letters.has(letter))).toEqual([]);
});
