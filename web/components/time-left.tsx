import { countdown } from "../lib/time.ts";
import { useSecondsLeft } from "../state/countdown.ts";

interface TimeLeftProps {
  readonly deadline: number;
  /** Seconds the whole track stands for. */
  readonly totalS: number;
}

/** Kept separate so that only this re-renders every second. */
export function TimeLeft({ deadline, totalS }: TimeLeftProps) {
  const left = useSecondsLeft(deadline);
  const share = Math.min(1, left / totalS);
  return (
    <span className={left <= 60 ? "time-left last-minute" : "time-left"}>
      <span className="track">
        <span style={{ translate: `${(share - 1) * 100}%` }} />
      </span>
      {countdown(left)}
    </span>
  );
}
