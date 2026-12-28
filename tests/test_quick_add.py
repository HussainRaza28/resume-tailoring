"""Saving a job from a link, a caption or a screenshot, and reading a posting from its link."""

import json

import pytest

from app.importers import postings, quick_add, web
from app.importers.files import ReadError
from app.importers.quick_add import FoundJob, company_from_url, links, read_link, title_parts, unwrap
from tests.fake_provider import FakeProvider
from tests.test_bridge import Harness, ready, use  # noqa: F401  (ready is a fixture)
from tests.test_bridge import h  # noqa: F401

INSTAGRAM = "https://l.instagram.com/?u=https%3A%2F%2Fjob-boards.greenhouse.io%2Fclear%2Fjobs%2F8507036%3Fgh_src%3Dabc&e=AT0x"
TIKTOK = "https://www.tiktok.com/link/v2?aid=1988&lang=en&scene=bio_url&target=https%3A%2F%2Fjobs.lever.co%2Fnewco%2F1234"


def test_links_from_social_apps_are_unwrapped():
    assert unwrap(INSTAGRAM) == "https://job-boards.greenhouse.io/clear/jobs/8507036?gh_src=abc"
    assert unwrap(TIKTOK) == "https://jobs.lever.co/newco/1234"
    assert unwrap("jobs.example.com/1") == "https://jobs.example.com/1"
    assert unwrap("https://www.tiktok.com/@zero2sudo") == "https://www.tiktok.com/@zero2sudo", "not a redirect"


def test_links_are_found_in_a_caption():
    text = f"NEW ROLES 🔥 apply: {INSTAGRAM}, also www.example.com/careers. And https://a.example/x) https://a.example/x"
    assert links(text) == [
        "https://job-boards.greenhouse.io/clear/jobs/8507036?gh_src=abc", "https://www.example.com/careers", "https://a.example/x"]


@pytest.mark.parametrize(("url", "name"), [
    ("https://job-boards.greenhouse.io/clear/jobs/1", "Clear"),
    ("https://boards.greenhouse.io/embed/job_app?for=acme-corp&token=1", "Acme Corp"),
    ("https://jobs.lever.co/newco/1", "Newco"),
    ("https://jobs.ashbyhq.com/OpenRoad/1", "OpenRoad"),
    ("https://nvidia.wd5.myworkdayjobs.com/en-US/Site/job/1", "Nvidia"),
    ("https://careers-acme.icims.com/jobs/1", "Acme"),
    ("https://acme.example/jobs/1", ""),
])
def test_the_company_is_read_from_the_address(url, name):
    assert company_from_url(url) == name


def test_page_titles_split_into_role_and_company():
    assert title_parts("Job Application for Software Intern at Acme") == ("Software Intern", "Acme")
    assert title_parts("Acme - Software Engineer Intern | Careers") == ("Software Engineer Intern", "Acme")
    assert title_parts("Careers") == ("Careers", "")


# -- reading a posting --------------------------------------------------------------


@pytest.fixture
def boards(monkeypatch):
    """The job boards' public data, answered from here."""
    pages = {}

    def answer(url):
        if url not in pages:
            raise ReadError("http", "The job board answered with HTTP 404.")
        return pages[url]

    monkeypatch.setattr(postings, "_json", answer)
    monkeypatch.setattr(web, "fetch", lambda url: (_ for _ in ()).throw(ReadError("http", "no")))
    return pages


def test_greenhouse(boards):
    boards["https://boards-api.greenhouse.io/v1/boards/clear/jobs/8507036"] = {
        "title": "AI Intern", "company_name": "CLEAR", "content": "&lt;p&gt;Build things &amp;amp; ship.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;/ul&gt;"}
    job = read_link(INSTAGRAM)
    assert (job.company, job.role) == ("CLEAR", "AI Intern")
    assert job.posting == "Build things & ship.\n- Python"


def test_lever_ashby_smartrecruiters_and_workday(boards):
    uid = "6839db90-003c-4d0c-811a-f1bfebca53db"
    boards[f"https://api.lever.co/v0/postings/newco/{uid}"] = {
        "text": "SWE Intern", "descriptionPlain": "About us", "lists": [{"text": "You have", "content": "<li>Go</li>"}]}
    boards["https://api.ashbyhq.com/posting-api/job-board/goaly"] = {
        "jobs": [{"id": "other", "title": "No"}, {"id": uid, "title": "Applied AI Intern", "descriptionPlain": "Do AI"}]}
    boards["https://api.smartrecruiters.com/v1/companies/Acme/postings/123"] = {
        "name": "Intern", "company": {"name": "Acme Inc"}, "jobAd": {"sections": {"jobDescription": {"title": "Job", "text": "<p>Work</p>"}}}}
    boards["https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/Site/job/US/Intern_JR1"] = {
        "jobPostingInfo": {"title": "GPU Intern", "jobDescription": "<p>Chips</p>"}, "hiringOrganization": {"name": "NVIDIA"}}
    lever = read_link(f"https://jobs.lever.co/newco/{uid}/apply")
    assert (lever.role, lever.posting) == ("SWE Intern", "About us\n\nYou have\n- Go")
    assert read_link(f"https://jobs.ashbyhq.com/goaly/{uid}").role == "Applied AI Intern"
    assert read_link("https://jobs.smartrecruiters.com/Acme/123-intern").posting == "Job\nWork"
    workday = read_link("https://nvidia.wd5.myworkdayjobs.com/en-US/Site/job/US/Intern_JR1?source=x")
    assert (workday.company, workday.role, workday.posting) == ("NVIDIA", "GPU Intern", "Chips")


def test_a_boards_odd_spaces_and_blank_lines_are_cleaned_up(boards):
    uid = "0" * 8 + "-0000-0000-0000-" + "0" * 12
    boards[f"https://api.lever.co/v0/postings/newco/{uid}"] = {
        "text": "SWE Intern", "descriptionPlain": "About us\n\u00a0\n\n\nWe\u00a0make  maps", "lists": [], "additionalPlain": "",
    }
    assert read_link(f"https://jobs.lever.co/newco/{uid}").posting == "About us\n\nWe make maps"


def test_other_sites_are_read_from_their_search_engine_data():
    data = {"@type": "JobPosting", "title": "Intern", "hiringOrganization": {"name": "Acme"}, "description": "<p>Hello</p>"}
    page = f'<script type="application/ld+json">{json.dumps({"@graph": [{"@type": "WebPage"}, data]})}</script>'
    found = postings.job_posting_data(page)
    assert (found.role, found.company, found.text) == ("Intern", "Acme", "Hello")
    assert postings.job_posting_data("<script type='application/ld+json'>{bad</script>") is None


def test_a_page_that_cannot_be_read_still_gives_the_link(boards, monkeypatch):
    def blocked(_url):
        raise ReadError("http", "The page answered with HTTP 403.")

    monkeypatch.setattr(web, "read_url", blocked)
    assert read_link("https://jobs.lever.co/newco/1234") == FoundJob(company="Newco", url="https://jobs.lever.co/newco/1234")
    # A page built in the browser has almost no text, so it isn't taken for the posting.
    monkeypatch.setattr(web, "read_url", lambda url: web.Page(url=url, title="Intern at Acme", text="Loading"))
    assert read_link("https://acme.example/1") == FoundJob(company="Acme", role="Intern", url="https://acme.example/1")


# -- through the bridge --------------------------------------------------------------


def test_pasting_links_saves_each_job_once(ready, monkeypatch):  # noqa: F811
    monkeypatch.setattr(quick_add, "read_link", lambda url: FoundJob(company="Clear", role="Intern", url=url, posting="Needs Go"))
    saved = ready.ok("quick_add", text=f"{INSTAGRAM} {TIKTOK}")
    assert [a["status"] for a in saved] == ["saved", "saved"]
    assert saved[1]["url"] == "https://jobs.lever.co/newco/1234"
    ready.ok("quick_add", text=TIKTOK)
    assert len(ready.ok("list_applications")) == 2
    opened = ready.ok("open_application", appId=saved[0]["id"])
    assert ready.ok("workspace", doc=opened["run_id"])["posting"] == "Needs Go", "the posting was kept with the link"


def test_a_whole_posting_is_saved_without_asking_a_model(ready):  # noqa: F811
    text = "Data Intern, Summer 2027\nAbout Newco\n" + "We build things with Python and SQL. " * 15 + "https://newco.example/jobs/3"
    [app] = ready.ok("quick_add", text=text)
    assert (app["company"], app["role"], app["url"]) == ("Newco", "Data Intern, Summer 2027", "https://newco.example/jobs/3")
    opened = ready.ok("open_application", appId=app["id"])
    assert ready.ok("workspace", doc=opened["run_id"])["posting"] == text


def test_a_screenshot_is_read_by_the_model(ready, monkeypatch):  # noqa: F811
    p = use(ready, FakeProvider().reply("read_job", {"company": "Newco", "role": "SWE Intern", "url": "", "posting": "Python"}), monkeypatch)
    [app] = ready.ok("quick_add", images=[{"media_type": "image/png", "data": "aGk="}])
    assert (app["company"], app["role"], app["status"]) == ("Newco", "SWE Intern", "saved")
    assert len(p.calls[0].images) == 1


def test_a_link_the_model_made_up_is_dropped(ready, monkeypatch):  # noqa: F811
    use(ready, FakeProvider().reply("read_job", {"company": "Newco", "role": "", "url": "https://newco.example/jobs", "posting": ""}), monkeypatch)
    [app] = ready.ok("quick_add", text="Newco is hiring interns, link in bio")
    assert app["url"] == ""
    assert ready.err("quick_add", text="  ")["kind"] == "invalid"


def test_text_without_a_job_says_so(ready, monkeypatch):  # noqa: F811
    use(ready, FakeProvider().reply("read_job", {"company": "", "role": "", "url": "", "posting": ""}), monkeypatch)
    assert ready.err("quick_add", text="follow for more")["kind"] == "empty"
