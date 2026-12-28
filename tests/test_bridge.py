"""The commands the interface calls, end to end with the Demo provider."""

import base64
import json
import os
import threading
from datetime import date, timedelta
from pathlib import Path

import pytest

from app.backend import Backend, guess_company, guess_role
from app.bridge import COMMANDS, Bridge, snake_case, window_emitter
from app.core import compile as compiler
from app.core.compile import CompileOutput, find_tectonic
from app.core.db import Db
from app.core.secrets import MemoryStore
from app.providers.base import BadKey
from tests.fake_provider import FakeProvider

FIXTURES = Path(__file__).parent / "fixtures"
SAMPLE = FIXTURES / "sample_resume.tex"
POSTING = (FIXTURES / "sample_posting.txt").read_text(encoding="utf-8")


class Harness:
    """A bridge on a temporary data folder, recording every streamed event."""

    def __init__(self, tmp_path: Path):
        self.events: list[tuple[str, dict]] = []
        self.db = Db(":memory:")
        self.secrets = MemoryStore()
        self.backend = Backend(tmp_path / "private", self.db, self.secrets, emit=lambda c, e: self.events.append((c, e)))
        self.bridge = Bridge(self.backend)

    def ok(self, command, **args):
        reply = self.bridge.call(command, args)
        assert "ok" in reply, reply
        return reply["ok"]

    def err(self, command, **args):
        reply = self.bridge.call(command, args)
        assert "error" in reply, reply
        return reply["error"]


@pytest.fixture
def h(tmp_path):
    harness = Harness(tmp_path)
    yield harness
    harness.db.close()


@pytest.fixture
def ready(h, monkeypatch):
    """A bridge with the sample resume and the Demo provider, and a stand-in for LaTeX that always makes one page."""
    monkeypatch.setattr(compiler, "find_tectonic", lambda: Path("tectonic"))
    monkeypatch.setattr(compiler, "compile_tex", lambda tex, _t: CompileOutput(pdf=b"%PDF " + tex.encode(), pages=1, duration_ms=1))
    h.ok("import_base_resume", path=str(SAMPLE))
    h.ok("set_setting", key="provider", value="demo")
    return h


def use(h, provider, monkeypatch):
    monkeypatch.setattr(h.backend, "_provider", lambda: provider)
    return provider


# -- the bridge itself ------------------------------------------------------------


def test_only_listed_commands_run(h):
    assert h.err("_provider")["kind"] == "invalid"
    assert h.err("__init__")["kind"] == "invalid"
    assert [n for n in dir(h.bridge) if not n.startswith("_")] == ["call"], "only call() is reachable from the page"
    assert all(callable(getattr(Backend, name)) for name in COMMANDS)
    assert "edit_document" not in COMMANDS, "that one is for a connected chat"


def test_argument_names_are_converted():
    assert snake_case("appId") == "app_id"
    assert snake_case("onEvent") == "on_event"


def test_window_emitter_writes_safe_javascript():
    class Window:
        js = ""

        def run_js(self, code):
            self.js = code

    window = Window()
    window_emitter(window)("ch1", {"text": 'a "quote" </script>\n'})
    assert window.js.startswith("window.__tailorEmit && window.__tailorEmit(\"ch1\", ")
    assert json.loads(window.js.split('"ch1", ', 1)[1].rstrip(")"))["text"] == 'a "quote" </script>\n'


# -- the main resume, settings and keys ---------------------------------------------


def test_the_main_resume_is_kept_byte_for_byte(h, tmp_path):
    assert h.ok("app_info")["has_resume"] is False
    assert h.err("workspace", doc="base")["kind"] == "no_document"
    crlf = tmp_path / "windows.tex"
    crlf.write_bytes(SAMPLE.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
    h.ok("import_base_resume", path=str(crlf))
    info = h.ok("app_info")
    assert info["has_resume"] is True
    kept = Path(info["data_dir"]) / "base_resume.tex"
    assert kept.read_bytes() == crlf.read_bytes()

    # The editor works in plain line endings, and the file keeps its own.
    text = h.ok("source", doc="base")
    assert "\r" not in text
    h.ok("save_source", doc="base", text=text)
    assert len(h.ok("workspace", doc="base")["versions"]) == 1, "opening the source changed nothing"
    h.ok("save_source", doc="base", text=text.replace("Jordan", "Jo", 1))
    assert kept.read_bytes() == crlf.read_bytes().replace(b"Jordan", b"Jo", 1)


def test_a_new_file_keeps_the_old_one_in_history(h, tmp_path):
    h.ok("import_base_resume", path=str(SAMPLE))
    other = tmp_path / "other.tex"
    other.write_text("\\begin{document}Other\\end{document}")
    h.ok("import_base_resume", path=str(other))
    versions = h.ok("workspace", doc="base")["versions"]
    assert [v["label"] for v in versions] == ["Opened other.tex", "Opened sample_resume.tex"]
    h.ok("undo", doc="base")
    assert h.ok("source", doc="base") == SAMPLE.read_text(encoding="utf-8")


def test_import_refuses_what_is_not_latex(h, tmp_path):
    bad = tmp_path / "notes.tex"
    bad.write_text("just some notes")
    assert h.err("import_base_resume", path=str(bad))["kind"] == "invalid"
    assert h.err("import_base_resume", path=str(tmp_path / "missing.tex"))["kind"] == "io"


def test_keys_are_masked_and_settings_limited(h):
    assert h.ok("key_status", provider="claude_api")["saved"] is False
    status = h.ok("save_key", provider="claude_api", key=" sk-ant-1234567890 ")
    assert status["saved"] and "1234567890" not in status["masked"]
    assert h.err("save_key", provider="claude_api", key="  ")["kind"] == "invalid"
    assert h.err("save_key", provider="ollama", key="x")["kind"] == "invalid"
    h.ok("delete_key", provider="claude_api")
    assert h.ok("key_status", provider="claude_api")["saved"] is False
    assert h.err("set_setting", key="api_key", value="x")["kind"] == "invalid"


# -- starting an application ----------------------------------------------------------


def test_an_application_needs_a_resume_first(h):
    assert h.err("start_application", posting=POSTING)["kind"] == "no_document"


def test_everything_about_a_job_is_optional_and_guessed(ready):
    app = ready.ok("start_application", posting=POSTING, url="https://jobs.example/1")
    assert app["company"] and app["role"] and app["status"] == "tailored" and app["url"] == "https://jobs.example/1"
    just_a_name = ready.ok("start_application", company="Acme")
    assert just_a_name["company"] == "Acme"
    view = ready.ok("workspace", doc=just_a_name["run_id"])
    assert view["posting"] == "" and view["coverage"] is None and view["application"]["id"] == just_a_name["id"]
    assert ready.ok("source", doc=just_a_name["run_id"]) == SAMPLE.read_text(encoding="utf-8")


def test_guesses():
    assert guess_company("About Larkspur Freight\nWe ship.") == "Larkspur Freight"
    assert guess_company("Come join Acme and build things") == "Acme"
    assert guess_company("We are hiring") == ""
    assert guess_role("Acme Careers\nSoftware Engineering Intern, Summer 2027\nWe build.") == "Software Engineering Intern, Summer 2027"
    assert guess_role("We are looking for an engineer to join our team.") == ""


def test_the_company_name_can_be_fixed_later(ready):
    app = ready.ok("start_application", posting=POSTING)
    ready.ok("update_application", application={**app, "company": "Real Name", "role": "Intern"})
    seen = ready.ok("handoff", doc=app["run_id"])
    assert "Intern at Real Name" in seen and POSTING.strip()[:40] in seen and "\\documentclass" in seen


def test_coverage_follows_the_resume_and_the_notes(ready):
    app = ready.ok("start_application", posting="Requirements\n- Rust\n- Python\n- Kubernetes")
    doc = app["run_id"]

    def rust():
        return next(s for s in ready.ok("workspace", doc=doc)["coverage"]["skills"] if s["skill"] == "Rust")

    assert (rust()["have"], rust()["covered"]) == (False, False)
    ready.ok("save_about", text="Wrote a parser in Rust")
    assert rust()["addable"], "the notes count as something the person has"
    source = ready.ok("source", doc=doc)
    ready.ok("save_source", doc=doc, text=source.replace("Python, TypeScript", "Rust, Python, TypeScript"))
    assert rust()["covered"]


# -- the chat --------------------------------------------------------------------------


def test_a_conversation_edits_the_resume(ready):
    doc = ready.ok("start_application", posting=POSTING)["run_id"]
    view = ready.ok("send_message", doc=doc, text="change June 2025 to May 2025", onEvent="ch")
    assert "May 2025 -- August 2025" in ready.ok("source", doc=doc)
    user, reply = view["messages"]
    assert user["text"] == "change June 2025 to May 2025" and reply["version_id"] == view["version"]
    assert reply["detail"]["changes"][0]["after"].endswith("May 2025 – August 2025")
    assert view["versions"][0]["label"] == "change June 2025 to May 2025" and view["can_undo"]
    kinds = [e["type"] for c, e in ready.events if c == "ch"]
    assert "text" in kinds and "status" in kinds
    assert "June 2025 -- August 2025" in ready.ok("source", doc="base"), "the main resume is untouched"
    ready.ok("undo", doc=doc)
    assert "June 2025 -- August 2025" in ready.ok("source", doc=doc)
    assert ready.ok("redo", doc=doc)["can_redo"] is False


def test_the_main_resume_has_a_chat_too(ready):
    ready.ok("send_message", doc="base", text="change June 2025 to May 2025")
    assert "May 2025 -- August 2025" in ready.ok("source", doc="base")


def test_what_it_learns_goes_into_the_notes(ready, monkeypatch):
    p = use(ready, FakeProvider().reply("chat", {"reply": "Noted.", "remember": ["TrailMap has 200 users now"]}), monkeypatch)
    ready.ok("save_about", text="## Who I am\nA junior")
    view = ready.ok("send_message", doc="base", text="TrailMap has 200 users now")
    assert view["messages"][-1]["detail"]["remembered"] == ["TrailMap has 200 users now"]
    about = ready.ok("about")
    assert "- TrailMap has 200 users now" in about["text"] and about["can_undo"]
    ready.ok("send_message", doc="base", text="thanks")
    assert "TrailMap has 200 users now" in p.calls[-1].context, "the next message knows it"


def test_an_error_gives_the_message_back(ready, monkeypatch):
    use(ready, FakeProvider().fail("chat", BadKey()), monkeypatch)
    assert ready.err("send_message", doc="base", text="hi")["kind"] == "bad_key"
    view = ready.ok("workspace", doc="base")
    assert view["messages"] == [] and view["replying"] is False
    assert ready.err("send_message", doc="base", text="   ")["kind"] == "invalid"


def test_an_edit_you_make_while_it_writes_is_kept(ready, monkeypatch):
    class Slow(FakeProvider):
        def _send(self, request, on_delta):
            line = ready.ok("locate", doc="base", clicked="Chicago, IL")["line"]
            ready.ok("edit_line", doc="base", lineId=line["id"], was=line["text"], text="Boston, MA")
            return super()._send(request, on_delta)

    p = Slow().reply("chat", {"reply": "Done", "edits": [{"find": "Budget Bot", "replace": "Money Bot"}]})
    use(ready, p, monkeypatch)
    ready.ok("send_message", doc="base", text="rename it")
    source = ready.ok("source", doc="base")
    assert "Boston, MA" in source and "Money Bot" in source


def test_stopping_answers_at_once_and_changes_nothing(ready, monkeypatch):
    thinking, let_go = threading.Event(), threading.Event()

    class Thinking(FakeProvider):
        def _send(self, request, on_delta):
            thinking.set()
            let_go.wait(10)
            return super()._send(request, on_delta)

    use(ready, Thinking().reply("chat", {"edits": [{"find": "Budget Bot", "replace": "Money Bot"}]}), monkeypatch)
    replies = []
    sending = threading.Thread(target=lambda: replies.append(ready.bridge.call("send_message", {"doc": "base", "text": "go"})))
    sending.start()
    assert thinking.wait(5)
    assert ready.ok("pulse")["replying"] == ["base"]
    assert ready.err("send_message", doc="base", text="again")["kind"] == "busy"
    ready.ok("stop_message", doc="base")
    sending.join(5)
    assert not sending.is_alive() and replies[0]["error"]["kind"] == "stopped"
    let_go.set()
    assert "Money Bot" not in ready.ok("source", doc="base") and ready.ok("workspace", doc="base")["messages"] == []


def test_pictures_are_checked(ready, monkeypatch):
    p = use(ready, FakeProvider().reply("chat", {"reply": "I see it."}), monkeypatch)
    ready.ok("send_message", doc="base", text="", images=[{"media_type": "image/png", "data": "aGk="}])
    assert p.calls[0].images[0].data == "aGk="
    assert ready.err("send_message", doc="base", text="x", images=[{"media_type": "text/html", "data": "x"}])["kind"] == "invalid"
    big = [{"media_type": "image/png", "data": "x" * 7_000_001}]
    assert ready.err("send_message", doc="base", text="x", images=big)["kind"] == "too_big"


# -- editing by hand -------------------------------------------------------------------


def test_click_edit_add_and_history(ready):
    line = ready.ok("locate", doc="base", clicked="mapping provider")["line"]
    view = ready.ok("edit_line", doc="base", lineId=line["id"], was=line["text"], text="Built it")
    assert view["versions"][0]["label"] == "Edited: Built it"
    [change] = ready.ok("version_changes", versionId=view["version"])
    assert change["after"] == "Built it"
    assert ready.err("edit_line", doc="base", lineId=line["id"], was=line["text"], text="x")["kind"] == "line_moved"
    ready.ok("add_line", doc="base", lineId=line["id"], text="And tested it")
    assert "\\resumeItem{And tested it}" in ready.ok("source", doc="base")
    assert ready.err("add_line", doc="base", lineId=line["id"], text=" ")["kind"] == "invalid"
    first = ready.ok("workspace", doc="base")["versions"][-1]
    assert ready.ok("version_changes", versionId=first["id"]) == []
    ready.ok("restore_version", doc="base", versionId=first["id"])
    assert ready.ok("source", doc="base") == SAMPLE.read_text(encoding="utf-8")


def test_any_source_can_be_saved_and_the_page_says_what_latex_thinks(ready, monkeypatch):
    def refuse(_tex, _t):
        raise compiler.CompileFailed("", "error: resume.tex:1: Undefined control sequence")

    monkeypatch.setattr(compiler, "compile_tex", refuse)
    ready.ok("save_source", doc="base", text="\\begin{document}\\oops\\end{document}")
    assert ready.ok("source", doc="base") == "\\begin{document}\\oops\\end{document}"
    page = ready.ok("page_pdf", doc="base")
    assert page["pdf"] is None and "Undefined control sequence" in page["error"]


def test_the_pdf_is_made_once_per_source(ready, monkeypatch):
    made = []
    monkeypatch.setattr(compiler, "compile_tex",
                        lambda tex, _t: made.append(1) or CompileOutput(pdf=b"%PDF", pages=2, duration_ms=1))
    page = ready.ok("page_pdf", doc="base")
    assert base64.b64decode(page["pdf"]) == b"%PDF" and page["pages"] == 2
    ready.ok("page_pdf", doc="base")
    assert len(made) == 1
    assert ready.ok("workspace", doc="base")["pages"] == 2


def test_a_tailored_resume_can_become_the_main_one(ready):
    doc = ready.ok("start_application", company="Acme")["run_id"]
    ready.ok("send_message", doc=doc, text="change June 2025 to May 2025")
    ready.ok("make_main", doc=doc)
    base = ready.ok("workspace", doc="base")
    assert base["versions"][0]["label"] == "Taken from Acme"
    assert ready.ok("source", doc="base") == ready.ok("source", doc=doc)


def test_an_edit_from_a_connected_chat_is_all_or_nothing(ready, monkeypatch):
    out = ready.backend.edit_document("base", [{"find": "Budget Bot", "replace": "Money Bot"}], "Rename it")
    assert out["pages"] == 1 and len(out["changes"]) == 1
    from app.backend import AppError

    with pytest.raises(AppError, match="Nothing was changed"):
        ready.backend.edit_document("base", [{"find": "Money Bot", "replace": "X"}, {"find": "nope", "replace": "Y"}], "x")
    assert "Money Bot" in ready.ok("source", doc="base")


# -- exporting -------------------------------------------------------------------------


def test_export_names_the_file_and_never_replaces_one(ready, tmp_path):
    folder = tmp_path / "out"
    folder.mkdir()
    doc = ready.ok("start_application", company="Acme")["run_id"]
    first = ready.ok("export_pdf", doc=doc, dir=str(folder))
    second = ready.ok("export_pdf", doc=doc, dir=str(folder))
    assert "Acme" in first["name"] and first["name"] != second["name"]
    assert sorted(p.name for p in folder.iterdir()) == sorted([first["name"], second["name"]])
    assert ready.ok("export_pdf", doc="base", dir=str(folder))["pages"] == 1
    assert ready.err("export_pdf", doc=doc, dir=str(tmp_path / "missing"))["kind"] == "io"


# -- applications ------------------------------------------------------------------------


def test_marking_applied_sets_the_date_and_a_follow_up(ready):
    app = ready.ok("save_listing", company="Acme", role="Intern", url="https://acme.example/1")
    assert app["status"] == "saved"
    again = ready.ok("save_listing", company="Acme", role="Intern", url="https://acme.example/1")
    assert again["id"] == app["id"], "the same link is saved once"
    applied = ready.ok("mark_applied", company="Acme", role="Intern", url="https://acme.example/1")
    assert applied["id"] == app["id"] and applied["status"] == "applied" and applied["date"] == date.today().isoformat()
    assert applied["follow_up"] == (date.today() + timedelta(days=10)).isoformat()
    kept = ready.ok("update_application", application={**applied, "follow_up": "2030-01-01", "status": "interview"})
    assert kept["follow_up"] == "2030-01-01"
    assert ready.ok("update_application", application={**kept, "status": "rejected"})["follow_up"] == ""


def test_opening_a_saved_job_makes_its_resume(ready):
    app = ready.ok("add_application", company="Acme", role="", date="2026-12-01", status="saved")
    opened = ready.ok("open_application", appId=app["id"])
    assert opened["id"] == app["id"] and opened["run_id"] and opened["status"] == "tailored"
    assert ready.ok("open_application", appId=app["id"])["run_id"] == opened["run_id"], "it's made once"
    assert ready.err("open_application", appId=999)["kind"] == "not_found"


def test_deleting_an_application_deletes_its_resume(ready):
    app = ready.ok("start_application", company="Acme", posting=POSTING)
    ready.ok("delete_application", appId=app["id"])
    assert ready.ok("list_applications") == [] and ready.err("workspace", doc=app["run_id"])["kind"] == "no_document"


# -- About me ----------------------------------------------------------------------------


def test_notes_are_versioned_and_come_with_the_prompt(ready):
    about = ready.ok("about")
    assert about["text"] == "" and "everything you know about me" in about["bring_over"] and about["versions"] == []
    ready.ok("save_about", text="one")
    about = ready.ok("save_about", text="two", label="Brought over from another chat")
    assert about["versions"][0]["label"] == "Brought over from another chat" and about["can_undo"]
    ready.ok("add_to_about", lines=["Two trail guides use TrailMap"])
    assert "- Two trail guides use TrailMap" in ready.ok("about")["text"]
    ready.ok("undo", doc="about")
    assert ready.ok("about")["text"] == "two"


def test_facts_saved_by_an_earlier_version_are_brought_along(h):
    h.backend.data_dir.mkdir(parents=True)
    (h.backend.data_dir / "facts.json").write_text(json.dumps({"facts": [{"id": "f1", "text": "TrailMap has 140 users"}]}))
    assert "- TrailMap has 140 users" in h.ok("about")["text"]
    assert h.ok("app_info")["has_about"] is True


# -- with the real LaTeX ------------------------------------------------------------------


@pytest.mark.tectonic
def test_a_real_page_from_a_real_edit(h, tmp_path):
    if find_tectonic() is None:
        if os.environ.get("TAILOR_REQUIRE_TECTONIC") == "1":
            pytest.fail("TAILOR_REQUIRE_TECTONIC=1 but Tectonic was not found")
        pytest.skip("Tectonic not found")
    h.ok("import_base_resume", path=str(SAMPLE))
    h.ok("set_setting", key="provider", value="demo")
    doc = h.ok("start_application", posting=POSTING, company="Acme")["run_id"]
    view = h.ok("send_message", doc=doc, text="change June 2025 to May 2025")
    assert view["messages"][-1]["detail"]["pages"] == 1 and view["messages"][-1]["detail"]["problem"] is None
    page = h.ok("page_pdf", doc=doc)
    assert page["pages"] == 1 and base64.b64decode(page["pdf"]).startswith(b"%PDF")
    broken = h.ok("source", doc=doc).replace("Budget Bot", "\\nosuchcommand", 1)
    h.ok("save_source", doc=doc, text=broken)
    broken = h.ok("page_pdf", doc=doc)
    assert broken["error"] == "Undefined control sequence" and broken["error_line"] > 1
    assert h.err("export_pdf", doc=doc, dir=str(tmp_path))["kind"] == "tectonic_failed"
