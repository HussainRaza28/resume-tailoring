/** One resume: the conversation on the left, and its page, source, history and job on the right. */
import { useEffect, useState } from "react";
import { ClipboardCopy, Copy, Download, FileCheck2, MessageSquareX, MoreHorizontal, Redo2, Trash2, Undo2 } from "lucide-react";
import { BASE, type Workspace, api } from "../lib/api";
import { useNav } from "../lib/nav";
import { isMac, isMod, modKey, pickFolder, reveal, writeClipboard } from "../lib/platform";
import { attempt, changeSetting, getState, loadWorkspace, putWorkspace, removeApplication, saveApplication, toast, useStore } from "../lib/store";
import { errorText } from "../lib/ipc";
import Menu, { type MenuItem } from "../ui/Menu";
import Split from "../ui/Split";
import StatusMenu from "../ui/Status";
import Tabs, { type Tab } from "../ui/Tabs";
import Chat from "../workspace/Chat";
import HistoryView from "../workspace/HistoryView";
import JobView from "../workspace/JobView";
import PageView, { ZoomControl, usePage, useZoom } from "../workspace/PageView";
import SourceView from "../workspace/SourceView";

type TabId = "page" | "source" | "history" | "job";

async function exportPdf(doc: string) {
  let dir = getState().settings.export_dir ?? "";
  if (!dir) {
    dir = (await pickFolder()) ?? "";
    if (!dir) return;
    void changeSetting("export_dir", dir);
  }
  const saved = await attempt("The PDF wasn't saved", () => api.exportPdf(doc, dir));
  if (!saved) return;
  toast({ title: `Saved ${saved.name}`, body: saved.pages > 1 ? `It's ${saved.pages} pages long.` : undefined, action: { label: "Show", run: () => void reveal(saved.path) } });
}

export default function WorkspaceScreen({ doc, ask }: { doc: string; ask?: string }) {
  const workspace = useStore((s) => s.workspaces[doc]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    loadWorkspace(doc).catch((e) => setError(errorText(e)));
  }, [doc]);

  if (error && !workspace) {
    return (
      <div className="screen-empty" role="alert">
        <h2>This resume couldn't be opened</h2>
        <p>{error}</p>
      </div>
    );
  }
  return workspace ? <Loaded key={doc} workspace={workspace} ask={ask} /> : <div className="screen-empty"><span className="spinner" aria-label="Opening" /></div>;
}

function Loaded({ workspace, ask }: { workspace: Workspace; ask?: string }) {
  const { doc, application: app } = workspace;
  const { go } = useNav();
  const page = usePage(workspace);
  const zoom = useZoom();
  const [tab, setTab] = useState<TabId>("page");
  const [line, setLine] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  const run = async (title: string, work: () => Promise<Workspace>) => {
    const w = await attempt(title, work);
    if (w) putWorkspace(w);
    return w;
  };
  const askChat = (text: string) => go({ screen: "workspace", doc, ask: text });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("textarea, input, [contenteditable='true']");
      if (!isMod(e) || typing) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey && workspace.can_undo) void run("That wasn't undone", () => api.undo(doc));
      else if (((key === "z" && e.shiftKey) || (key === "y" && !isMac)) && workspace.can_redo) void run("That wasn't redone", () => api.redo(doc));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const more: MenuItem[] = [
    {
      label: "Copy for another chat",
      icon: <ClipboardCopy size={15} />,
      run: async () => {
        const text = await attempt("That wasn't copied", () => api.handoff(doc));
        if (text === undefined) return;
        await writeClipboard(text);
        toast({ title: "Copied", body: doc === BASE ? "Your resume is ready to paste." : "The job and your resume are ready to paste." });
      },
    },
    {
      label: "Copy the LaTeX",
      icon: <Copy size={15} />,
      run: async () => {
        const text = await attempt("That wasn't copied", () => api.source(doc));
        if (text === undefined) return;
        await writeClipboard(text);
        toast({ title: "LaTeX copied" });
      },
    },
  ];
  if (app) {
    more.push({
      label: "Save to main resume",
      icon: <FileCheck2 size={15} />,
      run: async () => {
        if (await attempt("The main resume wasn't changed", () => api.makeMain(doc))) {
          await loadWorkspace(BASE);
          toast({ title: "This is now your main resume", body: "The old one is in its history.", action: { label: "Open", run: () => go({ screen: "workspace", doc: BASE }) } });
        }
      },
    });
  }
  if (workspace.messages.length) {
    more.push("divider", { label: "Clear this conversation", icon: <MessageSquareX size={15} />, run: () => void run("The conversation wasn't cleared", () => api.clearChat(doc)) });
  }
  if (app) {
    more.push({
      label: "Delete application",
      icon: <Trash2 size={15} />,
      danger: true,
      run: async () => {
        if (!window.confirm(`Delete ${app.role || "this application"}${app.company ? ` at ${app.company}` : ""}, with its resume and conversation?`)) return;
        go({ screen: "applications" });
        await attempt("It wasn't deleted", () => removeApplication(app));
      },
    });
  }

  const tabs: Tab<TabId>[] = [
    { id: "page", label: "Page" },
    { id: "source", label: "Source" },
    { id: "history", label: "History" },
  ];
  if (app) tabs.push({ id: "job", label: "Job" });

  return (
    <div className="workspace">
      <header className="topbar">
        <div className="topbar-title">
          <h1>{app ? app.company || "New application" : "Main resume"}</h1>
          {app?.role && <span>{app.role}</span>}
        </div>
        {app && <StatusMenu app={app} />}
        <span className="grow" />
        <button type="button" className="icon-btn" aria-label="Undo" title={`Undo ${modKey}Z`} disabled={!workspace.can_undo} onClick={() => void run("That wasn't undone", () => api.undo(doc))}>
          <Undo2 size={17} />
        </button>
        <button type="button" className="icon-btn" aria-label="Redo" title={`Redo ${isMac ? "⇧⌘Z" : "Ctrl+Y"}`} disabled={!workspace.can_redo} onClick={() => void run("That wasn't redone", () => api.redo(doc))}>
          <Redo2 size={17} />
        </button>
        <Menu label="More" items={more}>
          <MoreHorizontal size={17} />
        </Menu>
        {app && (app.status === "saved" || app.status === "tailored") && (
          <button type="button" className="btn" onClick={() => void saveApplication({ ...app, status: "applied" })}>
            Mark applied
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={exporting}
          onClick={async () => {
            setExporting(true);
            await exportPdf(doc);
            setExporting(false);
          }}
        >
          <Download size={15} /> {exporting ? "Saving" : "Save PDF"}
        </button>
      </header>
      <Split
        storageKey="workspace.split"
        initial={0.4}
        left={<Chat workspace={workspace} ask={ask} />}
        right={
          <div className="side">
            <div className="side-tabs">
              <Tabs label="Resume" tabs={tabs} value={tab} onChange={setTab} />
              <span className="grow" />
              <span className="side-note">{page.busy ? "Making the page" : tab === "page" && page.sheets && !page.error ? "Click any line to edit it" : ""}</span>
              {tab === "page" && <ZoomControl {...zoom} />}
            </div>
            {tab === "page" && (
              <PageView
                workspace={workspace}
                page={page}
                zoom={zoom.zoom}
                onAsk={askChat}
                onSource={(n) => {
                  setLine(n);
                  setTab("source");
                }}
              />
            )}
            {tab === "source" && <SourceView workspace={workspace} line={line} />}
            {tab === "history" && (
              <div className="side-scroll">
                <HistoryView
                  versions={workspace.versions}
                  current={workspace.version}
                  onRestore={async (v) => {
                    if (await run("That version wasn't restored", () => api.restoreVersion(doc, v.id))) setTab("page");
                  }}
                />
              </div>
            )}
            {tab === "job" && app && (
              <div className="side-scroll">
                <JobView workspace={workspace} app={app} onAsk={askChat} />
              </div>
            )}
          </div>
        }
      />
    </div>
  );
}
