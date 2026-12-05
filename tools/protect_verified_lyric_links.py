"""Persist the six user-confirmed negative matches without altering their metadata."""
from pathlib import Path
import json
import sqlite3

root = Path(__file__).resolve().parents[1]
folder = root / 'backups/verified_lyric_links_20261025'
folder.mkdir(parents=True, exist_ok=True)
backup_path = folder / 'library_before_audio_link_guards.db'
if backup_path.exists():
    raise SystemExit('Backup already exists; inspect the saved result before repeating.')
db = sqlite3.connect(root / 'library_clean.db')
db.row_factory = sqlite3.Row
pairs = {555: 554, 2903: 3016, 2973: 3128, 1374: 1372, 2004: 2003, 2265: 2262}
before = {r['id']: dict(r) for r in db.execute('SELECT * FROM songs')}
for loser, winner in pairs.items():
    row, good = before[loser], before[winner]
    assert not row['audio_file_present'] and not row['audio_file_path'] and not row['audio_file_name'], loser
    assert f'verified as #{winner}' in (row['reason'] or ''), loser
    assert good['audio_file_present'] and Path(good['audio_file_path']).is_file(), winner
copy = sqlite3.connect(backup_path)
db.backup(copy)
copy.close()
try:
    db.execute('BEGIN IMMEDIATE')
    for sid in pairs:
        assert dict(db.execute('SELECT * FROM songs WHERE id=?', [sid]).fetchone()) == before[sid]
    if 'audio_link_blocked' not in before[next(iter(before))]:
        db.execute('ALTER TABLE songs ADD COLUMN audio_link_blocked INTEGER NOT NULL DEFAULT 0')
    for sid in pairs:
        db.execute('UPDATE songs SET audio_link_blocked=1 WHERE id=?', [sid])
    after = {r['id']: dict(r) for r in db.execute('SELECT * FROM songs')}
    assert before.keys() == after.keys()
    for sid, old in before.items():
        new = after[sid]
        assert {k: v for k, v in new.items() if k != 'audio_link_blocked'} == {k: v for k, v in old.items() if k != 'audio_link_blocked'}, sid
        assert new['audio_link_blocked'] == (1 if sid in pairs else old.get('audio_link_blocked', 0)), sid
    db.commit()
except Exception:
    db.rollback()
    raise
result = {'protected_records': list(pairs), 'verified_winning_records': list(pairs.values()),
          'all_other_song_fields_preserved': True, 'backup': str(backup_path)}
(folder / 'result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result, indent=2))
db.close()
