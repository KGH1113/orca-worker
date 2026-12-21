import { memo } from "react";
import { baseName, clockTime, commandLine, minutes, targetOf } from "../lib/format.ts";
import { useExpired, useSecondsLeft } from "../state/countdown.ts";
import type { DashboardStore, PendingItem } from "../state/store.ts";

interface PendingCardProps {
  readonly item: PendingItem;
  readonly agentOnline: boolean;
  readonly onDecide: DashboardStore["decide"];
}

export const PendingCard = memo(function PendingCard(props: PendingCardProps) {
  const { item, agentOnline, onDecide } = props;
  const expired = useExpired(item.deadline);
  const target = targetOf(item.argv);
  return (
    <article className="card">
      <header>
        <h3>{baseName(target)}</h3>
        <TimeLeft deadline={item.deadline} />
      </header>
      <p className="path">{target}</p>
      <pre>{commandLine(item.argv)}</pre>
      <p className="meta">
        {item.id} · {item.requestedBy} · {clockTime(item.createdAt)}
      </p>
      <footer>
        <button
          type="button"
          className="primary"
          disabled={expired || !agentOnline}
          onClick={() => onDecide(item, "approve")}
        >
          승인하고 실행
        </button>
        <button type="button" disabled={expired} onClick={() => onDecide(item, "deny")}>
          거부
        </button>
        {!agentOnline && <span className="hint">에이전트가 연결되면 승인할 수 있습니다.</span>}
      </footer>
    </article>
  );
});

/** Kept separate so that only this text re-renders every second. */
function TimeLeft({ deadline }: { deadline: number }) {
  const left = useSecondsLeft(deadline);
  return (
    <span className={left <= 60 ? "left urgent" : "left"}>
      {left > 0 ? `${minutes(left)} 남음` : "만료됨"}
    </span>
  );
}
