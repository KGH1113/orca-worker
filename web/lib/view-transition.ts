import type { CSSProperties } from "react";
import { flushSync } from "react-dom";

/** Renders a change inside a view transition, or at once where that is unwanted or unsupported. */
export function renderWithTransition(render: () => void): void {
  const still = document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || !document.startViewTransition) {
    render();
    return;
  }
  const transition = document.startViewTransition(() => flushSync(render));
  // Rejects when a newer transition takes over; the change itself still happens.
  transition.ready.catch(() => undefined);
}

/**
 * Names a part of a request for view transitions. What a request is about stands on its card or on
 * its line in the log, never on both, so it moves from one to the other.
 */
export function moving(part: "card" | "name", id: string | null): CSSProperties | undefined {
  return id ? { viewTransitionName: `${part}-${id}` } : undefined;
}
