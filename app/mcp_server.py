"""Lets a chat in another app read and edit the resumes kept here.

The chat's app starts ``Tailor --mcp`` and talks to it over standard input and
output, one JSON-RPC message per line (the Model Context Protocol's stdio
transport). It works on the same data folder as the window. The window notices
the change and refreshes, so the page updates while you chat.

Only the parts of the protocol a tool server needs are here: ``initialize``,
``ping``, ``tools/list`` and ``tools/call``.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TextIO

from app.backend import APP_VERSION, AppError, Backend
from app.core.compile import CompileFailed, TectonicMissing
from app.core.db import APP_STATUSES, Application
from app.core.documents import ABOUT, BASE, NoDocument

# The protocol versions this server can speak, newest first.
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")

INSTRUCTIONS = """Tailor keeps this person's resume (LaTeX), a tailored copy for each job they apply to, notes about \
them, and their applications. Use it whenever they work on a resume or an application.

To tailor for a job: start_application with the company, role and full posting, then get_resume, then edit_resume with \
find-and-replace edits. Edits save a new version each time and the open Tailor window shows them right away, so make \
them directly instead of pasting LaTeX in the chat. edit_resume answers with the page count; keep it at 1 unless they \
say otherwise. Leave `application` out to work on their main resume.

You may know things about them that Tailor doesn't. Save lasting ones with add_about_me. Never invent facts."""

_STATUS_NAMES = {"tailored": "drafting"}
_STATUSES = [_STATUS_NAMES.get(s, s) for s in APP_STATUSES]


class ToolError(Exception):
    pass


@dataclass
class Tool:
    name: str
    description: str
    properties: dict[str, dict]
    required: tuple[str, ...]
    run: Callable[..., str]
    writes: bool = False

    def listing(self) -> dict:
        return {
            "name": self.name,
            "description": self.description,
            "inputSchema": {"type": "object", "properties": self.properties, "required": list(self.required),
                            "additionalProperties": False},
            "annotations": {"readOnlyHint": not self.writes, "destructiveHint": False, "openWorldHint": False},
        }


_WHICH = {"type": "string", "description": "Which application: its number, or its company name. Leave out for the main resume."}


class Tools:
    def __init__(self, backend: Backend) -> None:
        self.backend = backend
        text = {"type": "string"}
        self.tools = [
            Tool("list_applications", "Every application: number, company, role, status and dates.", {}, (), self.list_applications),
            Tool("start_application", "Start an application. Makes a copy of the main resume to tailor for it.",
                 {"company": text, "role": text, "posting": {"type": "string", "description": "The whole job posting."},
                  "url": text}, ("company",), self.start_application, writes=True),
            Tool("get_resume", "The LaTeX source of a resume, with its page count and, for an application, the posting.",
                 {"application": _WHICH}, (), self.get_resume),
            Tool("edit_resume",
                 "Edit a resume. Each `find` must be copied exactly from the source and be in it once; an empty `replace` "
                 "deletes it. Saved as a new version if it compiles; otherwise nothing changes and the error comes back.",
                 {"application": _WHICH,
                  "edits": {"type": "array", "items": {
                      "type": "object", "properties": {"find": text, "replace": text}, "required": ["find", "replace"]}},
                  "summary": {"type": "string", "description": "What this changes, in a few words, for the version history."}},
                 ("edits", "summary"), self.edit_resume, writes=True),
            Tool("write_resume", "Replace a whole resume with new LaTeX. Use edit_resume for anything smaller.",
                 {"application": _WHICH, "latex": text, "summary": text}, ("latex", "summary"), self.write_resume, writes=True),
            Tool("undo", "Go back one version of a resume.", {"application": _WHICH}, (), self.undo, writes=True),
            Tool("export_pdf", "Save a resume's PDF in the person's export folder. Answers with the path.",
                 {"application": _WHICH}, (), self.export_pdf, writes=True),
            Tool("get_about_me", "The person's notes about themselves: background, projects, preferences, reusable answers.",
                 {}, (), self.get_about_me),
            Tool("add_about_me", "Add lasting facts to the person's notes, one short sentence each.",
                 {"notes": {"type": "array", "items": text}}, ("notes",), self.add_about_me, writes=True),
            Tool("set_status", f"Set an application's status: {', '.join(_STATUSES)}.",
                 {"application": _WHICH, "status": {"type": "string", "enum": _STATUSES}}, ("application", "status"),
                 self.set_status, writes=True),
            Tool("save_job", "Save a job to look at later.", {"company": text, "role": text, "url": text}, ("company",),
                 self.save_job, writes=True),
            Tool("find_jobs", "Search the job listings Tailor last fetched, newest first.",
                 {"words": {"type": "string", "description": "Words that must all be in the company, title or place."},
                  "limit": {"type": "integer"}}, (), self.find_jobs),
        ]
        self.by_name = {t.name: t for t in self.tools}

    # -- finding what's meant ------------------------------------------------

    def _application(self, which: str) -> Application:
        apps = self.backend.list_applications()
        which = str(which).strip().lstrip("#")
        if which.isdigit():
            found = [a for a in apps if a.id == int(which)]
        else:
            found = [a for a in apps if a.company.lower() == which.lower()] or [
                a for a in apps if which.lower() in f"{a.company} {a.role}".lower()
            ]
        if not found:
            raise ToolError(f'No application matches "{which}". Call list_applications to see them, or start_application.')
        if len(found) > 1:
            raise ToolError(f'"{which}" matches several. Use the number:\n' + "\n".join(self._line(a) for a in found))
        return found[0]

    def _doc(self, which: str) -> str:
        if not which:
            return BASE
        app = self._application(which)
        return app.run_id or self.backend.open_application(app.id).run_id

    @staticmethod
    def _line(a: Application) -> str:
        parts = [f"#{a.id} {a.company}", a.role, _STATUS_NAMES.get(a.status, a.status), a.date]
        if a.follow_up:
            parts.append(f"follow up {a.follow_up}")
        return " | ".join(p for p in parts if p)

    # -- the tools -----------------------------------------------------------

    def list_applications(self) -> str:
        apps = self.backend.list_applications()
        return "\n".join(self._line(a) for a in apps) or "No applications yet."

    def start_application(self, company: str, role: str = "", posting: str = "", url: str = "") -> str:
        app = self.backend.start_application(posting=posting, company=company, role=role, url=url)
        return f"Started {self._line(app)}. Its resume is a copy of the main one. Use application \"{app.id}\"."

    def get_resume(self, application: str = "") -> str:
        doc = self._doc(application)
        text = self.backend.source(doc)
        pages = self.backend.page_pdf(doc) if self._can_compile() else {"pages": None}
        head = f"Pages: {pages['pages']}\n\n" if pages["pages"] else ""
        posting = self.backend.workspace(doc)["posting"] if doc != BASE else ""
        job = f"\n\nThe posting:\n{posting}" if posting else ""
        return f"{head}{text}{job}"

    @staticmethod
    def _can_compile() -> bool:
        from app.core.compile import find_tectonic

        return find_tectonic() is not None

    def _saved(self, result: dict) -> str:
        pages = result["pages"]
        length = f" It is {pages} page{'' if pages == 1 else 's'}." if pages else ""
        return f"Saved. {len(result['changes'])} line(s) changed.{length}"

    def edit_resume(self, edits: list[dict], summary: str, application: str = "") -> str:
        return self._saved(self.backend.edit_document(self._doc(application), edits, summary))

    def write_resume(self, latex: str, summary: str, application: str = "") -> str:
        if "\\begin{document}" not in latex:
            raise ToolError("That isn't a whole LaTeX document, so nothing was changed.")
        return self._saved(self.backend.edit_document(self._doc(application), [{"find": "", "replace": latex}], summary))

    def undo(self, application: str = "") -> str:
        doc = self._doc(application)
        if not self.backend.workspace(doc)["can_undo"]:
            return "There is nothing to undo."
        self.backend.undo(doc)
        return "Went back one version."

    def export_pdf(self, application: str = "") -> str:
        folder = self.backend.db.get_setting("export_dir") or str(Path.home() / "Downloads")
        if not Path(folder).is_dir():
            raise ToolError("No export folder is set. The person can export from the Tailor window instead.")
        saved = self.backend.export_pdf(self._doc(application), folder)
        return f"Saved {saved['path']} ({saved['pages']} page{'' if saved['pages'] == 1 else 's'})."

    def get_about_me(self) -> str:
        return self.backend.about()["text"] or "The notes are empty. Add what you know with add_about_me."

    def add_about_me(self, notes: list[str]) -> str:
        before = self.backend.about()["text"]
        after = self.backend.add_to_about(notes)["text"]
        return "Saved to their notes." if after != before else "Their notes already say that."

    def set_status(self, application: str, status: str) -> str:
        app = self._application(application)
        internal = next((k for k, v in _STATUS_NAMES.items() if v == status), status)
        saved = self.backend.update_application({**app.model_dump(), "status": internal})
        return self._line(saved)

    def save_job(self, company: str, role: str = "", url: str = "") -> str:
        return f"Saved {self._line(self.backend.save_listing(company, role, url))}"

    def find_jobs(self, words: str = "", limit: int = 20) -> str:
        from app.importers.jobs import JobsCache

        wanted = words.lower().split()
        rows = []
        for x in JobsCache(self.backend.jobs_path).load().listings:
            place = ", ".join(x.locations)
            if all(w in f"{x.company} {x.role} {place}".lower() for w in wanted):
                rows.append(" | ".join(p for p in (x.company, x.role, place, x.date_posted, x.pay, x.url) if p))
            if len(rows) >= max(1, min(limit, 100)):
                break
        return "\n".join(rows) or "No listings match. They're fetched when the Jobs screen is opened."


class Server:
    def __init__(self, tools: Tools) -> None:
        self.tools = tools

    def handle(self, message: dict) -> dict | None:
        """The answer to one message, or None for a notification."""
        if "id" not in message:
            return None
        method, params = message.get("method"), message.get("params") or {}
        reply: dict[str, Any] = {"jsonrpc": "2.0", "id": message["id"]}
        if method == "initialize":
            asked = params.get("protocolVersion")
            reply["result"] = {
                "protocolVersion": asked if asked in PROTOCOLS else PROTOCOLS[0],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "tailor", "title": "Tailor", "version": APP_VERSION},
                "instructions": INSTRUCTIONS,
            }
        elif method == "ping":
            reply["result"] = {}
        elif method == "tools/list":
            reply["result"] = {"tools": [t.listing() for t in self.tools.tools]}
        elif method == "tools/call":
            tool = self.tools.by_name.get(params.get("name"))
            if tool is None:
                reply["error"] = {"code": -32602, "message": f"Unknown tool {params.get('name')}"}
            else:
                reply["result"] = self._call(tool, params.get("arguments") or {})
        else:
            reply["error"] = {"code": -32601, "message": f"Unknown method {method}"}
        return reply

    def _call(self, tool: Tool, arguments: dict) -> dict:
        """Run a tool. A failure goes back as text the chat can read and act on."""
        failed = True
        unknown = set(arguments) - set(tool.properties)
        missing = [name for name in tool.required if name not in arguments]
        try:
            if unknown or missing:
                raise ToolError(f"Check the arguments. Missing: {missing or 'none'}. Unknown: {sorted(unknown) or 'none'}.")
            text = tool.run(**arguments)
            failed = False
        except ToolError as e:
            text = str(e)
        except AppError as e:
            text = e.message
        except NoDocument:
            text = "There is no main resume yet. Ask the person to open Tailor and choose their resume's .tex file."
        except CompileFailed as e:
            text = f"Nothing was changed, because LaTeX refused the result: {e.summary}"
        except TectonicMissing as e:
            text = str(e)
        except Exception as e:  # noqa: BLE001  (one bad call must not end the connection)
            text = f"That didn't work: {type(e).__name__}: {e}"
        return {"content": [{"type": "text", "text": text}], "isError": failed}


def serve(backend: Backend, source: TextIO, out: TextIO) -> None:
    """Answer messages until the other side closes the connection."""
    server = Server(Tools(backend))
    for line in source:
        if not line.strip():
            continue
        try:
            message = json.loads(line)
        except ValueError:
            answer: dict | None = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Not JSON"}}
        else:
            answer = server.handle(message) if isinstance(message, dict) else None
        if answer is not None:
            out.write(json.dumps(answer, ensure_ascii=False) + "\n")
            out.flush()


def standard_streams() -> tuple[TextIO, TextIO]:
    """Standard input and output as UTF-8 text.

    The packaged Windows app has no console, so Python leaves ``sys.stdin`` and
    ``sys.stdout`` empty even when another program has connected pipes to them.
    The pipes are still there and are opened by hand.
    """
    if sys.platform == "win32" and (sys.stdin is None or sys.stdout is None):
        import ctypes
        import msvcrt
        import os

        get = ctypes.windll.kernel32.GetStdHandle
        get.restype = ctypes.c_void_p
        source = os.fdopen(msvcrt.open_osfhandle(get(-10), os.O_RDONLY), "r", encoding="utf-8", newline="\n")
        out = os.fdopen(msvcrt.open_osfhandle(get(-11), os.O_WRONLY), "w", encoding="utf-8", newline="\n")
        return source, out
    sys.stdin.reconfigure(encoding="utf-8", newline="\n")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    return sys.stdin, sys.stdout


def main() -> int:
    from app.core.db import Db
    from app.core.secrets import KeychainStore
    from app.paths import default_data_dir

    source, out = standard_streams()
    # Nothing but messages may go to standard output, so a stray print goes to standard error.
    sys.stdout = sys.stderr
    data_dir = default_data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)
    backend = Backend(data_dir, Db(data_dir / "tailor.db"), KeychainStore())
    try:
        serve(backend, source, out)
    finally:
        backend.db.close()
    return 0
