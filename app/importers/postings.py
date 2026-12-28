"""Reading a job posting from its link.

Most job boards build the page in the browser, so fetching it gives an empty
shell. The boards also publish each posting as data at a public address, which
is what their own page reads. Greenhouse, Lever, Ashby, SmartRecruiters and
Workday are read that way. Many other sites put the posting in the page as a
schema.org ``JobPosting`` for search engines, which is tried next.

``read`` returns None when none of that works, and the caller falls back to
the page's own text.
"""

from __future__ import annotations

import html
import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import unquote, urlparse

import httpx2
from bs4 import BeautifulSoup

from app.importers import web
from app.importers.files import ReadError


@dataclass
class Posting:
    role: str
    company: str
    text: str


def plain(markup: str) -> str:
    """HTML as text, with a dash on each list item. Greenhouse escapes its HTML once more, so that's undone first."""
    if "&lt;" in markup and "<" not in markup:
        markup = html.unescape(markup)
    soup = BeautifulSoup(markup, "html.parser")
    for item in soup.find_all("li"):
        item.insert(0, "- ")
    for block in soup.find_all(["p", "div", "li", "br", "h1", "h2", "h3", "h4", "ul", "ol"]):
        block.append("\n")
    lines = [" ".join(line.split()) for line in soup.get_text().splitlines()]
    return "\n".join(line for line in lines if line and line != "-")


def tidy(text: str) -> str:
    """A board's own plain text, with its odd spaces made plain ones and at most one blank line in a row."""
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _json(url: str) -> dict:
    try:
        resp = httpx2.get(url, headers={**web.HEADERS, "accept": "application/json"}, timeout=web.TIMEOUT,
                          follow_redirects=True)
    except httpx2.TransportError as e:
        raise ReadError("offline", f"Could not reach {urlparse(url).netloc}.") from e
    if resp.status_code >= 400:
        raise ReadError("http", f"The job board answered with HTTP {resp.status_code}.")
    return resp.json()


def _greenhouse(m: re.Match) -> Posting:
    data = _json(f"https://boards-api.greenhouse.io/v1/boards/{m['board']}/jobs/{m['id']}")
    return Posting(role=data["title"], company=data.get("company_name") or "", text=plain(data["content"]))


def _lever(m: re.Match) -> Posting:
    data = _json(f"https://api.{m['eu'] or ''}lever.co/v0/postings/{m['board']}/{m['id']}")
    parts = [data.get("descriptionPlain") or plain(data.get("description") or "")]
    parts += [f"{part.get('text', '')}\n{plain(part.get('content') or '')}" for part in data.get("lists") or []]
    parts.append(data.get("additionalPlain") or "")
    return Posting(role=data["text"], company="", text="\n\n".join(p.strip() for p in parts if p.strip()))


def _ashby(m: re.Match) -> Posting:
    data = _json(f"https://api.ashbyhq.com/posting-api/job-board/{m['board']}")
    job = next(j for j in data["jobs"] if j.get("id") == m["id"])
    return Posting(role=job["title"], company="",
                   text=(job.get("descriptionPlain") or plain(job.get("descriptionHtml") or "")).strip())


def _smartrecruiters(m: re.Match) -> Posting:
    data = _json(f"https://api.smartrecruiters.com/v1/companies/{m['board']}/postings/{m['id']}")
    sections = (data.get("jobAd") or {}).get("sections") or {}
    parts = [f"{x.get('title', '')}\n{plain(x.get('text') or '')}" for x in sections.values() if x.get("text")]
    return Posting(role=data["name"], company=(data.get("company") or {}).get("name") or "", text="\n\n".join(parts))


def _workday(m: re.Match) -> Posting:
    data = _json(f"https://{m['host']}/wday/cxs/{m['tenant']}/{m['site']}/job/{m['path']}")
    info = data["jobPostingInfo"]
    company = (data.get("hiringOrganization") or {}).get("name") or ""
    return Posting(role=info["title"], company=company, text=plain(info["jobDescription"]))


_BOARDS: tuple[tuple[re.Pattern[str], Callable[[re.Match], Posting]], ...] = (
    (re.compile(r"(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io/(?P<board>[\w-]+)/jobs/(?P<id>\d+)"), _greenhouse),
    (re.compile(r"greenhouse\.io/embed/job_app\?(?:.*&)?for=(?P<board>[\w-]+)&(?:.*&)?token=(?P<id>\d+)"), _greenhouse),
    (re.compile(r"jobs\.(?P<eu>eu\.)?lever\.co/(?P<board>[\w.-]+)/(?P<id>[0-9a-f-]{36})"), _lever),
    (re.compile(r"jobs\.ashbyhq\.com/(?P<board>[\w.%-]+)/(?P<id>[0-9a-f-]{36})"), _ashby),
    (re.compile(r"jobs\.smartrecruiters\.com/(?P<board>[\w-]+)/(?P<id>\d+)"), _smartrecruiters),
    (re.compile(
        r"//(?P<host>(?P<tenant>[\w-]+)\.wd\d+\.myworkdayjobs\.com)/(?:[a-z]{2}-[A-Z]{2}/)?(?P<site>[\w-]+)/job/(?P<path>[^?#]+)"
    ), _workday),
)


def job_posting_data(markup: str) -> Posting | None:
    """The schema.org JobPosting in a page, if it has one."""
    for tag in BeautifulSoup(markup, "html.parser").find_all("script", type="application/ld+json"):
        try:
            data = json.loads(tag.string or "")
        except ValueError:
            continue
        items = data if isinstance(data, list) else data.get("@graph", [data]) if isinstance(data, dict) else []
        for item in items:
            if not isinstance(item, dict) or "JobPosting" not in str(item.get("@type")):
                continue
            org = item.get("hiringOrganization")
            company = org.get("name", "") if isinstance(org, dict) else str(org or "")
            if item.get("description"):
                return Posting(role=str(item.get("title") or ""), company=company, text=plain(str(item["description"])))
    return None


def read(url: str) -> Posting | None:
    for pattern, reader in _BOARDS:
        m = pattern.search(unquote(url) if "%2F" in url else url)
        if m:
            try:
                found = reader(m)
                found.text = tidy(found.text)
                if found.text:
                    return found
            except (ReadError, ValueError, KeyError, TypeError, StopIteration, AttributeError):
                pass  # the page itself may still work
            break
    try:
        resp = web.fetch(web.check_url(url))
    except ReadError:
        return None
    return None if web.is_pdf(resp) else job_posting_data(resp.text)
