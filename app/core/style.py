"""Wording that makes a resume sound machine-written, found in code.

Only what an edit adds counts. A phrase the line already had is the person's
own. The result is shown next to the change; it never stops one.
"""

from __future__ import annotations

import re

# Named in the chat's instructions too, so most never get written.
STOCK_WORDS = ["leverage", "seamless", "robust", "spearheaded", "delve", "synergy", "utilize", "cutting-edge"]

_STOCK_RE = re.compile(
    r"\b(leverag(?:e|es|ed|ing)|seamless(?:ly)?|robust(?:ly|ness)?|spearhead(?:s|ed|ing)?"
    r"|delv(?:e|es|ed|ing)|synerg(?:y|ies|istic)|utiliz(?:e|es|ed|ing)|cutting-edge)\b",
    re.IGNORECASE,
)

# An em dash, or an en dash or hyphen with spaces around it used the same way.
# "self-healing", "pages 1–3" and "June 2025 – August 2025" don't match.
_DASH_RE = re.compile(r"—|---|(?<!\d)\s(?:–|--|-)\s(?!\d)")

_CONTRAST_RE = re.compile(
    r"\b(?:not (?:just |only |merely |simply )?[^.;,]{1,60}?,? but\b|isn't just\b|wasn't just\b"
    r"|aren't just\b|more than just\b)",
    re.IGNORECASE,
)

_MONTH_DASH = re.compile(r"\b(?:19|20)\d{2}\s(?:–|--|-)\s[A-Z]")


def check_wording(text: str, before: str = "") -> list[str]:
    """One line for each thing in ``text`` that reads machine-written and wasn't in ``before``."""
    found: list[str] = []
    old = before.lower()
    for m in _STOCK_RE.finditer(text):
        if m.group(0).lower() not in old:
            found.append(f'"{m.group(0)}" is a stock word. Say what actually happened.')
    if _DASH_RE.search(_MONTH_DASH.sub("", text)) and not _DASH_RE.search(before):
        found.append("A dash between two clauses reads machine-written. Use a comma or a period.")
    m = _CONTRAST_RE.search(text)
    if m and m.group(0).lower() not in old:
        found.append(f'"{m.group(0)}" is a stock contrast. Say what you did.')
    return found
