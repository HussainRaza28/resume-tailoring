/** Start Chromium with the built extension loaded. */
import { type BrowserContext, type Worker, chromium, expect } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
export const temp = (name: string) => mkdtempSync(join(tmpdir(), `tailor-${name}-`));

export interface Launched {
  context: BrowserContext;
  worker: Worker;
  /** The extension's ID. */
  id: string;
}

export async function launch(extension = DIST, userData?: string): Promise<Launched> {
  const context = await chromium.launchPersistentContext(userData ?? temp("data"), {
    headless: true,
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  // A first install opens the profile page by itself. Let it, or it takes over the tab a test opens next.
  if (!userData) await expect.poll(() => context.pages().some((p) => p.url().endsWith("/options.html"))).toBe(true);
  return { context, worker, id };
}
