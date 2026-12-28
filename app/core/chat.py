"""The conversation about a resume, and the edits it makes.

One message goes out with everything the app knows: the About me notes, the
main resume, the posting, the conversation so far and the current source. The
reply is text for the person plus edits to the source. The edits are applied,
the PDF is made, and if something went wrong (an edit that couldn't be placed,
LaTeX that doesn't compile, a second page nobody asked for) the model gets the
error and one more go, up to ``MAX_FIXES`` times. A document that doesn't
compile is never saved over one that does.

Nothing is off limits. The person can have any line, section or setting
changed. Numbers and skills that appear in none of what they've said are
pointed out next to the change (``edits.worth_checking``); they aren't refused.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field

from pydantic import BaseModel, ConfigDict

from app.core.compile import CompileFailed, CompileOutput, TectonicMissing
from app.core.db import Message
from app.core.edits import Change, Edit, apply_edits, changes, readable, worth_checking
from app.core.style import STOCK_WORDS
from app.providers.base import Completion, CompletionRequest, Image, Provider

MAX_FIXES = 3
# How much of the conversation goes along. Older messages are dropped first.
HISTORY_CHARS = 24_000

SYSTEM = f"""You work inside Tailor, an app where someone tailors their LaTeX resume to a job. You talk with the person \
whose resume it is and you edit it for them.

Doing what they ask
- It is their resume. Any part of it can change: wording, dates, titles, order, sections, layout, spacing, font size, \
the LaTeX itself. Make the change they ask for. Don't refuse it, water it down or ask them to confirm it.
- If you think a change hurts them, make it and say why in one sentence.
- When they ask a question, answer it and leave `edits` empty. When they ask for something written that isn't the \
resume (a cover letter, an answer to an application question, a message to a recruiter), write it in `reply`.
- Give a real opinion. Say what a recruiter for this job would skip, what is missing, and whether it is worth applying.

Facts
- Write only what the resume, the notes, or the person says. Never invent a number, a tool, a title or an outcome.
- When a line would be stronger with a detail you don't have, write it without the detail and ask for it in `reply`.
- Something the person tells you in this chat is true. Use it.

Edits
- Each edit has `find`, copied character for character from the current source and long enough to be in it only once, \
and `replace`, the LaTeX that goes in its place. An empty `replace` deletes it. An empty `find` replaces the whole file.
- Use the commands the file already defines. Escape & % $ # _ in text.
- Keep it on one page unless they say it can be longer (then set `may_run_longer`). When you add something, shorten or \
cut something that matters less for this job, and say what you cut.

Writing
- Sound like a person. Bullets start with what they did and carry a specific: a number, a name, a result.
- No em dashes, no "not X but Y", no lists of three for rhythm. Never use: {", ".join(STOCK_WORDS)}.
- Work the posting's own terms in where they're true, in the wording the posting uses.

`reply` is shown as a chat message. Keep it short and direct. Markdown bold and lists are fine. Don't repeat the edits \
or paste LaTeX: the app shows what changed. `remember` holds new, lasting things you learned about the person in their \
last message (a project detail, a preference, a number), one short sentence each, or nothing."""


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReplyEdit(Strict):
    find: str
    replace: str


class ChatReply(Strict):
    # First, so it streams while the edits are still being written.
    reply: str
    edits: list[ReplyEdit]
    remember: list[str]
    may_run_longer: bool


class FixReply(Strict):
    edits: list[ReplyEdit]


class ReplyDetail(BaseModel):
    """What happened after a reply, kept with the message."""

    changes: list[Change] = []
    # Numbers, skills and phrases worth a second look.
    flags: list[str] = []
    # Lines added to About me.
    remembered: list[str] = []
    # Why the resume didn't change although it should have, or None.
    problem: str | None = None
    pages: int | None = None


@dataclass
class Knowledge:
    """Everything the conversation can draw on."""

    about: str = ""
    main_resume: str = ""
    company: str = ""
    role: str = ""
    posting: str = ""


@dataclass
class Outcome:
    reply: str
    text: str
    detail: ReplyDetail
    remember: list[str] = field(default_factory=list)
    completions: list[Completion] = field(default_factory=list)


# ---------------------------------------------------------------------------
# What the model reads
# ---------------------------------------------------------------------------


def context_text(k: Knowledge) -> str:
    """The part that stays the same through a conversation, so providers can cache it."""
    parts = [f"<about_me>\n{k.about.strip() or '(nothing yet)'}\n</about_me>"]
    if k.main_resume:
        parts.append(f"<main_resume>\n{readable_resume(k.main_resume)}\n</main_resume>")
    if k.posting.strip() or k.company or k.role:
        job = " at ".join(x for x in (k.role, k.company) if x) or "unnamed"
        parts.append(f"<job title=\"{job}\">\n{k.posting.strip() or '(no posting yet)'}\n</job>")
    return "\n\n".join(parts)


def readable_resume(tex: str) -> str:
    """The resume as plain lines, for reading. The source goes along separately where it's edited."""
    start = tex.find("\\begin{document}")
    body = tex[start + len("\\begin{document}"):] if start != -1 else tex
    lines = (readable(line) for line in body.splitlines())
    return "\n".join(line for line in lines if any(c.isalnum() for c in line))


def _history(messages: list[Message]) -> str:
    kept: list[str] = []
    size = 0
    for m in reversed(messages):
        who = "Person" if m.role == "user" else "You"
        text = f"{who}: {m.text}"
        if m.role == "assistant" and (m.detail or {}).get("changes"):
            text += f"\n(You changed {len(m.detail['changes'])} line(s).)"
        size += len(text)
        if size > HISTORY_CHARS:
            break
        kept.append(text)
    return "\n\n".join(reversed(kept))


def user_text(source: str, messages: list[Message], text: str, pages: int | None) -> str:
    history = _history(messages)
    parts = []
    if history:
        parts.append(f"<conversation>\n{history}\n</conversation>")
    length = f' pages="{pages}"' if pages else ""
    parts.append(f"<current_source{length}>\n{source}\n</current_source>")
    parts.append(f"The person says:\n{text}")
    return "\n\n".join(parts)


# ---------------------------------------------------------------------------
# Streaming
# ---------------------------------------------------------------------------


class ReplyStream:
    """Picks the text of ``reply`` out of JSON as it streams in, so the answer shows while it's written."""

    _KEY = '"reply"'

    def __init__(self, show: Callable[[str], None]) -> None:
        self.show = show
        self.raw = ""
        self.at: int | None = None  # where in ``raw`` the string has been read to
        self.done = False

    def __call__(self, delta: str) -> None:
        if self.done:
            self.show("")  # nothing more to show, but a stop is noticed here
            return
        self.raw += delta
        if self.at is None:
            key = self.raw.find(self._KEY)
            quote = self.raw.find('"', key + len(self._KEY)) if key != -1 else -1
            if quote == -1:
                return
            self.at = quote + 1
        text, i = "", self.at
        while i < len(self.raw):
            c = self.raw[i]
            if c == '"':
                self.done = True
                break
            if c == "\\":
                length = 6 if self.raw[i + 1 : i + 2] == "u" else 2
                if length == 6 and self.raw[i + 2 : i + 4].lower() in ("d8", "d9", "da", "db"):
                    length = 12  # an emoji is written as two escapes that only mean something together
                if i + length > len(self.raw):
                    break  # the rest of the escape hasn't arrived
                try:
                    text += json.loads(f'"{self.raw[i : i + length]}"')
                except ValueError:
                    pass
                i += length
                continue
            text += c
            i += 1
        self.at = i
        text = text.encode("utf-16", "surrogatepass").decode("utf-16", "ignore")
        if text:
            self.show(text)


# ---------------------------------------------------------------------------
# One turn
# ---------------------------------------------------------------------------

Compile = Callable[[str], CompileOutput]


def _fix_prompt(source: str, problem: str) -> str:
    return (
        f"<current_source>\n{source}\n</current_source>\n\n{problem}\n\n"
        "Send the edits that put this right, against the source above."
    )


def overflow_note(tex: str, out: CompileOutput) -> str:
    """How far past one page a PDF runs, in lines, so a trim can be the right size."""
    lines = out.overflow_lines
    extra = f" {lines} line(s) of text are on the pages after the first." if lines else ""
    return (
        f"The PDF is now {out.pages} pages.{extra} Bring it back to one page: shorten or cut what matters least for this "
        "job. Tighten wording before you drop a line, and don't shrink the font."
    )


def take_turn(
    provider: Provider,
    knowledge: Knowledge,
    source: str,
    messages: list[Message],
    text: str,
    compile_source: Compile,
    *,
    pages: int | None = None,
    one_page: bool = True,
    images: list[Image] | None = None,
    on_text: Callable[[str], None] = lambda _t: None,
    on_status: Callable[[str], None] = lambda _s: None,
) -> Outcome:
    """Send one message and carry out the reply. ``source`` is never changed unless the result compiles."""
    context = context_text(knowledge)
    request = CompletionRequest(
        step="chat", system=SYSTEM, context=context, user=user_text(source, messages, text, pages),
        schema=ChatReply, max_tokens=16_000, images=images or [],
    )
    done = provider.complete(request, ReplyStream(on_text))
    reply: ChatReply = done.data
    completions = [done]
    outcome = Outcome(reply=reply.reply.strip(), text=source, detail=ReplyDetail(pages=pages),
                      remember=[r.strip() for r in reply.remember if r.strip()], completions=completions)
    if not reply.edits:
        return outcome

    stay_on_one_page = one_page and not reply.may_run_longer
    # The best version so far that compiles, and its page count.
    good: tuple[str, int | None] | None = None
    working = source
    edits = reply.edits
    problem, misses = "", []
    for attempt in range(MAX_FIXES + 1):
        on_status("editing" if attempt == 0 else "fixing")
        working, misses = apply_edits(working, [Edit(find=e.find, replace=e.replace) for e in edits])
        problem = ""
        if misses:
            problem = "These edits couldn't be placed:\n" + "\n".join(f"- {m}" for m in misses)
        try:
            on_status("compiling")
            out = compile_source(working)
        except TectonicMissing:
            good = (working, None)
            break
        except CompileFailed as e:
            problem += f"\nThe source no longer compiles. LaTeX says: {e.summary}"
            if attempt == MAX_FIXES:
                break
        else:
            # A shorter result always beats a longer one; otherwise the latest wins.
            if good is None or good[1] is None or out.pages <= good[1]:
                good = (working, out.pages)
            if stay_on_one_page and out.pages > 1:
                problem += "\n" + overflow_note(working, out)
        if not problem or attempt == MAX_FIXES:
            break
        fix = provider.complete(CompletionRequest(
            step="chat_fix", system=SYSTEM, context=context, user=_fix_prompt(working, problem.strip()),
            schema=FixReply, max_tokens=8_000,
        ))
        completions.append(fix)
        edits = fix.data.edits
        if not edits:
            break

    if good is None:
        outcome.detail.problem = (
            "The change broke the LaTeX and couldn't be repaired, so your resume is as it was. " + problem.strip()
        )
        return outcome
    outcome.text, outcome.detail.pages = good
    outcome.detail.changes = changes(source, outcome.text)
    if misses or not outcome.detail.changes:
        outcome.detail.problem = problem.strip() or None
    said = "\n".join([text, *(m.text for m in messages if m.role == "user")])
    known = "\n".join([knowledge.about, readable_resume(knowledge.main_resume), readable_resume(source), said])
    outcome.detail.flags = worth_checking(outcome.detail.changes, known)
    return outcome
