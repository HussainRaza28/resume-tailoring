"""The About me notes."""

import json

from app.core.about import LEARNED, STARTER, add_lines, from_facts_file, notes


def test_new_notes_go_under_their_heading_once():
    text, fresh = add_lines("## Who I am\nA junior.\n", ["- TrailMap has 140 users", "a junior"])
    assert fresh == ["TrailMap has 140 users"], "what the notes already say isn't added again"
    assert text == f"## Who I am\nA junior.\n\n{LEARNED}\n- TrailMap has 140 users\n"
    again, fresh = add_lines(text, ["trailmap has 140 users.", "Prefers short bullets"])
    assert fresh == ["Prefers short bullets"] and again.count(LEARNED) == 1


def test_a_section_in_the_middle_grows_in_place():
    text, _ = add_lines(STARTER, ["Built TrailMap"], "## Experience and projects")
    assert text.index("- Built TrailMap") < text.index("## Skills")
    assert [line for line in text.splitlines() if line.startswith("##")] == [
        line for line in STARTER.splitlines() if line.startswith("##")]


def test_notes_are_read_line_by_line():
    assert notes("# Me\n- one\n\n* two\nthree\n## Next\n") == ["one", "two", "three"]


def test_facts_from_earlier_versions_become_notes(tmp_path):
    path = tmp_path / "facts.json"
    path.write_text(json.dumps({"facts": [{"id": "f1", "text": "TrailMap has 140 users"}, {"id": "f2", "text": " "}]}))
    assert from_facts_file(path) == "## Experience and projects\n- TrailMap has 140 users\n"
    path.write_text("{broken")
    assert from_facts_file(path) == "" and from_facts_file(tmp_path / "missing.json") == ""
