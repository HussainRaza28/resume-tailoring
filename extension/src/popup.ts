/** The toolbar popup: Autofill the current tab, save the answers already on it, and a way to the profile. */
import type { AutofillResult, KeptResult } from "./content";
import { loadProfile, loadResume } from "./profile";
import { loadSettings } from "./settings";
import { applyTheme } from "./theme";

applyTheme();

const who = document.getElementById("who")!;
const result = document.getElementById("result")!;
const buttons = [document.getElementById("autofill"), document.getElementById("keep")] as HTMLButtonElement[];

/**
 * Ask the page to do something. On the known job sites the content script is
 * already in the page. Anywhere else it's added to this one tab now, which the
 * activeTab permission allows because the person clicked; the extension
 * doesn't need access to every site.
 */
async function ask<T>(type: "autofill" | "keepAnswers", busy: string, say: (answer: T | undefined) => string): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;
  const id = tab.id;
  buttons.forEach((b) => (b.disabled = true));
  result.textContent = busy;
  try {
    const send = () => chrome.tabs.sendMessage(id, { type }) as Promise<T | undefined>;
    const answer = await send().catch(async () => {
      await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, files: ["content.js"] });
      return send();
    });
    result.textContent = say(answer);
  } catch {
    result.textContent = "Chrome doesn't let extensions fill this page.";
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

const autofill = () => ask<AutofillResult>("autofill", "Filling…", (answer) => answer?.text ?? "No form found on this page.");
const keepAnswers = () =>
  ask<KeptResult>("keepAnswers", "Looking…", (kept) => {
    const n = kept?.labels.length ?? 0;
    return n ? `Saved ${n} answer${n === 1 ? "" : "s"}. They're in your profile, under Your own questions.` : "Nothing new to save on this page.";
  });

async function start(): Promise<void> {
  const [profile, resume] = await Promise.all([loadProfile(), loadResume()]);
  const name = `${profile.firstName} ${profile.lastName}`.trim();
  who.textContent = name ? `${name}, ${resume ? resume.name : "no resume yet"}` : "Fill in your profile first.";
  buttons[0].addEventListener("click", autofill);
  buttons[1].addEventListener("click", keepAnswers);
  document.getElementById("edit")!.addEventListener("click", () => chrome.runtime.openOptionsPage());
  const settings = await loadSettings();
  if (settings.debug) showDebug(settings.debugValues);
}

/**
 * Debug mode's two buttons. The popup writes the clipboard itself: the click
 * here is what lets it. "Copy page state" records every field on the page as
 * it is, without filling anything, for comparing a page another tool filled.
 */
function showDebug(values: boolean): void {
  const box = document.getElementById("debug")!;
  const line = document.getElementById("debug-result")!;
  box.hidden = false;
  const copy = async (data: unknown, what: string) => {
    if (!data) {
      line.textContent = `No ${what} yet.`;
      return;
    }
    await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
    line.textContent = `Copied the ${what}.`;
  };
  document.getElementById("copy-last")!.addEventListener("click", async () => {
    const got = await chrome.storage.local.get(["lastDebug"]);
    await copy(got.lastDebug, "debug report");
  });
  document.getElementById("copy-state")!.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return;
    try {
      let state = await chrome.tabs.sendMessage(tab.id, { type: "pageState", values });
      if (!state) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] });
        state = await chrome.tabs.sendMessage(tab.id, { type: "pageState", values });
      }
      await copy(state, "page state");
    } catch {
      line.textContent = "This page can't be read.";
    }
  });
}

start();
