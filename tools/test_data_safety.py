"""DATA-SAFETY invariants. Run from Iris root: python tools/test_data_safety.py

Owner rule, non-negotiable: existing review decisions and release data are NEVER reset.
This suite is the tripwire. It runs the real Flask app against throwaway databases (tools.iris_fixture) and proves:

  1. CLASSIFICATION  Every non-GET route in app.url_map is listed in CLASSIFICATION with the protected fields it
                     is allowed to change and on how many songs. A new unclassified route FAILS the suite with a
                     message telling you what to add. GET routes are probed for side effects dynamically.
  2. ROUTE CASES     Table driven. Each valid payload may change only its allowed fields, only on its target
                     song(s). Each invalid / empty payload must change nothing at all (no field, no row).
  3. MIGRATIONS      ensure_schema twice, from the legacy table, from partial legacy tables with decisions in them;
                     backfill_release_fire, library_scan, rescan_audio, bulk_import, sync_song_metadata,
                     sync_audio_library never reset protected fields.
  4. ROUND TRIPS     review/undo, archive/restore/undo, untrack/track return the exact prior values.
  5. SELF CHECK      The harness is proven to catch a clobbering route (a real view function is swapped for one
                     that resets data), and to catch an unclassified route.

PROTECTED = review_status, reviewed_at, is_standout, review_requeued_at, release_date, release_tracking_enabled,
release_notes, release_created_at, release_updated_at, explicit, release_checklist, cover_art,
google_drive_promo_link, is_favorite, assigned_artist, is_archived.

Known real violations are kept as @unittest.expectedFailure with a `BUG:` comment (see BUGS below). When someone
fixes one, the test turns into an "unexpected success" and fails the run: delete the marker then.

Mocked at the narrowest seam: Explorer (open_explorer_*), adb (phone_status / read_phone_favorites / run_adb),
ffmpeg lookup, and sync_song_metadata's import-time globals (DB_PATH, METADATA_DIR, EXPORT_DIR). Routes whose
success path cannot run without real adb/ffmpeg/Explorer are listed in DOCUMENTED_SKIPS and reported as skipped
with the reason, never silently.
"""
import contextlib
import json
import sqlite3
import sys
import unittest
import wave
from collections import Counter
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, PROTECTED_FIELDS, REVIEW_FIELDS, RELEASE_FIELDS, LEGACY_SONGS_TABLE, write_wav

NOBODY = object()           # "send no request body at all"
FS = frozenset

# ── field groups ──────────────────────────────────────────────────────────────────────────────────────────────
REVIEW4 = FS(REVIEW_FIELDS)                                                    # status, reviewed_at, standout, requeued_at
TRACK_SET = FS({'release_tracking_enabled', 'release_created_at', 'release_updated_at', 'explicit'})
FIRE = FS({'is_standout', 'is_favorite', 'review_status', 'reviewed_at'})      # what mark_release_fire may touch
EXPLICIT_ONLY = FS({'explicit'})
NONE = FS()
CHECK_FIELDS = FS(PROTECTED_FIELDS) | {'title'}


class C:
    """One CLASSIFICATION entry."""
    def __init__(self, fields=NONE, scope='none', creates=False, deletes=False, kind='db', note=''):
        self.fields, self.scope, self.creates, self.deletes, self.kind, self.note = FS(fields), scope, creates, deletes, kind, note


SONG = '/api/songs/<int:song_id>'
# kind: db = writes songs rows | meta = writes only app_metadata/side tables/files | external = needs adb/Explorer |
#       blueprint = Studio/Clips own their DB, never the songs table
# scope: target = only the song(s) named in the request | any = may touch any song (bulk/scan) | none = no song rows
CLASSIFICATION = {
    ('POST', '/api/songs'): C(scope='none', creates=True, note='new row only'),
    ('PATCH', SONG): C({'assigned_artist', 'is_favorite', 'is_standout', 'review_status', 'reviewed_at', 'explicit'}, 'target', note='explicit follows edited lyrics'),
    ('DELETE', SONG): C(scope='target', deletes=True, note='hard delete of one row'),
    ('POST', SONG + '/review'): C(REVIEW4, 'target'),
    ('POST', SONG + '/requeue'): C(REVIEW4 | {'is_archived'}, 'target'),
    ('POST', SONG + '/review_artist'): C({'assigned_artist'}, 'target'),
    ('POST', '/api/review/undo'): C(REVIEW4 | {'is_favorite', 'is_archived'}, 'target'),
    ('POST', '/api/songs/archive'): C({'is_archived'}, 'target'),
    ('POST', SONG + '/archive'): C({'is_archived'}, 'target'),
    ('POST', '/api/songs/restore'): C({'is_archived'}, 'target'),
    ('POST', SONG + '/restore'): C({'is_archived'}, 'target'),
    ('PATCH', SONG + '/release'): C(TRACK_SET | FIRE | {'release_date', 'google_drive_promo_link', 'assigned_artist'}, 'target'),
    ('POST', SONG + '/release/track'): C(TRACK_SET | FIRE, 'target', note='must NOT touch release_date'),
    ('DELETE', SONG + '/release'): C({'release_tracking_enabled', 'release_updated_at'}, 'target'),
    ('POST', '/api/releases/scan_explicit'): C(EXPLICIT_ONLY, 'any', note='recomputes explicit from lyrics for tracked songs'),
    ('POST', '/api/releases/export'): C(scope='none', kind='meta', note='writes export files only'),
    ('PUT', '/api/releases/slots'): C(scope='none', kind='meta', note='app_metadata only'),
    ('POST', SONG + '/suno_candidates/<int:candidate_id>/apply'): C(EXPLICIT_ONLY, 'target', note='explicit is derived from applied lyrics'),
    ('DELETE', '/api/suno_candidates/<int:candidate_id>'): C(scope='none', kind='meta'),
    ('POST', SONG + '/open_location'): C(scope='none', kind='external', note='Explorer mocked'),
    ('POST', '/api/library_scan'): C({'assigned_artist'}, 'any', creates=True, note='adds songs, fills only Unassigned artist'),
    ('POST', '/api/rescan_audio'): C(scope='none', creates=True, note='adds songs, relinks audio'),
    ('POST', '/api/songs/bulk_import'): C(scope='none', creates=True),
    ('POST', '/api/startup_report/seen'): C(scope='none', kind='meta'),
    ('POST', '/api/phone_sync'): C(TRACK_SET | FIRE, 'any', kind='external', note='adb mocked; adds matched phone favorites to tracker as Fire'),
    ('POST', '/api/phone/trash/<int:song_id>/keep'): C(scope='none', kind='meta'),
    ('POST', '/api/phone/copy'): C(scope='none', kind='external', note='adb+ffmpeg+thread; only the guard path runs'),
    ('DELETE', '/api/phone/copy'): C(scope='none', kind='external', note='sets a cancel flag'),
}
BLUEPRINT_NONGET = [  # Studio / Clips blueprints: own DB files, never the songs table. Probed with nonexistent ids.
    ('PATCH', '/api/clips/<int:project_id>'),
    ('DELETE', '/api/clips/<int:project_id>/posts/<platform>'),
    ('PUT', '/api/clips/<int:project_id>/posts/<platform>'),
    ('POST', '/api/clips/<int:project_id>/reveal'),
    ('POST', '/api/clips/<int:project_id>/sync'),
    ('POST', '/api/clips/<int:project_id>/tidy'),
    ('POST', '/api/clips/<int:project_id>/video'),
    ('POST', '/api/clips/<int:project_id>/videos'),
    ('PATCH', '/api/clips/<int:project_id>/videos/<int:video_id>'),
    ('POST', '/api/clips/<int:project_id>/videos/<int:video_id>/file'),
    ('DELETE', '/api/clips/<int:project_id>/videos/<int:video_id>/posts/<platform>'),
    ('PUT', '/api/clips/<int:project_id>/videos/<int:video_id>/posts/<platform>'),
    ('POST', '/api/clips/<int:project_id>/videos/<int:video_id>/reveal'),
    ('POST', '/api/clips/reveal-root'),
    ('POST', '/api/studio/alignment'),
    ('POST', '/api/studio/export'),
    ('POST', '/api/studio/projects'),
]
for _key in BLUEPRINT_NONGET:
    CLASSIFICATION[_key] = C(scope='none', kind='blueprint')

# Never fired even with junk: they would open a real Explorer window on the owner's machine.
NEVER_FIRE = {('POST', '/api/clips/reveal-root'): 'would open Explorer on the real clips folder (ShellExecute)'}

DOCUMENTED_SKIPS = {
    'POST /api/phone/copy success path': 'needs a ready adb device, ffmpeg and spawns a copy thread; only the guard (409) path is exercised. '
                                          'The route never writes the songs table (checked by code reading + guard cases).',
    'blueprint valid payloads (Studio/Clips)': 'Studio and Clips write their own studio.db/clips folder, covered by test_studio.py / test_clips.py. '
                                               'Here they are probed with nonexistent ids and empty bodies and must not touch songs.',
    'POST /api/clips/reveal-root': NEVER_FIRE[('POST', '/api/clips/reveal-root')],
    'loudness paths': 'app.py only creates/reads the loudness_* columns (schema + SELECT). No Python writer exists, '
                      'so there is nothing to call; ensure_schema coverage keeps them from being reset.',
}

BUGS = {}   # filled by the expectedFailure decorators below (name -> one line)


# ── seed + snapshot ───────────────────────────────────────────────────────────────────────────────────────────
def tiny_wav(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), 'wb') as out:
        out.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        out.writeframes(b'\x01\x00' * 800)
    return path


def seed(env):
    """A rich library: every state the owner can have put a song in. Returns {name: id}."""
    have = {r[1] for r in env.db.execute('PRAGMA table_info(songs)')}
    for orphan in ('cover_art', 'cover_colors', 'release_checklist'):   # live-DB columns ensure_schema never creates
        if orphan not in have:
            env.db.execute(f'ALTER TABLE songs ADD COLUMN {orphan} TEXT')
    env.db.commit()
    tracked = dict(release_tracking_enabled=1, is_standout=1, is_favorite=1, review_status='active',
                   reviewed_at='2025-01-01 10:00:00', release_created_at='2025-01-01 00:00:00',
                   release_updated_at='2025-01-02 00:00:00')
    ids = {}
    ids['out'] = env.add_song('Out Song', audio=True, assigned_artist='Stillwater Pace', release_date='2025-01-10',
                              release_notes='keep this note', explicit=1, lyrics='fuck this', cover_art='cov.png',
                              release_checklist='{"cover":true}', google_drive_promo_link='http://drive/x', **tracked)
    ids['plan'] = env.add_song('Plan Song', audio=True, assigned_artist='Protest V', release_notes='planned note',
                               lyrics='clean words', **tracked)
    ids['sched'] = env.add_song('Sched Song', assigned_artist='Amias Voss', release_date='2099-01-01',
                                lyrics='clean words', **tracked)
    ids['fire'] = env.add_song('Fire Song', audio=True, assigned_artist='Stillwater Pace', is_standout=1, is_favorite=1,
                               review_status='active', reviewed_at='2025-03-03 03:03:03')
    ids['hold'] = env.add_song('Hold Song', audio=True, assigned_artist='Neutral', review_status='hold',
                               reviewed_at='2025-04-04 04:04:04', is_favorite=0)
    ids['requeued'] = env.add_song('Requeued Song', audio=True, assigned_artist='Protest V', review_status='unreviewed',
                                   review_requeued_at='2025-02-02 00:00:00.000')
    ids['arch'] = env.add_song('Archived Song', assigned_artist='Neutral', is_archived=1, archive_reason='dup',
                               archived_at='2025-05-05 05:05:05', review_status='active', reviewed_at='2025-05-01 00:00:00')
    ids['plain'] = env.add_song('Plain Song', audio=True, assigned_artist='Stillwater Pace', review_status='unreviewed',
                                lyrics='some words')
    ids['prefixed'] = env.add_song('Prefixed Song', audio=True, audio_file_name='SP - Prefixed Song.wav', assigned_artist='Stillwater Pace',
                                   review_status='unreviewed')
    # all-lowercase path: archive's path rewrite uses SQL LOWER() against os.path.normcase, which only agrees on Windows.
    # The archive/restore round trips use this song so they test the app, not the host OS.
    ids['lower'] = env.add_song('lower song', audio=True, assigned_artist='Neutral', review_status='hold', reviewed_at='2025-06-06 06:06:06',
                                is_favorite=1)
    ids['unassigned'] = env.add_song('Unassigned Song', assigned_artist='Unassigned', review_status='unreviewed')
    ids['artifact'] = env.add_song('Artifact Song', assigned_artist='Neutral', release_artifacts=1)
    return ids


def snap(env):
    return {r['id']: r for r in env.rows()}


def violations(before, after, ids, allowed, entry, label):
    """Every way `after` breaks the contract. ids=None means any song may change (bulk routes only)."""
    out = []
    allowed = FS(allowed)
    ids = None if ids is None else set(ids)
    for sid in sorted(set(before) - set(after)):
        if not (entry.deletes and ids is not None and sid in ids):
            out.append(f"{label}: song {sid} ({before[sid]['title']!r}) was DELETED")
    for sid in sorted(set(after) - set(before)):
        if not entry.creates:
            out.append(f"{label}: unexpected NEW song {sid} ({after[sid]['title']!r})")
    for sid in sorted(set(before) & set(after)):
        for field in sorted(CHECK_FIELDS & set(before[sid])):
            old, new = before[sid][field], after[sid][field]
            if old == new or (old in (None, '') and new in (None, '')):
                continue
            if field == 'title' and field not in allowed:
                continue                        # titles are not protected, only recorded for readable messages
            if ids is not None and sid not in ids:
                out.append(f"{label}: song {sid} ({before[sid]['title']!r}) is NOT a target but {field} changed {old!r} -> {new!r}")
            elif field not in allowed:
                out.append(f"{label}: song {sid} ({before[sid]['title']!r}) field {field} changed {old!r} -> {new!r}; "
                           f"this route may only change {sorted(allowed) or 'nothing'}")
    return out


# ── classification completeness ───────────────────────────────────────────────────────────────────────────────
def route_pairs(app):
    pairs = []
    for rule in app.url_map.iter_rules():
        for method in sorted(rule.methods - {'HEAD', 'OPTIONS'}):
            pairs.append((method, rule.rule))
    return pairs


def unclassified(pairs, classification=None):
    classification = CLASSIFICATION if classification is None else classification
    return sorted(p for p in pairs if p[0] != 'GET' and p not in classification)


def unclassified_message(missing):
    lines = [f'  {m:6} {r}' for m, r in missing]
    return ('NEW ROUTE(S) NOT CLASSIFIED. Add each to CLASSIFICATION in tools/test_data_safety.py with the protected fields it '
            'may change (use NONE if it must change nothing) and add a route case that proves it:\n' + '\n'.join(lines))


# ── the case table ────────────────────────────────────────────────────────────────────────────────────────────
CASES = []


def case(key, label, body=NOBODY, *, method=None, url=None, status=(200,), ids=(), allowed=None, expect=None,
         pre=(), setup=None, bug=None, creates=None, wrap=None):
    """status: tuple of ok codes, or 'client' for any 4xx. 4xx cases are forced to change NOTHING."""
    m, rule = key
    url = url or rule
    entry = CLASSIFICATION[key]
    invalid = status == 'client'
    CASES.append(dict(key=key, label=label, method=method or m, url=url, body=body, status=status,
                      ids=[] if invalid else ids, allowed=NONE if invalid else (entry.fields if allowed is None else FS(allowed)),
                      expect=expect or {}, pre=pre, setup=setup, bug=bug, invalid=invalid, wrap=wrap,
                      creates=False if invalid else (entry.creates if creates is None else creates)))


def U(template):
    return template                              # url templates use {name} placeholders resolved per test


S_ = lambda *k: k
P_SONGS = ('POST', '/api/songs')

# --- songs: create / patch / delete
case(P_SONGS, 'create song', {'title': 'Brand New', 'lyrics': 'la la'}, status=(201,))
case(P_SONGS, 'no title', {}, status='client')
case(P_SONGS, 'blank title', {'title': '   '}, status='client')
case(P_SONGS, 'no body', status='client')

PS = ('PATCH', SONG)
case(PS, 'explicit lyrics update only their derived label', {'lyrics':'those motherfuckers'}, url='/api/songs/{plain}', ids=['plain'], allowed={'explicit'}, expect={'plain':{'explicit':1}})
case(PS, 'clean lyrics clear the derived explicit label', {'lyrics':'quiet clean words'}, url='/api/songs/{out}', ids=['out'], allowed={'explicit'}, expect={'out':{'explicit':0}})
case(PS, 'title only', {'title': 'Renamed Out'}, url='/api/songs/{out}', ids=['out'], allowed=NONE, expect={'out': {'title': 'Renamed Out'}})
case(PS, 'style only (tracked song)', {'style_description': 'new style'}, url='/api/songs/{out}', ids=['out'], allowed=NONE)
case(PS, 'unfavorite a fire song', {'is_favorite': 0}, url='/api/songs/{fire}', ids=['fire'], allowed={'is_favorite'}, expect={'fire': {'is_favorite': 0}})
case(PS, 'standout on', {'is_standout': 1}, url='/api/songs/{plain}', ids=['plain'], expect={'plain': {'is_standout': 1, 'review_status': 'active', 'is_favorite': 1}})
case(PS, 'standout off', {'is_standout': 0}, url='/api/songs/{fire}', ids=['fire'], allowed={'is_standout'}, expect={'fire': {'is_standout': 0}})
case(PS, 'assign artist on unassigned', {'assigned_artist': 'Amias Voss'}, url='/api/songs/{unassigned}', ids=['unassigned'],
     allowed={'assigned_artist'}, expect={'unassigned': {'assigned_artist': 'Amias Voss'}})
case(PS, 'same artist on tracked song', {'assigned_artist': 'Stillwater Pace'}, url='/api/songs/{out}', ids=['out'], allowed=NONE)
case(PS, 'empty object', {}, url='/api/songs/{out}', status='client')
case(PS, 'unknown field only', {'nope': 1}, url='/api/songs/{out}', status='client')
case(PS, 'no body', url='/api/songs/{out}', status='client')
case(PS, 'standout=2', {'is_standout': 2}, url='/api/songs/{plain}', status='client')
case(PS, 'bad artist', {'assigned_artist': 'Nobody'}, url='/api/songs/{plain}', status='client')
case(PS, 'tracked song artist is locked', {'assigned_artist': 'Protest V'}, url='/api/songs/{out}', status='client')
case(PS, 'blank title', {'title': ''}, url='/api/songs/{plain}', status='client')
case(PS, 'standout on archived', {'is_standout': 1}, url='/api/songs/{arch}', status='client')
case(PS, 'missing song', {'title': 'x'}, url='/api/songs/9999', status='client')

PD = ('DELETE', SONG)
case(PD, 'delete untracked untouched song', url='/api/songs/{unassigned}', ids=['unassigned'])
case(PD, 'delete missing id is a no-op', url='/api/songs/9999')
case(PD, 'delete a TRACKED, released, Fire song must be refused', url='/api/songs/{out}', status='client',
     bug='delete_song (app.py) has no tracked/review guard: one DELETE erases a released song and its Fire decision')

# --- review desk
PR = ('POST', SONG + '/review')
case(PR, 'keep a requeued song', {'review_status': 'active'}, url='/api/songs/{requeued}/review', ids=['requeued'],
     expect={'requeued': {'review_status': 'active'}})
case(PR, 'hold a plain song', {'review_status': 'hold'}, url='/api/songs/{plain}/review', ids=['plain'], expect={'plain': {'review_status': 'hold'}})
case(PR, 'keep a held song', {'review_status': 'active'}, url='/api/songs/{hold}/review', ids=['hold'])
case(PR, 'hold clears standout on fire song', {'review_status': 'hold'}, url='/api/songs/{fire}/review', ids=['fire'], expect={'fire': {'is_standout': 0}})
case(PR, 'back to unreviewed', {'review_status': 'unreviewed'}, url='/api/songs/{hold}/review', ids=['hold'])
case(PR, 'empty object', {}, url='/api/songs/{plain}/review', status='client')
case(PR, 'wrong key (status)', {'status': 'active'}, url='/api/songs/{plain}/review', status='client')
case(PR, 'bogus value', {'review_status': 'bogus'}, url='/api/songs/{plain}/review', status='client')
case(PR, 'archived song', {'review_status': 'active'}, url='/api/songs/{arch}/review', status='client')
case(PR, 'missing song', {'review_status': 'active'}, url='/api/songs/9999/review', status='client')

PQ = ('POST', SONG + '/requeue')
case(PQ, 'requeue held song', url='/api/songs/{hold}/requeue', ids=['hold'], expect={'hold': {'review_status': 'unreviewed'}})
case(PQ, 'requeue fire song', url='/api/songs/{fire}/requeue', ids=['fire'])
case(PQ, 'requeue archived song restores it', url='/api/songs/{arch}/requeue', ids=['arch'])
case(PQ, 'missing song', url='/api/songs/9999/requeue', status='client')

PA = ('POST', SONG + '/review_artist')
case(PA, 'assign + rename file', {'assigned_artist': 'Protest V'}, url='/api/songs/{prefixed}/review_artist', ids=['prefixed'],
     expect={'prefixed': {'assigned_artist': 'Protest V'}})
case(PA, 'unmanaged artist', {'assigned_artist': 'Unassigned'}, url='/api/songs/{prefixed}/review_artist', status='client')
case(PA, 'bad artist', {'assigned_artist': 'Nobody'}, url='/api/songs/{prefixed}/review_artist', status='client')
case(PA, 'empty object', {}, url='/api/songs/{prefixed}/review_artist', status='client')
case(PA, 'bad shared_audio_resolution', {'assigned_artist': 'Neutral', 'shared_audio_resolution': 'x'}, url='/api/songs/{prefixed}/review_artist', status='client')
case(PA, 'tracked artist lock', {'assigned_artist': 'Neutral'}, url='/api/songs/{out}/review_artist', status='client')
case(PA, 'archived song', {'assigned_artist': 'Neutral'}, url='/api/songs/{arch}/review_artist', status='client')
case(PA, 'audio filename has no artist prefix', {'assigned_artist': 'Neutral'}, url='/api/songs/{plain}/review_artist', status='client')
case(PA, 'no audio file to rename', {'assigned_artist': 'Neutral'}, url='/api/songs/{unassigned}/review_artist', status='client')
case(PA, 'missing song', {'assigned_artist': 'Neutral'}, url='/api/songs/9999/review_artist', status='client')

PU = ('POST', '/api/review/undo')
case(PU, 'undo a keep', {}, pre=[('POST', '/api/songs/{requeued}/review', {'review_status': 'active'})], ids=['requeued'],
     expect={'requeued': {'review_status': 'unreviewed'}})
case(PU, 'undo a hold', {}, pre=[('POST', '/api/songs/{plain}/review', {'review_status': 'hold'})], ids=['plain'])
case(PU, 'undo a standout toggle', {}, pre=[('PATCH', '/api/songs/{plain}', {'is_standout': 1})], ids=['plain'])
case(PU, 'nothing to undo', {}, status='client')
case(PU, 'garbage action_id', {'action_id': 'abc'}, pre=[('POST', '/api/songs/{plain}/review', {'review_status': 'hold'})], status='client')
case(PU, 'stale action_id', {'action_id': 99999}, pre=[('POST', '/api/songs/{plain}/review', {'review_status': 'hold'})], status='client')

# --- archive / restore
PAR = ('POST', '/api/songs/archive')
case(PAR, 'archive one', {'song_ids': ['{plain}']}, ids=['plain'])
case(PAR, 'archive several', {'song_ids': ['{plain}', '{hold}']}, ids=['plain', 'hold'])
case(PAR, 'empty list', {'song_ids': []}, status='client')
case(PAR, 'not a list', {'song_ids': 'x'}, status='client')
case(PAR, 'tracked song refused', {'song_ids': ['{out}']}, status='client')
case(PAR, 'mixed tracked+untracked is atomic', {'song_ids': ['{plain}', '{out}']}, status='client')
case(PAR, 'missing id', {'song_ids': [9999]}, status='client')
case(PAR, 'empty object', {}, status='client')
PA1 = ('POST', SONG + '/archive')
case(PA1, 'archive one', {'reason': 'Not for active catalog'}, url='/api/songs/{plain}/archive', ids=['plain'])
case(PA1, 'archive no body', url='/api/songs/{hold}/archive', ids=['hold'])
case(PA1, 'tracked song refused', {}, url='/api/songs/{out}/archive', status='client')
case(PA1, 'missing song', {}, url='/api/songs/9999/archive', status='client')
PRS = ('POST', '/api/songs/restore')
case(PRS, 'restore archived', {'song_ids': ['{arch}']}, ids=['arch'])
case(PRS, 'restore a non-archived song is a no-op', {'song_ids': ['{plain}']})
case(PRS, 'not a list', {'song_ids': 'x'}, status='client')
case(PRS, 'missing id', {'song_ids': [9999]}, status='client')
PR1 = ('POST', SONG + '/restore')
case(PR1, 'restore archived', url='/api/songs/{arch}/restore', ids=['arch'])
case(PR1, 'missing song', url='/api/songs/9999/restore', status='client')

# --- release tracker
RP = ('PATCH', SONG + '/release')
case(RP, 'set a date on an untracked song', {'release_date': '2030-05-05'}, url='/api/songs/{plain}/release', ids=['plain'],
     expect={'plain': {'release_date': '2030-05-05', 'release_tracking_enabled': 1, 'is_standout': 1, 'review_status': 'active'}})
case(RP, 'track as planned (no date) via empty object', {}, url='/api/songs/{plain}/release', ids=['plain'])
case(RP, 'move a released date', {'release_date': '2031-01-01'}, url='/api/songs/{out}/release', ids=['out'],
     allowed={'release_date', 'release_updated_at'}, expect={'out': {'release_date': '2031-01-01', 'release_notes': 'keep this note'}})
case(RP, 'camelCase date + same artist', {'releaseDate': '2099-02-02', 'assignedArtist': 'Amias Voss'}, url='/api/songs/{sched}/release',
     ids=['sched'], allowed={'release_date', 'release_updated_at'})
case(RP, 'set artist on unassigned', {'release_date': '2030-06-06', 'assigned_artist': 'Neutral'}, url='/api/songs/{unassigned}/release',
     ids=['unassigned'], expect={'unassigned': {'assigned_artist': 'Neutral'}})
case(RP, 'bad date', {'release_date': 'Jan 5'}, url='/api/songs/{out}/release', status='client')
case(RP, 'bad artist', {'release_date': '2030-01-01', 'assigned_artist': 'Nobody'}, url='/api/songs/{out}/release', status='client')
case(RP, 'tracked artist lock', {'release_date': '2030-01-01', 'assigned_artist': 'Protest V'}, url='/api/songs/{out}/release', status='client')
case(RP, 'archived song', {'release_date': '2030-01-01'}, url='/api/songs/{arch}/release', status='client')
case(RP, 'artifact-flagged song', {'release_date': '2030-01-01'}, url='/api/songs/{artifact}/release', status='client')
case(RP, 'missing song', {'release_date': '2030-01-01'}, url='/api/songs/9999/release', status='client')
case(RP, 'no body', url='/api/songs/{out}/release', status='client')
# BUG: the three cases below send a payload WITHOUT release_date to an already-dated song. Absent key is treated as
# "clear the date": clean_release_payload() returns release_date=None and the UPDATE writes it (app.py clean_release_payload ~1405,
# update_song_release ~2715-2745). A released song silently goes back to Planned.
_RB = 'update_song_release writes release_date=None when the payload has no release_date key (clears a DistroKid date)'
case(RP, 'empty object on a DATED song must keep its date', {}, url='/api/songs/{out}/release', ids=['out'],
     allowed={'release_updated_at'}, bug=_RB)
case(RP, 'promo-link-only payload on a DATED song must keep its date', {'google_drive_promo_link': 'http://drive/new'},
     url='/api/songs/{out}/release', ids=['out'], allowed={'release_updated_at', 'google_drive_promo_link'}, bug=_RB)
case(RP, 'artist-only payload on a SCHEDULED song must keep its date', {'assigned_artist': 'Amias Voss'}, url='/api/songs/{sched}/release',
     ids=['sched'], allowed={'release_updated_at'}, bug=_RB)

RT = ('POST', SONG + '/release/track')
case(RT, 'track plain song', url='/api/songs/{plain}/release/track', ids=['plain'],
     expect={'plain': {'release_tracking_enabled': 1, 'is_standout': 1, 'is_favorite': 1, 'review_status': 'active', 'release_date': None}})
case(RT, 'track a held song promotes it to Fire', url='/api/songs/{hold}/release/track', ids=['hold'], expect={'hold': {'review_status': 'active'}})
case(RT, 'track an already-fire song', url='/api/songs/{fire}/release/track', ids=['fire'], allowed=TRACK_SET)
case(RT, 're-track a DATED tracked song keeps date + notes', url='/api/songs/{out}/release/track', ids=['out'],
     allowed={'release_updated_at'}, expect={'out': {'release_date': '2025-01-10', 'release_notes': 'keep this note'}})
case(RT, 'archived song', url='/api/songs/{arch}/release/track', status='client')
case(RT, 'artifact-flagged song', url='/api/songs/{artifact}/release/track', status='client')
case(RT, 'missing song', url='/api/songs/9999/release/track', status='client')

RU = ('DELETE', SONG + '/release')
case(RU, 'untrack a released song', url='/api/songs/{out}/release', ids=['out'], expect={'out': {'release_tracking_enabled': 0, 'release_notes': 'keep this note'}})
case(RU, 'untrack an untracked song', url='/api/songs/{plain}/release', ids=['plain'], allowed={'release_updated_at'})
case(RU, 'missing song is a no-op', url='/api/songs/9999/release')

case(('POST', '/api/releases/scan_explicit'), 'scan', {}, ids=None, expect={'out': {'explicit': 1}})
case(('POST', '/api/releases/export'), 'export (Explorer mocked)', url='/api/releases/export?open=0')
case(('POST', '/api/releases/export'), 'export asks Explorer to open', url='/api/releases/export?open=1')
case(('PUT', '/api/releases/slots'), 'set slots', {'Protest V': 2})
case(('PUT', '/api/releases/slots'), 'bad slot value', {'Protest V': 'abc'}, status='client')


def add_candidate(song_name, lyrics='hello world', suno_id='cand-1'):
    def _setup(t):
        t.env.db.execute('INSERT INTO suno_match_candidates (song_id, suno_id, suno_title, suno_url, style_description, lyrics, version, '
                         'duration, metadata_json, is_selected) VALUES (?,?,?,?,?,?,?,?,?,0)',
                         [t.ids[song_name], suno_id, 'Cand', 'http://suno/x', 'cand style', lyrics, 'v5', 120.0, '{}'])
        t.env.db.commit()
        t.cand = t.env.db.execute('SELECT id FROM suno_match_candidates WHERE suno_id=?', [suno_id]).fetchone()[0]
    return _setup


class _Cand:
    """URL helper: {cand} resolves to the candidate id created by the case's setup."""


CA = ('POST', SONG + '/suno_candidates/<int:candidate_id>/apply')
case(CA, 'apply candidate to untracked song', {}, url='/api/songs/{plain}/suno_candidates/{cand}/apply', ids=['plain'], setup=add_candidate('plain'))
case(CA, 'apply candidate to a released song (explicit lyrics)', {'delete_others': False}, url='/api/songs/{out}/suno_candidates/{cand}/apply',
     ids=['out'], allowed=NONE, setup=add_candidate('out', lyrics='fuck it'))
case(CA, 'wrong candidate id', {}, url='/api/songs/{plain}/suno_candidates/9999/apply', status='client', setup=add_candidate('plain'))
case(('DELETE', '/api/suno_candidates/<int:candidate_id>'), 'delete one candidate', url='/api/suno_candidates/{cand}', setup=add_candidate('plain'))
case(('DELETE', '/api/suno_candidates/<int:candidate_id>'), 'missing candidate is a no-op', url='/api/suno_candidates/9999')
case(('POST', SONG + '/open_location'), 'open location (Explorer mocked)', url='/api/songs/{plain}/open_location')
case(('POST', SONG + '/open_location'), 'no audio linked', url='/api/songs/{unassigned}/open_location', status='client')
case(('POST', '/api/startup_report/seen'), 'mark seen', {})


# --- scans / imports (setup drops files into the library)
def drop_new_wavs(t):
    tiny_wav(t.env.library / 'Brand New Track.wav')
    tiny_wav(t.env.library / 'Another Fresh One.wav')


def delete_all_audio(t):
    for wav in list(t.env.library.glob('*.wav')):
        wav.unlink()


LS = ('POST', '/api/library_scan')
case(LS, 'scan discovers new audio', {}, ids=None, setup=drop_new_wavs, creates=True)
case(LS, 'scan after every audio file vanished', {}, ids=None, setup=delete_all_audio, creates=False)
case(('POST', '/api/rescan_audio'), 'rescan discovers new audio', {}, ids=[], setup=drop_new_wavs)
case(('POST', '/api/rescan_audio'), 'rescan with every audio file gone', {}, ids=[], setup=delete_all_audio)
BI = ('POST', '/api/songs/bulk_import')
case(BI, 'import new + duplicate of a released song', {'songs': [
    {'title': 'Imported One', 'lyrics': 'la', 'suno_id': 'abc'},
    {'title': 'Out Song', 'lyrics': 'fuck this'}]}, ids=[])
case(BI, 'empty list', {'songs': []})
case(BI, 'blank titles are skipped', {'songs': [{'title': ''}]})
case(BI, 'no body', status='client')


# --- phone (adb mocked)
def phone_ready(favorites, trash=()):
    def _setup(t):
        t.patch(t.app, 'phone_status', lambda: {'adb': True, 'state': 'ready', 'serial': 'SER1'})
        t.patch(t.app, 'read_phone_favorites',
                lambda serial: {'favorites': [dict(f) for f in favorites], 'trash': list(trash), 'files': [], 'root': None})
    return _setup


PH = ('POST', '/api/phone_sync')
case(PH, 'favorite on phone adds an untracked song as Fire', {}, ids=['plain'], setup=phone_ready([{'name': 'Plain Song.wav', 'title': 'Plain Song'}]),
     expect={'plain': {'release_tracking_enabled': 1, 'is_standout': 1}})
case(PH, 'favorite that is already released changes nothing', {}, ids=[], setup=phone_ready([{'name': 'Out Song.wav', 'title': 'Out Song'}]))
case(PH, 'favorite that is archived is skipped', {}, ids=[], setup=phone_ready([{'name': 'Archived Song.wav', 'title': 'Archived Song'}]))
case(PH, 'phone trash list never archives', {}, ids=[], setup=phone_ready([], trash=[{'name': 'Out Song.wav', 'title': 'Out Song'}]))
case(PH, 'phone not plugged in', {}, status='client')
case(('POST', '/api/phone/trash/<int:song_id>/keep'), 'keep', url='/api/phone/trash/{out}/keep')
case(('POST', '/api/phone/copy'), 'copy guard: phone not ready', {}, status='client')
case(('DELETE', '/api/phone/copy'), 'cancel flag only', {})

# ── harness ───────────────────────────────────────────────────────────────────────────────────────────────────
KEEPALIVE = None


def setUpModule():
    """The Studio/Clips blueprints bind to the FIRST IrisEnv's temp folder at import, so that env must outlive the module."""
    global KEEPALIVE
    KEEPALIVE = IrisEnv()
    app = KEEPALIVE.app_module.app
    setUpModule.prev = app.config.get('PROPAGATE_EXCEPTIONS')
    app.config['PROPAGATE_EXCEPTIONS'] = False
    setUpModule.log = app.logger.disabled
    app.logger.disabled = True                      # intentional 500s on junk probes should not spam the console      # a crashing route must be a 500 we can assert on, not an exception


def tearDownModule():
    KEEPALIVE.app_module.app.config['PROPAGATE_EXCEPTIONS'] = setUpModule.prev
    KEEPALIVE.app_module.app.logger.disabled = setUpModule.log
    KEEPALIVE.close()


def resolve(value, ids, cand=None):
    if isinstance(value, str):
        mapping = dict(ids)
        if cand is not None:
            mapping['cand'] = cand
        for name, sid in mapping.items():
            value = value.replace('{' + name + '}', str(sid))
        return value
    if isinstance(value, list):
        return [resolve(v, ids, cand) for v in value]
    if isinstance(value, dict):
        return {k: resolve(v, ids, cand) for k, v in value.items()}
    return value


def resolve_body(body, ids):
    """['{plain}'] -> [id]  (ids inside JSON stay ints)"""
    if isinstance(body, list):
        return [resolve_body(v, ids) for v in body]
    if isinstance(body, dict):
        return {k: resolve_body(v, ids) for k, v in body.items()}
    if isinstance(body, str) and body.startswith('{') and body.endswith('}') and body[1:-1] in ids:
        return ids[body[1:-1]]
    return body


class Base(unittest.TestCase):
    def setUp(self):
        import sync_song_metadata
        self.env = IrisEnv()
        self.app = self.env.app_module
        self.ids = seed(self.env)
        self._patches = []
        self.explorer = mock.MagicMock()
        self.cand = 9999
        for target, name, value in [
            (self.app, 'open_explorer_folder', self.explorer), (self.app, 'open_explorer_file_selection', self.explorer),
            (self.app, 'find_adb', lambda: None), (self.app, 'find_ffmpeg', lambda: None),
            (self.app, 'phone_status', lambda: {'adb': False, 'state': 'no_adb'}),
            (self.app, 'run_adb', mock.Mock(side_effect=AssertionError('real adb must never run in tests'))),
            (sync_song_metadata, 'DB_PATH', str(self.env.db_path)),
            (sync_song_metadata, 'METADATA_DIR', self.env.root / 'metadata'),
            (sync_song_metadata, 'EXPORT_DIR', self.env.root / 'exports'),
        ]:
            self.patch(target, name, value)
        self._phone_copy = dict(self.app.PHONE_COPY)
        self.addCleanup(self._restore_phone_copy)
        self.addCleanup(self.env.close)
        self.addCleanup(self._stop_patches)

    def _restore_phone_copy(self):
        self.app.PHONE_COPY.clear()
        self.app.PHONE_COPY.update(self._phone_copy)

    def patch(self, target, name, value):
        p = mock.patch.object(target, name, value)
        p.start()
        self._patches.append(p)

    def _stop_patches(self):
        for p in reversed(self._patches):
            p.stop()

    def http(self, method, url, body=NOBODY):
        kw = {} if body is NOBODY else {'json': resolve_body(body, self.ids)}
        resp = self.env.client.open(resolve(url, self.ids, self.cand), method=method, **kw)
        return resp.status_code, resp.get_json(silent=True)

    def run_case(self, c, caller=None):
        """Execute one case; returns (status, violations, before, after). Does not assert."""
        entry = CLASSIFICATION[c['key']]
        for method, url, body in c['pre']:
            status, _ = self.http(method, url, body)
            self.assertLess(status, 300, f'precondition {method} {url} failed ({status})')
        if c['setup']:
            c['setup'](self)
            if hasattr(self, 'cand') and self.env.db.execute("SELECT COUNT(*) FROM suno_match_candidates").fetchone()[0]:
                self.cand = self.env.db.execute('SELECT MAX(id) FROM suno_match_candidates').fetchone()[0]
        before = snap(self.env)
        ids = None if c['ids'] is None else [self.ids[n] for n in c['ids']]
        if ids is None:
            self.assertEqual(entry.scope, 'any', f"{c['key']}: only scope='any' routes may declare ids=None")
        status = caller(self) if caller else self.http(c['method'], c['url'], c['body'])[0]
        after = snap(self.env)
        entry_for_check = C(entry.fields, entry.scope, creates=c['creates'], deletes=entry.deletes, kind=entry.kind)
        found = violations(before, after, ids, c['allowed'], entry_for_check, f"{c['method']} {c['url']} [{c['label']}]")
        return status, found, before, after

    def check_case(self, c):
        status, found, _, after = self.run_case(c)
        self.assertEqual(found, [], '\n' + '\n'.join(found))
        if c['status'] == 'client':
            self.assertTrue(400 <= status < 500, f"{c['label']}: invalid payload should be rejected with 4xx, got {status}")
        else:
            self.assertIn(status, c['status'], f"{c['label']}: valid payload did not take the success path (got {status}); the case would be vacuous")
        for name, fields in c['expect'].items():
            row = after[self.ids[name]]
            for field, want in fields.items():
                self.assertEqual(row[field], want, f"{c['label']}: expected {name}.{field} == {want!r}")


def _slug(text):
    return ''.join(ch if ch.isalnum() else '_' for ch in text.lower()).strip('_')[:60]


class RouteCases(Base):
    """Generated: one test per row of CASES."""


def _make(index, c):
    def test(self):
        self.check_case(c)
    test.__name__ = f"test_{index:03d}_{c['method'].lower()}_{_slug(c['key'][1])}__{_slug(c['label'])}"
    test.__doc__ = f"{c['method']} {c['key'][1]}: {c['label']}"
    if c['bug']:
        BUGS[test.__name__] = c['bug']
        test = unittest.expectedFailure(test)
    return test


for _i, _c in enumerate(CASES):
    _t = _make(_i, _c)
    setattr(RouteCases, _t.__name__, _t)


# ── classification + GET probe ─────────────────────────────────────────────────────────────────────────────────
class Classification(Base):
    def test_every_non_get_route_is_classified(self):
        missing = unclassified(route_pairs(self.app.app))
        self.assertEqual(missing, [], unclassified_message(missing))

    def test_no_stale_classification_entries(self):
        live = set(route_pairs(self.app.app))
        stale = sorted(k for k in CLASSIFICATION if k not in live)
        self.assertEqual(stale, [], f'CLASSIFICATION lists routes that no longer exist: {stale}')

    def test_every_classified_route_has_a_case_or_a_documented_probe(self):
        cased = {c['key'] for c in CASES}
        uncovered = sorted(k for k in CLASSIFICATION if k not in cased and k not in BLUEPRINT_NONGET)
        self.assertEqual(uncovered, [], f'classified routes with no case in CASES: {uncovered}')

    def test_constants_match_fixture(self):
        fx = sys.modules['tools.iris_fixture']
        self.assertEqual((fx.PROTECTED_FIELDS, fx.REVIEW_FIELDS, fx.RELEASE_FIELDS), (PROTECTED_FIELDS, REVIEW_FIELDS, RELEASE_FIELDS))

    def _fill(self, rule, fallback_song=None):
        """Substitute converters in a url rule."""
        out = rule
        sid = self.ids['out'] if fallback_song is None else fallback_song
        for conv, value in (('<int:song_id>', sid), ('<int:project_id>', 9999), ('<int:video_id>', 9999),
                            ('<int:candidate_id>', 9999), ('<platform>', 'tiktok'), ('<path:name>', 'x.mp4'),
                            ('<path:filename>', 'nothing.css'), ('<job_id>', 'nope')):
            out = out.replace(conv, str(value))
        return out

    def test_get_routes_have_no_side_effects(self):
        """Every GET in the url_map is called; the songs table must be byte-identical afterwards."""
        gets = sorted(rule.rule for rule in self.app.app.url_map.iter_rules() if 'GET' in rule.methods)
        self.assertGreater(len(gets), 20)
        for rule in gets:
            before = snap(self.env)
            url = self._fill(rule)
            self.env.client.get(url)
            self.assertEqual(snap(self.env), before, f'GET {rule} changed the songs table')

    def test_blueprint_routes_never_touch_songs(self):
        for method, rule in BLUEPRINT_NONGET:
            if (method, rule) in NEVER_FIRE:
                continue
            for body in ({}, {'x': None}, NOBODY):
                before = snap(self.env)
                kw = {} if body is NOBODY else {'json': body}
                self.env.client.open(self._fill(rule), method=method, **kw)
                found = violations(before, snap(self.env), [], NONE, CLASSIFICATION[(method, rule)], f'{method} {rule} body={body!r}')
                self.assertEqual(found, [], '\n' + '\n'.join(found))

    def test_empty_json_fuzz_on_every_song_route(self):
        """Every classified route with {song_id}: send {} at the released+reviewed song. Only the classified fields may move."""
        for (method, rule), entry in sorted(CLASSIFICATION.items()):
            if '<int:song_id>' not in rule or entry.kind == 'blueprint' or method == 'DELETE' and rule == SONG:
                continue
            with self.subTest(route=f'{method} {rule}'):
                before = snap(self.env)
                self.env.client.open(self._fill(rule), method=method, json={})
                found = violations(before, snap(self.env), [self.ids['out']], entry.fields | {'title'}, entry, f'{method} {rule} {{}}')
                self.assertEqual(found, [], '\n' + '\n'.join(found))
                self.tearDownRestore()

    def tearDownRestore(self):
        """Re-seed between fuzz iterations so one route's effect does not mask the next."""
        self.env.db.execute('DELETE FROM songs')
        self.env.db.execute("DELETE FROM sqlite_sequence WHERE name='songs'")
        self.env.db.commit()
        self.ids = seed(self.env)


class Skips(unittest.TestCase):
    def test_documented_skips(self):
        self.skipTest('; '.join(f'{k}: {v}' for k, v in DOCUMENTED_SKIPS.items()))


# ── migrations and startup paths ────────────────────────────────────────────────────────────────────────────────
def full_rows(path_or_env):
    env = path_or_env
    return {r['id']: r for r in env.rows()}


class Migrations(Base):
    def test_ensure_schema_is_idempotent_on_a_rich_library(self):
        first = full_rows(self.env)
        for _ in range(3):
            conn = sqlite3.connect(self.env.db_path)
            conn.row_factory = sqlite3.Row
            self.app.ensure_schema(conn)
            conn.commit()
            conn.close()
        self.assertEqual(full_rows(self.env), first, 'ensure_schema x3 changed songs rows')

    def test_ensure_schema_keeps_orphan_live_columns(self):
        out = self.env.row(self.ids['out'])
        for col, want in (('cover_art', 'cov.png'), ('release_checklist', '{"cover":true}')):
            self.assertEqual(out[col], want)
        conn = sqlite3.connect(self.env.db_path)
        conn.row_factory = sqlite3.Row
        self.app.ensure_schema(conn)
        conn.close()
        self.assertEqual(self.env.row(self.ids['out'])['cover_art'], 'cov.png')

    def _raw(self, name, build):
        path = self.env.root / name
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        conn.execute(LEGACY_SONGS_TABLE)
        build(conn)
        conn.commit()
        return path, conn

    def test_legacy_table_migration_preserves_every_old_value_and_invents_no_decisions(self):
        def build(conn):
            conn.execute("INSERT INTO songs (title, lyrics, assigned_artist, is_favorite) VALUES ('Old A','la','Protest V',1)")
            conn.execute("INSERT INTO songs (title, assigned_artist, is_favorite) VALUES ('Old B','Neutral',0)")
        path, conn = self._raw('legacy.db', build)
        self.app.ensure_schema(conn)
        conn.commit()
        rows = {r['title']: dict(r) for r in conn.execute('SELECT * FROM songs')}
        conn.close()
        self.assertEqual((rows['Old A']['assigned_artist'], rows['Old A']['is_favorite'], rows['Old A']['lyrics']), ('Protest V', 1, 'la'))
        self.assertEqual((rows['Old B']['assigned_artist'], rows['Old B']['is_favorite']), ('Neutral', 0))
        for row in rows.values():
            self.assertFalse(row['release_tracking_enabled'], 'migration invented release tracking')
            self.assertFalse(row['is_standout'], 'migration invented a standout')
            self.assertFalse(row['is_archived'], 'migration invented an archive')
            self.assertIn(row['review_status'], (None, 'unreviewed'))
            self.assertIsNone(row['release_date'])

    def test_partial_legacy_table_with_decisions_survives_migration(self):
        cols = {'review_status': 'TEXT', 'reviewed_at': 'TEXT', 'is_standout': 'INTEGER', 'review_requeued_at': 'TEXT',
                'release_date': 'TEXT', 'release_tracking_enabled': 'INTEGER', 'release_notes': 'TEXT', 'explicit': 'INTEGER',
                'release_created_at': 'TEXT', 'release_updated_at': 'TEXT', 'google_drive_promo_link': 'TEXT',
                'is_archived': 'INTEGER', 'cover_art': 'TEXT', 'release_checklist': 'TEXT'}

        def build(conn):
            for name, typ in cols.items():
                conn.execute(f'ALTER TABLE songs ADD COLUMN {name} {typ}')
            conn.execute("INSERT INTO songs (title, lyrics, assigned_artist, is_favorite, review_status, reviewed_at, is_standout, review_requeued_at, "
                         "release_date, release_tracking_enabled, release_notes, explicit, release_created_at, release_updated_at, "
                         "google_drive_promo_link, is_archived, cover_art, release_checklist) VALUES "
                         "('Dec A','fuck it','Stillwater Pace',1,'active','2024-01-01',1,'2024-02-02','2024-03-03',1,'note',1,'c','u','http://d',0,'img','{}')")
            conn.execute("INSERT INTO songs (title, assigned_artist, review_status, reviewed_at, is_archived) VALUES "
                         "('Dec B','Neutral','hold','2024-04-04',0)")
        _, conn = self._raw('partial.db', build)
        before = {r['title']: dict(r) for r in conn.execute('SELECT * FROM songs')}
        self.app.ensure_schema(conn)
        self.app.ensure_schema(conn)
        conn.commit()
        after = {r['title']: dict(r) for r in conn.execute('SELECT * FROM songs')}
        conn.close()
        for title, old in before.items():
            for field in (set(old) & CHECK_FIELDS) - {'title'}:
                self.assertEqual(after[title][field], old[field], f'{title}.{field} reset by ensure_schema')

    def test_backfill_release_fire_only_promotes_tracked_non_fire_and_is_idempotent(self):
        stray = self.env.add_song('Stray Tracked', assigned_artist='Neutral', release_tracking_enabled=1, release_date='2026-02-02',
                                  release_notes='n', review_status='unreviewed')
        before = snap(self.env)
        with self.app.app.app_context():
            changed = self.app.backfill_release_fire()
        after = snap(self.env)
        self.assertEqual(changed, 1)
        found = violations(before, after, [stray], FIRE, C(FIRE, 'target'), 'backfill_release_fire')
        self.assertEqual(found, [], '\n' + '\n'.join(found))
        self.assertEqual(after[stray]['release_date'], '2026-02-02')
        self.assertEqual(after[stray]['release_notes'], 'n')
        mid = snap(self.env)
        with self.app.app.app_context():
            self.assertEqual(self.app.backfill_release_fire(), 0)
        self.assertEqual(snap(self.env), mid, 'second backfill run changed rows')

    def test_library_scan_startup_path_never_resets_decisions(self):
        import library_scan
        tiny_wav(self.env.library / 'Brand New Track.wav')
        before = snap(self.env)
        library_scan.run_library_scan(True)
        after = snap(self.env)
        found = violations(before, after, None, {'assigned_artist'}, C({'assigned_artist'}, 'any', creates=True), 'run_library_scan')
        self.assertEqual(found, [], '\n' + '\n'.join(found))
        for name in ('out', 'plan', 'sched', 'fire', 'hold', 'requeued', 'arch', 'plain'):
            self.assertEqual(after[self.ids[name]]['assigned_artist'], before[self.ids[name]]['assigned_artist'],
                             f'{name}: scan changed an already-assigned artist')

    def test_library_scan_after_audio_vanishes_keeps_decisions(self):
        import library_scan
        delete_all_audio(self)
        before = snap(self.env)
        library_scan.run_library_scan(True)
        found = violations(before, snap(self.env), None, {'assigned_artist'}, C({'assigned_artist'}, 'any'), 'run_library_scan (no audio)')
        self.assertEqual(found, [], '\n' + '\n'.join(found))

    def _meta(self, **kw):
        import sync_song_metadata as sm
        base = dict(path=Path('x.txt'), title='Out Song', title_artist_hint='Protest V', source_account='acct', musical_key='',
                    style_description='NEW STYLE', lyrics='NEW LYRICS', suno_id='sid-1', generated_at='')
        base.update(kw)
        return sm.SongMetadata(**base)

    def test_sync_song_metadata_fills_blanks_but_never_touches_decisions(self):
        import sync_song_metadata as sm
        metas = [self._meta(), self._meta(title='Unassigned Song', suno_id='sid-2', title_artist_hint='Neutral'),
                 self._meta(title='Plan Song', suno_id='sid-3', title_artist_hint='Neutral')]
        before = snap(self.env)
        for overwrite in (False, True):
            with mock.patch.object(sm, 'parsed_metadata', return_value=(metas, Counter())):
                sm.sync(dry_run=False, overwrite=overwrite)
            found = violations(before, snap(self.env), [self.ids['unassigned']], {'assigned_artist'},
                               C({'assigned_artist'}, 'target'), f'sync_song_metadata overwrite={overwrite}')
            self.assertEqual(found, [], '\n' + '\n'.join(found))
        self.assertEqual(snap(self.env)[self.ids['unassigned']]['assigned_artist'], 'Neutral')

    def test_sync_song_metadata_dry_run_changes_nothing(self):
        import sync_song_metadata as sm
        before = full_rows(self.env)
        with mock.patch.object(sm, 'parsed_metadata', return_value=([self._meta()], Counter())):
            sm.sync(dry_run=True, overwrite=True)
        self.assertEqual(full_rows(self.env), before)

    def test_sync_audio_library_never_resets_decisions(self):
        import sync_audio_library as sal
        before = snap(self.env)
        folder = self.env.root / 'audio_library'
        tiny_wav(folder / 'SP - Plain Song.wav')
        tiny_wav(folder / 'PV - Unassigned Song.wav')
        tiny_wav(folder / 'Totally New.wav')
        with mock.patch.object(sal, 'DB_PATH', str(self.env.db_path)), mock.patch.object(sal, 'AUDIO_DIR', folder):
            sal.sync(dry_run=False)
        after = snap(self.env)
        found = violations(before, after, [self.ids['unassigned']], {'assigned_artist'},
                           C({'assigned_artist'}, 'target', creates=True), 'sync_audio_library')
        self.assertEqual(found, [], '\n' + '\n'.join(found))

    def test_every_request_runs_ensure_schema_without_resetting_anything(self):
        before = snap(self.env)
        for _ in range(5):
            self.env.client.get('/api/songs')
            self.env.client.get('/api/stats')
        self.assertEqual(snap(self.env), before)


# ── round trips ─────────────────────────────────────────────────────────────────────────────────────────────────
UNDO_FIELDS = ('review_status', 'reviewed_at', 'is_standout', 'is_favorite', 'is_archived')


class RoundTrips(Base):
    def setUp(self):
        super().setUp()
        # Archive/restore rewrite paths with SQL LOWER() compared to os.path.normcase(). Windows folds case, POSIX does not, which would
        # make these round trips fail only on a Linux box. Emulate Windows case folding so they test the app, not the host OS.
        self.patch(self.app.os.path, 'normcase', lambda p: str(p).lower())

    def _protected(self):
        return {sid: {f: row[f] for f in CHECK_FIELDS - {'title'} if f in row} for sid, row in snap(self.env).items()}

    def _round_trip(self, method, url, body, fields=None):
        before = self._protected()
        status, _ = self.http(method, url, body)
        self.assertLess(status, 300)
        self.assertNotEqual(self._protected(), before, 'action changed nothing, round trip would be vacuous')
        status, payload = self.http('POST', '/api/review/undo', {})
        self.assertEqual(status, 200, payload)
        after = self._protected()
        for sid in before:
            for f in (fields or UNDO_FIELDS):
                self.assertEqual(after[sid][f], before[sid][f], f'undo did not restore song {sid} field {f}')
        return before, after

    def test_keep_then_undo(self):
        self._round_trip('POST', '/api/songs/{plain}/review', {'review_status': 'active'})

    def test_hold_on_fire_then_undo_restores_standout_and_favorite(self):
        self._round_trip('POST', '/api/songs/{fire}/review', {'review_status': 'hold'})

    def test_standout_on_then_undo(self):
        self._round_trip('PATCH', '/api/songs/{plain}', {'is_standout': 1})

    def test_standout_off_then_undo(self):
        self._round_trip('PATCH', '/api/songs/{fire}', {'is_standout': 0})

    def test_archive_then_undo_restores_flags_and_audio_file(self):
        wav = Path(self.env.row(self.ids['lower'])['audio_file_path'])
        digest = wav.read_bytes()
        before, after = self._round_trip('POST', '/api/songs/{lower}/archive', {'reason': 'Not for active catalog'})
        wav = Path(self.env.row(self.ids['lower'])['audio_file_path'])
        self.assertEqual(wav.read_bytes(), digest, 'archive+undo did not return the identical audio file')

    def test_archive_then_restore_returns_decisions(self):
        before = self._protected()
        wav = Path(self.env.row(self.ids['lower'])['audio_file_path'])
        digest = wav.read_bytes()
        self.assertEqual(self.http('POST', '/api/songs/{lower}/archive', {})[0], 200)
        self.assertEqual(self.http('POST', '/api/songs/{lower}/restore')[0], 200)
        after = self._protected()
        wav = Path(self.env.row(self.ids['lower'])['audio_file_path'])
        for f in ('review_status', 'reviewed_at', 'is_standout', 'is_favorite', 'assigned_artist', 'is_archived'):
            self.assertEqual(after[self.ids['lower']][f], before[self.ids['lower']][f], f'archive+restore reset {f}')
        self.assertEqual(wav.read_bytes(), digest)

    def test_untrack_then_track_keeps_date_notes_and_checklist(self):
        out = self.ids['out']
        before = self._protected()[out]
        self.assertEqual(self.http('DELETE', '/api/songs/{out}/release')[0], 200)
        self.assertEqual(self.http('POST', '/api/songs/{out}/release/track')[0], 200)
        after = self._protected()[out]
        for f in before:
            if f != 'release_updated_at':
                self.assertEqual(after[f], before[f], f'untrack+track reset {f}')

    def test_track_then_undo_restores_review_state_and_leaves_release_alone(self):
        plain = self.ids['plain']
        before = self._protected()[plain]
        self.assertEqual(self.http('POST', '/api/songs/{plain}/release/track')[0], 200)
        tracked = self._protected()[plain]
        self.assertEqual(self.http('POST', '/api/review/undo', {})[0], 200)
        after = self._protected()[plain]
        for f in ('review_status', 'reviewed_at', 'is_standout', 'is_favorite'):
            self.assertEqual(after[f], before[f], f'undo of Fire did not restore {f}')
        self.assertEqual(after['release_tracking_enabled'], tracked['release_tracking_enabled'], 'undo must not silently untrack')

    def test_requeue_makes_the_older_undo_unavailable_instead_of_overwriting(self):
        """Requeue records no undo entry; the older Keep must then refuse to undo rather than clobber the requeue."""
        self.assertEqual(self.http('POST', '/api/songs/{plain}/review', {'review_status': 'active'})[0], 200)
        self.assertEqual(self.http('POST', '/api/songs/{plain}/requeue')[0], 200)
        status, payload = self.http('GET', '/api/review/undo')
        self.assertFalse(payload.get('available'), payload)
        self.assertEqual(self.http('POST', '/api/review/undo', {})[0], 409)
        self.assertEqual(self.env.row(self.ids['plain'])['review_status'], 'unreviewed')

    # BUG: Keep/Hold null review_requeued_at and review_undo_snapshot/REVIEW_UNDO_FIELDS (app.py:256) never saved it, so Undo
    # cannot bring a Requeued song's queue position back. "Undo returns the exact prior state" is false for this field.
    @unittest.expectedFailure
    def test_keep_on_requeued_song_then_undo_restores_requeued_at(self):
        BUGS['test_keep_on_requeued_song_then_undo_restores_requeued_at'] = 'Undo of Keep/Hold does not restore review_requeued_at (REVIEW_UNDO_FIELDS app.py:256)'
        self._round_trip('POST', '/api/songs/{requeued}/review', {'review_status': 'active'}, fields=UNDO_FIELDS + ('review_requeued_at',))


# ── the harness must prove it can catch a clobber ──────────────────────────────────────────────────────────────
class SelfCheck(Base):
    def _case(self, key, **kw):
        return next(c for c in CASES if c['key'] == key and all(c.get(k) == v for k, v in kw.items()))

    def test_detector_catches_direct_clobber_of_release_date(self):
        c = self._case(('DELETE', SONG + '/release'), label='untrack a released song')

        def clobber(t):
            t.env.db.execute('UPDATE songs SET release_date = NULL WHERE id = ?', [t.ids['out']])
            t.env.db.commit()
            return 200
        status, found, _, _ = self.run_case(c, caller=clobber)
        self.assertTrue(any('release_date' in m and str(self.ids['out']) in m for m in found), found)

    def test_detector_catches_a_real_route_that_resets_other_songs(self):
        """Swap the real untrack view for one that also wipes every OTHER song's review state + a bystander's release data."""
        c = self._case(('DELETE', SONG + '/release'), label='untrack a released song')
        original = self.app.app.view_functions['untrack_song_release']

        def evil(song_id):
            db = self.app.get_db()
            db.execute("UPDATE songs SET review_status = 'unreviewed', reviewed_at = NULL, is_standout = 0 WHERE id != ?", [song_id])
            db.execute("UPDATE songs SET release_notes = '' WHERE release_tracking_enabled = 1")
            db.commit()
            return original(song_id)
        with mock.patch.dict(self.app.app.view_functions, {'untrack_song_release': evil}):
            status, found, _, _ = self.run_case(c)
        text = '\n'.join(found)
        self.assertIn('is NOT a target', text)
        self.assertIn('review_status', text)
        self.assertIn('is_standout', text)
        self.assertIn('release_notes', text)

    def test_detector_catches_deleted_and_created_rows(self):
        entry = C(NONE, 'none')
        before = {1: {'id': 1, 'title': 'A', 'review_status': 'active'}}
        gone = violations(before, {}, [], NONE, entry, 'x')
        born = violations(before, {**before, 2: {'id': 2, 'title': 'B', 'review_status': 'x'}}, [], NONE, entry, 'x')
        self.assertTrue(gone and 'DELETED' in gone[0])
        self.assertTrue(born and 'NEW song' in born[0])

    def test_detector_has_no_false_positive_on_a_legal_change(self):
        c = self._case(('POST', SONG + '/review'), label='keep a requeued song')
        status, found, _, _ = self.run_case(c)
        self.assertEqual(found, [])

    def test_unclassified_route_is_detected_with_a_helpful_message(self):
        pairs = route_pairs(self.app.app) + [('POST', '/api/zz_brand_new'), ('GET', '/api/zz_read_only')]
        missing = unclassified(pairs)
        self.assertEqual(missing, [('POST', '/api/zz_brand_new')])
        self.assertIn('/api/zz_brand_new', unclassified_message(missing))
        self.assertIn('CLASSIFICATION', unclassified_message(missing))

    def test_invalid_case_that_secretly_writes_would_fail(self):
        c = dict(next(c for c in CASES if c['status'] == 'client' and c['key'] == ('POST', SONG + '/review')))

        def secret_write(t):
            t.env.db.execute('UPDATE songs SET is_favorite = 0 WHERE id = ?', [t.ids['fire']])
            t.env.db.commit()
            return 400
        _, found, _, _ = self.run_case(c, caller=secret_write)
        self.assertTrue(found and 'is_favorite' in found[0])


# ── summary ────────────────────────────────────────────────────────────────────────────────────────────────────
def summary():
    kinds, scopes = Counter(), Counter()
    for entry in CLASSIFICATION.values():
        kinds[entry.kind] += 1
        scopes[entry.scope] += 1
    valid = sum(1 for c in CASES if not c['invalid'] and not c['bug'])
    invalid = sum(1 for c in CASES if c['invalid'])
    return (f"classified non-GET routes: {len(CLASSIFICATION)}  by kind {dict(kinds)}  by scope {dict(scopes)}\n"
            f"route cases: {len(CASES)} (valid {valid}, invalid/no-op {invalid}, known-bug {len(BUGS)})")


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=1)
    print()
    print(summary())
    for name, text in BUGS.items():
        print(f'KNOWN BUG {name}: {text}')
    sys.exit(0 if result.result.wasSuccessful() else 1)
