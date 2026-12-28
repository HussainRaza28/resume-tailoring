/** What every conversation knows about the person: one page of notes they own. */
import { useEffect, useRef, useState } from "react";
import { Check, ClipboardCopy, FileUp, Globe, History, Redo2, Undo2 } from "lucide-react";
import { ABOUT, type About, type Suggestion, type SuggestionResult, api } from "../lib/api";
import { errorText } from "../lib/ipc";
import { fileToBase64, writeClipboard } from "../lib/platform";
import { attempt, setInfo, toast, useStore } from "../lib/store";
import Dialog from "../ui/Dialog";
import HistoryView from "../workspace/HistoryView";

/** Copy a prompt into the chat that knows them, and paste its answer back. */
function BringOver({ about, onDone }: { about: About; onDone: (a: About) => void }) {
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState("");
  const save = async (mode: "replace" | "add") => {
    const next = mode === "add" && about.text.trim() ? `${about.text.trimEnd()}\n\n${text.trim()}\n` : `${text.trim()}\n`;
    const saved = await attempt("It wasn't saved", () => api.saveAbout(next, "Brought over from another chat"));
    if (saved) onDone(saved);
  };
  return (
    <div className="bring">
      <ol>
        <li>
          <div>
            <strong>Copy this request and send it in the chat you've been using.</strong>
            <p>It asks for everything that chat knows about you: projects, numbers, how you like to write, the answers you reuse.</p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={async () => {
              await writeClipboard(about.bring_over);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? <Check size={15} /> : <ClipboardCopy size={15} />} {copied ? "Copied" : "Copy the request"}
          </button>
        </li>
        <li>
          <div className="grow">
            <strong>Paste its whole answer here.</strong>
            <textarea className="input" rows={7} aria-label="The other chat's answer" placeholder="## Who I am" value={text} onChange={(e) => setText(e.target.value)} />
            <div className="row">
              <button type="button" className="btn" disabled={!text.trim()} onClick={() => void save("add")}>
                {about.text.trim() ? "Add to my notes" : "Save"}
              </button>
              {about.text.trim() && (
                <button type="button" className="btn btn-quiet" disabled={!text.trim()} onClick={() => void save("replace")}>
                  Replace my notes
                </button>
              )}
            </div>
          </div>
        </li>
      </ol>
    </div>
  );
}

/** Notes suggested from a file or a page. Nothing is added until it's ticked and saved. */
function Suggestions({ result, onClose, onRead, onAdded }: { result: SuggestionResult; onClose: () => void; onRead: (url: string) => void; onAdded: (a: About) => void }) {
  const fresh = result.suggestions.filter((s) => !s.duplicate && !s.covered_in);
  const known = result.suggestions.length - fresh.length;
  const [picked, setPicked] = useState<Set<Suggestion>>(() => new Set(fresh.filter((s) => s.supported)));
  const toggle = (s: Suggestion) => {
    const next = new Set(picked);
    if (!next.delete(s)) next.add(s);
    setPicked(next);
  };
  return (
    <Dialog title={`Found in ${result.source}`} onClose={onClose}>
      <div className="form">
        {result.truncated && <p>It was long, so only the first part was read.</p>}
        {result.pdf_links.length > 0 && (
          <div className="row wrap">
            <span className="faint">It links to:</span>
            {result.pdf_links.map((l) => (
              <button key={l.url} type="button" className="btn btn-s" onClick={() => onRead(l.url)}>
                Read {l.label}
              </button>
            ))}
          </div>
        )}
        {fresh.length ? (
          <ul className="picks">
            {fresh.map((s) => (
              <li key={s.text}>
                <label>
                  <input type="checkbox" checked={picked.has(s)} onChange={() => toggle(s)} />
                  <span>
                    {s.text}
                    {!s.supported && <em>Check this one: {s.reasons.join(" ")}</em>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p>{known ? "Everything in it is already on your resume or in your notes." : "Nothing specific enough to note was found."}</p>
        )}
        {fresh.length > 0 && known > 0 && <p className="faint">{known} more were left out because your resume or notes already say them.</p>}
        <footer>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          {fresh.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!picked.size}
              onClick={async () => {
                const a = await attempt("They weren't added", () => api.addToAbout(fresh.filter((s) => picked.has(s)).map((s) => s.text)));
                if (a) onAdded(a);
              }}
            >
              Add {picked.size}
            </button>
          )}
        </footer>
      </div>
    </Dialog>
  );
}

export default function AboutScreen() {
  const outside = useStore((s) => s.outside);
  const [about, setAbout] = useState<About | null>(null);
  const [draft, setDraft] = useState("");
  const [bringing, setBringing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [found, setFound] = useState<SuggestionResult | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const latest = useRef({ draft: "", saved: "" });
  latest.current = { draft, saved: about?.text ?? "" };

  const show = (a: About) => {
    setAbout(a);
    setDraft(a.text);
  };
  useEffect(() => {
    // Changes from a connected chat come in, unless there's typing here to lose.
    if (latest.current.draft !== latest.current.saved) return;
    void attempt("Your notes couldn't be opened", api.about).then((a) => a && show(a));
  }, [outside]);

  // Typing saves itself after a pause, and again on the way out.
  const save = async (text: string) => {
    const a = await attempt("Your notes weren't saved", () => api.saveAbout(text));
    if (a) setAbout(a);
    void api.appInfo().then(setInfo, () => undefined);
  };
  useEffect(() => {
    if (!about || draft === about.text) return;
    const timer = setTimeout(() => void save(draft), 1200);
    return () => clearTimeout(timer);
  }, [draft, about]);
  useEffect(
    () => () => {
      const { draft, saved } = latest.current;
      if (draft !== saved) void save(draft);
    },
    [],
  );

  const read = async (label: string, work: () => Promise<SuggestionResult>) => {
    setFound(null);
    setLink(null);
    setReading(label);
    try {
      setFound(await work());
    } catch (e) {
      toast({ tone: "error", title: `${label} couldn't be read`, body: errorText(e) });
    } finally {
      setReading(null);
    }
  };
  const step = async (work: () => Promise<unknown>) => {
    if (await attempt("That didn't work", work)) show(await api.about());
  };

  if (!about) return <div className="screen-empty"><span className="spinner" aria-label="Opening" /></div>;
  const first = !about.text.trim();
  return (
    <div className="screen">
      <div className="reading">
        <header className="screen-head">
          <div className="grow">
            <h1>About me</h1>
            <p>Every conversation starts from this page. The chat adds to it as it learns, and you can change any of it.</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Undo" title="Undo" disabled={!about.can_undo} onClick={() => void step(() => api.undo(ABOUT))}>
            <Undo2 size={17} />
          </button>
          <button type="button" className="icon-btn" aria-label="Redo" title="Redo" disabled={!about.can_redo} onClick={() => void step(() => api.redo(ABOUT))}>
            <Redo2 size={17} />
          </button>
          <button type="button" className="icon-btn" aria-label="History" title="History" disabled={!about.versions.length} onClick={() => setShowHistory(true)}>
            <History size={17} />
          </button>
        </header>

        {first || bringing ? (
          <BringOver
            about={about}
            onDone={(a) => {
              show(a);
              setBringing(false);
              void api.appInfo().then(setInfo, () => undefined);
              toast({ title: "Your notes are in", body: "Every conversation here starts from them now." });
            }}
          />
        ) : null}

        <div className="about-tools">
          {!first && (
            <button type="button" className="btn btn-s" aria-pressed={bringing} onClick={() => setBringing(!bringing)}>
              <ClipboardCopy size={14} /> Bring over from another chat
            </button>
          )}
          <button type="button" className="btn btn-s" disabled={reading !== null} onClick={() => picker.current?.click()}>
            <FileUp size={14} /> Read a file
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".pdf,.docx,.txt,.md"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file.name, async () => api.suggestFromFile(file.name, await fileToBase64(file)));
            }}
          />
          {link === null ? (
            <button type="button" className="btn btn-s" disabled={reading !== null} onClick={() => setLink("")}>
              <Globe size={14} /> Read a website
            </button>
          ) : (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (link.trim()) void read(link, () => api.suggestFromUrl(link));
              }}
            >
              <input className="input input-s" autoFocus aria-label="Website to read" placeholder="your-site.dev" value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setLink(null)} />
              <button type="submit" className="btn btn-s" disabled={!link.trim()}>
                Read
              </button>
            </form>
          )}
          {first && (
            <button type="button" className="btn btn-s btn-quiet" onClick={() => setDraft(about.starter)}>
              Start from headings
            </button>
          )}
          <span className="grow" />
          <span className="faint">{reading ? `Reading ${reading}` : draft === about.text ? (first ? "" : "Saved") : "Saving"}</span>
        </div>

        <textarea className="about-text" aria-label="About me" spellCheck value={draft} placeholder="Or write it yourself. Projects, numbers, tools, what you want and what you don't." onChange={(e) => setDraft(e.target.value)} />
      </div>

      {showHistory && (
        <Dialog title="History of About me" onClose={() => setShowHistory(false)}>
          <HistoryView
            versions={about.versions}
            current={about.version}
            onRestore={async (v) => {
              await step(() => api.restoreVersion(ABOUT, v.id));
              setShowHistory(false);
            }}
          />
        </Dialog>
      )}
      {found && (
        <Suggestions
          key={found.source}
          result={found}
          onClose={() => setFound(null)}
          onRead={(url) => void read(url, () => api.suggestFromUrl(url))}
          onAdded={(a) => {
            show(a);
            setFound(null);
          }}
        />
      )}
    </div>
  );
}
