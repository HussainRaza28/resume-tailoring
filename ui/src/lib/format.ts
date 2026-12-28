/** Dates and amounts for the page. */

export function money(usd: number): string {
  return usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`;
}

/** Today as YYYY-MM-DD, by the clock on the wall. */
export function today(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "Dec 28", with the year when it isn't this one. */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  const year = d.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year });
}

/** How long ago something was: "just now", "12 min ago", "3 h ago", "yesterday", then the date. */
export function ago(iso: string, now = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 60 * 48) return "yesterday";
  return shortDate(iso, now);
}

/** Days from today to a date; negative when it has passed. */
export function daysUntil(day: string, now = new Date()): number {
  const at = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((at(day) - at(today(now))) / 86_400_000);
}

/** "today", "tomorrow", "in 4 days", "3 days late". */
export function dueLabel(day: string, now = new Date()): string {
  const n = daysUntil(day, now);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n > 1) return `in ${n} days`;
  return n === -1 ? "1 day late" : `${-n} days late`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
