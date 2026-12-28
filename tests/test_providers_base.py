"""Tests for the shared provider interface, the Demo provider and the test fake."""

import pytest

from app.core.chat import ChatReply, FixReply
from app.providers.base import (
    BadKey,
    BadOutput,
    CompletionRequest,
    RateLimited,
    ServerError,
    json_schema,
    parse_reply,
    with_retries,
)
from app.providers.demo import DemoProvider
from tests.fake_provider import FakeProvider
from tests.sample_schema import SampleReply


def req(step, schema=SampleReply, user="u", context="c"):
    return CompletionRequest(step=step, system="s", context=context, user=user, schema=schema)


# -- schemas ---------------------------------------------------------------


def test_schemas_are_strict_and_inline():
    schema = json_schema(SampleReply)
    assert "$defs" not in schema
    assert "$ref" not in str(schema)
    assert schema["additionalProperties"] is False
    flag = schema["properties"]["red_flags"]["items"]
    assert flag["additionalProperties"] is False
    assert set(flag["required"]) == {"flag", "why", "section"}
    edit = json_schema(ChatReply)["properties"]["edits"]["items"]
    assert set(edit["required"]) == {"find", "replace"}


def test_every_field_is_required():
    for model in (ChatReply, FixReply, SampleReply):
        schema = json_schema(model)
        assert set(schema["required"]) == set(schema["properties"]), model.__name__


# -- parsing ---------------------------------------------------------------


def test_parse_reply_accepts_plain_and_fenced_json():
    good = '{"company": "A", "role": "B", "red_flags": []}'
    assert parse_reply(good, SampleReply).company == "A"
    assert parse_reply(f"```json\n{good}\n```", SampleReply).role == "B"


def test_parse_reply_rejects_wrong_shapes():
    for bad in ["nope", '{"company": "A"}', '{"company": "A", "role": "B", "red_flags": [], "extra": 1}']:
        with pytest.raises(BadOutput):
            parse_reply(bad, SampleReply)


# -- retries ---------------------------------------------------------------


def test_retries_only_retryable_errors():
    waits = []
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) == 1:
            raise RateLimited(retry_after_s=7)
        if len(calls) == 2:
            raise ServerError("overloaded")
        return "ok"

    assert with_retries(flaky, sleep=waits.append) == "ok"
    assert waits == [7, 4]

    bad_key_calls = []

    def bad_key():
        bad_key_calls.append(1)
        raise BadKey()

    with pytest.raises(BadKey):
        with_retries(bad_key, sleep=waits.append)
    assert len(bad_key_calls) == 1, "a rejected key isn't retried"


def test_retries_give_up_after_three_tries():
    def always_busy():
        raise ServerError()

    with pytest.raises(ServerError):
        with_retries(always_busy, sleep=lambda _s: None)


# -- the fake --------------------------------------------------------------


def test_fake_returns_scripted_replies_in_order():
    p = FakeProvider().reply("a", {"edits": []}).reply("a", {"edits": [{"find": "x", "replace": "y"}]})
    assert p.complete(req("a", FixReply)).data.edits == []
    assert len(p.complete(req("a", FixReply)).data.edits) == 1
    assert len(p.complete(req("a", FixReply)).data.edits) == 1
    assert p.call_count("a") == 3


def test_fake_streams_and_reports_usage():
    p = FakeProvider().reply("a", {"company": "", "role": "", "red_flags": []})
    seen = []
    out = p.complete(req("a"), seen.append)
    assert "".join(seen) == '{"company": "", "role": "", "red_flags": []}'
    assert out.usage.output_tokens > 0
    assert out.model == "fake-1"


# -- the Demo provider -----------------------------------------------------

SOURCE = "\\resumeItem{Built a Python service}\n\\resumeItem{Worked with the team on backend tasks}"


def ask(text):
    user = f"<current_source>\n{SOURCE}\n</current_source>\n\nThe person says:\n{text}"
    return DemoProvider().complete(req("chat", ChatReply, user)).data


def test_demo_follows_simple_requests():
    [edit] = ask("change Python to Go").edits
    assert (edit.find, edit.replace) == ("Python", "Go")
    [edit] = ask("remove the team on backend").edits
    assert (edit.find, edit.replace) == ("\\resumeItem{Worked with the team on backend tasks}", "")
    [edit] = ask("Tailor my resume to this job").edits
    assert edit.replace == "\\resumeItem{Worked alongside the team on backend tasks}"


def test_demo_says_when_it_cannot_help():
    for text in ("change Rust to Go", "remove the moon", "what do you think?"):
        reply = ask(text)
        assert reply.edits == [] and reply.reply


def test_demo_streams_in_chunks():
    chunks = []
    DemoProvider().complete(req("chat", ChatReply), chunks.append)
    assert len(chunks) > 1
    assert all(len(c) <= 64 for c in chunks)
