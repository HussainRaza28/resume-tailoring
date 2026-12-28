/** Every application and where it stands, as a list or a board. */
import { useMemo, useState } from "react";
import { ExternalLink, MoreHorizontal, Plus, Search, Trash2 } from "lucide-react";
import { APP_STATUSES, type AppStatus, type Application, STATUS_LABELS, api } from "../lib/api";
import { daysUntil, dueLabel, shortDate, today } from "../lib/format";
import { useNav } from "../lib/nav";
import { attempt, loadApplications, removeApplication, saveApplication, useStore } from "../lib/store";
import { useOpenApplication } from "../lib/useOpen";
import Dialog from "../ui/Dialog";
import Menu from "../ui/Menu";
import StatusMenu, { StatusDot } from "../ui/Status";

type View = "list" | "board";
const VIEW_KEY = "applications.view";

function FollowUp({ app }: { app: Application }) {
  if (!app.follow_up) return null;
  const n = daysUntil(app.follow_up);
  return (
    <span className="follow-up" data-late={n < 0} data-soon={n >= 0 && n <= 2}>
      Follow up {dueLabel(app.follow_up)}
    </span>
  );
}

function RowMenu({ app }: { app: Application }) {
  const remove = async () => {
    if (window.confirm(`Delete ${app.role || "this application"}${app.company ? ` at ${app.company}` : ""}, with its resume and conversation?`)) {
      await attempt("It wasn't deleted", () => removeApplication(app));
    }
  };
  return (
    <Menu
      label={`Actions for ${app.company}`}
      className="icon-btn icon-btn-s"
      items={[
        ...(app.url ? [{ label: "Open the posting", icon: <ExternalLink size={15} />, run: () => void attempt("The link didn't open", () => api.openUrl(app.url)) }] : []),
        { label: "Delete", icon: <Trash2 size={15} />, danger: true, run: () => void remove() },
      ]}
    >
      <MoreHorizontal size={15} />
    </Menu>
  );
}

function AddDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ company: "", role: "", date: today(), status: "applied" as AppStatus, url: "" });
  const change = (part: Partial<typeof form>) => setForm({ ...form, ...part });
  return (
    <Dialog title="Add an application" onClose={onClose}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await attempt("It wasn't added", () => api.addApplication(form.company, form.role, form.date, form.status, form.url))) {
            await loadApplications();
            onClose();
          }
        }}
      >
        <p>For one you sent without Tailor. To make a resume for a job, start from New application.</p>
        <label className="field">
          <span>Company</span>
          <input className="input" required autoFocus value={form.company} onChange={(e) => change({ company: e.target.value })} />
        </label>
        <label className="field">
          <span>Role</span>
          <input className="input" value={form.role} onChange={(e) => change({ role: e.target.value })} />
        </label>
        <label className="field">
          <span>Link</span>
          <input className="input" type="url" placeholder="https://" value={form.url} onChange={(e) => change({ url: e.target.value })} />
        </label>
        <div className="form-pair">
          <label className="field">
            <span>Status</span>
            <select className="input" value={form.status} onChange={(e) => change({ status: e.target.value as AppStatus })}>
              {APP_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" required value={form.date} onChange={(e) => change({ date: e.target.value })} />
          </label>
        </div>
        <footer>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!form.company.trim()}>
            Add
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

function Board({ apps, onOpen }: { apps: Application[]; onOpen: (a: Application) => void }) {
  const [over, setOver] = useState<AppStatus | null>(null);
  return (
    <div className="board">
      {APP_STATUSES.map((status) => {
        const column = apps.filter((a) => a.status === status);
        return (
          <section
            key={status}
            aria-label={STATUS_LABELS[status]}
            data-over={over === status}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const app = apps.find((a) => a.id === Number(e.dataTransfer.getData("text/plain")));
              if (app && app.status !== status) void saveApplication({ ...app, status });
            }}
          >
            <h2>
              <StatusDot status={status} /> {STATUS_LABELS[status]} <span className="num">{column.length}</span>
            </h2>
            <ul>
              {column.map((a) => (
                <li key={a.id} draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", String(a.id))}>
                  <button type="button" onClick={() => onOpen(a)}>
                    <strong>{a.company}</strong>
                    <span>{a.role}</span>
                    <span className="board-date">{a.follow_up ? <FollowUp app={a} /> : shortDate(a.date)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export default function ApplicationsScreen() {
  const applications = useStore((s) => s.applications);
  const { go } = useNav();
  const { open, opening } = useOpenApplication();
  const [view, setViewState] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === "board" ? "board" : "list"));
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);

  const setView = (v: View) => {
    setViewState(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return applications.filter((a) => {
      const text = `${a.company} ${a.role} ${a.notes}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [applications, search]);
  const listed = status ? found.filter((a) => a.status === status) : found;

  if (!applications.length) {
    return (
      <div className="screen">
        <div className="screen-empty">
          <h2>No applications yet</h2>
          <p>Paste a job on Home, or save one from Jobs. Each application keeps its own resume, conversation and history.</p>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => go({ screen: "home" })}>
              New application
            </button>
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              Add one you already sent
            </button>
          </div>
        </div>
        {adding && <AddDialog onClose={() => setAdding(false)} />}
      </div>
    );
  }

  return (
    <div className="screen">
      <div className={view === "board" ? "full" : "wide"}>
        <header className="screen-head">
          <h1 className="grow">Applications</h1>
          <label className="search">
            <Search size={15} aria-hidden="true" />
            <input type="search" aria-label="Search applications" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <div className="segments" role="group" aria-label="View">
            <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>
              List
            </button>
            <button type="button" aria-pressed={view === "board"} onClick={() => setView("board")}>
              Board
            </button>
          </div>
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            <Plus size={15} /> Add
          </button>
        </header>

        {view === "board" ? (
          <Board apps={found} onOpen={(a) => void open(a)} />
        ) : (
          <>
            <div className="status-filter" role="group" aria-label="Status">
              <button type="button" aria-pressed={status === null} onClick={() => setStatus(null)}>
                All <span className="num">{found.length}</span>
              </button>
              {APP_STATUSES.map((s) => (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}>
                  <StatusDot status={s} /> {STATUS_LABELS[s]} <span className="num">{found.filter((a) => a.status === s).length}</span>
                </button>
              ))}
            </div>
            <table className="apps">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Date</th>
                  <th>Next</th>
                  <th>
                    <span className="hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {listed.map((a) => (
                  <tr key={a.id} data-busy={opening === a.id}>
                    <td>
                      <button type="button" className="apps-open" onClick={() => void open(a)}>
                        {a.company || "No company yet"}
                      </button>
                    </td>
                    <td className="apps-role" title={a.role}>
                      {a.role}
                    </td>
                    <td>
                      <StatusMenu app={a} />
                    </td>
                    <td className="num">{shortDate(a.date)}</td>
                    <td>{opening === a.id ? "Reading the posting" : <FollowUp app={a} />}</td>
                    <td>
                      <RowMenu app={a} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!listed.length && <p className="none">Nothing here.</p>}
          </>
        )}
      </div>
      {adding && <AddDialog onClose={() => setAdding(false)} />}
    </div>
  );
}
