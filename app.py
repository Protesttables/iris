"""
app.py - Iris local web server
Run:  python app.py
Then open:  http://localhost:5000
"""

import sqlite3
import base64
import csv
import ctypes
import json
import os
import re
import subprocess
import threading
import time
import webbrowser
import mimetypes
import posixpath
import shlex
from collections import Counter
from datetime import date, datetime, time as datetime_time, timedelta, timezone
from flask import Flask, render_template, jsonify, request, g, send_file
from sorter import suggest_artist
from metadata_comparison import register_metadata_comparison
from env_config import APP_DIR, env_path

app = Flask(__name__)
SCHEMA_LOCK = threading.Lock()
DB_PATH = os.path.join(os.path.dirname(__file__), 'library_clean.db')
# The managed, flat catalog. Original/source folders stay untouched by review actions.
# Set SUNO_AUDIO_LIBRARY_ROOT in .env (see .env.example); otherwise use ./audio-library.
DEFAULT_AUDIO_LIBRARY_ROOT = str(env_path('SUNO_AUDIO_LIBRARY_ROOT', APP_DIR / 'audio-library'))
AUDIO_LIBRARY_ROOT = os.path.abspath(DEFAULT_AUDIO_LIBRARY_ROOT)
# Finished clips live beside the song library, never inside it: Library Scan treats every
# audio file under AUDIO_LIBRARY_ROOT as a song.
DEFAULT_CLIPS_ROOT = str(env_path('SUNO_CLIPS_ROOT', os.path.join(os.path.dirname(AUDIO_LIBRARY_ROOT), 'Suno Clips')))
CLIPS_ROOT = os.path.abspath(DEFAULT_CLIPS_ROOT)
AUDIO_EXTENSIONS = {
    '.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus',
    '.wma', '.aiff', '.aif'
}

# Songs on v4 and earlier are "legacy"
IS_LEGACY = "CASE WHEN version IN ('v3', 'v3.5', 'v4', 'Unknown') THEN 1 ELSE 0 END"

# Title sorts cover the whole result set; IDs keep equal titles stable across pages.
VALID_SORTS = {
    'title':      'title COLLATE NOCASE ASC, id ASC',
    'title_desc': 'title COLLATE NOCASE DESC, id ASC',
    'version':    'version ASC, title COLLATE NOCASE ASC',
    'favorites':  '(' + IS_LEGACY + ') ASC, is_favorite DESC, title COLLATE NOCASE ASC',
    'added_newest': 'CASE WHEN first_seen_at IS NULL THEN 1 ELSE 0 END, first_seen_at DESC, id DESC',
    'added_oldest': 'CASE WHEN first_seen_at IS NULL THEN 1 ELSE 0 END, first_seen_at ASC, id ASC',
}

ALL_ARTISTS = ['Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral', 'Unassigned']
ASSIGNED_ARTISTS = ['Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral']
REVIEW_ASSIGNABLE_ARTISTS = {'Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral'}
ARTIST_FILE_PREFIXES = {
    'Stillwater Pace': 'SP',
    'Amias Voss': 'AV',
    'Protest V': 'PV',
    'Neutral': 'N',
}
RENAMABLE_ARTISTS = set(REVIEW_ASSIGNABLE_ARTISTS)
ARTIST_FILENAME_PREFIX_RE = re.compile(r'^\s*(?:SP|AV|PV|N)\s*-\s*', re.IGNORECASE)
ASSIGNED_ARTIST_SQL = "('" + "', '".join(ASSIGNED_ARTISTS) + "')"
TRACKER_ARTIST_MAP = {
    'SP': 'Stillwater Pace',
    'AV': 'Amias Voss',
    'PV': 'Protest V',
    'N': 'Neutral',
    'NEUTRAL': 'Neutral',
    'STILLWATER PACE': 'Stillwater Pace',
    'AMIAS VOSS': 'Amias Voss',
    'PROTEST V': 'Protest V',
}
TITLE_PREFIX_RE = re.compile(r'^\s*(SP|PV|AV|N)\s*(?:[:\-_]|—|–)\s*', re.IGNORECASE)
METADATA_MISSING = (
    "CASE WHEN "
    "title IS NULL OR TRIM(title) = '' OR "
    "style_description IS NULL OR TRIM(style_description) = '' OR LOWER(TRIM(style_description)) = '[style]' OR "
    "lyrics IS NULL OR TRIM(lyrics) = '' OR "
    "version IS NULL OR TRIM(version) = '' OR version = 'Unknown' OR "
    "source_account IS NULL OR TRIM(source_account) = '' OR "
    "LOWER(TRIM(source_account)) IN ('audio_library_sync', 'manual') OR "
    "LOWER(TRIM(source_account)) GLOB '*_all_liked.txt' OR "
    "LOWER(TRIM(source_account)) GLOB '*.wav' OR "
    "LOWER(TRIM(source_account)) GLOB '*.mp3' OR "
    "LOWER(TRIM(source_account)) GLOB '*.flac' OR "
    "LOWER(TRIM(source_account)) GLOB '*.m4a' OR "
    "LOWER(TRIM(source_account)) GLOB '*.aac' OR "
    "LOWER(TRIM(source_account)) GLOB '*.ogg' OR "
    "LOWER(TRIM(source_account)) GLOB '*.opus' OR "
    "LOWER(TRIM(source_account)) GLOB '*.wma' OR "
    "LOWER(TRIM(source_account)) GLOB '*.aiff' OR "
    "LOWER(TRIM(source_account)) GLOB '*.aif' OR "
    "assigned_artist IS NULL OR TRIM(assigned_artist) = '' OR assigned_artist = 'Unassigned' OR "
    "assigned_artist NOT IN " + ASSIGNED_ARTIST_SQL + " "
    "THEN 1 ELSE 0 END"
)
ACTIVE_MISSING_INFO = "(" + METADATA_MISSING + ") = 1 AND audio_file_present = 1"
LEGACY_NOT_DOWNLOADED = "audio_file_present IS NULL OR audio_file_present = 0"
# These records have audio, but their review metadata is incomplete or a WAV is
# still linked to competing style/lyric records. Keep them out of the normal
# listening queue until the metadata is resolved; no file is moved or changed.
METADATA_NEEDS_REVIEW = "(" \
    "COALESCE(TRIM(style_description), '') = '' OR " \
    "COALESCE(TRIM(lyrics), '') = '' OR " \
    "LOWER(COALESCE(audio_file_path, '')) IN (" \
        "SELECT LOWER(COALESCE(conflict.audio_file_path, '')) FROM songs AS conflict " \
        "WHERE conflict.audio_file_present = 1 AND COALESCE(conflict.is_archived, 0) = 0 " \
        "AND COALESCE(TRIM(conflict.audio_file_path), '') <> '' " \
        "GROUP BY LOWER(conflict.audio_file_path) " \
        "HAVING COUNT(*) > 1 AND metadata_conflict(conflict.style_description, conflict.lyrics) = 1" \
    ")" \
")"
PER_PAGE = 60
REVIEW_STATUSES = {'unreviewed', 'active', 'hold'}
ARCHIVE_REASONS = {
    'Not for active catalog',
    'Duplicate or weaker version',
    'Experimental/reference',
    'Rights concern',
    'Trashed on phone',
    'Other',
}


class ManagedLibraryFileError(RuntimeError):
    """A safe media operation could not be completed without risking a file."""


def lyrics_library_root():
    return os.path.join(AUDIO_LIBRARY_ROOT, 'Lyrics')


def archive_library_root():
    return os.path.join(AUDIO_LIBRARY_ROOT, 'Archive')


def archive_audio_root():
    return os.path.join(archive_library_root(), 'Music')


def archive_lyrics_root():
    return os.path.join(archive_library_root(), 'Lyrics')


def review_queue_audio_root():
    return os.path.join(AUDIO_LIBRARY_ROOT, 'Review Queue')


def needs_review_audio_root():
    return os.path.join(AUDIO_LIBRARY_ROOT, 'Needs Review')


def copyright_audio_root():
    """Songs with a rights problem. Tucked away: never scanned into the
    library, never queued for review, never offered for release."""
    return os.path.join(AUDIO_LIBRARY_ROOT, 'Copyright Music')


def copyright_path_sql():
    root = os.path.normpath(copyright_audio_root()).replace('\\', '/').casefold()
    return audio_path_sql() + ' GLOB ?', [root + '/*']


def song_location(song):
    """Which part of the X: library a song lives in, for the Library list."""
    def norm(path):
        return os.path.normpath(path or '').replace('\\', '/').casefold()
    path = norm(song.get('audio_file_path'))
    if path and path.startswith(norm(copyright_audio_root()) + '/'):
        return 'copyright'
    if song.get('is_archived'):
        return 'archive'
    if not song.get('audio_file_present'):
        return 'no_audio'
    if path.startswith(norm(review_queue_audio_root()) + '/'):
        return 'review_queue'
    if path.startswith(norm(needs_review_audio_root()) + '/'):
        return 'needs_review'
    root = norm(AUDIO_LIBRARY_ROOT)
    if path.startswith(root + '/') and '/' not in path[len(root) + 1:]:
        return 'library'
    return 'other'


def scan_skips_folder(path):
    """Folders the X: walks leave alone: Archive and Copyright Music."""
    key = path_key(path)
    return key in (path_key(archive_library_root()), path_key(copyright_audio_root()))


def audio_path_sql():
    """Normalized SQL expression for a managed audio path."""
    return "LOWER(REPLACE(TRIM(COALESCE(audio_file_path, '')), CHAR(92), '/'))"


def folder_filter_sql(folder):
    """Return a SQL predicate for one visible managed-audio folder."""
    path_sql = audio_path_sql()
    root = os.path.normpath(AUDIO_LIBRARY_ROOT).replace('\\', '/').casefold()
    if folder == 'all_songs':
        copyright_sql, copyright_params = copyright_path_sql()
        return 'NOT (' + copyright_sql + ')', copyright_params
    if folder == 'library':
        # Root only: queued, needs-review, archive, and any future child
        # folders are deliberately separate from the reviewed Library view.
        return (
            f"{path_sql} GLOB ? AND INSTR(SUBSTR({path_sql}, ?), '/') = 0",
            [root + '/*', len(root) + 2],
        )
    roots = {
        'review_queue': review_queue_audio_root(),
        'needs_review': needs_review_audio_root(),
        'archive': archive_audio_root(),
        'copyright': copyright_audio_root(),
    }
    target = roots.get(folder)
    if not target:
        raise ValueError('Invalid folder view.')
    normalized = os.path.normpath(target).replace('\\', '/').casefold()
    return path_sql + ' GLOB ?', [normalized + '/*']


TRAILING_SUNO_ID_RE = re.compile(
    r'\s*[\[(]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\])]?\s*$',
    re.IGNORECASE,
)


def clean_title_value(value):
    text = re.sub(TITLE_PREFIX_RE, '', (value or '').strip())
    # Suno downloads are named "Title [uuid].wav"; the id is not part of the title.
    text = re.sub(TRAILING_SUNO_ID_RE, '', text)
    return re.sub(r'\s+', ' ', text).strip()


def normalize_match_title(value):
    return re.sub(r'[^a-z0-9]+', '', clean_title_value(value).lower())


def map_tracker_artist(value):
    text = (value or '').strip()
    if not text:
        return 'Unassigned'
    return TRACKER_ARTIST_MAP.get(text.upper(), text if text in ALL_ARTISTS else 'Unassigned')


def release_status_value(release_date, is_uploaded=0):
    if not release_date or not is_uploaded:
        return 'Unscheduled'
    return 'Released' if release_date <= date.today().isoformat() else 'Scheduled'


def clean_archive_reason(value):
    reason = (value or 'Not for active catalog').strip()
    if reason not in ARCHIVE_REASONS:
        raise ValueError('Invalid archive reason.')
    return reason


def clean_review_status(value):
    status = (value or '').strip().lower()
    if status not in REVIEW_STATUSES:
        raise ValueError('Review status must be unreviewed, active, or hold.')
    return status


REVIEW_UNDO_FIELDS = (
    'id', 'is_archived', 'archive_reason', 'archived_at',
    'review_status', 'reviewed_at', 'needs_review_since_at', 'is_standout', 'is_favorite',
)


def review_undo_snapshot(db, song_ids):
    """Return only the decision state that Undo is permitted to restore."""
    ids = sorted(set(song_ids))
    if not ids:
        return []
    placeholders = ', '.join('?' for _ in ids)
    rows = db.execute(
        'SELECT id, COALESCE(is_archived, 0) AS is_archived, archive_reason, archived_at, '
        "COALESCE(review_status, 'unreviewed') AS review_status, reviewed_at, needs_review_since_at, "
        'COALESCE(is_standout, 0) AS is_standout, COALESCE(is_favorite, 0) AS is_favorite '
        'FROM songs WHERE id IN (' + placeholders + ') ORDER BY id', ids,
    ).fetchall()
    return [{
        'id': row['id'],
        'is_archived': int(row['is_archived']),
        'archive_reason': row['archive_reason'],
        'archived_at': row['archived_at'],
        'review_status': row['review_status'],
        'reviewed_at': row['reviewed_at'],
        'needs_review_since_at': row['needs_review_since_at'],
        'is_standout': int(row['is_standout']),
        'is_favorite': int(row['is_favorite']),
    } for row in rows]


def record_review_undo(db, action_type, primary_song_id, before, after):
    """Append a reversible review decision within the caller's transaction."""
    if before == after:
        return None
    cur = db.execute(
        'INSERT INTO review_undo_actions '
        '(action_type, primary_song_id, before_json, after_json) VALUES (?, ?, ?, ?)',
        [action_type, primary_song_id, json.dumps(before), json.dumps(after)],
    )
    return cur.lastrowid


def latest_review_undo(db):
    return db.execute(
        'SELECT * FROM review_undo_actions WHERE undone_at IS NULL ORDER BY id DESC LIMIT 1'
    ).fetchone()


def review_undo_payload(db, action=None):
    action = action or latest_review_undo(db)
    if not action:
        return {'available': False}
    before = json.loads(action['before_json'])
    after = json.loads(action['after_json'])
    current = review_undo_snapshot(db, [item['id'] for item in after])
    # Older undo entries predate newer decision fields. Compare only the
    # fields that entry recorded, while new entries still protect the date.
    if len(current) != len(after) or any(
        {key: now.get(key) for key in saved} != saved
        for now, saved in zip(current, after)
    ):
        return {
            'available': False,
            'conflicted': True,
            'error': 'A newer review decision changed this song, so Undo will not overwrite it.',
        }
    title = db.execute('SELECT title FROM songs WHERE id = ?', [action['primary_song_id']]).fetchone()
    labels = {
        'keep': 'Keep', 'maybe': 'Maybe', 'standout_on': 'Keep + 🔥',
        'standout_off': 'Remove 🔥', 'archive': 'Archive',
    }
    return {
        'available': True,
        'action_id': action['id'],
        'action': action['action_type'],
        'label': labels.get(action['action_type'], 'Review decision'),
        'primary_song_id': action['primary_song_id'],
        'title': title['title'] if title else 'song',
        'song_ids': [item['id'] for item in after],
    }


def archive_song_ids(db, song_ids, reason):
    """Archive database records and move their exact X: media pairs together."""
    ids = sorted(set(song_ids))
    if not ids:
        raise ValueError('Select at least one song.')

    placeholders = ', '.join('?' for _ in ids)
    rows = db.execute(
        'SELECT id, title, release_tracking_enabled, audio_file_path, audio_file_name, '
        'COALESCE(is_archived, 0) AS is_archived '
        'FROM songs WHERE id IN (' + placeholders + ')',
        ids,
    ).fetchall()
    found = {row['id'] for row in rows}
    missing = [song_id for song_id in ids if song_id not in found]
    if missing:
        raise LookupError('Song not found: ' + ', '.join(str(song_id) for song_id in missing))

    # Windows paths may differ in casing or slash direction. Never group by
    # title: identically titled songs can be separate takes with separate files.
    audio_key = "LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), '/'))"
    rows = db.execute(
        'SELECT id, title, release_tracking_enabled, audio_file_path, audio_file_name, '
        'COALESCE(is_archived, 0) AS is_archived '
        'FROM songs WHERE id IN (' + placeholders + ') OR (' + audio_key + ' IN ('
        'SELECT ' + audio_key + ' FROM songs WHERE id IN (' + placeholders + ') '
        "AND COALESCE(TRIM(audio_file_path), '') != '')) ORDER BY id",
        ids + ids,
    ).fetchall()

    tracked = [row['title'] for row in rows if row['release_tracking_enabled']]
    if tracked:
        raise PermissionError(
            'Remove release tracking before archiving: ' + ', '.join(tracked)
        )

    active_ids = [row['id'] for row in rows if not row['is_archived']]
    if active_ids:
        before = review_undo_snapshot(db, active_ids)
        active_placeholders = ', '.join('?' for _ in active_ids)
        media_plans = archive_media_plan([row for row in rows if not row['is_archived']])
        moved_paths = []
        try:
            moved_paths = execute_archive_media_moves(media_plans)
            for plan in media_plans:
                db.execute(
                    'UPDATE songs SET audio_file_path = ?, audio_file_name = ?, '
                    'audio_file_last_seen = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP '
                    'WHERE LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), \'/\')) = ?',
                    [
                        plan['audio_archive_path'], os.path.basename(plan['audio_archive_path']),
                        path_key(plan['audio_source_path']).replace('\\', '/'),
                    ],
                )
            db.execute(
                'UPDATE songs SET is_archived = 1, archive_reason = ?, '
                'archived_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP '
                'WHERE id IN (' + active_placeholders + ')',
                [reason] + active_ids,
            )
            action_id = record_review_undo(
                db, 'archive', ids[0], before, review_undo_snapshot(db, active_ids)
            )
            if action_id:
                record_archive_media_moves(db, action_id, media_plans)
            db.commit()
        except (sqlite3.Error, ManagedLibraryFileError):
            db.rollback()
            rollback_renames(moved_paths)
            raise
    return active_ids


def normalize_audio_lookup(value):
    stem = os.path.splitext(os.path.basename(value or ''))[0]
    return normalize_match_title(stem)


def is_in_audio_library(path):
    """Only Iris's configured managed library may be renamed by the app."""
    if not path:
        return False
    root = os.path.normcase(os.path.realpath(AUDIO_LIBRARY_ROOT))
    candidate = os.path.normcase(os.path.realpath(path))
    try:
        return os.path.commonpath([root, candidate]) == root
    except ValueError:
        return False


def path_key(path):
    """Compare Windows paths safely despite slash and case differences."""
    return os.path.normcase(os.path.normpath(path or ''))


def is_in_archive_library(path):
    if not path:
        return False
    root = os.path.normcase(os.path.realpath(archive_library_root()))
    candidate = os.path.normcase(os.path.realpath(path))
    try:
        return os.path.commonpath([root, candidate]) == root
    except ValueError:
        return False


def lyric_filename_index():
    """Index lyric sidecars once for health checks or batch operations."""
    lyrics_root = lyrics_library_root()
    index = {}
    if not os.path.isdir(lyrics_root):
        return index
    for root, _, files in os.walk(lyrics_root):
        for name in files:
            if name.lower().endswith('.txt'):
                index.setdefault(name.casefold(), []).append(os.path.join(root, name))
    return index


def matching_lyric_sidecars(audio_path, lyric_index=None):
    """Find exact TXT companions for one managed audio filename.

    Older exports use either ``Song.wav.txt`` or ``Song.txt``. Both are
    accepted, but only exact filename matches are touched; title-only guesses
    could move the wrong duplicate lyric.
    """
    if not audio_path:
        return []
    audio_name = os.path.basename(audio_path)
    audio_stem, _ = os.path.splitext(audio_name)
    wanted = {audio_name.casefold() + '.txt', audio_stem.casefold() + '.txt'}
    if lyric_index is not None:
        return sorted(
            {path for name in wanted for path in lyric_index.get(name, [])},
            key=str.casefold,
        )
    lyrics_root = lyrics_library_root()
    if not os.path.isdir(lyrics_root):
        return []
    matches = []
    for root, _, files in os.walk(lyrics_root):
        for name in files:
            if name.casefold() in wanted:
                matches.append(os.path.join(root, name))
    return sorted(set(matches), key=str.casefold)


def artist_from_audio_filename(audio_name):
    """Infer only the artist information encoded in a managed filename.

    Files without one of the three active artist prefixes remain Neutral. A
    filename is useful evidence for routing into review, but never evidence
    for inventing an account, model version, style, or release status.
    """
    stem = os.path.splitext(os.path.basename(audio_name or ''))[0]
    match = TITLE_PREFIX_RE.match(stem)
    if not match:
        return 'Neutral'
    artist = map_tracker_artist(match.group(1))
    return artist if artist in REVIEW_ASSIGNABLE_ARTISTS else 'Neutral'


def lyrics_from_audio_sidecar(audio_path, lyric_index=None):
    """Return the first non-empty exact lyric sidecar, without guessing."""
    for lyric_path in matching_lyric_sidecars(audio_path, lyric_index):
        try:
            with open(lyric_path, 'r', encoding='utf-8-sig', errors='replace') as lyric_file:
                lyrics = lyric_file.read().replace('\r\n', '\n').replace('\r', '\n').strip()
        except OSError:
            continue
        if lyrics:
            return lyrics
    return ''


def parse_sidecar_text(text):
    """Split a Suno metadata TXT into (lyrics, style). Plain lyric files pass through."""
    text = (text or '').replace('\r\n', '\n').replace('\r', '\n').strip()
    if not text.startswith('Metadata for:') and '--- Lyrics ---' not in text:
        return text, ''
    from sync_song_metadata import clean_text, prompt_block, section_after  # lazy: avoids a circular import
    return clean_text(section_after(text, '--- Lyrics ---')), prompt_block(text)


def sidecar_details(audio_path, lyric_index=None):
    """(lyrics, style) from the exact TXT companion of an audio file on X:."""
    raw = lyrics_from_audio_sidecar(audio_path, lyric_index)
    return parse_sidecar_text(raw) if raw else ('', '')


def fill_blank_lyrics_from_sidecars(db, lyric_index):
    """Attach lyrics/style files that arrived after a song was first added.

    Only blank fields are filled. The one exception is lyrics that were saved
    as a raw metadata dump ("Metadata for: ..."), which are replaced by the
    lyrics section parsed out of that same text.
    """
    rows = db.execute(
        "SELECT id, title, audio_file_path, lyrics, style_description FROM songs "
        "WHERE audio_file_present = 1 AND (TRIM(COALESCE(lyrics, '')) = '' "
        "OR TRIM(COALESCE(style_description, '')) = '' OR lyrics LIKE 'Metadata for:%')"
    ).fetchall()
    attached = []
    for row in rows:
        old_lyrics = (row['lyrics'] or '').strip()
        raw_dump = old_lyrics.startswith('Metadata for:')
        if raw_dump:
            lyrics, style = parse_sidecar_text(old_lyrics)
        else:
            lyrics, style = sidecar_details(row['audio_file_path'], lyric_index)
        updates = {}
        if lyrics and (raw_dump or not old_lyrics):
            updates['lyrics'] = lyrics
        if style and not (row['style_description'] or '').strip():
            updates['style_description'] = style
        if not updates:
            continue
        fields = sorted(updates)
        if 'lyrics' in updates:
            updates['explicit'] = int(detect_explicit(updates['lyrics']))
        set_sql = ', '.join(f'{column} = ?' for column in updates)
        db.execute(
            f'UPDATE songs SET {set_sql}, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [*updates.values(), row['id']],
        )
        attached.append({'id': row['id'], 'title': row['title'], 'fields': fields})
    return attached


STARTUP_REPORT_KEY = 'startup_report'


def save_startup_report(db, report):
    db.execute(
        'INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)',
        [STARTUP_REPORT_KEY, json.dumps(report)],
    )
    db.commit()


def load_startup_report(db):
    row = db.execute('SELECT value FROM app_metadata WHERE key = ?', [STARTUP_REPORT_KEY]).fetchone()
    if not row:
        return {'status': 'none'}
    try:
        return json.loads(row[0])
    except ValueError:
        return {'status': 'none'}


def rename_file_with_retry(source_path, target_path):
    """Rename a local X: file, allowing WebView time to release audio locks."""
    for attempt in range(6):
        try:
            os.rename(source_path, target_path)
            return
        except OSError as exc:
            if getattr(exc, 'winerror', None) not in (32, 33) or attempt == 5:
                raise
            time.sleep(0.2)


def rollback_renames(renamed_paths):
    for source_path, target_path in reversed(renamed_paths):
        if os.path.exists(target_path) and not os.path.exists(source_path):
            try:
                rename_file_with_retry(target_path, source_path)
            except OSError:
                pass


def review_status_audio_root(status):
    """Return the physical home for a settled review state."""
    if status == 'unreviewed':
        return review_queue_audio_root()
    if status == 'hold':
        return needs_review_audio_root()
    return AUDIO_LIBRARY_ROOT


def sync_review_status_media_location(db, song_id):
    """Keep one unambiguous, non-archived WAV in its review-status folder.

    A shared WAV can have competing metadata records.  Never move such a
    recording when live records disagree: refuse the decision rather than
    silently leaving a reviewed song in the inbox. Archived metadata records
    follow the live file's path without changing their archived decisions.
    """
    row = db.execute(
        'SELECT id, audio_file_path, COALESCE(is_archived, 0) AS is_archived, '
        "COALESCE(review_status, 'unreviewed') AS review_status "
        'FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    if not row or row['is_archived'] or not row['audio_file_path']:
        return []
    source_path = os.path.normpath(row['audio_file_path'])
    if not os.path.isfile(source_path) or not is_in_audio_library(source_path):
        return []
    path_key_sql = path_key(source_path).replace('\\', '/')
    group = db.execute(
        'SELECT id, COALESCE(is_archived, 0) AS is_archived, '
        "COALESCE(review_status, 'unreviewed') AS review_status "
        'FROM songs WHERE LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), \'/\')) = ?',
        [path_key_sql],
    ).fetchall()
    live_group = [item for item in group if not item['is_archived']]
    if not live_group:
        return []
    statuses = {item['review_status'] for item in live_group}
    if len(statuses) != 1:
        raise ManagedLibraryFileError(
            'This audio file is shared by records with different review decisions. '
            'Resolve the duplicate records before reviewing it; no decision was saved.'
        )
    target_root = review_status_audio_root(next(iter(statuses)))
    target_path = os.path.join(target_root, os.path.basename(source_path))
    if path_key(source_path) == path_key(target_path):
        return []
    validate_file_renames([(source_path, target_path)])
    renamed_paths = []
    try:
        os.makedirs(target_root, exist_ok=True)
        rename_file_with_retry(source_path, target_path)
        renamed_paths.append((source_path, target_path))
        db.execute(
            'UPDATE songs SET audio_file_path = ?, audio_file_name = ?, '
            'audio_file_last_seen = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP '
            'WHERE LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), \'/\')) = ?',
            [target_path, os.path.basename(target_path), path_key_sql],
        )
        return renamed_paths
    except OSError as exc:
        rollback_renames(renamed_paths)
        if getattr(exc, 'winerror', None) in (32, 33):
            raise ManagedLibraryFileError(
                'A managed audio file is still open in another program. Close it and try again; nothing was moved.'
            ) from exc
        raise ManagedLibraryFileError('Could not move the managed audio file: ' + str(exc)) from exc


def marker_sidecar_target(source_audio, target_audio, sidecar_path):
    """Preserve either supported sidecar naming convention during a marker rename."""
    source_name = os.path.basename(source_audio)
    source_stem, _ = os.path.splitext(source_name)
    sidecar_name = os.path.basename(sidecar_path)
    if sidecar_name.casefold() == (source_name + '.txt').casefold():
        return os.path.join(os.path.dirname(sidecar_path), os.path.basename(target_audio) + '.txt')
    if sidecar_name.casefold() == (source_stem + '.txt').casefold():
        target_stem, _ = os.path.splitext(os.path.basename(target_audio))
        return os.path.join(os.path.dirname(sidecar_path), target_stem + '.txt')
    raise ManagedLibraryFileError('A lyric sidecar no longer exactly matches its managed audio file.')


def sync_metadata_marker(db, song_id):
    """Add/remove a visible metadata marker without touching ambiguous recordings."""
    row = db.execute(
        'SELECT id, audio_file_path, COALESCE(is_archived, 0) AS is_archived '
        'FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    if not row or row['is_archived'] or not row['audio_file_path']:
        return []
    source_audio = os.path.normpath(row['audio_file_path'])
    if not os.path.isfile(source_audio) or not is_in_audio_library(source_audio):
        return []
    source_key = path_key(source_audio).replace('\\', '/')
    group = db.execute(
        'SELECT id, COALESCE(TRIM(style_description), \'\') AS style, '
        'COALESCE(TRIM(lyrics), \'\') AS lyrics '
        'FROM songs WHERE LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), \'/\')) = ?',
        [source_key],
    ).fetchall()
    if not group:
        return []
    fingerprints = {(item['style'], item['lyrics']) for item in group}
    # Multiple metadata interpretations share one recording. Preserve the
    # existing filename until a person resolves the conflict.
    if len(fingerprints) > 1:
        return []
    needs_marker = any(not item['style'] or not item['lyrics'] for item in group)
    stem, extension = os.path.splitext(source_audio)
    marked = stem.endswith(' ⚠')
    if needs_marker == marked:
        return []
    target_audio = (stem + ' ⚠' + extension) if needs_marker else (stem[:-2] + extension)
    files = [(source_audio, target_audio)]
    for sidecar in matching_lyric_sidecars(source_audio):
        files.append((sidecar, marker_sidecar_target(source_audio, target_audio, sidecar)))
    validate_file_renames(files)
    renamed_paths = []
    try:
        for source_path, target_path in files:
            os.makedirs(os.path.dirname(target_path), exist_ok=True)
            rename_file_with_retry(source_path, target_path)
            renamed_paths.append((source_path, target_path))
        db.execute(
            'UPDATE songs SET audio_file_path = ?, audio_file_name = ?, '
            'audio_file_last_seen = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP '
            'WHERE LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), \'/\')) = ?',
            [target_audio, os.path.basename(target_audio), source_key],
        )
        return renamed_paths
    except OSError as exc:
        rollback_renames(renamed_paths)
        raise ManagedLibraryFileError('Could not update the metadata marker: ' + str(exc)) from exc


def reconcile_metadata_markers(db):
    """Reconcile markers after a metadata import without inferring any metadata."""
    rows = db.execute(
        'SELECT id FROM songs WHERE audio_file_present = 1 AND COALESCE(is_archived, 0) = 0 '
        'AND COALESCE(TRIM(audio_file_path), \'\') <> \'\''
    ).fetchall()
    moved_paths = []
    for row in rows:
        moved_paths.extend(sync_metadata_marker(db, row['id']))
    return moved_paths


def validate_file_renames(rename_pairs):
    """Reject overwrite or duplicate targets before making any filesystem edit."""
    sources = {path_key(source_path) for source_path, target_path in rename_pairs
               if path_key(source_path) != path_key(target_path)}
    targets = set()
    for source_path, target_path in rename_pairs:
        if path_key(source_path) == path_key(target_path):
            continue
        target_key = path_key(target_path)
        if target_key in targets:
            raise ManagedLibraryFileError('Two managed files would receive the same target name; nothing was changed.')
        targets.add(target_key)
        if os.path.exists(target_path) and target_key not in sources:
            raise ManagedLibraryFileError('A file already uses the target name; nothing was changed.')


def renamed_artist_filename(path, artist):
    """Return a prefix-only rename target, preserving the existing title/take."""
    prefix = ARTIST_FILE_PREFIXES.get(artist)
    file_name = os.path.basename(path or '')
    stem, extension = os.path.splitext(file_name)
    match = ARTIST_FILENAME_PREFIX_RE.match(stem)
    if not prefix or not match:
        return None
    title_part = stem[match.end():].strip()
    if not title_part:
        return None
    return os.path.join(os.path.dirname(path), prefix + ' - ' + title_part + extension)


def archive_media_plan(rows):
    """Build, but do not execute, paired X: archive moves for linked audio."""
    groups = {}
    for row in rows:
        source_audio = os.path.normpath(row['audio_file_path'] or '')
        if not source_audio or not os.path.isfile(source_audio):
            continue
        if not is_in_audio_library(source_audio):
            raise ManagedLibraryFileError('Only files inside Iris’s X: managed library can be archived.')
        if is_in_archive_library(source_audio):
            continue
        key = path_key(source_audio)
        group = groups.setdefault(key, {
            'audio_source_path': source_audio,
            'audio_archive_path': os.path.join(archive_audio_root(), os.path.basename(source_audio)),
            'song_ids': [],
            'files': [],
        })
        group['song_ids'].append(row['id'])

    plans = []
    rename_pairs = []
    for group in groups.values():
        files = [(group['audio_source_path'], group['audio_archive_path'], 'audio')]
        lyric_paths = matching_lyric_sidecars(group['audio_source_path'])
        lyric_name_counts = {}
        for lyric_path in lyric_paths:
            name = os.path.basename(lyric_path).casefold()
            lyric_name_counts[name] = lyric_name_counts.get(name, 0) + 1
        for lyric_path in lyric_paths:
            name = os.path.basename(lyric_path)
            # Separate imports can contain distinct companions with the same
            # filename. Preserve their source folders instead of flattening
            # them onto one target. The move journal retains exact undo paths.
            relative_name = (os.path.relpath(lyric_path, lyrics_library_root())
                             if lyric_name_counts[name.casefold()] > 1 else name)
            files.append((lyric_path, os.path.join(archive_lyrics_root(), relative_name), 'lyric'))
        group['files'] = files
        plans.append(group)
        rename_pairs.extend((source_path, target_path) for source_path, target_path, _ in files)

    validate_file_renames(rename_pairs)
    return plans


def execute_archive_media_moves(plans):
    """Move planned audio and exact lyric companions, rolling back partial work."""
    renamed_paths = []
    try:
        for plan in plans:
            for source_path, target_path, _kind in plan['files']:
                os.makedirs(os.path.dirname(target_path), exist_ok=True)
                rename_file_with_retry(source_path, target_path)
                renamed_paths.append((source_path, target_path))
        return renamed_paths
    except OSError as exc:
        rollback_renames(renamed_paths)
        if getattr(exc, 'winerror', None) in (32, 33):
            raise ManagedLibraryFileError(
                'A managed audio or lyric file is still open in another program. Close it and try again; nothing was archived.'
            ) from exc
        raise ManagedLibraryFileError('Could not move the managed audio and lyric files: ' + str(exc)) from exc


def record_archive_media_moves(db, archive_action_id, plans):
    for plan in plans:
        group_key = path_key(plan['audio_source_path'])
        for source_path, target_path, kind in plan['files']:
            db.execute(
                'INSERT INTO archive_file_moves '
                '(archive_action_id, audio_group_key, media_kind, source_path, archived_path) '
                'VALUES (?, ?, ?, ?, ?)',
                [archive_action_id, group_key, kind, source_path, target_path],
            )


def restore_archive_media_moves(db, archived_audio_paths=None, archive_action_id=None):
    """Return selected archived media to their exact former X: locations."""
    if archive_action_id is not None:
        audio_rows = db.execute(
            "SELECT DISTINCT audio_group_key FROM archive_file_moves "
            "WHERE archive_action_id = ? AND media_kind = 'audio' AND restored_at IS NULL",
            [archive_action_id],
        ).fetchall()
    else:
        wanted = {path_key(path) for path in (archived_audio_paths or []) if path}
        if not wanted:
            return []
        audio_rows = db.execute(
            "SELECT audio_group_key, archived_path FROM archive_file_moves "
            "WHERE media_kind = 'audio' AND restored_at IS NULL"
        ).fetchall()
        audio_rows = [row for row in audio_rows if path_key(row['archived_path']) in wanted]

    group_keys = {row['audio_group_key'] for row in audio_rows}
    if not group_keys:
        return []
    placeholders = ', '.join('?' for _ in group_keys)
    moves = db.execute(
        'SELECT id, audio_group_key, media_kind, source_path, archived_path '
        'FROM archive_file_moves WHERE restored_at IS NULL '
        'AND audio_group_key IN (' + placeholders + ') ORDER BY id',
        sorted(group_keys),
    ).fetchall()

    rename_pairs = [(row['archived_path'], row['source_path']) for row in moves]
    validate_file_renames(rename_pairs)
    renamed_paths = []
    try:
        for source_path, target_path in rename_pairs:
            os.makedirs(os.path.dirname(target_path), exist_ok=True)
            rename_file_with_retry(source_path, target_path)
            renamed_paths.append((source_path, target_path))
    except OSError as exc:
        rollback_renames(renamed_paths)
        if getattr(exc, 'winerror', None) in (32, 33):
            raise ManagedLibraryFileError(
                'A managed archive file is still open in another program. Close it and try again; nothing was restored.'
            ) from exc
        raise ManagedLibraryFileError('Could not restore the managed audio and lyric files: ' + str(exc)) from exc

    for row in moves:
        if row['media_kind'] == 'audio':
            db.execute(
                'UPDATE songs SET audio_file_path = ?, audio_file_name = ?, '
                'audio_file_last_seen = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP '
                'WHERE LOWER(REPLACE(TRIM(audio_file_path), CHAR(92), \'/\')) = ?',
                [row['source_path'], os.path.basename(row['source_path']), path_key(row['archived_path']).replace('\\', '/')],
            )
    db.execute(
        'UPDATE archive_file_moves SET restored_at = CURRENT_TIMESTAMP '
        'WHERE id IN (' + ', '.join('?' for _ in moves) + ')',
        [row['id'] for row in moves],
    )
    return [(source_path, target_path) for source_path, target_path in rename_pairs]


def restore_song_ids(db, song_ids):
    """Restore database visibility and any paired media previously archived."""
    ids = sorted(set(song_ids))
    if not ids:
        raise ValueError('Select at least one song.')
    placeholders = ', '.join('?' for _ in ids)
    rows = db.execute(
        'SELECT id, audio_file_path, COALESCE(is_archived, 0) AS is_archived '
        'FROM songs WHERE id IN (' + placeholders + ')', ids,
    ).fetchall()
    found = {row['id'] for row in rows}
    missing = [song_id for song_id in ids if song_id not in found]
    if missing:
        raise LookupError('Song not found: ' + ', '.join(str(song_id) for song_id in missing))

    archived_rows = [row for row in rows if row['is_archived']]
    # A shared WAV/TXT pair is archived as one physical unit. Restoring any
    # linked record therefore restores every archived database record tied to
    # that same file, so Archive state never disagrees with the file location.
    archived_paths = {path_key(row['audio_file_path']) for row in archived_rows if row['audio_file_path']}
    grouped_rows = list(archived_rows)
    if archived_paths:
        all_archived_with_audio = db.execute(
            'SELECT id, audio_file_path FROM songs '
            'WHERE COALESCE(is_archived, 0) = 1 AND COALESCE(TRIM(audio_file_path), \'\') != \'\''
        ).fetchall()
        grouped_rows.extend(
            row for row in all_archived_with_audio
            if path_key(row['audio_file_path']) in archived_paths
            and row['id'] not in {existing['id'] for existing in grouped_rows}
        )
    restored_ids = sorted({row['id'] for row in grouped_rows})
    restored_paths = []
    status_paths = []
    try:
        restored_paths = restore_archive_media_moves(
            db, [row['audio_file_path'] for row in grouped_rows]
        )
        if restored_ids:
            db.execute(
                'UPDATE songs SET is_archived = 0, archive_reason = NULL, archived_at = NULL, '
                'updated_at = CURRENT_TIMESTAMP WHERE id IN (' + ', '.join('?' for _ in restored_ids) + ')',
                restored_ids,
            )
            for restored_id in restored_ids:
                status_paths.extend(sync_review_status_media_location(db, restored_id))
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError):
        db.rollback()
        rollback_renames(status_paths)
        rollback_renames(restored_paths)
        raise
    return restored_ids


def find_audio_file(audio_file_name=None, title=None):
    if not os.path.isdir(AUDIO_LIBRARY_ROOT):
        return None, []

    exact_name = (audio_file_name or '').strip().lower()
    wanted_norms = {
        normalize_audio_lookup(value)
        for value in (audio_file_name, title)
        if (value or '').strip()
    }
    wanted_norms.discard('')

    title_matches = []
    for root, dirs, files in os.walk(AUDIO_LIBRARY_ROOT):
        dirs[:] = [folder for folder in dirs if not scan_skips_folder(os.path.join(root, folder))]
        for file_name in files:
            ext = os.path.splitext(file_name)[1].lower()
            if ext not in AUDIO_EXTENSIONS:
                continue
            full_path = os.path.join(root, file_name)
            if exact_name and file_name.lower() == exact_name:
                return full_path, []
            if normalize_audio_lookup(file_name) in wanted_norms:
                title_matches.append(full_path)
    return None, title_matches


def row_value(row, key):
    return row[key] if row is not None and key in row.keys() else None


def sidecar_track_id(audio_path, lyric_index=None):
    """Suno Track ID from the exact TXT companion of an audio file, if any."""
    for lyric_path in matching_lyric_sidecars(audio_path, lyric_index):
        try:
            with open(lyric_path, 'r', encoding='utf-8-sig', errors='replace') as lyric_file:
                match = re.search(r'^Track ID:\s*([0-9a-fA-F-]{36})', lyric_file.read(), re.M)
        except OSError:
            continue
        if match:
            return match.group(1).lower()
    return None


def choose_relink_path(song, exact_match, title_matches, lyric_index=None):
    """Return (path, method) for a missing audio link, or (None, None).

    Exact filenames are trusted. A title-only match is accepted only when it
    is unique, its filename prefix names the record's assigned artist, and
    any sidecar Track ID agrees with the record's Suno ID. Archived and
    link-blocked records are never relinked.
    """
    if row_value(song, 'audio_link_blocked') or row_value(song, 'is_archived'):
        return None, None
    if exact_match:
        return exact_match, 'exact_filename'
    unique = {path_key(path): path for path in title_matches}
    if len(unique) != 1:
        return None, None
    path = next(iter(unique.values()))
    stem = os.path.splitext(os.path.basename(path))[0]
    if not TITLE_PREFIX_RE.match(stem):
        return None, None
    if artist_from_audio_filename(path) != (row_value(song, 'assigned_artist') or ''):
        return None, None
    suno_id = (row_value(song, 'suno_id') or '').strip().lower()
    track_id = sidecar_track_id(path, lyric_index) if suno_id else None
    if suno_id and track_id and track_id != suno_id:
        return None, None
    return path, 'title_prefix_match'


def record_audio_relink(db, song, path, method):
    """Persist one relink and leave an audit trail in the log and reason."""
    note = 'relinked ' + date.today().isoformat() + ' via ' + method
    db.execute(
        'INSERT INTO audio_relink_log (song_id, old_path, new_path, method) VALUES (?, ?, ?, ?)',
        [song['id'], row_value(song, 'audio_file_path'), path, method],
    )
    db.execute(
        "UPDATE songs SET reason = CASE WHEN TRIM(COALESCE(reason, '')) = '' THEN ? "
        "ELSE reason || ' | ' || ? END WHERE id = ? AND COALESCE(audio_link_blocked, 0) = 0",
        [note, note, song['id']],
    )
    update_resolved_audio_path(db, song['id'], path)


def update_resolved_audio_path(db, song_id, path):
    db.execute(
        'UPDATE songs SET audio_file_path = ?, audio_file_name = ?, '
        'audio_file_present = 1, audio_file_last_seen = CURRENT_TIMESTAMP, '
        "first_seen_at = CASE WHEN COALESCE(TRIM(audio_file_path), '') = '' "
        'THEN COALESCE(first_seen_at, CURRENT_TIMESTAMP) ELSE first_seen_at END, '
        'updated_at = CURRENT_TIMESTAMP WHERE id = ? AND COALESCE(audio_link_blocked, 0) = 0',
        [path, os.path.basename(path), song_id]
    )
    db.commit()


def resolve_audio_path(row, db=None):
    if not row:
        return None
    song = row
    if db is not None:
        song = db.execute('SELECT * FROM songs WHERE id = ?', [row['id']]).fetchone() or row
    if row_value(song, 'audio_link_blocked'):
        return None
    path = row['audio_file_path']
    if path and os.path.isfile(path):
        return path

    exact_match, title_matches = find_audio_file(row['audio_file_name'], row['title'])
    resolved, method = choose_relink_path(song, exact_match, title_matches)
    if resolved and db is not None:
        record_audio_relink(db, song, resolved, method)
    return resolved


def nearest_existing_folder(path):
    if not path:
        return None
    folder = path if os.path.isdir(path) else os.path.dirname(path)
    while folder and not os.path.isdir(folder):
        parent = os.path.dirname(folder)
        if parent == folder:
            return None
        folder = parent
    return folder or None


def open_explorer_folder(folder):
    """Open a verified folder directly through Windows Shell."""
    normalized = os.path.normpath(folder)
    result = ctypes.windll.shell32.ShellExecuteW(None, 'open', normalized, None, None, 1)
    if result <= 32:
        raise OSError(f'Windows could not open the folder (code {result}).')


def open_explorer_file_selection(path):
    """Open Explorer at a verified file and select that file."""
    normalized = os.path.normpath(path)
    parameters = f'/select,"{normalized}"'
    result = ctypes.windll.shell32.ShellExecuteW(
        None, 'open', 'explorer.exe', parameters, None, 1
    )
    if result <= 32:
        raise OSError(f'Windows could not open Explorer (code {result}).')


def rescan_audio_library(db):
    """Walk the entire audio_library tree once (every subfolder) and re-link
    any song whose stored audio_file_path no longer points at a real file, or
    that has no audio file linked yet at all (e.g. just uploaded/moved).

    Any remaining unlinked audio file becomes one new, unreviewed X: inbox
    record. It stores only filename evidence plus an exact lyric sidecar when
    present; it never moves, renames, or overwrites source media.
    """
    if not os.path.isdir(AUDIO_LIBRARY_ROOT):
        return {'checked': 0, 'relinked': 0, 'discovered': 0, 'still_missing': 0, 'already_ok': 0}

    by_exact_name = {}
    by_norm_title = {}
    audio_paths = []
    for root, dirs, files in os.walk(AUDIO_LIBRARY_ROOT):
        dirs[:] = [folder for folder in dirs if not scan_skips_folder(os.path.join(root, folder))]
        for file_name in files:
            ext = os.path.splitext(file_name)[1].lower()
            if ext not in AUDIO_EXTENSIONS:
                continue
            full_path = os.path.join(root, file_name)
            audio_paths.append(full_path)
            by_exact_name.setdefault(file_name.lower(), full_path)
            norm = normalize_audio_lookup(file_name)
            if norm:
                by_norm_title.setdefault(norm, []).append(full_path)

    rows = db.execute(
        'SELECT id, title, audio_file_path, audio_file_name, audio_file_present, audio_link_blocked, '
        'is_archived, assigned_artist, suno_id FROM songs'
    ).fetchall()
    lyric_index = lyric_filename_index()

    relinked = 0
    still_missing = 0
    already_ok = 0
    scanned_paths = {path_key(path) for path in audio_paths}
    linked_paths = {
        path_key(row['audio_file_path'])
        for row in rows
        if row['audio_file_path'] and path_key(row['audio_file_path']) in scanned_paths
    }

    for row in rows:
        if row['audio_link_blocked']:
            continue
        path = row['audio_file_path']
        if path and os.path.isfile(path):
            already_ok += 1
            continue

        exact_name = (row['audio_file_name'] or '').strip().lower()
        exact_match = by_exact_name.get(exact_name) if exact_name else None
        title_matches = []
        for norm in {normalize_audio_lookup(row['audio_file_name'] or ''), normalize_match_title(row['title'] or '')}:
            if norm:
                title_matches.extend(by_norm_title.get(norm, []))
        match, method = choose_relink_path(row, exact_match, title_matches, lyric_index)

        if match:
            record_audio_relink(db, row, match, method)
            relinked += 1
            linked_paths.add(path_key(match))
        elif row['audio_file_present']:
            # The file was removed (or is currently unavailable) and no
            # trustworthy replacement was found.  Keep the last known path
            # for a future re-link, but stop presenting this record as
            # playable in the Library or Review Queue.
            db.execute(
                'UPDATE songs SET audio_file_present = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                [row['id']],
            )
            still_missing += 1

    discovered = 0
    discovered_songs = []
    for audio_path in sorted(audio_paths, key=str.casefold):
        if path_key(audio_path) in linked_paths:
            continue
        audio_name = os.path.basename(audio_path)
        title = clean_title_value(os.path.splitext(audio_name)[0])
        if not title:
            continue
        lyrics, style = sidecar_details(audio_path, lyric_index)
        artist = artist_from_audio_filename(audio_name)
        created = db.execute(
            'INSERT INTO songs '
            '(title, style_description, lyrics, explicit, version, source_account, assigned_artist, '
        'audio_file_path, audio_file_name, audio_file_present, audio_file_last_seen, first_seen_at, suno_import_batch) '
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)',
            (
                title,
                style,
                lyrics,
                1 if detect_explicit(lyrics) else 0,
                'Unclassified',
                '',
                artist,
                audio_path,
                audio_name,
                'x_drive_discovery',
            ),
        )
        # New unmanaged root files enter the physical Review Queue before the
        # next screen renders. Metadata can be repaired later, but never
        # blocks the listening/sorting inbox.
        sync_review_status_media_location(db, created.lastrowid)
        linked_paths.add(path_key(audio_path))
        discovered += 1
        discovered_songs.append({'id': created.lastrowid, 'title': title, 'artist': artist})
    lyrics_attached = fill_blank_lyrics_from_sidecars(db, lyric_index)
    if discovered or still_missing or lyrics_attached:
        db.commit()

    return {
        'checked': len(rows),
        'relinked': relinked,
        'discovered': discovered,
        'still_missing': still_missing,
        'already_ok': already_ok,
        'discovered_songs': discovered_songs,
        'lyrics_attached': lyrics_attached,
    }


def library_health_snapshot(db):
    """Read-only audit of database links and the managed X: library.

    Health deliberately uses exact filenames for lyric sidecars and does not
    repair anything itself. A result is evidence to review, not permission to
    guess at a match or move a file.
    """
    rows = db.execute(
        'SELECT id, title, assigned_artist, version, source_account, style_description, lyrics, '
        'audio_file_present, audio_file_path, audio_file_name, COALESCE(is_archived, 0) AS is_archived, '
        '(' + IS_LEGACY + ') AS is_legacy '
        'FROM songs WHERE NOT (' + copyright_path_sql()[0] + ') ORDER BY id',
        copyright_path_sql()[1],
    ).fetchall()
    lyric_index = lyric_filename_index()
    issues = {
        'missing_audio': [],
        'missing_lyrics': [],
        'prefix_mismatch': [],
        'missing_metadata': [],
        'shared_audio': [],
        'unlinked_audio': [],
        'archived_media_missing': [],
    }
    linked_paths = set()
    audio_groups = {}

    def item(row, detail, **extra):
        result = {
            'song_id': row['id'],
            'title': row['title'] or 'Untitled song',
            'artist': row['assigned_artist'] or 'Unassigned',
            'version': row['version'] or 'Unknown',
            'path': row['audio_file_path'] or '',
            'detail': detail,
            'is_archived': int(row['is_archived']),
        }
        result.update(extra)
        return result

    for row in rows:
        audio_path = os.path.normpath(row['audio_file_path'] or '')
        audio_exists = bool(audio_path and os.path.isfile(audio_path))
        if audio_exists:
            linked_paths.add(path_key(audio_path))
            audio_groups.setdefault(path_key(audio_path), []).append(row)

        if row['is_archived']:
            if audio_path and not audio_exists:
                issues['archived_media_missing'].append(item(row, 'Archived audio file is not at its recorded location.'))
            continue

        if not audio_exists:
            detail = 'No managed audio file is linked.' if not audio_path else 'Linked audio file is missing from X:.'
            issues['missing_audio'].append(item(row, detail))
            continue

        expected_prefix = ARTIST_FILE_PREFIXES.get(row['assigned_artist'])
        prefix_match = ARTIST_FILENAME_PREFIX_RE.match(os.path.splitext(os.path.basename(audio_path))[0])
        if expected_prefix and prefix_match and prefix_match.group(0).strip().split()[0].upper() != expected_prefix:
            issues['prefix_mismatch'].append(item(
                row,
                f'Filename prefix is {prefix_match.group(0).strip()}, but the assigned artist uses {expected_prefix}.',
                expected_prefix=expected_prefix,
            ))

        lyric_matches = matching_lyric_sidecars(audio_path, lyric_index)
        if not row['is_legacy'] and not lyric_matches:
            issues['missing_lyrics'].append(item(row, 'No exact TXT lyric sidecar was found in the Lyrics folder.'))

    metadata_rows = db.execute(
        'SELECT id, title, assigned_artist, version, audio_file_path, COALESCE(is_archived, 0) AS is_archived '
        'FROM songs WHERE COALESCE(is_archived, 0) = 0 AND audio_file_present = 1 '
        'AND (' + IS_LEGACY + ') = 0 AND (' + METADATA_MISSING + ')'
    ).fetchall()
    for row in metadata_rows:
        missing = []
        if not (row['title'] or '').strip():
            missing.append('title')
        if not (row['version'] or '').strip() or row['version'] == 'Unknown':
            missing.append('model version')
        if not (row['assigned_artist'] or '').strip() or row['assigned_artist'] == 'Unassigned':
            missing.append('artist')
        # The SQL expression also covers style, lyrics, and account. Naming all
        # absent fields here would duplicate parser rules, so the detail stays concise.
        issues['missing_metadata'].append(item(row, 'Metadata needs review: ' + ', '.join(missing or ['style, lyrics, or account']) + '.'))

    for group_rows in audio_groups.values():
        if len(group_rows) > 1:
            first = group_rows[0]
            issues['shared_audio'].append(item(
                first,
                f'{len(group_rows)} database records share this same audio file.',
                song_ids=[row['id'] for row in group_rows],
            ))

    if os.path.isdir(AUDIO_LIBRARY_ROOT):
        with os.scandir(AUDIO_LIBRARY_ROOT) as entries:
            for entry in entries:
                if not entry.is_file() or os.path.splitext(entry.name)[1].lower() not in AUDIO_EXTENSIONS:
                    continue
                if path_key(entry.path) not in linked_paths:
                    issues['unlinked_audio'].append({
                        'song_id': None,
                        'title': entry.name,
                        'artist': '',
                        'version': '',
                        'path': entry.path,
                        'detail': 'Audio exists in the managed library but has no database link.',
                        'is_archived': 0,
                    })

    labels = {
        'missing_audio': 'Missing audio',
        'missing_lyrics': 'Missing lyric sidecars',
        'prefix_mismatch': 'Artist / prefix mismatches',
        'missing_metadata': 'Missing metadata',
        'shared_audio': 'Shared audio links',
        'unlinked_audio': 'Unlinked audio files',
        'archived_media_missing': 'Missing archived media',
    }
    categories = []
    total = 0
    for key, label in labels.items():
        items = issues[key]
        total += len(items)
        categories.append({
            'key': key,
            'label': label,
            'count': len(items),
            'items': items[:120],
            'truncated': len(items) > 120,
            'informational': False,
        })
    return {
        'generated_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'total_issues': total,
        'categories': categories,
        'notes': [
            'Health never guesses lyric matches or changes files automatically.',
            'Shared audio links are a review signal, not automatically a duplicate error.',
        ],
    }


# ---------------------------------------------------------------------------
# Explicit content detection
# ---------------------------------------------------------------------------
_EXPLICIT_WORDS = [
    # f-word family
    'fuck', 'fucks', 'fuckin', 'fucking', 'fucker', 'fuckers', 'fucked',
    'motherfuck', 'motherfucker', 'motherfuckers', 'motherfucking', 'motherfucked', 'f**k',
    # s-word
    'shit', 'shits', 'shitty', 'shittin', 'shitting', 'bullshit', 'bullshitting', 'bullshitter', 'bullshitters',
    # b-word
    'bitch', 'bitches', 'bitchin', 'bitching', 'bitched',
    # n-word
    'nigga', 'niggas', 'nigger', 'niggers',
    # sexual / body
    'asshole', 'assholes',
    'pussy', 'pussies',
    'dick', 'dicks',
    'cock', 'cocks',
    'cunt', 'cunts',
    'whore', 'whores',
    'slut', 'sluts',
    'cum', 'jizz',
    'tits', 'titties',
    'horny',
    'hoe', 'hoes',
]

# Words only explicit in isolation or specific contexts — require word boundaries
_EXPLICIT_PATTERN = re.compile(
    r'\b(' + '|'.join(re.escape(w) for w in _EXPLICIT_WORDS) + r')\b',
    re.IGNORECASE
)

def detect_explicit(lyrics: str) -> bool:
    """Return True if lyrics contain explicit content."""
    if not lyrics:
        return False
    return bool(_EXPLICIT_PATTERN.search(lyrics))


def sync_explicit_labels(conn):
    """Keep the stored release label derived from the current lyrics."""
    rows = conn.execute('SELECT id, lyrics, explicit FROM songs').fetchall()
    changes = [
        (1 if detect_explicit(row['lyrics'] or '') else 0, row['id'])
        for row in rows
        if (1 if detect_explicit(row['lyrics'] or '') else 0) != int(row['explicit'] or 0)
    ]
    if changes:
        conn.executemany(
            'UPDATE songs SET explicit = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            changes,
        )
    return len(changes)


RELEASE_ARTIST_LOCKED = ('This song is in the Release Tracker, so its artist is locked. '
                         'Remove it from the tracker first if the artist really needs to change.')


def release_artist_lock_error(db, song_id, new_artist):
    """Tracked songs (planned, scheduled or out) keep their artist.

    Returns an error message when the change would move a tracked song to a
    different artist. Filling in a missing artist is still allowed.
    """
    if not new_artist:
        return None
    row = db.execute(
        'SELECT assigned_artist, COALESCE(release_tracking_enabled, 0) AS tracked FROM songs WHERE id = ?',
        [song_id],
    ).fetchone()
    if not row or not row['tracked']:
        return None
    current = (row['assigned_artist'] or '').strip()
    if current in ('', 'Unassigned') or current == new_artist:
        return None
    return RELEASE_ARTIST_LOCKED


def clean_release_payload(data):
    release_date = (data.get('release_date') or data.get('releaseDate') or '').strip()
    if release_date and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', release_date):
        raise ValueError('Release date must use YYYY-MM-DD.')
    assigned_artist = (data.get('assigned_artist') or data.get('assignedArtist') or '').strip()
    if assigned_artist and assigned_artist not in ALL_ARTISTS:
        raise ValueError('Invalid artist.')
    return {
        'release_date': release_date or None,
        'google_drive_promo_link': (data.get('google_drive_promo_link') or data.get('googleDrivePromoLink') or '').strip(),
        'assigned_artist': assigned_artist or None,
    }


def normalize_version_value(value):
    text = (value or '').strip()
    if not text:
        return 'Unknown'

    lowered = text.lower()
    if lowered in {'unknown', 'n/a', 'na', '?'}:
        return 'Unknown'
    if lowered in {'chirp-chirp', 'chirp chirp', 'chirp'}:
        return 'chirp'
    if re.fullmatch(r'v?3(?:\.0)?', lowered):
        return 'v3'
    if re.fullmatch(r'v?3\.5', lowered):
        return 'v3.5'
    if re.fullmatch(r'v?4(?:\.0)?', lowered):
        return 'v4'
    if re.fullmatch(r'v?4\.5', lowered):
        return 'v4.5'
    if re.fullmatch(r'v?4\.5\+', lowered):
        return 'v4.5+'
    if re.fullmatch(r'v?5(?:\.0)?', lowered):
        return 'v5'
    if re.fullmatch(r'v?5\.5', lowered):
        return 'v5.5'
    return text


def normalize_source_account_value(value):
    text = (value or '').strip()
    if not text:
        return ''

    lowered = text.lower()
    if lowered.endswith('_all_liked.txt'):
        return text[:-len('_all_liked.txt')]
    if lowered in {'audio_library_sync', 'manual'}:
        return ''
    if re.search(r'\.(wav|mp3|flac|m4a|aac|ogg|opus|wma|aiff|aif)$', lowered):
        return ''
    return text


# -- DB helpers ----------------------------------------------------------------

def ensure_schema(conn):
    register_metadata_comparison(conn)
    cols = {row[1] for row in conn.execute('PRAGMA table_info(songs)')}
    if 'audio_link_blocked' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN audio_link_blocked INTEGER NOT NULL DEFAULT 0')
    if 'is_uploaded' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN is_uploaded INTEGER NOT NULL DEFAULT 0')
    if 'release_saved_for_later' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_saved_for_later INTEGER NOT NULL DEFAULT 0')
    if 'ai_recommended' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN ai_recommended INTEGER NOT NULL DEFAULT 0')
    if 'ai_score' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN ai_score REAL')
    if 'ai_reason' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN ai_reason TEXT')
    if 'suno_id' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN suno_id TEXT')
    if 'suno_url' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN suno_url TEXT')
    if 'suno_source_files' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN suno_source_files TEXT')
    if 'suno_display_tags' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN suno_display_tags TEXT')
    if 'suno_import_batch' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN suno_import_batch TEXT')
    if 'audio_file_path' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN audio_file_path TEXT')
    if 'audio_file_name' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN audio_file_name TEXT')
    if 'audio_file_present' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN audio_file_present INTEGER NOT NULL DEFAULT 0')
    if 'audio_file_last_seen' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN audio_file_last_seen TEXT')
    # Player-side loudness matching. These values describe the linked WAV and
    # are applied by the Web Audio gain node; the media file is never changed.
    if 'loudness_lufs' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN loudness_lufs REAL')
    if 'loudness_true_peak' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN loudness_true_peak REAL')
    if 'playback_gain_db' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN playback_gain_db REAL NOT NULL DEFAULT 0')
    if 'loudness_scanned_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN loudness_scanned_at TEXT')
    if 'loudness_file_size' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN loudness_file_size INTEGER')
    if 'loudness_file_mtime_ns' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN loudness_file_mtime_ns INTEGER')
    if 'release_date' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_date TEXT')
    if 'explicit' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN explicit INTEGER NOT NULL DEFAULT 0')
    if 'google_drive_promo_link' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN google_drive_promo_link TEXT')
    if 'release_notes' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_notes TEXT')
    if 'release_created_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_created_at TEXT')
    if 'release_updated_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_updated_at TEXT')
    if 'release_tracking_enabled' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_tracking_enabled INTEGER NOT NULL DEFAULT 0')
        conn.execute(
            'UPDATE songs SET release_tracking_enabled = 1 '
            'WHERE release_date IS NOT NULL '
            "OR COALESCE(google_drive_promo_link, '') != '' "
            "OR COALESCE(release_notes, '') != '' "
            'OR release_created_at IS NOT NULL '
            'OR release_updated_at IS NOT NULL'
        )
    if 'is_archived' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0')
    if 'archive_reason' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN archive_reason TEXT')
    if 'archived_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN archived_at TEXT')
    if 'review_status' not in cols:
        conn.execute("ALTER TABLE songs ADD COLUMN review_status TEXT NOT NULL DEFAULT 'unreviewed'")
    if 'reviewed_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN reviewed_at TEXT')
    if 'first_seen_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN first_seen_at TEXT')
    if 'needs_review_since_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN needs_review_since_at TEXT')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_songs_first_seen ON songs(first_seen_at)')
    if 'review_requeued_at' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN review_requeued_at TEXT')
    if 'is_standout' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN is_standout INTEGER NOT NULL DEFAULT 0')
    if 'release_artifacts' not in cols:
        conn.execute('ALTER TABLE songs ADD COLUMN release_artifacts INTEGER NOT NULL DEFAULT 0')
    # Explicit labels are derived from lyrics, never chosen manually. The
    # legacy correction is versioned so normal API requests do not rescan the
    # entire library after the first successful backfill.
    conn.execute(
        'CREATE TABLE IF NOT EXISTS app_metadata ('
        'key TEXT PRIMARY KEY, '
        'value TEXT NOT NULL'
        ')'
    )
    explicit_sync_version = '2'
    current_explicit_sync = conn.execute(
        "SELECT value FROM app_metadata WHERE key = 'explicit_label_sync_version'"
    ).fetchone()
    if not current_explicit_sync or current_explicit_sync['value'] != explicit_sync_version:
        sync_explicit_labels(conn)
        conn.execute(
            "INSERT INTO app_metadata (key, value) VALUES ('explicit_label_sync_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [explicit_sync_version],
        )
    standout_favorite_version = '1'
    current_standout_favorite = conn.execute(
        "SELECT value FROM app_metadata WHERE key = 'standout_favorite_sync_version'"
    ).fetchone()
    if not current_standout_favorite or current_standout_favorite['value'] != standout_favorite_version:
        conn.execute(
            'UPDATE songs SET is_favorite = 1, updated_at = CURRENT_TIMESTAMP '
            'WHERE COALESCE(is_standout, 0) = 1 AND COALESCE(is_favorite, 0) = 0'
        )
        conn.execute(
            "INSERT INTO app_metadata (key, value) VALUES ('standout_favorite_sync_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [standout_favorite_version],
        )
    # Existing standout selections now mean Keep; archived history is preserved.
    conn.execute("UPDATE songs SET review_status = 'active', reviewed_at = COALESCE(reviewed_at, CURRENT_TIMESTAMP) "
                 "WHERE is_standout = 1 AND COALESCE(is_archived, 0) = 0 AND review_status != 'active'")
    conn.execute(
        'CREATE TABLE IF NOT EXISTS review_undo_actions ('
        'id INTEGER PRIMARY KEY AUTOINCREMENT, '
        'action_type TEXT NOT NULL, '
        'primary_song_id INTEGER NOT NULL, '
        'before_json TEXT NOT NULL, '
        'after_json TEXT NOT NULL, '
        'created_at TEXT DEFAULT CURRENT_TIMESTAMP, '
        'undone_at TEXT'
        ')'
    )
    conn.execute(
        'CREATE TABLE IF NOT EXISTS audio_relink_log ('
        'id INTEGER PRIMARY KEY AUTOINCREMENT, '
        'song_id INTEGER NOT NULL, '
        'old_path TEXT, '
        'new_path TEXT NOT NULL, '
        'method TEXT NOT NULL, '
        'created_at TEXT DEFAULT CURRENT_TIMESTAMP'
        ')'
    )
    conn.execute(
        'CREATE TABLE IF NOT EXISTS archive_file_moves ('
        'id INTEGER PRIMARY KEY AUTOINCREMENT, '
        'archive_action_id INTEGER NOT NULL, '
        'audio_group_key TEXT NOT NULL, '
        'media_kind TEXT NOT NULL, '
        'source_path TEXT NOT NULL, '
        'archived_path TEXT NOT NULL, '
        'created_at TEXT DEFAULT CURRENT_TIMESTAMP, '
        'restored_at TEXT'
        ')'
    )
    conn.execute(
        'CREATE TABLE IF NOT EXISTS suno_match_candidates ('
        'id INTEGER PRIMARY KEY AUTOINCREMENT, '
        'song_id INTEGER NOT NULL, '
        'suno_id TEXT NOT NULL, '
        'suno_title TEXT, '
        'suno_url TEXT, '
        'style_description TEXT, '
        'lyrics TEXT, '
        'version TEXT, '
        'duration REAL, '
        'created_at TEXT, '
        'metadata_json TEXT, '
        'match_reason TEXT, '
        'confidence TEXT, '
        'is_selected INTEGER NOT NULL DEFAULT 0, '
        'imported_at TEXT DEFAULT CURRENT_TIMESTAMP, '
        'UNIQUE(song_id, suno_id)'
        ')'
    )
    conn.execute('CREATE INDEX IF NOT EXISTS idx_suno_id ON songs(suno_id)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_audio_file_present ON songs(audio_file_present)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_songs_loudness_scan ON songs(audio_file_present, loudness_scanned_at)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_release_date ON songs(release_date)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_release_tracking_enabled ON songs(release_tracking_enabled)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_songs_is_archived ON songs(is_archived)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_songs_review_queue ON songs(is_archived, review_status, audio_file_present, created_at)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_songs_review_queue_requeued ON songs(is_archived, review_status, audio_file_present, review_requeued_at, created_at)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_review_undo_pending ON review_undo_actions(undone_at, id DESC)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_archive_file_moves_group ON archive_file_moves(audio_group_key, restored_at)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_archive_file_moves_action ON archive_file_moves(archive_action_id, restored_at)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_suno_match_candidates_song ON suno_match_candidates(song_id)')
    conn.commit()


def get_db():
    if 'db' not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        # The desktop app loads Library and Stats in parallel at startup.
        # Serialize migrations so both requests cannot add the same column.
        with SCHEMA_LOCK:
            ensure_schema(g.db)
    return g.db


@app.teardown_appcontext
def close_db(e=None):
    db = g.pop('db', None)
    if db:
        db.close()


# -- Routes --------------------------------------------------------------------

def find_ffmpeg():
    import glob
    import shutil
    candidates = [os.environ.get('IRIS_FFMPEG', ''), shutil.which('ffmpeg') or '']
    local = os.environ.get('LOCALAPPDATA', '')
    if local:
        candidates += sorted(glob.glob(os.path.join(local, 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg*', '*', 'bin', 'ffmpeg.exe')), reverse=True)
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


from studio import create_studio
app.register_blueprint(create_studio(get_db, resolve_audio_path, find_ffmpeg,
                                    os.path.join(os.path.dirname(__file__), 'studio.db')))

from clips import create_clips
app.register_blueprint(create_clips(get_db, resolve_audio_path, find_ffmpeg,
                                    os.path.join(os.path.dirname(__file__), 'studio.db'),
                                    CLIPS_ROOT, open_explorer_file_selection, open_explorer_folder))

@app.route('/')
def index():
    return render_template('index.html')


@app.route('/api/songs')
def list_songs():
    db       = get_db()
    artist   = request.args.get('artist', 'all')
    artists  = [value.strip() for value in request.args.get('artists', '').split(',') if value.strip()]
    versions = [value.strip().lower() for value in request.args.get('versions', '').split(',') if value.strip()]
    search   = request.args.get('search', '').strip()
    sort_key = request.args.get('sort', 'title')
    added_recent = request.args.get('added_recent', '')
    if added_recent not in ('', '7', '30'):
        return jsonify({'error': 'Invalid added-recent filter.'}), 400
    fav_only  = request.args.get('favorites', '0') == '1'
    missing_only = request.args.get('missing_info', '0') == '1'
    metadata_only = request.args.get('metadata_review', '0') == '1'
    standout_filter = request.args.get('standouts', '0')
    standout_only = standout_filter == '1'
    legacy    = request.args.get('legacy', '')
    uploaded  = request.args.get('uploaded', '')
    audio      = request.args.get('audio', '')
    archive    = request.args.get('archive', 'active')
    review     = request.args.get('review', 'all')
    states     = [value.strip() for value in request.args.get('states', '').split(',') if value.strip()]
    folder     = request.args.get('folder', '')
    tracker_only = request.args.get('tracker', '0') == '1'
    # Search mode: look through every folder (library, review queue, needs
    # review, archive, copyright), not just the tab that happens to be open.
    everywhere = request.args.get('everywhere', '0') == '1'
    if everywhere:
        folder, states, archive = '', [], 'all'
    no_lyrics  = request.args.get('no_lyrics', '0') == '1'
    page     = max(1, int(request.args.get('page', 1)))

    where, params = [], []

    valid_states = {'archived', 'metadata', 'unreviewed', 'active', 'hold'}
    if any(state not in valid_states for state in states):
        return jsonify({'error': 'Invalid library state filter.'}), 400
    if any(value not in ALL_ARTISTS for value in artists):
        return jsonify({'error': 'Invalid artist filter.'}), 400

    if everywhere:
        copyright_sql, copyright_params = copyright_path_sql()
        where.append('(audio_file_present = 1 OR COALESCE(is_archived, 0) = 1 OR ' + copyright_sql + ')')
        params.extend(copyright_params)
    elif states:
        # State filters are inclusive: selecting Archive and Needs Metadata
        # shows either set, while artist and other filters still narrow it.
        state_where = []
        review_states = [state for state in states if state in REVIEW_STATUSES]
        if review_states:
            state_where.append(
                "(COALESCE(is_archived, 0) = 0 AND audio_file_present = 1 "
                "AND COALESCE(review_status, 'unreviewed') IN (" + ', '.join('?' for _ in review_states) + '))'
            )
            params.extend(review_states)
        if 'metadata' in states:
            state_where.append(
                '(COALESCE(is_archived, 0) = 0 AND audio_file_present = 1 AND (' + METADATA_NEEDS_REVIEW + '))'
            )
        if 'archived' in states:
            state_where.append('COALESCE(is_archived, 0) = 1')
        where.append('(' + ' OR '.join(state_where) + ')')
    elif folder == 'copyright':
        pass  # the folder itself is the filter: archived or not, playable or not
    elif archive == 'only':
        where.append('COALESCE(is_archived, 0) = 1')
    elif archive != 'all':
        where.append('COALESCE(is_archived, 0) = 0')
        # The active Library is for songs that can actually be listened to.
        # Missing-audio records remain stored; Archive behavior is independent.
        where.append('audio_file_present = 1')

    if folder:
        try:
            folder_sql, folder_params = folder_filter_sql(folder)
        except ValueError as exc:
            return jsonify({'error': str(exc)}), 400
        where.append(folder_sql)
        params.extend(folder_params)

    if review != 'all':
        try:
            review = clean_review_status(review)
        except ValueError as exc:
            return jsonify({'error': str(exc)}), 400
        where.append("COALESCE(review_status, 'unreviewed') = ?")
        params.append(review)

    if artists:
        where.append('assigned_artist IN (' + ', '.join('?' for _ in artists) + ')')
        params.extend(artists)
    elif artist and artist != 'all':
        where.append('assigned_artist = ?')
        params.append(artist)

    if versions:
        where.append("LOWER(COALESCE(NULLIF(TRIM(version), ''), 'unknown')) IN (" + ', '.join('?' for _ in versions) + ')')
        params.extend(versions)

    if search:
        where.append('title LIKE ?')
        params.append('%' + search + '%')

    if added_recent:
        where.append('first_seen_at >= datetime(\'now\', ?)')
        params.append('-' + added_recent + ' days')

    if fav_only:
        where.append('is_favorite = 1')

    if tracker_only:
        where.append('COALESCE(release_tracking_enabled, 0) = 1')

    if no_lyrics:
        where.append("TRIM(COALESCE(lyrics, '')) = ''")

    if missing_only:
        where.append('(' + ACTIVE_MISSING_INFO + ')')

    if metadata_only:
        where.append('(' + METADATA_NEEDS_REVIEW + ')')

    if standout_only:
        where.append('COALESCE(is_standout, 0) = 1')
    elif standout_filter == 'exclude':
        where.append('COALESCE(is_standout, 0) = 0')

    if legacy == 'only':
        where.append('(' + IS_LEGACY + ') = 1')
    elif legacy == 'no':
        where.append('(' + IS_LEGACY + ') = 0')

    if uploaded == 'only':
        where.append('is_uploaded = 1')
    elif uploaded == 'no':
        where.append('is_uploaded = 0')

    if audio == 'missing':
        where.append('(audio_file_present IS NULL OR audio_file_present = 0)')
    elif audio == 'present':
        where.append('audio_file_present = 1')

    where_sql = ('WHERE ' + ' AND '.join(where)) if where else ''
    order_sql = VALID_SORTS.get(sort_key, VALID_SORTS['title'])

    path_sql = audio_path_sql()
    if folder:
        # Each folder card is one physical recording. Duplicate metadata rows
        # remain available to Library Health but never inflate file counts.
        total = db.execute(
            'SELECT COUNT(*) FROM (SELECT 1 FROM songs ' + where_sql + ' GROUP BY ' + path_sql + ')', params
        ).fetchone()[0]
    elif everywhere:
        # Search shows each recording once, the same as the folder views.
        dedupe_sql = (' AND (' + path_sql + " = '' OR id IN (SELECT MIN(id) FROM songs " + where_sql +
                      ' GROUP BY ' + path_sql + '))')
        total = db.execute('SELECT COUNT(*) FROM songs ' + where_sql + dedupe_sql, params + params).fetchone()[0]
    else:
        total = db.execute('SELECT COUNT(*) FROM songs ' + where_sql, params).fetchone()[0]

    offset = (page - 1) * PER_PAGE
    select_sql = (
        'SELECT id, title, style_description, version, '
        'source_account, assigned_artist, is_favorite, is_uploaded, is_standout, release_artifacts, explicit, '
        'release_tracking_enabled, release_date, '
        'COALESCE(is_archived, 0) AS is_archived, archive_reason, archived_at, '
        "COALESCE(review_status, 'unreviewed') AS review_status, reviewed_at, first_seen_at, needs_review_since_at, "
        'audio_file_present, audio_file_name, audio_file_path, COALESCE(playback_gain_db, 0) AS playback_gain_db, loudness_scanned_at, '
        'ai_recommended, ai_score, '
        '(SELECT COUNT(*) FROM suno_match_candidates smc WHERE smc.song_id = songs.id) AS suno_candidate_count, '
        '(' + ACTIVE_MISSING_INFO + ') AS missing_info, '
        '(' + IS_LEGACY + ') AS is_legacy '
        'FROM songs ' + where_sql
    )
    if folder:
        select_sql += ' AND id IN (SELECT MIN(id) FROM songs ' + where_sql + ' GROUP BY ' + path_sql + ')'
    elif everywhere:
        select_sql += dedupe_sql
    rows = db.execute(
        select_sql + ' '
        'ORDER BY ' + order_sql + ' '
        'LIMIT ? OFFSET ?',
        (params + params if folder or everywhere else params) + [PER_PAGE, offset]
    ).fetchall()

    songs = []
    for r in rows:
        item = dict(r)
        item['location'] = song_location(item)
        songs.append(item)
    return jsonify({
        'songs':    songs,
        'total':    total,
        'page':     page,
        'per_page': PER_PAGE,
    })


def review_artist_suggestion(song):
    """Sorter's artist pick for an unassigned song (pre-selected in Review, never auto-saved)."""
    try:
        pick = suggest_artist(song.get('title'), song.get('style_description'), song.get('lyrics') or '',
                              '', '', song.get('source_account') or '', song.get('version') or '',
                              song.get('suno_display_tags') or '')
    except Exception:
        return {}
    artist = 'Neutral' if pick.get('artist') == 'BDZ' else pick.get('artist')
    if artist not in REVIEW_ASSIGNABLE_ARTISTS or pick.get('confidence') == 'uncertain':
        return {}
    return {'suggested_artist': artist, 'suggestion_confidence': pick.get('confidence')}


def review_queue_filter_sql():
    """Playable unreviewed inbox recordings, including legacy or incomplete metadata."""
    folder_sql, params = folder_filter_sql('review_queue')
    return ("audio_file_present = 1 AND COALESCE(is_archived, 0) = 0 "
            "AND COALESCE(review_status, 'unreviewed') = 'unreviewed' AND " + folder_sql), params


@app.route('/api/review_queue')
def review_queue():
    """Return a playable review queue for a deliberate review category."""
    db = get_db()
    artist = request.args.get('artist', 'all')
    scope = request.args.get('scope', 'unreviewed').strip().lower()
    if scope not in {'unreviewed', 'clean', 'metadata', 'needs_review', 'keeps', 'top_tier', 'archived', 'artifacts', 'recent', 'reviewed'}:
        return jsonify({'error': 'Invalid review queue scope.'}), 400
    try:
        page = max(1, int(request.args.get('page', 1)))
        limit = min(2000, max(1, int(request.args.get('limit', PER_PAGE))))
    except ValueError:
        return jsonify({'error': 'Review queue page and limit must be numbers.'}), 400
    queue_scopes = {'unreviewed', 'clean', 'metadata'}
    where = ['audio_file_present = 1']
    params = []
    if scope in queue_scopes:
        # The queue is the physical Review Queue folder.  It is a sorting
        # inbox, so metadata and model-version gaps are warnings, not gates.
        queue_sql, queue_params = review_queue_filter_sql()
        where = [queue_sql]
        params.extend(queue_params)
        if scope == 'clean':
            where.append('NOT ' + METADATA_NEEDS_REVIEW)
        elif scope == 'metadata':
            where.append(METADATA_NEEDS_REVIEW)
        order_by = "CASE WHEN review_requeued_at IS NULL THEN 1 ELSE 0 END, review_requeued_at DESC, created_at ASC, id ASC"
    else:
        where.append('(' + IS_LEGACY + ') = 0')
        if scope == 'archived':
            where.append('COALESCE(is_archived, 0) = 1')
        elif scope != 'artifacts':
            where.append('COALESCE(is_archived, 0) = 0')
        if scope not in {'archived', 'artifacts'}:
            where.append('NOT ' + METADATA_NEEDS_REVIEW)
    if scope == 'needs_review':
        where.append("COALESCE(review_status, 'unreviewed') = 'hold'")
        order_by = 'reviewed_at DESC, id DESC'
    elif scope == 'keeps':
        where.append("COALESCE(review_status, 'unreviewed') = 'active'")
        where.append('COALESCE(is_standout, 0) = 0')
        order_by = 'reviewed_at DESC, id DESC'
    elif scope == 'top_tier':
        where.append('COALESCE(is_standout, 0) = 1')
        order_by = 'reviewed_at DESC, id DESC'
    elif scope == 'archived':
        order_by = 'archived_at DESC, id DESC'
    elif scope == 'artifacts':
        where.append('COALESCE(release_artifacts, 0) = 1')
        order_by = 'updated_at DESC, title COLLATE NOCASE ASC, id DESC'
    elif scope == 'recent':
        where.extend([
            "COALESCE(review_status, 'unreviewed') IN ('active', 'hold')",
            "datetime(COALESCE(reviewed_at, '')) >= datetime('now', '-7 days')",
        ])
        order_by = 'reviewed_at DESC, id DESC'
    elif scope == 'reviewed':
        where.append("COALESCE(review_status, 'unreviewed') IN ('active', 'hold')")
        order_by = 'reviewed_at DESC, id DESC'
    if artist and artist != 'all':
        if artist == 'Neutral':
            # Review Queue treats every non-core/legacy assignment as part of
            # Neutral. The stored assignment remains unchanged so this is a
            # reversible browsing rule, not a metadata rewrite.
            where.append(
                "COALESCE(NULLIF(TRIM(assigned_artist), ''), 'Unassigned') "
                "NOT IN ('Stillwater Pace', 'Amias Voss', 'Protest V')"
            )
        else:
            where.append('assigned_artist = ?')
            params.append(artist)

    where_sql = 'WHERE ' + ' AND '.join(where)
    path_sql = audio_path_sql()
    if scope in queue_scopes:
        total = db.execute(
            'SELECT COUNT(*) FROM (SELECT 1 FROM songs ' + where_sql + ' GROUP BY ' + path_sql + ')', params
        ).fetchone()[0]
    else:
        total = db.execute('SELECT COUNT(*) FROM songs ' + where_sql, params).fetchone()[0]
    offset = (page - 1) * limit
    select_sql = (
        'SELECT id, title, assigned_artist, version, style_description, lyrics, '
        'audio_file_present, audio_file_name, audio_file_path, COALESCE(playback_gain_db, 0) AS playback_gain_db, loudness_scanned_at, created_at, first_seen_at, needs_review_since_at, '
        'source_account, suno_id, suno_url, suno_source_files, suno_display_tags, '
        'release_tracking_enabled, release_date, explicit, is_favorite, is_uploaded, is_standout, release_artifacts, '
        'COALESCE(is_archived, 0) AS is_archived, archive_reason, archived_at, '
        "COALESCE(review_status, 'unreviewed') AS review_status, reviewed_at, "
        '(' + METADATA_NEEDS_REVIEW + ') AS metadata_needs_review '
        'FROM songs ' + where_sql
    )
    if scope in queue_scopes:
        select_sql += ' AND id IN (SELECT MIN(id) FROM songs ' + where_sql + ' GROUP BY ' + path_sql + ')'
    rows = db.execute(
        select_sql + ' '
        'ORDER BY ' + order_by + ' LIMIT ? OFFSET ?',
        (params + params if scope in queue_scopes else params) + [limit, offset],
    ).fetchall()
    songs = []
    for row in rows:
        song = dict(row)
        issues = []
        if not (song['style_description'] or '').strip():
            issues.append('Missing style')
        if not (song['lyrics'] or '').strip():
            issues.append('Missing lyrics')
        if song['metadata_needs_review'] and not issues:
            issues.append('Conflicting duplicate metadata')
        song['metadata_issues'] = issues
        if (song['assigned_artist'] or 'Unassigned').strip() in ('', 'Unassigned'):
            song.update(review_artist_suggestion(song))
        songs.append(song)
    return jsonify({
        'songs': songs,
        'total': total,
        'page': page,
        'per_page': limit,
        'scope': scope,
    })


@app.route('/api/release_candidates')
def release_candidates():
    db = get_db()
    search = request.args.get('search', '').strip()
    artist = request.args.get('artist', 'all')

    copyright_sql, copyright_params = copyright_path_sql()
    where, params = ['release_tracking_enabled = 0', 'COALESCE(is_archived, 0) = 0', 'COALESCE(release_artifacts, 0) = 0',
                     'NOT (' + copyright_sql + ')'], list(copyright_params)
    if artist and artist != 'all':
        where.append('assigned_artist = ?')
        params.append(artist)
    if search:
        where.append('title LIKE ?')
        params.append('%' + search + '%')

    rows = db.execute(
        'SELECT id, title, assigned_artist, version, audio_file_present, is_standout '
        'FROM songs WHERE ' + ' AND '.join(where) + ' '
        'ORDER BY audio_file_present DESC, is_standout DESC, title COLLATE NOCASE ASC LIMIT 12',
        params
    ).fetchall()

    return jsonify({'songs': [dict(row) for row in rows]})


@app.route('/api/songs/<int:song_id>')
def get_song(song_id):
    db  = get_db()
    row = db.execute(
        'SELECT *, '
        '(SELECT COUNT(*) FROM suno_match_candidates smc WHERE smc.song_id = songs.id) AS suno_candidate_count, '
        '(' + ACTIVE_MISSING_INFO + ') AS missing_info, '
        '(' + IS_LEGACY + ') AS is_legacy FROM songs WHERE id = ?',
        [song_id]
    ).fetchone()
    if not row:
        return jsonify({'error': 'Not found'}), 404
    return jsonify(dict(row))


@app.route('/api/songs/<int:song_id>', methods=['PATCH'])
def update_song(song_id):
    db   = get_db()
    data = request.get_json(force=True)

    allowed = {'assigned_artist', 'is_favorite', 'is_uploaded', 'is_standout', 'release_artifacts', 'release_saved_for_later', 'title',
               'style_description', 'lyrics', 'version', 'source_account', 'reason',
               'suno_id', 'suno_url', 'suno_source_files',
               'suno_display_tags', 'suno_import_batch',
               'audio_file_path', 'audio_file_name',
               'audio_file_present', 'audio_file_last_seen'}
    updates = {k: v for k, v in data.items() if k in allowed}
    if 'is_uploaded' in updates and (type(updates['is_uploaded']) not in (int, bool) or updates['is_uploaded'] not in (0, 1)):
        return jsonify({'error': 'DistroKid upload status must be 0 or 1'}), 400
    if 'release_saved_for_later' in updates and (type(updates['release_saved_for_later']) not in (int, bool) or updates['release_saved_for_later'] not in (0, 1)):
        return jsonify({'error': 'Save for later must be 0 or 1'}), 400
    if 'is_standout' in updates and (type(updates['is_standout']) not in (int, bool) or updates['is_standout'] not in (0, 1)):
        return jsonify({'error': 'Standout must be 0 or 1'}), 400
    if 'release_artifacts' in updates and (type(updates['release_artifacts']) not in (int, bool) or updates['release_artifacts'] not in (0, 1)):
        return jsonify({'error': 'Release artifacts flag must be 0 or 1'}), 400

    if not updates:
        return jsonify({'error': 'No valid fields to update'}), 400
    existing = db.execute('SELECT * FROM songs WHERE id = ?', [song_id]).fetchone()
    if not existing:
        return jsonify({'error': 'Song not found'}), 404
    if updates.get('release_saved_for_later') == 1 and (
            not existing['release_tracking_enabled'] or existing['is_archived']
            or release_status_value(existing['release_date'], updates.get('is_uploaded', existing['is_uploaded'])) != 'Unscheduled'):
        return jsonify({'error': 'Only songs in Planned can be saved for later'}), 409
    if updates.get('is_standout') == 1:
        if existing['is_archived']:
            return jsonify({'error': 'Restore this song before marking it as a standout.'}), 409
        updates['review_status'] = 'active'
        updates['is_favorite'] = 1
        updates['needs_review_since_at'] = None
        updates['review_requeued_at'] = None

    decision_before = review_undo_snapshot(db, [song_id]) if 'is_standout' in updates else None

    if 'assigned_artist' in updates and updates['assigned_artist'] not in ALL_ARTISTS:
        return jsonify({'error': 'Invalid artist'}), 400
    if 'assigned_artist' in updates:
        locked = release_artist_lock_error(db, song_id, updates['assigned_artist'])
        if locked:
            return jsonify({'error': locked, 'artist_locked': True}), 409
    if 'title' in updates:
        updates['title'] = clean_title_value(updates['title'])
        if not updates['title']:
            return jsonify({'error': 'Title is required'}), 400
    if 'version' in updates:
        updates['version'] = normalize_version_value(updates['version'])
    if 'source_account' in updates:
        updates['source_account'] = normalize_source_account_value(updates['source_account'])

    if 'lyrics' in updates:
        updates['explicit'] = int(detect_explicit(updates['lyrics']))

    set_sql = ', '.join(k + ' = ?' for k in updates)
    marker_moves = []
    try:
        db.execute(
            'UPDATE songs SET ' + set_sql + (', reviewed_at = CURRENT_TIMESTAMP' if updates.get('is_standout') == 1 else '') + ', updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            list(updates.values()) + [song_id]
        )
        if {'style_description', 'lyrics'} & updates.keys():
            marker_moves = sync_metadata_marker(db, song_id)
        if updates.get('is_standout') == 1:
            marker_moves.extend(sync_review_status_media_location(db, song_id))
        if (any(key in updates and updates[key] != existing[key] for key in ('title', 'assigned_artist'))
                and not existing['is_archived'] and existing['audio_file_present']):
            updated_audio = db.execute('SELECT audio_file_name FROM songs WHERE id = ?', [song_id]).fetchone()
            if updated_audio['audio_file_name']:
                for field, queue_key in (('title', PHONE_TITLES_KEY), ('assigned_artist', PHONE_RECOPY_KEY)):
                    if field in updates and updates[field] != existing[field]:
                        queued = set(_meta_get(db, queue_key, []))
                        queued.add(phone_file_key(updated_audio['audio_file_name']))
                        _meta_set(db, queue_key, sorted(queued))
        if decision_before is not None:
            record_review_undo(
                db,
                'standout_on' if updates['is_standout'] else 'standout_off',
                song_id,
                decision_before,
                review_undo_snapshot(db, [song_id]),
            )
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError) as exc:
        db.rollback()
        rollback_renames(marker_moves)
        return jsonify({'error': str(exc)}), 409

    row = db.execute(
        'SELECT *, (' + IS_LEGACY + ') AS is_legacy FROM songs WHERE id = ?',
        [song_id]
    ).fetchone()
    return jsonify(dict(row))


@app.route('/api/songs/<int:song_id>/review_artist', methods=['POST'])
def assign_review_artist(song_id):
    """Assign a reviewed artist and safely rename the linked local audio file.

    This intentionally operates only on Iris's configured X: managed
    library. C: source folders and unrelated paths are never changed here.
    """
    db = get_db()
    data = request.get_json(force=True)
    artist = (data.get('assigned_artist') or '').strip()
    shared_audio_resolution = (data.get('shared_audio_resolution') or '').strip()
    if artist not in RENAMABLE_ARTISTS:
        return jsonify({'error': 'Choose a managed artist with a filename prefix'}), 400
    if shared_audio_resolution not in ('', 'assign_all'):
        return jsonify({'error': 'Choose a valid shared-audio resolution'}), 400

    row = db.execute(
        'SELECT id, title, assigned_artist, audio_file_path, audio_file_name, '
        'COALESCE(is_archived, 0) AS is_archived FROM songs WHERE id = ?',
        [song_id],
    ).fetchone()
    if not row:
        return jsonify({'error': 'Song not found'}), 404
    if row['is_archived']:
        return jsonify({'error': 'Restore this song before changing its artist assignment.'}), 409
    locked = release_artist_lock_error(db, song_id, artist)
    if locked:
        return jsonify({'error': locked, 'artist_locked': True}), 409

    source_path = resolve_audio_path(row, db)
    if not source_path or not os.path.isfile(source_path):
        return jsonify({'error': 'The linked managed-library audio file is not available to rename'}), 409
    if not is_in_audio_library(source_path):
        return jsonify({'error': 'Only files inside Iris’s configured managed library can be renamed'}), 409

    target_path = renamed_artist_filename(source_path, artist)
    if not target_path:
        return jsonify({'error': 'The audio filename has no recognizable artist prefix to replace'}), 409

    source_path = os.path.normpath(source_path)
    target_path = os.path.normpath(target_path)
    same_path = os.path.normcase(source_path) == os.path.normcase(target_path)
    shared_rows = db.execute(
        'SELECT id, title, assigned_artist FROM songs WHERE audio_file_path = ?', [source_path]
    ).fetchall()
    conflicting_shared_rows = [
        dict(shared) for shared in shared_rows
        if shared['id'] != song_id and shared['assigned_artist'] != artist
    ]
    if conflicting_shared_rows and shared_audio_resolution != 'assign_all':
        return jsonify({
            'error': 'This audio file is linked to another song with a different artist.',
            'shared_songs': conflicting_shared_rows,
            'resolution_required': 'assign_all',
        }), 409

    target_links = [] if same_path else db.execute(
        'SELECT id FROM songs WHERE audio_file_path = ?', [target_path]
    ).fetchall()
    if target_links:
        return jsonify({'error': 'Another database record already links to the target filename; nothing was changed'}), 409

    rename_pairs = [(source_path, target_path)]
    for lyric_source_path in matching_lyric_sidecars(source_path):
        lyric_target_path = renamed_artist_filename(lyric_source_path, artist)
        if lyric_target_path:
            rename_pairs.append((lyric_source_path, lyric_target_path))
    try:
        validate_file_renames(rename_pairs)
    except ManagedLibraryFileError as exc:
        return jsonify({'error': str(exc)}), 409

    renamed_paths = []
    audio_renamed = False
    try:
        for rename_source_path, rename_target_path in rename_pairs:
            if path_key(rename_source_path) == path_key(rename_target_path):
                continue
            # The browser cancels its audio stream before this request, but
            # Windows may take a moment to release a WAV or its lyric sidecar.
            rename_file_with_retry(rename_source_path, rename_target_path)
            renamed_paths.append((rename_source_path, rename_target_path))
            if path_key(rename_source_path) == path_key(source_path):
                audio_renamed = True

        if shared_audio_resolution == 'assign_all':
            db.execute(
                'UPDATE songs SET assigned_artist = ?, updated_at = CURRENT_TIMESTAMP WHERE audio_file_path = ?',
                [artist, source_path],
            )
        else:
            db.execute(
                'UPDATE songs SET assigned_artist = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                [artist, song_id],
            )
        if audio_renamed:
            db.execute(
                'UPDATE songs SET audio_file_path = ?, audio_file_name = ?, '
                'audio_file_last_seen = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP '
                'WHERE audio_file_path = ?',
                [target_path, os.path.basename(target_path), source_path],
            )
        db.commit()
    except OSError as exc:
        db.rollback()
        rollback_renames(renamed_paths)
        if getattr(exc, 'winerror', None) in (32, 33):
            return jsonify({'error': 'The audio or lyric file is still open in another player or preview. Close it and confirm the artist again. Nothing was changed.'}), 409
        return jsonify({'error': 'Could not rename the managed-library audio and lyric file pair: ' + str(exc)}), 500
    except sqlite3.Error as exc:
        db.rollback()
        rollback_renames(renamed_paths)
        return jsonify({'error': 'The database update failed; the audio and lyric renames were rolled back: ' + str(exc)}), 500

    updated = db.execute(
        'SELECT *, (' + IS_LEGACY + ') AS is_legacy FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    return jsonify({
        'song': dict(updated),
        'filename_renamed': audio_renamed,
        'previous_filename': os.path.basename(source_path),
        'audio_filename': os.path.basename(target_path),
        'updated_audio_links': len(shared_rows) if audio_renamed else 0,
        'shared_records_updated': len(shared_rows) if shared_audio_resolution == 'assign_all' else 1,
        'lyric_files_renamed': max(0, len(renamed_paths) - int(audio_renamed)),
    })


@app.route('/api/songs', methods=['POST'])
def create_song():
    db   = get_db()
    data = request.get_json(force=True)

    title = clean_title_value(data.get('title') or '')
    if not title:
        return jsonify({'error': 'Title is required'}), 400

    artist = data.get('assigned_artist', 'Unassigned')
    if artist not in ALL_ARTISTS:
        artist = 'Unassigned'

    cur = db.execute(
        'INSERT INTO songs '
        '(title, style_description, lyrics, explicit, version, source_account, assigned_artist, reason, '
        'suno_id, suno_url, suno_source_files, suno_display_tags, suno_import_batch) '
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        (
            title,
            (data.get('style_description') or '').strip(),
            (lyrics := (data.get('lyrics') or '').strip()),
            1 if detect_explicit(lyrics) else 0,
            normalize_version_value(data.get('version') or 'Unknown'),
            normalize_source_account_value(data.get('source_account') or ''),
            artist,
            (data.get('reason') or '').strip(),
            (data.get('suno_id') or '').strip(),
            (data.get('suno_url') or '').strip(),
            (data.get('suno_source_files') or '').strip(),
            (data.get('suno_display_tags') or '').strip(),
            (data.get('suno_import_batch') or '').strip(),
        )
    )
    db.commit()

    row = db.execute(
        'SELECT *, (' + IS_LEGACY + ') AS is_legacy FROM songs WHERE id = ?',
        [cur.lastrowid]
    ).fetchone()
    return jsonify(dict(row)), 201


@app.route('/api/songs/<int:song_id>', methods=['DELETE'])
def delete_song(song_id):
    db = get_db()
    db.execute('DELETE FROM suno_match_candidates WHERE song_id = ?', [song_id])
    db.execute('DELETE FROM songs WHERE id = ?', [song_id])
    db.commit()
    return jsonify({'ok': True})


@app.route('/api/songs/<int:song_id>/review', methods=['POST'])
def review_song(song_id):
    """Mark one active song as part of the catalog or on hold for later."""
    db = get_db()
    data = request.get_json(force=True) or {}
    try:
        status = clean_review_status(data.get('review_status'))
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400

    row = db.execute(
        'SELECT id, COALESCE(is_archived, 0) AS is_archived FROM songs WHERE id = ?',
        [song_id],
    ).fetchone()
    if not row:
        return jsonify({'error': 'Song not found'}), 404
    if row['is_archived']:
        return jsonify({'error': 'Restore this song before changing its review status.'}), 409

    before = review_undo_snapshot(db, [song_id])
    moved_paths = []
    try:
        db.execute(
            "UPDATE songs SET review_status = ?, reviewed_at = CURRENT_TIMESTAMP, review_requeued_at = NULL, "
            "needs_review_since_at = CASE WHEN ? = 'hold' THEN "
            "CASE WHEN review_status = 'hold' THEN needs_review_since_at ELSE CURRENT_TIMESTAMP END ELSE NULL END, "
            'is_standout = CASE WHEN ? = \'hold\' THEN 0 ELSE is_standout END, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [status, status, status, song_id],
        )
        moved_paths = sync_review_status_media_location(db, song_id)
        record_review_undo(
            db, 'keep' if status == 'active' else 'maybe', song_id,
            before, review_undo_snapshot(db, [song_id]),
        )
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError) as exc:
        db.rollback()
        rollback_renames(moved_paths)
        return jsonify({'error': str(exc)}), 409
    row = db.execute(
        "SELECT id, COALESCE(review_status, 'unreviewed') AS review_status, reviewed_at, is_standout "
        'FROM songs WHERE id = ?',
        [song_id],
    ).fetchone()
    return jsonify(dict(row))


@app.route('/api/songs/<int:song_id>/requeue', methods=['POST'])
def requeue_song(song_id):
    """Return one revisited song to the front of the unreviewed queue."""
    db = get_db()
    row = db.execute(
        'SELECT id, COALESCE(is_archived, 0) AS is_archived FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    if not row:
        return jsonify({'error': 'Song not found'}), 404
    moved_paths = []
    try:
        # Archive is reversible. A requeue must bring its audio and lyric
        # sidecar back before the song becomes playable again.
        if row['is_archived']:
            restore_song_ids(db, [song_id])
        db.execute(
            "UPDATE songs SET review_status = 'unreviewed', reviewed_at = NULL, "
            "needs_review_since_at = NULL, "
            "review_requeued_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), "
            'is_standout = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [song_id],
        )
        moved_paths = sync_review_status_media_location(db, song_id)
        db.commit()
    except ManagedLibraryFileError as exc:
        db.rollback()
        rollback_renames(moved_paths)
        return jsonify({'error': str(exc)}), 409
    row = db.execute(
        "SELECT id, COALESCE(is_archived, 0) AS is_archived, "
        "COALESCE(review_status, 'unreviewed') AS review_status, reviewed_at, review_requeued_at, is_standout "
        'FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    return jsonify(dict(row))


@app.route('/api/review/undo')
def review_undo_status():
    """Expose the newest reversible decision, including after an app restart."""
    return jsonify(review_undo_payload(get_db()))


@app.route('/api/review/undo', methods=['POST'])
def undo_review_decision():
    """Restore the prior review decision, including an archived X: media pair."""
    db = get_db()
    data = request.get_json(silent=True) or {}
    expected_id = data.get('action_id')
    if expected_id is not None and (not isinstance(expected_id, int) or isinstance(expected_id, bool)):
        return jsonify({'error': 'Invalid undo action.'}), 400
    action = latest_review_undo(db)
    if not action:
        return jsonify({'error': 'There is no review decision to undo.'}), 409
    if expected_id is not None and action['id'] != expected_id:
        return jsonify({'error': 'A newer decision is now available. Refresh Undo and try again.'}), 409
    payload = review_undo_payload(db, action)
    if not payload['available']:
        return jsonify({'error': payload['error']}), 409

    before = json.loads(action['before_json'])
    restored_paths = []
    moved_paths = []
    try:
        if action['action_type'] == 'archive':
            restored_paths = restore_archive_media_moves(db, archive_action_id=action['id'])
        for state in before:
            if 'is_favorite' in state:
                db.execute(
                    'UPDATE songs SET is_archived = ?, archive_reason = ?, archived_at = ?, '
                    'review_status = ?, reviewed_at = ?, is_standout = ?, is_favorite = ?, updated_at = CURRENT_TIMESTAMP '
                    'WHERE id = ?',
                    [
                        state['is_archived'], state['archive_reason'], state['archived_at'],
                        state['review_status'], state['reviewed_at'], state['is_standout'], state['is_favorite'], state['id'],
                    ],
                )
            else:
                # Historical undo entries predate favorite state in snapshots.
                db.execute(
                    'UPDATE songs SET is_archived = ?, archive_reason = ?, archived_at = ?, '
                    'review_status = ?, reviewed_at = ?, is_standout = ?, updated_at = CURRENT_TIMESTAMP '
                    'WHERE id = ?',
                    [
                        state['is_archived'], state['archive_reason'], state['archived_at'],
                        state['review_status'], state['reviewed_at'], state['is_standout'], state['id'],
                    ],
                )
            if 'needs_review_since_at' in state:
                db.execute('UPDATE songs SET needs_review_since_at = ? WHERE id = ?',
                           [state['needs_review_since_at'], state['id']])
        for state in before:
            moved_paths.extend(sync_review_status_media_location(db, state['id']))
        db.execute('UPDATE review_undo_actions SET undone_at = CURRENT_TIMESTAMP WHERE id = ?', [action['id']])
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError) as exc:
        db.rollback()
        rollback_renames(moved_paths)
        rollback_renames(restored_paths)
        return jsonify({'error': str(exc)}), 409
    return jsonify({
        'undone': True,
        'action_id': action['id'],
        'label': payload['label'],
        'primary_song_id': action['primary_song_id'],
        'song_ids': [state['id'] for state in before],
        'next': review_undo_payload(db),
    })


@app.route('/api/songs/archive', methods=['POST'])
def archive_songs():
    db = get_db()
    data = request.get_json(force=True) or {}
    song_ids = data.get('song_ids')
    if not isinstance(song_ids, list) or any(not isinstance(song_id, int) or isinstance(song_id, bool) for song_id in song_ids):
        return jsonify({'error': 'song_ids must be a list of song IDs.'}), 400
    try:
        reason = clean_archive_reason(data.get('reason'))
        archived_ids = archive_song_ids(db, song_ids, reason)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    except LookupError as exc:
        return jsonify({'error': str(exc)}), 404
    except PermissionError as exc:
        return jsonify({'error': str(exc)}), 409
    except ManagedLibraryFileError as exc:
        return jsonify({'error': str(exc)}), 409
    return jsonify({'archived': len(archived_ids), 'song_ids': archived_ids, 'reason': reason})


@app.route('/api/songs/<int:song_id>/archive', methods=['POST'])
def archive_song(song_id):
    db = get_db()
    data = request.get_json(silent=True) or {}
    try:
        reason = clean_archive_reason(data.get('reason'))
        archived_ids = archive_song_ids(db, [song_id], reason)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    except LookupError as exc:
        return jsonify({'error': str(exc)}), 404
    except PermissionError as exc:
        return jsonify({'error': str(exc)}), 409
    except ManagedLibraryFileError as exc:
        return jsonify({'error': str(exc)}), 409
    return jsonify({'archived': bool(archived_ids), 'id': song_id, 'reason': reason})


@app.route('/api/songs/restore', methods=['POST'])
def restore_songs():
    db = get_db()
    data = request.get_json(force=True) or {}
    song_ids = data.get('song_ids')
    if not isinstance(song_ids, list) or any(not isinstance(song_id, int) or isinstance(song_id, bool) for song_id in song_ids):
        return jsonify({'error': 'song_ids must be a list of song IDs.'}), 400
    try:
        restored_ids = restore_song_ids(db, song_ids)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    except LookupError as exc:
        return jsonify({'error': str(exc)}), 404
    except ManagedLibraryFileError as exc:
        return jsonify({'error': str(exc)}), 409
    return jsonify({'restored': len(restored_ids), 'song_ids': restored_ids})


@app.route('/api/songs/<int:song_id>/restore', methods=['POST'])
def restore_song(song_id):
    db = get_db()
    try:
        restored_ids = restore_song_ids(db, [song_id])
    except LookupError:
        return jsonify({'error': 'Song not found'}), 404
    except ManagedLibraryFileError as exc:
        return jsonify({'error': str(exc)}), 409
    return jsonify({'restored': bool(restored_ids), 'id': song_id, 'song_ids': restored_ids})


@app.route('/api/releases')
def list_releases():
    db = get_db()
    artist = request.args.get('artist', 'all')
    search = request.args.get('search', '').strip()
    status_filter = request.args.get('status', 'All')
    explicit_filter = request.args.get('explicit', 'All')
    sort_key = request.args.get('sort', 'releaseDate')
    direction = request.args.get('direction', 'desc')

    where, params = ['release_tracking_enabled = 1', 'COALESCE(is_archived, 0) = 0', 'COALESCE(release_artifacts, 0) = 0'], []
    if artist and artist != 'all':
        where.append('assigned_artist = ?')
        params.append(artist)
    if search:
        where.append(
            '(title LIKE ? OR assigned_artist LIKE ? OR style_description LIKE ? OR lyrics LIKE ?)'
        )
        params.extend(['%' + search + '%'] * 4)
    if explicit_filter == 'Explicit':
        where.append('explicit = 1')
    elif explicit_filter == 'Clean':
        where.append('(explicit IS NULL OR explicit = 0)')

    where_sql = ('WHERE ' + ' AND '.join(where)) if where else ''
    rows = db.execute(
        'SELECT id, title, assigned_artist, style_description, lyrics, release_tracking_enabled, release_date, explicit, '
        'google_drive_promo_link, release_created_at, release_updated_at, is_standout, is_uploaded, '
        'audio_file_present, audio_file_path, audio_file_name, version, '
        'created_at, updated_at FROM songs ' + where_sql,
        params
    ).fetchall()

    releases = []
    for row in rows:
        item = dict(row)
        item['release_status'] = release_status_value(item.get('release_date'), item.get('is_uploaded'))
        if status_filter != 'All' and item['release_status'] != status_filter:
            continue
        releases.append(item)

    all_rows = db.execute(
        'SELECT id, title, assigned_artist, release_date, is_uploaded FROM songs '
        'WHERE release_tracking_enabled = 1 AND COALESCE(is_archived, 0) = 0 AND COALESCE(release_artifacts, 0) = 0'
    ).fetchall()
    active_date = None
    today = date.today().isoformat()
    for row in all_rows:
        rd = row['release_date']
        if row['is_uploaded'] and rd and rd <= today and (active_date is None or rd > active_date):
            active_date = rd
    active_ids = [row['id'] for row in all_rows if row['is_uploaded'] and active_date and row['release_date'] == active_date]
    active_titles = [row['title'] for row in all_rows if row['is_uploaded'] and active_date and row['release_date'] == active_date]

    def release_sort_value(item):
        if sort_key == 'artist':
            return (item.get('assigned_artist') or '').lower()
        if sort_key == 'songTitle':
            return (item.get('title') or '').lower()
        if sort_key == 'status':
            return {'Scheduled': 0, 'Released': 1, 'Unscheduled': 2}.get(item['release_status'], 3)
        if sort_key == 'explicit':
            return 1 if item.get('explicit') else 0
        return item.get('release_date') or '9999-99-99'

    reverse = direction == 'desc' and sort_key != 'releaseDate'
    releases.sort(key=lambda item: (release_sort_value(item), (item.get('title') or '').lower()), reverse=reverse)
    if sort_key == 'releaseDate' and direction == 'desc':
        dated = [item for item in releases if item.get('release_date')]
        undated = [item for item in releases if not item.get('release_date')]
        dated.sort(key=lambda item: item['release_date'], reverse=True)
        undated.sort(key=lambda item: (item.get('title') or '').lower())
        releases = dated + undated

    all_statuses = [release_status_value(row['release_date'], row['is_uploaded']) for row in all_rows]
    released_dates = sorted([row['release_date'] for row in all_rows if row['is_uploaded'] and row['release_date'] and row['release_date'] <= today])
    scheduled_dates = sorted([row['release_date'] for row in all_rows if row['is_uploaded'] and row['release_date'] and row['release_date'] > today])
    calendar_releases = [
        {
            'id': row['id'],
            'title': row['title'],
            'assigned_artist': row['assigned_artist'],
            'release_date': row['release_date'],
        }
        for row in all_rows
        if row['release_date']
    ]
    by_artist = db.execute(
        'SELECT assigned_artist, COUNT(*) AS count FROM songs '
        'WHERE release_tracking_enabled = 1 AND COALESCE(is_archived, 0) = 0 AND COALESCE(release_artifacts, 0) = 0 '
        'GROUP BY assigned_artist ORDER BY assigned_artist'
    ).fetchall()

    return jsonify({
        'songs': releases,
        'active_ids': active_ids,
        'summary': {
            'total': len(all_rows),
            'active_titles': active_titles,
            'released': all_statuses.count('Released'),
            'scheduled': all_statuses.count('Scheduled'),
            'unscheduled': all_statuses.count('Unscheduled'),
            'last_released_date': released_dates[-1] if released_dates else '',
            'next_scheduled_date': scheduled_dates[0] if scheduled_dates else '',
            'by_artist': [dict(row) for row in by_artist],
            'calendar_releases': calendar_releases,
        }
    })


def mark_release_fire(db, song_id):
    """Mark Fire without enabling release tracking. Same effect as the Review desk's
    Fire: standout + favorite + reviewed, and the WAV moves out of Review Queue /
    Needs Review into the main library. Recorded in review undo. Returns file
    moves so callers can roll them back if their transaction fails."""
    row = db.execute(
        "SELECT COALESCE(is_standout, 0) AS is_standout, COALESCE(review_status, 'unreviewed') AS review_status, "
        'COALESCE(is_archived, 0) AS is_archived FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    if not row or row['is_archived']:
        return []
    if row['is_standout'] and row['review_status'] == 'active':
        return sync_review_status_media_location(db, song_id)
    before = review_undo_snapshot(db, [song_id])
    db.execute(
        "UPDATE songs SET is_standout = 1, is_favorite = 1, review_status = 'active', "
        'reviewed_at = COALESCE(reviewed_at, CURRENT_TIMESTAMP), needs_review_since_at = NULL, review_requeued_at = NULL, '
        'updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [song_id]
    )
    moves = sync_review_status_media_location(db, song_id)
    record_review_undo(db, 'standout_on', song_id, before, review_undo_snapshot(db, [song_id]))
    return moves


RELEASE_FIRE_BACKFILL_VERSION = '1'


def backfill_release_fire():
    """One-time: songs already in the tracker become Fire. Runs at startup on
    the PC (it may move Review Queue WAVs, which needs X:)."""
    with app.app_context():
        db = get_db()
        done = db.execute("SELECT value FROM app_metadata WHERE key = 'release_fire_backfill_version'").fetchone()
        if done and done['value'] == RELEASE_FIRE_BACKFILL_VERSION:
            return 0
        ids = [r['id'] for r in db.execute(
            'SELECT id FROM songs WHERE release_tracking_enabled = 1 AND COALESCE(is_archived, 0) = 0 '
            "AND NOT (COALESCE(is_standout, 0) = 1 AND COALESCE(review_status, '') = 'active')"
        ).fetchall()]
        changed = 0
        for song_id in ids:
            moves = []
            try:
                moves = mark_release_fire(db, song_id)
                db.commit()
                changed += 1
            except (sqlite3.Error, ManagedLibraryFileError, OSError):
                db.rollback()
                rollback_renames(moves)
        db.execute(
            "INSERT INTO app_metadata (key, value) VALUES ('release_fire_backfill_version', ?) "
            'ON CONFLICT(key) DO UPDATE SET value = excluded.value', [RELEASE_FIRE_BACKFILL_VERSION]
        )
        db.commit()
        return changed


@app.route('/api/songs/<int:song_id>/release', methods=['PATCH'])
def update_song_release(song_id):
    db = get_db()
    data = request.get_json(force=True)
    current = db.execute('SELECT lyrics, is_archived, release_artifacts, google_drive_promo_link FROM songs WHERE id = ?', [song_id]).fetchone()
    if not current:
        return jsonify({'error': 'Not found'}), 404
    if current['is_archived']:
        return jsonify({'error': 'Restore this song before adding it to the Release Tracker.'}), 409
    if current['release_artifacts']:
        return jsonify({'error': 'Remove the artifact flag before adding this song to the Release Tracker.'}), 409
    try:
        cleaned = clean_release_payload(data)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    if 'google_drive_promo_link' not in data and 'googleDrivePromoLink' not in data:
        cleaned['google_drive_promo_link'] = current['google_drive_promo_link'] or ''  # Drive links are no longer edited in Iris
    locked = release_artist_lock_error(db, song_id, cleaned['assigned_artist'])
    if locked:
        return jsonify({'error': locked, 'artist_locked': True}), 409

    artist_sql = ', assigned_artist = ?' if cleaned['assigned_artist'] else ''
    params = [
        cleaned['release_date'],
        1 if detect_explicit(current['lyrics'] or '') else 0,
        cleaned['google_drive_promo_link'],
    ]
    if cleaned['assigned_artist']:
        params.append(cleaned['assigned_artist'])
    params.append(song_id)

    db.execute(
        'UPDATE songs SET release_tracking_enabled = 1, release_date = ?, explicit = ?, google_drive_promo_link = ?'
        + artist_sql + ', release_created_at = COALESCE(release_created_at, CURRENT_TIMESTAMP), '
        'release_updated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        params
    )
    moves = []
    try:
        moves = mark_release_fire(db, song_id)
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError, OSError) as exc:
        db.rollback()
        rollback_renames(moves)
        return jsonify({'error': f'Could not mark it Fire: {exc}'}), 409
    row = db.execute(
        'SELECT id, title, assigned_artist, style_description, lyrics, release_tracking_enabled, release_date, '
        'explicit, google_drive_promo_link, release_created_at, release_updated_at FROM songs WHERE id = ?',
        [song_id]
    ).fetchone()
    if not row:
        return jsonify({'error': 'Not found'}), 404
    item = dict(row)
    item['release_status'] = release_status_value(item.get('release_date'), item.get('is_uploaded'))
    return jsonify(item)


@app.route('/api/songs/<int:song_id>/distrokid-upload', methods=['POST'])
def confirm_distrokid_upload(song_id):
    data = request.get_json(silent=True)
    try:
        release_date = data.get('release_date', '') if isinstance(data, dict) else ''
        if not isinstance(release_date, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', release_date):
            raise ValueError()
        date.fromisoformat(release_date)
    except ValueError:
        return jsonify({'error': 'Choose a valid release date.'}), 400
    db = get_db()
    try:
        db.execute('BEGIN IMMEDIATE')
        song = db.execute('SELECT * FROM songs WHERE id = ?', [song_id]).fetchone()
        if not song:
            db.rollback()
            return jsonify({'error': 'Song not found'}), 404
        if not song['release_tracking_enabled'] or song['is_archived'] or song['release_artifacts']:
            db.rollback()
            return jsonify({'error': 'This song is not eligible for the Release Tracker.'}), 409
        if song['release_date'] and song['release_date'] != release_date:
            db.rollback()
            return jsonify({'error': 'This song already has a different date. Refresh before marking it uploaded.'}), 409
        db.execute('UPDATE songs SET release_date = ?, is_uploaded = 1, release_updated_at = CURRENT_TIMESTAMP, '
                   'updated_at = CURRENT_TIMESTAMP WHERE id = ?', [release_date, song_id])
        db.commit()
        return jsonify(dict(db.execute('SELECT * FROM songs WHERE id = ?', [song_id]).fetchone()))
    except sqlite3.Error as exc:
        db.rollback()
        return jsonify({'error': str(exc)}), 409


@app.route('/api/releases/reorder-planned', methods=['POST'])
def reorder_dated_planned_releases():
    entries = request.get_json(silent=True)
    if not isinstance(entries, list) or not 2 <= len(entries) <= 2000 or any(
            not isinstance(entry, dict) or type(entry.get('id')) is not int or entry['id'] <= 0
            or not isinstance(entry.get('release_date'), str)
            or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', entry['release_date']) for entry in entries):
        return jsonify({'error': 'Supply dated Planned songs in their new order.'}), 400
    expected = {entry['id']: entry['release_date'] for entry in entries}
    if len(expected) != len(entries):
        return jsonify({'error': 'Each song can appear only once.'}), 400

    db = get_db()
    try:
        db.execute('BEGIN IMMEDIATE')
        rows = db.execute(
            "SELECT id, assigned_artist, release_date, is_uploaded, release_saved_for_later "
            "FROM songs WHERE release_tracking_enabled = 1 AND COALESCE(is_archived,0) = 0 "
            "AND COALESCE(release_artifacts,0) = 0 AND COALESCE(release_date,'') <> ''"
        ).fetchall()
        songs = {row['id']: row for row in rows}
        av_on = load_release_slots(db).get('Amias Voss', 0) > 0
        if any(sid not in songs or songs[sid]['release_date'] != old_date
               or songs[sid]['is_uploaded'] or songs[sid]['release_saved_for_later']
               or (songs[sid]['assigned_artist'] == 'Amias Voss' and not av_on)
               for sid, old_date in expected.items()):
            db.rollback()
            return jsonify({'error': 'The Planned list changed. Refresh and try again.'}), 409

        dates = dict(zip(expected, sorted(expected.values())))
        before = Counter((row['assigned_artist'] or 'Unassigned', row['release_date']) for row in rows)
        after = Counter((row['assigned_artist'] or 'Unassigned', dates.get(row['id'], row['release_date'])) for row in rows)
        if any(count > max(1, before[slot]) for slot, count in after.items()):
            db.rollback()
            return jsonify({'error': 'That move would give an artist two releases on the same date.'}), 409

        assignments = [{'id': sid, 'release_date': day} for sid, day in dates.items() if day != expected[sid]]
        db.executemany(
            'UPDATE songs SET release_date = ?, release_updated_at = CURRENT_TIMESTAMP, '
            'updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [(item['release_date'], item['id']) for item in assignments])
        db.commit()
        return jsonify({'assignments': assignments})
    except sqlite3.Error as exc:
        db.rollback()
        return jsonify({'error': str(exc)}), 409


@app.route('/api/releases/auto-date', methods=['POST'])
def auto_date_planned_releases():
    data = request.get_json(silent=True)
    ids = data.get('song_ids') if isinstance(data, dict) else None
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 2000
            or any(type(sid) is not int or sid <= 0 for sid in ids) or len(set(ids)) != len(ids)):
        return jsonify({'error': 'Supply the ordered list of songs shown in No date yet.'}), 400
    start_today = data.get('start_today', False)
    if type(start_today) is not bool:
        return jsonify({'error': 'Start today must be true or false.'}), 400
    if start_today and date.today().weekday() not in (1, 4):
        return jsonify({'error': 'Today is not a Tuesday or Friday. Refresh and choose the next available day.'}), 400
    db = get_db()
    try:
        db.execute('BEGIN IMMEDIATE')
        rows = db.execute('SELECT * FROM songs WHERE id IN (' + ','.join('?' for _ in ids) + ')', ids).fetchall()
        songs = {row['id']: row for row in rows}
        if len(songs) != len(ids) or any(
                not row['release_tracking_enabled'] or row['is_archived'] or row['release_artifacts']
                or row['release_saved_for_later'] or row['release_date'] for row in rows):
            db.rollback()
            return jsonify({'error': 'The list changed. Refresh and try again; only undated Planned songs can be auto-dated.'}), 409
        reserved = {(row['assigned_artist'] or 'Unassigned', row['release_date']) for row in db.execute(
            "SELECT assigned_artist, release_date FROM songs WHERE release_tracking_enabled = 1 "
            "AND COALESCE(is_archived,0)=0 AND COALESCE(release_artifacts,0)=0 AND COALESCE(release_date,'')<>''")}
        cursors, assignments = {}, []
        for sid in ids:
            artist = songs[sid]['assigned_artist'] or 'Unassigned'
            candidate = cursors[artist] + timedelta(days=1) if artist in cursors else date.today() + timedelta(days=0 if start_today else 1)
            while candidate.weekday() not in (1, 4) or (artist, candidate.isoformat()) in reserved:
                candidate += timedelta(days=1)
            chosen = candidate.isoformat()
            cursors[artist] = candidate
            reserved.add((artist, chosen))
            db.execute('UPDATE songs SET release_date = ?, release_updated_at = CURRENT_TIMESTAMP, '
                       'updated_at = CURRENT_TIMESTAMP WHERE id = ?', [chosen, sid])
            assignments.append({'id': sid, 'release_date': chosen})
        db.commit()
        return jsonify({'assignments': assignments, 'count': len(assignments)})
    except sqlite3.Error as exc:
        db.rollback()
        return jsonify({'error': str(exc)}), 409


@app.route('/api/songs/<int:song_id>/release/track', methods=['POST'])
def track_song_release(song_id):
    db = get_db()
    song_row = db.execute('SELECT lyrics, is_archived, release_artifacts FROM songs WHERE id = ?', [song_id]).fetchone()
    if not song_row:
        return jsonify({'error': 'Not found'}), 404
    if song_row['is_archived']:
        return jsonify({'error': 'Restore this song before adding it to the Release Tracker.'}), 409
    if song_row['release_artifacts']:
        return jsonify({'error': 'Remove the artifact flag before adding this song to the Release Tracker.'}), 409
    db.execute(
        'UPDATE songs SET release_tracking_enabled = 1, explicit = ?, '
        'release_created_at = COALESCE(release_created_at, CURRENT_TIMESTAMP), '
        'release_updated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [1 if detect_explicit(song_row['lyrics'] or '') else 0, song_id]
    )
    moves = []
    try:
        moves = mark_release_fire(db, song_id)
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError, OSError) as exc:
        db.rollback()
        rollback_renames(moves)
        return jsonify({'error': f'Could not mark it Fire: {exc}'}), 409
    row = db.execute(
        'SELECT id, title, assigned_artist, style_description, lyrics, release_tracking_enabled, release_date, explicit, '
        'google_drive_promo_link, release_created_at, release_updated_at '
        'FROM songs WHERE id = ?',
        [song_id]
    ).fetchone()
    if not row:
        return jsonify({'error': 'Not found'}), 404
    item = dict(row)
    item['release_status'] = release_status_value(item.get('release_date'), item.get('is_uploaded'))
    return jsonify(item)


@app.route('/api/releases/scan_explicit', methods=['POST'])
def scan_explicit():
    """Scan all tracked songs and set explicit flag from lyrics. Returns counts."""
    db = get_db()
    rows = db.execute(
        'SELECT id, lyrics FROM songs WHERE release_tracking_enabled = 1 AND COALESCE(release_artifacts, 0) = 0'
    ).fetchall()
    updated = 0
    for row in rows:
        flag = 1 if detect_explicit(row['lyrics'] or '') else 0
        db.execute(
            'UPDATE songs SET explicit = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [flag, row['id']]
        )
        updated += 1
    db.commit()
    explicit_count = db.execute(
        'SELECT COUNT(*) FROM songs WHERE release_tracking_enabled = 1 AND COALESCE(release_artifacts, 0) = 0 AND explicit = 1'
    ).fetchone()[0]
    return jsonify({'scanned': updated, 'explicit': explicit_count})


@app.route('/api/songs/<int:song_id>/release', methods=['DELETE'])
def untrack_song_release(song_id):
    db = get_db()
    db.execute(
        'UPDATE songs SET release_tracking_enabled = 0, '
        'release_updated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [song_id]
    )
    db.commit()
    return jsonify({'ok': True})


@app.route('/api/songs/<int:song_id>/suno_candidates')
def list_suno_candidates(song_id):
    db = get_db()
    rows = db.execute(
        'SELECT * FROM suno_match_candidates WHERE song_id = ? '
        'ORDER BY is_selected DESC, '
        'CASE confidence WHEN "duration_resolved" THEN 0 WHEN "unique_title" THEN 1 ELSE 2 END, '
        'duration DESC, id ASC',
        [song_id]
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@app.route('/api/songs/<int:song_id>/suno_candidates/<int:candidate_id>/apply', methods=['POST'])
def apply_suno_candidate(song_id, candidate_id):
    db = get_db()
    data = request.get_json(silent=True) or {}
    delete_others = data.get('delete_others', True)
    cand = db.execute(
        'SELECT * FROM suno_match_candidates WHERE id = ? AND song_id = ?',
        [candidate_id, song_id]
    ).fetchone()
    if not cand:
        return jsonify({'error': 'Candidate not found'}), 404

    metadata = cand['metadata_json'] or ''
    source_files = ''
    try:
        import json
        meta_obj = json.loads(metadata) if metadata else {}
        source_files = '\n'.join(meta_obj.get('source_files') or [])
    except Exception:
        source_files = ''

    marker_moves = []
    try:
        db.execute(
            'UPDATE songs SET '
            'suno_id = ?, suno_url = ?, style_description = ?, lyrics = ?, explicit = ?, version = ?, '
            'suno_source_files = ?, suno_display_tags = ?, suno_import_batch = ?, '
            'updated_at = CURRENT_TIMESTAMP '
            'WHERE id = ?',
            [
                cand['suno_id'], cand['suno_url'], cand['style_description'],
                cand['lyrics'], 1 if detect_explicit(cand['lyrics'] or '') else 0,
                normalize_version_value(cand['version'] or 'Unknown'),
                source_files, metadata, 'suno_candidate_selected',
                song_id
            ]
        )
        marker_moves = sync_metadata_marker(db, song_id)
        db.execute('UPDATE suno_match_candidates SET is_selected = 0 WHERE song_id = ?', [song_id])
        db.execute('UPDATE suno_match_candidates SET is_selected = 1 WHERE id = ?', [candidate_id])
        if delete_others:
            db.execute(
                'DELETE FROM suno_match_candidates WHERE song_id = ? AND id != ?',
                [song_id, candidate_id]
            )
        db.commit()
    except (sqlite3.Error, ManagedLibraryFileError) as exc:
        db.rollback()
        rollback_renames(marker_moves)
        return jsonify({'error': str(exc)}), 409

    row = db.execute(
        'SELECT *, '
        '(SELECT COUNT(*) FROM suno_match_candidates smc WHERE smc.song_id = songs.id) AS suno_candidate_count, '
        '(' + ACTIVE_MISSING_INFO + ') AS missing_info, '
        '(' + IS_LEGACY + ') AS is_legacy FROM songs WHERE id = ?',
        [song_id]
    ).fetchone()
    return jsonify(dict(row))


@app.route('/api/suno_candidates/<int:candidate_id>', methods=['DELETE'])
def delete_suno_candidate(candidate_id):
    db = get_db()
    db.execute('DELETE FROM suno_match_candidates WHERE id = ?', [candidate_id])
    db.commit()
    return jsonify({'ok': True})


@app.route('/api/stats')
def stats():
    db    = get_db()
    # SQLite CURRENT_TIMESTAMP is UTC, while the Desk is used in local time.
    # Count a local calendar day by querying its UTC start/end window instead
    # of comparing only the stored UTC date prefix.
    local_now = datetime.now().astimezone()
    local_midnight = datetime.combine(local_now.date(), datetime_time.min, tzinfo=local_now.tzinfo)
    today_start_utc = local_midnight.astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    tomorrow_start_utc = (local_midnight + timedelta(days=1)).astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    active_where = 'COALESCE(is_archived, 0) = 0'
    # Keep sidebar counts aligned with the audible, active Library list.
    library_where = active_where + ' AND audio_file_present = 1'

    def folder_count(folder, archived=False):
        folder_sql, folder_params = folder_filter_sql(folder)
        visibility = 'COALESCE(is_archived, 0) = 1' if archived else library_where
        return db.execute(
            'SELECT COUNT(*) FROM (SELECT 1 FROM songs WHERE ' + visibility + ' AND ' + folder_sql +
            ' GROUP BY ' + audio_path_sql() + ')', folder_params,
        ).fetchone()[0]

    folder_counts = {
        'all_songs': folder_count('all_songs'),
        'library': folder_count('library'),
        'review_queue': folder_count('review_queue'),
        'needs_review': folder_count('needs_review'),
        'archive': folder_count('archive', archived=True),
    }
    copyright_sql, copyright_params = copyright_path_sql()
    folder_counts['copyright'] = db.execute(
        'SELECT COUNT(*) FROM songs WHERE ' + copyright_sql, copyright_params
    ).fetchone()[0]
    queue_sql, queue_params = review_queue_filter_sql()
    review_queue_total = db.execute(
        'SELECT COUNT(*) FROM (SELECT 1 FROM songs WHERE ' + queue_sql +
        ' GROUP BY ' + audio_path_sql() + ')', queue_params,
    ).fetchone()[0]
    total    = db.execute('SELECT COUNT(*) FROM songs WHERE ' + library_where).fetchone()[0]
    archived = db.execute('SELECT COUNT(*) FROM songs WHERE COALESCE(is_archived, 0) = 1').fetchone()[0]
    metadata_needs_review = db.execute(
        'SELECT COUNT(*) FROM songs WHERE ' + library_where + " AND (" + IS_LEGACY + ") = 0 AND " + METADATA_NEEDS_REVIEW
    ).fetchone()[0]
    normal_reviewable_where = library_where + " AND (" + IS_LEGACY + ") = 0 AND NOT " + METADATA_NEEDS_REVIEW
    unreviewed = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + normal_reviewable_where + " "
        "AND COALESCE(review_status, 'unreviewed') = 'unreviewed'"
    ).fetchone()[0]
    # Progress includes archive decisions as completed work, even though those
    # records are intentionally hidden from the active Library.
    reviewable_where = "audio_file_present = 1 AND (" + IS_LEGACY + ") = 0 AND NOT " + METADATA_NEEDS_REVIEW
    reviewable_total = db.execute(
        'SELECT COUNT(*) FROM songs WHERE ' + reviewable_where
    ).fetchone()[0]
    reviewed_total = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + reviewable_where + " AND ("
        "COALESCE(is_archived, 0) = 1 OR COALESCE(review_status, 'unreviewed') IN ('active', 'hold'))"
    ).fetchone()[0]
    active_catalog = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + library_where + " AND review_status = 'active'"
    ).fetchone()[0]
    hold = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + library_where + " AND review_status = 'hold'"
    ).fetchone()[0]
    standouts = db.execute(
        'SELECT COUNT(*) FROM songs WHERE COALESCE(is_standout, 0) = 1 AND ' + library_where
    ).fetchone()[0]
    favs     = db.execute('SELECT COUNT(*) FROM songs WHERE is_favorite = 1 AND ' + library_where).fetchone()[0]
    uploaded = db.execute('SELECT COUNT(*) FROM songs WHERE is_uploaded = 1 AND ' + library_where).fetchone()[0]
    release_tracked = db.execute(
        'SELECT COUNT(*) FROM songs WHERE release_tracking_enabled = 1 AND COALESCE(release_artifacts, 0) = 0 AND ' + library_where
    ).fetchone()[0]
    missing_info = db.execute(
        'SELECT COUNT(*) FROM songs WHERE ' + library_where + ' AND (' + ACTIVE_MISSING_INFO + ')'
    ).fetchone()[0]
    audio_missing = db.execute(
        'SELECT COUNT(*) FROM songs WHERE ' + active_where + ' AND (' + LEGACY_NOT_DOWNLOADED + ')'
    ).fetchone()[0]
    rows  = db.execute(
        'SELECT assigned_artist, COUNT(*) AS count, '
        'SUM(' + IS_LEGACY + ') AS legacy_count '
        'FROM songs WHERE ' + library_where + ' GROUP BY assigned_artist'
    ).fetchall()
    total_legacy = db.execute(
        'SELECT COUNT(*) FROM songs WHERE ' + library_where + ' AND (' + IS_LEGACY + ') = 1'
    ).fetchone()[0]
    # This is an activity counter, not a snapshot of today's final states.
    # The reversible action log means re-reviewing a song updates the tally
    # immediately, shared-audio archives count once, and Undo removes the
    # action from today's total.
    reviewed_today_actions = {
        row['action_type']: row['count'] for row in db.execute(
            "SELECT action_type, COUNT(*) AS count FROM review_undo_actions "
            "WHERE undone_at IS NULL AND created_at >= ? AND created_at < ? "
            "GROUP BY action_type",
            [today_start_utc, tomorrow_start_utc],
        ).fetchall()
    }
    reviewed_today_keep = reviewed_today_actions.get('keep', 0)
    reviewed_today_maybe = reviewed_today_actions.get('maybe', 0)
    reviewed_today_archive = reviewed_today_actions.get('archive', 0)
    reviewed_today_top_tier = reviewed_today_actions.get('standout_on', 0)
    # All-time review stats are a current unique-song snapshot, matching the
    # sidebar's completed count. Unlike action history, Top Tier is a subset
    # of Keep and must not inflate the total by counting the same song twice.
    reviewed_all_time_keep = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + reviewable_where + " AND "
        "COALESCE(is_archived, 0) = 0 AND COALESCE(review_status, 'unreviewed') = 'active'"
    ).fetchone()[0]
    reviewed_all_time_maybe = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + reviewable_where + " AND "
        "COALESCE(is_archived, 0) = 0 AND COALESCE(review_status, 'unreviewed') = 'hold'"
    ).fetchone()[0]
    reviewed_all_time_archive = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + reviewable_where + " AND COALESCE(is_archived, 0) = 1"
    ).fetchone()[0]
    reviewed_all_time_top_tier = db.execute(
        "SELECT COUNT(*) FROM songs WHERE " + reviewable_where + " AND COALESCE(is_standout, 0) = 1"
    ).fetchone()[0]
    # Keep global sidebar counts intact; Review's artist chips select from this
    # same snapshot without another request or counting only the loaded queue.
    review_stats_by_artist = {
        artist: {
            'reviewed_all_time': dict.fromkeys(('keep', 'maybe', 'archive', 'top_tier', 'total'), 0),
            'reviewed_today': dict.fromkeys(('keep', 'maybe', 'archive', 'top_tier', 'total'), 0),
        } for artist in ASSIGNED_ARTISTS
    }
    artist_group = (
        "CASE WHEN assigned_artist IN ('Stillwater Pace','Amias Voss','Protest V') "
        "THEN assigned_artist ELSE 'Neutral' END"
    )
    for row in db.execute(
        'SELECT ' + artist_group + ' AS artist, '
        "SUM(COALESCE(is_archived,0)=0 AND COALESCE(review_status,'unreviewed')='active') AS keep, "
        "SUM(COALESCE(is_archived,0)=0 AND COALESCE(review_status,'unreviewed')='hold') AS maybe, "
        'SUM(COALESCE(is_archived,0)=1) AS archive, '
        'SUM(COALESCE(is_standout,0)=1) AS top_tier, '
        "SUM(COALESCE(is_archived,0)=1 OR COALESCE(review_status,'unreviewed') IN ('active','hold')) AS total "
        'FROM songs WHERE ' + reviewable_where + ' GROUP BY ' + artist_group
    ).fetchall():
        review_stats_by_artist[row['artist']]['reviewed_all_time'] = {
            key: int(row[key] or 0) for key in ('keep', 'maybe', 'archive', 'top_tier', 'total')
        }
    action_keys = {'keep': 'keep', 'maybe': 'maybe', 'archive': 'archive', 'standout_on': 'top_tier'}
    for row in db.execute(
        'SELECT ' + artist_group + ' AS artist, a.action_type, COUNT(*) AS count '
        'FROM review_undo_actions a LEFT JOIN songs s ON s.id=a.primary_song_id '
        'WHERE a.undone_at IS NULL AND a.created_at >= ? AND a.created_at < ? '
        'GROUP BY ' + artist_group + ', a.action_type',
        [today_start_utc, tomorrow_start_utc],
    ).fetchall():
        key = action_keys.get(row['action_type'])
        if key:
            counts = review_stats_by_artist[row['artist']]['reviewed_today']
            counts[key] = row['count']
            counts['total'] += row['count']
    return jsonify({
        'total':        total,
        'folder_counts': folder_counts,
        'review_queue_total': review_queue_total,
        'archived':     archived,
        'unreviewed':   unreviewed,
        'active_catalog': active_catalog,
        'hold':         hold,
        'standouts':    standouts,
        'total_legacy': total_legacy,
        'favorites':    favs,
        'uploaded':     uploaded,
        'release_tracked': release_tracked,
        'missing_info': missing_info,
        'audio_missing': audio_missing,
        'metadata_needs_review': metadata_needs_review,
        'legacy_not_downloaded': audio_missing,
        'review_progress': {
            'reviewed': reviewed_total,
            'remaining': unreviewed,
            'total': reviewable_total,
        },
        'reviewed_today': {
            'keep': reviewed_today_keep,
            'maybe': reviewed_today_maybe,
            'archive': reviewed_today_archive,
            'top_tier': reviewed_today_top_tier,
            'total': reviewed_today_keep + reviewed_today_maybe + reviewed_today_archive + reviewed_today_top_tier,
        },
        'reviewed_all_time': {
            'keep': reviewed_all_time_keep,
            'maybe': reviewed_all_time_maybe,
            'archive': reviewed_all_time_archive,
            'top_tier': reviewed_all_time_top_tier,
            'total': reviewed_total,
        },
        'review_stats_by_artist': review_stats_by_artist,
        'by_artist':    [dict(r) for r in rows],
        'all_by_artist': [dict(r) for r in db.execute(
            'SELECT assigned_artist, COUNT(*) AS count FROM songs WHERE COALESCE(is_archived, 0) = 0 AND audio_file_present = 1 GROUP BY assigned_artist'
        ).fetchall()],
    })


@app.route('/api/library_health')
def library_health():
    return jsonify(library_health_snapshot(get_db()))


@app.route('/api/audio/<int:song_id>')
def serve_audio(song_id):
    db  = get_db()
    row = db.execute(
        'SELECT id, title, audio_file_path, audio_file_name FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    if not row or (not row['audio_file_path'] and not row['audio_file_name']):
        return jsonify({'error': 'No audio file linked'}), 404
    path = resolve_audio_path(row, db)
    if not path:
        return jsonify({'error': 'Audio file not found in audio_library'}), 404
    mime = mimetypes.guess_type(path)[0] or 'audio/wav'
    # Windows' default Python file handle denies rename/delete while a browser
    # response is still draining. Allow managed moves while this read continues.
    if os.name == 'nt':
        from ctypes import wintypes
        import msvcrt
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                      wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        kernel.CreateFileW.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.CreateFileW(path, 0x80000000, 0x7, None, 3, 0x80, None)
        if handle == wintypes.HANDLE(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
        except Exception:
            kernel.CloseHandle(handle)
            raise
        stream = os.fdopen(fd, 'rb')
    else:
        stream = open(path, 'rb')
    try:
        info = os.fstat(stream.fileno())
        response = send_file(stream, mimetype=mime, download_name=os.path.basename(path),
                             conditional=False, last_modified=info.st_mtime,
                             etag=f'{song_id}-{info.st_mtime_ns}-{info.st_size}')
        response.content_length = info.st_size
        response.make_conditional(request.environ, accept_ranges=True, complete_length=info.st_size)
        return response
    except Exception:
        stream.close()
        raise


def resolve_drag_audio(song_id):
    """Resolve a library ID for native dragging without accepting client paths."""
    with app.app_context():
        db = get_db()
        row = db.execute(
            'SELECT id, title, audio_file_path, audio_file_name FROM songs WHERE id = ?',
            [song_id],
        ).fetchone()
        if not row:
            raise LookupError('Song not found.')
        path = resolve_audio_path(row, db)
        if not path or not os.path.isfile(path):
            raise LookupError('Audio file not found. Check its file location.')
        return os.path.abspath(path)


@app.route('/api/songs/<int:song_id>/open_location', methods=['POST'])
def open_file_location(song_id):
    db  = get_db()
    row = db.execute(
        'SELECT id, title, audio_file_path, audio_file_name FROM songs WHERE id = ?', [song_id]
    ).fetchone()
    if not row or (not row['audio_file_path'] and not row['audio_file_name']):
        return jsonify({'error': 'No audio file linked'}), 404
    path = resolve_audio_path(row, db)
    if path:
        folder = os.path.dirname(path)
        if os.path.isdir(folder):
            open_explorer_file_selection(path)
            return jsonify({'ok': True, 'path': path, 'folder': folder})

    folder = nearest_existing_folder(row['audio_file_path'])
    if folder:
        open_explorer_folder(folder)
        return jsonify({
            'ok': True,
            'warning': 'Audio file not found; opened nearest existing folder',
            'path': folder,
        })
    return jsonify({'error': 'Audio file not found in audio_library'}), 404


# ── Release export (backup of the tracker, written to X:) ─────────────────
def release_state_label(release_date, is_uploaded=0):
    return {'Unscheduled': 'Planned', 'Released': 'Out', 'Scheduled': 'Scheduled'}[release_status_value(release_date, is_uploaded)]


@app.route('/api/releases/export', methods=['POST'])
def export_releases():
    db = get_db()
    rows = db.execute(
        'SELECT id, title, assigned_artist, release_date, explicit, release_notes, '
        'version, audio_file_name, is_standout, is_uploaded, release_created_at, release_updated_at FROM songs '
        'WHERE release_tracking_enabled = 1 AND COALESCE(is_archived, 0) = 0 AND COALESCE(release_artifacts, 0) = 0 '
        "ORDER BY COALESCE(NULLIF(release_date, ''), '9999-12-31'), title COLLATE NOCASE"
    ).fetchall()
    records = [{
        'id': r['id'], 'title': r['title'], 'artist': r['assigned_artist'],
        'state': release_state_label(r['release_date'], r['is_uploaded']), 'release_date': r['release_date'] or '',
        'explicit': bool(r['explicit']), 'fire': bool(r['is_standout']),
        'notes': r['release_notes'] or '',
        'version': r['version'] or '', 'audio_file': r['audio_file_name'] or '',
        'added_to_tracker': r['release_created_at'] or '', 'updated': r['release_updated_at'] or '',
    } for r in rows]
    base = AUDIO_LIBRARY_ROOT if os.path.isdir(AUDIO_LIBRARY_ROOT) else os.path.dirname(DB_PATH)
    folder = os.path.join(base, 'Release Exports')
    os.makedirs(folder, exist_ok=True)
    stem = 'Release Tracker ' + datetime.now().strftime('%Y-%m-%d %H%M')
    json_path = os.path.join(folder, stem + '.json')
    csv_path = os.path.join(folder, stem + '.csv')
    with open(json_path, 'w', encoding='utf-8') as handle:
        json.dump({'exported_at': datetime.now().isoformat(timespec='seconds'), 'releases': records}, handle, indent=2, ensure_ascii=False)
    with open(csv_path, 'w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=list(records[0].keys()) if records else ['title'])
        writer.writeheader()
        writer.writerows(records)
    if request.args.get('open', '1') == '1':
        try:
            open_explorer_folder(folder)
        except Exception:  # noqa: BLE001 - opening Explorer is a convenience
            pass
    return jsonify({'ok': True, 'count': len(records), 'folder': folder, 'files': [csv_path, json_path]})


# ── Library scan (same scan that runs at launch) ─────────────────────────
@app.route('/api/library_scan', methods=['POST'])
def library_scan_now():
    from library_scan import run_library_scan  # lazy: library_scan imports this module
    current = load_startup_report(get_db())
    if current.get('status') == 'running':
        try:
            started = datetime.fromisoformat(current.get('started_at') or '')
        except ValueError:
            started = None
        if started and datetime.now() - started < timedelta(minutes=10):
            return jsonify({'error': 'A scan is already running.'}), 409
    return jsonify(run_library_scan(True))


# ── Release board: Friday drops, weekly slots, runway, Ready to release ──
RELEASE_SLOTS_KEY = 'release_slots'
DEFAULT_RELEASE_SLOTS = {'Stillwater Pace': 1, 'Protest V': 1, 'Amias Voss': 0, 'Neutral': 0}
RELEASE_WEEKDAY = 4  # Friday (Monday = 0)
def load_release_slots(db):
    row = db.execute('SELECT value FROM app_metadata WHERE key = ?', [RELEASE_SLOTS_KEY]).fetchone()
    slots = dict(DEFAULT_RELEASE_SLOTS)
    if row:
        try:
            saved = json.loads(row[0])
            slots.update({k: max(0, min(4, int(v))) for k, v in saved.items() if k in DEFAULT_RELEASE_SLOTS})
        except (ValueError, TypeError, AttributeError):
            pass
    return slots


@app.route('/api/releases/slots', methods=['GET', 'PUT'])
def release_slots():
    db = get_db()
    if request.method == 'PUT':
        body = request.get_json(silent=True) or {}
        slots = load_release_slots(db)
        for artist, value in body.items():
            if artist in DEFAULT_RELEASE_SLOTS:
                try:
                    slots[artist] = max(0, min(4, int(value)))
                except (TypeError, ValueError):
                    return jsonify({'error': f'Invalid slot count for {artist}.'}), 400
        db.execute('INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)', [RELEASE_SLOTS_KEY, json.dumps(slots)])
        db.commit()
    return jsonify(load_release_slots(db))



def studio_clip_counts():
    """{song_id: number of Studio clips}. Read-only; empty if studio.db is missing or odd."""
    path = os.path.join(os.path.dirname(__file__), 'studio.db')
    if not os.path.exists(path):
        return {}
    try:
        conn = sqlite3.connect(path, timeout=2)
        try:
            return {int(r[0]): int(r[1]) for r in conn.execute('SELECT song_id, COUNT(*) FROM projects GROUP BY song_id')}
        finally:
            conn.close()
    except Exception:
        return {}

@app.route('/api/releases/board')
def release_board():
    """Everything the Release Tracker screen needs in one call."""
    db = get_db()
    today = date.today()
    today_s = today.isoformat()
    slots = load_release_slots(db)
    rows = db.execute(
        'SELECT id, title, assigned_artist, release_date, explicit, is_standout, version, lyrics, style_description, '
        'audio_file_present, release_created_at, is_uploaded, release_saved_for_later '
        'FROM songs WHERE release_tracking_enabled = 1 AND COALESCE(is_archived, 0) = 0 '
        'AND COALESCE(release_artifacts, 0) = 0'
    ).fetchall()
    clip_counts = studio_clip_counts()
    songs = []
    for row in rows:
        item = dict(row)
        item['clip_count'] = clip_counts.get(item['id'], 0)
        rd = (item.get('release_date') or '').strip()
        item['release_date'] = rd or None
        item['state'] = {'Unscheduled': 'planned', 'Released': 'out', 'Scheduled': 'scheduled'}[release_status_value(rd, item['is_uploaded'])]
        songs.append(item)

    # Weekly slot occupancy on Fridays after today.
    taken = {}
    for item in songs:
        if item['state'] == 'scheduled':
            key = (item['release_date'], item['assigned_artist'])
            taken[key] = taken.get(key, 0) + 1
    days_ahead = (RELEASE_WEEKDAY - today.weekday()) % 7 or 7
    first_friday = today + timedelta(days=days_ahead)
    active = {artist: n for artist, n in slots.items() if n > 0}
    fridays = [first_friday + timedelta(weeks=i) for i in range(104)]
    runway, through = 0, None
    for friday in fridays:
        f = friday.isoformat()
        if active and all(taken.get((f, artist), 0) >= n for artist, n in active.items()):
            runway += 1
            through = f
        else:
            break
    next_open = {}
    for artist in DEFAULT_RELEASE_SLOTS:
        need = slots.get(artist, 0) or 1
        for friday in fridays:
            if taken.get((friday.isoformat(), artist), 0) < need:
                next_open[artist] = friday.isoformat()
                break

    ready_rows = db.execute(
        'SELECT id, title, assigned_artist, version, explicit, reviewed_at FROM songs '
        'WHERE is_standout = 1 AND COALESCE(release_tracking_enabled, 0) = 0 AND COALESCE(is_archived, 0) = 0 '
        'AND COALESCE(release_artifacts, 0) = 0 AND audio_file_present = 1 '
        "ORDER BY COALESCE(reviewed_at, '') DESC, title COLLATE NOCASE"
    ).fetchall()
    ready = {}
    for row in ready_rows:
        ready.setdefault(row['assigned_artist'] or 'Unassigned', []).append(dict(row))

    counts = {state: sum(1 for s in songs if s['state'] == state) for state in ('out', 'scheduled', 'planned')}
    return jsonify({
        'today': today_s,
        'songs': songs,
        'counts': counts,
        'slots': slots,
        'runway': {'fridays': runway, 'through': through, 'first_friday': first_friday.isoformat()},
        'next_open': next_open,
        'ready': ready,
    })


@app.route('/api/startup_report')
def startup_report():
    return jsonify(load_startup_report(get_db()))


@app.route('/api/startup_report/seen', methods=['POST'])
def startup_report_seen():
    db = get_db()
    report = load_startup_report(db)
    if report.get('status') == 'done':
        report['seen'] = True
        save_startup_report(db, report)
    return jsonify({'ok': True})


@app.route('/api/rescan_audio', methods=['POST'])
def rescan_audio():
    db = get_db()
    summary = rescan_audio_library(db)
    return jsonify(summary)


@app.after_request
def add_cors(response):
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Methods'] = 'GET, POST, PATCH, DELETE, OPTIONS'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type'
    response.headers['Access-Control-Allow-Private-Network'] = 'true'
    return response

@app.route('/api/songs/titles', methods=['OPTIONS'])
@app.route('/api/songs/bulk_import', methods=['OPTIONS'])
def options_handler():
    return '', 204

@app.route('/api/songs/titles', methods=['GET'])
def get_all_titles():
    db = get_db()
    rows = db.execute('SELECT id, title, suno_id FROM songs').fetchall()
    return jsonify([{'id': r['id'], 'title': r['title'], 'suno_id': r['suno_id']} for r in rows])

@app.route('/api/songs/bulk_import', methods=['POST', 'OPTIONS'])
def bulk_import():
    if request.method == 'OPTIONS':
        return '', 204
    db = get_db()
    data = request.get_json(force=True)
    songs = data.get('songs', [])
    batch = data.get('batch', 'suno_liked_import')

    def _content_snip(text, n=200):
        """Normalized first N chars of text for fuzzy content comparison."""
        return re.sub(r'[^a-z0-9]+', '', (text or '').lower())[:n]

    # Build lookup structures for existing songs
    existing_rows = db.execute(
        'SELECT title, suno_id, lyrics, style_description, suno_display_tags FROM songs'
    ).fetchall()
    existing_suno_ids = {r['suno_id'] for r in existing_rows if r['suno_id']}
    # norm_title -> list of (lyrics_snip, style_snip)
    existing_title_data = {}
    for r in existing_rows:
        nt = normalize_match_title(r['title'])
        ly = _content_snip(r['lyrics'])
        st = _content_snip((r['style_description'] or '') + ' ' + (r['suno_display_tags'] or ''))
        existing_title_data.setdefault(nt, []).append((ly, st))

    imported = []
    skipped = []

    for song in songs:
        suno_id = (song.get('suno_id') or '').strip()
        title = clean_title_value(song.get('title') or '')
        if not title:
            skipped.append({'reason': 'no title', 'suno_id': suno_id})
            continue

        # Skip if already exists by suno_id (strongest signal)
        if suno_id and suno_id in existing_suno_ids:
            skipped.append({'reason': 'dup_suno_id', 'title': title})
            continue

        # Title match + content match = duplicate; title match alone is not enough
        nt = normalize_match_title(title)
        if nt in existing_title_data:
            in_ly = _content_snip(song.get('lyrics'))
            in_st = _content_snip(song.get('style_description'))
            is_dup = any(
                (in_ly and ex_ly and in_ly == ex_ly) or
                (in_st and ex_st and in_st == ex_st) or
                (not in_ly and not in_st and not ex_ly and not ex_st)
                for ex_ly, ex_st in existing_title_data[nt]
            )
            if is_dup:
                skipped.append({'reason': 'dup_title_content', 'title': title})
                continue

        artist = normalize_source_account_value(song.get('source_account') or '')
        assigned = 'Unassigned'

        in_ly = _content_snip(song.get('lyrics'))
        in_st = _content_snip(song.get('style_description'))

        cur = db.execute(
            'INSERT INTO songs '
            '(title, style_description, lyrics, explicit, version, source_account, assigned_artist, '
            'suno_id, suno_url, suno_display_tags, suno_import_batch) '
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            (
                title,
                (song.get('style_description') or '').strip(),
                (lyrics := (song.get('lyrics') or '').strip()),
                1 if detect_explicit(lyrics) else 0,
                normalize_version_value(song.get('version') or 'Unknown'),
                artist,
                assigned,
                suno_id,
                f'https://suno.com/song/{suno_id}' if suno_id else '',
                (song.get('suno_display_tags') or '').strip(),
                batch,
            )
        )
        # Track in-batch to avoid re-importing within the same request
        if suno_id:
            existing_suno_ids.add(suno_id)
        existing_title_data.setdefault(nt, []).append((in_ly, in_st))
        imported.append({'id': cur.lastrowid, 'title': title})

    db.commit()
    return jsonify({'imported': len(imported), 'skipped': len(skipped), 'songs': imported})


if __name__ == '__main__':
    if not os.path.exists(DB_PATH):
        print('ERROR: library_clean.db not found.')
    else:
        with app.app_context():
            try:
                summary = rescan_audio_library(get_db())
                print(
                    f"Audio rescan: {summary['relinked']} re-linked, "
                    f"{summary['discovered']} discovered, "
                    f"{summary['already_ok']} already ok, "
                    f"{summary['still_missing']} still missing "
                    f"(of {summary['checked']} songs checked)"
                )
            except Exception as exc:
                print(f"Audio rescan skipped due to error: {exc}")
        print('Starting Iris at http://localhost:5000')
        threading.Timer(1.2, lambda: webbrowser.open('http://localhost:5000')).start()
        app.run(debug=False, port=5000)


# ── Phone sync: Local Music favorites -> Fire (release planning is manual) ──
# The phone app (apps/private_music_player) answers a read-only USB query:
#   adb shell content query --uri content://com.prote.localmusic.sync/favorites
# Sync only ever adds songs. Unfavoriting on the phone never removes anything,
# and later syncs preserve review decisions for already-imported songs.
PHONE_SYNC_URI = 'content://com.prote.localmusic.sync/favorites'
PHONE_SYNC_IMPORTED_KEY = 'phone_sync_imported'
PHONE_SYNC_LAST_KEY = 'phone_sync_last'
PHONE_SYNC_LOCK = threading.Lock()
PHONE_ARTIST_CODES = {'sp': 'Stillwater Pace', 'pv': 'Protest V', 'av': 'Amias Voss', 'n': 'Neutral'}
AUDIO_EXTENSIONS_RE = re.compile(r'\.(wav|mp3|m4a|flac|aac|ogg|opus|aiff?)$', re.I)


def find_adb():
    import shutil
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.environ.get('IRIS_ADB', ''),
        shutil.which('adb') or '',
        os.path.join(here, '..', 'private_music_player', '.toolchain', 'android-sdk', 'platform-tools', 'adb.exe'),
        os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return os.path.abspath(path)
    return None


def run_adb(args, timeout=20):
    adb = find_adb()
    if not adb:
        raise RuntimeError('adb was not found')
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)   # no console flash under pythonw
    result = subprocess.run([adb] + list(args), capture_output=True, timeout=timeout, creationflags=flags)
    return result.returncode, result.stdout.decode('utf-8', 'replace'), result.stderr.decode('utf-8', 'replace')


def phone_devices():
    """[(serial, state)] where state is 'device', 'unauthorized', 'offline', ..."""
    code, out, _ = run_adb(['devices'], timeout=8)
    if code != 0:
        return []
    found = []
    for line in out.splitlines()[1:]:
        parts = line.split()
        if len(parts) >= 2:
            found.append((parts[0], parts[1]))
    return found


def phone_status():
    if not find_adb():
        return {'adb': False, 'state': 'no_adb'}
    try:
        devices = phone_devices()
    except Exception as exc:  # noqa: BLE001 - report, never crash the UI poll
        return {'adb': True, 'state': 'error', 'error': str(exc)}
    ready = [s for s, st in devices if st == 'device']
    if ready:
        return {'adb': True, 'state': 'ready', 'serial': ready[0]}
    if any(st == 'unauthorized' for _, st in devices):
        return {'adb': True, 'state': 'unauthorized'}
    return {'adb': True, 'state': 'none'}


def read_phone_favorites(serial):
    code, out, err = run_adb(['-s', serial, 'exec-out', 'content', 'query', '--uri', PHONE_SYNC_URI], timeout=25)
    text = (out or '').strip()
    marker = text.find('json=')
    if marker < 0:
        hint = (err or text or '').strip()
        if 'Could not find provider' in hint or 'Unknown authority' in hint or 'No result found' in hint or not hint:
            raise RuntimeError('The phone app needs the update with PC sync (Iris for Android 0.2.12 or newer).')
        raise RuntimeError(hint.splitlines()[-1][:200])
    payload = json.loads(text[marker + 5:].strip())
    if payload.get('error'):
        raise RuntimeError('Phone app: ' + str(payload['error']))
    return payload


def _norm_words(value):
    value = (value or '').casefold().replace('’', "'")
    value = re.sub(r'\(\d+\)$', '', value.strip())
    value = re.sub(r"[^\w']+", ' ', value)
    return ' '.join(value.split())


def _file_stem(name):
    return AUDIO_EXTENSIONS_RE.sub('', os.path.basename((name or '').replace('\\', '/'))).strip()


def _exact_key(name):
    """Same file, any format: 'SP - Song-.wav' and 'SP - Song-.mp3' match, 'SP - Song.wav' doesn't.
    Iris uses a trailing '-' (and '(1)') to tell takes of the same title apart."""
    return ' '.join(_file_stem(name).casefold().replace('’', "'").split())


def phone_export_stem(stem):
    """Normalize only a legacy artist-code underscore for phone filenames."""
    return re.sub(r'^\s*(sp|pv|av|n)_\s*', r'\1 - ', stem or '', count=1, flags=re.I)


def phone_progress_label(stem, title=''):
    """Show the readable, normalized name while keeping IDs in the actual filename."""
    label = phone_export_stem(stem)
    label = re.sub(r'\s+\[[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\]$', '', label, flags=re.I)
    return label or title or stem


def phone_file_key(name):
    """Exact phone identity while treating a legacy artist separator as canonical."""
    return _exact_key(phone_export_stem(_file_stem(name)))


def _file_key(name):
    return _norm_words(_file_stem(name).rstrip('-_ '))


def _split_prefix(stem):
    """'SP - Midnight Slide Talk' -> ('Stillwater Pace', 'Midnight Slide Talk')"""
    m = re.match(r'^\s*(sp|pv|av|n)\s*[-–—]\s*(.+)$', stem or '', re.I)
    if m:
        return PHONE_ARTIST_CODES[m.group(1).lower()], m.group(2)
    return None, stem


def match_phone_favorites(db, favorites):
    rows = db.execute(
        'SELECT id, title, assigned_artist, audio_file_name, audio_file_path, review_status, is_standout, '
        'release_tracking_enabled, is_archived, release_artifacts, is_favorite FROM songs'
    ).fetchall()
    by_exact, by_file, by_title = {}, {}, {}
    by_id = {row['id']: row for row in rows}
    for row in rows:
        name = row['audio_file_name'] or os.path.basename((row['audio_file_path'] or '').replace('\\', '/'))
        if name:
            by_exact.setdefault(_exact_key(name), []).append(row)
            by_file.setdefault(_file_key(name), []).append(row)
        by_title.setdefault(_norm_words(row['title']), []).append(row)

    def rank(row):
        return (row['is_archived'] or 0, -(row['release_tracking_enabled'] or 0), -(row['is_standout'] or 0),
                0 if row['review_status'] == 'active' else 1, row['id'])

    results = []
    for fav in favorites:
        name = fav.get('name') or ''
        stem = AUDIO_EXTENSIONS_RE.sub('', name)
        prefix_artist, bare = _split_prefix(stem)
        artist = prefix_artist or (fav.get('artist') if fav.get('artist') in ALL_ARTISTS else None)
        linked = by_id.get(fav.get('desktopId'))
        hits, how = ([linked], 'desktop_id') if linked else (by_exact.get(_exact_key(name), []), 'file')
        if not hits:
            hits, how = by_file.get(_file_key(name), []), 'loose'
        if not hits:
            how = 'title'
            for title in (fav.get('title'), bare, stem):
                t_artist, t_bare = _split_prefix(title or '')
                cands = by_title.get(_norm_words(t_bare), [])
                want = t_artist or artist
                if want:
                    cands = [r for r in cands if r['assigned_artist'] == want]
                if cands:
                    hits = cands
                    break
        hits = sorted(hits, key=rank)
        # Several Iris records sharing one WAV is one recording; different files is a real guess.
        files = {(r['audio_file_path'] or f"#{r['id']}").casefold() for r in hits}
        guessed = how != 'file' and len(files) > 1
        candidates = []
        if guessed:
            seen_files = set()
            for candidate in hits:
                file_key = (candidate['audio_file_path'] or f"#{candidate['id']}").casefold()
                if file_key in seen_files:
                    continue
                seen_files.add(file_key)
                candidates.append(candidate)
        results.append({'phone': fav, 'name': name or fav.get('title') or '?', 'song': hits[0] if hits else None,
                        'how': how, 'guessed': guessed, 'options': len(files), 'candidates': candidates})
    return results


def sync_phone_favorites():
    """Sync favorites and file changes, then refresh the companion's catalog."""
    if not PHONE_SYNC_LOCK.acquire(blocking=False):
        return {'error': 'A phone sync is already running.'}, 409
    try:
        if PHONE_COPY['running']:
            return {'error': 'Phone files are still being copied. Wait for the copy and library refresh to finish.'}, 409
        status = phone_status()
        if status['state'] != 'ready':
            messages = {
                'no_adb': 'adb was not found on this PC.',
                'unauthorized': 'Unlock your phone and tap Allow on the USB debugging prompt.',
                'none': 'No phone found. Plug it in with USB debugging on.',
            }
            return {'error': messages.get(status['state'], status.get('error') or 'Phone not ready.'), 'state': status['state']}, 409
        payload = read_phone_favorites(status['serial'])
        favorites = payload.get('favorites') or []
        db = get_db()
        row = db.execute('SELECT value FROM app_metadata WHERE key = ?', [PHONE_SYNC_IMPORTED_KEY]).fetchone()
        try:
            imported = json.loads(row['value']) if row else {}
        except ValueError:
            imported = {}
        summary = {'total': len(favorites), 'added': [], 'favorites_updated': [], 'already': 0, 'skipped': [], 'unmatched': [], 'check': []}
        for item in match_phone_favorites(db, favorites):
            song = item['song']
            if not song:
                summary['unmatched'].append(item['name'])
                continue
            label = {'id': song['id'], 'title': song['title'], 'assigned_artist': song['assigned_artist']}
            if item['guessed']:
                # Ambiguous title match: never make a take choice on the user's behalf.
                summary['check'].append({
                    'phone_name': item['name'], 'options': item['options'],
                    'candidates': [
                        {'id': candidate['id'], 'title': candidate['title'],
                         'assigned_artist': candidate['assigned_artist'],
                         'file': os.path.basename((candidate['audio_file_path'] or '').replace('\\', '/'))}
                        for candidate in item['candidates']
                    ],
                })
                continue
            if song['release_tracking_enabled']:
                if not song['is_favorite'] and not song['is_archived']:
                    db.execute('UPDATE songs SET is_favorite = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                               [song['id']])
                    summary['favorites_updated'].append(label)
                summary['already'] += 1
                imported[str(song['id'])] = imported.get(str(song['id'])) or datetime.now().isoformat(timespec='seconds')
                continue
            if str(song['id']) in imported:
                if song['is_standout'] and not song['is_archived']:
                    summary['already'] += 1
                else:
                    summary['skipped'].append({**label, 'reason': 'already imported from phone; current review decision preserved'})
                continue
            if song['is_archived']:
                summary['skipped'].append({**label, 'reason': 'archived in Iris'})
                continue
            if song['release_artifacts']:
                summary['skipped'].append({**label, 'reason': 'flagged for artifacts'})
                continue
            moves = []
            try:
                lyrics = db.execute('SELECT lyrics FROM songs WHERE id = ?', [song['id']]).fetchone()['lyrics']
                db.execute(
                    'UPDATE songs SET explicit = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                    [1 if detect_explicit(lyrics or '') else 0, song['id']]
                )
                moves = mark_release_fire(db, song['id'])
                db.commit()
                imported[str(song['id'])] = datetime.now().isoformat(timespec='seconds')
                summary['added'].append(label)
            except (sqlite3.Error, ManagedLibraryFileError, OSError) as exc:
                db.rollback()
                rollback_renames(moves)
                summary['skipped'].append({**label, 'reason': f'could not add ({exc})'})
        last = {'at': datetime.now().isoformat(timespec='seconds'), 'total': summary['total'],
                'added': len(summary['added']), 'unmatched': len(summary['unmatched'])}
        for key, value in ((PHONE_SYNC_IMPORTED_KEY, imported), (PHONE_SYNC_LAST_KEY, last)):
            db.execute('INSERT INTO app_metadata (key, value) VALUES (?, ?) '
                       'ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, json.dumps(value)])
        db.commit()
        summary['trash'] = update_phone_trash(db, payload.get('trash') or [])
        summary['inventory'] = update_phone_inventory(db, payload, status['serial'])
        removed, remove_errors = remove_archived_phone_copies(
            db, status['serial'], summary['inventory'].get('root'), payload.get('files') or [])
        summary['archived_removed'] = removed
        summary['archive_remove_errors'] = remove_errors
        if payload.get('song_sync'):
            from phone_song_sync import sync_changes
            changes = sync_changes(db, payload, phone_wanted_songs(db), status['serial'], phone_file_key, run_adb)
            audio_changes = changes.pop('audio_changes')
            summary.update(changes)
            pending_audio = set(_meta_get(db, PHONE_RECOPY_KEY, []))
            pending_audio.update(phone_file_key(os.path.basename(item['path'].replace('\\', '/'))) for item in audio_changes)
            _meta_set(db, PHONE_RECOPY_KEY, sorted(pending_audio))
            db.commit()
            summary.update(titles_updated=[], title_update_errors=[])
        else:
            summary.update(sync_phone_titles(db, payload, status['serial']))
        from phone_library import refresh_library
        summary.update(refresh_library(payload, status['serial'], run_adb))
        if summary['library_refreshed']:
            payload = read_phone_favorites(status['serial'])
        summary['inventory'] = update_phone_inventory(db, payload, status['serial'])
        from phone_dates import sync_dates
        summary.update(sync_dates(db, payload, status['serial'], phone_file_key, run_adb))
        from phone_favorites import sync_favorites
        summary.update(sync_favorites(db, payload, status['serial'], phone_file_key, run_adb))
        last['details'] = {key: summary[key] for key in (
            'added', 'favorites_updated', 'skipped', 'unmatched', 'check', 'trash',
            'archived_removed', 'archive_remove_errors', 'inventory', 'titles_updated', 'title_update_errors', 'dates_updated', 'date_sync_errors',
            'phone_favorites_supported', 'phone_favorites_added', 'favorite_sync_errors',
            'library_refresh_supported', 'library_refreshed', 'library_refresh_errors',
        )}
        last['details'].update({key: summary[key] for key in ('volume_check_status', 'volume_check_pending') if key in summary})
        last['details'].update({key: summary[key] for key in ('song_sync_supported', 'songs_updated', 'song_update_errors') if key in summary})
        _meta_set(db, PHONE_SYNC_LAST_KEY, last)
        db.commit()
        summary['last'] = last
        return summary, 200
    except Exception as exc:  # noqa: BLE001 - surface the reason in the UI
        return {'error': str(exc)}, 502
    finally:
        PHONE_SYNC_LOCK.release()


@app.route('/api/phone_sync/status')
def phone_sync_status():
    status = phone_status()
    row = get_db().execute('SELECT value FROM app_metadata WHERE key = ?', [PHONE_SYNC_LAST_KEY]).fetchone()
    try:
        status['last'] = json.loads(row['value']) if row else None
    except ValueError:
        status['last'] = None
    db = get_db()
    inventory = _meta_get(db, PHONE_INVENTORY_KEY, None)
    status['inventory'] = {k: v for k, v in inventory.items() if k not in ('missing_ids', 'phone_names')} if inventory else None
    status['trash_count'] = len(phone_trash_list(db))
    status['copy'] = PHONE_COPY if (PHONE_COPY['running'] or PHONE_COPY['finished_at']) else _meta_get(db, PHONE_COPY_LAST_KEY, None)
    return jsonify(status)


@app.route('/api/phone_sync', methods=['POST'])
def phone_sync_run():
    body, code = sync_phone_favorites()
    return jsonify(body), code


# ── Phone trash -> a confirm list in Iris (never archives on its own) ──
PHONE_TRASH_KEY = 'phone_trash'
PHONE_TRASH_DISMISSED_KEY = 'phone_trash_dismissed'
PHONE_INVENTORY_KEY = 'phone_inventory'


def _meta_get(db, key, default):
    row = db.execute('SELECT value FROM app_metadata WHERE key = ?', [key]).fetchone()
    try:
        return json.loads(row['value']) if row else default
    except ValueError:
        return default


def _meta_set(db, key, value):
    db.execute('INSERT INTO app_metadata (key, value) VALUES (?, ?) '
               'ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, json.dumps(value)])


def update_phone_trash(db, trash):
    """Rebuild the waiting list from what's trashed on the phone right now.
    Restoring a song on the phone takes it off the list; 'Keep' hides it until
    it's trashed again."""
    trashed_ids, waiting = set(), []
    dismissed = set(_meta_get(db, PHONE_TRASH_DISMISSED_KEY, []))
    for item in match_phone_favorites(db, trash):
        song = item['song']
        if not song or song['is_archived']:
            continue
        trashed_ids.add(song['id'])
        if song['id'] in dismissed:
            continue
        waiting.append({'id': song['id'], 'phone_name': item['name'], 'guessed': item['guessed']})
    _meta_set(db, PHONE_TRASH_KEY, waiting)
    _meta_set(db, PHONE_TRASH_DISMISSED_KEY, sorted(dismissed & trashed_ids))
    db.commit()
    return len(waiting)


def phone_trash_list(db):
    waiting = _meta_get(db, PHONE_TRASH_KEY, [])
    if not waiting:
        return []
    ids = [w['id'] for w in waiting]
    rows = {r['id']: r for r in db.execute(
        'SELECT id, title, assigned_artist, version, audio_file_present, '
        'COALESCE(is_archived, 0) AS is_archived, COALESCE(release_tracking_enabled, 0) AS tracked, '
        "COALESCE(is_standout, 0) AS is_standout, COALESCE(review_status, 'unreviewed') AS review_status "
        f'FROM songs WHERE id IN ({",".join("?" for _ in ids)})', ids).fetchall()}
    out = []
    for w in waiting:
        r = rows.get(w['id'])
        if not r or r['is_archived']:
            continue
        out.append({**dict(r), 'phone_name': w['phone_name'], 'guessed': w['guessed']})
    return out


@app.route('/api/phone/trash')
def phone_trash():
    return jsonify({'songs': phone_trash_list(get_db())})


@app.route('/api/phone/trash/<int:song_id>/keep', methods=['POST'])
def phone_trash_keep(song_id):
    db = get_db()
    dismissed = set(_meta_get(db, PHONE_TRASH_DISMISSED_KEY, []))
    dismissed.add(song_id)
    _meta_set(db, PHONE_TRASH_DISMISSED_KEY, sorted(dismissed))
    _meta_set(db, PHONE_TRASH_KEY, [w for w in _meta_get(db, PHONE_TRASH_KEY, []) if w['id'] != song_id])
    db.commit()
    return jsonify({'ok': True})


# ── Keep the phone loaded: all non-archived audio, as FLAC ──
PHONE_COPY = {'running': False, 'cancel': False, 'done': 0, 'total': 0, 'current': '', 'errors': [], 'finished_at': None, 'copied': []}
PHONE_PENDING_KEY = 'phone_copy_pending'     # copied, phone hasn't rescanned yet
PHONE_COPY_LAST_KEY = 'phone_copy_last'
PHONE_RECOPY_KEY = 'phone_recopy'            # on the phone but needs re-sending (e.g. artist changed)
PHONE_TITLES_KEY = 'phone_title_updates'


def sync_phone_titles(db, payload, serial):
    """Refresh only queued, uniquely identified recordings already on this phone."""
    from phone_titles import update_title
    pending = set(_meta_get(db, PHONE_TITLES_KEY, []))
    result = {'titles_updated': [], 'title_update_errors': []}
    if not pending:
        return result
    root = phone_tree_to_path(payload.get('root'))
    names = payload.get('files') or []
    wanted = phone_wanted_songs(db)
    for key in sorted(pending):
        candidates = [w for w in wanted if phone_file_key(os.path.basename(w['path'].replace('\\', '/'))) == key]
        matches = [name for name in names if phone_file_key(name) == key]
        if not matches:
            continue  # Missing songs use the ordinary copy path, with their current title.
        label = {'title': candidates[0]['title'] if candidates else key}
        try:
            if PHONE_COPY['running']:
                raise RuntimeError('File copy in progress; title update will retry on next sync')
            if len(candidates) != 1 or len(matches) != 1:
                raise RuntimeError('Ambiguous recording; title update held for review')
            if not payload.get('title_refresh'):
                raise RuntimeError('Update Iris on the phone to enable automatic title refresh')
            if not root or not find_ffmpeg():
                raise RuntimeError('Phone folder or FFmpeg unavailable')
            folder = root + '/Copyright Music' if candidates[0]['copyright'] else root
            update_title(find_adb(), serial, folder, matches[0], label['title'], find_ffmpeg())
            latest = db.execute('SELECT title FROM songs WHERE id=?', [candidates[0]['id']]).fetchone()
            if latest and latest['title'] == label['title']:
                current = set(_meta_get(db, PHONE_TITLES_KEY, [])) - {key}
                _meta_set(db, PHONE_TITLES_KEY, sorted(current))
                db.commit()
            result['titles_updated'].append(label)
        except Exception as exc:
            result['title_update_errors'].append({**label, 'error': str(exc)})
    return result
PHONE_COPY_LOCK = threading.Lock()


def phone_tree_to_path(tree_uri):
    """content://com.android.externalstorage.documents/tree/primary%3AMusic%2FIris -> /sdcard/Music/Iris"""
    from urllib.parse import unquote
    if not tree_uri or '/tree/' not in tree_uri:
        return None
    doc_id = unquote(tree_uri.split('/tree/', 1)[1].split('/', 1)[0])
    volume, _, rel = doc_id.partition(':')
    base = '/sdcard' if volume == 'primary' else f'/storage/{volume}'
    return (base + '/' + rel).rstrip('/')


def remove_archived_phone_copies(db, serial, root, files):
    """Remove only FLACs in Iris's selected phone folder that match archived Iris records."""
    if not root or not isinstance(files, list) or PHONE_COPY['running']:
        return [], []
    archived = db.execute(
        'SELECT id, title, audio_file_path FROM songs '
        "WHERE COALESCE(is_archived, 0) = 1 AND COALESCE(TRIM(audio_file_path), '') != '' ORDER BY id"
    ).fetchall()
    if not archived:
        return [], []
    moves = db.execute(
        "SELECT source_path, archived_path FROM archive_file_moves "
        "WHERE media_kind = 'audio' AND restored_at IS NULL"
    ).fetchall()
    source_by_archive = {path_key(row['archived_path']): row['source_path'] for row in moves}
    active_keys = set()
    for song in phone_wanted_songs(db):
        active_stem = os.path.splitext(os.path.basename(song['path'].replace('\\', '/')))[0]
        active_keys.add((phone_file_key(active_stem + '.flac'), bool(song['copyright'])))
    phone_names = [os.path.basename(name.replace('\\', '/')) for name in files
                   if isinstance(name, str) and name.lower().endswith('.flac')]
    root = posixpath.normpath(root)
    removed, errors, visited = [], [], set()
    for row in archived:
        archive_path = row['audio_file_path']
        stem = os.path.splitext(os.path.basename(archive_path.replace('\\', '/')))[0]
        key = phone_file_key(stem + '.flac')
        original_path = source_by_archive.get(path_key(archive_path), '')
        copyright_track = os.path.basename(os.path.dirname(original_path)).casefold() == 'copyright music'
        identity = (key, copyright_track)
        if not key or identity in visited:
            continue
        visited.add(identity)
        if identity in active_keys:
            errors.append({'title': row['title'], 'error': 'A live Iris song uses the same phone filename; left untouched.'})
            continue
        matches = sorted({name for name in phone_names if phone_file_key(name) == key}, key=str.casefold)
        if not matches:
            continue
        if len(matches) > 1:
            errors.append({'title': row['title'], 'error': 'More than one matching phone filename; left untouched.'})
            continue
        folder = posixpath.join(root, 'Copyright Music') if copyright_track else root
        remote_path = posixpath.normpath(posixpath.join(folder, matches[0]))
        if remote_path == root or not remote_path.startswith(root.rstrip('/') + '/'):
            errors.append({'title': row['title'], 'error': 'Phone path escaped the selected Iris folder; left untouched.'})
            continue
        try:
            command = 'rm -f -- ' + shlex.quote(remote_path)
            code, out, err = run_adb(['-s', serial, 'shell', command], timeout=30)
            if code:
                errors.append({'title': row['title'], 'error': (err or out).strip()[-200:] or str(code)})
            else:
                removed.append({'id': row['id'], 'title': row['title']})
        except Exception as exc:  # noqa: BLE001 - report per-file failures and continue
            errors.append({'title': row['title'], 'error': str(exc)[:200]})
    return removed, errors


def phone_wanted_songs(db):
    """All non-archived audio, including songs still awaiting review, one per file."""
    rows = db.execute(
        'SELECT id, title, assigned_artist, audio_file_path, COALESCE(is_archived, 0) AS is_archived, '
        'COALESCE(audio_file_present, 0) AS audio_file_present FROM songs '
        "WHERE COALESCE(audio_file_path, '') != '' ORDER BY id"
    ).fetchall()
    seen, wanted = set(), []
    for row in rows:
        loc = song_location(dict(row))
        # Review Queue and Needs Review are still wanted on the phone. Archive
        # holds songs the user has decided to remove; no-audio rows cannot copy.
        if loc not in ('library', 'review_queue', 'needs_review', 'copyright'):
            continue
        key = row['audio_file_path'].casefold()
        if key in seen:
            continue
        seen.add(key)
        wanted.append({'id': row['id'], 'title': row['title'], 'artist': row['assigned_artist'],
                       'path': row['audio_file_path'], 'copyright': loc == 'copyright'})
    return wanted


def update_phone_inventory(db, payload, serial):
    phone_stems = {phone_file_key(name) for name in payload.get('files') or [] if isinstance(name, str)}
    pending = {phone_file_key(name) for name in _meta_get(db, PHONE_PENDING_KEY, [])} - phone_stems
    wanted = phone_wanted_songs(db)
    stem_of = lambda w: phone_file_key(os.path.basename(w['path'].replace('\\', '/')))
    linked = {}
    for recording in payload.get('recordings') or []:
        if recording.get('desktopId'):
            linked.setdefault(recording['desktopId'], []).append(recording['name'])
    names = payload.get('files') or []
    counts = Counter(phone_file_key(name) for name in names if isinstance(name, str))
    phone_names = {phone_file_key(name): name for name in names if isinstance(name, str) and counts[phone_file_key(name)] == 1}
    for song in wanted:
        matches = linked.get(song['id'], [])
        if len(matches) == 1:
            phone_stems.add(stem_of(song))
            phone_names[stem_of(song)] = matches[0]
    pending -= phone_stems
    _meta_set(db, PHONE_PENDING_KEY, sorted(pending))
    recopy = {phone_file_key(name) for name in _meta_get(db, PHONE_RECOPY_KEY, [])}
    missing = [w for w in wanted if (stem_of(w) not in phone_stems and stem_of(w) not in pending) or stem_of(w) in recopy]
    waiting = sum(1 for w in wanted if stem_of(w) in pending and stem_of(w) not in phone_stems)
    inventory = {'serial': serial, 'root': phone_tree_to_path(payload.get('root')), 'wanted': len(wanted),
                 'on_phone': len(wanted) - len(missing) - waiting, 'missing': len(missing), 'waiting_rescan': waiting,
                 'missing_ids': [m['id'] for m in missing],
                 'changed_ids': [w['id'] for w in wanted if stem_of(w) in recopy and stem_of(w) in phone_stems],
                 'phone_names': phone_names,
                 'checked_at': datetime.now().isoformat(timespec='seconds')}
    _meta_set(db, PHONE_INVENTORY_KEY, inventory)
    db.commit()
    return {k: v for k, v in inventory.items() if k not in ('missing_ids', 'phone_names')}


def _phone_copy_worker(jobs, root, serial, ffmpeg):
    import tempfile
    import uuid
    from phone_song_sync import source_revision
    work = os.path.join(tempfile.gettempdir(), 'iris-phone-copy')
    os.makedirs(work, exist_ok=True)
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    made_dirs = set()
    copied_revisions = {}
    try:
        for job in jobs:
            if PHONE_COPY['cancel']:
                break
            src = os.path.normpath(job['path'])
            source_stem = os.path.splitext(os.path.basename(src))[0]
            stem = phone_export_stem(source_stem)
            PHONE_COPY['current'] = phone_progress_label(source_stem, job['title'])
            phone_wav = str(job.get('phone_name') or '').lower().endswith('.wav')
            tmp = os.path.join(work, 'next.wav' if phone_wav else 'next.flac')
            dest_dir = root + ('/Copyright Music' if job['copyright'] else '')
            try:
                if not os.path.isfile(src):
                    raise RuntimeError('WAV not found on X:')
                revision = source_revision(src)
                cmd = [ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-map', '0:a']
                cmd += ['-c:a', 'copy', '-f', 'wav'] if phone_wav else ['-c:a', 'flac', '-compression_level', '5']
                cmd += ['-metadata', f"title={job['title'] or stem}"]
                if job['artist'] and job['artist'] != 'Unassigned':
                    cmd += ['-metadata', f"artist={job['artist']}"]
                done = subprocess.run(cmd + [tmp], capture_output=True, timeout=600, creationflags=flags)
                if done.returncode != 0:
                    raise RuntimeError(done.stderr.decode('utf-8', 'replace').strip()[-200:] or 'ffmpeg failed')
                if source_revision(src) != revision:
                    raise RuntimeError('Desktop audio changed during conversion; retry the copy')
                if dest_dir not in made_dirs:
                    quoted = "'" + dest_dir.replace("'", "'\\''") + "'"
                    mcode, mout, merr = run_adb(['-s', serial, 'shell', f'mkdir -p {quoted}'], timeout=20)
                    if mcode != 0:
                        raise RuntimeError('mkdir on phone failed: ' + ((merr or mout).strip()[-200:] or str(mcode)))
                    made_dirs.add(dest_dir)
                destination = f"{dest_dir}/{job.get('phone_name') or stem + '.flac'}"
                remote_temp = f'{dest_dir}/.iris-copy-{uuid.uuid4().hex}.tmp' if job.get('phone_name') else destination
                code, out, err = run_adb(['-s', serial, 'push', tmp, remote_temp], timeout=600)
                if code != 0:
                    raise RuntimeError((err or out).strip()[-300:] or 'adb push failed')
                if remote_temp != destination:
                    code, out, err = run_adb(['-s', serial, 'shell',
                        'mv -f -- ' + shlex.quote(remote_temp) + ' ' + shlex.quote(destination)], timeout=30)
                    if code:
                        raise RuntimeError((err or out).strip()[-300:] or 'Phone replacement failed')
                copied_revisions[job['id']] = revision
                PHONE_COPY['copied'].append(stem)
            except Exception as exc:  # noqa: BLE001 - keep going, report at the end
                PHONE_COPY['errors'].append({'title': job['title'] or stem, 'error': str(exc)})
            finally:
                PHONE_COPY['done'] += 1
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    finally:
        # Keep the outcome (and every error message) past a restart; copied files
        # count as on the phone until its next rescan reports them.
        try:
            with app.app_context():
                db = get_db()
                copied = {phone_file_key(s) for s in PHONE_COPY['copied']}
                pending = set(_meta_get(db, PHONE_PENDING_KEY, [])) | copied
                _meta_set(db, PHONE_PENDING_KEY, sorted(pending))
                _meta_set(db, PHONE_RECOPY_KEY, sorted(set(_meta_get(db, PHONE_RECOPY_KEY, [])) - copied))
                db.commit()  # Retain copied-file bookkeeping even if the phone disconnects during refresh.
                if copied:
                    PHONE_COPY['current'] = 'Refreshing phone library'
                    from phone_library import refresh_library
                    payload = read_phone_favorites(serial)
                    PHONE_COPY.update(refresh_library(payload, serial, run_adb))
                    if PHONE_COPY['library_refreshed']:
                        payload = read_phone_favorites(serial)
                        if payload.get('song_sync'):
                            from phone_song_sync import sync_changes
                            changes = sync_changes(db, payload, phone_wanted_songs(db), serial, phone_file_key, run_adb, copied_revisions)
                            remaining = changes.pop('audio_changes')
                            PHONE_COPY.update(changes)
                            recopy = set(_meta_get(db, PHONE_RECOPY_KEY, []))
                            recopy.update(phone_file_key(os.path.basename(item['path'].replace('\\', '/'))) for item in remaining)
                            _meta_set(db, PHONE_RECOPY_KEY, sorted(recopy))
                        update_phone_inventory(db, payload, serial)
                        from phone_dates import sync_dates
                        from phone_favorites import sync_favorites
                        PHONE_COPY.update(sync_dates(db, payload, serial, phone_file_key, run_adb))
                        PHONE_COPY.update(sync_favorites(db, payload, serial, phone_file_key, run_adb))
                PHONE_COPY['finished_at'] = datetime.now().isoformat(timespec='seconds')
                _meta_set(db, PHONE_COPY_LAST_KEY, {k: PHONE_COPY.get(k) for k in (
                    'done', 'total', 'errors', 'finished_at', 'copied',
                    'library_refreshed', 'library_refresh_supported', 'library_refresh_errors',
                    'volume_check_status', 'volume_check_pending')})
                db.commit()
        except Exception as exc:  # noqa: BLE001 - retain copied files and surface refresh failures
            PHONE_COPY.setdefault('library_refresh_errors', []).append({'title': 'Phone library refresh', 'error': str(exc)})
        finally:
            PHONE_COPY['current'] = ''
            PHONE_COPY['finished_at'] = PHONE_COPY['finished_at'] or datetime.now().isoformat(timespec='seconds')
            try:
                with app.app_context():
                    db = get_db()
                    _meta_set(db, PHONE_COPY_LAST_KEY, {k: PHONE_COPY.get(k) for k in (
                        'done', 'total', 'errors', 'finished_at', 'copied',
                        'library_refreshed', 'library_refresh_supported', 'library_refresh_errors',
                        'volume_check_status', 'volume_check_pending')})
                    db.commit()
            except sqlite3.Error:
                pass
            PHONE_COPY['running'] = False


@app.route('/api/phone/copy', methods=['GET', 'POST', 'DELETE'])
def phone_copy():
    if request.method == 'GET':
        return jsonify(PHONE_COPY)
    if request.method == 'DELETE':
        PHONE_COPY['cancel'] = True
        return jsonify(PHONE_COPY)
    with PHONE_COPY_LOCK:
        if PHONE_SYNC_LOCK.locked():
            return jsonify({'error': 'Phone sync is running. Wait for it to finish before copying.'}), 409
        if PHONE_COPY['running']:
            return jsonify({'error': 'A copy is already running.'}), 409
        db = get_db()
        inventory = _meta_get(db, PHONE_INVENTORY_KEY, None)
        status = phone_status()
        if status['state'] != 'ready':
            return jsonify({'error': 'Plug your phone in first.'}), 409
        if not inventory or inventory.get('serial') != status['serial']:
            return jsonify({'error': 'Sync the phone first so Iris knows what is on it.'}), 409
        if not inventory.get('root'):
            return jsonify({'error': 'Pick a music folder in the phone app first.'}), 409
        ffmpeg = find_ffmpeg()
        if not ffmpeg:
            return jsonify({'error': 'FFmpeg was not found on this PC.'}), 409
        missing = set(inventory.get('missing_ids') or [])
        data = request.get_json(silent=True) or {}
        if data.get('changed_only'):
            missing &= set(inventory.get('changed_ids') or [])
        jobs = [w for w in phone_wanted_songs(db) if w['id'] in missing]
        names = inventory.get('phone_names') or {}
        changed = set(inventory.get('changed_ids') or [])
        for job in jobs:
            if job['id'] in changed:
                name = names.get(phone_file_key(os.path.basename(job['path'].replace('\\', '/'))))
                if not name or name != os.path.basename(name.replace('\\', '/')) or not name.lower().endswith(('.flac', '.wav')):
                    return jsonify({'error': 'Changed audio needs an exact WAV or FLAC phone match. Sync again.'}), 409
                job['phone_name'] = name
        if not jobs:
            return jsonify({'error': 'Nothing is missing on the phone.'}), 409
        PHONE_COPY.update({'running': True, 'cancel': False, 'done': 0, 'total': len(jobs), 'current': '',
                           'errors': [], 'finished_at': None, 'copied': [], 'dest': inventory['root'],
                           'library_refreshed': False, 'library_refresh_supported': None, 'library_refresh_errors': [],
                           'volume_check_status': None, 'volume_check_pending': 0})
        threading.Thread(target=_phone_copy_worker, args=(jobs, inventory['root'], status['serial'], ffmpeg),
                         name='iris-phone-copy', daemon=True).start()
        return jsonify(PHONE_COPY)
