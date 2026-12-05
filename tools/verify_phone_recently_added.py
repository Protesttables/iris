"""Check installed phone database migration without importing any PC decisions."""
import base64
import json
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
audit = root / 'exports/duplicate_audit_20261024'
adb = root.parent / 'private_music_player/.toolchain/android-sdk/platform-tools/adb.exe'

def run(*args):
    result = subprocess.run([str(adb), *args], capture_output=True, timeout=60,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors='replace'))
    return result.stdout.decode('utf-8')

devices = [line.split()[0] for line in run('devices').splitlines()[1:] if '\tdevice' in line]
assert len(devices) == 1, 'Connect exactly one authorized phone.'
serial = devices[0]

def payload():
    raw = run('-s', serial, 'exec-out', 'content', 'query', '--uri', 'content://com.prote.localmusic.sync/favorites')
    return json.loads(raw[raw.index('json=') + 5:].strip())

before_path = audit / 'phone_recently_added_before.json'
if '--before' in sys.argv:
    before_path.write_text(json.dumps(payload(), ensure_ascii=False), encoding='utf-8')
    print('Saved phone library/favorites snapshot before update.')
else:
    before = json.loads(before_path.read_text(encoding='utf-8'))
    # A refresh of an already-approved, unchanged title opens Room and validates its migration.
    song = json.loads((audit / 'phone_approved_names_result.json').read_text())[0]
    argument = base64.b64encode(json.dumps({'name': song['phone_path'].rsplit('/', 1)[1], 'title': song['title']}).encode()).decode()
    out = run('-s', serial, 'shell', 'content', 'call', '--uri', 'content://com.prote.localmusic.sync',
              '--method', 'refresh_title', '--arg', argument)
    assert 'updated=1' in out, out
    after = payload()
    assert sorted(after['files']) == sorted(before['files'])
    for field in ('favorites', 'trash'):
        assert sorted(x['uri'] for x in before[field]) == sorted(x['uri'] for x in after[field])
    result = {'room_migration_opened_successfully': True, 'songs_preserved': len(after['files']),
              'favorites_preserved': len(after['favorites']), 'trash_decisions_preserved': len(after['trash'])}
    (audit / 'phone_recently_added_verification.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result))
