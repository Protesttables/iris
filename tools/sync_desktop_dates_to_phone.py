"""Sync desktop dates only, keeping a phone snapshot and opening Iris read-only."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
sys.path.insert(0, str(root / 'exports/duplicate_audit_20261024'))
from phone_dates import sync_dates, date_jobs
from apply_approved_names import phone_key

adb = root.parent / 'private_music_player/.toolchain/android-sdk/platform-tools/adb.exe'

def run(args, timeout=60):
    result = subprocess.run([str(adb), *args], capture_output=True, timeout=timeout,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    return result.returncode, result.stdout.decode('utf-8', 'replace'), result.stderr.decode('utf-8', 'replace')

code, out, err = run(['devices'])
devices = [line.split()[0] for line in out.splitlines()[1:] if '\tdevice' in line]
if len(devices) != 1:
    raise SystemExit('No single authorized phone detected; no dates changed.')
serial = devices[0]

def payload():
    code, out, err = run(['-s', serial, 'exec-out', 'content', 'query', '--uri', 'content://com.prote.localmusic.sync/favorites'])
    if code or 'json=' not in out:
        raise RuntimeError(err or out)
    return json.loads(out[out.index('json=') + 5:].strip())

before = payload()
if not before.get('date_sync'):
    raise SystemExit('Install Iris phone 0.2.22 first; no dates changed.')
folder = root / 'exports/phone_desktop_dates_20261025'
folder.mkdir(exist_ok=True)
backup = folder / 'phone_before_desktop_dates.json'
if not backup.exists():
    backup.write_text(json.dumps(before, ensure_ascii=False), encoding='utf-8')
db = sqlite3.connect((root / 'library_clean.db').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
result = sync_dates(db, before, serial, phone_key, run)
after = payload()
for field in ('favorites', 'trash'):
    assert sorted(x['uri'] for x in before[field]) == sorted(x['uri'] for x in after[field]), field
assert sorted(before['files']) == sorted(after['files'])
rows = db.execute("SELECT title,audio_file_path,first_seen_at,created_at FROM songs WHERE COALESCE(audio_file_path,'')<>''").fetchall()
remaining, held = date_jobs(rows, after['files'], after.get('added_dates') or {}, phone_key)
result.update(remaining_date_updates=len(remaining), favorites_preserved=len(after['favorites']),
              phone_song_inventory_preserved=len(after['files']))
(folder / 'result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result, indent=2))
db.close()
