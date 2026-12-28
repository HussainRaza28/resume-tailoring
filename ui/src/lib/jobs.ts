/** Searching and filtering the job listings, in the page. */
import type { Listing } from "./api";

export type JobKind = "intern" | "new_grad" | "any";
export type JobFilters = {
  search: string;
  kind: JobKind;
  source: string;
  /** Days since it was posted, or 0 for any time. */
  days: number;
  usOnly: boolean;
  /** Master's and PhD roles. */
  advanced: boolean;
  /** Only roles seen since the last visit. */
  fresh: boolean;
};

export const NO_FILTERS: JobFilters = { search: "", kind: "intern", source: "", days: 0, usOnly: true, advanced: false, fresh: false };

const FILTERS_KEY = "jobs.filters";

/** The filters of the last visit. A search and the New filter start fresh each time. */
export function savedFilters(): JobFilters {
  try {
    return { ...NO_FILTERS, ...JSON.parse(localStorage.getItem(FILTERS_KEY) ?? "{}"), search: "", fresh: false };
  } catch {
    return NO_FILTERS;
  }
}

export const saveFilters = (f: JobFilters) => localStorage.setItem(FILTERS_KEY, JSON.stringify(f));

/** Every word has to be somewhere in the listing; a minus in front keeps listings with it out. */
export function matches(x: Listing, search: string): boolean {
  const words = search.toLowerCase().split(/[\s,]+/).filter((w) => w && w !== "-");
  if (!words.length) return true;
  const text = `${x.company} ${x.role} ${x.locations.join(" ")} ${x.skills.join(" ")}`.toLowerCase();
  return words.every((w) => (w.startsWith("-") ? !text.includes(w.slice(1)) : text.includes(w)));
}

export function filterListings(listings: Listing[], f: JobFilters, newIds: Set<string>, now = new Date()): Listing[] {
  const since = f.days ? new Date(now.getTime() - f.days * 86_400_000).toISOString().slice(0, 10) : "";
  return listings.filter(
    (x) =>
      (f.kind === "any" || x.new_grad === (f.kind === "new_grad")) &&
      (!f.source || x.sources.includes(f.source)) &&
      (!since || x.date_posted >= since) &&
      (!f.usOnly || x.us) &&
      (f.advanced || !x.advanced_degree) &&
      (!f.fresh || newIds.has(x.id)) &&
      matches(x, f.search),
  );
}

/**
 * A few recent roles worth opening first: ones picked by a person, then the
 * most skills in common, then the newest. One per company.
 */
export function forYou(listings: Listing[], mySkills: string[], kind: JobKind, taken: (url: string) => boolean, count: number, now = new Date()): Listing[] {
  const mine = new Set(mySkills.map((s) => s.toLowerCase()));
  const score = (x: Listing) => (x.sources.includes("zero2sudo") ? 3 : 0) + (x.skills.length ? x.skills.filter((s) => mine.has(s.toLowerCase())).length : 1);
  const companies = new Set<string>();
  return filterListings(listings, { ...NO_FILTERS, kind, days: 3 }, new Set(), now)
    .filter((x) => !taken(x.url) && score(x) > 0)
    .map((x) => ({ x, score: score(x) }))
    .sort((a, b) => b.score - a.score || b.x.date_posted.localeCompare(a.x.date_posted))
    .filter(({ x }) => !companies.has(x.company.toLowerCase()) && companies.add(x.company.toLowerCase()))
    .slice(0, count)
    .map(({ x }) => x);
}

/** "New York, NY" for one place, "New York, NY and 2 more" for several. */
export function placeLabel(locations: string[]): string {
  const short = locations.map((l) => l.replace(/, (United States|USA|US)$/i, ""));
  if (!short.length) return "";
  return short.length === 1 ? short[0] : `${short[0]} and ${short.length - 1} more`;
}
