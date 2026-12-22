import { MARK } from "../lib/favicon.ts";

/** The dorsal fin of an orca. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d={MARK} />
    </svg>
  );
}
