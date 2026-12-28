/** The model, the main resume, connections and where things are kept. */
import { type ReactNode, useEffect, useState } from "react";
import { type CliStatus, type DesktopStatus, type KeyStatus, type ProviderId, api } from "../lib/api";
import { money } from "../lib/format";
import { errorText } from "../lib/ipc";
import { useNav } from "../lib/nav";
import { pickFolder, pickProgram, pickTexFile, reveal } from "../lib/platform";
import { attempt, changeSetting, setInfo, toast, useStore } from "../lib/store";

const PROVIDERS: { id: ProviderId; name: string; about: string }[] = [
  { id: "claude_code", name: "Claude, on your plan", about: "Uses the Claude subscription you already pay for, through Claude Code on this computer." },
  { id: "codex", name: "ChatGPT, on your plan", about: "Uses your ChatGPT subscription, through Codex on this computer." },
  { id: "claude_api", name: "Claude API", about: "Pay for what you use, with an API key." },
  { id: "gemini", name: "Gemini", about: "Has a free tier. Needs an API key." },
  { id: "ollama", name: "Ollama", about: "Runs on this computer. Nothing leaves it." },
  { id: "demo", name: "Offline demo", about: "Follows a few simple requests, to try the app without a model." },
];

function Section({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) {
  return (
    <section className="setting">
      <div className="setting-about">
        <h2>{title}</h2>
        {about && <p>{about}</p>}
      </div>
      <div className="setting-body">{children}</div>
    </section>
  );
}

/** An API key: saved in the system's keychain and never shown again. */
function KeyField({ provider, label, hint }: { provider: "claude_api" | "gemini"; label: string; hint: string }) {
  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [value, setValue] = useState("");
  useEffect(() => void api.keyStatus(provider).then(setStatus, () => setStatus(null)), [provider]);
  if (status?.saved) {
    return (
      <div className="field">
        <span>{label}</span>
        <div className="row">
          <span className="grow mono">{status.masked}</span>
          <button type="button" className="btn btn-s" onClick={async () => (await attempt("The key wasn't removed", async () => (await api.deleteKey(provider), true))) && setStatus({ ...status, saved: false })}>
            Remove
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="field"
      onSubmit={async (e) => {
        e.preventDefault();
        const saved = await attempt("The key wasn't saved", () => api.saveKey(provider, value));
        if (!saved) return;
        setStatus(saved);
        setValue("");
      }}
    >
      <span>{label}</span>
      <div className="row">
        <input className="input grow mono" type="password" autoComplete="off" spellCheck={false} aria-label={label} placeholder={hint} value={value} onChange={(e) => setValue(e.target.value)} />
        <button type="submit" className="btn" disabled={!value.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

/** Whether the claude or codex command is here and signed in, with a way to point at it by hand. */
function CliRow({ kind }: { kind: "claude_code" | "codex" }) {
  const key = `path.${kind}` as const;
  const chosen = useStore((s) => s.settings[key] ?? "");
  const [status, setStatus] = useState<CliStatus | "checking" | null>("checking");
  const check = () => {
    setStatus("checking");
    (kind === "claude_code" ? api.claudeCodeStatus() : api.codexStatus()).then(setStatus, () => setStatus(null));
  };
  useEffect(check, [kind, chosen]);

  const name = kind === "claude_code" ? "Claude Code" : "Codex";
  let text = `Looking for ${name}`;
  let help: ReactNode = null;
  if (status !== "checking") {
    if (!status?.installed) {
      text = `${name} wasn't found on this computer`;
      help =
        kind === "claude_code" ? (
          <>
            Install Claude Code and sign in with <code>claude auth login</code>. If it's installed already, choose where the <code>claude</code> command is.
          </>
        ) : (
          <>
            Install it with <code>npm install -g @openai/codex</code>, then run <code>codex login</code>. If it's installed already, choose where the <code>codex</code> command is.
          </>
        );
    } else if (!status.signed_in) {
      text = `${name} is installed but not signed in`;
      help = (
        <>
          Run <code>{kind === "claude_code" ? "claude auth login" : "codex login"}</code> in a terminal, then check again.
        </>
      );
    } else text = `${name} is ready`;
  }
  const ready = status !== "checking" && !!status?.installed && status.signed_in;
  return (
    <div className="cli">
      <div className="row">
        <span className="light" data-on={ready} data-wait={status === "checking"} aria-hidden="true" />
        <span className="grow">{text}</span>
        {!ready && status !== "checking" && (
          <button type="button" className="btn btn-s" onClick={check}>
            Check again
          </button>
        )}
        <button
          type="button"
          className="btn btn-s btn-quiet"
          onClick={async () => {
            const path = await pickProgram();
            if (path) void changeSetting(key, path);
          }}
        >
          Choose it
        </button>
        {chosen && (
          <button type="button" className="btn btn-s btn-quiet" onClick={() => void changeSetting(key, "")}>
            Search again
          </button>
        )}
      </div>
      {help && <p>{help}</p>}
      {status !== "checking" && status?.path && <p className="mono path">{status.path}</p>}
    </div>
  );
}

function ModelOptions({ provider }: { provider: ProviderId }) {
  const settings = useStore((s) => s.settings);
  const [names, setNames] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setNames(null);
    setError(null);
    const load = provider === "ollama" ? api.ollamaModels().then((m) => m.map((x) => x.name)) : provider === "gemini" ? api.geminiModels() : null;
    load?.then(setNames, (e) => setError(errorText(e)));
  }, [provider]);

  const effort = (provider === "claude_api" || provider === "claude_code") && (
    <label className="field">
      <span>Thinking</span>
      <select className="input" value={settings.effort ?? ""} onChange={(e) => void changeSetting("effort", e.target.value)}>
        <option value="">The model's own default</option>
        <option value="low">Less, faster</option>
        <option value="medium">Medium</option>
        <option value="high">More, slower</option>
      </select>
    </label>
  );
  if (provider === "claude_code" || provider === "claude_api") {
    const key = `model.${provider}` as const;
    const options = provider === "claude_code" ? [["sonnet", "Sonnet"], ["opus", "Opus"]] : [["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-opus-5-5", "Claude Opus 5.5"]];
    return (
      <div className="form-pair">
        <label className="field">
          <span>Model</span>
          <select className="input" value={settings[key] ?? options[0][0]} onChange={(e) => void changeSetting(key, e.target.value)}>
            {options.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {effort}
      </div>
    );
  }
  if (provider === "codex") {
    const saved = settings["model.codex"] ?? "";
    return (
      <label className="field">
        <span>Model</span>
        <input className="input" placeholder="Codex's own default" defaultValue={saved === "default" ? "" : saved} onBlur={(e) => void changeSetting("model.codex", e.target.value.trim() || "default")} />
      </label>
    );
  }
  if (provider === "demo") return null;
  const key = `model.${provider}` as const;
  const first = provider === "gemini" ? [["gemini-flash-latest", "Gemini Flash, newest"]] : [["", "Choose a model"]];
  const all = [...first, ...(names ?? []).filter((n) => n !== first[0][0]).map((n) => [n, n])];
  return (
    <label className="field">
      <span>Model</span>
      <select className="input" value={settings[key] ?? first[0][0]} onChange={(e) => void changeSetting(key, e.target.value)}>
        {all.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      {error && <em>{error}</em>}
    </label>
  );
}

function DesktopConnection() {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.desktopStatus().then(setStatus, () => setStatus(null)), []);
  if (!status) return null;
  const run = async (work: () => Promise<DesktopStatus>, done?: string) => {
    setBusy(true);
    const next = await attempt("The Claude app wasn't changed", work);
    setBusy(false);
    if (!next) return;
    setStatus(next);
    if (done) toast({ title: done, body: "Quit the Claude app and open it again to finish." });
  };
  return (
    <Section title="Work from your own chat" about="Let the Claude desktop app read and edit the resumes kept here, so the chat that already knows you can do the work. Changes show up in Tailor as they're made, with history and undo.">
      <div className="row">
        <span className="light" data-on={status.connected && !status.outdated} aria-hidden="true" />
        <span className="grow">
          {!status.installed ? "The Claude desktop app wasn't found on this computer" : status.outdated ? "Connected to an older copy of Tailor" : status.connected ? "Connected" : "Not connected"}
        </span>
        {status.connected && (
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void run(api.disconnectDesktop, "Disconnected")}>
            Disconnect
          </button>
        )}
        {(!status.connected || status.outdated) && (
          <button type="button" className="btn btn-primary" disabled={busy || !status.installed} onClick={() => void run(api.connectDesktop, "Connected")}>
            {status.outdated ? "Connect again" : "Connect"}
          </button>
        )}
      </div>
      <p>
        Then open your chat there and ask something like <q>Use Tailor to start an application for this job and tailor my resume</q>.
        {!status.installed && " Without the desktop app, use More, then Copy for another chat, on any resume."}
      </p>
    </Section>
  );
}

export default function SettingsScreen({ theme, setTheme }: { theme: string; setTheme: (t: string) => void }) {
  const info = useStore((s) => s.info);
  const settings = useStore((s) => s.settings);
  const { go } = useNav();
  const [spent, setSpent] = useState<number | null>(null);
  useEffect(() => void api.spentThisMonth().then(setSpent, () => setSpent(null)), []);
  const provider = settings.provider ?? "claude_code";

  return (
    <div className="screen">
      <div className="reading settings">
        <header className="screen-head">
          <h1>Settings</h1>
        </header>

        <Section title="Model" about="Who you're talking to.">
          <div className="providers" role="radiogroup" aria-label="Model provider">
            {PROVIDERS.map((p) => (
              <label key={p.id} data-on={provider === p.id}>
                <input type="radio" name="provider" checked={provider === p.id} onChange={() => void changeSetting("provider", p.id)} />
                <span>
                  <strong>{p.name}</strong>
                  <span>{p.about}</span>
                </span>
              </label>
            ))}
          </div>
          {(provider === "claude_code" || provider === "codex") && <CliRow key={provider} kind={provider} />}
          {provider === "claude_api" && <KeyField key="claude" provider="claude_api" label="Anthropic API key" hint="sk-ant-" />}
          {provider === "gemini" && <KeyField key="gemini" provider="gemini" label="Gemini API key" hint="AIza" />}
          <ModelOptions key={`model-${provider}`} provider={provider as ProviderId} />
          {spent !== null && spent > 0 && <p>{money(spent)} on API models this month.</p>}
        </Section>

        <DesktopConnection />

        <Section title="Resume">
          <div className="row">
            <span className="grow">Main resume, the one every application starts from</span>
            {info?.has_resume && (
              <button type="button" className="btn btn-quiet" onClick={() => go({ screen: "workspace", doc: "base" })}>
                Open
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const path = await pickTexFile();
                const next = path && (await attempt("That resume wasn't added", () => api.importBaseResume(path)));
                if (!next) return;
                setInfo(next);
                toast({ title: "Main resume replaced", body: "The old one is in its history. Applications you already started keep theirs." });
              }}
            >
              {info?.has_resume ? "Replace with a file" : "Choose a .tex file"}
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.one_page !== "off"} onChange={(e) => void changeSetting("one_page", e.target.checked ? "on" : "off")} />
            <span>
              Keep it to one page
              <em>The chat trims its own edits until they fit. Ask for a second page any time.</em>
            </span>
          </label>
          <div className="row">
            <span className="grow">
              PDFs are saved in <span className="path">{settings.export_dir || "a folder you choose the first time"}</span>
            </span>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const dir = await pickFolder(settings.export_dir);
                if (dir) void changeSetting("export_dir", dir);
              }}
            >
              Change
            </button>
          </div>
        </Section>

        <Section title="Autofill extension" about="Save your resume and notes as a file, then import it in Tailor Autofill for Chrome.">
          <div className="row">
            <span className="grow">Your details, roles, schools, skills and notes</span>
            <button
              type="button"
              className="btn"
              disabled={!info?.has_resume}
              onClick={async () => {
                const path = await attempt("The file wasn't saved", api.exportAutofill);
                if (path) toast({ title: "Saved for Autofill", body: "In the extension, open your profile and choose Import from Tailor.", action: { label: "Show", run: () => void reveal(path) } });
              }}
            >
              Save the file
            </button>
          </div>
        </Section>

        <Section title="Appearance">
          <div className="segments" role="group" aria-label="Theme">
            {[
              ["light", "Light"],
              ["dark", "Dark"],
              ["system", "Same as the computer"],
            ].map(([id, name]) => (
              <button key={id} type="button" aria-pressed={theme === id} onClick={() => setTheme(id)}>
                {name}
              </button>
            ))}
          </div>
        </Section>

        <Section title="Your data" about="Resumes, conversations and notes stay in this folder. API keys are in the system keychain.">
          <p className="mono path">{info?.data_dir}</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => void attempt("The folder didn't open", api.showDataDir)}>
              Open the folder
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={async () => {
                const dir = await pickFolder(info?.data_dir);
                const next = dir && (await attempt("The folder wasn't changed", () => api.changeDataDir(dir)));
                if (!next) return;
                setInfo(next);
                toast({ title: "Folder changed", body: "Everything was copied there. The old copy is still where it was." });
              }}
            >
              Move it
            </button>
          </div>
        </Section>
        <p className="version">
          {info?.name} {info?.version}
        </p>
      </div>
    </div>
  );
}
