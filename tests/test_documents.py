"""Version history: nothing that was ever saved can be lost."""

import json
from pathlib import Path

import pytest

from app.core.db import Db, Posting
from app.core.documents import ABOUT, BASE, Documents, NoDocument

SAMPLE = (Path(__file__).parent / "fixtures" / "sample_resume.tex").read_text(encoding="utf-8")


@pytest.fixture
def docs(tmp_path):
    db = Db(":memory:")
    yield Documents(db, tmp_path / "private")
    db.close()


def labels(docs, doc):
    return [v.label for v in docs.versions(doc)]


def test_nothing_there_yet(docs):
    assert docs.text(ABOUT) == "" and docs.versions(BASE) == []
    assert not docs.exists(BASE)
    with pytest.raises(NoDocument):
        docs.text(BASE)
    with pytest.raises(NoDocument):
        docs.save("no-such-application", "x", "edit", "")


def test_saving_writes_the_file_and_keeps_every_version(docs):
    docs.save(BASE, "one\r\n", "file", "Opened")
    docs.save(BASE, "two", "edit", "Edit")
    assert docs.save(BASE, "two", "edit", "Same again") is None, "saving the same text adds nothing"
    assert (docs.data_dir / "base_resume.tex").read_bytes() == b"two"
    assert labels(docs, BASE) == ["Edit", "Opened"]
    assert docs.db.version(docs.versions(BASE)[1].id)[1] == "one\r\n", "line endings are kept"


def test_undo_redo_and_restore(docs):
    for n in ("one", "two", "three"):
        docs.save(BASE, n, "edit", n)
    assert docs.undo(BASE) and docs.undo(BASE)
    assert docs.text(BASE) == "one" and not docs.undo(BASE)
    assert (docs.data_dir / "base_resume.tex").read_text() == "one"
    assert docs.redo(BASE) and docs.text(BASE) == "two"
    assert docs.can_undo_redo(BASE) == (True, True)
    docs.save(BASE, "other", "edit", "other")
    assert not docs.redo(BASE), "a new edit starts from here"
    three = next(v for v in docs.versions(BASE) if v.label == "three")
    docs.restore(BASE, three.id)
    assert docs.text(BASE) == "three", "the version that was undone past is still there"
    assert labels(docs, BASE)[0] == "Went back to: three"


def test_a_version_belongs_to_its_document(docs):
    docs.save(BASE, "one", "edit", "")
    version = docs.save(ABOUT, "notes", "edit", "")
    with pytest.raises(NoDocument):
        docs.restore(BASE, version)


def test_a_file_edited_outside_the_app_becomes_a_version(docs):
    docs.save(BASE, "one", "edit", "Edit")
    (docs.data_dir / "base_resume.tex").write_text("from another editor")
    assert docs.text(BASE) == "from another editor"
    assert labels(docs, BASE) == ["Changed outside Tailor", "Edit"]
    (docs.data_dir / "base_resume.tex").unlink()
    assert docs.text(BASE) == "from another editor", "a deleted file is written again"
    assert (docs.data_dir / "base_resume.tex").exists()


def test_an_application_starts_from_the_resume_it_was_made_with(docs):
    docs.save(BASE, "main", "edit", "")
    docs.db.add_posting(Posting(id="a1"), "main")
    docs.save(BASE, "main changed later", "edit", "")
    assert docs.text("a1") == "main" and labels(docs, "a1") == ["Your main resume"]


def test_a_resume_tailored_by_an_earlier_version_is_brought_along(docs):
    state = {
        "rewrites": [
            {"bullet_id": "b2", "new_text": "Rewrote the routing service"},
            {"bullet_id": "b3", "new_text": "Never accepted"},
            {"bullet_id": "new:b5:2", "new_text": "Added a line"},
        ],
        "decisions": {"b2": {"state": "accepted"}, "b3": {"state": "pending"}, "new:b5:2": {"state": "accepted"}},
        "removed": ["b6"],
    }
    docs.db.add_posting(Posting(id="old"), SAMPLE)
    docs.db._write("UPDATE runs SET state_json=? WHERE id='old'", (json.dumps(state),))
    text = docs.text("old")
    assert "Rewrote the routing service" in text and "Added a line" in text and "Never accepted" not in text
    assert labels(docs, "old") == ["Tailored in an earlier version of the app", "Your main resume"]
    docs.undo("old")
    assert docs.text("old") == SAMPLE

    docs.db.add_posting(Posting(id="exported"), SAMPLE)
    docs.db._write("UPDATE runs SET tailored_tex='the exported source' WHERE id='exported'")
    assert docs.text("exported") == "the exported source"
