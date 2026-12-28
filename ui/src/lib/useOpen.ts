/** Open an application's resume, making one first when it was only saved. */
import { useState } from "react";
import { type Application, api } from "./api";
import { useNav } from "./nav";
import { TAILOR_PROMPT, attempt, putApplication, send } from "./store";

export function useOpenApplication() {
  const { go } = useNav();
  /** The application being opened. Reading a saved link takes a few seconds. */
  const [opening, setOpening] = useState<number | null>(null);

  const open = async (app: Application, options: { ask?: string; tailor?: boolean } = {}) => {
    setOpening(app.id);
    const ready = app.run_id ? app : await attempt("It couldn't be opened", () => api.openApplication(app.id));
    setOpening(null);
    if (!ready?.run_id) return;
    if (ready !== app) putApplication(ready);
    go({ screen: "workspace", doc: ready.run_id, ask: options.ask });
    if (options.tailor) {
      const w = await attempt("It couldn't be opened", () => api.workspace(ready.run_id!));
      if (w?.posting && !w.messages.length) void send(ready.run_id, TAILOR_PROMPT);
    }
  };
  return { open, opening };
}
