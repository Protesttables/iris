"""Add Iris Fire recordings to Android favorites without removing phone choices."""
import base64
import json
import os
import re
import shlex


def favorite_jobs(rows, payload, key):
    by_key, phone = {}, {}
    by_id = {row['id']: row for row in rows if 'id' in row.keys()}
    for row in rows:
        name = os.path.basename(row['audio_file_path'].replace('\\', '/'))
        by_key.setdefault(key(name), []).append(row)
    for track in payload.get('recordings') or []:
        if isinstance(track, dict) and isinstance(track.get('name'), str) and isinstance(track.get('uri'), str):
            phone.setdefault(key(track['name']), []).append(track)
    favorites = {item.get('uri') for item in payload.get('favorites') or [] if isinstance(item, dict)}
    trash = {item.get('uri') for item in payload.get('trash') or [] if isinstance(item, dict)}
    jobs, held = [], []
    clean = lambda identity: re.sub(r'\s*⚠\ufe0f?\s*$', '', identity)
    for identity, matches in phone.items():
        linked = by_id.get(matches[0].get('desktopId')) if len(matches) == 1 else None
        candidates = [linked] if linked else by_key.get(identity)
        if candidates is None:
            alternatives = [k for k in by_key if clean(k) == clean(identity)]
            if len(alternatives) == 1 and len([k for k in phone if clean(k) == clean(identity)]) == 1:
                candidates = by_key[alternatives[0]]
            elif any(r['is_standout'] for k in alternatives for r in by_key[k]):
                held.append({'title': matches[0]['name'], 'error': 'Ambiguous warning-marker match; phone favorite unchanged'})
                continue
        if not candidates or not any(row['is_standout'] for row in candidates):
            continue
        paths = {row['audio_file_path'].replace('\\', '/').casefold() for row in candidates}
        if len(matches) != 1 or len(paths) != 1:
            held.append({'title': candidates[0]['title'], 'error': 'Ambiguous recording; phone favorite unchanged'})
            continue
        track = matches[0]
        if track['uri'] in trash:
            held.append({'title': candidates[0]['title'], 'error': 'In phone trash; not restored or favorited automatically'})
        elif track['uri'] not in favorites:
            jobs.append({'uri': track['uri'], 'name': track['name']})
    return jobs, held


def sync_favorites(db, payload, serial, key, run_adb):
    result = {'phone_favorites_supported': bool(payload.get('favorite_sync')),
              'phone_favorites_added': 0, 'favorite_sync_errors': []}
    if not result['phone_favorites_supported']:
        return result
    if not isinstance(payload.get('recordings'), list):
        result['favorite_sync_errors'].append({'title': 'Phone recordings', 'error': 'Phone did not supply recording identities; favorites unchanged'})
        return result
    rows = db.execute("SELECT id,title,audio_file_path,is_standout FROM songs "
                      "WHERE COALESCE(is_archived,0)=0 AND audio_file_present=1 "
                      "AND COALESCE(audio_link_blocked,0)=0 AND COALESCE(audio_file_path,'')<>''").fetchall()
    jobs, result['favorite_sync_errors'] = favorite_jobs(rows, payload, key)
    for start in range(0, len(jobs), 75):
        batch = jobs[start:start + 75]
        encoded = base64.b64encode(json.dumps(batch).encode()).decode()
        try:
            code, out, err = run_adb(['-s', serial, 'shell',
                'content call --uri content://com.prote.localmusic.sync --method sync_favorites --arg ' + shlex.quote(encoded)], timeout=60)
            matched = re.search(r'matched=(\d+)', out or '')
            updated = re.search(r'updated=(\d+)', out or '')
            if code or 'error=' in (out or '') or not matched or int(matched[1]) != len(batch) or not updated or not 0 <= int(updated[1]) <= len(batch):
                raise RuntimeError((err or out or 'Phone did not confirm favorite updates').strip()[-200:])
            result['phone_favorites_added'] += int(updated[1])
        except Exception as exc:
            result['favorite_sync_errors'].append({'title': 'Iris Fire favorites', 'error': str(exc)})
            break  # The next sync re-exports favorites and retries only missing ones.
    return result
