"""Tests for SQLite storage."""

import sqlite3
import threading

import pytest

from app.core.db import MIGRATIONS, SCHEMA_VERSION, Db, DbError, Posting, StepLog


@pytest.fixture
def db():
    d = Db(":memory:")
    yield d
    d.close()


def test_migrates_once_and_keeps_data(tmp_path):
    path = tmp_path / "private" / "t.db"
    d = Db(path)
    assert d.schema_version() == SCHEMA_VERSION
    d.add_posting(Posting(id="r1", company="Acme", text="posting"), "\\documentclass{x}")
    d.close()
    d = Db(path)
    assert d.schema_version() == SCHEMA_VERSION
    assert d.posting("r1").text == "posting" and d.earlier_run("r1")[0] == "\\documentclass{x}"
    d.close()


def test_a_database_from_the_last_release_is_upgraded(tmp_path):
    """Version 1.0.0 wrote schema 3. Its runs, applications and links all have to be there afterwards."""
    path = tmp_path / "tailor.db"
    conn = sqlite3.connect(path)
    for sql in MIGRATIONS[:3]:
        conn.executescript(sql)
    conn.execute("PRAGMA user_version = 3")
    for run_id, company in (("tracked", "Acme"), ("untracked", "Beta")):
        conn.execute(
            "INSERT INTO runs (id, created_at, company, role, provider, model, posting_text, base_tex) "
            "VALUES (?, '2026-11-02T10:00:00', ?, 'Intern', 'demo', 'demo', 'the posting', 'base')", (run_id, company))
    conn.execute(
        "INSERT INTO applications (run_id, company, role, date, status, notes, url, updated_at) "
        "VALUES ('tracked', 'Acme', 'Intern', '2026-11-03', 'interview', 'call Sam', 'https://acme.example/1', '2026-11-03')")
    conn.commit()
    conn.close()

    db = Db(path)
    apps = {a.company: a for a in db.list_applications()}
    assert (apps["Acme"].status, apps["Acme"].notes, apps["Acme"].url) == ("interview", "call Sam", "https://acme.example/1")
    assert (apps["Beta"].run_id, apps["Beta"].status, apps["Beta"].date) == ("untracked", "tailored", "2026-11-02")
    assert db.posting("untracked").text == "the posting"
    db.add_application(None, "Gamma", "", "2026-12-01", "saved")
    db.close()


def test_versions_form_a_chain_with_a_current_one(db):
    first = db.add_version("d", "one", "start", "First")
    second = db.add_version("d", "two", "chat", "Second", pages=1)
    assert db.head("d") == second
    assert db.version(second)[0].parent == first and db.version(second)[1] == "two"
    db.set_head("d", first)
    third = db.add_version("d", "three", "edit", "Third")
    assert db.version(third)[0].parent == first, "a new version follows the current one, not the newest"
    assert [v.label for v in db.list_versions("d")] == ["Third", "Second", "First"]
    assert db.head("other") is None and db.version(999) is None


def test_messages_keep_their_details(db):
    db.add_message("d", "user", "hi")
    db.add_message("d", "assistant", "hello", 4, '{"flags": ["x"]}')
    user, reply = db.list_messages("d")
    assert (user.role, user.text, user.version_id) == ("user", "hi", None)
    assert reply.version_id == 4 and reply.detail == {"flags": ["x"]}
    db.delete_message(user.id)
    assert len(db.list_messages("d")) == 1
    db.clear_messages("d")
    assert db.list_messages("d") == []


def test_applications_check_their_status(db):
    app_id = db.add_application(None, "Acme", "SWE", "2026-11-13", "tailored")
    with pytest.raises(DbError):
        db.add_application(None, "Acme", "SWE", "2026-11-13", "ghosted")
    a = db.application(app_id)
    db.update_application(a.model_copy(update={"status": "interview", "follow_up": "2026-12-01"}))
    assert (db.application(app_id).status, db.application(app_id).follow_up) == ("interview", "2026-12-01")
    with pytest.raises(DbError):
        db.update_application(a.model_copy(update={"status": "bogus"}))
    db.delete_application(app_id)
    assert db.list_applications() == []


def test_deleting_a_posting_deletes_everything_about_it(db):
    db.add_posting(Posting(id="r1", company="Acme"), "base")
    app_id = db.add_application("r1", "Acme", "", "2026-11-13", "tailored")
    db.add_version("r1", "text", "start", "")
    db.add_message("r1", "user", "hi")
    db.delete_posting("r1")
    assert db.posting("r1") is None and db.list_versions("r1") == [] and db.list_messages("r1") == []
    assert db.head("r1") is None
    assert db.application(app_id).run_id is None, "the application itself is deleted separately"


def test_spending_is_summed_from_a_day(db):
    db.log_step(StepLog(run_id="r1", step="chat", provider="claude_api", model="m", duration_ms=1, cost_usd=0.02, ok=True))
    db.log_step(StepLog(run_id="r1", step="chat", provider="claude_api", model="m", duration_ms=1, cost_usd=0.03, ok=True))
    assert db.spent_since("2000-01-01") == pytest.approx(0.05)
    assert db.spent_since("2999-01-01") == 0


def test_settings_are_replaced(db):
    assert db.get_setting("provider") is None
    db.set_setting("provider", "claude_api")
    db.set_setting("provider", "gemini")
    assert db.get_setting("provider") == "gemini"


def test_another_process_changes_the_stamp(tmp_path):
    mine, theirs = Db(tmp_path / "t.db"), Db(tmp_path / "t.db")
    before = mine.stamp()
    mine.set_setting("theme", "light")
    assert mine.stamp() == before, "the window's own writes don't count"
    theirs.add_version("d", "x", "claude", "From a chat")
    assert mine.stamp() != before
    assert mine.head("d") is not None
    mine.close()
    theirs.close()


def test_many_threads_can_write(db):
    def write(n):
        for i in range(20):
            db.set_setting(f"k{n}", str(i))

    threads = [threading.Thread(target=write, args=(n,)) for n in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert all(db.get_setting(f"k{n}") == "19" for n in range(8))
