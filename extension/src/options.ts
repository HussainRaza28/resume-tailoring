/**
 * The profile page. It saves while the person types: there's no Save button to
 * forget, and every state is kept in the versions at the bottom.
 */
import type { SaveMessage } from "./background";
import { backupText, hasContent, makeBackup, readBackup, restoreBackup } from "./backup";
import { type Change, changes } from "./changes";
import type { Version } from "./history";
import { mergeImport, parseTailorExport } from "./importTailor";
import { type Profile, type StoredResume, loadHistory, loadProfile, loadResume, removeResume, saveProfile, saveResume } from "./profile";
import { SECTIONS, readForm, renderForm } from "./profileForm";
import { type Settings, loadSettings, saveSettings } from "./settings";
import { applyTheme, savedTheme, setTheme } from "./theme";

applyTheme();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("profile");
const saved = $("saved");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Run a step, and show what went wrong next to the saved status if it does. */
function attempt(step: () => Promise<unknown>): Promise<void> {
  return step().then(
    () => undefined,
    (e) => void (saved.textContent = message(e)),
  );
}

// ── the profile ───────────────────────────────────────────────────

/** The profile as it's saved. The form holds anything typed since. */
let profile: Profile;
const SAVE_AFTER_MS = 400;
let timer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> = Promise.resolve();
/** What this page last wrote, to tell its own saves from an answer kept on a job site. */
let written = "";

function saveSoon(): void {
  clearTimeout(timer);
  saved.textContent = "Saving…";
  timer = setTimeout(save, SAVE_AFTER_MS);
}

/** Save what the form holds now, after any save still running. */
function save(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  saving = saving.then(() => attempt(async () => {
    const next = readForm(form, profile);
    if (JSON.stringify(next) !== JSON.stringify(profile)) await write(next, "Edited");
    saved.textContent = "Saved";
  }));
  return saving;
}

async function write(next: Profile, what: string): Promise<void> {
  written = JSON.stringify(next);
  await saveProfile(next, what);
  profile = next;
  await showVersions();
}

function show(next: Profile): void {
  profile = next;
  renderForm(form, profile);
  $("start").hidden = hasContent(profile);
}

/** Anything typed is saved before something else changes the profile under it. */
async function settled(): Promise<void> {
  if (timer !== undefined) await save();
  await saving;
}

function followProfile(): void {
  form.addEventListener("input", saveSoon);
  form.addEventListener("change", saveSoon);
  form.addEventListener("submit", (e) => e.preventDefault());
  document.addEventListener("visibilitychange", () => void (document.hidden && timer !== undefined && save()));
  // A page being closed can't wait for storage, so the service worker saves what was typed last.
  window.addEventListener("pagehide", () => {
    const next = readForm(form, profile);
    if (JSON.stringify(next) === JSON.stringify(profile)) return;
    clearTimeout(timer);
    const message: SaveMessage = { type: "save", profile: next };
    void chrome.runtime.sendMessage(message);
  });

  // An answer kept on a job site while this page is open, or an edit in a second one.
  chrome.storage.onChanged.addListener((changed, area) => {
    if (area !== "local") return;
    const next = changed.profile?.newValue as Profile | undefined;
    if (next && JSON.stringify(next) !== written && timer === undefined) {
      show(next);
      void showVersions();
    }
    if (changed.lastBackup) void showBackup();
  });
}

// ── the resume ────────────────────────────────────────────────────

function showResume(resume: StoredResume | null): void {
  $("resume-status").textContent = resume ? `${resume.name}, ${Math.round(resume.size / 1024)} KB` : "No resume yet";
  $("resume-remove").hidden = !resume;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That file couldn't be read."));
    reader.readAsDataURL(file);
  });
}

function followResume(): void {
  const picker = $<HTMLInputElement>("resume-file");
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    if (!file) return;
    try {
      const resume = { name: file.name, type: file.type || "application/pdf", size: file.size, dataUrl: await readAsDataUrl(file) };
      await saveResume(resume);
      showResume(resume);
    } catch (e) {
      $("resume-status").textContent = message(e);
    } finally {
      picker.value = "";
    }
  });
  $("resume-remove").addEventListener("click", () =>
    attempt(async () => {
      await removeResume();
      showResume(null);
    }),
  );
}

// ── looking at changes before they're made ────────────────────────

const node = (tag: string, text: string, className = "") => Object.assign(document.createElement(tag), { textContent: text, className });

function changeRows(found: Change[]): HTMLElement[] {
  return found.map(({ label, was, now }) => {
    const row = node("div", "", "change");
    const values = document.createElement("div");
    if (was) values.append(node("div", was, "was"));
    values.append(node("div", now || "Empty"));
    row.append(node("strong", label), values);
    return row;
  });
}

/** Show what would change, and do it if the person says so. */
function review(title: string, summary: string, found: Change[], button: string, apply: () => Promise<void>): void {
  const dialog = $<HTMLDialogElement>("review");
  $("review-title").textContent = title;
  $("review-summary").textContent = summary;
  $("review-changes").replaceChildren(...changeRows(found));
  const go = $<HTMLButtonElement>("review-apply");
  go.textContent = button;
  go.onclick = () => {
    dialog.close();
    void attempt(apply);
  };
  $("review-cancel").onclick = () => dialog.close();
  dialog.showModal();
}

/** A file from Tailor adds to the profile; a backup takes its place. The same button opens both. */
async function openFile(file: File): Promise<void> {
  await settled();
  const text = await file.text();
  const backup = readBackup(text);
  if (backup) {
    const found = changes(profile, backup.profile);
    const from = backup.savedAt ? ` from ${new Date(backup.savedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}` : "";
    const resume = backup.resume ? ` The resume in it is ${backup.resume.name}.` : "";
    review(
      "Open this backup",
      `${found.length ? `It changes ${plural(found.length, "thing")} in your profile.` : `This backup${from} matches your profile.`}${resume}` +
        (hasContent(profile) ? " What you have now stays in Versions." : ""),
      hasContent(profile) ? found : [],
      "Use this backup",
      async () => {
        written = JSON.stringify(backup.profile);
        await restoreBackup(backup);
        show(await loadProfile());
        showResume(await loadResume());
        await Promise.all([showVersions(), showSettings()]);
        saved.textContent = "Backup opened";
      },
    );
    return;
  }
  const merged = mergeImport(profile, parseTailorExport(text));
  const found = changes(profile, merged);
  if (!found.length) {
    saved.textContent = "Your profile already matches that file";
    return;
  }
  review("Add this from Tailor", `${plural(found.length, "change")}. Your address and answers stay as they are.`, found, "Add to my profile", async () => {
    await write(merged, "Added from Tailor");
    show(merged);
    saved.textContent = "Added and saved";
  });
}

function followFiles(): void {
  const picker = $<HTMLInputElement>("file");
  for (const id of ["open", "start-open", "backup-open"]) $(id).addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) void attempt(() => openFile(file));
  });

  // Version 1.0 has no way to save its profile, but its page can run this.
  const line =
    'chrome.storage.local.get(null, (data) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(data)])); a.download = "Tailor Autofill backup.json"; a.click(); });';
  $("rescue").textContent = line;
  $("rescue-copy").addEventListener("click", () =>
    attempt(async () => {
      await navigator.clipboard.writeText(line);
      $("rescue-copy").textContent = "Copied";
    }),
  );
}

// ── versions ──────────────────────────────────────────────────────

const SHORT_LIST = 8;
let showAll = false;

function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const day = date.toDateString() === new Date().toDateString() ? "Today" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

function versionRow(version: Version, before: Version | undefined, current: boolean): HTMLLIElement {
  const row = document.createElement("li");
  const found = before ? changes(before.profile, version.profile) : [];
  const names = found.map((c) => (c.label.length > 40 ? `${c.label.slice(0, 39)}…` : c.label));
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  const title = `${version.what}${names.length ? `: ${names.slice(0, 3).join(", ")}${more}` : ""}`;
  const details = found.length ? document.createElement("details") : node("span", title);
  if (found.length) {
    const list = node("div", "", "changes");
    list.append(...changeRows(found));
    details.append(node("summary", title), list);
  }
  row.append(node("time", when(version.at)), details);
  if (!current) {
    const back = node("button", "Go back to this", "btn btn-s") as HTMLButtonElement;
    back.type = "button";
    back.addEventListener("click", () =>
      attempt(async () => {
        await settled();
        await write(version.profile, `Went back to ${new Date(version.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`);
        show(version.profile);
        saved.textContent = "Went back";
      }),
    );
    row.append(back);
  }
  return row;
}

async function showVersions(): Promise<void> {
  const history = await loadHistory();
  $("versions").hidden = !history.length;
  const shown = showAll ? history : history.slice(0, SHORT_LIST);
  $("version-list").replaceChildren(...shown.map((v, i) => versionRow(v, history[i + 1], i === 0)));
  $("version-more").hidden = history.length <= shown.length;
  $("version-more").textContent = `Show all ${history.length}`;
}

// ── backup and settings ───────────────────────────────────────────

async function showBackup(): Promise<void> {
  const { lastBackup } = (await chrome.storage.local.get(["lastBackup"])) as { lastBackup?: { at: number; path: string } };
  if (lastBackup) $("backup-status").textContent = `Last saved ${when(lastBackup.at)}: ${lastBackup.path}`;
}

/** Save a backup by hand: the whole history and resume, whatever their size. */
async function saveBackup(): Promise<void> {
  await settled();
  const url = URL.createObjectURL(new Blob([backupText(await makeBackup())], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `Tailor Autofill backup ${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const EVERY_SITE = { origins: ["*://*/*"] };
const boxFor = (key: string) => document.getElementById(`setting-${key}`) as HTMLInputElement | null;

async function showSettings(): Promise<void> {
  const settings = await loadSettings();
  for (const [key, value] of Object.entries(settings)) {
    const box = boxFor(key);
    if (box) box.checked = value;
  }
  boxFor("debugValues")!.closest("label")!.hidden = !settings.debug;
  $<HTMLInputElement>("any-site").checked = await chrome.permissions.contains(EVERY_SITE);
}

function followSettings(): void {
  for (const box of Array.from(document.querySelectorAll<HTMLInputElement>("[id^='setting-']"))) {
    box.addEventListener("change", () =>
      attempt(async () => {
        const key = box.id.slice("setting-".length) as keyof Settings;
        await saveSettings({ ...(await loadSettings()), [key]: box.checked });
        await showSettings();
      }),
    );
  }
  // The permission is the setting: the service worker puts the button on every site while Chrome allows it.
  const anySite = $<HTMLInputElement>("any-site");
  anySite.addEventListener("change", () =>
    attempt(async () => {
      if (anySite.checked) await chrome.permissions.request(EVERY_SITE);
      else await chrome.permissions.remove(EVERY_SITE);
      await showSettings();
    }),
  );
  const theme = $<HTMLSelectElement>("theme");
  theme.value = savedTheme();
  theme.addEventListener("change", () => setTheme(theme.value));
  $("backup-save").addEventListener("click", () => attempt(saveBackup));
}

// ── the list of sections ──────────────────────────────────────────

function drawNav(): void {
  const items = [["resume", "Resume"], ...SECTIONS.map((s) => [s.id, s.title]), ["versions", "Versions"], ["backup", "Backup"], ["settings", "Settings"]];
  const nav = $("nav");
  for (const [id, title] of items) nav.append(Object.assign(document.createElement("a"), { href: `#${id}`, textContent: title }));
  // The section under the header is the one being read. At the end of the page it's the last.
  const mark = () => {
    const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    const passed = items.filter(([id]) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < 140);
    const here = atEnd ? items[items.length - 1][0] : (passed.pop() ?? items[0])[0];
    for (const link of Array.from(nav.children)) link.toggleAttribute("aria-current", false);
    nav.querySelector(`[href='#${here}']`)?.setAttribute("aria-current", "true");
  };
  document.addEventListener("scroll", mark, { passive: true });
  mark();
}

async function start(): Promise<void> {
  show(await loadProfile());
  written = JSON.stringify(profile);
  showResume(await loadResume());
  drawNav();
  followProfile();
  followResume();
  followFiles();
  followSettings();
  await Promise.all([showVersions(), showSettings(), showBackup()]);
}

void attempt(start);
