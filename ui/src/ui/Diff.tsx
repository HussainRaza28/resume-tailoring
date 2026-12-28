/** What changed, line by line: the new wording, with what it replaced marked word by word. */
import { useState } from "react";
import type { Change } from "../lib/api";
import { side, wordDiff } from "../lib/diff";

/** The wording alone. Bold has its own marks in the text, and the page shows it. */
const plain = (s: string) => s.replaceAll("**", "");

function Line({ change: { before: was, after: now } }: { change: Change }) {
  const change = { before: plain(was), after: plain(now) };
  if (change.before === change.after) return <li data-kind="changed">{change.after} (bold changed)</li>;
  if (!change.before) return <li data-kind="added"><ins>{change.after}</ins></li>;
  if (!change.after) return <li data-kind="removed"><del>{change.before}</del></li>;
  const ops = wordDiff(change.before, change.after);
  const same = ops.filter((o) => o.kind === "same").reduce((n, o) => n + o.text.trim().length, 0);
  // Mostly new wording is easier to read as the old line, then the new one.
  if (same < 0.35 * Math.max(change.before.length, change.after.length)) {
    return (
      <li data-kind="rewritten">
        <del>{side(ops, "old")}</del>
        <ins>{side(ops, "new")}</ins>
      </li>
    );
  }
  return (
    <li data-kind="changed">
      {ops.map((o, i) => (o.kind === "same" ? <span key={i}>{o.text}</span> : o.kind === "added" ? <ins key={i}>{o.text}</ins> : <del key={i}>{o.text}</del>))}
    </li>
  );
}

export default function Diff({ changes, limit = 3 }: { changes: Change[]; limit?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, limit);
  return (
    <>
      <ul className="diff">
        {shown.map((c, i) => (
          <Line key={i} change={c} />
        ))}
      </ul>
      {changes.length > limit && (
        <button type="button" className="link" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${changes.length - limit} more`}
        </button>
      )}
    </>
  );
}
