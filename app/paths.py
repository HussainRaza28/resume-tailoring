"""Where Tailor keeps its files. The app and the chat connection both start here, so they open the same data."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

APP_NAME = "Tailor"


def app_support_dir() -> Path:
    """The OS's folder for app data: Application Support on a Mac, AppData on Windows."""
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    elif sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    return base / APP_NAME


def location_file() -> Path:
    """Records a data folder the user chose. It sits outside the data folder, so it can be found first."""
    return app_support_dir() / "location.json"


def default_data_dir(location: Path | None = None) -> Path:
    """Where private data lives.

    In order: ``TAILOR_DATA_DIR`` if set (for development), the folder chosen in
    Settings, then ``private`` in the OS app-data folder.
    """
    override = os.environ.get("TAILOR_DATA_DIR")
    if override:
        return Path(override)
    location = location or location_file()
    try:
        chosen = json.loads(location.read_text(encoding="utf-8")).get("data_dir")
        if chosen:
            return Path(chosen)
    except (OSError, ValueError):
        pass
    return app_support_dir() / "private"
