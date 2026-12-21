import { memo } from "react";
import type { DashboardState } from "../state/store.ts";

interface HeaderProps {
  readonly agent: DashboardState["agent"];
  readonly live: boolean;
  readonly onLogout: () => void;
}

export const Header = memo(function Header({ agent, live, onLogout }: HeaderProps) {
  return (
    <header className="bar">
      <h1>orca-worker</h1>
      <p className="status" role="status">
        <span className={agent ? "dot on" : "dot off"} />
        {agent ? `에이전트 연결됨 · ${agent.host.split(".")[0]}` : "에이전트 연결 안 됨"}
        {!live && <span className="stale">서버에 다시 연결하는 중…</span>}
      </p>
      <button type="button" className="quiet" onClick={onLogout}>
        로그아웃
      </button>
    </header>
  );
});
