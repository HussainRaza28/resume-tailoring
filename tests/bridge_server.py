"""An HTTP front for the real Python bridge, for developing and testing the interface in a browser.

`npm run dev` and the browser tests (ui/e2e) stand in for pywebview by sending
each `call` here. The reply is one JSON object per line: the streamed events as
they happen, then the result. Each path has a backend of its own (/call,
/some-test), made on its first call, so tests can run side by side. Job lists and postings are made up (sample_web),
so nothing here reaches the internet. The app itself never runs a server.

    uv run python -m tests.bridge_server --port 4174
"""

from __future__ import annotations

import argparse
import json
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue

from app.backend import Backend
from app.bridge import Bridge
from app.core.db import Db
from app.core.secrets import MemoryStore
from tests import sample_web

SAMPLE = Path(__file__).parent / "fixtures" / "sample_resume.tex"


def make_bridge(resume: bool = True) -> tuple[Bridge, dict[str, Queue]]:
    data_dir = Path(tempfile.mkdtemp(prefix="tailor-e2e-")) / "private"
    streams: dict[str, Queue] = {}

    def emit(channel: str, event: dict) -> None:
        if channel in streams:
            streams[channel].put({"channel": channel, "event": event})

    backend = Backend(data_dir, Db(":memory:"), MemoryStore(), emit=emit)
    bridge = Bridge(backend)
    if resume:
        bridge.call("import_base_resume", {"path": str(SAMPLE)})
    bridge.call("set_setting", {"key": "provider", "value": "demo"})
    bridge.call("set_setting", {"key": "export_dir", "value": str(data_dir.parent / "exports")})
    (data_dir.parent / "exports").mkdir()
    return bridge, streams


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=4174)
    port = parser.parse_args().port
    sample_web.install()
    backends: dict[str, tuple[Bridge, dict[str, Queue]]] = {}
    making = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def _headers(self, status: int) -> None:
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("access-control-allow-origin", "*")
            self.send_header("access-control-allow-headers", "content-type")
            self.end_headers()

        def do_OPTIONS(self) -> None:
            self._headers(204)

        def do_GET(self) -> None:  # the test runner checks this to know the server is up
            self._headers(200)
            self.wfile.write(b"{}")

        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            with making:
                if self.path not in backends:
                    backends[self.path] = make_bridge(resume="no-resume" not in self.path)
            bridge, streams = backends[self.path]
            args = body.get("args") or {}
            channel = str(args.get("onEvent") or uuid.uuid4())
            lines = streams.setdefault(channel, Queue())
            worker = threading.Thread(target=lambda: lines.put({"reply": bridge.call(body["command"], args)}))
            worker.start()
            try:
                self._headers(200)
                while True:
                    line = lines.get()
                    self.wfile.write(json.dumps(line).encode() + b"\n")
                    self.wfile.flush()
                    if "reply" in line:
                        break
            except (BrokenPipeError, ConnectionResetError):
                pass  # the page that asked has already closed
            finally:
                worker.join()
                streams.pop(channel, None)

        def log_message(self, *_args) -> None:
            pass

    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
