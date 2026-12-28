"""SQLite storage, with plain SQL through the standard ``sqlite3`` module.

Tables: applications, the posting behind each one, every saved version of every
document, the chat messages, a log of model calls and non-secret settings. The
database file lives in the private data folder and is never committed.

The interface calls the backend from several threads at once, so one
connection is shared and every statement runs under a lock. A chat connected
through ``app/mcp_server.py`` is a second process on the same file, so nothing
is cached between calls.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from pydantic import BaseModel

SCHEMA_VERSION = 4

# Each migration runs once, in order; PRAGMA user_version records how far a file has got.
MIGRATIONS = [
    """
    CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'app',
        company TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT '',
        posting_hash TEXT NOT NULL DEFAULT '',
        posting_text TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        pasted_at_ms INTEGER,
        finished_at_ms INTEGER,
        exported_at_ms INTEGER,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        score_before INTEGER,
        score_after INTEGER,
        coverage_before REAL,
        coverage_after REAL,
        blocked_claims INTEGER NOT NULL DEFAULT 0,
        style_violations INTEGER NOT NULL DEFAULT 0,
        pages INTEGER,
        error_kind TEXT,
        state_json TEXT NOT NULL DEFAULT '{}',
        tailored_tex TEXT
    );
    CREATE INDEX runs_created ON runs(created_at);

    CREATE TABLE applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
        company TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'tailored'
            CHECK (status IN ('tailored','applied','interview','offer','rejected')),
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
    );

    CREATE TABLE step_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        step TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        started_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        ok INTEGER NOT NULL,
        error_kind TEXT
    );
    CREATE INDEX step_logs_run ON step_logs(run_id);

    CREATE TABLE grounding_blocks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        bullet_id TEXT NOT NULL,
        claim TEXT NOT NULL,
        claim_kind TEXT NOT NULL,
        created_at TEXT NOT NULL
    );

    CREATE TABLE manual_baseline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    """,
    # 2: each run keeps the base resume it started from, so replacing the base
    # resume later can't break an earlier run (its bullet ids point into this copy).
    """
    ALTER TABLE runs ADD COLUMN base_tex TEXT;
    """,
    # 3: an application can keep the link to its posting, for roles marked
    # applied from the Jobs screen.
    """
    ALTER TABLE applications ADD COLUMN url TEXT NOT NULL DEFAULT '';
    """,
    # 4: every version of every document, the chat, and saved links. An
    # application can now start as "saved", before there's a resume for it, so
    # the status check is rebuilt. Each earlier run gets an application.
    """
    CREATE TABLE versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc TEXT NOT NULL,
        parent INTEGER,
        created_at TEXT NOT NULL,
        source TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        pages INTEGER
    );
    CREATE INDEX versions_doc ON versions(doc, id);
    CREATE TABLE heads (
        doc TEXT PRIMARY KEY,
        version_id INTEGER NOT NULL
    );
    CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc TEXT NOT NULL,
        created_at TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        version_id INTEGER,
        detail TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX messages_doc ON messages(doc, id);

    CREATE TABLE applications_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
        company TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'tailored'
            CHECK (status IN ('saved','tailored','applied','interview','offer','rejected')),
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        follow_up TEXT NOT NULL DEFAULT '',
        -- The posting's text, for a saved job that has no resume yet.
        posting TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO applications_new (id, run_id, company, role, date, status, notes, updated_at, url)
        SELECT id, run_id, company, role, date, status, notes, updated_at, url FROM applications;
    DROP TABLE applications;
    ALTER TABLE applications_new RENAME TO applications;
    INSERT INTO applications (run_id, company, role, date, status, updated_at)
        SELECT id, company, role, substr(created_at, 1, 10), 'tailored', created_at FROM runs
        WHERE id NOT IN (SELECT run_id FROM applications WHERE run_id IS NOT NULL);
    """,
]

# Kept as "tailored" in the file since the first version; the interface calls it "Drafting".
APP_STATUSES = ("saved", "tailored", "applied", "interview", "offer", "rejected")


class DbError(Exception):
    pass


class Posting(BaseModel):
    """The posting behind an application, and the resume it started from."""

    id: str
    created_at: str = ""
    company: str = ""
    role: str = ""
    text: str = ""


class VersionInfo(BaseModel):
    id: int
    doc: str
    parent: int | None = None
    created_at: str
    # Who made it: start, chat, edit, source, restore, claude (a connected chat) or file.
    source: str
    label: str = ""
    pages: int | None = None


class Message(BaseModel):
    id: int
    created_at: str
    role: str  # "user" or "assistant"
    text: str
    # The version this reply made, when it changed the document.
    version_id: int | None = None
    # What happened: changes, flags, notes kept, a problem. See chat.py.
    detail: dict = {}


class Application(BaseModel):
    id: int
    run_id: str | None
    company: str
    role: str
    date: str
    status: str
    notes: str
    url: str = ""
    # When to follow up, YYYY-MM-DD, or empty.
    follow_up: str = ""
    updated_at: str = ""


class StepLog(BaseModel):
    run_id: str
    step: str
    provider: str
    model: str
    duration_ms: int
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    cost_usd: float = 0.0
    ok: bool
    error_kind: str | None = None


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Db:
    def __init__(self, path: Path | str) -> None:
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        # check_same_thread=False because calls arrive on several threads; the
        # lock below makes sure only one statement runs at a time.
        self.conn = sqlite3.connect(str(path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        with self.lock:
            self.conn.execute("PRAGMA journal_mode=WAL")
            # Wait for the other process (a connected chat) instead of failing.
            self.conn.execute("PRAGMA busy_timeout=10000")
            self.conn.execute("PRAGMA foreign_keys=ON")
            self._migrate()

    def _migrate(self) -> None:
        version = self.conn.execute("PRAGMA user_version").fetchone()[0]
        for number, sql in enumerate(MIGRATIONS, start=1):
            if version < number:
                self.conn.executescript(sql)
                self.conn.execute(f"PRAGMA user_version = {number}")
        self.conn.commit()

    def schema_version(self) -> int:
        with self.lock:
            return self.conn.execute("PRAGMA user_version").fetchone()[0]

    def _write(self, sql: str, params: tuple | dict = ()) -> int:
        """Run one change and commit it. Returns the new row id for inserts."""
        with self.lock:
            cur = self.conn.execute(sql, params)
            self.conn.commit()
            return cur.lastrowid

    def _rows(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        with self.lock:
            return self.conn.execute(sql, params).fetchall()

    def close(self) -> None:
        with self.lock:
            self.conn.close()

    def stamp(self) -> int:
        """Changes whenever another process writes to this file, so the window knows to refresh."""
        with self.lock:
            return self.conn.execute("PRAGMA data_version").fetchone()[0]

    # -- postings ------------------------------------------------------------

    def add_posting(self, posting: Posting, base_tex: str) -> None:
        self._write(
            """INSERT INTO runs (id, created_at, company, role, posting_text, provider, model, base_tex)
               VALUES (?, ?, ?, ?, ?, '', '', ?)""",
            (posting.id, posting.created_at or now(), posting.company, posting.role, posting.text, base_tex),
        )

    def posting(self, run_id: str) -> Posting | None:
        rows = self._rows("SELECT id, created_at, company, role, posting_text FROM runs WHERE id=?", (run_id,))
        if not rows:
            return None
        r = rows[0]
        return Posting(id=r[0], created_at=r[1], company=r[2], role=r[3], text=r[4])

    def update_posting(self, posting: Posting) -> None:
        self._write(
            "UPDATE runs SET company=?, role=?, posting_text=? WHERE id=?",
            (posting.company, posting.role, posting.text, posting.id),
        )

    def earlier_run(self, run_id: str) -> tuple[str | None, str | None, str]:
        """(the resume it started from, its tailored source, its state as JSON), for a run made before versions."""
        rows = self._rows("SELECT base_tex, tailored_tex, state_json FROM runs WHERE id=?", (run_id,))
        return (rows[0][0], rows[0][1], rows[0][2]) if rows else (None, None, "{}")

    def delete_posting(self, run_id: str) -> None:
        with self.lock:
            for table in ("step_logs", "grounding_blocks"):
                self.conn.execute(f"DELETE FROM {table} WHERE run_id=?", (run_id,))
            for table in ("versions", "heads", "messages"):
                self.conn.execute(f"DELETE FROM {table} WHERE doc=?", (run_id,))
            self.conn.execute("DELETE FROM runs WHERE id=?", (run_id,))
            self.conn.commit()

    # -- versions ------------------------------------------------------------

    _VERSION = "id, doc, parent, created_at, source, label, pages"

    def add_version(self, doc: str, text: str, source: str, label: str, pages: int | None = None) -> int:
        """Save a new version after the current one and make it current."""
        with self.lock:
            head = self.head(doc)
            cur = self.conn.execute(
                "INSERT INTO versions (doc, parent, created_at, source, label, text, pages) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (doc, head, now(), source, label, text, pages),
            )
            self.conn.execute(
                "INSERT INTO heads (doc, version_id) VALUES (?, ?) "
                "ON CONFLICT(doc) DO UPDATE SET version_id=excluded.version_id",
                (doc, cur.lastrowid),
            )
            self.conn.commit()
            return cur.lastrowid

    def head(self, doc: str) -> int | None:
        rows = self._rows("SELECT version_id FROM heads WHERE doc=?", (doc,))
        return rows[0][0] if rows else None

    def set_head(self, doc: str, version_id: int) -> None:
        self._write("UPDATE heads SET version_id=? WHERE doc=?", (version_id, doc))

    def set_pages(self, version_id: int, pages: int) -> None:
        self._write("UPDATE versions SET pages=? WHERE id=?", (pages, version_id))

    def version(self, version_id: int) -> tuple[VersionInfo, str] | None:
        rows = self._rows(f"SELECT {self._VERSION}, text FROM versions WHERE id=?", (version_id,))
        if not rows:
            return None
        row = dict(rows[0])
        text = row.pop("text")
        return VersionInfo(**row), text

    def list_versions(self, doc: str) -> list[VersionInfo]:
        """Newest first."""
        rows = self._rows(f"SELECT {self._VERSION} FROM versions WHERE doc=? ORDER BY id DESC", (doc,))
        return [VersionInfo(**dict(r)) for r in rows]

    # -- messages ------------------------------------------------------------

    def add_message(self, doc: str, role: str, text: str, version_id: int | None = None, detail: str = "{}") -> int:
        return self._write(
            "INSERT INTO messages (doc, created_at, role, text, version_id, detail) VALUES (?, ?, ?, ?, ?, ?)",
            (doc, now(), role, text, version_id, detail),
        )

    def list_messages(self, doc: str) -> list[Message]:
        rows = self._rows(
            "SELECT id, created_at, role, text, version_id, detail FROM messages WHERE doc=? ORDER BY id", (doc,)
        )
        return [Message(**{**dict(r), "detail": json.loads(r["detail"])}) for r in rows]

    def delete_message(self, message_id: int) -> None:
        self._write("DELETE FROM messages WHERE id=?", (message_id,))

    def clear_messages(self, doc: str) -> None:
        self._write("DELETE FROM messages WHERE doc=?", (doc,))

    # -- model calls ---------------------------------------------------------

    def log_step(self, log: StepLog) -> None:
        self._write(
            """INSERT INTO step_logs (run_id, step, provider, model, started_at, duration_ms, input_tokens,
                   output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, ok, error_kind)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                log.run_id, log.step, log.provider, log.model, now(), log.duration_ms, log.input_tokens,
                log.output_tokens, log.cache_read_tokens, log.cache_write_tokens, log.cost_usd, int(log.ok),
                log.error_kind,
            ),
        )

    def spent_since(self, day: str) -> float:
        """Dollars billed for model calls since a day (YYYY-MM-DD). Plans and local models cost nothing here."""
        rows = self._rows("SELECT COALESCE(SUM(cost_usd), 0) FROM step_logs WHERE started_at >= ?", (day,))
        return rows[0][0]

    # -- applications --------------------------------------------------------

    _APPLICATION = "id, run_id, company, role, date, status, notes, url, follow_up, updated_at"

    @staticmethod
    def _check_status(status: str) -> None:
        if status not in APP_STATUSES:
            raise DbError(f"status must be one of {', '.join(APP_STATUSES)}")

    def add_application(
        self, run_id: str | None, company: str, role: str, date: str, status: str, url: str = "", notes: str = ""
    ) -> int:
        self._check_status(status)
        return self._write(
            """INSERT INTO applications (run_id, company, role, date, status, url, notes, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (run_id, company, role, date, status, url, notes, now()),
        )

    def update_application(self, app: Application) -> None:
        self._check_status(app.status)
        self._write(
            """UPDATE applications SET run_id=?, company=?, role=?, date=?, status=?, notes=?, url=?, follow_up=?,
                   updated_at=? WHERE id=?""",
            (app.run_id, app.company, app.role, app.date, app.status, app.notes, app.url, app.follow_up, now(), app.id),
        )

    def delete_application(self, app_id: int) -> None:
        self._write("DELETE FROM applications WHERE id=?", (app_id,))

    def list_applications(self) -> list[Application]:
        rows = self._rows(
            f"SELECT {self._APPLICATION} FROM applications ORDER BY updated_at DESC, id DESC"
        )
        return [Application(**dict(r)) for r in rows]

    def saved_posting(self, app_id: int) -> str:
        rows = self._rows("SELECT posting FROM applications WHERE id=?", (app_id,))
        return rows[0][0] if rows else ""

    def save_posting(self, app_id: int, text: str) -> None:
        self._write("UPDATE applications SET posting=? WHERE id=?", (text, app_id))

    def touch_application(self, run_id: str) -> None:
        """Working on an application moves it to the top of the list."""
        self._write("UPDATE applications SET updated_at=? WHERE run_id=?", (now(), run_id))

    def application(self, app_id: int) -> Application | None:
        rows = self._rows(f"SELECT {self._APPLICATION} FROM applications WHERE id=?", (app_id,))
        return Application(**dict(rows[0])) if rows else None

    def application_for_run(self, run_id: str) -> Application | None:
        rows = self._rows(
            f"SELECT {self._APPLICATION} FROM applications WHERE run_id=?", (run_id,)
        )
        return Application(**dict(rows[0])) if rows else None

    # -- settings ------------------------------------------------------------

    def get_setting(self, key: str) -> str | None:
        rows = self._rows("SELECT value FROM settings WHERE key=?", (key,))
        return rows[0][0] if rows else None

    def set_setting(self, key: str, value: str) -> None:
        self._write(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
