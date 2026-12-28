/** Dark, light or the computer's choice for the extension's own pages, remembered in this browser. */

export type Theme = "system" | "dark" | "light";
const KEY = "tailor-theme";

const known = (theme: string | null): Theme => (theme === "dark" || theme === "light" ? theme : "system");

export function savedTheme(): Theme {
  try {
    return known(localStorage.getItem(KEY));
  } catch {
    return "system";
  }
}

export function applyTheme(theme: Theme = savedTheme()): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function setTheme(name: string): void {
  const theme = known(name);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Storage can be off; the choice then lasts for this page only.
  }
  applyTheme(theme);
}
