# How Tailor works

This is a tour of the code, one part at a time. Each section says what the part does, how, and why it's built that way. File paths are relative to the repository root. The reasons behind single choices are in [DECISIONS.md](DECISIONS.md).

## The whole thing in one paragraph

Tailor keeps documents: your main resume, your About me notes, and one resume per application, each with every version it has had. You change a resume by talking about it, by clicking a line on its page, by editing the LaTeX, or from a chat in another app. All four go through the same step: the new text is saved as a version, compiled with Tectonic, and shown. The chat sends a model everything the app knows about you and the job, and the model answers with text and with find-and-replace edits. The edits are applied and compiled first, and go back to the model if something is wrong. The Chrome extension is separate and fills application forms from a profile kept in the browser.

## Map of the code

| Part | File | Job |
| --- | --- | --- |
| Commands | `app/backend.py` | Everything the app can do, one method per command |
| Bridge | `app/bridge.py` | The one door between the page and Python |
| Window | `app/main.py` | Open the pywebview window |
| Connected chat | `app/mcp_server.py`, `app/core/claude_desktop.py` | Let a chat in another app use the same commands |
| Conversation | `app/core/chat.py` | One message to the model and the edits it answers with |
| Edits | `app/core/edits.py` | Find and replace, what changed, what to double-check, merging |
| Documents | `app/core/documents.py` | Versions, undo, redo, restore |
| Clicking a line | `app/core/lines.py`, `app/core/tex.py` | From words on the page to the LaTeX they came from |
| PDF | `app/core/compile.py`, `app/core/export.py` | Run Tectonic, count pages, name the file |
| About me | `app/core/about.py`, `app/core/fact_import.py` | Notes about the person, and suggestions from a file or page |
| Skills | `app/core/skills.py`, `skills.txt` | Find skills in text and compare a posting with a resume |
| Checks | `app/core/grounding.py`, `app/core/style.py` | Numbers and names in a text; wording that reads machine-written |
| Providers | `app/providers/` | Claude Code, ChatGPT (Codex), Claude API, Gemini, Ollama, Demo |
| Jobs | `app/importers/jobs.py`, `places.py` | The public lists |
| Saving a job | `app/importers/quick_add.py`, `postings.py`, `web.py` | From a link, a caption or a screenshot to a posting |
| Storage | `app/core/db.py`, `app/core/secrets.py` | SQLite and the keychain |
| Interface | `ui/src/` | React: `screens/`, `workspace/` and shared pieces in `ui/` |
| Autofill export | `app/core/autofill.py` | The main resume as a profile for the extension |
| Autofill extension | `extension/src/` | Fill job applications in Chrome |

## 1. Documents and versions: `documents.py`

A document has a short id: `base` is the main resume, `about` is the notes, anything else is an application's resume. Saving adds a version and moves a "current" mark to it. Undo moves the mark back to the version this one was made from, redo moves it forward again, and restoring an old version adds it on top as a new one. Nothing is ever overwritten, so no edit can lose work.

The main resume and the notes are also kept as plain files in the data folder. If you change one of those files outside the app, the change is taken in as a new version the next time it's read.

An application's first version is the main resume as it was when you started. Changing the main resume later doesn't touch applications you already have.

## 2. Compiling the PDF: `compile.py`

The app compiles with Tectonic, a self-contained TeX engine that downloads the packages it needs and caches them. The app ships with its own copy.

**The XeTeX wrapper.** Tectonic runs XeTeX. The template has two lines, `\input{glyphtounicode}` and `\pdfgentounicode=1`, that only work in pdfTeX, so compiling the file directly fails with "Undefined control sequence". The app never edits your file to fix that. For each compile it writes the resume into a temporary folder as `resume.tex`, next to a small wrapper file, `tailor_main.tex`. The wrapper defines do-nothing versions of the two commands, but only if they're missing, and then `\input`s the resume. XeTeX already puts searchable Unicode text in the PDF, so ATS parsers can still read it.

**One run at a time.** On Windows, two Tectonic runs that build its format file at the same moment fail with "Access is denied". A `threading.Lock` around the Tectonic call makes compiles wait their turn. A test starts four compiles at once against a fake Tectonic that records overlaps, and the test fails when the lock is removed.

**Page count.** `pypdf` opens the PDF bytes and counts pages. A resume over one page says so on the page, with how many lines are over. It can still be exported.

**Errors.** When LaTeX refuses a source, `first_error` reads the log for the message and the line, so the page can say "Undefined control sequence on line 84" and Source can jump there.

## 3. The conversation: `chat.py`

**What goes out.** `Knowledge` holds the About me notes, the main resume as readable lines, and the job. That part stays the same through a conversation and goes first, so providers that cache a repeated prefix charge less for it. After it come the last messages, the current LaTeX with its page count, and what you just wrote, with any pictures.

**What comes back** is JSON with four fields: `reply` (shown as it streams in), `edits`, `remember` (lasting facts about you, added to About me) and `may_run_longer` (you asked for a second page). `ReplyStream` picks the reply's text out of the JSON while it's still being written.

**Carrying it out.** `take_turn` applies the edits and compiles. If an edit's text isn't in the source exactly once, if LaTeX refuses, or if the resume runs over a page nobody asked for, the model gets the problem and one more try, up to three times. The best version that compiled is kept. If none did, the resume stays as it was and the message says why.

**Nothing is refused.** The instructions tell the model to make the change you ask for, whatever part of the file it's in, and to say so if it thinks the change hurts you. Afterwards `worth_checking` compares each changed line with everything you've said (resume, notes, conversation) and lists numbers and skills that are in none of it, plus wording that reads machine-written. The list is shown under "Check before you send it". It doesn't block anything.

**Editing while it thinks.** A reply can take a minute and you may edit the page meanwhile. `merge` carries the model's changes over to the latest text. A change that no longer fits, because you edited the same line, is reported.

**Stopping.** `until_stopped` runs the model on its own thread and gives up waiting as soon as you press Stop. Whatever that thread produces later is dropped.

## 4. Edits: `edits.py`

An edit is a piece of the source and what goes in its place. The one rule is that the piece is found in exactly one place, so an edit never lands somewhere nobody meant. A model copying a line may get its spacing wrong or double a backslash, so a piece that isn't found exactly is tried again with those differences allowed.

`changes` compares two sources line by line and shows each line the way it reads on the page, using `readable`. A change with nothing to read, such as a margin, is shown as its LaTeX.

## 5. Clicking a line: `lines.py`, `tex.py`

The page is a picture of the PDF with its text on top. A click sends the words of that row to `locate`, which finds where they came from. `TexDoc.parse` knows templates built like Jake's Resume: it walks through the file, reads each `\resumeItem`, `\resumeSubheading`, `\resumeProjectHeading` and skills line with `match_brace` (which counts braces and skips comments), and records where each piece of text starts and ends. A click on one of those opens its plain text, and saving escapes what you typed. A click on anything else (your name, a section title, any row of a template it doesn't know) opens that whole row as LaTeX.

The same words can be on a page twice, so the text above the click goes along and says which one was meant. If the line changed since you opened it, the edit is refused and says so.

## 6. Talking to models: `app/providers/`

Every provider has the same interface, in `base.py`: send a request, stream back text. `Provider.complete` checks that text against the reply's Pydantic schema and raises `BadOutput` when it doesn't fit, so the rest of the app only ever sees checked data. Rate limits and server errors are retried up to three tries in all.

- **Claude API** (`claude_api.py`) uses the `anthropic` SDK. The schema goes in `output_config.format`, so the reply is JSON that fits it. The instructions and the context are two system blocks with a cache marker on the second, so every message after the first reads that shared part from the cache at a fraction of the price. It also asks for the server-side refusal fallback, and drops that option if the account doesn't accept it.
- **Claude Code** (`claude_code.py`) runs the `claude` command in print mode for each message, so the work counts toward a Claude subscription instead of API credits. It removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child's environment so `claude` uses the plan login, streams the output line by line, and reads the final `result` line. A watchdog (`watchdog.py`) stops the command, with its whole process tree on Windows, when a call passes 600 seconds or prints nothing for 240, and the message fails with that reason instead of hanging. This one is for personal use on your own computer.
- **ChatGPT (Codex)** (`codex.py`) does the same with OpenAI's `codex exec`, so the work counts toward a ChatGPT plan. The reply's schema goes in a file passed with `--output-schema`, the prompt goes in on standard input, and `-o` names a file Codex writes its final answer to, which is what the app reads. `--json` events stream the answer to the screen and report token counts and a failed turn. It runs read-only (`-s read-only`) in an empty temporary folder, without the user's own Codex config, and with `OPENAI_API_KEY` and `CODEX_API_KEY` removed so the ChatGPT sign-in is used. `status` reads `codex login status`: "Logged in using ChatGPT" counts as signed in, and an API key sign-in doesn't.
- **Gemini** (`gemini.py`) uses the `google-genai` SDK with `response_json_schema`. It skips the model's thinking text so only the answer streams to the screen.
- **Ollama** (`ollama.py`) talks to the local Ollama server over HTTP. Nothing leaves your computer.
- **Demo** (`demo.py`) answers from the request itself, with no network. It makes the whole app testable end to end.

## 7. The window and the bridge: `main.py`, `bridge.py`

**The window.** `main.py` opens a pywebview window, which uses the system's own web view (WebKit on macOS, WebView2 on Windows). The interface is a React app that Vite builds into one self-contained `index.html`, loaded from a `file://` URL. There's no local web server and no open port.

**One entry point.** The page reaches Python through a single method, `Bridge.call(command, args)`. It looks the command up in `COMMANDS`, turns the page's `camelCase` argument names into `snake_case`, runs the method on `Backend`, and returns `{"ok": result}` or `{"error": {"kind", "message"}}`. Anything not on the list is refused.

**Threads.** pywebview runs each call on its own thread, so a long reply doesn't freeze the window.

**Streaming.** A streaming command gets a channel id from the page. Python sends each piece with `window.run_js("window.__tailorEmit(id, event)")`. `json.dumps` escapes the text, so a posting can't break out of the script.

**The page itself** is drawn with pdf.js. `pageText.ts` groups the PDF's text into rows, which is what makes a line clickable and lets changed lines be highlighted.

## 8. Working from another chat: `mcp_server.py`

Many people already have a chat that knows them. `Tailor --mcp` lets that chat's app use Tailor: it speaks the Model Context Protocol over standard input and output, one JSON message per line, with tools for listing and starting applications, reading and editing a resume, undoing, exporting, the notes, job listings and statuses. Each tool calls the same `Backend` method the window does, so its edits are versions like any other.

Connect in Settings adds one entry to the Claude desktop app's settings file and keeps a copy of the file as it was. Everything else in the file is left alone. The file is only written when it could be read as JSON.

The window and the chat are two processes on one database. `Db.stamp` changes whenever the other one writes, and the window asks for it every few seconds and refreshes.

## 9. About me: `about.py`, `fact_import.py`

About me is one Markdown document that every conversation starts from. You can type in it, the chat adds to it, and `BRING_OVER` is a request to paste into a chat that already knows you, whose answer you paste back.

A dropped PDF, Word, text or Markdown file, or a link to your site, is read into text (`files.py`, `web.py`). The model suggests short facts from it, and each is checked in code: a number or name the document doesn't contain is pointed out, and a fact your resume or notes already cover is tucked away. Only the ones you pick are saved.

## 10. Jobs: `jobs.py`, `places.py`

The lists are public files on GitHub, downloaded from `raw.githubusercontent.com`, so no account or token is needed: zero2sudo's Instagram story roles as kept by someone who follows them, a live feed built from companies' career pages, and the Simplify, vanshb03, SpeedyApply and Simplify new grad lists. Each has a data file or README tables in its own layout, and all of them become the same `Listing`.

- `canonical_url` strips tracking parameters, and `merge` keeps one entry per posting with every list it's on. The same company and title from two lists, in an overlapping place, counts as one posting too, because some lists use their own short links.
- `advanced_degree` marks roles only open to Master's or PhD students, from the list's own marker or else the title. They're hidden until you ask.
- `us` comes from rules in `places.is_us`: state names and codes, the country's names, remote in the US, and cities usually written without a state. Canada is checked first, because "CA" is also California.
- `JobsCache` keeps the last good copy of each list in the data folder. A list that can't be reached keeps its old listings. Each listing remembers when the app first saw it, which is how it knows what's new since your last visit.

## 11. Saving a job: `quick_add.py`, `postings.py`

Jobs found on Instagram or TikTok arrive as a link, a caption or a screenshot. `quick_add` finds the links in whatever was pasted and takes off the redirects those apps wrap them in. A screenshot, or text with no link, goes to the model, which reads out the company, the role and any posting text.

Most job boards build their page in the browser, so fetching it gives an empty shell. `postings.read` asks the public address the board's own page reads instead (Greenhouse, Lever, Ashby, SmartRecruiters and Workday), then looks for the `JobPosting` data many sites include for search engines, then falls back to the page's text. Under 400 characters counts as unreadable: the job is saved anyway and the app asks for the description.

## 12. What a posting asks for: `skills.py`

`skills.txt` lists about 300 skills and their other names. A leading `=` makes a name case-sensitive, so "go fast" isn't Go. Names match as whole words, and one-letter names such as C and R need to be in a list or after "in" or "with", so "Series C startup" isn't C.

`extract_posting_skills` splits a posting's skills into required, preferred and other by its headings. The Job tab shows each one as on this resume, yours but missing here, or not found anywhere. It's counted in code so the same posting always gives the same answer.

## 13. Storage: `db.py`, `secrets.py`

**SQLite** through Python's `sqlite3` module, with plain SQL and no ORM. Tables hold applications, the posting behind each one, every version of every document, chat messages, a log of model calls, and settings. `PRAGMA user_version` tracks which migrations a file has had. One connection is shared with a lock around every statement, because calls arrive on several threads.

Data from version 1.0 is carried over: its runs open as applications with the resume they had tailored, and its facts become the first About me notes.

**API keys** go in the system keychain through `keyring`: the macOS Keychain or the Windows Credential Manager. The interface only gets a masked form like `sk-ant…a1b2`.

**The data folder** is the system's app-data folder. You can move it in Settings: the app copies your data, records the choice, and leaves the old copy in place.

## 14. The Autofill extension: `extension/`

A Chrome extension in TypeScript with no framework. `options.ts` is the profile page, `popup.ts` the toolbar popup, `content.ts` runs in the job site's page, and `background.ts` is the service worker.

**The profile** (`profile.ts`) holds lists of roles, schools, languages and saved answers, plus the plain fields. The form is drawn from one list of sections in `profileForm.ts`, and `readForm` reads the whole profile back out of it. `withDefaults` brings a profile saved by an older version up to date.

**Never losing it.** Three things work together:

- **A fixed ID.** Chrome keys an extension's storage by its ID, and an unpacked extension without a `key` in its manifest gets an ID made from its folder's path. A new version in a new folder was a different extension with nothing in it. The manifest now has a key, so the ID is the same from any folder.
- **Versions** (`history.ts`). Every save adds to a history kept with the profile. Changes within ten minutes of each other are one version, and removing or clearing something always starts a new one.
- **A backup file** (`backup.ts`). Half a minute after a change, the service worker writes the profile, its history, the resume and the settings to one file per month in Downloads. The file name has a tag of its own per install, so a fresh install can't write over an older one's backup.

The page saves as you type. A page that's being closed can't wait for storage, so it hands its last change to the service worker.

**Saved answers.** `answers.ts` matches a form's question with one you've answered. Both are reduced to the words that carry meaning. The same words, or nearly the same, count; a different number, a "not", or another company's or tool's name doesn't. An answer is used first when the question is the same as one you've written, and otherwise only when the profile has no field for it. `learn.ts` watches the fields Autofill left, and saves what you put in them. `isPrivate` keeps out ID numbers, bank details, birth dates, passwords and signatures.

**Import from Tailor.** The app's Settings has Export for Autofill (`app/core/autofill.py`), which reads the main resume's header, roles, schools and skills, plus the notes, into a file. `importTailor.ts` merges it and lists each change before anything is saved. A copy of the app's export of the sample resume is in the extension's test fixtures, and a Python test keeps the two equal.

**Filling** is in `src/fill/`. `engine.ts` walks every visible field in page order, including fields inside open web components (`deep.ts`). For each one it asks what the field wants: the site's own field name (`sites.ts`), then the label (`keys.ts`, ordered rules such as "first name" before "name"), then the field's `autocomplete`, `name` or `id` for names and contact details. `dom.ts` sets values the way forms notice: the browser's own value setter plus `input` and `change` events, a `DataTransfer` for the resume, and a click on the right option for lists. Choices are matched by meaning, so "Decline to answer" finds "I don't wish to answer", and `names.ts` knows that Illinois is IL and a junior is in their third year.

**Which pages.** `hosts.json` lists the job sites the button shows up on, and the build puts them in the manifest. On those, `looksLikeApplication` checks there's a form to fill. Any other site needs the popup, or the optional permission to run everywhere.

Entry fields are answered by position: the n-th field asking for a company gets the n-th role (`ENTRY_KEYS` in `keys.ts`), which is how Greenhouse's employment blocks are filled. Workday's My Experience needs more, so a site can run its own step before the general pass (`Site.before`). Workday's (`workday.ts`) finds each section by its heading, finds the entries already on the page by a field every entry has (`jobTitle`, `school` or the older `schoolName`, `language`, `url`), and matches them to the profile by company or school. It first presses the section's `add-button` for each profile entry still missing, waiting for each new entry to render, and only then fills, so nothing is typed into an entry Workday redraws when the next one is added.

Workday's widgets are in `workdayWidgets.ts`, written against real pages saved from a Workday application (sanitized copies in `extension/test-fixtures/workday_*.html`). A date is a `dateInputWrapper` of spinbutton inputs with a display beside each; a value set on the input shows but isn't committed, so `setWorkdayDate` types each digit as keydown, input and keyup, blurs, and counts the date only when the display or `aria-valuenow` shows it and the field has no error. School, Field of Study, Skills, How Did You Hear and Country Phone Code are search lists (`data-uxi-widget-type="selectinput"`): `pickFromSearch` types, opens the list with Enter, takes the options that weren't on the page before, picks exact, then starts with, then contains, shortest first, and waits for a `selectedItem` chip; with no match it clears what it typed. State, Phone Device Type, Country and Degree are buttons that open a listbox: `pickFromListbox` takes only options that appeared after the click, because a chosen chip elsewhere on the page has `role="option"` too, and checks the button shows the choice. `aliasesFor` lets "Mobile" find "Home Cellular" and "B.S." find "Bachelors". After each section, any field it filled that Workday flags (an error, `aria-invalid`, an uncommitted date, a list with no chip) is filled once more and then reported as filled but not accepted; `workdayAfter` does the same check after the general pass. Report labels come from the field's label and entry ("Work Experience 1: From"), never from a Workday `aria-label`, which holds the answer. `format.ts` adds https:// to links that lack it and "• " to each role description line that has no marker. Fields that step touched are skipped by the general pass. The same step ticks My Information's "I have a preferred name" box, and only when the profile has a preferred name, then waits for Workday to show the preferred name fields so the general pass can fill them. Keys a person may have no answer for (middle name, preferred name, address line 2, county, extension) are in `OPTIONAL_KEYS`: blank in the profile, their fields are skipped instead of outlined.

SAP SuccessFactors (`successfactors.ts`) has its own step too: it presses each section's "Add new row" until Work Experience and Education have a row per entry, and the general pass then fills row n from entry n. Its labels need two extra ideas. `normalizeLabel` in `keys.ts` drops asterisks, slashes and punctuation before the rules run, so "* Company / Organization" is "company organization", one of the employer synonyms. `sectionOf` in `engine.ts` reads the nearest section heading, so "Start Date" under Work Experience is the role's start, not the date you can start work. Its dates are SAP UI5 date picker web components. A content script can't see properties the page's code defines, so `setDatePicker` (`dom.ts`) writes the value attribute and types into the input inside the component's shadow root, with input, change and blur, which is what UI5 listens to. `dates.ts` turns a month and year into a day: the 1st for a start, the last day of the month for an end.

Every text value is set through the browser's own value setter, then `input`, `change` and blur, and read back (`setTextChecked`). A value the page dropped is set once more after a short wait; one that still doesn't match is reported as "didn't stick". Fields are filled one at a time with a short pause between them.

What it leaves alone is as important. Open questions without a saved answer, single checkboxes (consents), choices worded as an agreement, fields that already have an answer, and the submit and Next buttons are never touched. Every field it didn't fill is counted, outlined and summed up in "Filled 14 fields, 3 left for you" (`summary.ts`).

The unit tests (Vitest with jsdom) load a saved form for each site, run the filler and check every field. The samples are rebuilt from each site's structure, since the real sites can't be reached from the build environment. The Workday tests add Workday's behaviour around the saved pages: dropdown buttons open their options, search boxes list matches after Enter, and each Add inserts a new entry a moment later.

**Real input.** On Workday every keystroke and click goes through `input.ts`. With "Type with real keystrokes" on (the default), `content.ts` asks the service worker (`background.ts`) to attach Chrome's debugger to the tab for the run; `click` becomes Input.dispatchMouseEvent at the element's centre (after checking with `elementFromPoint` that the point hits the element), `typeText` becomes Input.insertText, or one Input.dispatchKeyEvent per digit for date segments, and `press` a key event. The debugger is detached when the run ends. When it can't be attached (the setting is off, the page is in a frame, the person cancelled), the same functions dispatch events instead. `live.ts` finds an element again after Workday replaced it: by id, or by its path of child positions from the nearest ancestor with an id. The general pass remembers every field when it collects them and acts on `live(el)`; the Workday step finds its section again after each Add and each entry by position just before filling it.

**Reports** (`debug.ts`). `recordField` is called for every field filled, with the trace the widget kept (how it typed, tries, whether focus stayed after typing) and the field as it is afterwards: its value, what it shows (chips, button text, date display), aria-invalid, error text, whether the element was replaced. `pageState` records every field on the page without filling. Values are replaced by their length unless "Include what's in the boxes" is on. The report goes to the clipboard, to `chrome.storage.local` for the popup, and to the console.

To see which events make a field take a value on a real page, open DevTools on the field and run `monitorEvents($0, ["focus", "blur", "keydown", "keyup", "input", "change", "mousedown", "click"])`, then fill it by hand, and again after Autofill, and compare the order and the `isTrusted` flag of what's logged.

**Live tests** (Playwright, `npm run live`). `live/profile.spec.ts` runs the profile page in Chromium: saving, versions, backups, an update loaded from a different folder, and an answer given on one made-up site filled in on the next. `live/workday.spec.ts` loads the built extension into Chromium, serves `live/workday-mock.html` at a `myworkdayjobs.com` address, stores a profile through the service worker and presses the Autofill button. The stand-in form keeps its own state and checks it on Next: a text field takes only an input event while focused, a date segment only real digit key presses, a list or dropdown only a real click on an option, and answers redraw their section with new elements. The tests check that setting `.value` gets nothing past Next, that dispatched events get text in but no widget, that real typing gets every field past Next, that a refused field is reported as filled but not accepted, and what the debug report holds. Putting back the stale element references, the stale section after Add, or plain-name skill matching makes them fail. CI runs them.

`workdayReal.test.ts` runs on the saved real Workday pages instead. `workdayEmulator.ts` stands in for Workday's scripts, built from what those pages show: a date commits only from key presses followed by blur, a search list adds a chip in the saved page's markup, a dropdown opens a listbox, Add clones an entry with fresh ids, and `validate` plays the Next button (required fields, committed dates, chosen items, full URLs). Each fix was checked by putting the old code back and seeing the tests fail, and the same fill was run in Chromium on the saved pages. The open option lists aren't in the saved pages (Workday draws them in a popup that was gone when the page was saved), so the list markup in the stand-in follows the listbox and option roles; that part is the one to watch on a real application.

## 15. Packaging

PyInstaller bundles Python, the app, the built interface and Tectonic into `Tailor.app` on a Mac and a folder on Windows. CI signs the Mac app ad hoc, wraps it in a `.dmg`, and builds a Windows installer with Inno Setup. Before uploading, it runs `Tailor --self-test`, which checks the bundled files, compiles a small document, opens the real window with a throwaway data folder, makes one call through the bridge and closes. It also starts the packaged app with `--mcp` and talks to it over its pipes (`packaging/check_connection.py`), since a Windows app without a console can fail there and nowhere else.

## 16. How it's tested

- **Python, with pytest** (`tests/`). Each module has its own tests. Providers run against a local stand-in for each API, using the real SDKs, and Claude Code and Codex against scripts that print what the real commands print. The bridge tests go from a pasted posting to an exported PDF.
- **The interface, with Vitest and Playwright** (`ui/`). The browser tests open the built page from `file://` and use the real Python backend with the Demo provider and a made-up web, so no test reaches the internet.
- **The extension** as described above.
- **CI** runs the Python tests on Linux, macOS and Windows, the interface and extension tests on Linux, and then builds and checks both installers.
