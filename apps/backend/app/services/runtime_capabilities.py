from __future__ import annotations

import sys

from app.config import get_settings


def windows_cpu_only() -> bool:
    return sys.platform == "win32" or get_settings().runtime_platform == "windows"


def unqualified_windows_engine(engine: str) -> str:
    return f"{engine} is not yet qualified for Windows CPU."
