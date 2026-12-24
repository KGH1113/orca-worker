import { useId, useState } from "react";
import { Revealed, saidClass } from "./said.tsx";

/** About as many lines as a folded box shows, on the narrowest screen. */
const FOLDED_LINES = 6;
const LINE_CHARS = 28;

/** What was written, with its line breaks. A long one folds, and scrolls once it is open. */
export function TextBox({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const lines = text.split("\n");
  const long = lines.reduce((sum, line) => sum + Math.ceil(line.length / LINE_CHARS || 1), 0);
  const folds = long > FOLDED_LINES;
  const state = folds ? (open ? " open" : " folded") : "";
  return (
    <section className="text" aria-labelledby={`${id}-label`}>
      <h4 className="label" id={`${id}-label`}>
        {label}
      </h4>
      <pre
        id={id}
        className={`${saidClass(text) ?? "plain"}${state}`}
        tabIndex={folds && open ? 0 : undefined}
      >
        <Revealed>{text}</Revealed>
      </pre>
      {folds && (
        <button
          type="button"
          className="quiet"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open
            ? "접기"
            : `전체 보기 (${lines.length > 1 ? `${lines.length}줄, ` : ""}${text.length}자)`}
        </button>
      )}
    </section>
  );
}
