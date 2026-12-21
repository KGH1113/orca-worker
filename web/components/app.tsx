import { useSyncExternalStore } from "react";
import type { DashboardStore } from "../state/store.ts";
import { Dashboard } from "./dashboard.tsx";
import { SignIn } from "./sign-in.tsx";

export function App({ store }: { store: DashboardStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  switch (state.view) {
    case "signed_in":
      return <Dashboard state={state} store={store} />;
    case "signed_out":
      return <SignIn onSubmit={(passphrase) => store.login(passphrase)} />;
    case "disabled":
      return (
        <main className="gate">
          <h1>대시보드가 꺼져 있습니다</h1>
          <p>
            서버에서 <code>orca-worker hash-passphrase --write</code>로 패스프레이즈를 설정하면
            켜집니다.
          </p>
        </main>
      );
  }
}
