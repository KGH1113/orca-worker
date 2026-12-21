import { memo } from "react";
import type { Activity } from "../../src/interfaces/dashboard/contract.ts";
import { clockTime, commandLine, duration } from "../lib/format.ts";

const LABELS: Readonly<Record<Activity["event"], string>> = {
  run: "실행",
  rejected: "거절됨",
  pending: "승인 요청",
  approve: "승인",
  denied: "거부",
  expired: "만료",
  dropped: "폐기",
  health: "상태 확인",
  dashboard_login: "로그인",
  error: "오류",
  agent_connect: "에이전트 연결",
  agent_disconnect: "에이전트 끊김",
  agent_rejected: "에이전트 거절",
  late_result: "늦은 결과",
};

export const ActivityList = memo(function ActivityList({ rows }: { rows: readonly Activity[] }) {
  if (rows.length === 0) return <p className="empty">서버를 시작한 뒤로 활동이 없습니다.</p>;
  return (
    <ol className="activity">
      {rows.map((row) => (
        <Row key={row.seq} row={row} />
      ))}
    </ol>
  );
});

const Row = memo(function Row({ row }: { row: Activity }) {
  const facts = [
    row.actor,
    row.outcome === "ran" || isFailedLogin(row) ? null : row.outcome,
    row.exit === null ? null : `exit ${row.exit}`,
    row.exit === null || row.ms === null ? null : duration(row.ms),
  ].filter(Boolean);
  return (
    <li className={isProblem(row) ? "problem-row" : undefined}>
      <time dateTime={row.at}>{clockTime(row.at)}</time>
      <div>
        <p>
          <strong>{labelOf(row)}</strong> {facts.join(" · ")}
        </p>
        {row.argv && (
          <code title={commandLine(row.argv)}>{commandLine(row.argv).slice(0, 240)}</code>
        )}
      </div>
    </li>
  );
});

function labelOf(row: Activity): string {
  return isFailedLogin(row) ? "로그인 실패" : LABELS[row.event];
}

/** Successful logins have no error, so any outcome means a refused attempt. */
function isFailedLogin({ event, outcome }: Activity): boolean {
  return event === "dashboard_login" && outcome !== null;
}

function isProblem(row: Activity): boolean {
  const { event, exit } = row;
  if (isFailedLogin(row)) return true;
  if (event === "rejected" || event === "error" || event === "agent_rejected") return true;
  return exit !== null && exit !== 0;
}
