import { defineConfig } from "@playwright/test";

/**
 * Browser tests with the built extension loaded in Chromium (live/). They
 * need `npm run build` first; `npm run live` does both.
 */
export default defineConfig({
  testDir: "live",
  timeout: 120_000,
  // Each test file, and each test in profile.spec.ts, has a browser of its own.
  workers: 3,
  reporter: "list",
  use: { trace: "off" },
});
