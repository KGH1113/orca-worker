import { memo } from "react";
import { Icon } from "./icon.tsx";
import { Mark } from "./mark.tsx";
import { Said } from "./said.tsx";

interface TopBarProps {
  /** The name of the connected computer, or undefined while there is none. */
  readonly computer: string | undefined;
  readonly live: boolean;
  readonly onLogout: () => void;
}

export const TopBar = memo(function TopBar({ computer, live, onLogout }: TopBarProps) {
  return (
    <header className="top-bar">
      <h1>
        <Mark />
        orca-worker
      </h1>
      <p className="connection" role="status">
        {!live && (
          <>
            <Icon name="spinner" />
            다시 연결하는 중
          </>
        )}
        {live && (
          <>
            <span className={computer ? "lamp on" : "lamp"} />
            {computer ? <Said>{computer}</Said> : "연결 없음"}
          </>
        )}
      </p>
      <button type="button" className="quiet" onClick={onLogout}>
        로그아웃
      </button>
    </header>
  );
});
