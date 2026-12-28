"""The conversation: what the model is given, and what happens to the edits it sends back."""

import json

import pytest

from app.core.chat import MAX_FIXES, Knowledge, ReplyStream, context_text, readable_resume, take_turn, user_text
from app.core.compile import CompileFailed, CompileOutput, TectonicMissing
from app.core.db import Message
from tests.fake_provider import FakeProvider
from tests.test_edits import SAMPLE


def message(role, text, **detail):
    return Message(id=1, created_at="", role=role, text=text, detail=detail)


def compiler(*results):
    """A stand-in for LaTeX. Each result is a page count or an error, and the last one repeats."""
    queue = list(results)
    seen = []

    def run(tex):
        seen.append(tex)
        nxt = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(nxt, Exception):
            raise nxt
        return CompileOutput(pdf=b"%PDF", pages=nxt, duration_ms=1, overflow_lines=4 if nxt > 1 else 0)

    run.seen = seen
    return run


def turn(provider, compile_source=None, text="hi", source=SAMPLE, messages=(), **options):
    return take_turn(provider, Knowledge(about="Knows Go"), source, list(messages), text, compile_source or compiler(1), **options)


def edit(find, replace):
    return {"find": find, "replace": replace}


# -- what goes out -------------------------------------------------------------


def test_the_model_gets_the_notes_the_job_and_the_whole_source():
    context = context_text(Knowledge(about="I climb", main_resume=SAMPLE, company="Acme", role="Intern", posting="Needs Go"))
    assert "I climb" in context and '<job title="Intern at Acme">' in context and "Needs Go" in context
    assert "Built a Python service" in context and "\\resumeItem" not in context
    user = user_text(SAMPLE, [message("user", "first"), message("assistant", "ok", changes=[1, 2])], "now this", 1)
    assert SAMPLE in user and 'pages="1"' in user and user.endswith("now this")
    assert "Person: first" in user and "You changed 2 line(s)" in user


def test_a_long_conversation_drops_its_oldest_messages():
    old = [message("user", f"m{i} " + "x" * 3000) for i in range(20)]
    text = user_text("src", old, "now", None)
    assert "m19" in text and "m0 " not in text


def test_the_resume_reads_without_markup():
    text = readable_resume(SAMPLE)
    assert text.splitlines()[0] == "Jordan Sample"
    for markup in ("itemize", "center", "document", "\\", "{"):
        assert markup not in text, markup


# -- streaming -------------------------------------------------------------------


def test_the_reply_streams_out_of_the_json():
    raw = json.dumps({"reply": 'Say "hi"\nto José 🎉 \\ done', "edits": []})
    for size in (1, 3, 7, 1000):
        shown = []
        stream = ReplyStream(shown.append)
        for i in range(0, len(raw), size):
            stream(raw[i:i + size])
        assert "".join(shown) == 'Say "hi"\nto José 🎉 \\ done', size


# -- what comes back ---------------------------------------------------------------


def test_a_question_changes_nothing():
    compile_source = compiler(1)
    out = turn(FakeProvider().reply("chat", {"reply": "Yes, apply."}), compile_source)
    assert out.reply == "Yes, apply." and out.text == SAMPLE and out.detail.changes == []
    assert compile_source.seen == [], "nothing to compile"


def test_an_edit_is_applied_and_shown():
    p = FakeProvider().reply("chat", {"reply": "Done.", "edits": [edit("June 2025", "May 2025")], "remember": [" Started in May "]})
    seen = []
    out = turn(p, on_status=seen.append)
    assert "May 2025 -- August 2025" in out.text and out.detail.pages == 1
    assert out.detail.changes[0].after.endswith("May 2025 – August 2025")
    assert out.remember == ["Started in May"] and out.detail.problem is None
    assert seen == ["editing", "compiling"] and p.call_count("chat_fix") == 0


def test_an_edit_that_misses_gets_another_go():
    p = (FakeProvider().reply("chat", {"edits": [edit("Jume 2025", "May 2025"), edit("Budget Bot", "Money Bot")]})
         .reply("chat_fix", {"edits": [edit("June 2025", "May 2025")]}))
    out = turn(p)
    assert "May 2025" in out.text and "Money Bot" in out.text and out.detail.problem is None
    fix = p.calls[1]
    assert '"Jume 2025" isn\'t in the source' in fix.user and "Money Bot" in fix.user, "the fix starts from what worked"
    assert len(out.completions) == 2


def test_broken_latex_is_repaired():
    p = (FakeProvider().reply("chat", {"edits": [edit("June 2025", "\\oops 2025")]})
         .reply("chat_fix", {"edits": [edit("\\oops 2025", "May 2025")]}))
    out = turn(p, compiler(CompileFailed("! Undefined control sequence.", "log"), 1))
    assert "May 2025" in out.text and "\\oops" not in out.text
    assert "Undefined control sequence" in p.calls[1].user


def test_latex_that_stays_broken_leaves_the_resume_alone():
    p = (FakeProvider().reply("chat", {"reply": "Done!", "edits": [edit("June 2025", "\\oops 2025")]})
         .reply("chat_fix", {"edits": [edit("August 2025", "\\worse 2025")]}))
    out = turn(p, compiler(CompileFailed("! Undefined control sequence.", "log")))
    assert out.text == SAMPLE and "your resume is as it was" in out.detail.problem
    assert p.call_count("chat_fix") == MAX_FIXES


def test_a_second_page_is_trimmed_back():
    p = (FakeProvider().reply("chat", {"edits": [edit("Budget Bot", "Budget Bot, a much longer name")]})
         .reply("chat_fix", {"edits": [edit(", a much longer name", "")]}))
    out = turn(p, compiler(2, 1))
    assert out.detail.pages == 1
    assert "2 pages" in p.calls[1].user and "4 line(s)" in p.calls[1].user


def test_it_can_run_longer_when_the_person_wants_that():
    long = {"edits": [edit("Budget Bot", "Money Bot")]}
    out = turn(FakeProvider().reply("chat", {**long, "may_run_longer": True}), compiler(2))
    assert out.detail.pages == 2 and "Money Bot" in out.text
    out = turn(FakeProvider().reply("chat", long), compiler(2), one_page=False)
    assert out.detail.pages == 2 and len(out.completions) == 1


def test_a_resume_that_cannot_be_trimmed_is_still_saved():
    """Two pages is the person's call. The change they asked for is kept and the page count says the rest."""
    p = FakeProvider().reply("chat", {"edits": [edit("Budget Bot", "Money Bot")]}).reply("chat_fix", {"edits": []})
    out = turn(p, compiler(2))
    assert "Money Bot" in out.text and out.detail.pages == 2


def test_a_missing_latex_does_not_lose_the_edit():
    p = FakeProvider().reply("chat", {"edits": [edit("Budget Bot", "Money Bot")]})
    out = turn(p, compiler(TectonicMissing()))
    assert "Money Bot" in out.text and out.detail.pages is None


def test_new_numbers_are_flagged_and_still_applied():
    p = FakeProvider().reply("chat", {"edits": [edit("Budget Bot", "Budget Bot for 900 people")]})
    out = turn(p)
    assert "900 people" in out.text and any("900" in f for f in out.detail.flags)
    out = turn(FakeProvider().reply("chat", {"edits": [edit("Budget Bot", "Budget Bot for 900 people")]}), text="900 people use it")
    assert out.detail.flags == [], "what the person says is true"


@pytest.mark.parametrize("asked", ["the dates", "a section heading", "the font size"])
def test_no_part_of_the_resume_is_protected(asked):
    edits = {"the dates": edit("June 2025", "May 2024"), "a section heading": edit("\\section{Projects}", "\\section{Work}"),
             "the font size": edit("11pt", "10pt")}
    out = turn(FakeProvider().reply("chat", {"edits": [edits[asked]]}))
    assert edits[asked]["replace"] in out.text and out.detail.problem is None
