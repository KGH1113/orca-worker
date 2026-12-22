import * as fs from "node:fs";
import * as path from "node:path";

const WEB = path.resolve(import.meta.dir, "../web");

/** Every Hangul syllable the dashboard's own text uses. Source comments are English. */
export function uiLetters(): string {
  const letters = new Set<string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync(WEB)) {
    const source = fs.readFileSync(path.join(WEB, file), "utf8");
    for (const letter of source.match(/[가-힣]/g) ?? []) letters.add(letter);
  }
  return [...letters].sort().join("");
}
