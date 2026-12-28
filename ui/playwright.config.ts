import { defineConfig } from "@playwright/test";

// Browser tests of the built interface on the real Python backend. Build first: npm run build.
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  fullyParallel: true,
  workers: 3,
  use: { viewport: { width: 1440, height: 900 }, trace: "off" },
  webServer: {
    command: "uv run python -m tests.bridge_server --port 4174",
    cwd: "..",
    url: "http://127.0.0.1:4174/",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
