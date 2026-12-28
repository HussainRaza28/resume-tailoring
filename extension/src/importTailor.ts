/**
 * "Import from Tailor": read the profile the Tailor app exports (Settings,
 * Export for Autofill), work out what it would change, and merge it in.
 *
 * The resume is the source for what it holds: contact details, links, roles,
 * schools, skills and facts replace what's here when the file has them. What a
 * resume doesn't hold (address, work authorization, the common answers, the
 * self-identification answers, languages) is kept as it is. Nothing is saved
 * until the person presses Apply, and everything stays editable afterwards.
 */
import { type EducationEntry, type Profile, type WorkEntry, emptyEducation, emptyWork } from "./profile";

export const FORMAT = "tailor-autofill-profile";

export interface TailorExport {
  profile: Partial<Pick<Profile, "firstName" | "lastName" | "email" | "phone" | "linkedin" | "github" | "portfolio" | "websites" | "skills">> & {
    work?: Partial<WorkEntry>[];
    education?: Partial<EducationEntry>[];
  };
  facts: string[];
}

/** Read the exported file. Throws a message for the person when it isn't one. */
export function parseTailorExport(text: string): TailorExport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file isn't JSON. Export it again from Tailor: Settings, Export for Autofill.");
  }
  const d = data as { format?: string; version?: number; profile?: unknown; facts?: unknown };
  if (!d || d.format !== FORMAT || typeof d.profile !== "object" || d.profile === null) {
    throw new Error("That isn't a Tailor Autofill profile. Export one from Tailor: Settings, Export for Autofill.");
  }
  if ((d.version ?? 1) > 1) throw new Error("That profile is from a newer Tailor. Update the extension, then import it again.");
  const facts = Array.isArray(d.facts) ? d.facts.filter((f): f is string => typeof f === "string") : [];
  return { profile: d.profile as TailorExport["profile"], facts };
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && v.trim() !== "") : []);
const str = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/** The profile after the import. */
export function mergeImport(current: Profile, data: TailorExport): Profile {
  const p = data.profile;
  const next: Profile = structuredClone(current);
  for (const key of ["firstName", "lastName", "email", "phone", "linkedin", "github", "portfolio"] as const) {
    if (str(p[key])) next[key] = str(p[key]);
  }
  if (strings(p.websites).length) next.websites = strings(p.websites);
  if (strings(p.skills).length) next.skills = strings(p.skills);
  if (Array.isArray(p.work) && p.work.length) {
    next.work = p.work.map((w) => ({
      ...emptyWork(),
      title: str(w.title),
      company: str(w.company),
      location: str(w.location),
      current: Boolean(w.current),
      start: str(w.start),
      end: w.current ? "" : str(w.end),
      bullets: strings(w.bullets),
    }));
  }
  if (Array.isArray(p.education) && p.education.length) {
    next.education = p.education.map((e) => ({
      ...emptyEducation(),
      school: str(e.school),
      degree: str(e.degree),
      field: str(e.field),
      minor: str(e.minor),
      gpa: str(e.gpa),
      current: Boolean(e.current),
      start: str(e.start),
      end: str(e.end),
    }));
  }
  if (data.facts.length) next.facts = [...data.facts];
  return next;
}
