/** The LaTeX itself, all of it. ⌘S saves, and leaving the tab saves too. */
import { useEffect, useRef, useState } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { type Workspace, api } from "../lib/api";
import { modKey } from "../lib/platform";
import { attempt, putWorkspace } from "../lib/store";

const colors = HighlightStyle.define([
  { tag: [tags.tagName, tags.keyword, tags.macroName], color: "var(--accent-ink)" },
  { tag: tags.comment, color: "var(--ink-3)", fontStyle: "italic" },
  { tag: [tags.bracket, tags.punctuation], color: "var(--ink-3)" },
  { tag: [tags.atom, tags.number, tags.string], color: "var(--good)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.65" },
  ".cm-content": { caretColor: "var(--ink)", padding: "12px 0 40vh" },
  ".cm-cursor": { borderLeftColor: "var(--ink)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--ink-3)", border: "none", paddingLeft: "8px" },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "var(--accent-soft) !important" },
  ".cm-panels": { backgroundColor: "var(--canvas)", color: "var(--ink)", borderColor: "var(--line)" },
  ".cm-searchMatch": { backgroundColor: "var(--warn-soft)" },
});

type Props = { workspace: Workspace; line: number | null };

/** The resume starts here. Everything above it sets up the layout. */
const firstLine = (text: string) => Math.max(1, text.split("\n").findIndex((l) => l.startsWith("\\begin{document}")) + 1);

export default function SourceView({ workspace, line }: Props) {
  const { doc, version } = workspace;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  /** The text as it was last saved or loaded, and the version it came from. */
  const saved = useRef<{ text: string; version: number | null }>({ text: "", version: null });
  const [dirty, setDirty] = useState(false);
  const [behind, setBehind] = useState(false);

  const save = useRef(async () => {});
  save.current = async () => {
    const text = view.current?.state.doc.toString();
    if (text === undefined || text === saved.current.text) return;
    const w = await attempt("The source wasn't saved", () => api.saveSource(doc, text));
    if (!w) return;
    saved.current = { text, version: w.version };
    setDirty(false);
    setBehind(false);
    putWorkspace(w);
  };

  const load = async () => {
    const text = await attempt("The source couldn't be opened", () => api.source(doc));
    const v = view.current;
    if (text === undefined || !v) return;
    saved.current = { text, version };
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
    setDirty(false);
    setBehind(false);
  };

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          StreamLanguage.define(stex),
          syntaxHighlighting(colors),
          theme,
          EditorView.contentAttributes.of({ "aria-label": "LaTeX source" }),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (void save.current(), true) }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => u.docChanged && setDirty(u.state.doc.toString() !== saved.current.text)),
        ],
      }),
    });
    view.current = v;
    return () => {
      void save.current();
      view.current = null;
      v.destroy();
    };
  }, [doc]);

  // The chat, an undo or a click on the page made a new version. Take it in, unless there's typing here to lose.
  useEffect(() => {
    if (saved.current.version === version && version !== null) return;
    if (view.current && saved.current.version !== null && view.current.state.doc.toString() !== saved.current.text) setBehind(true);
    else void load().then(() => jump(line ?? firstLine(saved.current.text), line !== null));
  }, [doc, version]);

  const jump = (n: number, select = true) => {
    const v = view.current;
    if (!v || !v.state.doc.length) return;
    const at = v.state.doc.line(Math.min(Math.max(1, n), v.state.doc.lines));
    v.dispatch({ selection: { anchor: at.from, head: select ? at.to : at.from }, effects: EditorView.scrollIntoView(at.from, { y: select ? "center" : "start", yMargin: 12 }) });
    v.focus();
  };
  useEffect(() => {
    if (line) jump(line);
  }, [line]);

  return (
    <div className="source-view">
      {behind && (
        <div className="page-error">
          <strong>The resume changed while you were typing here.</strong>
          <span className="row">
            <button type="button" className="btn btn-s" onClick={() => void load()}>
              Use the new one
            </button>
            <button type="button" className="btn btn-s" onClick={() => void save.current()}>
              Keep what I typed
            </button>
          </span>
        </div>
      )}
      <div ref={host} className="source-host" />
      <div className="source-foot">
        <span>{dirty ? "Not saved yet" : "Saved"}</span>
        <span className="grow" />
        <button type="button" className="btn btn-s" disabled={!dirty} onClick={() => void save.current()}>
          Save <kbd>{modKey}S</kbd>
        </button>
      </div>
    </div>
  );
}
