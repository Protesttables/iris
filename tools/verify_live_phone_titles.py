"""Verify the sync route with a throwaway Iris DB and two already-approved phone titles."""
import base64
import json
from pathlib import Path
import shlex
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, write_wav

root = Path(__file__).resolve().parents[1]
audit = root / 'exports/duplicate_audit_20261024'
approved = json.loads((audit / 'phone_approved_names_result.json').read_text())
env = IrisEnv()
m = env.app_module
serial = m.phone_status()['serial']
read = m.read_phone_favorites
before = read(serial)
held_names = [name for name in before['files'] if any(part in name for part in
              ['Play That Game', 'Smile for the Camera', 'Earn The View'])]
folder = m.phone_tree_to_path(before['root'])

def hashes():
    values = {}
    for name in held_names:
        code, out, err = m.run_adb(['-s', serial, 'shell', 'sha256sum ' + shlex.quote(folder + '/' + name)])
        if code:
            raise RuntimeError(err)
        values[name] = out.split()[0]
    return values

protected = hashes()
for job in approved[:2]:
    name = job['phone_path'].rsplit('/', 1)[1]
    src = write_wav(env.library / (Path(name).stem + '.wav'))
    sid = env.add_song('previous cached title', audio_file_name=src.name, audio_file_path=str(src), audio_file_present=1)
    response = env.client.patch(f'/api/songs/{sid}', json={'title': job['title']})
    assert response.status_code == 200, response.json
    # Only the approved target is visible to this isolated test. No favorites/trash imports.
    m.read_phone_favorites = lambda _serial, name=name: {**before, 'files': [name], 'favorites': [], 'trash': []}
    response = env.client.post('/api/phone_sync')
    assert response.status_code == 200, response.json
    assert response.json['titles_updated'] == [{'title': job['title']}], response.json
    assert not response.json['title_update_errors'], response.json
    print('Verified Sync now end to end: ' + job['title'], flush=True)

# Refresh the remaining cached names from the title tags already verified in the previous sync.
for job in approved[2:]:
    name = job['phone_path'].rsplit('/', 1)[1]
    encoded = base64.b64encode(json.dumps({'name': name, 'title': job['title']}).encode()).decode()
    code, out, err = m.run_adb(['-s', serial, 'shell', 'content call --uri content://com.prote.localmusic.sync '
                              '--method refresh_title --arg ' + shlex.quote(encoded)])
    assert code == 0 and 'updated=1' in out, (name, out, err)
after = read(serial)
assert before['favorites'] != []
assert sorted(x['uri'] for x in after['favorites']) == sorted(x['uri'] for x in before['favorites'])
assert sorted(x['uri'] for x in after['trash']) == sorted(x['uri'] for x in before['trash'])
assert sorted(after['files']) == sorted(before['files'])
assert hashes() == protected
result = {'end_to_end_sync_titles': 2, 'phone_cached_titles_refreshed': len(approved),
          'favorites_preserved': len(after['favorites']), 'held_files_unchanged': len(protected),
          'filename_inventory_unchanged': True}
(audit / 'automatic_title_sync_verification.json').write_text(json.dumps(result, indent=2))
print(json.dumps(result), flush=True)
env.close()
