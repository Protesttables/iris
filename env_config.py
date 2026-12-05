"""Load optional local .env values and resolve configurable paths.

This module is imported for side effect: it calls load_dotenv() on import so
SUNO_AUDIO_LIBRARY_ROOT, SUNO_CLIPS_ROOT, and IRIS_FFMPEG are available from a
gitignored .env file. No secrets belong in the repo; copy .env.example to .env.
"""
from __future__ import annotations

import os
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent


def load_dotenv(path: Path | None = None) -> None:
    path = Path(path) if path else APP_DIR / '.env'
    if not path.is_file():
        return
    for raw in path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, _, value = line.partition('=')
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


def env_path(name: str, default: Path) -> Path:
    value = os.environ.get(name, '').strip()
    return Path(value) if value else Path(default)


load_dotenv()
