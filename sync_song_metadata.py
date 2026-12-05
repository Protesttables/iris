"""
Sync scraped Suno metadata into the Suno Library app database.

This importer is intentionally conservative:
- It scans every .txt info/lyrics file under the X: library's Lyrics folder.
- A song_library_exports JSON can still be imported manually with --source.
- It treats the metadata Artist field as the Suno source account.
- It uses title prefixes only to prefill blank/unassigned artist fields.
- Existing rows are updated only where fields are blank unless --overwrite is used.
- Unmatched metadata files are inserted with clean titles and any prefix-based artist hint.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from app import DB_PATH, ensure_schema, lyrics_library_root, detect_explicit
from sync_audio_library import PREFIX_TO_ARTIST, normalize_title


APP_DIR = Path(__file__).resolve().parent
ROOT_DIR = APP_DIR.parent.parent  # apps/iris -> Suno Song Library folder
# Lyrics/info TXT files live on X: next to the music (X:\\...\\Lyrics, every subfolder).
METADATA_DIR = Path(lyrics_library_root())
EXPORT_DIR = ROOT_DIR / "song_library_exports"
IMPORT_BATCH = "song_metadata_json"
TITLE_PREFIX_TO_ARTIST = {
    **PREFIX_TO_ARTIST,
    "STILLWATER PACE": "Stillwater Pace",
    "PROTEST V": "Protest V",
    "AMIAS VOSS": "Amias Voss",
    "NEUTRAL": "Neutral",
}
TITLE_PREFIX_PATTERN = (
    r"(STILLWATER PACE|PROTEST V|AMIAS VOSS|NEUTRAL|BDZ|SP|PV|AV|N)"
    r"\s*(?:[:\-_]|\u2014|\u2013|—|–)"
)


@dataclass(frozen=True)
class SongMetadata:
    path: Path
    title: str
    title_artist_hint: str
    source_account: str
    musical_key: str
    style_description: str
    lyrics: str
    suno_id: str
    generated_at: str
    exact_id_only: bool = False


def clean_text(value: str) -> str:
    text = (value or "").replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    return text.strip()


def strip_style_marker(value: str) -> str:
    text = clean_text(value)
    lines = text.splitlines()
    if lines and lines[0].strip().lower() == "[style]":
        return clean_text("\n".join(lines[1:]))
    return text


def clean_import_title(value: str) -> tuple[str, str]:
    title = clean_text(value).replace("_", " ")
    # Some scraped titles carry a junk tail like "Shellborn------------9/1/26".
    title = re.sub(r"\s*-{3,}.*$", "", title).strip()
    match = re.match(rf"^{TITLE_PREFIX_PATTERN}\s*(.+)$", title, flags=re.I)
    if not match:
        return title, ""
    prefix = match.group(1).upper()
    clean_title = clean_text(match.group(2).replace("_", " "))
    return clean_title, TITLE_PREFIX_TO_ARTIST.get(prefix, "")


def metadata_files() -> list[Path]:
    if not METADATA_DIR.exists():
        return []
    files: list[Path] = []
    for root, _, filenames in os.walk(METADATA_DIR):
        root_path = Path(root)
        for filename in filenames:
            path = root_path / filename
            if path.suffix.lower() == ".txt":
                files.append(path)
    return sorted(files, key=lambda p: str(p.relative_to(METADATA_DIR)).lower())


def latest_json_database() -> Path | None:
    if not EXPORT_DIR.exists():
        return None
    files = sorted(
        EXPORT_DIR.glob("song_metadata_database_*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return files[0] if files else None


def single_line(text: str, label: str) -> str:
    prefix = f"{label}:"
    for line in text.splitlines():
        if line.startswith(prefix):
            return clean_text(line[len(prefix):])
    return ""


def section_after(text: str, marker: str) -> str:
    idx = text.find(marker)
    if idx == -1:
        return ""
    start = idx + len(marker)
    # These metadata .txt files append more sections after "--- Lyrics ---"
    # (a "Cover Art URL:" line, then a "--- Raw API Response ---" JSON dump).
    # Without an end boundary, that trailing content used to get slurped
    # straight into the lyrics field. Stop at the first of these markers,
    # or at any subsequent "--- Section ---" header, whichever comes first.
    end_candidates = [
        pos for pos in (
            text.find("\nCover Art URL:", start),
            text.find("\n--- Raw API Response", start),
            text.find("\n--- ", start),
        )
        if pos != -1
    ]
    end = min(end_candidates) if end_candidates else len(text)
    return text[start:end]


def prompt_block(text: str) -> str:
    prompt_idx = text.find("Prompt:")
    if prompt_idx == -1:
        return ""
    start = prompt_idx + len("Prompt:")
    end_candidates = [
        idx for idx in (
            text.find("\n\nTrack ID:", start),
            text.find("\nTrack ID:", start),
            text.find("\n\n--- Lyrics ---", start),
        )
        if idx != -1
    ]
    end = min(end_candidates) if end_candidates else len(text)
    return strip_style_marker(text[start:end])


def parse_metadata_file(path: Path) -> SongMetadata | None:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    title, title_artist_hint = clean_import_title(single_line(text, "Title"))
    if not title:
        return None

    lyrics = section_after(text, "--- Lyrics ---")
    generated = single_line(text, "Generated")

    return SongMetadata(
        path=path,
        title=title,
        title_artist_hint=title_artist_hint,
        source_account=single_line(text, "Artist"),
        musical_key=single_line(text, "Key"),
        style_description=prompt_block(text),
        lyrics=clean_text(lyrics),
        suno_id=single_line(text, "Track ID"),
        generated_at=generated,
        exact_id_only=single_line(text, "Match Policy") == "exact_suno_id",
    )


def parse_metadata_record(record: dict[str, object], database_path: Path) -> SongMetadata | None:
    title, title_artist_hint = clean_import_title(str(record.get("title") or ""))
    if not title:
        return None

    metadata_file = clean_text(str(record.get("metadata_file") or ""))
    path = METADATA_DIR / metadata_file if metadata_file else database_path

    return SongMetadata(
        path=path,
        title=title,
        title_artist_hint=title_artist_hint,
        source_account=clean_text(str(record.get("source_account") or "")),
        musical_key=clean_text(str(record.get("key") or "")),
        style_description=clean_text(str(record.get("style_description") or "")),
        lyrics=clean_text(str(record.get("lyrics") or "")),
        suno_id=clean_text(str(record.get("track_id") or record.get("suno_id") or "")),
        generated_at=clean_text(str(record.get("generated_at") or "")),
        exact_id_only=record.get("match_policy") == "exact_suno_id",
    )


def parsed_metadata_database(database_path: Path) -> tuple[list[SongMetadata], Counter]:
    stats: Counter = Counter()
    with database_path.open("r", encoding="utf-8") as handle:
        records = json.load(handle)

    parsed: list[SongMetadata] = []
    if not isinstance(records, list):
        stats["parse_skipped"] += 1
        stats["metadata_records_scanned"] = 0
        return parsed, stats

    for record in records:
        if not isinstance(record, dict):
            stats["parse_skipped"] += 1
            continue
        meta = parse_metadata_record(record, database_path)
        if not meta:
            stats["parse_skipped"] += 1
            continue
        parsed.append(meta)

    stats["metadata_records_scanned"] = len(records)
    stats["metadata_source_json"] = 1
    return parsed, stats


def parsed_metadata_files() -> tuple[list[SongMetadata], Counter]:
    stats: Counter = Counter()
    parsed: list[SongMetadata] = []
    for path in metadata_files():
        meta = parse_metadata_file(path)
        if not meta:
            stats["parse_skipped"] += 1
            continue
        parsed.append(meta)
    stats["metadata_files_scanned"] = len(parsed) + stats["parse_skipped"]
    stats["metadata_source_text_files"] = 1
    return parsed, stats


def parsed_metadata(
    source_path: Path | None = None, *, prefer_text_files: bool = False
) -> tuple[list[SongMetadata], Counter]:
    if source_path:
        return parsed_metadata_database(source_path)

    if prefer_text_files:
        # Always scan the live Song Database folder directly, so newly
        # scraped .txt files are picked up immediately without needing
        # someone to first regenerate a song_library_exports JSON file.
        return parsed_metadata_files()

    latest = latest_json_database()
    if latest:
        return parsed_metadata_database(latest)

    return parsed_metadata_files()


def build_maps(conn: sqlite3.Connection) -> tuple[dict[str, sqlite3.Row], dict[str, list[sqlite3.Row]]]:
    rows = conn.execute(
        """
        SELECT id, title, style_description, lyrics, source_account, assigned_artist, reason,
               suno_id, suno_source_files, suno_import_batch
          FROM songs
        """
    ).fetchall()
    by_suno_id: dict[str, sqlite3.Row] = {}
    by_title: dict[str, list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        suno_id = (row["suno_id"] or "").strip()
        if suno_id:
            by_suno_id[suno_id] = row
        by_title[normalize_title(row["title"])].append(row)
    return by_suno_id, by_title


def value_should_update(existing: str | None, incoming: str, overwrite: bool) -> bool:
    if not incoming:
        return False
    if overwrite:
        return (existing or "") != incoming
    return not (existing or "").strip()


def metadata_source_note(meta: SongMetadata) -> str:
    try:
        rel_path = str(meta.path.relative_to(METADATA_DIR))
    except ValueError:
        rel_path = str(meta.path)
    parts = [f"metadata_file={rel_path}"]
    if meta.musical_key:
        parts.append(f"key={meta.musical_key}")
    if meta.generated_at:
        parts.append(f"generated={meta.generated_at}")
    return "\n".join(parts)


def update_existing(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    meta: SongMetadata,
    *,
    dry_run: bool,
    overwrite: bool,
    stats: Counter,
) -> None:
    updates: dict[str, str | int] = {}
    clean_existing_title, _ = clean_import_title(row["title"] or "")
    if (
        (row["reason"] or "") == "Imported from scraped Suno metadata."
        and clean_existing_title
        and clean_existing_title != (row["title"] or "")
        and clean_existing_title == meta.title
    ):
        updates["title"] = meta.title
    if value_should_update(row["style_description"], meta.style_description, overwrite):
        updates["style_description"] = meta.style_description
    if value_should_update(row["lyrics"], meta.lyrics, overwrite):
        updates["lyrics"] = meta.lyrics
        updates["explicit"] = int(detect_explicit(meta.lyrics))
    if value_should_update(row["source_account"], meta.source_account, overwrite):
        updates["source_account"] = meta.source_account
    if (
        meta.title_artist_hint
        and (row["assigned_artist"] or "").strip() in {"", "Unassigned"}
    ):
        updates["assigned_artist"] = meta.title_artist_hint
    if value_should_update(row["suno_id"], meta.suno_id, overwrite=False):
        updates["suno_id"] = meta.suno_id
    if value_should_update(row["suno_source_files"], metadata_source_note(meta), overwrite=False):
        updates["suno_source_files"] = metadata_source_note(meta)
    if value_should_update(row["suno_import_batch"], IMPORT_BATCH, overwrite=False):
        updates["suno_import_batch"] = IMPORT_BATCH

    if not updates:
        stats["existing_unchanged"] += 1
        return

    stats["existing_updated"] += 1
    for column in updates:
        stats[f"field_{column}_updated"] += 1

    if dry_run:
        return

    set_sql = ", ".join([f"{column} = ?" for column in updates])
    conn.execute(
        f"UPDATE songs SET {set_sql}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        list(updates.values()) + [row["id"]],
    )


def insert_metadata_song(
    conn: sqlite3.Connection,
    meta: SongMetadata,
    *,
    dry_run: bool,
) -> None:
    if dry_run:
        return None

    cursor = conn.execute(
        """
        INSERT INTO songs
            (title, style_description, lyrics, explicit, version, source_account,
             assigned_artist, reason, suno_id, suno_source_files, suno_import_batch)
        VALUES (?, ?, ?, ?, 'Unknown', ?,
                ?, ?, ?, ?, ?)
        """,
        [
            meta.title,
            meta.style_description,
            meta.lyrics,
            int(detect_explicit(meta.lyrics)),
            meta.source_account,
            meta.title_artist_hint or "Unassigned",
            "Imported from scraped Suno metadata.",
            meta.suno_id,
            metadata_source_note(meta),
            IMPORT_BATCH,
        ],
    )
    return cursor.lastrowid


def sync(
    dry_run: bool = True,
    overwrite: bool = False,
    source_path: Path | None = None,
    *,
    prefer_text_files: bool = True,
    insert_missing: bool = False,
) -> Counter:
    """Fill blank details on songs that already exist.

    Metadata with no matching song is skipped unless insert_missing is set. Iris only
    tracks songs that have an audio file, so a bare Suno record never becomes an entry.
    """
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    ensure_schema(conn)

    parsed, stats = parsed_metadata(source_path, prefer_text_files=prefer_text_files)
    by_suno_id, by_title = build_maps(conn)
    seen_suno_ids: set[str] = set()
    metadata_title_counts = Counter(normalize_title(meta.title) for meta in parsed)

    for meta in parsed:
        row = None
        if meta.suno_id:
            if meta.suno_id in seen_suno_ids:
                stats["duplicate_metadata_track_ids"] += 1
                continue
            seen_suno_ids.add(meta.suno_id)
            row = by_suno_id.get(meta.suno_id)

        if row:
            stats["matched_by_suno_id"] += 1
            update_existing(conn, row, meta, dry_run=dry_run, overwrite=overwrite, stats=stats)
            continue

        # A curated export can contain new recordings with old catalog titles.
        # Keep that batch pending until its exact recording is linked to audio.
        if meta.exact_id_only:
            stats["pending_exact_suno_id"] += 1
            continue

        norm_title = normalize_title(meta.title)
        if metadata_title_counts[norm_title] > 1:
            stats["metadata_title_conflicts_skipped"] += 1
            continue

        matches = by_title.get(norm_title, [])
        if len(matches) == 1:
            stats["matched_by_title"] += 1
            update_existing(conn, matches[0], meta, dry_run=dry_run, overwrite=overwrite, stats=stats)
            continue
        if len(matches) > 1:
            stats["title_conflicts_skipped"] += 1
            continue

        if not insert_missing:
            stats["skipped_no_audio_metadata"] += 1
            continue
        stats["inserted_from_metadata"] += 1
        new_id = insert_metadata_song(conn, meta, dry_run=dry_run)
        stats.setdefault("inserted_songs", []).append(
            {"id": new_id, "title": meta.title, "artist": meta.title_artist_hint or "Unassigned"}
        )

    if not dry_run:
        conn.commit()

    stats["total_db_rows_after_sync"] = conn.execute("SELECT COUNT(*) FROM songs").fetchone()[0]
    stats["run_at"] = datetime.now().isoformat(timespec="seconds")
    conn.close()
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="Sync scraped Suno metadata into library_clean.db.")
    parser.add_argument("--execute", action="store_true", help="Apply changes. Omit for dry run.")
    parser.add_argument(
        "--source",
        type=Path,
        help="Path to a song_metadata_database_*.json file. Defaults to the newest export.",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Replace existing lyrics/style/source fields. Default only fills blanks.",
    )
    parser.add_argument(
        "--insert-missing",
        action="store_true",
        help="Also create entries for metadata with no matching song (no audio file). Off by default.",
    )
    args = parser.parse_args()

    stats = sync(dry_run=not args.execute, overwrite=args.overwrite, source_path=args.source,
                 insert_missing=args.insert_missing)
    mode = "EXECUTE" if args.execute else "DRY RUN"
    if args.overwrite:
        mode += " + OVERWRITE"
    print(f"Song metadata sync: {mode}")
    for key in sorted(stats):
        print(f"{key}: {stats[key]}")


if __name__ == "__main__":
    main()
