/** The job behind an application: its details, the words it asks for, notes and the description. */
import { useEffect, useState } from "react";
import { Check, ExternalLink, Plus } from "lucide-react";
import { type Application, type SkillStatus, type Workspace, api } from "../lib/api";
import { attempt, putWorkspace, saveApplication } from "../lib/store";
import StatusMenu from "../ui/Status";

const TIERS: { id: SkillStatus["tier"]; label: string }[] = [
  { id: "required", label: "Required" },
  { id: "preferred", label: "Preferred" },
  { id: "mentioned", label: "Mentioned" },
];

/** A text field that saves when you leave it. */
function Field({ label, value, onSave, type = "text", placeholder }: { label: string; value: string; onSave: (v: string) => void; type?: string; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        type={type}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          if (type === "date") onSave(e.target.value);
        }}
        onBlur={() => type !== "date" && draft.trim() !== value && onSave(draft.trim())}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
    </label>
  );
}

function Notes({ app }: { app: Application }) {
  const [draft, setDraft] = useState(app.notes);
  useEffect(() => setDraft(app.notes), [app.notes]);
  return (
    <label className="field">
      <span>Notes</span>
      <textarea
        className="input"
        rows={3}
        placeholder="Who referred you, what the recruiter said, interview times"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== app.notes && void saveApplication({ ...app, notes: draft })}
      />
    </label>
  );
}

function Keywords({ skills, onAsk }: { skills: SkillStatus[]; onAsk: (text: string) => void }) {
  const missing = skills.filter((s) => s.addable).map((s) => s.skill);
  return (
    <section>
      <div className="section-head">
        <h3>What the posting asks for</h3>
        {missing.length > 0 && (
          <button type="button" className="btn btn-s" onClick={() => onAsk(`Work these in where they're true: ${missing.join(", ")}.`)}>
            Work in what I have
          </button>
        )}
      </div>
      {TIERS.map((tier) => {
        const group = skills.filter((s) => s.tier === tier.id);
        return group.length ? (
          <div key={tier.id} className="keywords">
            <span>{tier.label}</span>
            <ul>
              {group.map((s) => (
                <li key={s.skill} data-state={s.covered ? "on" : s.addable ? "have" : "off"}>
                  {s.covered ? (
                    <>
                      <Check size={13} aria-label="On this resume:" /> {s.skill}
                    </>
                  ) : s.addable ? (
                    <button type="button" title="You have this. Add it to this resume." onClick={() => onAsk(`Add ${s.skill} where it's true.`)}>
                      <Plus size={13} aria-hidden="true" /> {s.skill}
                    </button>
                  ) : (
                    s.skill
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null;
      })}
      <p className="faint">A check means this resume shows it. A plus means your resume or notes say you have it. The rest isn't anywhere yet.</p>
    </section>
  );
}

export default function JobView({ workspace, app, onAsk }: { workspace: Workspace; app: Application; onAsk: (text: string) => void }) {
  const { doc, posting, coverage } = workspace;
  const [draft, setDraft] = useState(posting);
  useEffect(() => setDraft(posting), [posting]);
  const save = (change: Partial<Application>) => void saveApplication({ ...app, ...change });

  return (
    <div className="job-view">
      <section className="job-fields">
        <Field label="Company" value={app.company} onSave={(company) => save({ company })} />
        <Field label="Role" value={app.role} onSave={(role) => save({ role })} />
        <div className="field">
          <span>Status</span>
          <StatusMenu app={app} />
        </div>
        <Field label={app.status === "saved" || app.status === "tailored" ? "Added" : "Applied"} type="date" value={app.date} onSave={(date) => date && save({ date })} />
        <Field label="Follow up" type="date" value={app.follow_up} onSave={(follow_up) => save({ follow_up })} />
        <div className="field-link">
          <Field label="Link" value={app.url} placeholder="https://" onSave={(url) => save({ url })} />
          {app.url && (
            <button type="button" className="icon-btn" aria-label="Open the posting" title="Open the posting" onClick={() => void attempt("The link didn't open", () => api.openUrl(app.url))}>
              <ExternalLink size={15} />
            </button>
          )}
        </div>
        <Notes app={app} />
      </section>
      {coverage && coverage.skills.length > 0 && <Keywords skills={coverage.skills} onAsk={onAsk} />}
      <section>
        <div className="section-head">
          <h3>Description</h3>
          {draft !== posting && (
            <button
              type="button"
              className="btn btn-s btn-primary"
              onClick={async () => {
                const w = await attempt("The description wasn't saved", () => api.updatePosting(doc, draft));
                if (w) putWorkspace(w);
              }}
            >
              Save
            </button>
          )}
        </div>
        <textarea className="input posting" aria-label="Job description" rows={18} placeholder="Paste the job description here" value={draft} onChange={(e) => setDraft(e.target.value)} />
      </section>
    </div>
  );
}
