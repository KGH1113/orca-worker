import type { ReactNode } from "react";

/** A label on the left and its value on the right, for use in a <dl>. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
