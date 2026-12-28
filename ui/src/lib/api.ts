/** Typed calls into the Python backend. The types mirror the Pydantic models in app/. */

import { base64ToBytes, call, openChannel } from "./ipc";

export type ProviderId = "claude_api" | "claude_code" | "codex" | "gemini" | "ollama" | "demo";
export type AppStatus = "saved" | "tailored" | "applied" | "interview" | "offer" | "rejected";
export const APP_STATUSES: AppStatus[] = ["saved", "tailored", "applied", "interview", "offer", "rejected"];
export const STATUS_LABELS: Record<AppStatus, string> = {
  saved: "Saved",
  tailored: "Drafting",
  applied: "Applied",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
};

/** The main resume and the notes. Any other document id is an application's resume. */
export const BASE = "base";
export const ABOUT = "about";

export interface Application {
  id: number;
  /** The id of its resume, once one has been made. */
  run_id: string | null;
  company: string;
  role: string;
  /** YYYY-MM-DD: when it was applied to, or added. */
  date: string;
  status: AppStatus;
  notes: string;
  url: string;
  follow_up: string;
  updated_at: string;
}

export interface Change {
  before: string;
  after: string;
}

export interface ReplyDetail {
  changes?: Change[];
  /** Numbers, skills and phrases to read twice. They never block anything. */
  flags?: string[];
  remembered?: string[];
  problem?: string | null;
  pages?: number | null;
}

export interface Message {
  id: number;
  created_at: string;
  role: "user" | "assistant";
  text: string;
  version_id: number | null;
  detail: ReplyDetail;
}

export type VersionSource = "start" | "chat" | "edit" | "source" | "restore" | "claude" | "file";

export interface Version {
  id: number;
  doc: string;
  parent: number | null;
  created_at: string;
  source: VersionSource;
  label: string;
  pages: number | null;
}

export interface SkillStatus {
  skill: string;
  tier: "required" | "preferred" | "mentioned";
  /** This resume shows it. */
  covered: boolean;
  /** Their resume or notes show it. */
  have: boolean;
  /** They have it, and this resume doesn't show it. */
  addable: boolean;
}

export interface Workspace {
  doc: string;
  version: number | null;
  can_undo: boolean;
  can_redo: boolean;
  versions: Version[];
  pages: number | null;
  messages: Message[];
  replying: boolean;
  application: Application | null;
  posting: string;
  coverage: { skills: SkillStatus[] } | null;
}

export interface Line {
  id: string;
  kind: "bullet" | "skills" | "field";
  where: string;
  text: string;
  latex: boolean;
}

export interface Place {
  line: Line | null;
  source_line: number | null;
}

export interface PagePdf {
  version: number | null;
  pdf: Uint8Array | null;
  pages: number | null;
  /** What LaTeX says when it refuses the source, and the line it's on. */
  error: string | null;
  error_line: number | null;
}

/** A picture for the model, as base64. */
export interface Picture {
  media_type: string;
  data: string;
}

export interface Listing {
  id: string;
  company: string;
  role: string;
  locations: string[];
  /** YYYY-MM-DD. */
  date_posted: string;
  url: string;
  sources: string[];
  first_seen_at: string;
  /** Only open to Master's or PhD students. */
  advanced_degree: boolean;
  us: boolean;
  new_grad: boolean;
  /** When it was posted, to the minute, for the lists that say. */
  posted_at: string;
  pay: string;
  skills: string[];
  visa: "" | "citizens" | "no" | "yes";
}

export interface JobsView {
  fetched_at: string | null;
  /** Lists whose last refresh failed, with the reason. */
  errors: Record<string, string>;
  listings: Listing[];
  new_ids: string[];
  status_by_url: Record<string, AppStatus>;
  sources: { id: string; name: string; repo: string }[];
  my_skills: string[];
}

export interface FoundJob {
  company: string;
  role: string;
  url: string;
  posting: string;
}

export interface About {
  text: string;
  version: number | null;
  versions: Version[];
  can_undo: boolean;
  can_redo: boolean;
  bring_over: string;
  starter: string;
}

export interface Suggestion {
  text: string;
  quote: string;
  /** Every number, name and skill in it is in the document. */
  supported: boolean;
  reasons: string[];
  duplicate: boolean;
  covered_in: "resume" | "notes" | null;
  covered_text: string | null;
}

export interface SuggestionResult {
  source: string;
  truncated: boolean;
  suggestions: Suggestion[];
  pdf_links: { url: string; label: string }[];
}

export interface KeyStatus {
  provider: string;
  saved: boolean;
  masked: string | null;
}

export interface AppInfo {
  name: string;
  version: string;
  data_dir: string;
  has_resume: boolean;
  has_about: boolean;
  tectonic_path: string | null;
}

/** Whether the Claude desktop app is here and set up to work on these resumes. */
export interface DesktopStatus {
  installed: boolean;
  connected: boolean;
  outdated: boolean;
  path: string | null;
}

/** Whether a command-line provider (Claude Code, Codex) is installed and signed in. */
export interface CliStatus {
  installed: boolean;
  signed_in: boolean;
  path: string | null;
  version: string | null;
  auth_method: string | null;
}

export type TurnStatus = "editing" | "fixing" | "compiling" | "reading";
export type TurnEvent = { type: "text"; text: string } | { type: "status"; status: TurnStatus };

export type SettingKey =
  | "provider"
  | "model.claude_api"
  | "model.claude_code"
  | "model.codex"
  | "model.gemini"
  | "model.ollama"
  | "model.demo"
  | "effort"
  | "theme"
  | "export_dir"
  | "one_page"
  | "ollama_host"
  | "path.claude_code"
  | "path.codex";
export type Settings = Partial<Record<SettingKey, string>>;

/** Run a command that streams events, closing its channel when it ends. */
async function streaming<T>(command: string, args: Record<string, unknown>, onEvent?: (e: TurnEvent) => void): Promise<T> {
  const channel = openChannel<TurnEvent>(onEvent);
  try {
    return await call<T>(command, { ...args, onEvent: channel.id });
  } finally {
    channel.close();
  }
}

export const api = {
  appInfo: () => call<AppInfo>("app_info"),
  pulse: () => call<{ stamp: number; replying: string[] }>("pulse"),
  getSettings: async (): Promise<Settings> => {
    const pairs = await call<{ key: SettingKey; value: string | null }[]>("get_settings");
    return Object.fromEntries(pairs.filter((p) => p.value != null).map((p) => [p.key, p.value]));
  },
  setSetting: (key: SettingKey, value: string) => call<void>("set_setting", { key, value }),
  spentThisMonth: () => call<number>("spent_this_month"),
  keyStatus: (provider: string) => call<KeyStatus>("key_status", { provider }),
  saveKey: (provider: string, key: string) => call<KeyStatus>("save_key", { provider, key }),
  deleteKey: (provider: string) => call<void>("delete_key", { provider }),
  ollamaModels: () => call<{ name: string; size_bytes: number }[]>("ollama_models"),
  geminiModels: () => call<string[]>("gemini_models"),
  claudeCodeStatus: () => call<CliStatus>("claude_code_status"),
  codexStatus: () => call<CliStatus>("codex_status"),
  changeDataDir: (path: string) => call<AppInfo>("change_data_dir", { path }),
  showDataDir: () => call<void>("show_data_dir"),
  desktopStatus: () => call<DesktopStatus>("claude_desktop_status"),
  connectDesktop: () => call<DesktopStatus>("connect_claude_desktop"),
  disconnectDesktop: () => call<DesktopStatus>("disconnect_claude_desktop"),
  openUrl: (url: string) => call<void>("open_url", { url }),

  listApplications: () => call<Application[]>("list_applications"),
  startApplication: (a: { posting?: string; company?: string; role?: string; url?: string; appId?: number }) =>
    call<Application>("start_application", a),
  readLink: (url: string) => call<FoundJob>("read_link", { url }),
  quickAdd: (text: string, images: Picture[]) => call<Application[]>("quick_add", { text, images }),
  saveListing: (company: string, role: string, url: string) => call<Application>("save_listing", { company, role, url }),
  openApplication: (appId: number) => call<Application>("open_application", { appId }),
  updateApplication: (application: Application) => call<Application>("update_application", { application }),
  updatePosting: (doc: string, posting: string) => call<Workspace>("update_posting", { doc, posting }),
  markApplied: (company: string, role: string, url: string) => call<Application>("mark_applied", { company, role, url }),
  addApplication: (company: string, role: string, date: string, status: AppStatus, url: string) =>
    call<Application>("add_application", { company, role, date, status, url }),
  deleteApplication: (appId: number) => call<void>("delete_application", { appId }),

  workspace: (doc: string) => call<Workspace>("workspace", { doc }),
  source: (doc: string) => call<string>("source", { doc }),
  pagePdf: async (doc: string): Promise<PagePdf> => {
    const made = await call<Omit<PagePdf, "pdf"> & { pdf: string | null }>("page_pdf", { doc });
    return { ...made, pdf: made.pdf ? base64ToBytes(made.pdf) : null };
  },
  saveSource: (doc: string, text: string) => call<Workspace>("save_source", { doc, text }),
  locate: (doc: string, clicked: string, above: string) => call<Place>("locate", { doc, clicked, above }),
  editLine: (doc: string, line: Line, text: string) => call<Workspace>("edit_line", { doc, lineId: line.id, was: line.text, text }),
  addLine: (doc: string, line: Line, text: string) => call<Workspace>("add_line", { doc, lineId: line.id, text }),
  undo: (doc: string) => call<Workspace>("undo", { doc }),
  redo: (doc: string) => call<Workspace>("redo", { doc }),
  restoreVersion: (doc: string, versionId: number) => call<Workspace>("restore_version", { doc, versionId }),
  versionChanges: (versionId: number) => call<Change[]>("version_changes", { versionId }),
  makeMain: (doc: string) => call<Workspace>("make_main", { doc }),
  importBaseResume: (path: string) => call<AppInfo>("import_base_resume", { path }),
  exportPdf: (doc: string, dir: string) => call<{ path: string; name: string; pages: number }>("export_pdf", { doc, dir }),
  handoff: (doc: string) => call<string>("handoff", { doc }),

  sendMessage: (doc: string, text: string, images: Picture[], onEvent?: (e: TurnEvent) => void) =>
    streaming<Workspace>("send_message", { doc, text, images }, onEvent),
  stopMessage: (doc: string) => call<void>("stop_message", { doc }),
  clearChat: (doc: string) => call<Workspace>("clear_chat", { doc }),

  about: () => call<About>("about"),
  saveAbout: (text: string, label?: string) => call<About>("save_about", label ? { text, label } : { text }),
  addToAbout: (lines: string[]) => call<About>("add_to_about", { lines }),
  suggestFromFile: (name: string, data: string) => streaming<SuggestionResult>("suggest_facts_from_file", { name, data }),
  suggestFromUrl: (url: string) => streaming<SuggestionResult>("suggest_facts_from_url", { url }),
  exportAutofill: () => call<string | null>("export_autofill"),

  jobsOpen: () => call<JobsView>("jobs_open"),
  jobsRefresh: () => call<JobsView>("jobs_refresh"),
};

/** The model in use, the way the sidebar and Settings name it. */
export function modelLabel(settings: Settings): string {
  const provider = (settings.provider ?? "claude_code") as ProviderId;
  const model = settings[`model.${provider}` as SettingKey];
  switch (provider) {
    case "claude_code":
      return model === "opus" ? "Claude Opus, on your plan" : "Claude Sonnet, on your plan";
    case "claude_api":
      return model === "claude-opus-5-5" ? "Claude Opus 5.5" : "Claude Sonnet 5.5";
    case "codex":
      return "ChatGPT, on your plan";
    case "gemini":
      return !model || model === "gemini-flash-latest" ? "Gemini Flash" : model;
    case "ollama":
      return model || "Ollama";
    default:
      return "Offline demo";
  }
}
