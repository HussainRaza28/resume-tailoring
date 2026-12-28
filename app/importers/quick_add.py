"""Saving a job from whatever is at hand: a link, several links, a copied caption, or a screenshot.

Jobs seen in a TikTok or an Instagram story arrive as a link sticker, a bio
link or a picture. Links from those apps are wrapped in a redirect of their
own, which is taken off, so what's saved is the posting's real address.
"""

from __future__ import annotations

import re
from urllib.parse import parse_qs, unquote, urlparse

from pydantic import BaseModel

from app.core.chat import Strict
from app.importers import postings, web
from app.importers.files import ReadError
from app.providers.base import CompletionRequest, Image, Provider

# A real posting runs to a few thousand characters. A page with less than this
# is a shell that loads the posting in the browser, or a sign-in wall.
MIN_POSTING_CHARS = 400

_URL = re.compile(r"(?:https?://|www\.)[^\s<>\"')\]]+", re.IGNORECASE)
# Redirects that carry the real address in a parameter.
_WRAPPERS = {
    "l.instagram.com": "u", "l.facebook.com": "u", "lm.facebook.com": "u", "www.tiktok.com": "target",
    "www.google.com": "url", "www.linkedin.com": "url",
}
# Where the job board says who is hiring, by the shape of its address.
_BOARDS = (
    re.compile(r"(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io/(?:embed/job_app\?for=)?([\w-]+)"),
    re.compile(r"jobs\.(?:eu\.)?lever\.co/([\w.-]+)"),
    re.compile(r"jobs\.ashbyhq\.com/([\w.%-]+)"),
    re.compile(r"jobs\.smartrecruiters\.com/([\w-]+)"),
    re.compile(r"apply\.workable\.com/([\w-]+)"),
    re.compile(r"//([\w-]+)\.wd\d+\.myworkdayjobs\.com"),
    re.compile(r"//(?:careers-|jobs-)?([\w-]+)\.icims\.com"),
    re.compile(r"ats\.rippling\.com/(?:[a-z]{2}-[A-Z]{2}/)?([\w-]+)"),
    re.compile(r"//([\w-]+)\.bamboohr\.com"),
)


class FoundJob(BaseModel):
    company: str = ""
    role: str = ""
    url: str = ""
    # The posting's text, when the page has it.
    posting: str = ""


class ReadJob(Strict):
    company: str
    role: str
    url: str
    posting: str


READ_SYSTEM = """You read a job someone saved, from pasted text or a screenshot of a post, a story or a posting.

Return what it says and nothing else: `company`, `role` (the job title), `url` (a link to apply, if one is written out), \
and `posting` (all the text about the job itself, word for word, without likes, captions about the poster, or buttons). \
Use an empty string for anything it doesn't say. Never guess a link."""


def unwrap(url: str) -> str:
    """The address behind an Instagram, TikTok, Facebook, LinkedIn or Google redirect."""
    if "://" not in url:
        url = "https://" + url
    for _ in range(3):
        parts = urlparse(url)
        key = _WRAPPERS.get(parts.netloc.lower())
        target = (parse_qs(parts.query).get(key) or [""])[0] if key else ""
        if not target.startswith("http"):
            break
        url = unquote(target) if "%3A%2F%2F" in target else target
    return url


def links(text: str) -> list[str]:
    """Every web address in some text, unwrapped, in order and without repeats."""
    found = [unwrap(m.group(0).rstrip(".,;:!?")) for m in _URL.finditer(text)]
    return list(dict.fromkeys(found))


def without_links(text: str) -> str:
    return _URL.sub("", text).strip()


def _name(slug: str) -> str:
    words = re.sub(r"[-_.]+", " ", unquote(slug)).strip()
    return words if any(c.isupper() for c in words) else words.title()


def company_from_url(url: str) -> str:
    for board in _BOARDS:
        m = board.search(url)
        if m:
            return _name(m.group(1))
    return ""


def title_parts(title: str) -> tuple[str, str]:
    """(role, company) from a page title such as "Job Application for Engineer at Acme" or "Engineer - Acme"."""
    title = " ".join(title.split())
    title = re.sub(r"^(?:job application for|apply (?:for|to)|careers?:)\s+", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*[|\-–]\s*(?:careers?|jobs?|job board|linkedin|greenhouse|lever|ashby|workday)\s*$", "", title,
                   flags=re.IGNORECASE)
    m = re.match(r"^(.+?)\s+(?:at|@)\s+(.+)$", title)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    parts = [p.strip() for p in re.split(r"\s+[|\-–]\s+", title) if p.strip()]
    if len(parts) >= 2:
        role = next((p for p in parts if re.search(r"intern|engineer|developer|scientist|analyst|manager|designer", p, re.I)), parts[0])
        company = next((p for p in parts if p != role), "")
        return role, company
    return title, ""


def read_link(url: str) -> FoundJob:
    """What a posting says, from its link. When the page can't be read, only the link and a guess come back."""
    url = unwrap(url.strip())
    job = FoundJob(url=url, company=company_from_url(url))
    found = postings.read(url)
    if found is not None:
        job.company = found.company or job.company
        job.role, job.posting = found.role, found.text
        return job
    try:
        page = web.read_url(url)
    except ReadError:
        return job
    role, company = title_parts(page.title)
    job.role = role if len(role) <= 120 else ""
    job.company = job.company or (company if len(company) <= 60 else "")
    if len(page.text.strip()) >= MIN_POSTING_CHARS:
        job.posting = page.text.strip()
    return job


def read_pasted(provider: Provider, text: str, images: list[Image]) -> tuple[FoundJob, object]:
    """Have the model pick the job out of messy text or a screenshot. Returns the job and the call, for the log."""
    done = provider.complete(CompletionRequest(
        step="read_job", system=READ_SYSTEM, context="",
        user=f"<pasted>\n{text.strip() or '(see the picture)'}\n</pasted>\n\nWhich job is this?",
        schema=ReadJob, max_tokens=6_000, images=images,
    ))
    reply: ReadJob = done.data
    url = unwrap(reply.url.strip()) if reply.url.strip() else ""
    # A link the model gives has to be written in the text; one read off a picture is kept as read.
    if url and not images and url not in links(text):
        url = ""
    return FoundJob(company=reply.company.strip(), role=reply.role.strip(), url=url, posting=reply.posting.strip()), done
