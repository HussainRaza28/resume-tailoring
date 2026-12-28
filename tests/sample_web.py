"""A made-up web for the interface tests: job lists dated from today, and one posting that can be read.

``install`` swaps it in for the functions that reach the internet, so a test
run needs no connection and shows the same jobs every time.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.importers import jobs, postings, quick_add, web
from app.importers.files import ReadError

POSTING = (Path(__file__).parent / "fixtures" / "sample_posting.txt").read_text(encoding="utf-8")
READABLE = "https://jobs.example.com/larkspur/platform-intern"


def _ago(hours: float) -> datetime:
    return datetime.now(timezone.utc) - timedelta(hours=hours)


def _live() -> dict:
    rows = [
        ("Larkspur Freight", "Software Engineer Intern, Platform", "Chicago, Illinois, United States", READABLE, 2,
         "$46/hr", ["Python", "PostgreSQL", "Docker", "REST"], "no", "Internship"),
        ("Tidewater Health", "Backend Engineering Intern", "Boston, Massachusetts, United States",
         "https://jobs.example.com/tidewater/1", 5, "$42/hr", ["Java", "SQL", "AWS"], "unknown", "Internship"),
        ("Juniper Grid", "Data Engineering Intern", "Austin, Texas, United States; Denver, Colorado, United States",
         "https://jobs.example.com/juniper/7", 20, "", ["Python", "Spark", "SQL"], "yes", "Internship"),
        ("Fernhill Labs", "Machine Learning Intern, PhD", "Seattle, Washington, United States",
         "https://jobs.example.com/fernhill/3", 28, "$62/hr", ["PyTorch", "Python"], "unknown", "Internship"),
        ("Copperline", "Hardware Test Intern", "San Jose, California, United States",
         "https://jobs.example.com/copperline/9", 30, "", ["Verilog"], "citizens-only", "Internship"),
        ("Ostrava Systems", "Software Intern", "Prague, Czechia", "https://jobs.example.com/ostrava/2", 40, "",
         ["Go"], "unknown", "Internship"),
    ]
    return {"jobs": [
        {"company": c, "title": t, "location": loc, "url": url, "posted_at": _ago(h).isoformat(), "posted_at_source": "exact",
         "salary": pay, "skills": skills, "sponsorship": visa, "program": program}
        for c, t, loc, url, h, pay, skills, visa, program in rows
    ]}


def _simplify(rows: list[tuple]) -> list[dict]:
    return [
        {"company_name": c, "title": t, "locations": places, "url": url, "date_posted": int(_ago(h).timestamp()),
         "active": True, "is_visible": True, "degrees": []}
        for c, t, places, url, h in rows
    ]


def _answers() -> dict[str, str]:
    return {
        jobs.ZERO2SUDO.data_url: json.dumps([
            {"company": "Meridian Pay", "role": "Software Engineering Intern", "location": "New York, NY",
             "link": "https://jobs.example.com/meridian/12", "date_seen": _ago(6).date().isoformat()},
        ]),
        jobs.LIVE.data_url: json.dumps(_live()),
        jobs.SIMPLIFY.data_url: json.dumps(_simplify([
            ("Harbor Robotics", "Software Engineering Intern, Fleet", ["Pittsburgh, PA"], "https://jobs.example.com/harbor/4", 26),
            ("Saltmarsh Games", "Gameplay Engineering Intern", ["Remote in USA"], "https://jobs.example.com/saltmarsh/8", 24 * 9),
        ])),
        jobs.NEW_GRAD.data_url: json.dumps(_simplify([
            ("Quarry Cloud", "Software Engineer, New Grad", ["San Francisco, CA"], "https://jobs.example.com/quarry/5", 30),
        ])),
        jobs.VANSH.data_url: "[]",
    }


def _fetch_text(url: str) -> str:
    try:
        return _answers()[url]
    except KeyError:
        raise jobs.JobsError("offline", "Could not reach GitHub.") from None


def _read_posting(url: str) -> postings.Posting | None:
    if url == READABLE:
        return postings.Posting(role="Software Engineer Intern, Platform", company="Larkspur Freight", text=POSTING)
    return None


def _read_page(url: str, *_args, **_kwargs):
    raise ReadError("http", "That page could not be read.")


def install() -> None:
    jobs.fetch_text = _fetch_text
    postings.read = _read_posting
    web.read_url = _read_page
    assert quick_add.postings is postings and quick_add.web is web
