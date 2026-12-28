"""Every document Tailor keeps, with every version it has ever had.

There are three kinds, named by a short id:

- ``base``: the main resume. The current text is also kept as
  ``base_resume.tex`` in the data folder.
- ``about``: the About me notes, kept as ``about_me.md``.
- anything else is an application's id, and the document is its resume.

Saving never replaces anything. It adds a version and moves the "current"
mark to it. Undo moves the mark back, and a version can be brought back at
any time, so no edit can lose work.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from app.core.db import Db, VersionInfo
from app.core.tex import AddBullet, Remove, SetText, TexDoc, TexError, read_tex

BASE = "base"
ABOUT = "about"
_FILES = {BASE: "base_resume.tex", ABOUT: "about_me.md"}


class NoDocument(Exception):
    """The document hasn't been made yet. ``doc`` says which."""

    def __init__(self, doc: str) -> None:
        super().__init__("Choose your resume's .tex file first." if doc == BASE else "That document doesn't exist.")
        self.doc = doc


def write_file(path: Path, text: str) -> None:
    """Write next to the file, then swap it in, so quitting halfway leaves the old one whole."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="")
    os.replace(tmp, path)


class Documents:
    def __init__(self, db: Db, data_dir: Path) -> None:
        self.db = db
        self.data_dir = Path(data_dir)

    def _path(self, doc: str) -> Path | None:
        name = _FILES.get(doc)
        return self.data_dir / name if name else None

    def exists(self, doc: str) -> bool:
        path = self._path(doc)
        if path is not None:
            return path.is_file() or self.db.head(doc) is not None
        return self.db.posting(doc) is not None

    def text(self, doc: str) -> str:
        """The current text. A file changed outside Tailor is taken in as a new version first."""
        path = self._path(doc)
        head = self.db.head(doc)
        if path is not None:
            on_disk = read_tex(path) if path.is_file() else None
            if head is None:
                if on_disk is None:
                    if doc == ABOUT:
                        return ""
                    raise NoDocument(doc)
                self.db.add_version(doc, on_disk, "start", "First version")
                return on_disk
            current = self.db.version(head)[1]
            if on_disk is None:
                write_file(path, current)
            elif on_disk != current:
                self.db.add_version(doc, on_disk, "file", "Changed outside Tailor")
                return on_disk
            return current
        if head is None:
            return self._first_version(doc)
        return self.db.version(head)[1]

    def _first_version(self, doc: str) -> str:
        """An application's first version: the main resume it started from.

        One made before versions existed also gets the resume it had tailored.
        """
        if self.db.posting(doc) is None:
            raise NoDocument(doc)
        base, tailored, state = self.db.earlier_run(doc)
        text = base or self.text(BASE)
        self.db.add_version(doc, text, "start", "Your main resume")
        earlier = tailored or tailored_before(text, state)
        if earlier and earlier != text:
            self.db.add_version(doc, earlier, "start", "Tailored in an earlier version of the app")
            return earlier
        return text

    def save(self, doc: str, text: str, source: str, label: str, pages: int | None = None) -> int | None:
        """Save a new version. None when nothing changed.

        A file with Windows line endings keeps them, whatever the edit came from:
        an editor or a model answers with plain ones.
        """
        try:
            current = self.text(doc)
            if "\r\n" in current and source != "file":
                text = text.replace("\r\n", "\n").replace("\n", "\r\n")
            if current == text:
                return None
        except NoDocument:
            if doc not in _FILES:
                raise
        version = self.db.add_version(doc, text, source, label, pages)
        path = self._path(doc)
        if path is not None:
            write_file(path, text)
        return version

    def versions(self, doc: str) -> list[VersionInfo]:
        try:
            self.text(doc)
        except NoDocument:
            return []
        return self.db.list_versions(doc)

    def head(self, doc: str) -> int | None:
        return self.db.head(doc)

    def _move(self, doc: str, version_id: int) -> None:
        self.db.set_head(doc, version_id)
        path = self._path(doc)
        if path is not None:
            write_file(path, self.db.version(version_id)[1])

    def undo(self, doc: str) -> bool:
        """Back to the version before the current one. False when there isn't one."""
        self.text(doc)
        info = self.db.version(self.db.head(doc))[0]
        if info.parent is None:
            return False
        self._move(doc, info.parent)
        return True

    def redo(self, doc: str) -> bool:
        """Forward again after an undo, to the latest version made from this one."""
        self.text(doc)
        head = self.db.head(doc)
        later = next((v for v in self.db.list_versions(doc) if v.parent == head), None)
        if later is None:
            return False
        self._move(doc, later.id)
        return True

    def can_undo_redo(self, doc: str) -> tuple[bool, bool]:
        head = self.db.head(doc)
        versions = self.db.list_versions(doc)
        current = next((v for v in versions if v.id == head), None)
        return bool(current and current.parent is not None), any(v.parent == head for v in versions)

    def restore(self, doc: str, version_id: int) -> None:
        """Bring an old version back, as a new version on top."""
        found = self.db.version(version_id)
        if found is None or found[0].doc != doc:
            raise NoDocument(doc)
        info, text = found
        self.save(doc, text, "restore", f"Went back to: {info.label or 'an earlier version'}", info.pages)

    def before(self, version_id: int) -> str:
        """The text a version was made from, for showing what it changed."""
        found = self.db.version(version_id)
        if found is None or found[0].parent is None:
            return ""
        return self.db.version(found[0].parent)[1]


def tailored_before(base: str, state_json: str) -> str | None:
    """The resume an earlier version of the app had tailored but not exported.

    Those versions kept accepted lines by id instead of the finished source.
    """
    try:
        state = json.loads(state_json)
        decisions = state.get("decisions") or {}
        accepted = [r for r in state.get("rewrites") or []
                    if (decisions.get(r["bullet_id"]) or {}).get("state") == "accepted"]
        removed = set(state.get("removed") or [])
        if not accepted and not removed:
            return None
        doc = TexDoc.parse(base)
        edits: list = [Remove(slot=b) for b in removed if doc.slot(b)]
        for r in accepted:
            slot = r["bullet_id"]
            if slot.startswith("new:"):
                after = slot.split(":")[1]
                if doc.slot(after) and r.get("new_text"):
                    edits.append(AddBullet(slot=after, text=r["new_text"]))
            elif doc.slot(slot) and slot not in removed:
                edits.append(SetText(slot=slot, text=r["new_text"]))
        return doc.apply(edits)
    except (TexError, KeyError, TypeError, ValueError):
        return None
