"""About me: what Tailor knows about the person beyond their resume.

It is one Markdown document the person can read and edit. Every conversation
starts from it, so nothing has to be explained twice. The chat adds to it, and
so does ``BRING_OVER``: a prompt to paste into a chat that already knows them,
whose answer is pasted back here.
"""

from __future__ import annotations

import json
from pathlib import Path

BRING_OVER = """I'm moving my job search into an app and I want it to know everything you know about me. Write it all \
down in one Markdown document I can paste there. Leave nothing out because it seems small.

Use these headings, and skip one only if you truly have nothing for it:

## Who I am
School, degree, graduation date, where I live, where I'd work, work authorization.

## What I'm looking for
Roles, companies, locations, dates, pay, and what I've said I don't want.

## Experience and projects
For each one: what it was, what I did myself, the tools, every number we've talked about, and what I'd say about it in \
an interview. Include details that never made it onto my resume.

## Skills
What I know well, what I've only touched, and what I've said not to claim.

## How I like to write
My tone, words and habits I've rejected, and rules I've given you about my resume.

## Applications so far
Company, role, date, status, and anything specific we wrote for it.

## Answers I reuse
Questions that come up on applications and the answers we settled on, word for word.

Write facts, one per bullet, in first person. If you're unsure about something, include it and mark it (unsure)."""

STARTER = """## Who I am

## What I'm looking for

## Experience and projects

## Skills

## How I like to write

## Answers I reuse
"""

LEARNED = "## Picked up from our chats"


def _key(line: str) -> str:
    return " ".join(line.lower().strip("-* .").split())


def add_lines(about: str, lines: list[str], heading: str = LEARNED) -> tuple[str, list[str]]:
    """Add notes as bullets under ``heading``. Returns the new text and the notes that weren't there yet."""
    known = {_key(line) for line in about.splitlines()}
    fresh: list[str] = []
    for line in lines:
        text = " ".join(line.split()).lstrip("-* ").strip()
        if text and _key(text) not in known:
            known.add(_key(text))
            fresh.append(text)
    if not fresh:
        return about, []
    bullets = "\n".join(f"- {t}" for t in fresh)
    if heading not in about:
        body = about.rstrip()
        return f"{body}\n\n{heading}\n{bullets}\n".lstrip("\n"), fresh
    before, after = about.split(heading, 1)
    # The section runs to the next heading.
    cut = after.find("\n## ")
    section, rest = (after, "") if cut == -1 else (after[:cut], after[cut:])
    return f"{before}{heading}{section.rstrip()}\n{bullets}\n{rest}", fresh


def notes(about: str) -> list[str]:
    """Each line that says something, without its bullet mark. Headings are left out."""
    out = []
    for line in about.splitlines():
        text = line.strip().lstrip("-*").strip()
        if text and not line.lstrip().startswith("#"):
            out.append(text)
    return out


def from_facts_file(path: Path) -> str:
    """The facts bank of earlier versions, as notes. Empty when there isn't one."""
    try:
        facts = json.loads(path.read_text(encoding="utf-8")).get("facts") or []
        lines = [str(f["text"]).strip() for f in facts if str(f.get("text", "")).strip()]
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return ""
    return add_lines("", lines, "## Experience and projects")[0] if lines else ""
