/** Where everything starts: one box for a link, a description or a screenshot, then what needs doing today. */
import { useEffect, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { type Picture, api } from "../lib/api";
import { ago, daysUntil, dueLabel, plural } from "../lib/format";
import { errorText } from "../lib/ipc";
import { forYou, placeLabel, savedFilters } from "../lib/jobs";
import { useNav } from "../lib/nav";
import { pickTexFile } from "../lib/platform";
import { TAILOR_PROMPT, attempt, loadApplications, markListing, openJobs, putApplication, saveApplication, send, setInfo, toast, useStore } from "../lib/store";
import { useOpenApplication } from "../lib/useOpen";
import Composer from "../workspace/Composer";

export default function HomeScreen() {
  const { go } = useNav();
  const { open } = useOpenApplication();
  const info = useStore((s) => s.info);
  const applications = useStore((s) => s.applications);
  const jobs = useStore((s) => s.jobs);
  const [text, setText] = useState("");
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [busy, setBusy] = useState<"tailor" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => void openJobs().catch(() => undefined), []);

  const submit = async (tailor: boolean) => {
    setBusy(tailor ? "tailor" : "save");
    setError(null);
    try {
      const added = await api.quickAdd(text, pictures);
      setText("");
      setPictures([]);
      added.forEach(putApplication);
      if (added.length !== 1 || !tailor) {
        toast({ title: added.length === 1 ? `Saved ${added[0].company || "it"}` : `Saved ${plural(added.length, "job")}`, body: "They're in Applications." });
        return;
      }
      const app = await api.openApplication(added[0].id);
      putApplication(app);
      const w = await api.workspace(app.run_id!);
      if (w.posting) void send(app.run_id!, TAILOR_PROMPT);
      go({ screen: "workspace", doc: app.run_id! });
    } catch (e) {
      setError(errorText(e));
      void loadApplications().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  };

  const due = useMemo(() => applications.filter((a) => a.follow_up && a.status === "applied" && daysUntil(a.follow_up) <= 1).sort((a, b) => a.follow_up.localeCompare(b.follow_up)), [applications]);
  const fresh = useMemo(() => (jobs ? forYou(jobs.listings, jobs.my_skills, savedFilters().kind, (url) => url in jobs.status_by_url, 6) : []), [jobs]);

  const empty = !text.trim() && !pictures.length;
  return (
    <div className="screen">
      <div className="home">
        <h1>What are you applying to?</h1>
        <Composer
          label="Job link, description or screenshot"
          placeholder="Paste a link, a job description, or a screenshot of a story or a post"
          text={text}
          onText={setText}
          pictures={pictures}
          onPictures={setPictures}
          onSend={() => void submit(true)}
          busy={busy !== null}
          rows={3}
          maxHeight={320}
          actions={
            <>
              <button type="button" className="btn" disabled={empty || busy !== null} onClick={() => void submit(false)}>
                {busy === "save" ? "Saving" : "Save for later"}
              </button>
              <button type="button" className="btn btn-primary" disabled={empty || busy !== null || !info?.has_resume} onClick={() => void submit(true)}>
                {busy === "tailor" ? "Reading it" : "Tailor my resume"}
              </button>
            </>
          }
        />
        {error && (
          <p className="error-line" role="alert">
            {error}
          </p>
        )}
        {info && !info.has_resume && <Setup />}
        {info?.has_resume && !info.has_about && (
          <div className="nudge">
            <div className="grow">
              <strong>Bring over what your other chat knows about you</strong>
              <p>One copy and one paste, and every resume here starts with your projects, your numbers and how you like to write.</p>
            </div>
            <button type="button" className="btn" onClick={() => go({ screen: "about" })}>
              Set up About me
            </button>
          </div>
        )}

        {due.length > 0 && (
          <section className="home-list">
            <h2>Follow up</h2>
            <ul className="rows">
              {due.map((a) => (
                <li key={a.id}>
                  <button type="button" className="row-main" onClick={() => void open(a, { ask: "Write a short follow-up message about this application." })}>
                    <strong>{a.company}</strong>
                    <span>{a.role}</span>
                  </button>
                  <span className="row-note" data-late={daysUntil(a.follow_up) < 0}>
                    {dueLabel(a.follow_up)}
                  </span>
                  <button type="button" className="btn btn-s" onClick={() => void saveApplication({ ...a, follow_up: "" })}>
                    Done
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {fresh.length > 0 && (
          <section className="home-list">
            <div className="section-head">
              <h2>New roles that fit</h2>
              <button type="button" className="link" onClick={() => go({ screen: "jobs" })}>
                All jobs <ArrowRight size={13} />
              </button>
            </div>
            <ul className="rows">
              {fresh.map((x) => (
                <li key={x.id}>
                  <button type="button" className="row-main" title="Open the posting" onClick={() => void attempt("The link didn't open", () => api.openUrl(x.url))}>
                    <strong>{x.company}</strong>
                    <span>{x.role}</span>
                  </button>
                  <span className="row-note">{placeLabel(x.locations)}</span>
                  <span className="row-note num">{ago(x.posted_at || `${x.date_posted}T12:00:00`)}</span>
                  <button
                    type="button"
                    className="btn btn-s"
                    onClick={async () => {
                      const app = await attempt("It wasn't saved", () => api.saveListing(x.company, x.role, x.url));
                      if (app) markListing(x.url, app);
                    }}
                  >
                    Save
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

/** Shown until there's a resume to work from. */
function Setup() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="nudge">
      <div className="grow">
        <strong>Start with your resume</strong>
        <p>Choose the LaTeX file you use now. If yours is on Overleaf, download the source and pick the .tex file.</p>
      </div>
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={async () => {
          const path = await pickTexFile();
          if (!path) return;
          setBusy(true);
          const info = await attempt("That resume wasn't added", () => api.importBaseResume(path));
          setBusy(false);
          if (info) setInfo(info);
        }}
      >
        Choose a .tex file
      </button>
    </div>
  );
}
