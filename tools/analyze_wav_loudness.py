"""Read-only loudness sampling for Iris's managed WAV library.

The script never edits audio. It measures integrated loudness with FFmpeg's
loudnorm filter and writes a CSV report, which can later drive a copied-only
normalization pass.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from env_config import env_path  # noqa: E402  (loads .env)

DEFAULT_LIBRARY = env_path('SUNO_AUDIO_LIBRARY_ROOT', Path('.'))
_ffmpeg_env = os.environ.get('IRIS_FFMPEG', '').strip() or shutil.which('ffmpeg') or 'ffmpeg'
DEFAULT_FFMPEG = Path(_ffmpeg_env)
TARGET = "I=-12:TP=-1:LRA=11:print_format=json"
FIELDS = ("file", "input_i", "input_tp", "input_lra", "input_thresh", "target_offset", "normalization_type", "error")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Measure WAV loudness without modifying audio.")
    parser.add_argument("--library", type=Path, default=DEFAULT_LIBRARY)
    parser.add_argument("--ffmpeg", type=Path, default=DEFAULT_FFMPEG)
    parser.add_argument("--sample", type=int, default=24, help="Number of randomly selected WAVs to measure (0 = all).")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--seed", type=int, default=20260908)
    parser.add_argument("--report", type=Path, required=True)
    return parser.parse_args()


def measure(ffmpeg: Path, wav: Path) -> dict[str, str]:
    command = [str(ffmpeg), "-hide_banner", "-nostats", "-threads", "1", "-filter_threads", "1", "-i", str(wav), "-af", f"loudnorm={TARGET}", "-f", "null", "-"]
    flags = getattr(subprocess,'CREATE_NO_WINDOW',0) | getattr(subprocess,'BELOW_NORMAL_PRIORITY_CLASS',0)
    try:
        result = subprocess.run(command, capture_output=True, text=True, errors="replace", check=False, timeout=600, creationflags=flags)
    except (OSError,subprocess.TimeoutExpired) as exc:
        return {'file':str(wav),'error':str(exc)}
    match = re.search(r"\{\s*\"input_i\".*?\n\}", result.stderr, flags=re.DOTALL)
    if result.returncode or not match:
        detail = (result.stderr.strip().splitlines() or ["FFmpeg did not return loudness data"])[-1]
        return {"file": str(wav), "error": detail[:400]}
    data = json.loads(match.group(0))
    return {"file": str(wav), **{field: str(data.get(field, "")) for field in FIELDS if field != "file" and field != "error"}, "error": ""}


def main() -> None:
    args = parse_args()
    if not args.ffmpeg.is_file():
        raise SystemExit(f"FFmpeg not found: {args.ffmpeg}")
    wavs = sorted(path for path in args.library.glob("*.wav") if path.is_file())
    if not wavs:
        raise SystemExit(f"No WAV files found in: {args.library}")
    if args.sample > 0 and args.sample < len(wavs):
        wavs = random.Random(args.seed).sample(wavs, args.sample)
        wavs.sort()

    args.report.parent.mkdir(parents=True, exist_ok=True)
    print(f"Measuring {len(wavs)} WAVs; originals remain untouched.")
    rows: list[dict[str, str]] = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        futures = {executor.submit(measure, args.ffmpeg, wav): wav for wav in wavs}
        for index, future in enumerate(as_completed(futures), start=1):
            row = future.result()
            rows.append(row)
            status = row.get("input_i") or "ERROR"
            print(f"[{index}/{len(wavs)}] {Path(row['file']).name}: {status} LUFS")

    rows.sort(key=lambda row: row["file"].lower())
    with args.report.open("w", newline="", encoding="utf-8") as report:
        writer = csv.DictWriter(report, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    successful = [float(row["input_i"]) for row in rows if row.get("input_i")]
    if successful:
        print(f"Report: {args.report}")
        print(f"Measured {len(successful)} songs at {datetime.now().isoformat(timespec='seconds')}")
        print(f"Integrated loudness range: {min(successful):.2f} to {max(successful):.2f} LUFS")


if __name__ == "__main__":
    main()
