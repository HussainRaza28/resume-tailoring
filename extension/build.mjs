// Builds the extension into dist/: one bundled script per entry point, plus the
// static files (manifest and HTML). Chrome loads dist/ with "Load unpacked".
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("static", "dist", { recursive: true });

// The sites the Autofill button shows up on are listed once, in src/fill/hosts.json.
const manifest = JSON.parse(readFileSync("static/manifest.json", "utf8"));
const hosts = JSON.parse(readFileSync("src/fill/hosts.json", "utf8"));
manifest.content_scripts[0].matches = hosts.map((host) => `https://*.${host}/*`);
writeFileSync("dist/manifest.json", JSON.stringify(manifest, null, 2) + "\n");

await build({
  entryPoints: { content: "src/content.ts", popup: "src/popup.ts", options: "src/options.ts", background: "src/background.ts" },
  bundle: true,
  // Content scripts can't load modules, so each entry becomes one plain script.
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  logLevel: "info",
});
