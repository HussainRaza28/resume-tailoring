"""The wording check. Phrases already in the line are the person's own and pass."""

from app.core.style import check_wording


def test_plain_lines_pass():
    clean = "Added liveness and readiness health checks in Go to 4 components so failing parts restart automatically"
    assert check_wording(clean, "") == []


def test_stock_words_are_named_once_they_are_new():
    for text in ["Leveraged Go", "seamless restarts", "a robust agent", "Spearheaded testing", "delved into logs"]:
        assert check_wording(text, ""), text
        assert check_wording(text, text) == [], text


def test_dashes_and_contrasts():
    assert check_wording("Built the agent — it restarts itself", "")
    assert check_wording("Not just a dashboard, but a full monitoring tool", "")
    assert check_wording("Ran pages 1–3 of the report", "") == []
    assert check_wording("Built a self-healing agent for real-time logs", "") == []
