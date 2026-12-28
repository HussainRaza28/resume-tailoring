import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { connectDevBridge } from "./lib/ipc";
import "@fontsource-variable/hanken-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "./styles/tokens.css";
import "./styles/app.css";

/** pywebview adds `window.pywebview.api` a moment after the page loads, then fires this event. */
function bridgeReady(): Promise<void> {
  if (window.pywebview?.api) return Promise.resolve();
  return new Promise((resolve) => window.addEventListener("pywebviewready", () => resolve(), { once: true }));
}

async function boot() {
  // In development the page is served over http and talks to `python -m tests.bridge_server`.
  if (import.meta.env.DEV && !window.pywebview) connectDevBridge("http://127.0.0.1:4174/call");
  await bridgeReady();
  document.documentElement.dataset.backend = "python";
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

boot();
