"""Measure linked WAVs and save safe, player-only loudness gains.

No audio is transcoded, copied, renamed, or moved. The output updates only
Iris's SQLite metadata so the app can level playback through Web Audio.
"""

from __future__ import annotations

import argparse
import math
import sqlite3
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from analyze_wav_loudness import DEFAULT_FFMPEG, measure


APP_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DB = APP_DIR / "library_clean.db"
TARGET_LUFS = -12.0
TRUE_PEAK_CEILING = -1.0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Scan Iris WAV loudness for playback-only matching.")
    parser.add_argument("--database", type=Path, default=DEFAULT_DB)
    parser.add_argument("--ffmpeg", type=Path, default=DEFAULT_FFMPEG)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--limit", type=int, default=0, help="Limit uncached files for a pilot run (0 = all).")
    parser.add_argument("--rescan", action="store_true", help="Measure even files whose size and timestamp have not changed.")
    parser.add_argument("--active-only", action="store_true", help="Measure non-archived songs only.")
    return parser.parse_args()


def file_key(path: str) -> str:
    return str(Path(path).resolve()).casefold()


def safe_gain_db(lufs: float, true_peak: float) -> float:
    """Aim at -12 LUFS but never push a file past -1 dBTP on playback."""
    desired = TARGET_LUFS - lufs
    peak_limited = TRUE_PEAK_CEILING - true_peak
    return round(max(-20.0, min(20.0, min(desired, peak_limited))), 2)


def ensure_loudness_columns(db: sqlite3.Connection) -> None:
    columns = {row[1] for row in db.execute("PRAGMA table_info(songs)")}
    required = {
        "loudness_lufs": "REAL",
        "loudness_true_peak": "REAL",
        "playback_gain_db": "REAL NOT NULL DEFAULT 0",
        "loudness_scanned_at": "TEXT",
        "loudness_file_size": "INTEGER",
        "loudness_file_mtime_ns": "INTEGER",
    }
    for name, definition in required.items():
        if name not in columns:
            db.execute(f"ALTER TABLE songs ADD COLUMN {name} {definition}")
    db.execute("CREATE INDEX IF NOT EXISTS idx_songs_loudness_scan ON songs(audio_file_present, loudness_scanned_at)")
    db.commit()


def main() -> None:
    args = parse_args()
    if not args.database.is_file():
        raise SystemExit(f"Iris database not found: {args.database}")
    if not args.ffmpeg.is_file():
        raise SystemExit(f"FFmpeg not found: {args.ffmpeg}")

    # Keep a single background scanner per database, including across app restarts.
    scan_lock = open(str(args.database) + '.loudness.lock', 'a+b')
    if scan_lock.seek(0, 2) == 0:
        scan_lock.write(b'0')
        scan_lock.flush()
    scan_lock.seek(0)
    try:
        import msvcrt
        msvcrt.locking(scan_lock.fileno(), msvcrt.LK_NBLCK, 1)
    except ImportError:
        import fcntl
        fcntl.flock(scan_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print('A loudness scan is already running for this database.', flush=True)
        scan_lock.close()
        return

    db = sqlite3.connect(args.database, timeout=30)
    db.row_factory = sqlite3.Row
    ensure_loudness_columns(db)
    rows = db.execute(
        "SELECT id, audio_file_path, loudness_file_size, loudness_file_mtime_ns, loudness_scanned_at "
        "FROM songs WHERE audio_file_present = 1 AND COALESCE(TRIM(audio_file_path), '') <> ''"
        + (" AND COALESCE(is_archived,0)=0" if args.active_only else "")
    ).fetchall()

    groups: dict[str, dict] = {}
    for row in rows:
        path = Path(row["audio_file_path"])
        try:
            stat = path.stat()
        except OSError:
            continue
        key = file_key(str(path))
        group = groups.setdefault(key, {"path": path, "size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "ids": [], "cached": True})
        group["ids"].append(row["id"])
        if args.rescan or row["loudness_file_size"] != stat.st_size or row["loudness_file_mtime_ns"] != stat.st_mtime_ns or not row["loudness_scanned_at"]:
            group["cached"] = False

    pending = [group for group in groups.values() if not group["cached"]]
    pending.sort(key=lambda item: str(item["path"]).casefold())
    if args.limit:
        pending = pending[:args.limit]
    print(f"{len(groups)} distinct linked WAVs; {len(pending)} need measurement. WAV files remain untouched.", flush=True)

    measured = failed = updated = 0
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        futures = {executor.submit(measure, args.ffmpeg, group["path"]): group for group in pending}
        for number, future in enumerate(as_completed(futures), start=1):
            group = futures[future]
            result = future.result()
            try:
                lufs = float(result["input_i"])
                true_peak = float(result["input_tp"])
                if not math.isfinite(lufs) or not math.isfinite(true_peak):
                    raise ValueError("non-finite loudness result")
            except (KeyError, TypeError, ValueError):
                failed += 1
                print(f"[{number}/{len(pending)}] FAILED {group['path'].name}: {result.get('error') or 'no usable loudness data'}", flush=True)
                continue
            gain = safe_gain_db(lufs, true_peak)
            try:
                current = group['path'].stat()
                if current.st_size != group['size'] or current.st_mtime_ns != group['mtime_ns']:
                    raise OSError('Audio changed during measurement')
            except OSError:
                failed += 1
                print(f"[{number}/{len(pending)}] CHANGED: retry on next scan",flush=True)
                continue
            placeholders = ", ".join("?" for _ in group["ids"])
            changed = db.execute(
                "UPDATE songs SET loudness_lufs = ?, loudness_true_peak = ?, playback_gain_db = ?, "
                "loudness_scanned_at = CURRENT_TIMESTAMP, loudness_file_size = ?, loudness_file_mtime_ns = ? "
                f"WHERE id IN ({placeholders}) AND REPLACE(audio_file_path, CHAR(92), '/') = ? COLLATE NOCASE",
                [lufs, true_peak, gain, group["size"], group["mtime_ns"], *group["ids"], str(group['path']).replace('\\','/')],
            )
            db.commit()
            measured += 1
            updated += changed.rowcount
            print(f"[{number}/{len(pending)}] {group['path'].name}: {lufs:.2f} LUFS, {gain:+.2f} dB playback gain", flush=True)

    db.close()
    print(f"Finished: {measured} WAVs measured, {updated} song records updated, {failed} failures.", flush=True)


if __name__ == "__main__":
    main()
