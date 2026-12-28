"""Find-and-replace edits, what they changed in plain words, and the things worth a second look."""

from pathlib import Path

from app.core.edits import Edit, apply_edits, changes, merge, readable, worth_checking

SAMPLE = (Path(__file__).parent / "fixtures" / "sample_resume.tex").read_text(encoding="utf-8")


def test_an_edit_replaces_one_exact_piece():
    out, problems = apply_edits(SAMPLE, [Edit(find="June 2025 -- August 2025", replace="May 2025 -- August 2025")])
    assert problems == [] and "May 2025 -- August 2025" in out
    assert len(out) == len(SAMPLE) - 1


def test_anything_can_change_including_the_preamble_and_sections():
    out, problems = apply_edits(SAMPLE, [
        Edit(find="11pt", replace="10pt"),
        Edit(find="\\section{Projects}", replace="\\section{Things I built}"),
        Edit(find="\\begin{document}", replace="\\begin{document}\n% note"),
    ])
    assert problems == [] and "10pt" in out and "Things I built" in out and "% note" in out


def test_an_edit_that_could_land_in_two_places_is_reported_and_the_rest_still_apply():
    out, problems = apply_edits(SAMPLE, [
        Edit(find="Springfield, IL", replace="Chicago, IL"),
        Edit(find="no such text anywhere", replace="x"),
        Edit(find="Budget Bot", replace="Money Bot"),
    ])
    assert "Money Bot" in out and "Springfield, IL" in out
    assert problems[0].startswith('"Springfield, IL" is in the source ') and problems[1].endswith("isn't in the source.")


def test_spacing_and_doubled_backslashes_are_forgiven():
    text = "a\n  \\resumeItem{Built   the\n   thing}\nb"
    assert apply_edits(text, [Edit(find="\\resumeItem{Built the thing}", replace="\\resumeItem{Made it}")])[0] == (
        "a\n  \\resumeItem{Made it}\nb")
    assert apply_edits(text, [Edit(find="\\\\resumeItem{Built", replace="\\\\resumeItem{Wrote")])[0].count("\\resumeItem{Wrote") == 1


def test_an_empty_find_replaces_the_document():
    assert apply_edits("old", [Edit(find="", replace="new")]) == ("new", [])
    assert apply_edits("old", [Edit(find="", replace="")]) == ("old", [])


def test_latex_reads_as_it_does_on_the_page():
    assert readable("\\resumeItem{Cut calls by \\textbf{40\\%} for R\\&D}") == "Cut calls by 40% for R&D"
    assert readable("\\href{https://x.dev}{\\underline{x.dev}} $|$ \\emph{Go}") == "x.dev | Go"
    assert readable("{Acme}{June 2025 -- August 2025}") == "Acme · June 2025 – August 2025"
    assert readable("\\begin{itemize}[leftmargin=0.15in, label={}]") == ""
    assert readable("\\vspace{-7pt} % a comment") == ""


def test_changes_are_lined_up_and_layout_changes_show_their_latex():
    before = "\\resumeItem{Built a tool}\n\\vspace{-2pt}\n\\resumeItem{Kept}\n"
    after = "\\resumeItem{Built a tool for 40 people}\n\\vspace{-4pt}\n\\resumeItem{Kept}\n\\resumeItem{New}\n"
    got = [(c.before, c.after) for c in changes(before, after)]
    assert got == [("Built a tool", "Built a tool for 40 people"), ("\\vspace{-2pt}", "\\vspace{-4pt}"), ("", "New")]
    assert changes(before, before) == []


def test_a_new_number_or_skill_is_pointed_out():
    changed = changes("\\resumeItem{Built a tool}", "\\resumeItem{Built a tool in Rust for 40 people}")
    flags = worth_checking(changed, "Built a tool")
    assert any(f.startswith("40 ") for f in flags) and any(f.startswith("Rust ") for f in flags)
    assert worth_checking(changed, "I wrote it in Rust and 40 people use it") == []


def test_stock_wording_is_pointed_out_only_when_it_is_new():
    changed = changes("\\resumeItem{Built a tool}", "\\resumeItem{Spearheaded a robust tool}")
    assert any("spearheaded" in f.lower() for f in worth_checking(changed, ""))
    kept = changes("\\resumeItem{Spearheaded a tool}", "\\resumeItem{Spearheaded a small tool}")
    assert worth_checking(kept, "") == []


def test_edits_made_during_a_reply_are_both_kept():
    start = "one\ntwo\nthree\nfour\n"
    result = "one\nTWO\nthree\nfour\nfive\n"
    latest = "ONE\ntwo\nthree\nfour\n"
    merged, lost = merge(start, result, latest)
    assert lost == [] and merged == "ONE\nTWO\nthree\nfour\nfive\n"
    assert merge(start, result, start) == (result, [])


def test_a_reply_does_not_overwrite_the_line_you_just_edited():
    merged, lost = merge("one\ntwo\nthree\n", "one\nTWO\nthree\n", "one\nmine\nthree\n")
    assert merged == "one\nmine\nthree\n" and len(lost) == 1
