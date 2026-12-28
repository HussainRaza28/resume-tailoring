"""The lines of the resume a click on the page can edit.

The page is a picture of the PDF with its text on top. A click sends the words
under it, and ``locate`` finds the piece of the source they came from: a
bullet, a skills line, a date, a title. Words outside those pieces (the name,
the links, a section title, or anything in a template Tailor doesn't know) come
back as their whole row of LaTeX.
"""

from __future__ import annotations

import unicodedata

from pydantic import BaseModel

from app.core.edits import readable
from app.core.tex import (
    BULLET,
    SKILLS_LINE,
    Slot,
    TexDoc,
    TexError,
    plain_to_tex,
    tex_to_plain,
)


class Line(BaseModel):
    id: str
    # "bullet", "skills" or "field".
    kind: str
    # Where it sits, such as "Experience, Northwind Logistics".
    where: str
    # Plain text, with ``**`` around bold. LaTeX when ``latex`` is set.
    text: str
    # True when the line uses commands that have no plain form, so it's edited as LaTeX.
    latex: bool = False


class Place(BaseModel):
    """What a click landed on. ``source_line`` is set (1-based) when the line is a whole row of the source."""

    line: Line | None = None
    source_line: int | None = None


class LineMoved(Exception):
    """The line isn't what it was when it was opened, so the edit isn't applied."""

    def __init__(self) -> None:
        super().__init__("That line changed while you were editing it. Open it again to edit the new version.")


def _line(doc: TexDoc, slot: Slot) -> Line:
    raw = doc.raw(slot.id) or ""
    plain = tex_to_plain(raw)
    name = readable(doc.raw(doc.entries[slot.entry].fields[0]) or "").split(" | ")[0] if slot.entry is not None else ""
    label = readable(slot.label or "") if slot.kind == SKILLS_LINE else ""
    kind = {BULLET: "bullet", SKILLS_LINE: "skills"}.get(slot.kind, "field")
    return Line(id=slot.id, kind=kind, where=", ".join(x for x in (readable(slot.section), name or label) if x),
                text=raw if plain is None else plain, latex=plain is None)


def page_lines(tex: str) -> list[Line]:
    """Every line that can be edited in place, in the order of the source. Empty for an unknown template."""
    try:
        doc = TexDoc.parse(tex)
    except TexError:
        return []
    return [_line(doc, slot) for slot in doc.slots]


ROW = "row:"


def _row_place(tex: str, index: int) -> Place:
    line = Line(id=f"{ROW}{index}", kind="field", where=f"LaTeX, line {index + 1}", text=tex.splitlines()[index].strip(), latex=True)
    return Place(line=line, source_line=index + 1)


def _letters(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKC", text).lower() if c.isalnum())


def locate(tex: str, clicked: str, above: str = "") -> Place:
    """Find the source of some words on the page.

    ``above`` is the page's text before them. The same words can be on the page
    twice ("Springfield, IL"), and how often they've come up already says which
    one this is.
    """
    wanted = _letters(clicked)
    if not wanted:
        return Place()
    nth = _letters(above).count(wanted)
    found = [line for line in page_lines(tex) if wanted in _letters(readable(line.text) if line.latex else line.text)]
    # Other text on the page (a link, a section title) can hold the words as well, so the count can run past the end.
    if found:
        return Place(line=found[min(nth, len(found) - 1)])
    start = tex.find("\\begin{document}")
    first = tex[:start].count("\n") if start != -1 else 0
    rows = tex.splitlines()
    best, best_length = None, 3
    for i in range(first, len(rows)):
        text = _letters(readable(rows[i]))
        if wanted in text:
            return _row_place(tex, i)
        if len(text) > best_length and text in wanted:
            best, best_length = i, len(text)
    return Place() if best is None else _row_place(tex, best)


def set_line(tex: str, line_id: str, was: str, text: str) -> str:
    """The source with one line changed. Empty text removes a bullet and empties any other line."""
    text = text.strip()
    if line_id.startswith(ROW):
        rows = tex.splitlines(keepends=True)
        index = int(line_id[len(ROW):])
        if index >= len(rows) or rows[index].strip() != was:
            raise LineMoved()
        rows[index] = rows[index].replace(was, text, 1)
        return "".join(rows)
    doc = TexDoc.parse(tex)
    slot = doc.slot(line_id)
    if slot is None or _line(doc, slot).text != was:
        raise LineMoved()
    if not text and slot.kind == BULLET and slot.line is not None:
        start, end = slot.line
        return tex[:start] + tex[end:]
    new = text if _line(doc, slot).latex else plain_to_tex(text)
    return tex[: slot.start] + new + tex[slot.end :]


def add_line_after(tex: str, line_id: str, text: str) -> str:
    """The source with a new bullet after another one."""
    doc = TexDoc.parse(tex)
    slot = doc.slot(line_id)
    if slot is None or slot.kind != BULLET or slot.line is None:
        raise LineMoved()
    start, end = slot.line
    row = tex[start:end]
    indent = row[: len(row) - len(row.lstrip(" \t"))]
    newline = "\r\n" if row.endswith("\r\n") else "\n"
    lead = "" if row.endswith("\n") else newline
    return f"{tex[:end]}{lead}{indent}\\resumeItem{{{plain_to_tex(text.strip())}}}{newline}{tex[end:]}"
