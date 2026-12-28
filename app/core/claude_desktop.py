"""Connecting the Claude desktop app to Tailor, so a chat there can work on the resumes kept here.

Claude reads a settings file that lists local servers to start. Connecting
adds one entry, ``tailor``, that starts this app with ``--mcp`` (see
``app/mcp_server.py``). Everything else in the file is kept, and a copy of the
file as it was is left beside it.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

CONFIG = "claude_desktop_config.json"
NAME = "tailor"


class ConnectError(Exception):
    pass


def config_dirs() -> list[Path]:
    """The folders Claude may keep its settings in on this computer, the one it reads first."""
    if sys.platform == "darwin":
        return [Path.home() / "Library" / "Application Support" / "Claude"]
    if sys.platform == "win32":
        out = []
        # The installed-from-Store build reads its own copy of AppData.
        packages = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "Packages"
        if packages.is_dir():
            for package in sorted(packages.glob("*Claude*")):
                folder = package / "LocalCache" / "Roaming" / "Claude"
                if folder.is_dir():
                    out.append(folder)
        out.append(Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / "Claude")
        return out
    return [Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "Claude"]


def server_entry() -> dict:
    """How Claude starts the server: this app with ``--mcp``."""
    env = {"TAILOR_DATA_DIR": os.environ["TAILOR_DATA_DIR"]} if os.environ.get("TAILOR_DATA_DIR") else {}
    if getattr(sys, "frozen", False):
        entry = {"command": sys.executable, "args": ["--mcp"]}
    else:
        root = str(Path(__file__).resolve().parents[2])
        entry = {"command": sys.executable, "args": ["-m", "app.main", "--mcp"]}
        env["PYTHONPATH"] = root
    return {**entry, "env": env} if env else entry


def _read(path: Path) -> dict:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return {}
    except OSError as e:
        raise ConnectError(f"Could not read Claude's settings: {e}") from e
    if not text.strip():
        return {}
    try:
        data = json.loads(text)
    except ValueError as e:
        raise ConnectError(f"Claude's settings file isn't valid JSON, so it was left alone: {path}") from e
    if not isinstance(data, dict) or not isinstance(data.get("mcpServers", {}), dict):
        raise ConnectError(f"Claude's settings file isn't laid out as expected, so it was left alone: {path}")
    return data


def _write(path: Path, data: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.is_file():
            shutil.copyfile(path, path.with_name(CONFIG + ".before-tailor"))
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    except OSError as e:
        raise ConnectError(f"Could not save Claude's settings: {e}") from e


def _installed() -> list[Path]:
    return [d for d in config_dirs() if d.is_dir()]


def status() -> dict:
    """Whether the Claude app is here, and whether it's set up to start Tailor from where it is now."""
    folders = _installed()
    connected = current = False
    for folder in folders:
        try:
            entry = _read(folder / CONFIG).get("mcpServers", {}).get(NAME)
        except ConnectError:
            continue
        connected = connected or entry is not None
        current = current or entry == server_entry()
    return {
        "installed": bool(folders),
        "connected": connected,
        # The entry points at another copy of the app, such as one that was moved or updated.
        "outdated": connected and not current,
        "path": str(folders[0] / CONFIG) if folders else None,
    }


def connect() -> dict:
    exe = sys.executable
    if sys.platform == "darwin" and ("/AppTranslocation/" in exe or exe.startswith("/Volumes/")):
        raise ConnectError("Move Tailor to your Applications folder and open it from there first.")
    folders = _installed()
    if not folders:
        raise ConnectError("The Claude desktop app wasn't found on this computer. Install it, open it once, then try again.")
    for folder in folders:
        data = _read(folder / CONFIG)
        data.setdefault("mcpServers", {})[NAME] = server_entry()
        _write(folder / CONFIG, data)
    return status()


def disconnect() -> dict:
    for folder in _installed():
        data = _read(folder / CONFIG)
        if data.get("mcpServers", {}).pop(NAME, None) is not None:
            _write(folder / CONFIG, data)
    return status()
