/**
 * The extension's service worker. It keeps the backup file up to date, adds
 * the Autofill button to every site when the person asks for that, and sends
 * real keyboard and mouse input for Autofill.
 *
 * Some pages (Workday's date boxes, search lists and dropdowns) ignore input a
 * script fakes with dispatched events, because those events aren't trusted.
 * A content script can't send trusted input, but the extension can, through
 * Chrome's debugger API: Input.insertText, Input.dispatchKeyEvent and
 * Input.dispatchMouseEvent arrive exactly as a person's typing and clicks do.
 *
 * The debugger is attached to the one tab being filled, for one Autofill run,
 * and detached right after. While it's attached Chrome shows a banner saying
 * "Tailor Autofill started debugging this browser"; it goes away on detach.
 * Nothing else is read or sent: only these input commands.
 */
import { backupPath, backupText, hasContent, makeBackup } from "./backup";
import { keep } from "./fill/answers";
import type { FieldKey } from "./fill/keys";
import { type Profile, loadProfile, saveProfile } from "./profile";
import { loadSettings, saveSettings } from "./settings";

/** An answer the person gave on a job site, to add to their profile. */
export interface KeepMessage {
  type: "keep";
  label: string;
  key: FieldKey | null;
  answer: string;
  what: string;
}
/** The profile page closing with something typed in the last moment. */
export interface SaveMessage {
  type: "save";
  profile: Profile;
}

type Message =
  | { type: "trusted"; action: "attach" | "detach" }
  | { type: "trusted"; action: "insertText"; text: string }
  | { type: "trusted"; action: "key"; key: string; code: string; keyCode: number; text?: string; modifiers?: number }
  | { type: "trusted"; action: "click"; x: number; y: number };

const attached = new Set<number>();
// One command at a time per tab, in the order the content script sent them.
const queues = new Map<number, Promise<unknown>>();

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) attached.delete(source.tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => attached.delete(tabId));

function send(tabId: number, method: string, params: object): Promise<unknown> {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function run(tabId: number, m: Message): Promise<unknown> {
  switch (m.action) {
    case "attach":
      if (!attached.has(tabId)) {
        await chrome.debugger.attach({ tabId }, "1.3");
        attached.add(tabId);
      }
      return true;
    case "detach":
      if (attached.has(tabId)) {
        attached.delete(tabId);
        await chrome.debugger.detach({ tabId }).catch(() => undefined);
      }
      return true;
    case "insertText":
      return send(tabId, "Input.insertText", { text: m.text });
    case "key": {
      const base = { key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, nativeVirtualKeyCode: m.keyCode, modifiers: m.modifiers ?? 0 };
      // keyDown with text types the character (keydown, keypress, input); rawKeyDown is a key that types nothing.
      await send(tabId, "Input.dispatchKeyEvent", { ...base, type: m.text ? "keyDown" : "rawKeyDown", text: m.text, unmodifiedText: m.text });
      return send(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
    }
    case "click": {
      const at = { x: m.x, y: m.y };
      await send(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      await send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
      return send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
    }
  }
}

chrome.runtime.onMessage.addListener((message: Message, sender, reply) => {
  if (message?.type !== "trusted") return false;
  const tabId = sender.tab?.id;
  if (tabId === undefined) {
    reply({ ok: false, error: "no tab" });
    return false;
  }
  if (message.action !== "attach" && message.action !== "detach" && !attached.has(tabId)) {
    reply({ ok: false, error: "not attached" });
    return false;
  }
  const previous = queues.get(tabId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => run(tabId, message));
  queues.set(tabId, next);
  next.then(
    () => reply({ ok: true }),
    (e) => reply({ ok: false, error: String((e as Error)?.message ?? e) }),
  );
  return true;
});

// ── saving for pages that are closing ─────────────────────────────

let saving: Promise<unknown> = Promise.resolve();

chrome.runtime.onMessage.addListener((message: KeepMessage | SaveMessage, _sender, reply) => {
  if (message?.type !== "keep" && message?.type !== "save") return false;
  // One at a time: each save starts from the profile the one before it wrote.
  const done = saving.then(async () => {
    if (message.type === "save") return saveProfile(message.profile).then(() => true);
    const next = keep(await loadProfile(), message.label, message.key, message.answer);
    if (next) await saveProfile(next, message.what);
    return next !== null;
  });
  saving = done.catch(() => undefined);
  done.then(reply, () => reply(false));
  return true;
});

// ── the backup file ───────────────────────────────────────────────

const BACKUP = "backup";
/** Chrome cuts a data: address off at 2 MB, and base64 makes the text a third longer. */
const DATA_URL_LIMIT = 1_400_000;

// Written half a minute after the last change, so typing makes one file and not fifty.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.profile || changes.resume)) void chrome.alarms.create(BACKUP, { delayInMinutes: 0.5 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BACKUP) void saveBackupFile();
});

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Save the backup over this install's file for the month, without Chrome's download bubble. */
async function saveBackupFile(): Promise<void> {
  const settings = await loadSettings();
  const backup = await makeBackup();
  if (!settings.backupFile || !hasContent(backup.profile)) return;
  const { installTag } = await chrome.storage.local.get(["installTag"]);
  const tag = (installTag as string | undefined) ?? crypto.randomUUID().slice(0, 4);
  if (!installTag) await chrome.storage.local.set({ installTag: tag });
  const quiet = (on: boolean) => chrome.downloads.setUiOptions({ enabled: !on }).catch(() => undefined);
  await quiet(true);
  try {
    const id = await chrome.downloads.download({
      url: `data:application/json;base64,${base64(backupText(backup, DATA_URL_LIMIT))}`,
      filename: backupPath(tag),
      conflictAction: "overwrite",
      saveAs: false,
    });
    const error = await finished(id);
    if (!error) await chrome.storage.local.set({ lastBackup: { at: Date.now(), path: backupPath(tag) } });
    // Chrome can be set to ask where every download goes. Someone who closed that question doesn't want it again.
    else if (error === "USER_CANCELED") await saveSettings({ ...settings, backupFile: false });
  } finally {
    await quiet(false);
  }
}

/** Wait for a download to end. The reason it stopped, or "" when the file is saved. */
function finished(id: number): Promise<string> {
  return new Promise((resolve) => {
    const check = async () => {
      const [item] = await chrome.downloads.search({ id });
      if (item && item.state === "in_progress") return;
      chrome.downloads.onChanged.removeListener(changed);
      resolve(item?.state === "complete" ? "" : (item?.error ?? "gone"));
    };
    const changed = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id === id && delta.state) void check();
    };
    chrome.downloads.onChanged.addListener(changed);
    void check();
  });
}

// ── the button on any site ────────────────────────────────────────

const ANY_SITE = { origins: ["*://*/*"] };

/** The Autofill button goes on every site for as long as the person lets the extension see every site (the profile page asks). */
async function followPermission(): Promise<void> {
  const allowed = await chrome.permissions.contains(ANY_SITE);
  const [script] = await chrome.scripting.getRegisteredContentScripts({ ids: ["any-site"] });
  if (allowed && !script) {
    await chrome.scripting.registerContentScripts([
      { id: "any-site", matches: ANY_SITE.origins, js: ["content.js"], runAt: "document_idle", allFrames: true },
    ]);
  } else if (!allowed && script) {
    await chrome.scripting.unregisterContentScripts({ ids: ["any-site"] });
  }
}
chrome.permissions.onAdded.addListener(() => void followPermission());
chrome.permissions.onRemoved.addListener(() => void followPermission());

chrome.runtime.onInstalled.addListener(({ reason }) => {
  void followPermission();
  // A first install has nothing in it: the profile page is where to start, or to bring a backup back.
  if (reason === "install") void chrome.runtime.openOptionsPage();
});
