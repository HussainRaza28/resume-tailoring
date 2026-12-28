"""Tests for the data folder and for replacing the main resume."""

import json
from pathlib import Path

import pytest

from app.backend import Backend
from app.bridge import Bridge
from app.core.db import Db
from app.core.secrets import MemoryStore
from app.paths import default_data_dir

FIXTURES = Path(__file__).parent / "fixtures"
SAMPLE = FIXTURES / "sample_resume.tex"
POSTING = (FIXTURES / "sample_posting.txt").read_text(encoding="utf-8")


def make(tmp_path, location=True):
    data_dir = tmp_path / "data"
    backend = Backend(data_dir, Db(data_dir / "tailor.db"), MemoryStore(),
                      location=tmp_path / "support" / "location.json" if location else None)
    return backend, Bridge(backend)


def ok(bridge, command, **args):
    reply = bridge.call(command, args)
    assert "ok" in reply, reply
    return reply["ok"]


def err(bridge, command, **args):
    reply = bridge.call(command, args)
    assert "error" in reply, reply
    return reply["error"]


@pytest.fixture(autouse=True)
def no_env_override(monkeypatch):
    monkeypatch.delenv("TAILOR_DATA_DIR", raising=False)


def test_replacing_the_main_resume_leaves_applications_alone(tmp_path):
    _, bridge = make(tmp_path)
    ok(bridge, "import_base_resume", path=str(SAMPLE))
    app = ok(bridge, "start_application", posting=POSTING)
    replacement = tmp_path / "new.tex"
    replacement.write_text(SAMPLE.read_text(encoding="utf-8").replace("Budget Bot", "Money Bot"), encoding="utf-8")
    ok(bridge, "import_base_resume", path=str(replacement))
    assert "Budget Bot" in ok(bridge, "source", doc=app["run_id"])
    later = ok(bridge, "start_application", posting=POSTING)
    assert "Money Bot" in ok(bridge, "source", doc=later["run_id"])


def test_moving_data_to_an_empty_folder_copies_it(tmp_path):
    backend, bridge = make(tmp_path)
    ok(bridge, "import_base_resume", path=str(SAMPLE))
    ok(bridge, "save_about", text="TrailMap has 140 users")
    ok(bridge, "set_setting", key="theme", value="light")
    target = tmp_path / "Dropbox Folder"
    target.mkdir()
    info = ok(bridge, "change_data_dir", path=str(target))
    assert info["data_dir"] == str(target) and info["has_resume"]
    assert ok(bridge, "about")["text"] == "TrailMap has 140 users"
    assert {"key": "theme", "value": "light"} in ok(bridge, "get_settings")
    assert (tmp_path / "data" / "about_me.md").exists(), "the old copy is left in place"
    recorded = tmp_path / "support" / "location.json"
    assert json.loads(recorded.read_text())["data_dir"] == str(target)
    assert default_data_dir(recorded) == target, "the choice is used on the next start"


def test_a_busy_folder_gets_a_tailor_folder_inside(tmp_path):
    _, bridge = make(tmp_path)
    ok(bridge, "save_about", text="A fact")
    documents = tmp_path / "Documents"
    documents.mkdir()
    (documents / "taxes.pdf").write_text("not ours")
    info = ok(bridge, "change_data_dir", path=str(documents))
    assert info["data_dir"] == str(documents / "Tailor")
    assert (documents / "taxes.pdf").read_text() == "not ours"


def test_a_folder_with_tailor_data_is_used_as_it_is(tmp_path):
    other_backend, other_bridge = make(tmp_path / "other")
    ok(other_bridge, "save_about", text="From the other folder")
    other_backend.db.close()
    _, bridge = make(tmp_path)
    ok(bridge, "save_about", text="From this folder")
    ok(bridge, "change_data_dir", path=str(tmp_path / "other" / "data"))
    assert ok(bridge, "about")["text"] == "From the other folder"


def test_data_folder_rules(tmp_path, monkeypatch):
    _, bridge = make(tmp_path)
    assert err(bridge, "change_data_dir", path=str(tmp_path / "missing"))["kind"] == "invalid"
    monkeypatch.setenv("TAILOR_DATA_DIR", str(tmp_path / "dev"))
    assert err(bridge, "change_data_dir", path=str(tmp_path))["kind"] == "invalid"
    assert default_data_dir(tmp_path / "support" / "location.json") == tmp_path / "dev"
    _, no_location = make(tmp_path / "x", location=False)
    monkeypatch.delenv("TAILOR_DATA_DIR")
    assert err(no_location, "change_data_dir", path=str(tmp_path))["kind"] == "invalid"


def test_unreadable_location_file_falls_back_to_the_default(tmp_path):
    bad = tmp_path / "location.json"
    bad.write_text("{not json")
    assert default_data_dir(bad).name == "private"
