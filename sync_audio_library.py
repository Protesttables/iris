"""
Sync audio_library files into the Suno Library app database.

This is intentionally conservative:
- It never deletes rows.
- It uses filename prefixes only to prefill unassigned artist fields.
- New audio files are added with a clean title and any prefix-based artist hint.
- Existing DB rows are marked as present when a recursively scanned audio file title matches, ignoring artist prefixes.
"""

from __future__ import annotations

import argparse
import os
import re
import sqlite3
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

from app import DB_PATH, ensure_schema


APP_DIR = Path(__file__).resolve().parent
ROOT_DIR = APP_DIR.parent.parent  # apps/iris -> Suno Song Library folder
AUDIO_DIR = ROOT_DIR / "audio_library"

AUDIO_EXTENSIONS = {
    ".mp3",
    ".wav",
    ".flac",
    ".m4a",
    ".aac",
    ".ogg",
    ".opus",
    ".wma",
    ".aiff",
    ".aif",
}

PREFIX_TO_ARTIST = {
    "SP": "Stillwater Pace",
    "PV": "Protest V",
    "AV": "Amias Voss",
    "BDZ": "BDZ",
    "N": "Neutral",
}
PREFIX_PATTERN = r"(SP|PV|AV|BDZ|N)\s*(?:[:\-_]|\u2014|\u2013|—|–)"


def normalize_title(value: str) -> str:
    text = str(value or "")
    text = re.sub(r"\.[^.]+$", "", text)
    text = re.sub(rf"^{PREFIX_PATTERN}\s*", "", text, flags=re.I)
    text = text.replace("_", " ")
    text = re.sub(r"\s+", " ", text).strip().lower()
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def parse_filename(path: Path) -> tuple[str, str]:
    stem = path.stem.strip()
    match = re.match(rf"^{PREFIX_PATTERN}\s*(.+)$", stem, flags=re.I)
    if match:
        return match.group(1).upper(), match.group(2).strip().replace("_", " ")
    return "", stem.replace("_", " ")


def audio_files() -> list[Path]:
    if not AUDIO_DIR.exists():
        return []
    files: list[Path] = []
    for root, _, filenames in os.walk(AUDIO_DIR):
        root_path = Path(root)
        for filename in filenames:
            path = root_path / filename
            if path.suffix.lower() in AUDIO_EXTENSIONS:
                files.append(path)
    return sorted(
        files,
        key=lambda p: str(p.relative_to(AUDIO_DIR)).lower(),
    )


def build_db_title_map(conn: sqlite3.Connection) -> dict[str, list[sqlite3.Row]]:
    rows = conn.execute("SELECT id, title, assigned_artist FROM songs WHERE COALESCE(audio_link_blocked, 0) = 0").fetchall()
    by_norm: dict[str, list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        by_norm[normalize_title(row["title"])].append(row)
    return by_norm


def sync(dry_run: bool = True) -> Counter:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    ensure_schema(conn)

    now = datetime.now().isoformat(timespec="seconds")
    files = audio_files()
    by_norm = build_db_title_map(conn)
    stats: Counter = Counter()

    if not dry_run:
        conn.execute(
            "UPDATE songs SET audio_file_present = 0, audio_file_last_seen = NULL"
        )

    for path in files:
        prefix, title = parse_filename(path)
        norm = normalize_title(path.name)
        matches = by_norm.get(norm, [])
        possible_artist = PREFIX_TO_ARTIST.get(prefix, "")
        audio_path = str(path)

        if matches:
            stats["matched_audio_files"] += 1
            if len(matches) > 1:
                stats["multi_match_titles"] += 1
            for row in matches:
                stats["db_rows_marked_present"] += 1
                artist_is_unassigned = (row["assigned_artist"] or "").strip() in {
                    "",
                    "Unassigned",
                }
                if possible_artist and artist_is_unassigned:
                    stats["db_rows_artist_prefilled"] += 1
                if not dry_run:
                    conn.execute(
                        """
                        UPDATE songs
                           SET audio_file_path = ?,
                               audio_file_name = ?,
                               audio_file_present = 1,
                               audio_file_last_seen = ?,
                               assigned_artist = CASE
                                   WHEN ? != ''
                                    AND (assigned_artist IS NULL OR assigned_artist = '' OR assigned_artist = 'Unassigned')
                                   THEN ?
                                   ELSE assigned_artist
                               END,
                               updated_at = CURRENT_TIMESTAMP
                         WHERE id = ?
                        """,
                        [audio_path, path.name, now, possible_artist, possible_artist, row["id"]],
                    )
            continue

        stats["inserted_from_audio"] += 1
        assigned_artist = possible_artist or "Unassigned"
        note = "Imported from audio_library. "
        if possible_artist:
            note += f"Filename prefix suggested initial assignment: {prefix}/{possible_artist}."
        else:
            note += "No trusted filename prefix; pending Suno/manual review."

        if not dry_run:
            conn.execute(
                """
                INSERT INTO songs
                    (title, style_description, lyrics, version, source_account,
                     assigned_artist, reason, audio_file_path, audio_file_name,
                     audio_file_present, audio_file_last_seen)
                VALUES (?, '', '', 'Unknown', '',
                        ?, ?, ?, ?, 1, ?)
                """,
                [title, assigned_artist, note, audio_path, path.name, now],
            )

    if not dry_run:
        conn.commit()

    stats["audio_files_scanned"] = len(files)
    stats["db_rows_missing_audio_after_sync"] = conn.execute(
        "SELECT COUNT(*) FROM songs WHERE audio_file_present IS NULL OR audio_file_present = 0"
    ).fetchone()[0]
    stats["total_db_rows_after_sync"] = conn.execute(
        "SELECT COUNT(*) FROM songs"
    ).fetchone()[0]

    conn.close()
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="Sync audio_library files into library_clean.db.")
    parser.add_argument("--execute", action="store_true", help="Apply changes. Omit for dry run.")
    args = parser.parse_args()

    stats = sync(dry_run=not args.execute)
    mode = "EXECUTE" if args.execute else "DRY RUN"
    print(f"Audio library sync: {mode}")
    for key in sorted(stats):
        print(f"{key}: {stats[key]}")


if __name__ == "__main__":
    main()
