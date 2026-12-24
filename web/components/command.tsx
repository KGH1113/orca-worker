import { shellWords } from "../lib/argv.ts";
import { Revealed } from "./said.tsx";

/** What runs, the way a shell would take it. Lines break between arguments and after slashes. */
export function Command({ argv }: { argv: readonly string[] }) {
  return (
    <code className="command">
      {["orca", ...shellWords(argv)].map((word, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an argv never changes.
        <span key={i}>
          {pieces(word).map((piece, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: an argv never changes.
            <span key={j}>
              <Revealed>{piece}</Revealed>
            </span>
          ))}{" "}
        </span>
      ))}
    </code>
  );
}

function pieces(word: string): string[] {
  return word.includes(" ") ? [word] : word.split(/(?<=\/)/);
}
