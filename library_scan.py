"""Launch-time library scan: pull new audio and lyrics/info files from X: into the database.

Runs in the background after the window opens. Everything it finds is written
to a startup report (app_metadata 'startup_report') that the app shows once.
It only adds songs and fills blank fields; it never overwrites decisions,
releases, or existing lyrics/style.
"""
from __future__ import annotations

from datetime import datetime

from app import (app, get_db, reconcile_metadata_markers, rescan_audio_library,
                 rollback_renames, save_startup_report)
from sync_song_metadata import sync as sync_metadata


def _now() -> str:
    return datetime.now().isoformat(timespec='seconds')


def run_library_scan(sync_enabled: bool = True) -> dict:
    started = _now()
    with app.app_context():
        save_startup_report(get_db(), {'status': 'running', 'started_at': started, 'seen': True})

    errors: list[str] = []
    audio: dict = {}
    try:
        with app.app_context():
            audio = rescan_audio_library(get_db())
    except Exception as exc:  # noqa: BLE001 - never block the app over a scan
        errors.append(f'Audio scan failed: {exc}')

    meta: dict = {}
    if sync_enabled:
        try:
            meta = sync_metadata(dry_run=False, overwrite=False)
        except Exception as exc:  # noqa: BLE001
            errors.append(f'Lyrics/info sync failed: {exc}')
        marker_moves = []
        try:
            with app.app_context():
                db = get_db()
                marker_moves = reconcile_metadata_markers(db)
                db.commit()
        except Exception as exc:  # noqa: BLE001
            with app.app_context():
                get_db().rollback()
            rollback_renames(marker_moves)
            errors.append(f'Metadata marker update failed: {exc}')

    new_audio = audio.get('discovered_songs', [])
    new_info = meta.get('inserted_songs', [])
    attached = audio.get('lyrics_attached', [])
    report = {
        'status': 'done',
        'started_at': started,
        'finished_at': _now(),
        'new_audio_count': len(new_audio),
        'new_audio_songs': new_audio[:50],
        'new_info_count': len(new_info),
        'new_info_songs': new_info[:50],
        'lyrics_attached': len(attached),
        'lyrics_attached_songs': attached[:50],
        'details_filled': int(meta.get('existing_updated', 0)),
        'artists_from_title': int(meta.get('field_assigned_artist_updated', 0)),
        'relinked': int(audio.get('relinked', 0)),
        'missing': int(audio.get('still_missing', 0)),
        'ambiguous_skipped': int(meta.get('title_conflicts_skipped', 0)) + int(meta.get('metadata_title_conflicts_skipped', 0)),
        'files_scanned': {'audio': int(audio.get('checked', 0)), 'info': int(meta.get('metadata_files_scanned', 0))},
        'errors': errors,
    }
    newsworthy = any(report[k] for k in ('new_audio_count', 'new_info_count', 'lyrics_attached',
                                         'details_filled', 'relinked', 'missing', 'errors'))
    report['seen'] = not newsworthy
    with app.app_context():
        save_startup_report(get_db(), report)
    return report
