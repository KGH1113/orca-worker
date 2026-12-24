import { useEffect } from "react";
import { worktreeName } from "../lib/argv.ts";
import { showWaiting } from "../lib/favicon.ts";
import { promptFor } from "../lib/wording.ts";
import { isWaiting } from "../state/requests.ts";
import type { DashboardState, DashboardStore } from "../state/store.ts";
import { ActivityLog } from "./activity-log.tsx";
import { Computer } from "./computer.tsx";
import { Grants } from "./grants.tsx";
import { type Obstacle, RequestCard } from "./request-card.tsx";
import { TopBar } from "./top-bar.tsx";

export function Board({ state, store }: { state: DashboardState; store: DashboardStore }) {
  const { agent, live, requests, grants, activity, filed } = state;
  const waiting = requests.filter(isWaiting);
  const obstacle: Obstacle = live ? (agent ? null : "agent") : "server";
  useEffect(() => showWaiting(waiting.length > 0), [waiting.length]);
  return (
    <div className="board">
      <title>{waiting.length > 0 ? `(${waiting.length}) orca-worker` : "orca-worker"}</title>
      <TopBar computer={agent?.label} live={live} onLogout={store.logout} />
      <main>
        <div className="side">
          <Grants grants={grants} onEnd={store.endGrant} />
          <section aria-labelledby="requests-title">
            <h2 id="requests-title" className="title" tabIndex={-1}>
              승인 요청
              {waiting.length > 1 && <span className="count">{waiting.length}</span>}
            </h2>
            {requests.length === 0 && <p className="group empty">기다리는 요청이 없습니다</p>}
            {requests.map((request) => (
              <RequestCard
                key={`${request.id} ${request.createdAt}`}
                request={request}
                obstacle={obstacle}
                prompt={promptFor(worktreeName(request.argv) ?? "", activity)}
                othersWait={waiting.some((other) => other !== request)}
                onDecide={store.decide}
                onDismiss={store.dismiss}
              />
            ))}
          </section>
          <Computer agent={agent} />
        </div>
        <ActivityLog activity={activity} requests={requests} filed={filed} />
      </main>
    </div>
  );
}
