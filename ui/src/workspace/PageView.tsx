/**
 * The resume as it will be exported. Click any words on it to change them in
 * place. The ruler beside the first page shows how full it is.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
// Loading the worker in the page lets pdf.js run it here, so the single-file build needs no second file.
import "pdfjs-dist/build/pdf.worker.min.mjs";
import { Minus, Plus } from "lucide-react";
import { type Line, type PagePdf, type Workspace, api } from "../lib/api";
import { plural } from "../lib/format";
import { errorText } from "../lib/ipc";
import { type Segment, type TextPiece, letters, roomLeft, segmentsOf, segmentsOfLine, segmentsShowing } from "../lib/pageText";
import { attempt, putWorkspace, toast, useStore } from "../lib/store";

interface Sheet {
  page: pdfjs.PDFPageProxy;
  width: number;
  height: number;
  segments: Segment[];
}

const LETTER = { width: 612, height: 792 };
const GAP = 24;
/** Space beside the page for the ruler. */
const SIDE = 64;
const ZOOM_KEY = "page.zoom";

async function readSheets(pdf: Uint8Array): Promise<{ doc: pdfjs.PDFDocumentProxy; sheets: Sheet[] }> {
  const doc = await pdfjs.getDocument({ data: pdf.slice() }).promise;
  const sheets = await Promise.all(
    Array.from({ length: doc.numPages }, async (_, i) => {
      const page = await doc.getPage(i + 1);
      const { width, height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      return { page, width, height, segments: segmentsOf(content.items.filter((x) => "str" in x) as TextPiece[], height) };
    }),
  );
  return { doc, sheets };
}

/** The document's PDF. The last good one stays on screen while the next is being made. */
export function usePage(workspace: Workspace) {
  const { doc, version } = workspace;
  const outside = useStore((s) => s.outside);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [error, setError] = useState<{ text: string; line: number | null } | null>(null);
  const [busy, setBusy] = useState(true);
  const open = useRef<pdfjs.PDFDocumentProxy | null>(null);

  useEffect(() => {
    let current = true;
    setBusy(true);
    (async () => {
      try {
        const made: PagePdf = await api.pagePdf(doc);
        if (!current) return;
        setError(made.error ? { text: made.error, line: made.error_line } : null);
        if (made.pdf) {
          const next = await readSheets(made.pdf);
          if (!current) return void next.doc.loadingTask.destroy();
          const before = open.current;
          open.current = next.doc;
          setSheets(next.sheets);
          // The old pages may still be drawing; let them finish first.
          setTimeout(() => void before?.loadingTask.destroy(), 1000);
        }
      } catch (e) {
        if (current) setError({ text: errorText(e), line: null });
      } finally {
        if (current) setBusy(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [doc, version, outside]);
  useEffect(() => () => void open.current?.loadingTask.destroy(), []);

  const room = useMemo(() => (sheets?.length ? roomLeft(sheets[0].segments, sheets[0].height) : null), [sheets]);
  const over = useMemo(() => (sheets ?? []).slice(1).reduce((n, s) => n + new Set(s.segments.map((x) => x.row)).size, 0), [sheets]);
  return { sheets, error, busy, room, over };
}

export type Page = ReturnType<typeof usePage>;

/** The page's zoom, or null to fit the whole page in the pane. */
export function useZoom() {
  const [zoom, setZoom] = useState<number | null>(() => {
    const v = Number(localStorage.getItem(ZOOM_KEY));
    return v >= 0.4 && v <= 3 ? v : null;
  });
  useEffect(() => localStorage.setItem(ZOOM_KEY, String(zoom ?? "")), [zoom]);
  return { zoom, setZoom };
}

export function ZoomControl({ zoom, setZoom }: ReturnType<typeof useZoom>) {
  const step = (by: number) => setZoom(Math.min(3, Math.max(0.4, Math.round(((zoom ?? 1) + by) * 10) / 10)));
  return (
    <div className="zoom" role="group" aria-label="Zoom">
      <button type="button" className="icon-btn icon-btn-s" aria-label="Zoom out" onClick={() => step(-0.1)}>
        <Minus size={14} />
      </button>
      <button type="button" className="zoom-value" aria-pressed={zoom === null} title="Fit the page" onClick={() => setZoom(null)}>
        {zoom === null ? "Fit" : `${Math.round(zoom * 100)}%`}
      </button>
      <button type="button" className="icon-btn icon-btn-s" aria-label="Zoom in" onClick={() => step(0.1)}>
        <Plus size={14} />
      </button>
    </div>
  );
}

type Props = {
  workspace: Workspace;
  page: Page;
  zoom: number | null;
  onSource: (line: number) => void;
  onAsk: (text: string) => void;
};

export default function PageView({ workspace, page, zoom, onSource, onAsk }: Props) {
  const { doc, messages, version } = workspace;
  const { sheets, error, room, over } = page;
  const desk = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [editing, setEditing] = useState<{ sheet: number; rows: number[]; line: Line; source: number | null } | null>(null);

  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setBox({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(desk.current!);
    return () => ro.disconnect();
  }, []);
  useEffect(() => setEditing(null), [doc, version]);

  const size = sheets?.[0] ?? LETTER;
  const fit = Math.max(0.3, Math.min((box.width - 2 * SIDE) / size.width, (box.height - 2 * GAP) / size.height));
  const scale = zoom ?? fit;

  // What the newest reply changed, marked on the page for a moment.
  const newest = messages[messages.length - 1];
  const changed = newest?.role === "assistant" && newest.version_id === version ? (newest.detail.changes ?? []).map((c) => c.after) : [];
  const changedKey = changed.join("\n");
  const marks = useMemo(() => (sheets ?? []).map((s) => segmentsShowing(s.segments, changedKey ? changedKey.split("\n") : [])), [sheets, changedKey]);

  const click = async (sheet: number, index: number) => {
    const { segments } = sheets![sheet];
    const above = [...sheets!.slice(0, sheet).flatMap((s) => s.segments), ...segments.slice(0, index)].map((s) => s.text).join(" ");
    const place = await attempt("That line couldn't be opened", () => api.locate(doc, segments[index].text, above));
    if (!place) return;
    if (place.line) setEditing({ sheet, rows: segmentsOfLine(segments, index, place.line.text), line: place.line, source: place.source_line });
    else toast({ title: "Tailor couldn't find those words in the source.", body: "Open the Source tab to edit them." });
  };

  return (
    <div className="page-view">
      {error && (
        <div className="page-error" role="alert">
          <strong>{sheets ? "This version doesn't compile, so the page shows the last one that did." : "The page couldn't be made."}</strong>
          <p>
            {error.line && `Line ${error.line}: `}
            {error.text}
          </p>
          <div className="row">
            {error.line && (
              <button type="button" className="btn btn-s" onClick={() => onSource(error.line!)}>
                Open line {error.line}
              </button>
            )}
            <button type="button" className="btn btn-s" onClick={() => onAsk("The LaTeX doesn't compile. Fix it without changing what it says.")}>
              Ask for a fix
            </button>
          </div>
        </div>
      )}
      <div className="desk" ref={desk} data-busy={page.busy}>
        <div className="sheets">
          {!sheets && !error && <div className="sheet sheet-empty" style={{ width: size.width * scale, height: size.height * scale }} aria-label="Making the page" />}
          {sheets?.map((s, i) => (
            <div key={i} className="sheet-row">
              {i === 0 && room && <Ruler filled={over ? 1 : room.filled} lines={room.lines} over={over} height={s.height * scale} />}
              <SheetView
                sheet={s}
                number={i + 1}
                scale={scale}
                marks={marks[i]}
                version={version}
                picked={editing?.sheet === i ? editing.rows : []}
                onPick={(index) => void click(i, index)}
              >
                {editing?.sheet === i && (
                  <LineEditor
                    key={editing.line.id}
                    doc={doc}
                    line={editing.line}
                    onSource={editing.source ? () => onSource(editing.source!) : undefined}
                    at={editing.rows.map((r) => s.segments[r])}
                    page={s}
                    scale={scale}
                    onClose={() => setEditing(null)}
                    onAsk={onAsk}
                  />
                )}
              </SheetView>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** How full the page is, drawn to the page's own height. */
function Ruler({ filled, lines, over, height }: { filled: number; lines: number; over: number; height: number }) {
  const label = over ? `${plural(over, "line")} over` : lines ? `${plural(lines, "line")} left` : "Full";
  const long = over ? `The resume runs ${plural(over, "line")} past the first page.` : lines ? `About ${plural(lines, "more line")} fit on the page.` : "The page is full.";
  return (
    <div className="ruler" style={{ height }} data-over={over > 0} role="img" aria-label={long} title={long}>
      <span className="ruler-track">
        <span className="ruler-fill" style={{ transform: `scaleY(${filled})` }} />
      </span>
      <span className="ruler-label" style={{ top: `${5 + filled * 89}%` }}>
        {label}
      </span>
    </div>
  );
}

type SheetProps = {
  sheet: Sheet;
  number: number;
  scale: number;
  marks: Set<number>;
  version: number | null;
  picked: number[];
  onPick: (index: number) => void;
  children?: React.ReactNode;
};

function SheetView({ sheet, number, scale, marks, version, picked, onPick, children }: SheetProps) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let current = true;
    // Drawn off screen at the display's own density, then swapped in whole, so an edit never flashes white.
    const viewport = sheet.page.getViewport({ scale: scale * Math.min(window.devicePixelRatio || 1, 3) });
    const next = document.createElement("canvas");
    next.width = Math.floor(viewport.width);
    next.height = Math.floor(viewport.height);
    const task = sheet.page.render({ canvas: next, viewport });
    task.promise.then(
      () => {
        const c = canvas.current;
        if (!current || !c) return;
        c.width = next.width;
        c.height = next.height;
        c.getContext("2d")!.drawImage(next, 0, 0);
      },
      () => undefined,
    );
    return () => {
      current = false;
      task.cancel();
    };
  }, [sheet, scale]);

  const at = (s: Segment) => ({ left: s.x * scale - 3, top: s.y * scale - 1, width: s.width * scale + 6, height: s.height * scale + 2 });
  return (
    <div className="sheet" style={{ width: sheet.width * scale, height: sheet.height * scale }}>
      <canvas ref={canvas} role="img" aria-label={`Resume, page ${number}`} style={{ width: sheet.width * scale, height: sheet.height * scale }} />
      <div className="hits">
        {sheet.segments.map((s, i) => (
          <button
            key={i}
            type="button"
            tabIndex={-1}
            aria-label={`Edit: ${s.text}`}
            data-picked={picked.includes(i)}
            style={at(s)}
            onClick={() => onPick(i)}
          />
        ))}
        {[...marks].map((i) => (
          <span key={`${version}-${i}`} className="mark" style={at(sheet.segments[i])} />
        ))}
      </div>
      {children}
    </div>
  );
}

type EditorProps = {
  doc: string;
  line: Line;
  at: Segment[];
  page: Sheet;
  scale: number;
  /** Set for a whole row of LaTeX, to see it among the rows around it. */
  onSource?: () => void;
  onClose: () => void;
  onAsk: (text: string) => void;
};

/** The box that opens under a clicked line. */
function LineEditor({ doc, line, at, page, scale, onSource, onClose, onAsk }: EditorProps) {
  const [text, setText] = useState(line.text);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const a = area.current!;
    a.style.height = "auto";
    a.style.height = `${a.scrollHeight}px`;
  }, [text]);
  useEffect(() => {
    const a = area.current!;
    a.focus({ preventScroll: true });
    a.setSelectionRange(a.value.length, a.value.length);
    box.current!.scrollIntoView({ block: "nearest" });
  }, [adding]);
  const close = useCallback(onClose, [onClose]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [close]);

  const run = async (work: () => Promise<Workspace>) => {
    setBusy(true);
    const w = await attempt("That line wasn't changed", work);
    setBusy(false);
    if (!w) return;
    onClose();
    putWorkspace(w);
  };
  const save = () => {
    if (adding) return text.trim() ? run(() => api.addLine(doc, line, text)) : undefined;
    return text === line.text ? onClose() : run(() => api.editLine(doc, line, text));
  };

  const width = Math.min(520, Math.max(380, page.width * scale - 48));
  const last = at[at.length - 1];
  const left = Math.max(8, Math.min(at[0].x * scale - 3, page.width * scale - width - 8));
  const grew = letters(text).length - letters(line.text).length;
  return (
    <div ref={box} className="line-editor" role="dialog" aria-label="Edit this line" style={{ width, left, top: (last.y + last.height) * scale + 8 }}>
      <header>
        <span>{adding ? "New line below" : line.where}</span>
        {!adding && line.latex && !onSource && <span className="tag">LaTeX</span>}
        {!adding && line.kind === "bullet" && Math.abs(grew) > 2 && (
          <span className="faint num">
            {grew > 0 ? "+" : "−"}
            {plural(Math.abs(grew), "character")}
          </span>
        )}
      </header>
      <textarea
        ref={area}
        rows={1}
        aria-label={adding ? "New line" : "Line text"}
        className={line.latex ? "mono" : undefined}
        placeholder={adding ? "Write the new line" : undefined}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <footer>
        <button type="button" className="btn btn-s btn-primary" disabled={busy} onClick={() => void save()}>
          Save
        </button>
        <button type="button" className="btn btn-s btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <span className="grow" />
        {!adding && (
          <>
            <button type="button" className="btn btn-s btn-quiet" onClick={() => { onClose(); onAsk(`About this line: "${line.text.replaceAll("**", "")}"\n`); }}>
              Ask about it
            </button>
            {onSource && (
              <button type="button" className="btn btn-s btn-quiet" onClick={onSource}>
                Open in Source
              </button>
            )}
            {line.kind === "bullet" && (
              <>
                <button type="button" className="btn btn-s btn-quiet" onClick={() => { setText(""); setAdding(true); }}>
                  Add below
                </button>
                <button type="button" className="btn btn-s btn-quiet btn-danger" disabled={busy} onClick={() => run(() => api.editLine(doc, line, ""))}>
                  Delete
                </button>
              </>
            )}
          </>
        )}
      </footer>
    </div>
  );
}
