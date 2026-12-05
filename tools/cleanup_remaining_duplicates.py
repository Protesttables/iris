"""Prepare the reviewed safe remainder; execute using the tested cleanup transaction."""
import argparse
import os
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import wave
import hashlib
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cleanup_seven_duplicates as tx
from metadata_comparison import lyric_key, text_key

# Same physical recording, matching normalized content, compatible owner flags.
# Archived import rows keep a blocked provenance path so Archive folder/search
# deduplication still groups them with their canonical recording.
SAFE_GROUPS = {
    1768: [1769, 1771, 1772, 1773], 1335: [1336, 1337], 15: [16],
    428: [2998], 1035: [1038], 1255: [3058], 3160: [1309],
    2129: [3110], 2192: [3111], 2199: [3060], 2419: [2420],
    2540: [2541], 2661: [2662], 2739: [2741],
}
UNKNOWNS = {'', 'Unknown', 'Unclassified', None}


def compatible(keeper, duplicate):
    tx.require(tx.key(keeper['audio_file_path']) == tx.key(duplicate['audio_file_path']), 'Different audio paths.')
    for row in [keeper, duplicate]:
        tx.require(row['audio_file_present'] == 1 and not row['audio_link_blocked'], 'Previously retired or missing record.')
    tx.require(keeper['is_archived'] == duplicate['is_archived'], 'Archive decision conflict.')
    tx.require(keeper['assigned_artist'] == duplicate['assigned_artist'], 'Artist conflict.')
    tx.require(lyric_key(keeper['lyrics']) == lyric_key(duplicate['lyrics']), 'Lyrics conflict.')
    tx.require(text_key(keeper['style_description']) == text_key(duplicate['style_description']), 'Style conflict.')
    if {keeper['id'], duplicate['id']} != {3160, 1309}:
        tx.require(text_key(keeper['title']) == text_key(duplicate['title']), 'Title conflict.')
    tx.require(keeper['version'] == duplicate['version'] or
               keeper['version'] in UNKNOWNS or duplicate['version'] in UNKNOWNS, 'Model version conflict.')
    known_ids = {r['suno_id'] for r in [keeper, duplicate] if r['suno_id']}
    tx.require(len(known_ids) <= 1, 'Suno source identity conflict.')
    if not keeper['is_archived']:
        tx.require(keeper['review_status'] == duplicate['review_status'], 'Active review decision conflict.')
    for flag in ['is_standout', 'is_favorite', 'is_uploaded', 'release_artifacts']:
        tx.require((keeper[flag] or 0) >= (duplicate[flag] or 0), 'Keeper would lose ' + flag)
    for field in tx.RELEASE_FIELDS + ['cover_art', 'cover_colors']:
        tx.require(not duplicate[field] or duplicate[field] == keeper[field], 'Release/artwork conflict: ' + field)


def pcm_evidence(path):
    try:
        h = hashlib.sha256()
        with wave.open(path, 'rb') as stream:
            params = [stream.getnchannels(), stream.getsampwidth(), stream.getframerate(), stream.getnframes(), stream.getcomptype()]
            while True:
                data = stream.readframes(262144)
                if not data:
                    break
                h.update(data)
        return {'path': path, 'format': params, 'pcm_sha256': h.hexdigest()}
    except (OSError, wave.Error) as error:
        return {'path': path, 'error': str(error)}


def prepare(args):
    out, root, quarantine = args.output.resolve(), args.audio_root.resolve(), args.quarantine.resolve()
    tx.require(not out.exists(), 'Recovery folder already exists; do not overwrite it.')
    tx.require(root.is_dir(), 'Audio library unavailable.')
    tx.require(root.drive.casefold() == quarantine.drive.casefold(), 'Quarantine must use the same volume.')
    tx.require(not tx.inside(quarantine, root) and tx.key(quarantine) != tx.key(root), 'Quarantine is inside the scanned library.')
    audit = json.loads(args.audit.read_text(encoding='utf-8'))
    with tx.connect(args.database, True) as conn:
        rows = tx.all_rows(conn)
        move_refs = [dict(row) for row in conn.execute('SELECT * FROM archive_file_moves')]
    with tx.connect(args.studio, True) as conn:
        projects = [dict(row) for row in conn.execute('SELECT * FROM projects')]
    selected, changes, groups, kept_paths, hashes = {}, {}, {}, [], {}
    for keeper_id, duplicates in SAFE_GROUPS.items():
        keeper = rows[keeper_id]
        groups[str(keeper_id)] = duplicates
        selected[str(keeper_id)] = keeper
        hashes[str(keeper_id)] = tx.sha(keeper['audio_file_path'])
        # An archived folder's MIN(id) representative must remain the keeper.
        if keeper['is_archived']:
            tx.require(keeper_id < min(duplicates), 'Archived canonical ID is not the folder representative.')
        for duplicate_id in duplicates:
            duplicate = rows[duplicate_id]
            compatible(keeper, duplicate)
            tx.require(not any(project['song_id'] == duplicate_id for project in projects), 'Duplicate has clip projects; preserve its identity for manual review.')
            selected[str(duplicate_id)] = duplicate
            note = f'2026-10-27 duplicate cleanup: playback consolidated into song {keeper_id}; metadata and decision history retained. Recovery: {out}'
            fields = {'audio_file_present': 0, 'audio_file_last_seen': None, 'audio_link_blocked': 1,
                      'reason': ((duplicate['reason'] or '') + ' | ' + note).strip(' |')}
            if duplicate['is_archived']:
                kept_paths.append(duplicate_id)
            else:
                fields.update(audio_file_path=None, audio_file_name=None)
            changes[str(duplicate_id)] = fields
    linked_paths = {tx.key(row['audio_file_path']) for row in rows.values() if row['audio_file_path']}
    moves, orphan_evidence = [], []
    for group in audit['byte_identical_file_groups']:
        # A file-only extra copy has no song row or restore-file reference.
        # Leave every pair with two linked records for explicit reconciliation.
        linked = [path for path in group['paths'] if tx.key(path) in linked_paths]
        unlinked = [path for path in group['paths'] if tx.key(path) not in linked_paths]
        if len(linked) != 1 or len(unlinked) != len(group['paths']) - 1:
            continue
        keeper_path = linked[0]
        owners = [row for row in rows.values() if row['audio_file_path'] and tx.key(row['audio_file_path']) == tx.key(keeper_path)]
        tx.require(len(owners) == 1 and owners[0]['audio_file_present'] == 1 and not owners[0]['audio_link_blocked'], 'Ambiguous retained file owner.')
        keeper = owners[0]
        hashes[str(keeper['id'])] = tx.sha(keeper_path)
        tx.require(hashes[str(keeper['id'])] == group['sha256'], 'Retained audio changed since audit.')
        groups.setdefault(str(keeper['id']), [])
        selected[str(keeper['id'])] = keeper
        for source_path in unlinked:
            source = Path(source_path).resolve()
            tx.require(tx.inside(source, root), 'File outside managed library.')
            tx.require(not any(tx.key(ref[field]) == tx.key(source) for ref in move_refs for field in ['source_path', 'archived_path']), 'Extra file is referenced by restore history.')
            tx.require(tx.sha(source) == group['sha256'], 'Extra file changed since audit.')
            target = quarantine / str(keeper['id']) / source.name
            tx.require(tx.inside(target, quarantine) and not target.exists(), 'Unsafe or existing quarantine target.')
            moves.append({'source': str(source), 'target': str(target), 'sha256': group['sha256'],
                          'kind': 'quarantine_duplicate', 'song_id': keeper['id']})
            orphan_evidence.append({'keeper': keeper['id'], 'source': str(source), 'sha256': group['sha256']})
    tx.require(len({tx.key(move['source']) for move in moves}) == len(moves), 'Repeated source move.')
    tx.require(len({tx.key(move['target']) for move in moves}) == len(moves), 'Repeated target move.')
    held_shared = [group for group in audit['shared_path_groups'] if not all(str(row['id']) in selected for row in group['records'])]
    held_files = [group for group in audit['byte_identical_file_groups'] if not any(tx.key(path) == tx.key(move['source']) for path in group['paths'] for move in moves)]
    distinct_titles = [{'title': group['records'][0]['title'],
                        'files': [pcm_evidence(path) for path in sorted({row['audio_file_path'] for row in group['records'] if row['audio_file_path']})]}
                       for group in audit['same_title_groups_requiring_further_comparison']]
    plan = {'database': str(args.database.resolve()), 'audio_root': str(root), 'quarantine': str(quarantine),
            'output': str(out), 'created_at_utc': datetime.now(timezone.utc).isoformat(),
            'groups': groups, 'before': selected, 'changes': changes, 'moves': moves,
            'verified_file_pairs': orphan_evidence, 'keeper_hashes': hashes,
            'preserve_retired_archived_paths': kept_paths,
            'studio_database': str(args.studio.resolve()), 'studio_sha256': tx.sha(args.studio), 'unlinked_files_only': True,
            'held_shared_groups': held_shared, 'held_exact_file_groups': held_files,
            'distinct_audio_same_title_evidence': distinct_titles}
    out.mkdir(parents=True)
    tx.write(out / 'plan.json', plan)
    print(json.dumps({'plan': str(out / 'plan.json'), 'safe_shared_groups': len(SAFE_GROUPS),
                      'duplicate_playback_links_to_retire': sum(map(len, SAFE_GROUPS.values())),
                      'unlinked_exact_copies_to_quarantine': len(moves),
                      'held_shared_groups': len(held_shared), 'held_file_pairs': len(held_files),
                      'same_title_groups_with_distinct_PCM': len(distinct_titles)}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    base = Path(__file__).resolve().parents[1]
    parser.add_argument('--database', type=Path, default=base / 'library_clean.db')
    parser.add_argument('--studio', type=Path, default=base / 'studio.db')
    parser.add_argument('--audio-root', type=Path, default=Path(os.environ.get('SUNO_AUDIO_LIBRARY_ROOT') or (Path(__file__).resolve().parents[1] / 'audio-library')))
    parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--quarantine', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    prepare(parser.parse_args())
