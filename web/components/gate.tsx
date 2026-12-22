import type { ReactNode } from "react";
import { Mark } from "./mark.tsx";

/** What stands in front of the dashboard while it cannot be shown. */
export function Gate({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="gate">
      <article className="card">
        <h1>
          <Mark />
          {title}
        </h1>
        {children}
      </article>
    </main>
  );
}
