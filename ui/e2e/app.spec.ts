import { type Page, expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

// The built interface, opened from file:// as the desktop app opens it, on the
// real Python backend. tests/bridge_server.py answers the calls that pywebview
// would, with the offline demo as the model and made-up job lists.

const APP = new URL("../dist/index.html", import.meta.url).href;
const posting = readFileSync(new URL("../../tests/fixtures/sample_posting.txt", import.meta.url), "utf8");
const mod = process.platform === "darwin" ? "Meta" : "Control";

const errors: string[] = [];

/** Open the app on a backend of its own. */
async function open(page: Page, backend: string) {
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((url) => {
    (window as unknown as { pywebview: unknown }).pywebview = {
      api: {
        call: async (command: string, args: Record<string, unknown>) => {
          const res = await fetch(url, { method: "POST", body: JSON.stringify({ command, args }) });
          const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
          for (const l of lines.slice(0, -1)) (window as unknown as { __tailorEmit: (c: string, e: unknown) => void }).__tailorEmit(l.channel, l.event);
          return lines.at(-1).reply;
        },
      },
    };
  }, `http://127.0.0.1:4174/${backend}-${Date.now()}`);
  await page.goto(APP);
}

const go = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click();
const pageOne = (page: Page) => page.getByRole("img", { name: "Resume, page 1" });
const lineOf = (page: Page, text: string) => page.getByRole("button", { name: new RegExp(`^Edit: .*${text}`) });

/** Paste the sample posting on Home and wait for the first reply and the page. */
async function tailor(page: Page) {
  await page.getByLabel("Job link, description or screenshot").fill(posting);
  await page.getByRole("button", { name: "Tailor my resume" }).click();
  await expect(page.getByRole("region", { name: "What changed" })).toBeVisible({ timeout: 60_000 });
  await expect(pageOne(page)).toBeVisible({ timeout: 90_000 });
}

test.beforeEach(() => void errors.splice(0));
test.afterEach(() => expect(errors).toEqual([]));

test("a pasted posting becomes a tailored resume, a PDF and an application", async ({ page }) => {
  await open(page, "pasted");
  await expect(page.locator("html")).toHaveAttribute("data-backend", "python");
  await tailor(page);

  await expect(page.getByRole("heading", { level: 1, name: "Larkspur Freight" })).toBeVisible();
  const changed = page.getByRole("region", { name: "What changed" });
  await expect(changed).toContainText("2 lines changed");
  await expect(changed.locator("ins").first()).toBeVisible();
  await expect(lineOf(page, "Supported patrons")).toBeVisible();

  // The whole page fits its pane, and fits again when the window changes shape.
  const fits = async () => {
    const c = (await pageOne(page).boundingBox())!;
    const d = (await page.locator(".desk").boundingBox())!;
    return c.width <= d.width && c.height <= d.height && c.y >= d.y && c.y + c.height <= d.y + d.height + 1;
  };
  expect(await fits()).toBe(true);
  await page.setViewportSize({ width: 1600, height: 720 });
  await expect.poll(fits).toBe(true);
  await page.setViewportSize({ width: 1180, height: 1000 });
  await expect.poll(fits).toBe(true);

  // A plain request changes any text, a date included.
  await page.getByLabel("Message").fill("change May 2027 to December 2027");
  await page.getByLabel("Message").press("Enter");
  await expect(page.getByText("May 2027 is now December 2027")).toBeVisible({ timeout: 60_000 });
  await expect(lineOf(page, "Expected December 2027")).toBeVisible({ timeout: 60_000 });

  // Undo sits with the reply that made the change.
  await changed.last().getByRole("button", { name: "Undo" }).click();
  await expect(lineOf(page, "Expected May 2027")).toBeVisible({ timeout: 60_000 });

  await page.getByRole("button", { name: "Save PDF" }).click();
  await expect(page.getByText("Saved Jordan_Sample_Resume_Larkspur_Freight.pdf")).toBeVisible({ timeout: 60_000 });

  await page.getByRole("button", { name: "Mark applied" }).click();
  await go(page, "Applications");
  await expect(page.getByRole("row", { name: /Larkspur Freight/ })).toContainText("Follow up in 10 days");
});

test("any line on the page can be edited, added to or deleted by clicking it", async ({ page }) => {
  await open(page, "lines");
  await go(page, "Main resume");
  await expect(pageOne(page)).toBeVisible({ timeout: 90_000 });
  const editor = page.getByRole("dialog", { name: "Edit this line" });

  await lineOf(page, "Set up 20 laptops").click();
  await expect(editor.getByLabel("Line text")).toHaveValue("Set up 20 laptops for a weekly coding club for middle school students");
  await editor.getByLabel("Line text").fill("Set up 25 laptops for a weekly coding club");
  await editor.getByLabel("Line text").press("Enter");
  await expect(editor).toHaveCount(0);
  await expect(lineOf(page, "Set up 25 laptops")).toBeVisible({ timeout: 60_000 });

  // The name at the top is as open to change as a bullet.
  await lineOf(page, "Jordan Sample").first().click();
  await editor.getByLabel("Line text").fill((await editor.getByLabel("Line text").inputValue()).replace("Jordan", "Jo"));
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(lineOf(page, "Jo Sample")).toBeVisible({ timeout: 60_000 });

  await lineOf(page, "Set up 25 laptops").click();
  await editor.getByRole("button", { name: "Add below" }).click();
  await editor.getByLabel("New line").fill("Taught 12 students to use Git");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(lineOf(page, "Taught 12 students")).toBeVisible({ timeout: 60_000 });

  await lineOf(page, "Taught 12 students").click();
  await editor.getByRole("button", { name: "Delete" }).click();
  await expect(lineOf(page, "Taught 12 students")).toHaveCount(0, { timeout: 60_000 });

  // The keyboard undoes it, and typing in the message box is left alone.
  await page.getByLabel("Message").press(`${mod}+z`);
  await expect(lineOf(page, "Taught 12 students")).toHaveCount(0);
  await page.getByRole("tab", { name: "Page" }).focus();
  await page.keyboard.press(`${mod}+z`);
  await expect(lineOf(page, "Taught 12 students")).toBeVisible({ timeout: 60_000 });
});

test("the source is open to any edit, and a broken one says what's wrong", async ({ page }) => {
  await open(page, "source");
  await go(page, "Main resume");
  await expect(pageOne(page)).toBeVisible({ timeout: 90_000 });
  await page.getByRole("tab", { name: "Source" }).click();
  const source = page.getByRole("textbox", { name: "LaTeX source" });
  await expect(source).toContainText("begin{document}");

  await source.focus();
  await page.keyboard.press("End");
  await page.keyboard.type("\n\\notacommand");
  await expect(page.getByText("Not saved yet")).toBeVisible();
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 30_000 });

  await page.getByRole("tab", { name: "Page" }).click();
  const problem = page.getByRole("alert");
  await expect(problem).toContainText("doesn't compile", { timeout: 60_000 });
  await expect(problem).toContainText("Undefined control sequence");
  await expect(pageOne(page)).toBeVisible();
  await problem.getByRole("button", { name: /^Open line/ }).click();
  await expect(page.locator(".cm-activeLine")).toContainText("notacommand");

  // Every version is there to go back to.
  await page.getByRole("tab", { name: "History" }).click();
  const versions = page.getByRole("list", { name: "Versions" });
  await expect(versions.getByRole("listitem").first()).toContainText("Current");
  await versions.getByRole("listitem").first().getByRole("button").first().click();
  await expect(versions).toContainText("notacommand");
  await versions.getByRole("button", { name: "Go back to this" }).last().click();
  await expect(problem).toHaveCount(0, { timeout: 60_000 });
  await expect(pageOne(page)).toBeVisible();
});

test("jobs can be searched, saved and tailored to", async ({ page }) => {
  await open(page, "jobs");
  await expect(page.getByRole("heading", { name: "New roles that fit" })).toBeVisible({ timeout: 30_000 });
  await go(page, "Jobs");
  const jobs = page.locator(".job");
  await expect(jobs).toHaveCount(7);
  await expect(page.getByText("Some lists didn't load")).toBeVisible();
  await expect(jobs.filter({ hasText: "Copperline" })).toContainText("US citizens only");

  await page.getByRole("button", { name: "New grad" }).click();
  await expect(jobs).toHaveCount(1);
  await page.getByRole("button", { name: "Internships" }).click();
  await page.getByLabel("List", { exact: true }).selectOption("zero2sudo");
  await expect(jobs).toContainText("Meridian Pay");
  await page.getByLabel("List", { exact: true }).selectOption("");
  await page.getByLabel("Search jobs").fill("intern python -data");
  await expect(jobs).toHaveCount(1);

  await jobs.getByRole("button", { name: "Tailor" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Larkspur Freight" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "What changed" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("tab", { name: "Job" }).click();
  await expect(page.getByLabel("Job description")).toHaveValue(/40,000 deliveries/);

  // A site that can't be read asks for the description instead.
  await go(page, "Jobs");
  await jobs.filter({ hasText: "Harbor Robotics" }).getByRole("button", { name: "Tailor" }).click();
  await page.getByLabel("Job description").fill(posting);
  await page.getByRole("button", { name: "Tailor my resume" }).click();
  await expect(page.getByRole("region", { name: "What changed" })).toBeVisible({ timeout: 60_000 });
});

test("applications can be added, moved and deleted", async ({ page }) => {
  await open(page, "applications");
  await go(page, "Applications");
  await page.getByRole("button", { name: "Add one you already sent" }).click();
  const dialog = page.getByRole("dialog", { name: "Add an application" });
  await dialog.getByLabel("Company").fill("Tidewater Health");
  await dialog.getByLabel("Role").fill("Backend Intern");
  await dialog.getByRole("button", { name: "Add" }).click();
  const row = page.getByRole("row", { name: /Tidewater Health/ });
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "Status: Applied" }).click();
  await page.getByRole("menuitemradio", { name: "Interview" }).click();
  await expect(row.getByRole("button", { name: "Status: Interview" })).toBeVisible();

  await page.getByRole("button", { name: "Board" }).click();
  await page.locator(".board li").dragTo(page.getByRole("region", { name: "Offer" }));
  await expect(page.getByRole("region", { name: "Offer" })).toContainText("Tidewater Health");

  await page.getByRole("button", { name: "List", exact: true }).click();
  page.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "Actions for Tidewater Health" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("heading", { name: "No applications yet" })).toBeVisible();
});

test("notes come over from another chat and from a file, with history", async ({ page }) => {
  await open(page, "about");
  await page.getByRole("button", { name: "Set up About me" }).click();
  await expect(page.getByRole("button", { name: "Copy the request" })).toBeVisible();
  await page.getByLabel("The other chat's answer").fill("## Who I am\n- I graduate in May 2027");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const notes = page.getByRole("textbox", { name: "About me" });
  await expect(notes).toHaveValue(/graduate in May 2027/);

  await page.locator('input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("TrailMap is used by 140 members of the university hiking club.\nTrailMap had 25 contributors on GitHub over 2 semesters."),
  });
  // The resume already says the first one, so only the second is offered.
  const found = page.getByRole("dialog", { name: "Found in notes.txt" });
  await expect(found.getByRole("checkbox")).toHaveCount(1, { timeout: 30_000 });
  await expect(found).toContainText("1 more were left out");
  await found.getByRole("button", { name: "Add 1" }).click();
  await expect(notes).toHaveValue(/25 contributors on GitHub/);

  // Typing saves itself.
  await notes.fill("## Who I am\n- Something else");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(notes).toHaveValue(/25 contributors on GitHub/);
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("dialog", { name: "History of About me" }).getByRole("listitem")).toHaveCount(3);
});

test("a message that fails goes back in the box, with a way to fix it", async ({ page }) => {
  await open(page, "failure");
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("radio", { name: /^Claude API/ }).check();
  await expect(page.getByLabel("Anthropic API key")).toBeVisible();
  await go(page, "Main resume");
  await page.getByLabel("Message").fill("Make it better");
  await page.getByLabel("Message").press("Enter");
  await expect(page.getByRole("alert")).toContainText("That didn't go through", { timeout: 30_000 });
  await expect(page.getByLabel("Message")).toHaveValue("Make it better");
  await page.getByRole("alert").getByRole("button", { name: "Open Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();

  // Settings and the theme are still there after a restart.
  await page.getByRole("button", { name: "Dark" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("button", { name: /^Settings/ })).toContainText("Claude Sonnet 5.5");
});

test("a new computer starts by asking for the resume", async ({ page }) => {
  await open(page, "no-resume");
  await expect(page.getByText("Start with your resume")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose a .tex file" })).toBeVisible();
  await page.getByLabel("Job link, description or screenshot").fill(posting);
  await expect(page.getByRole("button", { name: "Tailor my resume" })).toBeDisabled();
  // A job can still be kept for later.
  await page.getByRole("button", { name: "Save for later" }).click();
  await go(page, "Applications");
  await expect(page.locator(".apps tbody tr")).toHaveCount(1);
});
