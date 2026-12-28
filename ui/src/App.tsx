/** The frame: the sidebar, and whichever screen is open. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { BriefcaseBusiness, FileText, LayoutList, PanelLeft, Plus, Settings as Gear, UserRound } from "lucide-react";
import { BASE, type Application, modelLabel } from "./lib/api";
import { errorText } from "./lib/ipc";
import { NavContext, type Route } from "./lib/nav";
import { isMod, modKey } from "./lib/platform";
import { changeSetting, loadApp, useStore, watchOutside } from "./lib/store";
import { useOpenApplication } from "./lib/useOpen";
import AboutScreen from "./screens/AboutScreen";
import ApplicationsScreen from "./screens/ApplicationsScreen";
import HomeScreen from "./screens/HomeScreen";
import JobsScreen from "./screens/JobsScreen";
import SettingsScreen from "./screens/SettingsScreen";
import WorkspaceScreen from "./screens/WorkspaceScreen";
import Toasts from "./ui/Toasts";

const NAV = [
  { screen: "jobs", label: "Jobs", icon: BriefcaseBusiness },
  { screen: "applications", label: "Applications", icon: LayoutList },
  { screen: "about", label: "About me", icon: UserRound },
] as const;
const RECENT = 14;

function useTheme(): [string, (t: string) => void] {
  const theme = useStore((s) => s.settings.theme ?? "light");
  useEffect(() => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = theme === "dark" || (theme === "system" && dark.matches) ? "dark" : "light";
    };
    apply();
    dark.addEventListener("change", apply);
    return () => dark.removeEventListener("change", apply);
  }, [theme]);
  return [theme, (t) => void changeSetting("theme", t)];
}

function Sidebar({ route, go }: { route: Route; go: (r: Route) => void }) {
  const applications = useStore((s) => s.applications);
  const turns = useStore((s) => s.turns);
  const settings = useStore((s) => s.settings);
  const { open, opening } = useOpenApplication();
  const recent = applications.slice(0, RECENT);
  const at = (screen: string) => (route.screen === screen ? "page" : undefined);
  const isOpen = (a: Application) => route.screen === "workspace" && route.doc === a.run_id;

  return (
    <nav className="sidebar" aria-label="Main">
      <button type="button" className="new-app" aria-current={at("home")} title={`New application ${modKey}N`} onClick={() => go({ screen: "home" })}>
        <Plus size={16} /> New application
      </button>
      <ul className="nav">
        {NAV.map(({ screen, label, icon: Icon }) => (
          <li key={screen}>
            <button type="button" aria-current={at(screen)} onClick={() => go({ screen })}>
              <Icon size={16} /> {label}
            </button>
          </li>
        ))}
        <li>
          <button type="button" aria-current={route.screen === "workspace" && route.doc === BASE ? "page" : undefined} onClick={() => go({ screen: "workspace", doc: BASE })}>
            <FileText size={16} /> Main resume
          </button>
        </li>
      </ul>
      {recent.length > 0 && (
        <div className="recent">
          <h2>Recent</h2>
          <ul>
            {recent.map((a) => (
              <li key={a.id}>
                <button type="button" aria-current={isOpen(a) ? "page" : undefined} title={[a.company, a.role].filter(Boolean).join(", ")} onClick={() => void open(a)}>
                  <span className="recent-name">{a.company || "New application"}</span>
                  <span className="recent-role">{a.role}</span>
                  {(opening === a.id || (a.run_id && turns[a.run_id])) && <span className="spinner" aria-label="Working" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <span className="grow" />
      <button type="button" className="nav-settings" aria-current={at("settings")} title="Settings" onClick={() => go({ screen: "settings" })}>
        <Gear size={16} />
        <span>
          Settings
          <span>{modelLabel(settings)}</span>
        </span>
      </button>
    </nav>
  );
}

export default function App() {
  const info = useStore((s) => s.info);
  const [error, setError] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>({ screen: "home" });
  const [sidebar, setSidebar] = useState(() => localStorage.getItem("sidebar") !== "hidden");
  const [theme, setTheme] = useTheme();

  const go = useCallback((next: Route) => setRoute(next), []);
  const nav = useMemo(() => ({ route, go }), [route, go]);
  const toggleSidebar = useCallback(() => {
    setSidebar((shown) => {
      localStorage.setItem("sidebar", shown ? "hidden" : "shown");
      return !shown;
    });
  }, []);

  useEffect(() => {
    loadApp().catch((e) => setError(errorText(e)));
    return watchOutside();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isMod(e) || e.shiftKey || e.altKey) return;
      if (e.key === "n") go({ screen: "home" });
      else if (e.key === "b") toggleSidebar();
      else if (e.key === ",") go({ screen: "settings" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, toggleSidebar]);

  if (error) {
    return (
      <div className="screen-empty" role="alert">
        <h2>Tailor couldn't open your data</h2>
        <p>{error}</p>
        <button type="button" className="btn" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    );
  }
  return (
    <NavContext.Provider value={nav}>
      <div className="app" data-sidebar={sidebar}>
        {sidebar && <Sidebar route={route} go={go} />}
        <main>
          <button type="button" className="icon-btn sidebar-toggle" aria-label={sidebar ? "Hide the sidebar" : "Show the sidebar"} title={`${sidebar ? "Hide" : "Show"} the sidebar ${modKey}B`} onClick={toggleSidebar}>
            <PanelLeft size={17} />
          </button>
          {info && route.screen === "home" && <HomeScreen />}
          {info && route.screen === "jobs" && <JobsScreen />}
          {info && route.screen === "applications" && <ApplicationsScreen />}
          {info && route.screen === "about" && <AboutScreen />}
          {info && route.screen === "settings" && <SettingsScreen theme={theme} setTheme={setTheme} />}
          {info && route.screen === "workspace" && <WorkspaceScreen doc={route.doc} ask={route.ask} />}
        </main>
        <Toasts />
      </div>
    </NavContext.Provider>
  );
}
