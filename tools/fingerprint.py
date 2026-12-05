"""Safety check: snapshot the DB and fingerprint every song before/after a change.

Usage:
  python tools/fingerprint.py snap <label>     # backup DB + save fingerprint
  python tools/fingerprint.py check <label>    # compare current DB to saved fingerprint

FAILS if any review decision / archive / Fire / favorite / release-tracker field
changed, a song disappeared, or existing content was overwritten. Filling a
blank field, assigning an Unassigned song, replacing a raw "Metadata for:" lyric
dump, re-linking audio, and adding new songs are reported but allowed.
"""
import hashlib, json, os, sqlite3, sys
from datetime import datetime

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.environ.get('FINGERPRINT_DB') or os.path.join(APP_DIR, 'library_clean.db')
OUT = os.path.join(APP_DIR, 'backups')
DECISIONS = ['review_status', 'reviewed_at', 'is_standout', 'is_archived', 'archive_reason', 'is_favorite',
             'release_date', 'release_tracking_enabled', 'google_drive_promo_link', 'release_notes',
             'release_artifacts']
CONTENT = ['title', 'assigned_artist', 'lyrics', 'style_description', 'audio_file_path', 'explicit']


def h(value):
    return hashlib.sha256(json.dumps(value, default=str).encode()).hexdigest()[:16]


def fingerprint(conn):
    conn.row_factory = sqlite3.Row
    cols = {r[1] for r in conn.execute('PRAGMA table_info(songs)')}
    dec = [c for c in DECISIONS if c in cols]
    con = [c for c in CONTENT if c in cols]
    rows = {}
    for r in conn.execute(f"SELECT id, {', '.join(dec + con)} FROM songs ORDER BY id"):
        content = {}
        for c in con:
            v = r[c]
            if c in ('assigned_artist', 'explicit'):
                content[c] = v
            else:
                content[c] = '' if not str(v or '').strip() else h(v)
        content['lyrics_dump'] = str(r['lyrics'] or '').startswith('Metadata for:')
        rows[str(r['id'])] = {'d': h([r[c] for c in dec]), 'c': content}
    q = lambda s: conn.execute(s).fetchone()[0]
    summary = {
        'songs': q('SELECT COUNT(*) FROM songs'),
        'reviewed': q('SELECT COUNT(*) FROM songs WHERE reviewed_at IS NOT NULL'),
        'fire': q('SELECT COUNT(*) FROM songs WHERE is_standout = 1'),
        'archived': q('SELECT COUNT(*) FROM songs WHERE is_archived = 1'),
        'in_release_tracker': q('SELECT COUNT(*) FROM songs WHERE release_tracking_enabled = 1'),
        'with_release_date': q("SELECT COUNT(*) FROM songs WHERE release_date IS NOT NULL AND release_date != ''"),
    }
    return {'summary': summary, 'rows': rows}


def compare(old, new):
    errors, notes = [], {'filled': 0, 'artist_assigned': 0, 'dump_repaired': 0, 'relinked': 0, 'explicit_set': 0, 'new_songs': 0}
    for sid, o in old['rows'].items():
        n = new['rows'].get(sid)
        if n is None:
            errors.append(f'song {sid} disappeared'); continue
        if n['d'] != o['d']:
            errors.append(f'song {sid}: review/release data changed')
        for f, ov in o['c'].items():
            nv = n['c'].get(f)
            if f == 'lyrics_dump' or nv == ov:
                continue
            if ov in ('', None):
                notes['filled'] += 1
            elif f == 'assigned_artist' and ov in ('Unassigned', ''):
                notes['artist_assigned'] += 1
            elif f == 'lyrics' and o['c'].get('lyrics_dump'):
                notes['dump_repaired'] += 1
            elif f == 'audio_file_path':
                notes['relinked'] += 1
            elif f == 'explicit' and not ov and nv:
                notes['explicit_set'] += 1
            else:
                errors.append(f'song {sid}: {f} overwritten')
    notes['new_songs'] = len(set(new['rows']) - set(old['rows']))
    return errors, notes


def main():
    cmd, label = sys.argv[1], sys.argv[2]
    os.makedirs(OUT, exist_ok=True)
    fp_path = os.path.join(OUT, f'fingerprint_{label}.json')
    src = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
    fp = fingerprint(src)
    if cmd == 'snap':
        stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        dst = sqlite3.connect(os.path.join(OUT, f'library_clean.{label}_{stamp}.db'))
        src.backup(dst); dst.close()
        with open(fp_path, 'w') as f:
            json.dump(fp, f)
        print('SNAPSHOT', label, json.dumps(fp['summary']))
        return
    with open(fp_path) as f:
        old = json.load(f)
    if 'c' not in next(iter(old['rows'].values()), {'c': 1}):
        sys.exit('Saved fingerprint is from the old format; take a new snapshot.')
    errors, notes = compare(old, fp)
    print('BEFORE', json.dumps(old['summary']))
    print('NOW   ', json.dumps(fp['summary']))
    print('ALLOWED CHANGES', json.dumps(notes))
    print('PROBLEMS:', len(errors), errors[:20])
    sys.exit(1 if errors else 0)


if __name__ == '__main__':
    main()
