/** Every version of a document, newest first. Open one to see what it changed; go back to any of them. */
import { useState } from "react";
import { type Change, type Version, type VersionSource, api } from "../lib/api";
import { ago, plural } from "../lib/format";
import { attempt } from "../lib/store";
import Diff from "../ui/Diff";

const SOURCES: Record<VersionSource, string> = {
  start: "Start",
  chat: "Chat",
  edit: "By hand",
  source: "Source",
  restore: "Restored",
  claude: "Your chat app",
  file: "File",
};

type Props = {
  versions: Version[];
  current: number | null;
  onRestore: (version: Version) => Promise<void>;
};

export default function HistoryView({ versions, current, onRestore }: Props) {
  const [open, setOpen] = useState<number | null>(null);
  const [changes, setChanges] = useState<Record<number, Change[]>>({});

  const toggle = async (v: Version) => {
    if (open === v.id) return setOpen(null);
    setOpen(v.id);
    if (!changes[v.id]) {
      const found = await attempt("That version couldn't be read", () => api.versionChanges(v.id));
      if (found) setChanges((c) => ({ ...c, [v.id]: found }));
    }
  };

  return (
    <ol className="history" aria-label="Versions">
      {versions.map((v) => (
        <li key={v.id} data-current={v.id === current}>
          <div className="history-row">
            <button type="button" className="history-open" aria-expanded={open === v.id} onClick={() => void toggle(v)}>
              <span className="history-label">{v.label || "Edited"}</span>
              <span className="history-meta">
                {SOURCES[v.source]}, {ago(v.created_at)}
                {v.pages != null && v.pages > 1 && `, ${plural(v.pages, "page")}`}
              </span>
            </button>
            {v.id === current ? (
              <span className="tag tag-accent">Current</span>
            ) : (
              <button type="button" className="btn btn-s" onClick={() => void onRestore(v)}>
                Go back to this
              </button>
            )}
          </div>
          {open === v.id && (
            <div className="history-changes">
              {changes[v.id] ? changes[v.id].length ? <Diff changes={changes[v.id]} limit={12} /> : <p className="faint">This is where it started.</p> : <span className="spinner" />}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
