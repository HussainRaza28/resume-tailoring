# Tailor

A desktop app for Mac and Windows for applying to jobs with a resume written in LaTeX. Bring in a job from a link, a pasted description or a screenshot, talk through your resume for it, and export the PDF. Every application keeps its own resume, its own conversation and its whole history.

- **It already knows you.** About me holds what you'd otherwise explain in every new chat: projects, numbers, how you like to write. You can bring it over from a chat you already use with one copy and one paste.
- **Nothing is off limits.** Ask for any change, click a line on the page to retype it, or edit the LaTeX. Margins, sections, dates and titles included.
- **Nothing gets lost.** Every change is a version you can go back to.
- **The boring part is done for you.** Tailor Autofill, a Chrome extension, fills application forms from your profile and remembers the answers you give.

## Install

Installers for Apple Silicon Macs (`.dmg`) and Windows (`Tailor-Setup-<version>.exe`), and the extension, are on the [releases page](https://github.com/HussainRaza28/resume-tailoring/releases).

**Mac.** Open the `.dmg` and drag Tailor to Applications. The app is signed ad hoc, without a paid Apple developer certificate, so macOS blocks the first open. Go to System Settings, then Privacy & Security, and choose Open Anyway next to Tailor. If macOS says the app is damaged, remove the download flag and open it again:

```bash
xattr -cr /Applications/Tailor.app
```

**Windows.** Run the installer. It installs for your user account, so it doesn't need an administrator. Tailor uses the WebView2 runtime that comes with Windows 10 and 11.

The first PDF takes a little longer: the bundled TeX engine, Tectonic, downloads the LaTeX packages it needs once and keeps them.

## First run

1. **Choose your resume.** Pick the `.tex` file you use now. From Overleaf, download the source and pick the `.tex` file in it. Tailor copies it into its own folder and never touches the original. Any LaTeX resume that compiles works. The ones built like Jake's Resume (`\resumeItem`, `\resumeSubheading`, `\resumeProjectHeading`) can also have a bullet added with a click and can be exported for Autofill.
2. **Pick a model** in Settings.
3. **Fill in About me.** If another chat already knows you, copy the request Tailor gives you, send it there, and paste the answer back. You can also drop in a PDF or a link to your site, or write it yourself.

| Model | What you need | Cost |
| --- | --- | --- |
| Claude Code | Claude Code installed and signed in on this computer | Counts toward your Claude plan |
| ChatGPT (Codex) | Codex installed and signed in on this computer | Counts toward your ChatGPT plan |
| Claude API | An Anthropic API key | Per message; the month's total is in Settings |
| Gemini | A Gemini API key | Free tier |
| Ollama | Ollama running with a model pulled | Free, and nothing leaves your computer |
| Offline demo | Nothing | Free; canned answers for trying the app |

## Using it

**Start from anything.** On Home, paste a link, a whole job description, or a screenshot of a story or a post, then press Tailor my resume. Save for later keeps the job without starting on it, and takes several links at once. Links copied out of Instagram and TikTok are unwrapped to the real posting. When a site doesn't let other programs read its page, Tailor keeps the job and asks you to paste the description.

**Talk about it.** The chat is on the left and your resume's page is on the right. It starts from your About me notes, your main resume and the posting, so "what would a recruiter here skip?" gets an answer about you. Ask for edits, opinions, a cover letter, an answer to an application question or a follow-up message. When the resume changes, the reply lists each line that changed. If an edit doesn't compile or pushes the page over, the model is told and fixes it before you see it. A document that doesn't compile is never saved over one that does by the chat.

**Change anything yourself.** Click a line on the page to retype it, or open Source and edit the LaTeX. If LaTeX refuses something you typed, Tailor keeps your text and shows what LaTeX said and on which line.

**Check before you send.** Tailor doesn't stop you or ask for permission. When an edit adds a number or a skill that isn't in your resume, your notes or the conversation, it's listed under "Check before you send it", since a model can make things up.

**Go back.** Undo and Redo work across the chat, the page and the source. History lists every version with what it changed, and brings any of them back.

**Export.** Save PDF names the file after you and the company, such as `Jordan_Sample_Resume_Larkspur_Freight.pdf`. It never replaces a file: the next one is saved as `_v2`. "Keep it to one page" in Settings makes the chat trim its own edits until they fit; you can still ask for two pages.

**Job** has the posting, your notes, a follow-up date, and the skills the posting asks for: which are on this resume, which you have but left off, and which aren't anywhere yet. Those are counted in code, so the same posting always gives the same list.

### Work from your own chat

If you'd rather stay in the chat you already have, there are two ways:

- **Connect the Claude desktop app.** Press Connect in Settings, restart the Claude app, and ask a chat there to use Tailor. It can read your resumes, postings and notes, edit, undo, export the PDF and update an application's status. The Tailor window shows each change as it's made, with the same history.
- **Copy for another chat.** In any resume's More menu. It copies the posting, the resume and what to send back as one message, for any chat. Paste the LaTeX it gives you into Source.

### Jobs

Jobs brings these public lists together, newest first, with a posting that's on more than one list shown once:

- [zero2sudo-jobs](https://github.com/officialjackliu/zero2sudo-jobs): the roles @zero2sudo posts in Instagram stories, kept by someone who follows them. Stories are gone after a day; this list isn't.
- [A live feed](https://github.com/zshah101/Automated-List-Of-Summer-2027-and-Fall-2026-Tech-Internships) rebuilt through the day from companies' own career pages, with pay, skills and visa sponsorship where the posting says so.
- [Simplify](https://github.com/SimplifyJobs/Summer2027-Internships), [vanshb03](https://github.com/vanshb03/Summer2027-Internships) and [SpeedyApply](https://github.com/speedyapply/2027-SWE-College-Jobs) for internships, and [Simplify's new grad list](https://github.com/SimplifyJobs/New-Grad-Positions) for full-time roles.

Search by company, role, place or skill, and filter by type, date and list. Typing "United States" matches every US listing, whatever city it names. Roles only open to Master's or PhD students are hidden until you ask for them. A dot marks what's new since your last visit. The last copy is kept, so the list opens offline.

**Applications** is the tracker: status, dates, follow-ups and links, with each application's resume one click away.

## Tailor Autofill (Chrome extension)

Tailor Autofill fills job applications from a profile you keep in Chrome. The button shows up on 47 job sites, among them Workday, Greenhouse, Lever, Ashby, SAP SuccessFactors, iCIMS, SmartRecruiters, Workable, Taleo, Oracle, BambooHR, Rippling, Jobvite and Wellfound. On any other site, press Autofill this page in the toolbar popup, or turn on "Show the Autofill button on any website" on the profile page. Workday, Greenhouse, Lever, Ashby and SuccessFactors have rules of their own; the rest are filled by reading each field's label. It lives in `extension/`.

**Install it with Load unpacked.** Download `Tailor-Autofill-extension-<version>.zip` from the [releases page](https://github.com/HussainRaza28/resume-tailoring/releases) and unzip it, or build it yourself:

```bash
cd extension
```

```bash
npm ci
```

```bash
npm run build
```

Then, in Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder, or `extension/dist` if you built it.
4. Pin Tailor Autofill from the puzzle-piece menu so its button stays in the toolbar.

### Updating it

Unzip the new version anywhere, press **Load unpacked** and choose it. Your profile is still there, whatever folder it's in.

**Coming from version 1.0,** you have to move your profile once, because Chrome treats 1.0 as a different extension. Leave 1.0 installed until you're done:

1. Load the new version. On its profile page, open "Coming from version 1.0?" and press **Copy the line**.
2. Open the old version's profile page (its Options), press F12 and choose Console. Paste the line and press Enter. Chrome may ask you to type `allow pasting` first. It saves a file with everything the old version holds, resume included.
3. On the new version's profile page, press **Open a file**, choose that file, and press Use this backup.
4. Check that your details are there, then remove the old version.

### Your profile

Click the toolbar button, then Profile. Everything saves as you type. There's room for:

- your resume PDF, legal and preferred name, pronouns, contact details and address
- every role and school, skills, languages and links
- work authorization, sponsorship now and later, citizenship and clearance
- common questions: how you heard about the job, 18 or older, relocating, working on site, pay, years of experience, class year, highest education, notice period, start and end dates, and more
- **your own questions:** any question a form has asked you, with your answer. Autofill uses an answer wherever a question is worded about the same.
- self-identification, which is "Decline to answer" until you choose something else

**It learns.** After an Autofill, what you type or pick in the boxes it left is added to your own questions, and a short note on the page says so. On a page you filled in yourself, "Save my answers from this page" in the popup does the same. Passwords, ID numbers, bank details, birth dates, signatures and consent boxes are never saved. You can turn this off.

**Versions.** Every change is kept. Versions, near the end of the page, lists what each one changed, with "Go back to this" next to it.

**Backup.** Chrome erases an extension's data when the extension is removed, so Tailor Autofill also keeps a file in your Downloads, in the folder `Tailor Autofill`, and updates it after you change something. Open a file brings it back in any browser. You can turn the file off or save one by hand.

**Or fill it from Tailor.** In the app, open Settings and press Export for Autofill. It saves a file made from your main resume and your notes. On the profile page press Open a file, check the changes, and add them. Your address and answers stay as they were.

### Filling an application

An Autofill button appears in the bottom corner when an application is on the page. Each press fills the page that's showing; on Workday, press it again on each page after Save and Continue:

- **My Information:** legal name with middle name, address with line 2 and county, email, phone with its type, country code and extension, how you heard, and whether you've worked there before. State and Phone Device Type are picked from Workday's lists; your phone type is matched to whatever the company calls it ("Mobile" finds "Home Cellular" or "Cell"). "I have a preferred name" is ticked, and the preferred name filled, only when your profile has a preferred name; otherwise the box is left as it is. Fields you have no answer for, such as a middle name or a second address line, are skipped rather than outlined.
- **My Experience:** presses Add until there's an entry for each role, school, language and website, then fills every field, with a role's bullets as its description, one line each starting with "• ". Dates are typed into Workday's month and year boxes with real key presses. School or University and Field of Study are picked from Workday's lists and show as chosen items; the closest match wins ("Computer Science" over "Computer Science and Engineering"), and if nothing matches the typed text is cleared and the field is left for you. Skills are matched by name only: Workday's "Python (Programming Language)" or "R Programming" is your Python or R, but C never picks C# or C++, Django never "Django Admin" and SQL never "Interactive SQL". Degree is picked from its list ("B.S." finds "Bachelors"). If Workday already read your resume into entries, it fills their blanks instead of adding copies. Links get https:// when they don't have it, and the resume and LinkedIn are added too. Works on any company's Workday site (`*.myworkdayjobs.com`).
- **Application Questions:** work authorization, sponsorship (a question about now, the future, or both gets the matching answer), 18 or older, worked here before, U.S. citizen, security clearance, willing to relocate, currently enrolled, and your start date, including Workday's separate month, day and year boxes. Open questions are outlined for you.
- **Voluntary Disclosures and Self Identify:** your answers, "Decline to answer" by default, plus your name and today's date on the disability form.

On Greenhouse, each employment block and the education dates are filled from the same roles and schools.

On SuccessFactors career sites (such as `<company>.jobs.hr.cloud.sap`), Autofill first presses "Add new row" in Work Experience and Education until there's a row for each role and school, then fills row by row: title, company, school, degree, and the start and end dates. Those date fields want a day, and your profile keeps a month and year, so a start date becomes the 1st of its month and an end date the last day of its month (February 29 in a leap year). A date with a day keeps it, and a current role's end date stays blank. Dates are written the way the field asks, such as MM/DD/YYYY.

Autofill:

- never submits, and never presses Next, Save and Continue or Review; on Workday and SuccessFactors the only button it presses is Add
- leaves open questions such as "Why do you want to work here?" blank, unless you've saved an answer to that very question
- never ticks a consent or terms box, leaves "I certify" questions to you, and never changes a field you've already filled
- reads every value back after setting it, and sets it once more if the page dropped it
- on Workday, checks each section after filling it for error messages, dates Workday didn't take and lists with nothing chosen; each such field is filled once more, then reported as "Filled but not accepted"
- shows "Filled 14 fields, 3 left for you" and outlines what's left until you answer it. Details lists each field by its label: from your saved answers, filled, skipped, didn't stick, filled but not accepted, and left for you.

**Real keystrokes on Workday.** Workday's date boxes, search lists and dropdowns ignore typing that a script fakes, so on Workday Autofill types and clicks through Chrome's debugger API, exactly as your own keyboard and mouse would. That's the "debugger" permission Chrome asks for when you install it. While a page is being filled, Chrome shows a bar at the top: "Tailor Autofill started debugging this browser". It goes away by itself when the fill ends; don't press Cancel on it during a fill, or the rest of the page is filled the old way. The debugger is attached to that one tab only, for that one fill, and only sends keystrokes and clicks. You can turn it off under Settings on the profile page ("Type with real keystrokes on Workday").

**Reports.** If a form still doesn't fill right, tick "Copy a report after each Autofill" under Settings on the profile page and press Autofill again (don't submit). Autofill then copies a report of every field it touched: its label, what kind of field it took it for, whether it typed for real, the value it set and what the page shows afterwards, any error under it, whether the page replaced the field while it was being filled. Values are left out, only their lengths, unless you also ask for them. The popup then has "Copy last report", and "Copy page state", which records every field on the page without filling anything: fill a fresh copy of the same page by hand, or with another tool, copy its state, and the two reports show what's different.

**How it's tested.** Besides tests on saved Workday pages, the extension is loaded into Chromium and run on a stand-in Workday form (`extension/live/`) that behaves like Workday's: it keeps its own state and checks it on Next, its date boxes, lists and dropdowns only take real input, and it redraws parts of the form after answers. There, setting values directly or with dispatched events doesn't get past Next, and real typing does. The stand-in is a model, so a real application is the final test; the report is for that.

Your profile stays in Chrome's storage and your Downloads folder, on your computer. The extension makes no network calls and has no tracking. It runs on the job sites above, on a page where you press Autofill in the popup, and on other sites only if you turn that on.

## Privacy

- Your resumes, postings, conversations and notes stay in a private folder on your computer. Settings shows where, and can move it.
- A message goes to the model you chose, with your notes, resume and the posting, and to nobody else. Ollama and the offline demo send nothing anywhere.
- API keys live in the system keychain.
- Jobs downloads public files from GitHub, and opening a link reads that page. Nothing about you is sent.
- Connecting the Claude desktop app lets chats there read and edit what Tailor holds, until you disconnect it.
- The app has no account, no analytics and no server of its own.

## API keys

Add keys in Settings under Model, after choosing Claude API or Gemini. They're stored in the macOS Keychain or the Windows Credential Manager, never in a file, and the app only ever shows the first and last few characters. You can get an Anthropic key from the Claude Console and a Gemini key from Google AI Studio.

## The Claude Code provider

"Claude Code (Pro plan)" runs each message through the `claude` command on your computer, so it uses your Claude subscription instead of API credits. To use it:

1. Install Claude Code.
2. Sign in once in a terminal:

```bash
claude auth login
```

3. In Tailor's Settings, choose Claude Code under Model. Settings shows whether `claude` was found, where, and whether it's signed in.

An app opened from the Start menu or Finder doesn't get your terminal's `PATH`, so Tailor also looks in `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows), npm's global folder and Homebrew's. If it still says Not installed, press **Choose it** next to the status and pick the `claude` command. The same goes for `codex`.

Tailor removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` when it starts `claude`, so a key in your environment can't switch it to API billing. This provider is meant for personal use with your own subscription.

## The ChatGPT (Codex) provider

"ChatGPT (Codex)" runs each message through OpenAI's `codex` command on your computer, so it uses your ChatGPT plan instead of API credits. To use it:

1. Install Codex (it needs Node.js):

```bash
npm install -g @openai/codex
```

2. Sign in once in a terminal, choosing "Sign in with ChatGPT":

```bash
codex login
```

3. In Tailor's Settings, choose ChatGPT (Codex) under Model. Settings shows whether `codex` was found and whether it's signed in with ChatGPT. Leave the model empty to use Codex's default, or type one your plan offers.

Tailor removes `OPENAI_API_KEY` and `CODEX_API_KEY` when it starts `codex`, so a key in your environment can't switch it to API billing. If Codex itself was signed in with an API key, Settings says so. Codex runs read-only in an empty folder, so it can't change files on your computer. Like the Claude Code provider, this is meant for personal use with your own plan.

## Development

You need [uv](https://docs.astral.sh/uv/) and Node 22.

```bash
uv sync
```

```bash
uv run python scripts/fetch_tectonic.py
```

```bash
uv run pytest
```

Tests that compile a PDF are skipped if Tectonic hasn't been downloaded. To run the app from source, build the interface, then start the window:

```bash
cd ui && npm ci && npm run build
```

```bash
uv run python -m app.main
```

Set `TAILOR_DATA_DIR=data/private` to keep your data in the repository's ignored `data/private/` folder while developing. In `ui/`, `npm test` runs the unit tests and `npm run e2e` runs the browser tests. To build the app itself, see `packaging/tailor.spec`.

- [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md) is a tour of the backend, part by part.
- [docs/DECISIONS.md](docs/DECISIONS.md) records why things are built the way they are.
