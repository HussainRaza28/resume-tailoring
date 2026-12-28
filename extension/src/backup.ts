/**
 * Backup files. Chrome deletes an extension's storage when the extension is
 * removed, so the profile is also kept as a file in Downloads: written by the
 * service worker after a change (background.ts), or by hand from the profile
 * page. Opening one brings everything back.
 */
import { type Version, addVersion, mergeHistories } from "./history";
import { type Profile, type Store, type StoredResume, chromeStore, withDefaults } from "./profile";
import type { Settings } from "./settings";

export const FORMAT = "tailor-autofill-backup";

export interface Backup {
  format: typeof FORMAT;
  version: 1;
  savedAt: string;
  profile: Profile;
  resume: StoredResume | null;
  history: Version[];
  settings: Partial<Settings>;
}

/** Everything worth keeping, from storage. */
export async function makeBackup(store: Store = chromeStore(), now = new Date()): Promise<Backup> {
  const got = await store.get(["profile", "resume", "history", "settings"]);
  return {
    format: FORMAT,
    version: 1,
    savedAt: now.toISOString(),
    profile: withDefaults(got.profile as Partial<Profile> | undefined),
    resume: (got.resume as StoredResume | undefined) ?? null,
    history: (got.history as Version[] | undefined) ?? [],
    settings: (got.settings as Partial<Settings> | undefined) ?? {},
  };
}

/**
 * The backup as text no longer than ``limit``, for a download made from a
 * data: address, which Chrome cuts off at 2 MB. Older versions go first, then
 * the resume, which is easy to pick again. The profile is always in it.
 */
export function backupText(backup: Backup, limit = Infinity): string {
  for (const [history, resume] of [
    [backup.history, backup.resume],
    [backup.history.slice(0, 20), backup.resume],
    [[], backup.resume],
    [backup.history.slice(0, 20), null],
  ] as const) {
    const text = JSON.stringify({ ...backup, history, resume });
    if (text.length <= limit) return text;
  }
  return JSON.stringify({ ...backup, history: [], resume: null });
}

/**
 * Read a backup file, or null when the file is something else. A bare copy of
 * the extension's storage counts too: that's how a profile leaves version
 * 1.0, which had no backups.
 */
export function readBackup(text: string): Backup | null {
  let data: Partial<Backup> | null;
  try {
    data = JSON.parse(text) as Partial<Backup> | null;
  } catch {
    return null;
  }
  const isBackup = data?.format === FORMAT || (data && !data.format && typeof data.profile === "object" && data.profile !== null);
  if (!data || !isBackup) return null;
  if ((data.version ?? 1) > 1) throw new Error("That backup is from a newer Tailor Autofill. Update the extension, then open it again.");
  const history = Array.isArray(data.history) ? data.history.filter((v) => typeof v?.at === "number" && v.profile) : [];
  return {
    format: FORMAT,
    version: 1,
    savedAt: data.savedAt ?? "",
    profile: withDefaults(data.profile),
    resume: data.resume?.dataUrl ? data.resume : null,
    history: history.map((v) => ({ ...v, profile: withDefaults(v.profile) })),
    settings: data.settings ?? {},
  };
}

/** Bring a backup back. The profile it replaces stays in the history, and a resume already here stays when the file has none. */
export async function restoreBackup(backup: Backup, store: Store = chromeStore()): Promise<void> {
  const got = await store.get(["profile", "resume", "history", "settings"]);
  const current = got.profile as Profile | undefined;
  const mine = (got.history as Version[] | undefined) ?? [];
  const kept = current ? addVersion(mine, current, current, "Edited") : mine;
  const history = addVersion(mergeHistories(kept, backup.history), undefined, backup.profile, "Restored from a backup file");
  await store.set({
    profile: backup.profile,
    history,
    settings: { ...((got.settings as object | undefined) ?? {}), ...backup.settings },
    ...(backup.resume ? { resume: backup.resume } : {}),
  });
}

/**
 * One file a month for each install. The tag keeps a fresh install, whose
 * profile is still empty, from writing over the backup it's about to need.
 */
export function backupPath(tag: string, now = new Date()): string {
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return `Tailor Autofill/Autofill backup ${month} ${tag}.json`;
}

/** Whether there's anything in a profile worth a file. */
export function hasContent(p: Profile): boolean {
  return Boolean(p.firstName || p.lastName || p.email || p.work.length || p.education.length || p.answers.length);
}
