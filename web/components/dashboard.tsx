import type { DashboardState, DashboardStore } from "../state/store.ts";
import { ActivityList } from "./activity-list.tsx";
import { DecisionCard } from "./decision-card.tsx";
import { Header } from "./header.tsx";
import { PendingCard } from "./pending-card.tsx";

export function Dashboard({ state, store }: { state: DashboardState; store: DashboardStore }) {
  const { agent, live, pending, activity, decisions } = state;
  return (
    <>
      <title>{pending.length > 0 ? `(${pending.length}) orca-worker` : "orca-worker"}</title>
      <Header agent={agent} live={live} onLogout={store.logout} />
      <main className="board">
        <section aria-labelledby="pending-title">
          <h2 id="pending-title">
            승인 대기 <span className="count">{pending.length}</span>
          </h2>
          {decisions.map((decision) => (
            <DecisionCard key={decision.key} decision={decision} onDismiss={store.dismiss} />
          ))}
          {pending.map((item) => (
            <PendingCard
              key={item.id}
              item={item}
              agentOnline={agent !== null}
              onDecide={store.decide}
            />
          ))}
          {pending.length === 0 && (
            <p className="empty">
              기다리는 요청이 없습니다. 새 요청은 새로 고치지 않아도 여기에 나타납니다.
            </p>
          )}
        </section>
        <section aria-labelledby="activity-title">
          <h2 id="activity-title">최근 활동</h2>
          <ActivityList rows={activity} />
        </section>
      </main>
    </>
  );
}
