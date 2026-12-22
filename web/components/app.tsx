import { useSyncExternalStore } from "react";
import type { DashboardStore } from "../state/store.ts";
import { Board } from "./board.tsx";
import { Gate } from "./gate.tsx";
import { SignIn } from "./sign-in.tsx";

export function App({ store }: { store: DashboardStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  switch (state.view) {
    case "signed_in":
      return <Board state={state} store={store} />;
    case "signed_out":
      return <SignIn onSubmit={(passphrase) => store.login(passphrase)} />;
    case "disabled":
      return (
        <Gate title="대시보드가 꺼져 있습니다">
          <p className="hint">서버에서 아래 명령으로 패스프레이즈를 정하면 켜집니다.</p>
          <code className="command">orca-worker hash-passphrase --write</code>
        </Gate>
      );
  }
}
