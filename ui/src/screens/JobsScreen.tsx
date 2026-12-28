/** Open roles from the lists Tailor follows, newest first. */
import { memo, useEffect, useMemo, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { type Application, type Listing, STATUS_LABELS, api } from "../lib/api";
import { ago, plural } from "../lib/format";
import { type JobFilters, type JobKind, NO_FILTERS, filterListings, placeLabel, saveFilters, savedFilters } from "../lib/jobs";
import { attempt, markListing, openJobs, refreshJobs, useStore } from "../lib/store";
import { useOpenApplication } from "../lib/useOpen";
import { StatusDot } from "../ui/Status";

const PAGE = 60;
const KINDS: { id: JobKind; label: string }[] = [
  { id: "intern", label: "Internships" },
  { id: "new_grad", label: "New grad" },
  { id: "any", label: "All" },
];
const VISA: Record<string, string> = { citizens: "US citizens only", no: "No sponsorship", yes: "Sponsors visas" };

type RowProps = {
  x: Listing;
  isNew: boolean;
  status: keyof typeof STATUS_LABELS | undefined;
  mine: Set<string>;
  busy: boolean;
  onAct: (x: Listing, action: "save" | "tailor" | "applied") => void;
};

const Row = memo(function Row({ x, isNew, status, mine, busy, onAct }: RowProps) {
  const have = x.skills.filter((s) => mine.has(s.toLowerCase()));
  const extras = [x.pay, VISA[x.visa] ?? "", x.advanced_degree ? "Master's or PhD" : ""].filter(Boolean);
  return (
    <li className="job">
      <div className="job-main">
        <button type="button" className="job-title" title="Open the posting" onClick={() => void attempt("The link didn't open", () => api.openUrl(x.url))}>
          <strong>{x.company}</strong>
          <span>{x.role}</span>
        </button>
        <p>
          {placeLabel(x.locations)}
          {extras.map((e) => (
            <span key={e}>{e}</span>
          ))}
          {x.skills.length > 0 && (
            <span title={`Asks for ${x.skills.join(", ")}`}>
              {have.length ? `You have ${have.slice(0, 4).join(", ")}${have.length > 4 ? ` and ${have.length - 4} more` : ""}` : `Asks for ${x.skills.slice(0, 3).join(", ")}`}
            </span>
          )}
        </p>
      </div>
      <span className="job-when num">
        {isNew && <span className="new-dot" role="img" aria-label="New since your last visit" title="New since your last visit" />}
        {ago(x.posted_at || `${x.date_posted}T12:00:00`)}
      </span>
      <div className="job-actions">
        {status && status !== "saved" ? (
          <span className="job-status">
            <StatusDot status={status} /> {STATUS_LABELS[status]}
          </span>
        ) : (
          <>
            {status !== "saved" ? (
              <button type="button" className="btn btn-s btn-quiet" disabled={busy} onClick={() => onAct(x, "save")}>
                Save
              </button>
            ) : (
              <span className="job-status">
                <StatusDot status="saved" /> Saved
              </span>
            )}
            <button type="button" className="btn btn-s btn-quiet" disabled={busy} title="Mark it as applied" onClick={() => onAct(x, "applied")}>
              Applied
            </button>
          </>
        )}
        <button type="button" className="btn btn-s" disabled={busy} onClick={() => onAct(x, "tailor")}>
          {busy ? "Reading it" : status && status !== "saved" ? "Open" : "Tailor"}
        </button>
      </div>
    </li>
  );
});

export default function JobsScreen() {
  const jobs = useStore((s) => s.jobs);
  const refreshing = useStore((s) => s.jobsBusy);
  const applications = useStore((s) => s.applications);
  const [filters, setFilters] = useState(savedFilters);
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState<string | null>(null);
  const { open } = useOpenApplication();

  useEffect(() => void attempt("The listings couldn't be opened", openJobs), []);

  const change = (part: Partial<JobFilters>) => {
    const next = { ...filters, ...part };
    setFilters(next);
    setShown(PAGE);
    saveFilters(next);
  };

  const newIds = useMemo(() => new Set(jobs?.new_ids), [jobs?.new_ids]);
  const mine = useMemo(() => new Set((jobs?.my_skills ?? []).map((s) => s.toLowerCase())), [jobs?.my_skills]);
  const found = useMemo(() => filterListings(jobs?.listings ?? [], filters, newIds), [jobs?.listings, filters, newIds]);
  // An application made somewhere else in the app counts too.
  const statuses = useMemo(() => {
    const own = Object.fromEntries(applications.filter((a) => a.url).map((a) => [a.url, a.status]));
    return { ...jobs?.status_by_url, ...own };
  }, [applications, jobs?.status_by_url]);

  const act = async (x: Listing, action: "save" | "tailor" | "applied") => {
    setBusy(x.id);
    if (action === "applied") {
      const app = await attempt("It wasn't marked", () => api.markApplied(x.company, x.role, x.url));
      if (app) markListing(x.url, app);
    } else {
      const known: Application | undefined = applications.find((a) => a.url === x.url);
      const app = known ?? (await attempt("It wasn't saved", () => api.saveListing(x.company, x.role, x.url)));
      if (app && !known) markListing(x.url, app);
      if (app && action === "tailor") await open(app, { tailor: true });
    }
    setBusy(null);
  };

  const failed = jobs ? Object.entries(jobs.errors).map(([id, why]) => `${jobs.sources.find((s) => s.id === id)?.name ?? "The lists"}: ${why}`) : [];
  return (
    <div className="screen">
      <div className="wide">
        <header className="screen-head">
          <div className="grow">
            <h1>Jobs</h1>
            <p>
              {jobs?.fetched_at ? `${plural(found.length, "role")}, checked ${ago(jobs.fetched_at)}` : refreshing ? "Getting the lists for the first time" : "Nothing here yet"}
              {newIds.size > 0 && (
                <button type="button" className="link" aria-pressed={filters.fresh} onClick={() => change({ fresh: !filters.fresh })}>
                  {filters.fresh ? "Show all" : `${newIds.size.toLocaleString()} new since your last visit`}
                </button>
              )}
            </p>
          </div>
          <button type="button" className="btn" disabled={refreshing} onClick={() => void refreshJobs()}>
            <RefreshCw size={14} className={refreshing ? "turning" : undefined} /> {refreshing ? "Checking" : "Check now"}
          </button>
        </header>

        <div className="filters">
          <label className="search">
            <Search size={15} aria-hidden="true" />
            <input type="search" aria-label="Search jobs" placeholder="Company, role, place or skill" value={filters.search} onChange={(e) => change({ search: e.target.value })} />
          </label>
          <div className="segments" role="group" aria-label="Type">
            {KINDS.map((k) => (
              <button key={k.id} type="button" aria-pressed={filters.kind === k.id} onClick={() => change({ kind: k.id })}>
                {k.label}
              </button>
            ))}
          </div>
          <select className="input" aria-label="Posted" value={filters.days} onChange={(e) => change({ days: Number(e.target.value) })}>
            <option value={0}>Any time</option>
            <option value={1}>Since yesterday</option>
            <option value={3}>Last 3 days</option>
            <option value={7}>Last week</option>
            <option value={30}>Last month</option>
          </select>
          <select className="input" aria-label="List" value={filters.source} onChange={(e) => change({ source: e.target.value })}>
            <option value="">Every list</option>
            {jobs?.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={filters.usOnly} onChange={(e) => change({ usOnly: e.target.checked })} /> US only
          </label>
          <label className="check">
            <input type="checkbox" checked={filters.advanced} onChange={(e) => change({ advanced: e.target.checked })} /> Master's and PhD
          </label>
        </div>

        {failed.length > 0 && (
          <div className="aside" data-tone="warn">
            <div>
              <strong>Some lists didn't load, so theirs are from the last time they did.</strong>
              <ul>
                {failed.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {found.length > 0 ? (
          <ul className="jobs">
            {found.slice(0, shown).map((x) => (
              <Row key={x.id} x={x} isNew={newIds.has(x.id)} status={statuses[x.url]} mine={mine} busy={busy === x.id} onAct={act} />
            ))}
          </ul>
        ) : (
          <div className="screen-empty">
            {!jobs || (refreshing && !jobs.listings.length) ? (
              <>
                <span className="spinner" aria-hidden="true" />
                <p>Getting the lists</p>
              </>
            ) : jobs.listings.length ? (
              <>
                <h2>No roles match</h2>
                <p>Try fewer words, a longer time or another type.</p>
                <button type="button" className="btn" onClick={() => change(NO_FILTERS)}>
                  Clear the filters
                </button>
              </>
            ) : (
              <>
                <h2>No listings yet</h2>
                <p>They come from public lists on GitHub, so this needs an internet connection.</p>
              </>
            )}
          </div>
        )}
        {found.length > shown && (
          <button type="button" className="btn more" onClick={() => setShown(shown + PAGE)}>
            Show {Math.min(PAGE, found.length - shown)} more
          </button>
        )}
      </div>
    </div>
  );
}
