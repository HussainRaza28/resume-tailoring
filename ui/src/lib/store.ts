/**
 * What the whole app shares: the settings, the applications, each open
 * document's workspace and the replies on the way.
 *
 * It lives outside React, so a reply keeps arriving while you look at another
 * screen.
 */
import { useSyncExternalStore } from "react";
import { type AppInfo, type Application, type JobsView, type Picture, type SettingKey, type Settings, type TurnStatus, type Workspace, api } from "./api";
import { errorText, isCmdError } from "./ipc";

/** A message that is being answered. */
export interface Turn {
  text: string;
  pictures: number;
  reply: string;
  status: TurnStatus | "thinking" | "stopping";
}

/** A message that failed. Its text goes back into the box. */
export interface FailedTurn {
  text: string;
  pictures: Picture[];
  kind: string;
  message: string;
}

export interface Toast {
  id: number;
  tone: "info" | "error";
  title: string;
  body?: string;
  action?: { label: string; run: () => void };
}

interface State {
  info: AppInfo | null;
  settings: Settings;
  applications: Application[];
  workspaces: Record<string, Workspace>;
  turns: Record<string, Turn>;
  failed: Record<string, FailedTurn>;
  jobs: JobsView | null;
  jobsBusy: boolean;
  toasts: Toast[];
  /** Goes up when a connected chat has written something. */
  outside: number;
}

let state: State = {
  info: null,
  settings: {},
  applications: [],
  workspaces: {},
  turns: {},
  failed: {},
  jobs: null,
  jobsBusy: false,
  toasts: [],
  outside: 0,
};
const listeners = new Set<() => void>();

export const getState = () => state;

function set(change: Partial<State>) {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
}

export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pick(state),
  );
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = record;
  return rest;
};

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

let nextToast = 1;

export function dismissToast(id: number) {
  set({ toasts: state.toasts.filter((t) => t.id !== id) });
}

export function toast(t: Omit<Toast, "id" | "tone"> & { tone?: Toast["tone"] }) {
  const id = nextToast++;
  set({ toasts: [...state.toasts.slice(-2), { tone: "info", ...t, id }] });
  if (t.tone !== "error") setTimeout(() => dismissToast(id), t.action ? 8000 : 4500);
}

export function toastError(title: string, e: unknown) {
  toast({ tone: "error", title, body: errorText(e) });
}

/** Run something, showing what went wrong if it fails. Gives back undefined then. */
export async function attempt<T>(title: string, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (e) {
    toastError(title, e);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export async function loadApp() {
  const [info, settings, applications] = await Promise.all([api.appInfo(), api.getSettings(), api.listApplications()]);
  set({ info, settings, applications });
}

export const setInfo = (info: AppInfo) => set({ info });

export async function changeSetting(key: SettingKey, value: string) {
  set({ settings: { ...state.settings, [key]: value } });
  await attempt("That setting wasn't saved", () => api.setSetting(key, value));
}

export async function loadApplications() {
  set({ applications: await api.listApplications() });
}

export async function saveApplication(application: Application) {
  const saved = await attempt("That change wasn't saved", () => api.updateApplication(application));
  if (!saved) return;
  putApplication(saved);
}

/** Put a new or changed application at the top of the list, and into its workspace. */
export function putApplication(app: Application) {
  const open = app.run_id ? state.workspaces[app.run_id] : undefined;
  set({
    applications: [app, ...state.applications.filter((a) => a.id !== app.id)],
    workspaces: open ? { ...state.workspaces, [app.run_id!]: { ...open, application: app } } : state.workspaces,
  });
}

export async function removeApplication(app: Application) {
  await api.deleteApplication(app.id);
  set({
    applications: state.applications.filter((a) => a.id !== app.id),
    workspaces: app.run_id ? without(state.workspaces, app.run_id) : state.workspaces,
  });
}

export function putWorkspace(w: Workspace) {
  const workspaces = { ...state.workspaces, [w.doc]: w };
  const applications = w.application ? [w.application, ...state.applications.filter((a) => a.id !== w.application!.id)] : state.applications;
  set({ workspaces, applications });
}

export async function loadWorkspace(doc: string) {
  const w = await api.workspace(doc);
  set({ workspaces: { ...state.workspaces, [doc]: w } });
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

/** Listings older than this are fetched again when the Jobs screen or Home opens. */
const STALE_MS = 30 * 60 * 1000;

export async function openJobs() {
  if (!state.jobs) set({ jobs: await api.jobsOpen() });
  const at = state.jobs?.fetched_at;
  if (!at || Date.now() - Date.parse(at) > STALE_MS) await refreshJobs(false);
}

export async function refreshJobs(asked = true) {
  if (state.jobsBusy) return;
  set({ jobsBusy: true });
  try {
    const next = await api.jobsRefresh();
    // The New marks last for the whole visit; a refresh adds to them.
    set({ jobs: { ...next, new_ids: Array.from(new Set([...(state.jobs?.new_ids ?? []), ...next.new_ids])) } });
  } catch (e) {
    if (asked) toastError("The listings weren't refreshed", e);
    else if (state.jobs && !state.jobs.errors.all) set({ jobs: { ...state.jobs, errors: { all: errorText(e) } } });
  } finally {
    set({ jobsBusy: false });
  }
}

export function markListing(url: string, app: Application) {
  putApplication(app);
  if (state.jobs) set({ jobs: { ...state.jobs, status_by_url: { ...state.jobs.status_by_url, [url]: app.status } } });
}

// ---------------------------------------------------------------------------
// The conversation
// ---------------------------------------------------------------------------

export const TAILOR_PROMPT = "Tailor my resume to this job.";

export async function send(doc: string, text: string, pictures: Picture[] = []) {
  if (state.turns[doc]) return;
  const update = (change: Partial<Turn>) => {
    const turn = state.turns[doc];
    if (turn) set({ turns: { ...state.turns, [doc]: { ...turn, ...change } } });
  };
  set({
    turns: { ...state.turns, [doc]: { text, pictures: pictures.length, reply: "", status: "thinking" } },
    failed: without(state.failed, doc),
  });
  try {
    const w = await api.sendMessage(doc, text, pictures, (e) => {
      if (state.turns[doc]?.status === "stopping") return;
      if (e.type === "text") update({ reply: (state.turns[doc]?.reply ?? "") + e.text });
      else update({ status: e.status });
    });
    set({ turns: without(state.turns, doc) });
    putWorkspace(w);
  } catch (e) {
    const failure = isCmdError(e) ? e : { kind: "unknown", message: String(e) };
    set({ turns: without(state.turns, doc), failed: { ...state.failed, [doc]: { text, pictures, ...failure } } });
  }
}

export async function stop(doc: string) {
  const turn = state.turns[doc];
  if (!turn) return;
  set({ turns: { ...state.turns, [doc]: { ...turn, status: "stopping" } } });
  await api.stopMessage(doc).catch(() => undefined);
}

export function forgetFailure(doc: string) {
  if (state.failed[doc]) set({ failed: without(state.failed, doc) });
}

// ---------------------------------------------------------------------------
// Changes made by a connected chat
// ---------------------------------------------------------------------------

/** Ask every few seconds whether another program wrote to the data, and reload what's open when it did. */
export function watchOutside(): () => void {
  let last: number | null = null;
  const timer = setInterval(async () => {
    if (document.hidden) return;
    const pulse = await api.pulse().catch(() => null);
    if (!pulse) return;
    if (last !== null && pulse.stamp !== last) {
      const applications = await api.listApplications().catch(() => state.applications);
      set({ applications, outside: state.outside + 1 });
      await Promise.all(Object.keys(state.workspaces).map((doc) => loadWorkspace(doc).catch(() => undefined)));
    }
    last = pulse.stamp;
  }, 2500);
  return () => clearInterval(timer);
}
