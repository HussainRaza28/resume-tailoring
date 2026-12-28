/**
 * Runs in the job site's page. Where there's an application it adds a floating
 * Autofill button; anywhere, the popup's Autofill button sends it a message.
 * Either way it fills the form once, shows the summary and highlights what's
 * left. What the person then answers is kept for the next application. It
 * never submits.
 */
import { type DebugReport, finishDebug, noteInput, pageState, startDebug } from "./fill/debug";
import { type FillReport, fillPage, looksLikeApplication } from "./fill/engine";
import { startTrusted, stopTrusted, useSynthetic } from "./fill/input";
import { keepPage, watchAnswers } from "./fill/learn";
import { type Site, onJobSite, siteFor } from "./fill/sites";
import { loadProfile, loadResume, resumeFile, saveProfile } from "./profile";
import type { KeepMessage } from "./background";
import { loadSettings } from "./settings";
import { PAGE_STYLE, highlight, logReport, showNote, showSummary } from "./summary";

declare global {
  interface Window {
    __tailorAutofill?: boolean;
  }
}

export interface AutofillResult {
  filled: number;
  left: number;
  text: string;
}

export interface KeptResult {
  /** The questions whose answers were saved. */
  labels: string[];
}

/** Put the debug report on the clipboard; true when the browser allowed it. */
async function copyReport(report: DebugReport): Promise<boolean> {
  const text = JSON.stringify(report, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

let stopWatching = () => {};

/**
 * Keep what the person answers in the fields the profile had nothing for. The
 * service worker does the saving: this page may be on its way out, and more
 * than one frame can have a form.
 */
function learnFrom(report: FillReport, site: Site | null): void {
  stopWatching();
  stopWatching = watchAnswers(report.unanswered ?? [], report.labels ?? new Map(), site, (label, key, answer) => {
    const message: KeepMessage = { type: "keep", label, key, answer, what: `Answers from ${location.hostname}` };
    chrome.runtime.sendMessage(message).then(
      (kept) => {
        if (kept) showNote(document, `Saved your answer to "${label.length > 60 ? `${label.slice(0, 59)}…` : label}"`);
      },
      () => undefined,
    );
  });
}

async function autofill(): Promise<AutofillResult | null> {
  const [profile, stored, settings] = await Promise.all([loadProfile(), loadResume(), loadSettings()]);
  const site = siteFor(location.href);
  if (settings.debug) startDebug(settings.debugValues);
  // Real typing for the whole run on the sites that need it; the debugger is detached right after.
  if (settings.realTyping && site?.name === "Workday") await startTrusted();
  else useSynthetic(settings.realTyping ? "not needed on this site" : "real typing is off in the options");
  noteInput();
  let report;
  try {
    report = await fillPage(document, profile, stored ? resumeFile(stored) : null, site);
  } finally {
    await stopTrusted();
  }
  const debug = finishDebug();
  if (debug) {
    await chrome.storage.local.set({ lastDebug: debug });
    console.log("Tailor Autofill debug report", debug);
  }
  // A frame with no form at all (an ad, a video) stays quiet.
  if (!report.filled.length && !report.left.length) return null;
  if (settings.remember) learnFrom(report, site);
  highlight(report.left);
  logReport(report);
  const banner = showSummary(document, report, debug ? { copy: () => copyReport(debug), copied: await copyReport(debug) } : undefined);
  return { filled: report.filled.length, left: report.left.length, text: banner.shadowRoot!.querySelector(".text")!.textContent ?? "" };
}

const BUTTON_ID = "tailor-autofill-button";

function addButton(): void {
  const host = document.createElement("div");
  host.id = BUTTON_ID;
  const root = host.attachShadow({ mode: "open" });
  // A form embedded in a company's page is a frame as tall as the form, whose bottom corner can be screens away.
  const tall = window !== window.top && window.innerHeight > window.screen.availHeight;
  root.innerHTML = `
    <style>${PAGE_STYLE}
      button { ${tall ? "position: absolute; right: 16px; top: 16px;" : "position: fixed; right: 20px; bottom: 20px;"}
               z-index: 2147483646; height: 40px; padding: 0 18px; border: 0; border-radius: 10px; cursor: pointer;
               background: var(--primary); color: var(--on-primary); font: 600 14px/1 var(--font); box-shadow: var(--shadow);
               transition: transform 140ms cubic-bezier(0.23, 1, 0.32, 1), background 140ms; }
      button:hover { background: var(--primary-hover); }
      button:active { transform: scale(0.97); }
      button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      button:disabled { opacity: 0.7; cursor: progress; }
      @media (prefers-reduced-motion: reduce) { button { transition: none; } }
    </style>
    <button type="button" title="Fill this form from your Tailor profile. Nothing is submitted.">Autofill</button>`;
  const button = root.querySelector("button")!;
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "Filling…";
    try {
      await autofill();
    } finally {
      button.disabled = false;
      button.textContent = "Autofill";
    }
  });
  document.body.append(host);
}

/** Whether to offer the button on the page as it is now. On a site known by name any form counts; elsewhere it has to be an application. */
function hasForm(): boolean {
  if (siteFor(location.href)) return Boolean(document.querySelector("form, input, select, textarea"));
  return looksLikeApplication(document);
}

/** Show the button while there's a form to fill. Many job sites draw theirs well after the page has loaded, or move between pages without loading. */
function followForm(): void {
  const every = onJobSite(location.href) ? 500 : 2_000;
  let waiting = false;
  const check = () => {
    waiting = false;
    const button = document.getElementById(BUTTON_ID);
    const wanted = hasForm();
    if (wanted && !button) addButton();
    else if (!wanted && button && !button.shadowRoot!.querySelector("button")!.disabled) button.remove();
  };
  new MutationObserver(() => {
    if (waiting) return;
    waiting = true;
    setTimeout(check, every);
  }).observe(document.documentElement, { childList: true, subtree: true });
  check();
}

/** Save every answer on the page the profile doesn't have yet. */
async function keepAnswers(): Promise<KeptResult> {
  const { profile, labels } = keepPage(document, await loadProfile(), siteFor(location.href));
  if (labels.length) await saveProfile(profile, `Answers from ${location.hostname}`);
  return { labels };
}

// The popup may inject this script into a page that already has it.
if (!window.__tailorAutofill) {
  window.__tailorAutofill = true;
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    // Debug: every field on the page as it is now, nothing filled. The popup copies it.
    if (message?.type === "pageState") {
      if (!document.querySelector("input, select, textarea, button[aria-haspopup='listbox']")) return false;
      reply(pageState(document, !!message.values));
      return false;
    }
    if (message?.type === "keepAnswers") {
      // The first frame to reply wins, so one with nothing to keep waits a moment.
      keepAnswers().then((kept) => setTimeout(() => reply(kept), kept.labels.length ? 0 : 400));
      return true;
    }
    if (message?.type !== "autofill") return false;
    autofill().then((result) => {
      if (result) reply(result);
    });
    // Keep the channel open for the answer, sent only by a frame that has a form.
    return true;
  });
  followForm();
}
