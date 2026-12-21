import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | undefined;

/** One timer for every countdown on the page; it runs only while something counts down. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ticker ??= setInterval(() => {
    for (const notify of listeners) notify();
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(ticker);
    ticker = undefined;
  };
}

function secondsLeft(deadline: number): number {
  return Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
}

/** Re-renders the caller every second. */
export function useSecondsLeft(deadline: number): number {
  return useSyncExternalStore(subscribe, () => secondsLeft(deadline));
}

/** Re-renders the caller only once, when the deadline passes. */
export function useExpired(deadline: number): boolean {
  return useSyncExternalStore(subscribe, () => secondsLeft(deadline) === 0);
}
