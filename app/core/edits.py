"""Edits to a LaTeX source as find and replace, and what they changed in plain words.

An edit names a piece of the source and what goes in its place. It can touch
anything: a bullet, a date, a section heading, the margins. The only rule is
that the piece has to be found in exactly one place, so an edit never lands
somewhere nobody meant.
"""

from __future__ import annotations

import difflib
import re

from pydantic import BaseModel

from app.core.grounding import number_supported, numbers
from app.core.skills import lexicon
from app.core.style import check_wording


class Edit(BaseModel):
    # The exact source to replace. Empty means the whole document.
    find: str
    replace: str


class Change(BaseModel):
    """One changed line, as the page shows it."""

    before: str
    after: str


def _loose(find: str) -> re.Pattern[str]:
    """``find`` with any run of spaces and line breaks matching any other."""
    return re.compile(r"\s+".join(re.escape(part) for part in find.split()))


def apply_edits(text: str, edits: list[Edit]) -> tuple[str, list[str]]:
    """Apply each edit in turn. Returns the new text and one line for every edit that couldn't be placed.

    A model copying a line can get its spacing slightly wrong, or double the
    backslashes, so a piece that isn't found exactly is looked for again with
    those differences allowed.
    """
    problems: list[str] = []
    for edit in edits:
        find, replace = edit.find, edit.replace
        if not find.strip():
            if replace.strip():
                text = replace
            continue
        if find == replace:
            continue
        count = text.count(find)
        if count == 0 and "\\\\" in find and text.count(find.replace("\\\\", "\\")) == 1:
            find, replace = find.replace("\\\\", "\\"), replace.replace("\\\\", "\\")
            count = 1
        if count == 1:
            text = text.replace(find, replace, 1)
            continue
        if count == 0:
            spots = list(_loose(find).finditer(text))
            if len(spots) == 1:
                start, end = spots[0].span()
                text = text[:start] + replace.strip() + text[end:]
                continue
            count = len(spots)
        where = "isn't in the source" if count == 0 else f"is in the source {count} times"
        problems.append(f'"{_short(find)}" {where}.')
    return text, problems


def _short(text: str, limit: int = 80) -> str:
    one_line = " ".join(text.split())
    return one_line if len(one_line) <= limit else one_line[: limit - 1] + "…"


# ---------------------------------------------------------------------------
# LaTeX as readable text
# ---------------------------------------------------------------------------

_ESCAPED = re.compile(r"\\([&%$#_{}])")
_LINK = re.compile(r"\\href\s*\{[^{}]*\}")
_COLOR = re.compile(r"\\color\s*\{[^{}]*\}")
_ENVIRONMENT = re.compile(r"\\(?:begin|end)\s*\{[^{}]*\}(?:\[[^\]]*\])?")
_LENGTHS = re.compile(r"\\(?:vspace|hspace|setlength|addtolength)\*?\s*(?:\{[^{}]*\})+")
_COMMAND = re.compile(r"\\[A-Za-z]+\*?(?:\[[^\]]*\])?")


def readable(tex: str) -> str:
    """One piece of LaTeX the way it reads on the page. Unlike ``tex_to_plain`` it never gives up."""
    # Escaped characters are set aside so the braces and percent signs that are left are all markup.
    kept: list[str] = []

    def keep(m: re.Match) -> str:
        kept.append(m.group(1))
        return f"\0{len(kept) - 1}\0"

    text = _ESCAPED.sub(keep, tex)
    text = re.sub(r"%.*", "", text)
    for pattern in (_ENVIRONMENT, _LINK, _COLOR, _LENGTHS):
        text = pattern.sub(" ", text)
    text = text.replace("$\\sim$", "~").replace("$|$", "|").replace("``", '"').replace("''", '"')
    text = text.replace("\\\\", " ").replace("--", "–")
    text = _COMMAND.sub(" ", text)
    # Two arguments side by side are two things on the page: "{Acme}{June 2025}".
    text = re.sub(r"\}\s*\{(?!\s*:)", " · ", text)
    text = re.sub(r"[{}$]", "", text)
    text = re.sub(r"\0(\d+)\0", lambda m: kept[int(m.group(1))], text)
    return re.sub(r"\s+([,.:;])", r"\1", " ".join(text.split()))


def changes(before: str, after: str) -> list[Change]:
    """What changed between two sources, line by line, as it reads on the page.

    A change with nothing to read (spacing, a margin) is shown as its LaTeX.
    """
    old = [line for line in before.splitlines() if line.strip()]
    new = [line for line in after.splitlines() if line.strip()]
    out: list[Change] = []
    matcher = difflib.SequenceMatcher(a=[x.strip() for x in old], b=[x.strip() for x in new], autojunk=False)
    for op, a1, a2, b1, b2 in matcher.get_opcodes():
        if op == "equal":
            continue
        for was, now in _paired(old[a1:a2], new[b1:b2]):
            shown = Change(before=readable(was), after=readable(now))
            if shown.before == shown.after:
                shown = Change(before=was.strip(), after=now.strip())
            out.append(shown)
    return out


def _paired(old: list[str], new: list[str]) -> list[tuple[str, str]]:
    """Line up each removed line with the added line it became, in the order of the page."""
    if len(old) == len(new):
        return list(zip(old, new, strict=True))
    used: set[int] = set()
    match: dict[int, str] = {}
    for line in old:
        best, best_ratio = None, 0.4
        for j, candidate in enumerate(new):
            if j in used:
                continue
            ratio = difflib.SequenceMatcher(a=line.strip(), b=candidate.strip(), autojunk=False).ratio()
            if ratio > best_ratio:
                best, best_ratio = j, ratio
        if best is not None:
            used.add(best)
            match[best] = line
    gone = [(line, "") for line in old if line not in match.values()]
    return gone + [(match.get(j, ""), line) for j, line in enumerate(new)]


# ---------------------------------------------------------------------------
# Worth a second look
# ---------------------------------------------------------------------------


def worth_checking(changed: list[Change], known: str) -> list[str]:
    """Things in the new lines to read twice before sending the resume. Nothing here stops an edit.

    ``known`` is everything the person has said: their resume, their notes and
    this conversation. A number or skill that is in none of it may be made up.
    """
    known_numbers = [n for _, n in numbers(known)]
    lex = lexicon()
    out: list[str] = []
    for change in changed:
        if not change.after:
            continue
        for text, n in numbers(change.after):
            if not number_supported(n, known_numbers):
                out.append(f"{text} isn't in your resume, your notes or this chat.")
        for skill in lex.find(change.after):
            if not lex.contains(known, skill):
                out.append(f"{skill} isn't in your resume, your notes or this chat.")
        out += [w for w in check_wording(change.after, change.before)]
    return list(dict.fromkeys(out))


# ---------------------------------------------------------------------------
# Two edits at once
# ---------------------------------------------------------------------------


def merge(start: str, result: str, latest: str) -> tuple[str, list[str]]:
    """Carry the changes from ``start`` to ``result`` over to ``latest``.

    A reply can take a minute, and the person may edit the page meanwhile. Both
    sets of changes are kept. Returns the merged text and a line for every
    change that no longer fits because the same line was edited in between.
    """
    if latest == start:
        return result, []
    old, new = start.splitlines(keepends=True), result.splitlines(keepends=True)
    edits = []
    for op, a1, a2, b1, b2 in difflib.SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        # Neighbouring lines go along so the piece is found once, and so an insertion has somewhere to go.
        before, after = a1, a2
        piece = "".join(old[before:after])
        while not piece.strip() or start.count(piece) != 1:
            if before == 0 and after == len(old):
                break
            before, after = max(0, before - 1), min(len(old), after + 1)
            piece = "".join(old[before:after])
        edits.append(Edit(find=piece, replace="".join(old[before:a1] + new[b1:b2] + old[a2:after])))
    return apply_edits(latest, edits)
