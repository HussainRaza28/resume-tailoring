"""The one object the page can reach.

pywebview exposes ``Bridge`` to the page. It has a single public method,
``call(command, args)``, which looks the command up in ``COMMANDS``, runs the
``Backend`` method of that name, and answers ``{"ok": result}`` or
``{"error": {"kind", "message"}}``. One entry point means one place for
argument names and errors, and nothing else can be reached from the page.

pywebview runs every call on its own thread, so a slow one doesn't freeze the
window.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from pydantic import BaseModel, ValidationError

from app.backend import AppError, Backend, Emit
from app.core import compile as compiler
from app.core.db import DbError
from app.core.documents import NoDocument
from app.core.lines import LineMoved
from app.core.secrets import SecretError
from app.core.tex import TexError
from app.importers import files
from app.providers.base import ProviderError

log = logging.getLogger(__name__)

# Every command the page may run. Anything else is refused.
COMMANDS = (
    # The app and its settings
    "app_info", "pulse", "get_settings", "set_setting", "spent_this_month", "key_status", "save_key", "delete_key",
    "ollama_models", "gemini_models", "claude_code_status", "codex_status", "change_data_dir", "show_data_dir",
    "claude_desktop_status", "connect_claude_desktop", "disconnect_claude_desktop", "pick_folder", "pick_tex_file",
    "pick_program", "reveal", "open_url",
    # Applications
    "list_applications", "start_application", "read_link", "quick_add", "save_listing", "open_application",
    "update_application", "update_posting", "mark_applied", "add_application", "delete_application",
    # A document: its page, its lines, its versions
    "workspace", "source", "page_pdf", "save_source", "locate", "edit_line", "add_line", "undo", "redo",
    "restore_version", "version_changes", "make_main", "import_base_resume", "export_pdf", "handoff",
    # The chat
    "send_message", "stop_message", "clear_chat",
    # About me
    "about", "save_about", "add_to_about", "suggest_facts_from_file", "suggest_facts_from_url", "export_autofill",
    # Jobs
    "jobs_open", "jobs_refresh",
)


def snake_case(name: str) -> str:
    """``appId`` -> ``app_id``. The page sends camelCase names."""
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def to_json(value: Any) -> Any:
    """Turn a result into plain JSON data for the page."""
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json")
    if isinstance(value, list):
        return [to_json(v) for v in value]
    if isinstance(value, dict):
        return {k: to_json(v) for k, v in value.items()}
    return value


def error_reply(e: Exception) -> dict:
    """The ``{kind, message}`` the page gets for an error."""
    if isinstance(e, AppError):
        kind, message = e.kind, e.message
    elif isinstance(e, NoDocument):
        kind, message = "no_document", str(e)
    elif isinstance(e, LineMoved):
        kind, message = "line_moved", str(e)
    elif isinstance(e, (ProviderError, compiler.CompileError, TexError)):
        kind, message = e.kind if isinstance(e, ProviderError) else e.code, str(e)
    elif isinstance(e, files.ReadError):
        kind, message = e.kind, e.message
    elif isinstance(e, (DbError, ValidationError)):
        kind, message = "invalid", str(e)
    elif isinstance(e, SecretError):
        kind, message = "keychain", str(e)
    else:
        log.exception("unexpected error in a command")
        kind, message = "unknown", f"Something went wrong: {e}"
    return {"error": {"kind": kind, "message": message}}


class Bridge:
    """The object pywebview exposes to the page. Only ``call`` is public."""

    def __init__(self, backend: Backend) -> None:
        self._backend = backend

    def call(self, command: str, args: dict | None = None) -> dict:
        if command not in COMMANDS:
            return {"error": {"kind": "invalid", "message": f"Unknown command {command}."}}
        kwargs = {snake_case(k): v for k, v in (args or {}).items()}
        try:
            result = getattr(self._backend, command)(**kwargs)
            return {"ok": to_json(result)}
        except Exception as e:  # every error goes back to the page as {kind, message}
            return error_reply(e)


def window_emitter(window: Any) -> Emit:
    """Send streamed events into the page through ``window.__tailorEmit``.

    ``run_js`` doesn't wait for the page to answer, so streaming never holds up a reply.
    """

    def emit(channel: str, event: dict) -> None:
        window.run_js(f"window.__tailorEmit && window.__tailorEmit({json.dumps(channel)}, {json.dumps(event)})")

    return emit
