/**
 * What the person sees after Autofill: one line ("Filled 14 fields, 3 left
 * for you, 1 didn't stick, 2 filled but not accepted") and an outline on every
 * field left for them. An outline goes away once its field is answered.
 * "Details" in the banner lists the fields by label under Filled, Skipped,
 * Didn't stick, Filled but not accepted and Left for you, and
 * the same list goes to the console as a collapsed group. Only labels are
 * listed, never what was typed.
 *
 * The banner sits in a shadow root so the page's styles can't change it.
 */
import type { FillReport } from "./fill/engine";

const HOST_ID = "tailor-autofill-summary";
// Amber, for fields left for the person. It has to show on any page.
const OUTLINE = "2px solid #e09a1f";

/** The app's colors, for the button and banner drawn into job sites' pages. */
export const PAGE_STYLE = `
  :host { --font: "Hanken Grotesk Variable", "Hanken Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif;
          --surface: #ffffff; --ink: #161a24; --ink-2: #4b5263; --line: #e3e5eb; --hover: rgb(22 26 36 / 0.06); --accent: #2b50e0;
          --good: #14754a; --warn: #b26a00; --primary: #1a2030; --primary-hover: #2a3146; --on-primary: #ffffff;
          --shadow: 0 0 0 1px rgb(22 26 36 / 0.08), 0 4px 8px -2px rgb(22 26 36 / 0.08), 0 16px 40px -8px rgb(22 26 36 / 0.28); }
  @media (prefers-color-scheme: dark) {
    :host { --surface: #20242d; --ink: #e9ebf1; --ink-2: #b3b9c7; --line: #3b4150; --hover: rgb(233 235 241 / 0.08); --accent: #8ba2ff;
            --good: #6fcf9f; --warn: #e9b366; --primary: #e9ebf1; --primary-hover: #ffffff; --on-primary: #161a24;
            --shadow: 0 0 0 1px rgb(233 235 241 / 0.12), 0 16px 40px -8px rgb(0 0 0 / 0.6); }
  }`;

type Summary = Pick<FillReport, "filled" | "left"> & Partial<Pick<FillReport, "skipped" | "failed" | "notAccepted" | "saved" | "labels">>;

export function summaryText(report: Summary): string {
  const filled = report.filled.length;
  const failed = report.failed?.length ?? 0;
  const notAccepted = report.notAccepted?.length ?? 0;
  // Fields that didn't stick, or that the page didn't accept, are left for the person too, but counted on their own.
  const left = report.left.length - failed - notAccepted;
  const fields = (n: number) => `${n} field${n === 1 ? "" : "s"}`;
  if (!filled && !left && !failed && !notAccepted) return "No form fields found on this page.";
  const parts = [`Filled ${fields(filled)}`];
  if (left) parts.push(`${left} left for you`);
  if (failed) parts.push(`${failed} didn't stick`);
  if (notAccepted) parts.push(`${notAccepted} filled but not accepted`);
  return parts.join(", ");
}

export interface ReportGroup {
  title: string;
  labels: string[];
}

/** The fields in a report by outcome, each as its label. */
export function reportGroups(report: Summary): ReportGroup[] {
  const name = (el: HTMLElement) => report.labels?.get(el) || el.getAttribute("name") || el.id || el.tagName.toLowerCase();
  const own = new Set([...(report.failed ?? []), ...(report.notAccepted ?? [])]);
  const saved = new Set(report.saved ?? []);
  return [
    { title: "From your saved answers", labels: (report.saved ?? []).map(name) },
    { title: "Filled", labels: report.filled.filter((el) => !saved.has(el)).map(name) },
    { title: "Skipped", labels: (report.skipped ?? []).map(name) },
    { title: "Didn't stick", labels: (report.failed ?? []).map(name) },
    { title: "Filled but not accepted", labels: (report.notAccepted ?? []).map(name) },
    { title: "Left for you", labels: report.left.filter((el) => !own.has(el)).map(name) },
  ].filter((g) => g.labels.length);
}

/** The report as a collapsed console group, for checking a run in DevTools. */
export function logReport(report: Summary): void {
  console.groupCollapsed(`Tailor Autofill: ${summaryText(report)}`);
  for (const group of reportGroups(report)) console.log(`${group.title} (${group.labels.length}):\n  ${group.labels.join("\n  ")}`);
  console.groupEnd();
}

/** Outline the fields left for the person, and drop each outline once it's answered. */
export function highlight(elements: HTMLElement[]): void {
  for (const el of elements) {
    // A hidden file input can't show an outline; its visible container can.
    const target = el instanceof HTMLInputElement && el.type === "file" && el.style.display === "none" ? (el.parentElement ?? el) : el;
    target.dataset.tailorLeft = "true";
    target.style.outline = OUTLINE;
    target.style.outlineOffset = "2px";
    const clear = () => {
      target.style.outline = "";
      target.style.outlineOffset = "";
      delete target.dataset.tailorLeft;
    };
    el.addEventListener("input", clear, { once: true });
    el.addEventListener("change", clear, { once: true });
  }
}

/** Debug mode's part of the banner: whether the report is on the clipboard, and a button to copy it again. */
export interface DebugCopy {
  copied: boolean;
  copy: () => Promise<boolean>;
}

/** Show the summary line in the corner of the page until it's closed or 12 seconds pass. */
export function showSummary(doc: Document, report: Summary, debug?: DebugCopy): HTMLElement {
  doc.getElementById(HOST_ID)?.remove();
  const host = doc.createElement("div");
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>${PAGE_STYLE}
      .wrap { position: fixed; right: 20px; bottom: 72px; z-index: 2147483647; width: 320px; max-width: calc(100vw - 40px); box-sizing: border-box;
              border-radius: 12px; background: var(--surface); color: var(--ink); box-shadow: var(--shadow); font: 400 13px/1.45 var(--font);
              transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 180ms cubic-bezier(0.23, 1, 0.32, 1); }
      @starting-style { .wrap { opacity: 0; transform: translateY(6px); } }
      @media (prefers-reduced-motion: reduce) { .wrap { transition: none; } }
      .box { display: flex; gap: 10px; align-items: center; padding: 12px 10px 12px 16px; font-size: 14px; font-weight: 600; }
      .text { flex: 1; }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); flex: none; }
      .done .dot { background: var(--good); }
      button { width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent; color: var(--ink-2);
               font: 400 18px/1 var(--font); cursor: pointer; }
      button:hover { background: var(--hover); color: var(--ink); }
      button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
      details { max-height: 46vh; overflow: auto; padding: 10px 16px; border-top: 1px solid var(--line); color: var(--ink-2); overflow-wrap: anywhere; }
      summary { cursor: pointer; color: var(--ink); font-weight: 500; }
      h4 { margin: 12px 0 2px; font-size: 13px; font-weight: 600; color: var(--ink); }
      ul { margin: 0; padding-left: 18px; }
      .debug { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 10px 8px 16px;
               border-bottom: 1px solid var(--line); color: var(--ink-2); }
      .debug button { width: auto; padding: 0 10px; font-size: 13px; font-weight: 500; color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); }
    </style>
    <div class="wrap">
      <div class="box" role="status"><span class="dot"></span><span class="text"></span><button type="button" aria-label="Close">×</button></div>
    </div>`;
  const box = root.querySelector(".box")!;
  box.classList.toggle("done", report.left.length === 0);
  root.querySelector(".text")!.textContent = summaryText(report);
  root.querySelector("button")!.addEventListener("click", () => host.remove());
  // The fields by label, under a Details toggle. Built with text nodes: labels come from the page.
  const groups = reportGroups(report);
  // A debug run keeps the banner up: its report may still need copying.
  const timer = debug ? undefined : setTimeout(() => host.remove(), 12_000);
  if (debug) {
    const row = doc.createElement("div");
    row.className = "debug";
    const note = doc.createElement("span");
    note.textContent = debug.copied ? "Debug report copied." : "Debug report ready.";
    const again = doc.createElement("button");
    again.type = "button";
    again.textContent = "Copy debug report";
    again.addEventListener("click", async () => {
      note.textContent = (await debug.copy()) ? "Debug report copied." : "Couldn't copy; it's in the console.";
    });
    row.append(note, again);
    root.querySelector(".wrap")!.prepend(row);
  }
  if (groups.length) {
    const details = doc.createElement("details");
    const summary = doc.createElement("summary");
    summary.textContent = "Details";
    details.append(summary);
    for (const group of groups) {
      const heading = doc.createElement("h4");
      heading.textContent = `${group.title} (${group.labels.length})`;
      const list = doc.createElement("ul");
      for (const label of group.labels) {
        const item = doc.createElement("li");
        item.textContent = label;
        list.append(item);
      }
      details.append(heading, list);
    }
    // Opening the list keeps the banner up until it's closed.
    details.addEventListener("toggle", () => clearTimeout(timer));
    root.querySelector(".wrap")!.append(details);
  }
  doc.body.append(host);
  return host;
}

const NOTE_ID = "tailor-autofill-note";

/** A line in the corner that goes away by itself: an answer was saved. */
export function showNote(doc: Document, text: string): void {
  doc.getElementById(NOTE_ID)?.remove();
  const host = doc.createElement("div");
  host.id = NOTE_ID;
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>${PAGE_STYLE}
      p { position: fixed; right: 20px; bottom: 72px; z-index: 2147483647; box-sizing: border-box; max-width: min(320px, calc(100vw - 40px)); margin: 0; padding: 10px 14px;
          border-radius: 10px; background: var(--surface); color: var(--ink); box-shadow: var(--shadow); font: 500 13px/1.4 var(--font); }
    </style><p role="status"></p>`;
  root.querySelector("p")!.textContent = text;
  doc.body.append(host);
  // The note sits over the summary, which has been read by the time an answer is typed.
  doc.getElementById(HOST_ID)?.remove();
  setTimeout(() => host.remove(), 4_000);
}
