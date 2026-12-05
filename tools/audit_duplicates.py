"""Read-only duplicate audit. Writes reports only; never imports app/startup code."""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from datetime import datetime, timezone

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from metadata_comparison import lyric_key, text_key

EXTENSIONS = {'.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.aiff', '.aif'}


def path_key(value):
    return os.path.normpath(value).replace('\\', '/').casefold() if value else ''


def digest(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def decision(row):
    return 'Archive' if row['is_archived'] else 'Fire' if row['is_standout'] else {
        'active': 'Keep', 'hold': 'Revisit', 'unreviewed': 'Unreviewed'
    }.get(row['review_status'], row['review_status'] or 'Unreviewed')


def public_record(row):
    fields = ['id', 'title', 'assigned_artist', 'version', 'suno_id', 'audio_file_path',
              'audio_file_present', 'audio_link_blocked', 'review_status', 'reviewed_at',
              'review_requeued_at', 'is_archived', 'is_standout', 'is_favorite',
              'release_tracking_enabled', 'release_date', 'created_at', 'updated_at']
    result = {key: row.get(key) for key in fields}
    result['decision'] = decision(row)
    result['lyrics_key_sha256'] = digest(lyric_key(row['lyrics']))
    result['style_key_sha256'] = digest(text_key(row['style_description']))
    return result


def describe_group(rows):
    compared = ['title', 'assigned_artist', 'version', 'source_account', 'suno_id',
                'lyrics', 'style_description', 'review_status', 'is_archived',
                'is_standout', 'is_favorite', 'release_tracking_enabled', 'release_date']
    conflicts = []
    for field in compared:
        values = [lyric_key(row[field]) if field == 'lyrics' else
                  text_key(row[field]) if field == 'style_description' else row[field] for row in rows]
        if len(set(values)) > 1:
            conflicts.append(field)
    return {'records': [public_record(row) for row in rows], 'conflicting_fields': conflicts,
            'decision_conflict': len({decision(row) for row in rows}) > 1}


def file_hash(path, sample=False):
    before = os.stat(path)
    h = hashlib.sha256()
    with open(path, 'rb') as stream:
        if sample:
            h.update(stream.read(65536))
            stream.seek(max(0, before.st_size - 65536))
            h.update(stream.read(65536))
        else:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                h.update(block)
    after = os.stat(path)
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise OSError('File changed during hashing: ' + path)
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=Path(__file__).resolve().parents[1] / 'library_clean.db')
    parser.add_argument('--audio-root', type=Path, default=Path(os.environ.get('SUNO_AUDIO_LIBRARY_ROOT') or (Path(__file__).resolve().parents[1] / 'audio-library')))
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    conn = sqlite3.connect(args.database.resolve().as_uri() + '?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA query_only=ON')
    conn.execute('BEGIN')
    rows = [dict(row) for row in conn.execute('SELECT * FROM songs ORDER BY id')]
    conn.close()
    paths, titles, suno_ids = (collections.defaultdict(list) for _ in range(3))
    for row in rows:
        if row['audio_file_path']:
            paths[path_key(row['audio_file_path'])].append(row)
        if text_key(row['title']):
            titles[text_key(row['title'])].append(row)
        if (row['suno_id'] or '').strip():
            suno_ids[row['suno_id'].strip()].append(row)
    playable_paths = {path: [row for row in group if row['audio_file_present'] and not row['audio_link_blocked']]
                      for path, group in paths.items()}
    shared = [describe_group(group) for group in playable_paths.values() if len(group) > 1]
    shared.sort(key=lambda group: (-len(group['records']), group['records'][0]['title'].casefold()))
    title_candidates = [describe_group(group) for group in titles.values()
                        if len({path_key(row['audio_file_path']) for row in group if row['audio_file_path']}) > 1]
    repeated_ids = [describe_group(group) for group in suno_ids.values() if len(group) > 1]
    errors, files, by_size = [], [], collections.defaultdict(list)
    available = args.audio_root.is_dir()
    if available:
        for directory, _, names in os.walk(args.audio_root, onerror=lambda error: errors.append(str(error))):
            for name in names:
                path = os.path.join(directory, name)
                if Path(name).suffix.lower() not in EXTENSIONS:
                    continue
                try:
                    size = os.stat(path).st_size
                    files.append(path)
                    by_size[size].append(path)
                except OSError as error:
                    errors.append(str(error))
    confirmed, full_hashes, sampled = [], 0, 0
    for size, candidates in by_size.items():
        if len(candidates) < 2:
            continue
        samples = collections.defaultdict(list)
        for path in candidates:
            try:
                samples[file_hash(path, sample=True)].append(path)
                sampled += 1
            except OSError as error:
                errors.append(str(error))
        for sample_group in samples.values():
            if len(sample_group) < 2:
                continue
            hashes = collections.defaultdict(list)
            for path in sample_group:
                try:
                    hashes[file_hash(path)].append(path)
                    full_hashes += 1
                except OSError as error:
                    errors.append(str(error))
            for sha, matching in hashes.items():
                if len(matching) > 1:
                    linked = [row for path in matching for row in paths.get(path_key(path), [])]
                    confirmed.append({'sha256': sha, 'bytes_per_file': size, 'paths': matching,
                                      'linked_records': describe_group(linked)})
    queue_groups = [group for group in shared if any('/review queue/' in path_key(row['audio_file_path'])
                    and not row['is_archived'] and row['audio_file_present'] and row['review_status'] == 'unreviewed'
                    for row in group['records'])]
    repeated_review = [group for group in queue_groups if any(row['decision'] != 'Unreviewed' for row in group['records'])]
    confirmed_hashes = {path_key(path): group['sha256'] for group in confirmed for path in group['paths']}
    unresolved_titles = [group for group in title_candidates if len({
        confirmed_hashes.get(path_key(row['audio_file_path']), path_key(row['audio_file_path']))
        for row in group['records'] if row['audio_file_path']}) > 1]
    repeat_files = [group for group in confirmed if any(
        '/review queue/' in path_key(row['audio_file_path']) and row['decision'] == 'Unreviewed'
        and row['audio_file_present'] for row in group['linked_records']['records']) and any(
        row['decision'] != 'Unreviewed' for row in group['linked_records']['records'])]
    summary = {
        'database_records': len(rows), 'distinct_nonempty_audio_paths': len(paths),
        'shared_path_groups': len(shared), 'records_in_shared_path_groups': sum(len(g['records']) for g in shared),
        'stored_shared_path_groups_including_blocked_provenance': sum(len(group) > 1 for group in paths.values()),
        'extra_records_over_one_per_path': sum(len(g['records']) - 1 for g in shared),
        'shared_groups_with_conflicting_decisions': sum(g['decision_conflict'] for g in shared),
        'shared_groups_still_in_queue': len(queue_groups), 'queue_groups_with_an_existing_decision': len(repeated_review),
        'same_title_multiple_path_candidates': len(title_candidates), 'repeated_suno_id_groups': len(repeated_ids),
        'same_title_groups_not_fully_confirmed_by_file_hash': len(unresolved_titles),
        'identical_file_groups_with_queue_copy_and_existing_decision': len(repeat_files),
        'audio_root_available': available, 'audio_files_scanned': len(files),
        'files_sampled': sampled, 'files_fully_hashed': full_hashes,
        'byte_identical_file_groups': len(confirmed), 'files_in_identical_groups': sum(len(g['paths']) for g in confirmed),
        'redundant_copy_bytes': sum(g['bytes_per_file'] * (len(g['paths']) - 1) for g in confirmed),
        'unlinked_audio_files': sum(path_key(p) not in paths for p in files), 'scan_errors': len(errors),
    }
    report = {'generated_at_utc': datetime.now(timezone.utc).isoformat(), 'summary': summary,
              'shared_path_groups': shared, 'byte_identical_file_groups': confirmed,
              'same_title_candidates_not_proven_duplicates': title_candidates,
              'same_title_groups_requiring_further_comparison': unresolved_titles,
              'queue_repeat_shared_path_groups': repeated_review,
              'queue_repeat_identical_file_groups': repeat_files,
              'repeated_suno_id_groups': repeated_ids, 'errors': errors,
              'notes': ['Database opened read-only. No database rows, audio, or sidecars were changed.',
                        'Shared-path duplicate counts use playable, non-blocked records. Retained blocked provenance paths are counted separately.',
                        'Shared paths prove shared links, not which metadata record should survive.',
                        'Only full SHA-256 matches are reported as byte-identical files.',
                        'Different encodings, edited headers, and perceptually identical recordings are not ruled out.',
                        'Title matches alone are candidates, never proof of duplicate recordings.']}
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / 'duplicates.json').write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding='utf-8')
    lines = ['# Iris duplicate audit', '', f"Generated (UTC): {report['generated_at_utc']}", '',
             'Read-only audit. No song decisions, metadata, files, or links were changed.', '',
             '## Counts', '', '| Measure | Count |', '| --- | ---: |']
    lines += [f'| {key.replace("_", " ")} | {value} |' for key, value in summary.items()]
    lines += ['', '## Priority review: recordings already decided but still queued', '',
              '| Evidence | Song | IDs and saved decisions |', '| --- | --- | --- |']
    for kind, groups in [('Same audio path', repeated_review), ('Identical audio bytes', [g['linked_records'] for g in repeat_files])]:
        for group in groups:
            records = group['records']
            title = records[0]['title'].replace('|', '\\|')
            lines.append(f'| {kind} | {title} | ' + ', '.join(f"{r['id']}: {r['decision']}" for r in records) + ' |')
    same_fields = ', '.join(g['records'][0]['title'] for g in shared if not g['conflicting_fields'])
    unresolved_names = ', '.join(g['records'][0]['title'] for g in unresolved_titles)
    conflicts = ', '.join(g['records'][0]['title'] for g in shared if g['decision_conflict'])
    lines += ['', '## Recommended review order', '',
              f'1. Resolve the {len(repeated_review) + len(repeat_files)} repeat-review groups above first. Preserve Fire flags and Release Tracker information while reviewing conflicting import metadata.',
              f'2. Resolve shared-path decision conflicts explicitly: {conflicts or "none"}. Keep the conflicting decisions visible until resolved.',
              f'3. Review shared-path groups with no differences in the compared content/decision fields: {same_fields or "none"}. Dates, provenance, related tables and undo references still need preservation.',
              '4. Review the other shared-path groups and exact-file pairs for metadata, artist, version, and Release Tracker differences. Hash-identical audio with different lyrics or Suno IDs needs a link/provenance review.',
              f'5. Compare remaining same-title groups individually: {unresolved_names or "none"}. Different recordings with the same title should remain separate.',
              '', 'These evidence categories overlap. Counts must not be added as if they were separate songs.']
    lines += ['', '## Playable records sharing one audio path', '',
              '| Song | Records | IDs and saved decisions | Conflicting fields |', '| --- | ---: | --- | --- |']
    def cell(value):
        return str(value).replace('|', '\\|').replace('\n', ' ')
    for group in shared:
        records = group['records']
        lines.append(f"| {cell(records[0]['title'])} | {len(records)} | " +
                     ', '.join(f"{r['id']}: {r['decision']}" for r in records) +
                     f" | {cell(', '.join(group['conflicting_fields']))} |")
    lines += ['', '## Exact duplicate files', '', 'Full SHA-256 comparison; includes archived/copyright folders.', '']
    for index, group in enumerate(confirmed, 1):
        lines += [f"### Group {index} ({group['bytes_per_file']:,} bytes per file)", '',
                  f"SHA-256: `{group['sha256']}`", '']
        lines += [f'- `{path}`' for path in group['paths']]
        records = group['linked_records']['records']
        lines += ['', 'Linked records: ' + ', '.join(f"{r['id']} ({r['decision']})" for r in records), '']
    lines += ['## Same-title candidates', '',
              'Different paths with matching normalized titles. These can be legitimate versions; no merge recommendation is implied.', '',
              '| Title | IDs | Distinct paths |', '| --- | --- | ---: |']
    for group in title_candidates:
        records = group['records']
        lines.append(f"| {cell(records[0]['title'])} | {', '.join(str(r['id']) for r in records)} | " +
                     str(len({path_key(r['audio_file_path']) for r in records if r['audio_file_path']})) + ' |')
    lines += ['', '## Repeated Suno source IDs', '',
              'Source metadata evidence, not independent audio proof. Some groups include records with no audio link.', '',
              '| Title | Source ID | Record IDs |', '| --- | --- | --- |']
    for group in repeated_ids:
        records = group['records']
        lines.append(f"| {cell(records[0]['title'])} | {cell(records[0]['suno_id'])} | " +
                     ', '.join(str(row['id']) for row in records) + ' |')
    lines += ['', '## Limits and next steps', ''] + ['- ' + note for note in report['notes']]
    lines += ['- Resolve conflicting metadata and preserve release links, flags, and undo history before consolidating records.',
              '- Decide how reviewed and archived copies should be handled before removing any physical file.',
              '- Detailed paths, metadata fingerprints, and record IDs are in duplicates.json.']
    if errors:
        lines += ['', '## Errors', ''] + ['- ' + error for error in errors]
    (args.output / 'duplicates.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(json.dumps(summary, indent=2))
    print('Reports: ' + str(args.output.resolve()), flush=True)


if __name__ == '__main__':
    main()
