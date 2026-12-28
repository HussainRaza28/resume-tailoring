"""Clicking the page: finding the line under the click, changing it and adding one after it."""

from pathlib import Path

import pytest

from app.core.lines import LineMoved, add_line_after, locate, page_lines, set_line

SAMPLE = (Path(__file__).parent / "fixtures" / "sample_resume.tex").read_text(encoding="utf-8")


def source_row(place):
    return SAMPLE.splitlines()[place.source_line - 1]


def test_every_kind_of_line_is_listed():
    lines = page_lines(SAMPLE)
    assert {x.kind for x in lines} == {"bullet", "skills", "field"}
    assert sum(x.kind == "bullet" for x in lines) == 11
    assert any(x.text.startswith("June 2025") for x in lines)
    first = next(x for x in lines if x.text.startswith("Built a Python service"))
    assert first.where == "Experience, Northwind Logistics"
    assert next(x for x in lines if x.kind == "skills").where == "Technical Skills, Languages"
    assert any(x.where == "Projects, TrailMap" for x in lines)
    assert page_lines("not latex") == []


def test_a_click_finds_the_line():
    assert locate(SAMPLE, "mapping provider from 12,000").line.kind == "bullet"
    assert locate(SAMPLE, "TypeScript, JavaScript, Java").line.where == "Technical Skills, Languages"
    assert locate(SAMPLE, "").line is None and locate(SAMPLE, "nowhere on the page at all").line is None


def test_words_that_repeat_are_told_apart_by_what_comes_before():
    school = locate(SAMPLE, "Springfield, IL", above="Jordan Sample State University")
    library = locate(SAMPLE, "Springfield, IL", above="Jordan Sample State University Springfield, IL Experience")
    assert school.line.where == "Education, State University"
    assert library.line.where == "Experience, Springfield Public Library"


def test_any_other_text_is_edited_as_its_row_of_latex():
    assert "Jordan Sample" in source_row(locate(SAMPLE, "Jordan Sample"))
    assert "github.com/jordan-sample" in source_row(locate(SAMPLE, "github.com/jordan-sample"))
    assert "\\section{Technical Skills}" in source_row(locate(SAMPLE, "Technical Skills"))
    name = locate(SAMPLE, "Jordan Sample").line
    assert name.latex and "Jordan Sample" in name.text
    out = set_line(SAMPLE, name.id, name.text, name.text.replace("Jordan", "Jo"))
    assert out == SAMPLE.replace("Jordan Sample", "Jo Sample", 1)
    with pytest.raises(LineMoved):
        set_line(out, name.id, name.text, "x")


def test_a_template_it_does_not_know_can_still_be_edited_by_clicking():
    tex = "\\documentclass{article}\n\\begin{document}\n  Sam Example wrote this.\n\\end{document}\n"
    line = locate(tex, "Sam Example").line
    assert set_line(tex, line.id, line.text, "Sam wrote it.") == tex.replace("Sam Example wrote this.", "Sam wrote it.")


def test_editing_a_line_changes_only_that_line():
    line = locate(SAMPLE, "mapping provider").line
    out = set_line(SAMPLE, line.id, line.text, "Built it in **Go** for R&D")
    assert "\\resumeItem{Built it in \\textbf{Go} for R\\&D}" in out
    assert len(out.splitlines()) == len(SAMPLE.splitlines())
    assert sum(a != b for a, b in zip(out.splitlines(), SAMPLE.splitlines(), strict=True)) == 1


def test_clearing_a_bullet_removes_it_and_a_field_can_be_emptied():
    line = locate(SAMPLE, "mapping provider").line
    assert len(set_line(SAMPLE, line.id, line.text, "").splitlines()) == len(SAMPLE.splitlines()) - 1
    place = locate(SAMPLE, "Chicago, IL").line
    assert "{Chicago, IL}" not in set_line(SAMPLE, place.id, place.text, "")


def test_a_line_that_changed_meanwhile_is_not_overwritten():
    line = locate(SAMPLE, "mapping provider").line
    moved = SAMPLE.replace("Built a Python service", "Wrote a Python service")
    with pytest.raises(LineMoved):
        set_line(moved, line.id, line.text, "x")
    with pytest.raises(LineMoved):
        set_line(SAMPLE, "b999", "", "x")


def test_a_bullet_can_be_added_after_another():
    line = locate(SAMPLE, "mapping provider").line
    rows = add_line_after(SAMPLE, line.id, "Cut costs 10%").splitlines()
    at = next(i for i, r in enumerate(rows) if "Cut costs 10\\%" in r)
    assert "Built a Python service" in rows[at - 1]
    assert rows[at].startswith(rows[at - 1][: len(rows[at - 1]) - len(rows[at - 1].lstrip())] + "\\resumeItem{")
    skills = next(x for x in page_lines(SAMPLE) if x.kind == "skills")
    with pytest.raises(LineMoved):
        add_line_after(SAMPLE, skills.id, "x")
