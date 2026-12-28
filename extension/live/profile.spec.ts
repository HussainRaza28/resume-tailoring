/**
 * The profile page, versions, backups and saved answers, in real Chromium with
 * the extension loaded. The first test is the one that matters most: a new
 * version unzipped into another folder has to find the profile the old one saved.
 */
import { type BrowserContext, type Page, type Worker, expect, test } from "@playwright/test";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROFILE } from "../test/sampleProfile";
import { DIST, launch, temp } from "./launch";

async function profilePage(context: BrowserContext, id: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`chrome-extension://${id}/options.html`);
  await expect(page.getByLabel("First name", { exact: true })).toBeVisible();
  return page;
}

test.describe.configure({ mode: "parallel" });

const errors: string[] = [];
test.beforeEach(() => void errors.splice(0));
test.afterEach(() => expect(errors).toEqual([]));

const stored = (worker: Worker, key: string) => worker.evaluate(async (k) => (await chrome.storage.local.get([k]))[k], key) as Promise<any>;
const saved = (page: Page) => expect(page.locator("#saved")).toHaveText("Saved");

test("an update in a new folder keeps the profile", async () => {
  const userData = temp("kept");
  const [one, two] = [temp("v1"), temp("v2")];
  cpSync(DIST, one, { recursive: true });
  cpSync(DIST, two, { recursive: true });

  const before = await launch(one, userData);
  const page = await profilePage(before.context, before.id);
  await page.getByLabel("First name", { exact: true }).fill("Jordan");
  await saved(page);
  await before.context.close();

  const manifest = JSON.parse(readFileSync(join(two, "manifest.json"), "utf8"));
  writeFileSync(join(two, "manifest.json"), JSON.stringify({ ...manifest, version: "9.9.9" }));
  const after = await launch(two, userData);
  expect(after.id).toBe(before.id);
  const again = await profilePage(after.context, after.id);
  await expect(again.getByLabel("First name", { exact: true })).toHaveValue("Jordan");
  await after.context.close();
});

test("the page saves as you type, and goes back to any version", async () => {
  const { context, worker, id } = await launch();
  const page = await profilePage(context, id);
  await expect(page.locator("#start")).toBeVisible();
  await page.getByLabel("First name", { exact: true }).fill("Jordan");
  await page.getByRole("button", { name: "Add a role" }).click();
  await page.getByLabel("Job title").fill("Intern");
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("When a form asks").fill("Shirt size");
  await page.getByLabel("Answer", { exact: true }).fill("M");
  await saved(page);
  expect(await stored(worker, "profile")).toMatchObject({ firstName: "Jordan", work: [{ title: "Intern" }], answers: [{ question: "Shirt size", answer: "M" }] });

  // Closing the tab right after typing loses nothing.
  await page.getByLabel("Email").fill("jordan@example.com");
  await page.close();
  await expect.poll(async () => (await stored(worker, "profile")).email).toBe("jordan@example.com");

  const second = await profilePage(context, id);
  await expect(second.locator("#start")).toBeHidden();
  await second.locator("#work").getByRole("button", { name: "Remove" }).click();
  await saved(second);
  expect((await stored(worker, "profile")).work).toEqual([]);
  await expect(second.locator("#version-list li").first()).toContainText("Role 1");
  await second.getByRole("button", { name: "Go back to this" }).first().click();
  await expect(second.getByLabel("Job title")).toHaveValue("Intern");
  expect((await stored(worker, "profile")).work).toHaveLength(1);
  await context.close();
});

test("a backup brings everything back in a fresh install", async () => {
  const { context, worker, id } = await launch();
  await worker.evaluate((profile) => chrome.storage.local.set({ profile }), PROFILE);
  const page = await profilePage(context, id);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save a backup now" }).click()]);
  const file = join(temp("backup"), download.suggestedFilename());
  await download.saveAs(file);
  await context.close();

  const fresh = await launch();
  const empty = await profilePage(fresh.context, fresh.id);
  await empty.locator("#file").setInputFiles(file);
  await empty.getByRole("button", { name: "Use this backup" }).click();
  await expect(empty.getByLabel("First name", { exact: true })).toHaveValue("Jordan");
  expect(await stored(fresh.worker, "profile")).toEqual(PROFILE);
  await fresh.context.close();
});

test("the backup file is written by itself after a change", async () => {
  const { context, worker, id } = await launch();
  const page = await profilePage(context, id);
  await page.getByLabel("First name", { exact: true }).fill("Jordan");
  await saved(page);
  await expect.poll(() => worker.evaluate(async () => (await chrome.alarms.getAll()).map((a) => a.name))).toEqual(["backup"]);
  // Half a minute from now: bring it forward.
  await worker.evaluate(() => chrome.alarms.create("backup", { when: Date.now() + 200 }));
  await expect(page.locator("#backup-status")).toContainText("Tailor Autofill/Autofill backup", { timeout: 10_000 });
  const [item] = await worker.evaluate(() => chrome.downloads.search({}));
  expect(item).toMatchObject({ state: "complete", mime: "application/json" });
  await context.close();
});

/** The pages here are made up. With an icon of their own, the browser never asks the real site for one. */
const ICON = `<link rel="icon" href="data:,">`;
const FORM = (extra: string) => `<!doctype html><title>Apply</title>${ICON}<h1>Platform Intern</h1><main></main><script>
  // Drawn after the page has loaded, as most job sites do.
  setTimeout(() => { document.querySelector("main").innerHTML = ${JSON.stringify(`<form>
    <p><label for="n">Full name</label><input id="n"></p><p><label for="e">Email</label><input id="e"></p>
    <p><label for="r">Resume</label><input id="r" type="file"></p>${extra}<button>Submit application</button></form>`)}; }, 700);
</script>`;

test("an answer given once is filled in on the next site", async () => {
  const { context, worker } = await launch();
  await worker.evaluate((profile) => chrome.storage.local.set({ profile }), PROFILE);
  await context.route("https://apply.workable.com/**", (r) =>
    r.fulfill({ contentType: "text/html", body: FORM(`<p><label for="h">How many hours per week can you work?</label><input id="h"></p><p><label for="s">Social Security Number</label><input id="s"></p>`) }),
  );
  await context.route("https://acme.bamboohr.com/**", (r) => r.fulfill({ contentType: "text/html", body: FORM(`<p><label for="h">Hours you can work a week</label><input id="h"></p>`) }));

  const page = await context.newPage();
  await page.goto("https://apply.workable.com/acme/j/1/apply/");
  await page.locator("#tailor-autofill-button button").click();
  await expect(page.locator("#tailor-autofill-summary .text")).toHaveText("Filled 2 fields, 3 left for you");
  await expect(page.getByLabel("Full name")).toHaveValue("Jordan Sample");
  await page.getByLabel("How many hours").fill("20");
  await page.getByLabel("Social Security").fill("000-00-0000");
  await page.getByRole("heading").click();
  await expect(page.locator("#tailor-autofill-note")).toContainText("How many hours per week can you work?");
  expect((await stored(worker, "profile")).answers).toEqual([{ question: "How many hours per week can you work?", answer: "20" }]);

  await page.goto("https://acme.bamboohr.com/careers/2");
  await page.locator("#tailor-autofill-button button").click();
  await expect(page.getByLabel("Hours you can work")).toHaveValue("20");
  await context.close();
});

test("the button stays off pages that aren't an application", async () => {
  const { context } = await launch();
  await context.route("https://app.rippling.com/**", (r) => r.fulfill({ contentType: "text/html", body: `${ICON}<label for="e">Email</label><input id="e"><label for="p">Password</label><input id="p" type="password">` }));
  const page = await context.newPage();
  await page.goto("https://app.rippling.com/login");
  await page.waitForTimeout(1_500);
  await expect(page.locator("#tailor-autofill-button")).toHaveCount(0);
  await context.close();
});

test("once Chrome allows every site, the button is on a company's own application page", async () => {
  // Chrome's question can't be answered from a test, so this copy is allowed every site from the start.
  const copy = temp("any-site");
  cpSync(DIST, copy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
  writeFileSync(join(copy, "manifest.json"), JSON.stringify({ ...manifest, host_permissions: ["*://*/*"] }));
  const { context, worker } = await launch(copy);
  await worker.evaluate((profile) => chrome.storage.local.set({ profile }), PROFILE);
  await expect.poll(() => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length)).toBe(1);
  await context.route("https://careers.example.com/**", (r) => r.fulfill({ contentType: "text/html", body: FORM("") }));
  const page = await context.newPage();
  await page.goto("https://careers.example.com/apply/3");
  await page.locator("#tailor-autofill-button button").click();
  await expect(page.getByLabel("Full name")).toHaveValue("Jordan Sample");
  await context.close();

  // Without that permission it stays away, and the popup's button still works there.
  const plain = await launch();
  await plain.context.route("https://careers.example.com/**", (r) => r.fulfill({ contentType: "text/html", body: FORM("") }));
  const other = await plain.context.newPage();
  await other.goto("https://careers.example.com/apply/3");
  await expect(other.getByLabel("Full name")).toBeVisible();
  await other.waitForTimeout(1_000);
  await expect(other.locator("#tailor-autofill-button")).toHaveCount(0);
  await plain.context.close();
});

test("an answer saved from a job site shows up in a profile page that's open", async () => {
  const { context, worker, id } = await launch();
  await worker.evaluate((profile) => chrome.storage.local.set({ profile }), PROFILE);
  const page = await profilePage(context, id);
  await page.evaluate(() => chrome.runtime.sendMessage({ type: "keep", label: "Shirt size", key: null, answer: "M", what: "Answers from acme.example" }));
  await expect(page.getByLabel("When a form asks")).toHaveValue("Shirt size");
  // And typing in the page afterwards doesn't lose it.
  await page.getByLabel("City").fill("Springfield");
  await saved(page);
  expect(await stored(worker, "profile")).toMatchObject({ city: "Springfield", answers: [{ question: "Shirt size", answer: "M" }] });
  await context.close();
});
