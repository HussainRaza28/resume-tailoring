/** Short messages in the corner. An error stays until it's closed. */
import { X } from "lucide-react";
import { dismissToast, useStore } from "../lib/store";

export default function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="region" aria-label="Notifications">
      {toasts.map((t) => (
        <div key={t.id} className="toast" data-tone={t.tone} role={t.tone === "error" ? "alert" : "status"}>
          <div className="grow">
            <strong>{t.title}</strong>
            {t.body && <p>{t.body}</p>}
          </div>
          {t.action && (
            <button
              type="button"
              className="btn btn-s"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="icon-btn icon-btn-s" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
