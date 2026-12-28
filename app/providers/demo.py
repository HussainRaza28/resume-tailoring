"""The offline Demo provider.

It answers from the request itself, with no key and no network, so the app can
be tried (and tested end to end) on any computer. It knows a few requests by
their wording and says so when it doesn't know one. The interface labels it
"Demo".
"""

from __future__ import annotations

import re

from app.providers.base import CompletionRequest, DeltaSink, Provider, RawReply, Usage, to_json_text

# Openers that say what a team did instead of what the person did.
_VAGUE = {"Worked with ": "Worked alongside ", "Helped with ": "Supported ", "Helped ": "Supported ",
          "Responsible for ": "Handled ", "Assisted ": "Supported ", "Was part of ": "Worked in "}

# "change May 2027 to December 2027", "replace X with Y"
_CHANGE = re.compile(r"^\s*(?:please\s+)?(?:change|replace|swap)\s+(.+?)\s+(?:to|with|for)\s+(.+?)\s*\.?\s*$", re.IGNORECASE | re.DOTALL)
_REMOVE = re.compile(r"^\s*(?:please\s+)?(?:remove|delete|cut|drop)\s+(.+?)\s*\.?\s*$", re.IGNORECASE | re.DOTALL)
_ITEM = re.compile(r"\\resumeItem\{(.*)\}\s*$", re.MULTILINE)

# Stream in pieces this long, so the live view has something to show.
_CHUNK = 48


class DemoProvider(Provider):
    kind = "demo"
    label = "Offline demo"

    def __init__(self) -> None:
        super().__init__("demo")

    def _send(self, request: CompletionRequest, on_delta: DeltaSink) -> RawReply:
        if request.step == "chat":
            reply = _chat(request)
        elif request.step == "chat_fix":
            reply = {"edits": []}
        elif request.step == "suggest_facts":
            reply = {"facts": [{"text": t, "quote": t} for t in _sentences_with_numbers(request.user)]}
        elif request.step == "read_job":
            lines = [line.strip() for line in _between(request.user, "pasted").splitlines() if line.strip()]
            reply = {"company": "", "role": lines[0][:80] if lines else "", "url": "", "posting": "\n".join(lines)}
        else:
            raise ValueError(f"the Demo provider has no reply for {request.step!r}")

        text = to_json_text(reply)
        for i in range(0, len(text), _CHUNK):
            on_delta(text[i : i + _CHUNK])
        # Roughly four characters per token.
        usage = Usage(input_tokens=(len(request.context) + len(request.user)) // 4, output_tokens=len(text) // 4)
        return RawReply(text=text, usage=usage, model=self.model)


def _between(message: str, tag: str) -> str:
    m = re.search(rf"<{tag}(?: [^>]*)?>\n(.*?)\n</{tag}>", message, re.DOTALL)
    return m.group(1) if m else ""


def _answer(reply: str, edits: list[dict] | None = None) -> dict:
    return {"reply": reply, "edits": edits or [], "remember": [], "may_run_longer": False}


def _chat(request: CompletionRequest) -> dict:
    source = _between(request.user, "current_source")
    said = request.user.rsplit("The person says:\n", 1)[-1]
    change = _CHANGE.match(said)
    if change:
        old, new = change.group(1).strip(" \"'"), change.group(2).strip(" \"'")
        if source.count(old) == 1:
            return _answer(f"Done. {old} is now {new}.", [{"find": old, "replace": new}])
        return _answer(f"I couldn't find \"{old}\" in one place on your resume, so nothing changed.")
    remove = _REMOVE.match(said)
    if remove:
        wanted = remove.group(1).strip(" \"'").lower()
        found = [m for m in _ITEM.finditer(source) if wanted in m.group(1).lower()]
        if len(found) == 1:
            return _answer("Removed that line.", [{"find": found[0].group(0), "replace": ""}])
        return _answer("I couldn't tell which line you mean, so nothing changed.")
    if "tailor" in said.lower():
        edits = []
        for m in _ITEM.finditer(source):
            opener = next((o for o in _VAGUE if m.group(1).startswith(o)), None)
            if opener:
                new = _VAGUE[opener] + m.group(1)[len(opener):]
                edits.append({"find": m.group(0), "replace": m.group(0).replace(m.group(1), new, 1)})
        if edits:
            return _answer(
                f"I reworded {len(edits)} line(s) that opened with something vague. **This is the offline demo**, so "
                "that is all it can do. Pick a model in Settings for real advice.", edits,
            )
    return _answer(
        "This is the offline demo. It can tailor vague openers, or follow \"change X to Y\" and \"remove X\". "
        "Pick a model in Settings to have a real conversation."
    )


def _sentences_with_numbers(message: str, limit: int = 5) -> list[str]:
    """Sentences in the <document> part of a message that contain a number: the demo's facts."""
    pieces = re.split(r"(?<=[.!?])\s+|\n+", _between(message, "document"))
    found = [p.strip().rstrip(".") for p in pieces if any(c.isdigit() for c in p) and len(p.split()) >= 4]
    return found[:limit]
