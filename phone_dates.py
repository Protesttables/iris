"""Use desktop catalog dates for uniquely identified phone recordings."""
import base64
from datetime import datetime, timezone
import json
import os
import re
import shlex


def epoch_millis(value):
    try:
        parsed = datetime.fromisoformat((value or '').strip().replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)  # SQLite CURRENT_TIMESTAMP
        stamp = int(parsed.timestamp() * 1000)
        return stamp if stamp > 0 else None
    except (ValueError, TypeError, OverflowError, OSError):
        return None


def date_jobs(rows, names, existing_dates, key):
    by_key = {}
    for row in rows:
        name = os.path.basename(row['audio_file_path'].replace('\\', '/'))
        by_key.setdefault(key(name), []).append(row)
    phone = {}
    for name in names:
        if isinstance(name, str):
            phone.setdefault(key(name), []).append(name)
    jobs, held = [], []
    def without_warning(identity):
        return re.sub(r'\s*⚠\ufe0f?\s*$', '', identity)

    for identity, matches in phone.items():
        candidates = by_key.get(identity)
        if candidates is None:
            # A resolved metadata warning can remove ⚠ from the PC filename.
            # Only bridge that marker change when there is exactly one recording on both sides.
            legacy = without_warning(identity)
            alternatives = [k for k in by_key if without_warning(k) == legacy]
            phone_alternatives = [k for k in phone if without_warning(k) == legacy]
            if len(alternatives) != 1 or len(phone_alternatives) != 1:
                if alternatives:
                    held.append({'title': matches[0], 'error': 'Ambiguous warning-marker match; phone date unchanged'})
                continue
            candidates = by_key[alternatives[0]]
        if not candidates:
            continue
        paths = {r['audio_file_path'].replace('\\', '/').casefold() for r in candidates}
        if len(matches) != 1 or len(paths) != 1:
            held.append({'title': candidates[0]['title'], 'error': 'Ambiguous recording; phone date unchanged'})
            continue
        # A later relink must not make an already-existing desktop recording look new.
        first_seen = [v for r in candidates if (v := epoch_millis(r['first_seen_at'])) is not None]
        created = [v for r in candidates if (v := epoch_millis(r['created_at'])) is not None]
        dates = first_seen + created
        if not dates:
            continue
        when, name = min(dates), matches[0]
        if existing_dates.get(name) != when:
            jobs.append({'name': name, 'addedAt': when})
    return jobs, held


def sync_dates(db, payload, serial, key, run_adb):
    result = {'dates_updated': 0, 'date_sync_errors': []}
    if not payload.get('date_sync'):
        return result
    rows = db.execute("SELECT title,audio_file_path,first_seen_at,created_at FROM songs "
                      "WHERE COALESCE(audio_file_path,'')<>''").fetchall()
    jobs, held = date_jobs(rows, payload.get('files') or [], payload.get('added_dates') or {}, key)
    result['date_sync_errors'] = held
    for start in range(0, len(jobs), 75):
        batch = jobs[start:start + 75]
        encoded = base64.b64encode(json.dumps(batch).encode()).decode()
        try:
            code, out, err = run_adb(['-s', serial, 'shell',
                'content call --uri content://com.prote.localmusic.sync --method sync_dates --arg ' + shlex.quote(encoded)], timeout=60)
            count = re.search(r'updated=(\d+)', out or '')
            if code or 'error=' in (out or '') or not count or int(count[1]) != len(batch):
                raise RuntimeError((err or out or 'Phone did not confirm the date update').strip()[-200:])
            result['dates_updated'] += int(count[1])
        except Exception as exc:
            result['date_sync_errors'].append({'title': 'Desktop library dates', 'error': str(exc)})
            break  # A later sync retries only dates still different.
    return result
