/** What's different between two versions of a profile, field by field, for the import preview and the version history. */
import { type EducationEntry, type Profile, type SavedAnswer, type WorkEntry, monthParts } from "./profile";
import { SECTIONS } from "./profileForm";

export interface Change {
  label: string;
  was: string;
  now: string;
}

/** "2025-06" as "Jun 2025". */
function shortDate(value: string): string {
  const { monthName, year } = monthParts(value);
  return monthName && year ? `${monthName.slice(0, 3)} ${year}` : year;
}

function workLine(w: WorkEntry): string {
  const dates = [shortDate(w.start), w.current ? "now" : shortDate(w.end)].filter(Boolean).join(" to ");
  return [w.title, w.company, dates].filter(Boolean).join(" · ") + (w.bullets.length ? ` (${w.bullets.length} bullets)` : "");
}

function schoolLine(e: EducationEntry): string {
  return [e.school, [e.degree, e.field].filter(Boolean).join(", "), shortDate(e.end)].filter(Boolean).join(" · ");
}

const plain = (value: unknown): string => (typeof value === "boolean" ? (value ? "Yes" : "No") : String(value ?? ""));

export function changes(before: Profile, after: Profile): Change[] {
  const out: Change[] = [];
  const add = (label: string, was: string, now: string) => {
    if (was !== now) out.push({ label, was, now });
  };
  const rows = <T,>(label: string, a: T[], b: T[], line: (x: T) => string) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (JSON.stringify(a[i]) === JSON.stringify(b[i])) continue;
      out.push({ label: `${label} ${i + 1}`, was: a[i] ? line(a[i]) : "", now: b[i] ? line(b[i]) : "Removed" });
    }
  };
  for (const section of SECTIONS) {
    if ("list" in section) {
      if (section.list === "work") rows("Role", before.work, after.work, workLine);
      else if (section.list === "education") rows("School", before.education, after.education, schoolLine);
      else if (section.list === "languages") rows("Language", before.languages, after.languages, (l) => `${l.language}, ${l.level}`);
      else answers(before.answers, after.answers, add);
      continue;
    }
    for (const field of section.fields) {
      const label = field.short ?? field.label.replace(/\?$/, "");
      if (field.type === "question") add(label, before.questions[field.key], after.questions[field.key]);
      else if (field.type === "demographic") add(label, before.demographics[field.key], after.demographics[field.key]);
      else if (field.type === "list") {
        const [a, b] = [before[field.key], after[field.key]];
        // Notes are whole sentences: one to a line, where skills read better as a row.
        const between = field.key === "facts" ? "\n" : ", ";
        add(label, a.join(between), b.join(between));
      } else add(label, plain(before[field.key]), plain(after[field.key]));
    }
  }
  return out;
}

/** Saved answers are told apart by their question, so removing one doesn't show every later one as changed. */
function answers(before: SavedAnswer[], after: SavedAnswer[], add: (label: string, was: string, now: string) => void): void {
  const was = new Map(before.map((a) => [a.question, a.answer]));
  const now = new Map(after.map((a) => [a.question, a.answer]));
  for (const question of new Set([...was.keys(), ...now.keys()])) add(question || "A new question", was.get(question) ?? "", now.has(question) ? now.get(question)! : "Removed");
}
