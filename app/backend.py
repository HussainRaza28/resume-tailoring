"""Everything the app can do, one method per command.

The window calls these through ``app/bridge.py`` and a connected chat calls
some of them through ``app/mcp_server.py``. Both may be open at once, so
nothing is kept in memory between calls except finished PDFs: the database is
read each time.

A document is named by a short id (see ``core/documents.py``): ``base`` is the
main resume, ``about`` the notes, and anything else an application's resume.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import uuid
from collections import OrderedDict
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from app.core import about as about_me
from app.core import chat, claude_desktop, pricing, skills
from app.core import compile as compiler
from app.core.autofill import autofill_profile
from app.core.db import Application, Db, Posting, StepLog
from app.core.documents import ABOUT, BASE, Documents, NoDocument
from app.core.edits import Edit, apply_edits, changes, merge
from app.core.export import export_file_name, person_name, unused_path
from app.core.fact_import import SuggestionResult, suggest_facts
from app.core.lines import Place, add_line_after, locate, set_line
from app.core.secrets import KEY_NAMES, SecretStore, mask
from app.core.tex import TexDoc, read_tex
from app.importers import files, jobs, quick_add, web
from app.paths import APP_NAME
from app.providers import claude_code, codex
from app.providers.base import Cancelled, Completion, Image, Provider, ProviderError
from app.providers.claude_api import ClaudeApiProvider
from app.providers.claude_code import ClaudeCodeProvider
from app.providers.codex import CodexProvider
from app.providers.demo import DemoProvider
from app.providers.gemini import GeminiProvider
from app.providers.ollama import DEFAULT_HOST, OllamaProvider

APP_VERSION = "1.0.0"

DEFAULT_PROVIDER = "claude_code"
DEFAULT_MODELS = {
    "claude_api": "claude-sonnet-5-5",
    "claude_code": "sonnet",
    # "default" leaves the choice to Codex, which picks the model the ChatGPT plan offers.
    "codex": "default",
    "gemini": "gemini-flash-latest",
    "demo": "demo",
}

# Settings the interface may read and write. Keys are not settings: they live in the keychain.
SETTING_KEYS = (
    "provider",
    "model.claude_api",
    "model.claude_code",
    "model.codex",
    "model.gemini",
    "model.ollama",
    "model.demo",
    "effort",
    "theme",
    "export_dir",
    # "off" lets a tailored resume run past one page.
    "one_page",
    "ollama_host",
    "path.claude_code",
    "path.codex",
)

# Days after applying to suggest a follow-up.
FOLLOW_UP_DAYS = 10
KEPT_PDFS = 24

# Sends one streamed event to a channel the page opened.
Emit = Callable[[str, dict], None]


class AppError(Exception):
    """An error with a short ``kind`` the interface can act on, and a message for the user."""

    def __init__(self, kind: str, message: str) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message


def today() -> str:
    return date.today().isoformat()


def guess_company(posting: str) -> str:
    """A first guess at the company from the posting. The person can edit it."""
    patterns = [
        r"(?m)^\s*About\s+([A-Z][\w&.\- ]{1,40}?)\s*:?\s*$",
        r"\b(?:at|join)\s+([A-Z][\w&.\-]+(?:\s+[A-Z][\w&.\-]+){0,3})(?:,|\.|!|\s+(?:we|is|are|as|you|and)\b)",
        r"\b([A-Z][\w&.\-]+(?:\s+[A-Z][\w&.\-]+){0,3})\s+is\s+(?:hiring|looking|seeking)\b",
    ]
    for pattern in patterns:
        m = re.search(pattern, posting)
        if m:
            name = m.group(1).strip().rstrip(".")
            if name not in ("Us", "The Role", "You", "The Team", "This Role"):
                return name
    return ""


_ROLE = re.compile(r"\b(intern(ship)?|engineer|developer|scientist|analyst|designer|manager|researcher|co-op)\b", re.I)


def guess_role(posting: str) -> str:
    """The first line near the top that reads like a job title."""
    for line in posting.strip().splitlines()[:8]:
        text = line.strip()
        if 4 < len(text) <= 90 and _ROLE.search(text) and not text.endswith((".", ":", "?")):
            return text
    return ""


def short_label(text: str, limit: int = 70) -> str:
    line = " ".join(text.split())
    return line if len(line) <= limit else line[: limit - 1].rstrip() + "…"


def read_images(images: list[dict] | None) -> list[Image]:
    """Pictures from the page: {"media_type", "data"} with base64 data."""
    out = []
    for item in images or []:
        kind, data = str(item.get("media_type", "")), str(item.get("data", ""))
        if kind not in ("image/png", "image/jpeg", "image/webp", "image/gif"):
            raise AppError("invalid", "Use a PNG, JPEG, WebP or GIF picture.")
        if len(data) > 7_000_000:
            raise AppError("too_big", "That picture is over 5 MB. Crop it and try again.")
        out.append(Image(media_type=kind, data=data))
    return out


def until_stopped(stop: threading.Event, work: Callable[[], Any]) -> Any:
    """Run ``work`` and give back its result, or raise ``Cancelled`` as soon as ``stop`` is set.

    A model can think for a while before it writes anything, and a call can't be
    broken off in that time. So the work runs on its own thread and is left
    behind: it ends at the next piece of text it tries to show, and what it
    made is dropped.
    """
    box: dict[str, Any] = {}
    finished = threading.Event()

    def run() -> None:
        try:
            box["result"] = work()
        except BaseException as e:  # noqa: BLE001  (handed to the caller below)
            box["error"] = e
        finally:
            finished.set()

    threading.Thread(target=run, daemon=True).start()
    while not finished.wait(0.1):
        if stop.is_set():
            raise Cancelled()
    if "error" in box:
        raise box["error"]
    return box["result"]


class Backend:
    def __init__(
        self,
        data_dir: Path,
        db: Db,
        secrets: SecretStore,
        emit: Emit = lambda _channel, _event: None,
        window: Any = None,
        location: Path | None = None,
    ) -> None:
        self.data_dir = Path(data_dir)
        # Where a data folder chosen in Settings is recorded; None turns that off (tests).
        self.location = location
        self.db = db
        self.secrets = secrets
        self.emit = emit
        self.window = window
        self.docs = Documents(db, self.data_dir)
        # Held while a document is read, changed and saved, so two edits can't cross.
        self.edit_lock = threading.RLock()
        # Finished PDFs by the hash of their source, newest last.
        self.pdfs: OrderedDict[str, compiler.CompileOutput] = OrderedDict()
        # Documents with a reply on the way. Setting the event stops it.
        self.turns: dict[str, threading.Event] = {}

    # -- shared helpers ------------------------------------------------------

    def _setting(self, key: str) -> str | None:
        return self.db.get_setting(key)

    def _key(self, provider: str) -> str:
        key = self.secrets.get(KEY_NAMES[provider])
        if not key or not key.strip():
            raise AppError("missing_key", "No API key is saved for this provider. Add one in Settings.")
        return key.strip()

    def _provider(self) -> Provider:
        """The provider and model chosen in Settings, or the defaults."""
        provider = self._setting("provider") or DEFAULT_PROVIDER
        model = self._setting(f"model.{provider}") or DEFAULT_MODELS.get(provider, "")
        effort = self._setting("effort") or None
        if provider == "demo":
            return DemoProvider()
        if not model:
            raise AppError("invalid", "Pick a model for this provider in Settings.")
        if provider == "claude_api":
            return ClaudeApiProvider(self._key("claude_api"), model=model, effort=effort)
        if provider == "claude_code":
            return ClaudeCodeProvider(model=model, effort=effort, command=self._setting("path.claude_code") or None)
        if provider == "codex":
            return CodexProvider(model="" if model == "default" else model, command=self._setting("path.codex") or None)
        if provider == "gemini":
            return GeminiProvider(self._key("gemini"), model=model)
        if provider == "ollama":
            return OllamaProvider(model, host=self._setting("ollama_host") or DEFAULT_HOST)
        raise AppError("missing_provider", f"Unknown provider {provider}.")

    def _log(self, doc: str, step: str, provider: Provider, done: Completion) -> None:
        self.db.log_step(StepLog(
            run_id=doc, step=step, provider=provider.kind, model=done.model, duration_ms=done.duration_ms,
            input_tokens=done.usage.input_tokens, output_tokens=done.usage.output_tokens,
            cache_read_tokens=done.usage.cache_read_tokens, cache_write_tokens=done.usage.cache_write_tokens,
            cost_usd=pricing.cost(provider.kind, done.model, done.usage) or 0.0, ok=True,
        ))

    def _compile(self, tex: str) -> compiler.CompileOutput:
        """Make the PDF, or reuse the one already made from the same source."""
        key = hashlib.sha256(tex.encode()).hexdigest()
        if key in self.pdfs:
            self.pdfs.move_to_end(key)
            return self.pdfs[key]
        tectonic = compiler.find_tectonic()
        if tectonic is None:
            raise compiler.TectonicMissing()
        out = compiler.compile_tex(tex, tectonic)
        self.pdfs[key] = out
        while len(self.pdfs) > KEPT_PDFS:
            self.pdfs.popitem(last=False)
        return out

    def _about(self) -> str:
        """The notes. The facts saved by earlier versions become the first of them."""
        if not self.docs.exists(ABOUT):
            earlier = about_me.from_facts_file(self.data_dir / "facts.json")
            if earlier:
                self.docs.save(ABOUT, earlier, "start", "Facts you had saved")
        return self.docs.text(ABOUT)

    def _posting(self, doc: str) -> Posting:
        posting = self.db.posting(doc)
        if posting is None:
            raise AppError("not_found", "That application no longer exists.")
        return posting

    # -- the app -------------------------------------------------------------

    def app_info(self) -> dict:
        tectonic = compiler.find_tectonic()
        return {
            "name": APP_NAME,
            "version": APP_VERSION,
            "data_dir": str(self.data_dir),
            "has_resume": self.docs.exists(BASE),
            "has_about": bool(self._about().strip()),
            "tectonic_path": str(tectonic) if tectonic else None,
        }

    def pulse(self) -> dict:
        """Asked every few seconds. The number changes when a connected chat has written something."""
        return {"stamp": self.db.stamp(), "replying": sorted(self.turns)}

    def get_settings(self) -> list[dict]:
        return [{"key": k, "value": self.db.get_setting(k)} for k in SETTING_KEYS]

    def set_setting(self, key: str, value: str) -> None:
        if key not in SETTING_KEYS:
            raise AppError("invalid", "Unknown setting.")
        self.db.set_setting(key, value)

    def spent_this_month(self) -> float:
        """What the Claude API has billed this month, by its list prices. Plans and local models are free here."""
        return self.db.spent_since(date.today().replace(day=1).isoformat())

    def _key_name(self, provider: str) -> str:
        if provider not in KEY_NAMES:
            raise AppError("invalid", f"{provider} does not use an API key.")
        return KEY_NAMES[provider]

    def key_status(self, provider: str) -> dict:
        value = self.secrets.get(self._key_name(provider))
        return {"provider": provider, "saved": bool(value), "masked": mask(value) if value else None}

    def save_key(self, provider: str, key: str) -> dict:
        name = self._key_name(provider)
        if not key.strip():
            raise AppError("invalid", "The key is empty.")
        self.secrets.set(name, key.strip())
        return self.key_status(provider)

    def delete_key(self, provider: str) -> None:
        self.secrets.delete(self._key_name(provider))

    def ollama_models(self) -> list[dict]:
        return OllamaProvider("", host=self._setting("ollama_host") or DEFAULT_HOST).list_models()

    def gemini_models(self) -> list[str]:
        return GeminiProvider(self._key("gemini")).list_models()

    def claude_code_status(self) -> dict:
        return claude_code.status(self._setting("path.claude_code") or None)

    def codex_status(self) -> dict:
        return codex.status(self._setting("path.codex") or None)

    def change_data_dir(self, path: str) -> dict:
        """Move private data to another folder and use it from now on.

        A folder that already holds Tailor data is used as it is. Otherwise the
        current data is copied there; the old copy is left alone, so nothing is
        lost if the move goes wrong.
        """
        if os.environ.get("TAILOR_DATA_DIR"):
            raise AppError("invalid", "The data folder is set by TAILOR_DATA_DIR, so it can't be changed here.")
        if self.location is None:
            raise AppError("invalid", "The data folder can't be changed in this mode.")
        target = Path(path)
        if not target.is_dir():
            raise AppError("invalid", "Choose an existing folder.")
        if (target / "tailor.db").exists() or target.resolve() == self.data_dir.resolve():
            new_dir = target
        else:
            # Copy into an empty folder as it is, or into a "Tailor" folder inside a busy one.
            new_dir = target if not any(target.iterdir()) else target / APP_NAME
            with self.db.lock:
                self.db.close()
                try:
                    shutil.copytree(self.data_dir, new_dir, dirs_exist_ok=True)
                except OSError as e:
                    self._use(self.data_dir)  # keep using the old folder
                    raise AppError("io", f"Could not copy your data there: {e}") from e
        if new_dir.resolve() != self.data_dir.resolve():
            self._use(new_dir)
        self.location.parent.mkdir(parents=True, exist_ok=True)
        self.location.write_text(json.dumps({"data_dir": str(self.data_dir)}), encoding="utf-8")
        return self.app_info()

    def _use(self, data_dir: Path) -> None:
        self.db = type(self.db)(data_dir / "tailor.db")
        self.data_dir = data_dir
        self.docs = Documents(self.db, data_dir)

    # -- a connected chat ----------------------------------------------------

    def claude_desktop_status(self) -> dict:
        return claude_desktop.status()

    def connect_claude_desktop(self) -> dict:
        try:
            return claude_desktop.connect()
        except claude_desktop.ConnectError as e:
            raise AppError("connect", str(e)) from e

    def disconnect_claude_desktop(self) -> dict:
        try:
            return claude_desktop.disconnect()
        except claude_desktop.ConnectError as e:
            raise AppError("connect", str(e)) from e

    # -- applications --------------------------------------------------------

    def list_applications(self) -> list[Application]:
        return self.db.list_applications()

    def start_application(
        self, posting: str = "", company: str = "", role: str = "", url: str = "", app_id: int | None = None
    ) -> Application:
        """Make a resume for a job. Everything is optional: a company name is enough to start."""
        base = self.docs.text(BASE)
        text = posting.strip()
        if app_id is not None:
            app = self.db.application(app_id)
            if app is None:
                raise AppError("not_found", "That application no longer exists.")
            if app.run_id:
                return app
            company, role, url = company or app.company, role or app.role, url or app.url
        company = company.strip() or guess_company(text)
        role = role.strip() or guess_role(text)
        doc = str(uuid.uuid4())
        self.db.add_posting(Posting(
            id=doc, created_at=datetime.now(timezone.utc).isoformat(), company=company, role=role, text=text,
        ), base)
        if app_id is not None:
            app = app.model_copy(update={"run_id": doc, "company": company, "role": role, "url": url})
            if app.status == "saved":
                app.status = "tailored"
            self.db.update_application(app)
        else:
            self.db.add_application(doc, company, role, today(), "tailored", url.strip())
        self.docs.text(doc)
        return self.db.application_for_run(doc)

    def read_link(self, url: str) -> quick_add.FoundJob:
        """The job behind a link, as far as its page says."""
        found = quick_add.links(url)
        if not found:
            raise AppError("invalid", "That isn't a web address.")
        return quick_add.read_link(found[0])

    def quick_add(self, text: str = "", images: list[dict] | None = None) -> list[Application]:
        """Save jobs for later from links, a copied caption or a screenshot. Returns the ones saved."""
        pictures = read_images(images)
        addresses = quick_add.links(text)
        if not pictures and len(quick_add.without_links(text)) >= quick_add.MIN_POSTING_CHARS:  # a whole posting
            job = quick_add.FoundJob(company=guess_company(text), role=guess_role(text), posting=text.strip(),
                                     url=addresses[0] if addresses else "")
            return [self._save_job(job)]
        found: list[quick_add.FoundJob] = [quick_add.read_link(url) for url in addresses]
        if not found or pictures:
            if not text.strip() and not pictures:
                raise AppError("invalid", "Paste a link, some text or a screenshot first.")
            provider = self._provider()
            job, done = quick_add.read_pasted(provider, text, pictures)
            self._log("", "read_job", provider, done)
            if found and not job.url:
                job.url = found.pop(0).url
            if job.company or job.role or job.url:
                found.append(job)
        if not found:
            raise AppError("empty", "No job was found in that. Paste the link, or the company and title.")
        return [self._save_job(job) for job in found]

    def _save_job(self, job: quick_add.FoundJob) -> Application:
        existing = next((a for a in self.db.list_applications() if job.url and a.url == job.url), None)
        if existing is not None:
            if job.posting and existing.run_id is None:
                self.db.save_posting(existing.id, job.posting)
            return existing
        company = job.company or web_host(job.url) or "Unnamed"
        app_id = self.db.add_application(None, company, job.role, today(), "saved", job.url)
        if job.posting:
            self.db.save_posting(app_id, job.posting)
        return self.db.application(app_id)

    def save_listing(self, company: str, role: str, url: str) -> Application:
        """Keep a listing from the Jobs screen for later."""
        return self._save_job(quick_add.FoundJob(company=company.strip(), role=role.strip(), url=url.strip()))

    def open_application(self, app_id: int) -> Application:
        """Open an application's resume, making it first when there isn't one. A saved link's posting is read now."""
        app = self.db.application(app_id)
        if app is None:
            raise AppError("not_found", "That application no longer exists.")
        if app.run_id:
            return app
        posting = self.db.saved_posting(app_id)
        found = quick_add.FoundJob()
        if not posting and app.url:
            found = quick_add.read_link(app.url)
            posting = found.posting
        return self.start_application(posting=posting, role=app.role or found.role, app_id=app_id)

    def update_application(self, application: dict) -> Application:
        app = Application(**application)
        before = self.db.application(app.id)
        if before is None:
            raise AppError("not_found", "That application no longer exists.")
        if app.status == "applied" and before.status in ("saved", "tailored"):
            app.date = today()
            app.follow_up = app.follow_up or (date.today() + timedelta(days=FOLLOW_UP_DAYS)).isoformat()
        elif app.status not in ("applied", "interview"):
            app.follow_up = ""
        self.db.update_application(app)
        if app.run_id:
            posting = self._posting(app.run_id)
            self.db.update_posting(posting.model_copy(update={"company": app.company, "role": app.role}))
        return self.db.application(app.id)

    def update_posting(self, doc: str, posting: str) -> dict:
        self.db.update_posting(self._posting(doc).model_copy(update={"text": posting.strip()}))
        return self.workspace(doc)

    def mark_applied(self, company: str, role: str, url: str) -> Application:
        """Add a listing to the applications as applied, with its link. A second click updates the same entry."""
        if not company.strip():
            raise AppError("invalid", "Add a company name.")
        app = self.save_listing(company, role, url)
        return self.update_application({**app.model_dump(), "status": "applied"})

    def add_application(self, company: str, role: str, date: str, status: str, url: str = "") -> Application:
        if not company.strip():
            raise AppError("invalid", "Add a company name.")
        return self.db.application(
            self.db.add_application(None, company.strip(), role.strip(), date, status, url.strip())
        )

    def delete_application(self, app_id: int) -> None:
        """Delete an application with its resume, versions and chat."""
        app = self.db.application(app_id)
        if app is None:
            return
        self.db.delete_application(app_id)
        if app.run_id:
            self.db.delete_posting(app.run_id)
            # Earlier versions of the app kept a copy of each export here.
            shutil.rmtree(self.data_dir / "outputs" / app.run_id, ignore_errors=True)

    # -- a document ----------------------------------------------------------

    def workspace(self, doc: str) -> dict:
        """Everything the page shows for one document, except the PDF."""
        with self.edit_lock:
            text = self.docs.text(doc)
            head = self.docs.head(doc)
            undo, redo = self.docs.can_undo_redo(doc)
            versions = self.db.list_versions(doc)
        out: dict[str, Any] = {
            "doc": doc, "version": head, "can_undo": undo, "can_redo": redo, "versions": versions,
            "pages": next((v.pages for v in versions if v.id == head), None),
            "messages": self.db.list_messages(doc), "replying": doc in self.turns,
            "application": None, "posting": "", "coverage": None,
        }
        if doc not in (BASE, ABOUT):
            posting = self._posting(doc)
            out["application"] = self.db.application_for_run(doc)
            out["posting"] = posting.text
            if posting.text:
                plain = chat.readable_resume(text)
                known = plain + "\n" + chat.readable_resume(self.docs.text(BASE)) if self.docs.exists(BASE) else plain
                out["coverage"] = skills.coverage(
                    skills.extract_posting_skills(posting.text), plain, known, [("notes", self._about())]
                )
        return out

    def source(self, doc: str) -> str:
        """The document's text, with plain line endings. Saving puts a Windows file's own back (documents.py)."""
        return self.docs.text(doc).replace("\r\n", "\n")

    def page_pdf(self, doc: str) -> dict:
        """The document's PDF, base64-encoded. When LaTeX refuses the source, ``error`` says why and on which line."""
        text, head = self.docs.text(doc), self.docs.head(doc)
        try:
            out = self._compile(text)
        except compiler.CompileFailed as e:
            reason, line = compiler.first_error(e.log)
            return {"version": head, "pdf": None, "pages": None, "error": reason, "error_line": line}
        if head is not None:
            self.db.set_pages(head, out.pages)
        return {"version": head, "pdf": base64.b64encode(out.pdf).decode(), "pages": out.pages, "error": None,
                "error_line": None}

    def _saved(self, doc: str) -> dict:
        self.db.touch_application(doc)
        return self.workspace(doc)

    def save_source(self, doc: str, text: str) -> dict:
        """Save what the person typed, whatever it is. If it doesn't compile, the page says what LaTeX says."""
        with self.edit_lock:
            label = "Edited your notes" if doc == ABOUT else "Edited the source"
            self.docs.save(doc, text, "source", label)
        return self._saved(doc)

    def locate(self, doc: str, clicked: str, above: str = "") -> Place:
        return locate(self.docs.text(doc), clicked, above)

    def edit_line(self, doc: str, line_id: str, was: str, text: str) -> dict:
        with self.edit_lock:
            new = set_line(self.docs.text(doc), line_id, was, text)
            self.docs.save(doc, new, "edit", f"Edited: {short_label(text)}" if text.strip() else f"Removed: {short_label(was)}")
        return self._saved(doc)

    def add_line(self, doc: str, line_id: str, text: str) -> dict:
        if not text.strip():
            raise AppError("invalid", "Write the new line first.")
        with self.edit_lock:
            self.docs.save(doc, add_line_after(self.docs.text(doc), line_id, text), "edit", f"Added: {short_label(text)}")
        return self._saved(doc)

    def undo(self, doc: str) -> dict:
        with self.edit_lock:
            self.docs.undo(doc)
        return self._saved(doc)

    def redo(self, doc: str) -> dict:
        with self.edit_lock:
            self.docs.redo(doc)
        return self._saved(doc)

    def restore_version(self, doc: str, version_id: int) -> dict:
        with self.edit_lock:
            self.docs.restore(doc, version_id)
        return self._saved(doc)

    def version_changes(self, version_id: int) -> list:
        """What a version changed, line by line. The first version changed nothing."""
        found = self.db.version(version_id)
        if found is None or found[0].parent is None:
            return []
        return changes(self.docs.before(version_id), found[1])

    def edit_document(self, doc: str, edits: list[dict], label: str, source: str = "claude") -> dict:
        """Find-and-replace edits from a connected chat. Nothing is saved when one can't be placed or LaTeX refuses."""
        with self.edit_lock:
            before = self.docs.text(doc)
            new, problems = apply_edits(before, [Edit(**e) for e in edits])
            if problems:
                raise AppError("not_found", "Nothing was changed. " + " ".join(problems))
            pages = None
            if doc != ABOUT:
                try:
                    pages = self._compile(new).pages
                except compiler.TectonicMissing:
                    pass
            self.docs.save(doc, new, source, short_label(label) or "Edited from your chat", pages)
        self.db.touch_application(doc)
        return {"pages": pages, "changes": changes(before, new)}

    def make_main(self, doc: str) -> dict:
        """Use an application's resume as the main one. The main resume's earlier versions are all kept."""
        app = self.db.application_for_run(doc)
        with self.edit_lock:
            self.docs.save(BASE, self.docs.text(doc), "edit", f"Taken from {app.company or 'an application'}" if app else "Taken from an application")
        return self.workspace(doc)

    def import_base_resume(self, path: str) -> dict:
        """Take in a .tex file as the main resume. The one it replaces stays in the version history."""
        try:
            tex = read_tex(path)
        except (OSError, UnicodeDecodeError) as e:
            raise AppError("io", f"Could not read that file: {e}") from e
        if "\\begin{document}" not in tex:
            raise AppError("invalid", "That file does not look like a LaTeX document.")
        with self.edit_lock:
            self.docs.save(BASE, tex, "file", f"Opened {Path(path).name}")
        return self.app_info()

    # -- the chat ------------------------------------------------------------

    def send_message(self, doc: str, text: str, images: list[dict] | None = None, on_event: str | None = None) -> dict:
        """Send a message about a document and carry out the reply."""
        text = text.strip()
        pictures = read_images(images)
        if not text and not pictures:
            raise AppError("invalid", "Write a message first.")
        text = text or "(see the picture)"
        if doc in self.turns:
            raise AppError("busy", "The last message is still being answered.")
        source = self.docs.text(doc)
        provider = self._provider()
        history = self.db.list_messages(doc)
        knowledge = chat.Knowledge(about=self._about())
        if doc != BASE:
            posting = self._posting(doc)
            knowledge.company, knowledge.role, knowledge.posting = posting.company, posting.role, posting.text
            knowledge.main_resume = self.docs.text(BASE) if self.docs.exists(BASE) else ""
        head = self.docs.head(doc)
        pages = next((v.pages for v in self.db.list_versions(doc) if v.id == head), None)
        stop = threading.Event()

        def tell(event: dict) -> None:
            if stop.is_set():
                raise Cancelled()
            if on_event and event.get("text") != "":
                self.emit(on_event, event)

        message_id = self.db.add_message(doc, "user", text)
        self.turns[doc] = stop
        try:
            outcome = until_stopped(stop, lambda: chat.take_turn(
                provider, knowledge, source, history, text, self._compile, pages=pages,
                one_page=self._setting("one_page") != "off", images=pictures,
                on_text=lambda t: tell({"type": "text", "text": t}),
                on_status=lambda s: tell({"type": "status", "status": s}),
            ))
        except Cancelled:
            self.db.delete_message(message_id)
            raise AppError("stopped", "Stopped. Nothing was changed.") from None
        except Exception as e:
            # The message goes back to the box it was typed in, so it can be sent again.
            self.db.delete_message(message_id)
            if isinstance(e, ProviderError):
                self.db.log_step(StepLog(run_id=doc, step="chat", provider=provider.kind, model=provider.model,
                                         duration_ms=0, ok=False, error_kind=e.kind))
            raise
        finally:
            self.turns.pop(doc, None)

        for i, done in enumerate(outcome.completions):
            self._log(doc, "chat" if i == 0 else "chat_fix", provider, done)
        version = None
        with self.edit_lock:
            if outcome.text != source:
                latest = self.docs.text(doc)
                new, lost = merge(source, outcome.text, latest)
                version = self.docs.save(doc, new, "chat", short_label(text), outcome.detail.pages if new == outcome.text else None)
                if lost:
                    outcome.detail.problem = "You edited the same line while this was being written, so these were left out: " + " ".join(lost)
            if outcome.remember:
                about, fresh = about_me.add_lines(self._about(), outcome.remember)
                self.docs.save(ABOUT, about, "chat", f"Learned: {short_label(fresh[0])}" if fresh else "")
                outcome.detail.remembered = fresh
        self.db.add_message(doc, "assistant", outcome.reply, version, outcome.detail.model_dump_json())
        return self._saved(doc)

    def stop_message(self, doc: str) -> None:
        if doc in self.turns:
            self.turns[doc].set()

    def clear_chat(self, doc: str) -> dict:
        self.db.clear_messages(doc)
        return self.workspace(doc)

    def handoff(self, doc: str) -> str:
        """An application as one message for a chat somewhere else: the posting, the resume and what to send back."""
        text = self.docs.text(doc)
        parts = []
        if doc != BASE:
            posting = self._posting(doc)
            job = " at ".join(x for x in (posting.role, posting.company) if x)
            parts.append(f"I'm applying to {job or 'this job'}.")
            if posting.text:
                parts.append(f"The posting:\n\n{posting.text}")
        parts.append(f"My resume right now, in LaTeX:\n\n```latex\n{text}\n```")
        parts.append("Help me tailor it with what you know about me. When we're done, give me the whole LaTeX file in "
                     "one code block so I can paste it back.")
        return "\n\n".join(parts)

    def export_pdf(self, doc: str, dir: str) -> dict:
        """Save the PDF in a folder. It never replaces a file: a second export is named _v2."""
        text = self.docs.text(doc)
        out = self._compile(text)
        company = self._posting(doc).company if doc != BASE else ""
        path = unused_path(Path(dir), export_file_name(person_name(text), company))
        try:
            path.write_bytes(out.pdf)
        except OSError as e:
            raise AppError("io", f"Could not save the PDF: {e}") from e
        return {"path": str(path), "name": path.name, "pages": out.pages}

    # -- About me ------------------------------------------------------------

    def about(self) -> dict:
        text = self._about()
        undo, redo = self.docs.can_undo_redo(ABOUT) if self.docs.exists(ABOUT) else (False, False)
        return {"text": text, "version": self.docs.head(ABOUT), "versions": self.docs.versions(ABOUT) if text else [],
                "can_undo": undo, "can_redo": redo, "bring_over": about_me.BRING_OVER, "starter": about_me.STARTER}

    def save_about(self, text: str, label: str = "Edited your notes") -> dict:
        with self.edit_lock:
            self.docs.save(ABOUT, text, "edit", label)
        return self.about()

    def add_to_about(self, lines: list[str]) -> dict:
        with self.edit_lock:
            text, fresh = about_me.add_lines(self._about(), lines, "## Experience and projects")
            if fresh:
                self.docs.save(ABOUT, text, "file", f"Added {len(fresh)} note(s)")
        return self.about()

    def _suggest(self, source: str, text: str, on_event: str | None) -> SuggestionResult:
        """Have the chosen model pick facts out of a document. Nothing is saved here."""
        provider = self._provider()
        resume = TexDoc.parse(self.docs.text(BASE)) if self.docs.exists(BASE) else None
        if on_event:
            self.emit(on_event, {"type": "status", "status": "reading"})
        return suggest_facts(provider, source, text, about_me.notes(self._about()), resume=resume)

    def suggest_facts_from_file(self, name: str, data: str, on_event: str | None = None) -> SuggestionResult:
        """Facts suggested from a dropped file. ``data`` is the file's bytes, base64-encoded."""
        try:
            raw = base64.b64decode(data, validate=True)
        except ValueError as e:
            raise AppError("invalid", "The file arrived damaged. Try again.") from e
        return self._suggest(name, files.extract_text(name, raw), on_event)

    def suggest_facts_from_url(self, url: str, on_event: str | None = None) -> SuggestionResult:
        """Facts suggested from a web page or a PDF link. A page's resume links are listed too."""
        page = web.read_url(url)
        result = self._suggest(page.title or page.url, page.text, on_event)
        result.pdf_links = page.pdf_links
        return result

    # -- autofill ------------------------------------------------------------

    def export_autofill(self, path: str = "") -> str | None:
        """Save the resume and notes as a profile for Tailor Autofill. Asks where when no path is given."""
        data = autofill_profile(self.docs.text(BASE), about_me.notes(self._about()))
        if not path:
            if self.window is None:
                return None
            import webview

            picked = self.window.create_file_dialog(
                webview.FileDialog.SAVE, save_filename="Tailor_Autofill_Profile.json", file_types=("JSON files (*.json)",)
            )
            if not picked:
                return None
            path = picked if isinstance(picked, str) else picked[0]
        try:
            Path(path).write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        except OSError as e:
            raise AppError("io", f"Could not save the file: {e}") from e
        return str(path)

    # -- jobs ----------------------------------------------------------------

    @property
    def jobs_path(self) -> Path:
        return self.data_dir / "jobs.json"

    def _jobs_view(self, state: jobs.JobsState) -> dict:
        lex = skills.lexicon()
        mine = chat.readable_resume(self.docs.text(BASE)) + "\n" + self._about() if self.docs.exists(BASE) else ""
        named = {s for x in state.listings for s in x.skills}
        return {
            "fetched_at": state.fetched_at,
            "errors": state.errors,
            "listings": state.listings,
            "new_ids": [x.id for x in state.listings if jobs.is_new(x, state)],
            "status_by_url": {a.url: a.status for a in self.db.list_applications() if a.url},
            "sources": [{"id": s.id, "name": s.name, "repo": s.repo} for s in jobs.SOURCES],
            # The skills postings name that the person has.
            "my_skills": sorted(s for s in named if mine and lex.contains(mine, s)),
        }

    def jobs_open(self) -> dict:
        """The cached listings, and the start of a visit for the "New" badge. The page refreshes when they're old."""
        return self._jobs_view(jobs.JobsCache(self.jobs_path).start_visit())

    def jobs_refresh(self) -> dict:
        """Fetch every list again. One that can't be reached keeps its last listings, with the reason."""
        state = jobs.JobsCache(self.jobs_path).refresh()
        if not state.fetched_at:
            reasons = " ".join(dict.fromkeys(state.errors.values()))
            raise AppError("offline", f"Could not load the listings. {reasons}".strip())
        return self._jobs_view(state)

    # -- the desktop ---------------------------------------------------------

    def open_url(self, url: str) -> None:
        """Open a link in the default browser. Only http and https."""
        import webbrowser

        try:
            webbrowser.open(web.check_url(url))
        except files.ReadError as e:
            raise AppError("invalid", e.message) from e

    def _pick(self, **options: Any) -> str | None:
        if self.window is None:
            return None
        picked = self.window.create_file_dialog(**options)
        return picked[0] if picked else None

    def pick_folder(self, default_path: str = "") -> str | None:
        import webview

        return self._pick(dialog_type=webview.FileDialog.FOLDER, directory=default_path or "")

    def pick_tex_file(self) -> str | None:
        import webview

        return self._pick(dialog_type=webview.FileDialog.OPEN, file_types=("LaTeX files (*.tex)",))

    def pick_program(self) -> str | None:
        """Let the person point at the claude or codex command when it isn't found."""
        import webview

        return self._pick(dialog_type=webview.FileDialog.OPEN)

    def show_data_dir(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.reveal(str(self.data_dir))

    def reveal(self, path: str) -> None:
        """Show a file in Finder or Explorer."""
        if sys.platform == "darwin":
            subprocess.run(["open", "-R", path], check=False)
        elif sys.platform == "win32":
            subprocess.run(["explorer", f"/select,{path}"], check=False)
        else:
            subprocess.run(["xdg-open", str(Path(path).parent)], check=False)


def web_host(url: str) -> str:
    """A job's site, for a link that says nothing else: "careers.example.com" -> "example.com"."""
    from urllib.parse import urlparse

    host = urlparse(url).netloc.lower().removeprefix("www.")
    return ".".join(host.split(".")[-2:]) if host else ""


__all__ = ["APP_NAME", "APP_VERSION", "AppError", "Backend", "NoDocument"]
