"""A small reply shape for the provider tests: a strict schema with a nested list."""

from app.core.chat import Strict


class RedFlag(Strict):
    flag: str
    why: str
    section: str


class SampleReply(Strict):
    company: str
    role: str
    red_flags: list[RedFlag]
