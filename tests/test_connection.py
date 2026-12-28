"""The connection to a chat app: its settings file, and the server that chat talks to."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from app.core import claude_desktop
from app.core import compile as compiler
from app.core.compile import CompileFailed
from app.mcp_server import PROTOCOLS, Server, Tools
from tests.test_bridge import POSTING, SAMPLE, Harness, h, ready  # noqa: F401  (fixtures)

ROOT = Path(__file__).parent.parent


# -- the settings file ------------------------------------------------------------------


@pytest.fixture
def folder(tmp_path, monkeypatch):
    path = tmp_path / "Claude"
    path.mkdir()
    monkeypatch.setattr(claude_desktop, "config_dirs", lambda: [path])
    return path


def test_connecting_keeps_everything_else_in_the_file(folder):
    before = {"mcpServers": {"other": {"command": "x"}}, "theme": "dark"}
    config = folder / claude_desktop.CONFIG
    config.write_text(json.dumps(before))
    assert claude_desktop.status() == {"installed": True, "connected": False, "outdated": False, "path": str(config)}
    assert claude_desktop.connect()["connected"] is True
    saved = json.loads(config.read_text())
    assert saved["theme"] == "dark" and saved["mcpServers"]["other"] == {"command": "x"}
    assert saved["mcpServers"]["tailor"]["args"][-1] == "--mcp"
    assert json.loads((folder / "claude_desktop_config.json.before-tailor").read_text()) == before
    claude_desktop.disconnect()
    assert json.loads(config.read_text()) == before


def test_a_new_file_is_made_when_there_is_none(folder):
    assert claude_desktop.connect()["connected"] is True
    assert list(json.loads((folder / claude_desktop.CONFIG).read_text())) == ["mcpServers"]


def test_a_moved_app_is_noticed(folder):
    claude_desktop.connect()
    config = folder / claude_desktop.CONFIG
    config.write_text(config.read_text().replace(json.dumps(sys.executable), '"/old/Tailor"'))
    assert claude_desktop.status()["outdated"] is True
    claude_desktop.connect()
    assert claude_desktop.status()["outdated"] is False


def test_a_broken_file_is_left_alone(folder):
    config = folder / claude_desktop.CONFIG
    config.write_text("{ oops")
    with pytest.raises(claude_desktop.ConnectError, match="left alone"):
        claude_desktop.connect()
    assert config.read_text() == "{ oops"


def test_no_chat_app_and_an_app_run_from_the_disk_image(monkeypatch, tmp_path, ready):  # noqa: F811
    monkeypatch.setattr(claude_desktop, "config_dirs", lambda: [tmp_path / "nope"])
    assert "wasn't found" in ready.err("connect_claude_desktop")["message"]
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(sys, "executable", "/Volumes/Tailor/Tailor.app/Contents/MacOS/Tailor")
    with pytest.raises(claude_desktop.ConnectError, match="Applications"):
        claude_desktop.connect()


# -- the server ----------------------------------------------------------------------------


@pytest.fixture
def ask(ready):  # noqa: F811
    """Call a tool the way the chat does. Returns (text, failed)."""
    server = Server(Tools(ready.backend))

    def call(name, **arguments):
        reply = server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}})
        result = reply["result"]
        return result["content"][0]["text"], result["isError"]

    call.server = server
    return call


def test_handshake_and_listing(ask):
    hello = ask.server.handle({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": PROTOCOLS[1]}})
    assert hello["result"]["protocolVersion"] == PROTOCOLS[1] and "tools" in hello["result"]["capabilities"]
    newer = ask.server.handle({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2099-01-01"}})
    assert newer["result"]["protocolVersion"] == PROTOCOLS[0]
    assert ask.server.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None
    tools = ask.server.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})["result"]["tools"]
    for tool in tools:
        assert set(tool["inputSchema"]["required"]) <= set(tool["inputSchema"]["properties"]), tool["name"]
        assert tool["description"] and "readOnlyHint" in tool["annotations"]
    assert ask.server.handle({"jsonrpc": "2.0", "id": 3, "method": "resources/list"})["error"]["code"] == -32601


def test_tailoring_from_a_chat(ask, ready):  # noqa: F811
    text, failed = ask("start_application", company="Acme", role="Intern", posting=POSTING)
    assert not failed and "Acme" in text
    source, _ = ask("get_resume", application="acme")
    assert "\\resumeItem" in source and POSTING.strip()[:30] in source and source.startswith("Pages: 1")
    text, failed = ask("edit_resume", application="Acme", edits=[{"find": "Budget Bot", "replace": "Money Bot"}], summary="Rename the bot")
    assert not failed and text == "Saved. 1 line(s) changed. It is 1 page."
    doc = ready.ok("list_applications")[0]["run_id"]
    newest = ready.ok("workspace", doc=doc)["versions"][0]
    assert (newest["source"], newest["label"]) == ("claude", "Rename the bot")
    assert "Budget Bot" in ready.ok("source", doc="base")
    assert ask("undo", application="Acme")[0] == "Went back one version."
    assert "Budget Bot" in ready.ok("source", doc=doc)


def test_mistakes_come_back_as_text_it_can_act_on(ask, ready, monkeypatch):  # noqa: F811
    before = ready.ok("source", doc="base")
    text, failed = ask("edit_resume", edits=[{"find": "nope", "replace": "x"}], summary="x")
    assert failed and "Nothing was changed" in text and "isn't in the source" in text
    text, failed = ask("get_resume", application="Nobody")
    assert failed and "list_applications" in text
    text, failed = ask("edit_resume", summary="x")
    assert failed and "Missing: ['edits']" in text
    text, failed = ask("write_resume", latex="hello", summary="x")
    assert failed and "whole LaTeX document" in text

    def refuse(_tex, _t):
        raise CompileFailed("! Undefined control sequence.", "log")

    monkeypatch.setattr(compiler, "compile_tex", refuse)
    text, failed = ask("edit_resume", edits=[{"find": "Budget Bot", "replace": "\\oops"}], summary="x")
    assert failed and "Undefined control sequence" in text
    assert ready.ok("source", doc="base") == before


def test_two_applications_at_one_company_ask_for_the_number(ask):
    ask("start_application", company="Acme", role="Intern")
    ask("start_application", company="Acme", role="New grad")
    text, failed = ask("get_resume", application="Acme")
    assert failed and "Intern" in text and "New grad" in text
    number = next(line.split()[0].lstrip("#") for line in text.splitlines() if "New grad" in line)
    assert not ask("set_status", application=number, status="drafting")[1]


def test_notes_status_jobs_and_export(ask, ready, tmp_path):  # noqa: F811
    assert "empty" in ask("get_about_me")[0]
    assert ask("add_about_me", notes=["TrailMap has 200 users"])[0] == "Saved to their notes."
    assert ask("add_about_me", notes=["TrailMap has 200 users"])[0] == "Their notes already say that."
    assert "200 users" in ask("get_about_me")[0]
    ask("save_job", company="Newco", role="Intern", url="https://newco.example/1")
    assert "applied" in ask("set_status", application="Newco", status="applied")[0]
    assert "follow up" in ask("list_applications")[0]
    assert "No listings" in ask("find_jobs", words="python")[0]
    ready.ok("set_setting", key="export_dir", value=str(tmp_path))
    text, failed = ask("export_pdf")
    assert not failed and Path(text.removeprefix("Saved ").rsplit(" (", 1)[0]).is_file()


def test_the_app_answers_over_its_pipes(tmp_path):
    """Started the way a chat app starts it: a separate process, one JSON message per line."""
    data = tmp_path / "private"
    data.mkdir()
    (data / "base_resume.tex").write_bytes(SAMPLE.read_bytes())
    messages = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": PROTOCOLS[0]}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "start_application", "arguments": {"company": "Café Ünïcode"}}},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_applications", "arguments": {}}},
    ]
    done = subprocess.run(
        [sys.executable, "-m", "app.main", "--mcp"], cwd=tmp_path, timeout=60, capture_output=True,
        input="".join(json.dumps(m, ensure_ascii=False) + "\n" for m in messages).encode(),
        env={**os.environ, "PYTHONPATH": str(ROOT), "TAILOR_DATA_DIR": str(data)},
    )
    replies = [json.loads(line) for line in done.stdout.decode().splitlines()]
    assert [r["id"] for r in replies] == [1, 2, 3], done.stderr.decode()
    assert "Café Ünïcode" in replies[2]["result"]["content"][0]["text"]
    assert done.returncode == 0
