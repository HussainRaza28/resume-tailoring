"""Talk to a packaged Tailor the way a chat app does: start it with --mcp and use its pipes.

    python packaging/check_connection.py dist/Tailor/Tailor.exe

The Windows app has no console, and Python then starts without standard input
and output unless they're opened by hand, so only the packaged app can show
whether this works.
"""

from __future__ import annotations

import json
import subprocess
import sys

ASK = [
    {"jsonrpc": "2.0", "id": 1, "method": "initialize",
     "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "check", "version": "1"}}},
    {"jsonrpc": "2.0", "method": "notifications/initialized"},
    {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
]


def main(program: str) -> None:
    sent = "".join(json.dumps(m) + "\n" for m in ASK).encode()
    # Closing the input ends the conversation, and the app has to quit by itself.
    done = subprocess.run([program, "--mcp"], input=sent, capture_output=True, timeout=60, check=False)
    replies = [json.loads(line) for line in done.stdout.decode("utf-8").splitlines() if line.strip()]
    print(done.stderr.decode("utf-8", "replace"))
    assert done.returncode == 0, f"it ended with code {done.returncode}"
    assert [r["id"] for r in replies] == [1, 2], replies
    names = [t["name"] for t in replies[1]["result"]["tools"]]
    assert "edit_resume" in names, names
    print(f"{replies[0]['result']['serverInfo']}: {', '.join(names)}")


if __name__ == "__main__":
    main(sys.argv[1])
