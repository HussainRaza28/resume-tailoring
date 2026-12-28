/**
 * The profile's version history: every state it has been in, newest first, so
 * nothing typed in can be lost to a mistake, an import or an update.
 *
 * The page saves while the person types, so changes made in one sitting become
 * one version. Removing something always starts a new one: the version before
 * it still has what was removed.
 */
import type { Profile } from "./profile";

export interface Version {
  /** When it was last saved, in milliseconds. */
  at: number;
  /** When the sitting it belongs to began. */
  since: number;
  /** What made it: "Edited", "Imported from Tailor", "Restored". */
  what: string;
  profile: Profile;
}

const SITTING_MS = 10 * 60_000;
export const KEEP = 200;

const LISTS = ["work", "education", "languages", "answers", "skills", "websites", "facts"] as const;

function removes(before: Profile, after: Profile): boolean {
  if (LISTS.some((key) => (before[key]?.length ?? 0) > (after[key]?.length ?? 0))) return true;
  return Object.entries(before).some(([key, value]) => typeof value === "string" && value !== "" && after[key as keyof Profile] === "");
}

/** The history once ``after`` is saved over ``before``. Unchanged when they're the same. */
export function addVersion(history: Version[], before: Profile | undefined, after: Profile, what: string, now = Date.now()): Version[] {
  let versions = history;
  if (!versions.length && before) versions = [{ at: now - 1, since: 0, what: "Before version history", profile: before }];
  const last = versions[0];
  if (last && JSON.stringify(last.profile) === JSON.stringify(after)) return versions;
  const sameSitting = last && last.what === what && now - last.since < SITTING_MS && !removes(last.profile, after);
  const next: Version = { at: last ? Math.max(now, last.at + 1) : now, since: sameSitting ? last.since : now, what, profile: after };
  return [next, ...(sameSitting ? versions.slice(1) : versions)].slice(0, KEEP);
}

/** Two histories as one, newest first, for a backup restored over a profile that has its own. */
export function mergeHistories(a: Version[], b: Version[]): Version[] {
  const each = new Map([...b, ...a].map((v) => [`${v.at} ${JSON.stringify(v.profile)}`, v]));
  return [...each.values()].sort((x, y) => y.at - x.at).slice(0, KEEP);
}
