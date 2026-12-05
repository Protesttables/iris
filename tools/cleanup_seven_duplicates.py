"""Scoped, reversible cleanup of the seven audited repeat-review recordings.

Retains every song row and decision; blocks only duplicate playback links.
Prepare prints a concrete plan. Apply revalidates rows and all file hashes,
backs up SQLite, and rolls back renames if the database transaction fails.
"""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3

GROUPS = {2883: [2884, 3106, 3248, 3301, 5418, 5419, 5420],
          572: [5422], 1072: [5424], 1109: [5425], 1110: [5426],
          5415: [5455], 3199: [5432]}
DECISION_FIELDS = ['review_status', 'reviewed_at', 'review_requeued_at', 'needs_review_since_at',
                   'is_archived', 'archive_reason', 'archived_at', 'is_standout', 'is_favorite']
RELEASE_FIELDS = ['release_tracking_enabled', 'release_date', 'release_notes', 'release_created_at',
                  'release_updated_at', 'google_drive_promo_link', 'release_artifacts', 'release_checklist']


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(path):
    before = os.stat(path)
    h = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    after = os.stat(path)
    require((before.st_size, before.st_mtime_ns) == (after.st_size, after.st_mtime_ns), 'File changed: ' + str(path))
    return h.hexdigest()


def key(path):
    return os.path.normcase(os.path.abspath(path))


def inside(path, root):
    return os.path.commonpath([key(path), key(root)]) == key(root) and key(path) != key(root)


class ClosingConnection(sqlite3.Connection):
    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()


def connect(path, readonly=False):
    conn = sqlite3.connect(Path(path).resolve().as_uri() + ('?mode=ro' if readonly else '?mode=rw'), uri=True, timeout=15, factory=ClosingConnection)
    conn.row_factory = sqlite3.Row
    return conn


def write(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def all_rows(conn):
    return {r['id']: dict(r) for r in conn.execute('SELECT * FROM songs ORDER BY id')}


def other_tables(conn):
    names = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name != 'songs' ORDER BY name")]
    return {name: [dict(r) for r in conn.execute('SELECT * FROM "' + name.replace('"', '""') + '" ORDER BY rowid')] for name in names}


def prepare(args):
    out = args.output.resolve()
    require(not out.exists(), 'Use a new output folder; a previous recovery plan must not be overwritten.')
    root = args.audio_root.resolve()
    quarantine = args.quarantine.resolve()
    require(root.is_dir(), 'Audio library unavailable.')
    require(not inside(quarantine, root) and key(quarantine) != key(root), 'Quarantine must be outside the scanned audio root.')
    require(root.drive.casefold() == quarantine.drive.casefold(), 'Quarantine must be on the same volume for atomic renames.')
    ids = [song_id for keeper, duplicates in GROUPS.items() for song_id in [keeper, *duplicates]]
    with connect(args.database, True) as conn:
        rows = all_rows(conn)
    selected = {str(i): rows[i] for i in ids}
    changes, moves, pairs = {}, [], []
    for keeper, duplicates in GROUPS.items():
        canonical = rows[keeper]
        require(canonical['audio_file_present'] == 1 and not canonical['audio_link_blocked'], f'Keeper {keeper} not playable.')
        require(canonical['is_standout'] == 1 if keeper in (2883, 3199) else canonical['is_archived'] == 1,
                f'Expected saved decision changed for {keeper}.')
        for duplicate in duplicates:
            row = rows[duplicate]
            require(row['audio_file_present'] == 1 and not row['audio_link_blocked'], f'Duplicate {duplicate} already changed.')
            require(not row['is_standout'] and not row['is_archived'] and not row['release_tracking_enabled'],
                    f'Duplicate {duplicate} has a decision/release flag needing manual reconciliation.')
            require(not any(row[field] for field in RELEASE_FIELDS), f'Duplicate {duplicate} has release information.')
            note = f'2026-10-27 duplicate cleanup: playback consolidated into song {keeper}; metadata and decision history retained. Recovery: {out}'
            changes[str(duplicate)] = {'audio_file_path': None, 'audio_file_name': None,
                'audio_file_present': 0, 'audio_file_last_seen': None, 'audio_link_blocked': 1,
                'reason': ((row['reason'] or '') + ' | ' + note).strip(' |')}
            if key(row['audio_file_path']) != key(canonical['audio_file_path']):
                require(sha(row['audio_file_path']) == sha(canonical['audio_file_path']), f'Audio mismatch for {duplicate}/{keeper}.')
                source = Path(row['audio_file_path']).resolve()
                target = quarantine / str(duplicate) / source.name
                moves.append({'source': str(source), 'target': str(target), 'sha256': sha(source), 'kind': 'quarantine_duplicate', 'song_id': duplicate})
                pairs.append({'keeper': keeper, 'duplicate': duplicate, 'sha256': sha(source)})
            else:
                require(keeper == 2883, 'Unexpected shared path outside Eclipse Tongue.')
        # Retain the canonical ID and saved decision. Restore settled songs to
        # their normal folder so scanning cannot rediscover a duplicate inbox file.
        if keeper in (2883, 3199, 5415):
            source = Path(canonical['audio_file_path']).resolve()
            name = 'SP - Earn The View (takadimi).wav' if keeper == 5415 else source.name
            target = (root / 'Archive' / 'Music' / name) if keeper == 5415 else (root / name)
            moves.append({'source': str(source), 'target': str(target), 'sha256': sha(source), 'kind': 'relocate_keeper', 'song_id': keeper})
            changes[str(keeper)] = {'audio_file_path': str(target), 'audio_file_name': name}
    # This duplicate contains a prior, explicit owner-confirmed SP assignment
    # and the only populated metadata. Carry those fields onto its archived ID.
    require('artist SP confirmed by Devan' in (rows[5455]['reason'] or ''), 'Earn The View confirmation note changed.')
    for field in ['assigned_artist', 'lyrics', 'style_description', 'source_account', 'suno_id',
                  'suno_url', 'suno_source_files', 'suno_display_tags', 'explicit']:
        changes['5415'][field] = rows[5455][field]
    changes['5415']['reason'] = (rows[5415]['reason'] or '') + ' | Preserved metadata from duplicate 5455: ' + rows[5455]['reason']
    for move in moves:
        require(inside(move['source'], root), 'Source outside managed library: ' + move['source'])
        expected_root = quarantine if move['kind'] == 'quarantine_duplicate' else root
        require(inside(move['target'], expected_root), 'Target outside intended directory: ' + move['target'])
        require(not Path(move['target']).exists(), 'Refusing to overwrite: ' + move['target'])
    require(len({key(m['source']) for m in moves}) == len(moves), 'Duplicate move source.')
    require(len({key(m['target']) for m in moves}) == len(moves), 'Duplicate move target.')
    plan = {'database': str(args.database.resolve()), 'audio_root': str(root), 'quarantine': str(quarantine),
            'output': str(out), 'created_at_utc': datetime.now(timezone.utc).isoformat(),
            'groups': {str(k): v for k, v in GROUPS.items()}, 'before': selected, 'changes': changes,
            'moves': moves, 'verified_file_pairs': pairs,
            'keeper_hashes': {str(song_id): sha(rows[song_id]['audio_file_path']) for song_id in GROUPS}}
    out.mkdir(parents=True)
    write(out / 'plan.json', plan)
    print(json.dumps({'plan': str(out / 'plan.json'), 'canonical_ids': list(GROUPS),
                      'retired_playback_links': len(ids) - len(GROUPS), 'quarantined_files': len(pairs),
                      'keeper_relocations': len(moves) - len(pairs), 'moves': moves}, ensure_ascii=True, indent=2))


def verify_rows(rows, plan):
    for song_id, before in plan['before'].items():
        expected = {**before, **plan['changes'].get(song_id, {})}
        require(rows[int(song_id)] == expected, 'Unexpected row after cleanup: ' + song_id)
        for field in DECISION_FIELDS + RELEASE_FIELDS:
            require(rows[int(song_id)][field] == before[field], 'Decision/release changed: ' + song_id + '/' + field)
    for keeper in plan['groups']:
        require(rows[int(keeper)]['audio_file_present'] == 1, 'Keeper is no longer playable.')
        require(Path(rows[int(keeper)]['audio_file_path']).is_file(), 'Keeper audio missing.')
    for duplicates in plan['groups'].values():
        for song_id in duplicates:
            row = rows[song_id]
            require(row['audio_link_blocked'] == 1 and row['audio_file_present'] == 0, 'Duplicate can still enter queue.')
            if song_id in plan.get('preserve_retired_archived_paths', []):
                require(row['is_archived'] == 1 and row['audio_file_path'] == plan['before'][str(song_id)]['audio_file_path'], 'Archived provenance path changed.')
            else:
                require(not row['audio_file_path'], 'Retired playable link remains attached.')


def apply(plan_path):
    plan = json.loads(plan_path.read_text(encoding='utf-8'))
    out = Path(plan['output'])
    require(not (out / 'execution.json').exists(), 'Plan has already been executed or attempted. Inspect its recovery journal.')
    conn = connect(plan['database'])
    completed = []
    committed = False
    try:
        conn.execute('BEGIN IMMEDIATE')
        before_all = all_rows(conn)
        before_tables = other_tables(conn)
        if plan.get('studio_database'):
            require(sha(plan['studio_database']) == plan['studio_sha256'], 'Clip database changed since preparation.')
            with connect(plan['studio_database'], True) as source, closing(sqlite3.connect(out / 'studio-before.sqlite')) as destination:
                source.backup(destination)
        for song_id, expected in plan['before'].items():
            require(before_all[int(song_id)] == expected, 'Song changed since preparation: ' + song_id)
        for song_id, expected_hash in plan['keeper_hashes'].items():
            require(sha(before_all[int(song_id)]['audio_file_path']) == expected_hash, 'Keeper audio changed: ' + song_id)
        for move in plan['moves']:
            require(inside(move['source'], plan['audio_root']), 'Unsafe source.')
            require(inside(move['target'], plan['quarantine'] if move['kind'] == 'quarantine_duplicate' else plan['audio_root']), 'Unsafe target.')
            require(not Path(move['target']).exists(), 'Target already exists: ' + move['target'])
            require(sha(move['source']) == move['sha256'], 'Source audio changed: ' + move['source'])
            if plan.get('unlinked_files_only'):
                require(not any(row['audio_file_path'] and key(row['audio_file_path']) == key(move['source']) for row in before_all.values()), 'An extra file gained a song link since preparation.')
                require(not any(key(ref[field]) == key(move['source']) for ref in before_tables.get('archive_file_moves', []) for field in ['source_path', 'archived_path']), 'Extra file gained a restore-history reference.')
        # Use a separate read connection under our write reservation; SQLite's
        # online backup API captures a consistent database including any WAL.
        with connect(plan['database'], True) as source, closing(sqlite3.connect(out / 'library-before.sqlite')) as destination:
            source.backup(destination)
        write(out / 'execution.json', {'status': 'in_progress', 'completed_moves': completed})
        for move in plan['moves']:
            Path(move['target']).parent.mkdir(parents=True, exist_ok=True)
            os.rename(move['source'], move['target'])
            completed.append(move)
            write(out / 'execution.json', {'status': 'in_progress', 'completed_moves': completed})
            require(sha(move['target']) == move['sha256'], 'Moved audio failed verification.')
        for song_id, fields in plan['changes'].items():
            conn.execute('UPDATE songs SET ' + ', '.join('"' + field + '" = ?' for field in fields) + ' WHERE id = ?',
                         [*fields.values(), int(song_id)])
        after_all = all_rows(conn)
        verify_rows(after_all, plan)
        require(len(after_all) == len(before_all), 'Song rows were added/removed.')
        require(all(row == after_all[song_id] for song_id, row in before_all.items() if str(song_id) not in plan['before']), 'Unrelated song changed.')
        require(other_tables(conn) == before_tables, 'History or related table changed.')
        if plan.get('studio_database'):
            require(sha(plan['studio_database']) == plan['studio_sha256'], 'Clip database changed during cleanup.')
        require(conn.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'Database integrity check failed.')
        conn.commit()
        committed = True
        write(out / 'execution.json', {'status': 'complete', 'completed_at_utc': datetime.now(timezone.utc).isoformat(),
              'completed_moves': completed, 'verified': ['all decision fields unchanged', 'all release fields unchanged',
              'all metadata records retained', 'all unrelated songs unchanged', 'all history/related tables unchanged',
              'all moved audio SHA-256 hashes unchanged', 'SQLite integrity_check ok']})
        print(f"COMPLETE: {len(plan['groups'])} retained recordings; {sum(map(len, plan['groups'].values()))} duplicate playback links retired; "
              f"{sum(m['kind'] == 'quarantine_duplicate' for m in completed)} files quarantined; all decisions/releases/history preserved.")
        print('Recovery: ' + str(out))
    except Exception as error:
        if not committed:
            conn.rollback()
            rollback_errors = []
            for move in reversed(completed):
                try:
                    require(not Path(move['source']).exists(), 'Rollback source unexpectedly exists.')
                    os.rename(move['target'], move['source'])
                except Exception as rollback_error:
                    rollback_errors.append(str(rollback_error))
            write(out / 'execution.json', {'status': 'rollback_incomplete' if rollback_errors else 'rolled_back',
                  'error': str(error), 'rollback_errors': rollback_errors, 'attempted_moves': completed})
        raise
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='mode', required=True)
    prepare_parser = sub.add_parser('prepare')
    prepare_parser.add_argument('--database', type=Path, default=Path(__file__).resolve().parents[1] / 'library_clean.db')
    prepare_parser.add_argument('--audio-root', type=Path, default=Path(os.environ.get('SUNO_AUDIO_LIBRARY_ROOT') or (Path(__file__).resolve().parents[1] / 'audio-library')))
    prepare_parser.add_argument('--quarantine', type=Path, required=True)
    prepare_parser.add_argument('--output', type=Path, required=True)
    apply_parser = sub.add_parser('apply')
    apply_parser.add_argument('--plan', type=Path, required=True)
    args = parser.parse_args()
    if args.mode == 'prepare':
        prepare(args)
    else:
        apply(args.plan)


if __name__ == '__main__':
    main()
