/** Which screen is showing. */
import { createContext, useContext } from "react";

export type Route =
  | { screen: "home" | "jobs" | "applications" | "about" | "settings" }
  /** The main resume or an application's. `ask` puts text in the message box. */
  | { screen: "workspace"; doc: string; ask?: string };

export const NavContext = createContext<{ route: Route; go: (route: Route) => void }>({ route: { screen: "home" }, go: () => {} });
export const useNav = () => useContext(NavContext);
