import { createRoot } from "react-dom/client";
import { BOOT_ELEMENT, type BootState } from "../src/interfaces/dashboard/contract.ts";
import { App } from "./components/app.tsx";
import { showWaiting } from "./lib/favicon.ts";
import { DashboardApi } from "./state/api.ts";
import { DashboardStore } from "./state/store.ts";
import "./styles/index.css";

const boot = JSON.parse(document.getElementById(BOOT_ELEMENT)?.textContent ?? "") as BootState;
const store = new DashboardStore(new DashboardApi(), boot);
showWaiting(false);
const root = document.getElementById("root");
if (root) createRoot(root).render(<App store={store} />);
