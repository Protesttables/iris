"""Version desktop song info and source audio against the phone's saved identities."""
import base64
import hashlib
import json
import os
import re
import shlex


def source_revision(path):
    stat = os.stat(path)
    return f'{stat.st_size}:{stat.st_mtime_ns}'


def song_revision(song):
    content = [song['id'], song['title'], song['artist'] or 'Unassigned', song['lyrics'] or '']
    return hashlib.sha256(json.dumps(content, ensure_ascii=False).encode('utf-8')).hexdigest()


def collect_changes(db, payload, wanted, key, copied=None):
    """Only exact, unique recording matches can receive updates."""
    copied = copied or {}
    lyrics = {row['id']: row['lyrics'] for row in db.execute('SELECT id, lyrics FROM songs')}
    desktop, phone, by_id = {}, {}, {}
    for song in wanted:
        identity = key(os.path.basename(song['path'].replace('\\', '/')))
        desktop.setdefault(identity, []).append(song)
    for recording in payload.get('recordings') or []:
        phone.setdefault(key(recording['name']), []).append(recording)
        if recording.get('desktopId'):
            by_id.setdefault(recording['desktopId'], []).append(recording)
    metadata, audio, errors = [], [], []
    for identity, songs in desktop.items():
        matches = by_id.get(songs[0]['id']) or phone.get(identity, [])
        if not matches:
            continue
        song = {**songs[0], 'lyrics': lyrics.get(songs[0]['id']) or ''}
        if len(songs) != 1 or len(matches) != 1:
            errors.append({'title': song['title'], 'error': 'Ambiguous recording; changes held for review'})
            continue
        recording = matches[0]
        if recording.get('desktopId') not in (None, 0, song['id']):
            errors.append({'title': song['title'], 'error': 'Phone recording belongs to another desktop song'})
            continue
        try:
            revision = source_revision(song['path'])
        except OSError as exc:
            errors.append({'title': song['title'], 'error': str(exc)})
            continue
        prior = recording.get('audioRevision') or ''
        acknowledged = copied.get(song['id']) == revision
        modified = recording.get('modifiedAt') or 0
        # The first connection adopts existing older copies. A newer desktop file
        # is a replacement candidate even when it predates this tracking system.
        changed = prior != revision if prior else modified > 0 and int(revision.split(':')[1]) // 1_000_000 > modified + 2000
        if song['id'] in copied:
            changed = not acknowledged
        if changed and not acknowledged:
            if not recording['name'].lower().endswith(('.flac', '.wav')):
                errors.append({'title': song['title'], 'error': 'Audio replacement needs a matching WAV or FLAC phone copy'})
            else:
                audio.append({**song, 'source_revision': revision, 'phone_name': recording['name']})
        audio_revision = revision if acknowledged or not changed else prior or 'pending:' + revision
        if recording.get('revision') == song_revision(song) and prior == audio_revision:
            continue
        metadata.append({
            'uri': recording['uri'], 'name': recording['name'], 'desktopId': song['id'],
            'title': song['title'], 'artist': song['artist'] or 'Unassigned', 'lyrics': song['lyrics'],
            'revision': song_revision(song), 'audioRevision': audio_revision,
        })
    return metadata, audio, errors


def sync_changes(db, payload, wanted, serial, key, run_adb, copied=None):
    result = {'song_sync_supported': bool(payload.get('song_sync')), 'songs_updated': 0,
              'song_update_errors': [], 'audio_changes': []}
    if not result['song_sync_supported']:
        return result
    jobs, audio, result['song_update_errors'] = collect_changes(db, payload, wanted, key, copied)
    result['audio_changes'] = audio
    batches, batch = [], []
    for job in jobs:
        size = len(json.dumps(job, ensure_ascii=False).encode('utf-8'))
        if size > 15000:
            result['song_update_errors'].append({'title': job['title'], 'error': 'Song info is too large for USB sync'})
            continue
        if batch and len(json.dumps(batch, ensure_ascii=False).encode('utf-8')) + size > 15000:
            batches.append(batch)
            batch = []
        batch.append(job)
    if batch:
        batches.append(batch)
    for batch in batches:
        encoded = base64.b64encode(json.dumps({'root': payload.get('root'), 'songs': batch},
                                            ensure_ascii=False).encode('utf-8')).decode('ascii')
        try:
            code, out, err = run_adb(['-s', serial, 'shell',
                'content call --uri content://com.prote.localmusic.sync --method sync_songs --arg ' + shlex.quote(encoded)],
                timeout=60)
            if code or 'error=' in (out or '') or not re.search(r'updated=' + str(len(batch)) + r'\b', out or ''):
                raise RuntimeError((err or out or 'Phone did not confirm the update').strip()[-250:])
            result['songs_updated'] += len(batch)
        except Exception as exc:
            result['song_update_errors'].extend({'title': job['title'], 'error': str(exc)} for job in batch)
    return result
