/** The conversation about one resume, and what each reply changed. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookmarkPlus, CircleAlert, ExternalLink, FileWarning, RotateCcw } from "lucide-react";
import { BASE, type Message, type Picture, type Workspace, api } from "../lib/api";
import { plural } from "../lib/format";
import { Markdown } from "../lib/markdown";
import { useNav } from "../lib/nav";
import { TAILOR_PROMPT, type Turn, attempt, forgetFailure, putWorkspace, send, stop, useStore } from "../lib/store";
import Diff from "../ui/Diff";
import Composer from "./Composer";

const JOB_IDEAS = [
  TAILOR_PROMPT,
  "Read it like a recruiter for this job. What would you skip?",
  "What's missing for this role?",
  "Write a short cover letter for this.",
];
const BASE_IDEAS = [
  "Read my resume like a recruiter. What would you skip?",
  "Which bullets are weakest, and what would you ask me to fix them?",
  "Tighten every bullet that wraps onto a second line by a word or two.",
];

const STATUS_TEXT: Record<Turn["status"], string> = {
  thinking: "Thinking",
  reading: "Reading",
  editing: "Editing your resume",
  fixing: "Fixing something that didn't fit",
  compiling: "Making the PDF",
  stopping: "Stopping",
};

function Reply({ message, current }: { message: Message; current: boolean }) {
  const { go } = useNav();
  const { changes = [], flags = [], remembered = [], problem, pages } = message.detail;
  return (
    <div className="msg msg-reply">
      {message.text && <Markdown text={message.text} />}
      {changes.length > 0 && (
        <section className="outcome" aria-label="What changed">
          <header>
            <strong>{plural(changes.length, "line")} changed</strong>
            {pages != null && pages > 1 && <span className="tag tag-warn">{pages} pages</span>}
            <span className="grow" />
            {current && <UndoButton />}
          </header>
          <Diff changes={changes} />
        </section>
      )}
      {flags.length > 0 && (
        <div className="aside" data-tone="warn">
          <CircleAlert size={15} aria-hidden="true" />
          <div>
            <strong>Check before you send it</strong>
            <ul>
              {flags.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {problem && (
        <div className="aside" data-tone="bad">
          <FileWarning size={15} aria-hidden="true" />
          <p>{problem}</p>
        </div>
      )}
      {remembered.length > 0 && (
        <div className="aside">
          <BookmarkPlus size={15} aria-hidden="true" />
          <p>
            Added to <button type="button" className="link" onClick={() => go({ screen: "about" })}>About me</button>: {remembered.join(" ")}
          </p>
        </div>
      )}
    </div>
  );
}

function UndoButton() {
  const { route } = useNav();
  if (route.screen !== "workspace") return null;
  const doc = route.doc;
  return (
    <button
      type="button"
      className="btn btn-s btn-quiet"
      onClick={async () => {
        const w = await attempt("That wasn't undone", () => api.undo(doc));
        if (w) putWorkspace(w);
      }}
    >
      <RotateCcw size={13} /> Undo
    </button>
  );
}

/** Asks for the description when an application has none, since there's nothing to tailor to without it. */
function PostingBox({ doc, url }: { doc: string; url: string }) {
  const [text, setText] = useState("");
  const save = async (tailor: boolean) => {
    const w = await attempt("The description wasn't saved", () => api.updatePosting(doc, text));
    if (!w) return;
    putWorkspace(w);
    if (tailor) void send(doc, TAILOR_PROMPT);
  };
  return (
    <div className="posting-box">
      <h3>Paste the job description</h3>
      <p>Many job sites don't let other programs read the page. Select all the text there, copy it, and paste it here.</p>
      <textarea rows={6} aria-label="Job description" placeholder="Paste the whole thing" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={!text.trim()} onClick={() => save(true)}>
          Tailor my resume
        </button>
        <button type="button" className="btn" disabled={!text.trim()} onClick={() => save(false)}>
          Just save it
        </button>
        {url && (
          <button type="button" className="btn btn-quiet" onClick={() => void attempt("The link didn't open", () => api.openUrl(url))}>
            <ExternalLink size={14} /> Open the posting
          </button>
        )}
      </div>
    </div>
  );
}

export default function Chat({ workspace, ask }: { workspace: Workspace; ask?: string }) {
  const { doc, messages } = workspace;
  const turn = useStore((s) => s.turns[doc]);
  const failed = useStore((s) => s.failed[doc]);
  const [text, setText] = useState(ask ?? "");
  const [pictures, setPictures] = useState<Picture[]>([]);
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  useEffect(() => {
    if (ask) setText(ask);
  }, [ask]);

  // A message that failed goes back into the box, unless something new is there already.
  useEffect(() => {
    if (!failed) return;
    setText((t) => t || failed.text);
    setPictures((p) => (p.length ? p : failed.pictures));
  }, [failed]);

  useLayoutEffect(() => {
    const el = log.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [messages, turn, failed]);

  const submit = (message: string, images: Picture[] = []) => {
    atEnd.current = true;
    void send(doc, message, images);
  };

  const ideas = doc === BASE ? BASE_IDEAS : JOB_IDEAS;
  const needsPosting = doc !== BASE && !workspace.posting;
  const quiet = !messages.length && !turn;

  return (
    <div className="chat">
      <div
        ref={log}
        className="chat-log"
        role="log"
        aria-label="Conversation"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <div className="chat-in">
          {quiet && needsPosting && <PostingBox doc={doc} url={workspace.application?.url ?? ""} />}
          {quiet && !needsPosting && (
            <div className="chat-start">
              <h2>{doc === BASE ? "This is the resume every application starts from." : "Ask for anything."}</h2>
              <p>
                Change a word, a section or the whole layout. Say it here, click a line on the page, or open the source. Every version is
                kept.
              </p>
              <ul className="ideas">
                {ideas.map((idea) => (
                  <li key={idea}>
                    <button type="button" onClick={() => submit(idea)}>
                      {idea}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="msg msg-user">
                {m.text}
              </div>
            ) : (
              <Reply key={m.id} message={m} current={m.version_id !== null && m.version_id === workspace.version} />
            ),
          )}
          {turn && (
            <>
              <div className="msg msg-user">
                {turn.text}
                {turn.pictures > 0 && <span className="msg-note">{plural(turn.pictures, "picture")}</span>}
              </div>
              <div className="msg msg-reply" aria-live="polite">
                {turn.reply && <Markdown text={turn.reply} />}
                <p className="working">
                  <span className="spinner" aria-hidden="true" />
                  {STATUS_TEXT[turn.reply && turn.status === "thinking" ? "editing" : turn.status]}
                </p>
              </div>
            </>
          )}
          {failed && failed.kind !== "stopped" && <Failure doc={doc} kind={failed.kind} message={failed.message} />}
        </div>
      </div>
      <div className="chat-foot">
        <Composer
          label="Message"
          placeholder={messages.length ? "Ask for a change, or ask a question" : "Tell it what to change, or paste a screenshot"}
          text={text}
          onText={(t) => {
            setText(t);
            forgetFailure(doc);
          }}
          pictures={pictures}
          onPictures={setPictures}
          busy={!!turn}
          onStop={() => void stop(doc)}
          focusKey={`${doc} ${ask ?? ""}`}
          onSend={() => {
            submit(text, pictures);
            setText("");
            setPictures([]);
          }}
        />
      </div>
    </div>
  );
}

/** Errors that Settings can fix come with a way there. */
const FIXED_IN_SETTINGS = new Set(["bad_key", "missing_key", "missing_provider", "claude_code_missing", "codex_missing", "not_signed_in", "ollama"]);

function Failure({ doc, kind, message }: { doc: string; kind: string; message: string }) {
  const { go } = useNav();
  return (
    <div className="aside" data-tone="bad" role="alert">
      <CircleAlert size={15} aria-hidden="true" />
      <div>
        <strong>That didn't go through</strong>
        <p>{message} Your message is back in the box.</p>
        <div className="row">
          {FIXED_IN_SETTINGS.has(kind) && (
            <button type="button" className="btn btn-s" onClick={() => go({ screen: "settings" })}>
              Open Settings
            </button>
          )}
          <button type="button" className="btn btn-s btn-quiet" onClick={() => forgetFailure(doc)}>
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}
