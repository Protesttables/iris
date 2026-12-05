"""Synthetic file rehearsal of the reviewed remainder, including failure recovery."""
import argparse
from contextlib import closing, redirect_stdout
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import cleanup_remaining_duplicates as cleanup
tx = cleanup.tx


class RemainingCleanupTests(unittest.TestCase):
    def setUp(self):
        self.workspace = Path(__file__).resolve().parents[1]
        self.temp_root = self.workspace / '.iris-test-tmp' / 'remaining-cleanup'
        self.temp_root.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=self.temp_root)
        self.base = Path(self.temp.name)
        self.root = self.base / 'library'
        self.root.mkdir()
        self.database, self.studio = self.base / 'library.sqlite', self.base / 'studio.sqlite'
        original = self.workspace / 'reports' / 'duplicate-cleanup-2026-10-27-safe-remainder-v2' / 'library-before.sqlite'
        if not original.exists():
            original = self.workspace / 'library_clean.db'
        for source_path, target_path in [(original, self.database), (self.workspace / 'studio.db', self.studio)]:
            with tx.connect(source_path, True) as source, closing(sqlite3.connect(target_path)) as target:
                source.backup(target)
        audit = json.loads((self.workspace / 'reports' / 'duplicate-audit-2026-10-27-remaining' / 'duplicates.json').read_text(encoding='utf-8'))
        old_root = Path(r'X:\Suno Collection\Suno Song Library - All Music and Lyrics')
        paths = {}
        with tx.connect(self.database) as conn:
            for row in tx.all_rows(conn).values():
                if row['audio_file_path']:
                    source = Path(row['audio_file_path'])
                    target = self.root / source.relative_to(old_root)
                    paths[tx.key(source)] = target
                    conn.execute('UPDATE songs SET audio_file_path=? WHERE id=?', [str(target), row['id']])
            conn.commit()
            rows = tx.all_rows(conn)
        for keeper in cleanup.SAFE_GROUPS:
            target = Path(rows[keeper]['audio_file_path'])
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(('Same recording ' + str(keeper)).encode() * 128)
        # Keep only file pairs with one owner; no test accesses a real X: file.
        orphan_groups = []
        for group in audit['byte_identical_file_groups']:
            if len(group['linked_records']['records']) != 1:
                continue
            owner = group['linked_records']['records'][0]['id']
            data = ('File-only copy ' + str(owner)).encode() * 128
            new_paths = []
            for old_path in group['paths']:
                target = self.root / Path(old_path).relative_to(old_root)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                new_paths.append(str(target))
            group['paths'] = new_paths
            group['sha256'] = tx.sha(new_paths[0])
            orphan_groups.append(group)
        audit['byte_identical_file_groups'] = orphan_groups
        audit['same_title_groups_requiring_further_comparison'] = []
        self.audit = self.base / 'audit.json'
        tx.write(self.audit, audit)
        self.out = self.base / 'recovery'
        args = argparse.Namespace(database=self.database, studio=self.studio, audio_root=self.root,
                                  audit=self.audit, quarantine=self.base / 'quarantine', output=self.out)
        with redirect_stdout(io.StringIO()):
            cleanup.prepare(args)
        self.plan_path = self.out / 'plan.json'
        self.plan = json.loads(self.plan_path.read_text(encoding='utf-8'))
        with tx.connect(self.database, True) as conn:
            self.before, self.tables = tx.all_rows(conn), tx.other_tables(conn)
        self.files = {str(path): tx.sha(path) for path in self.root.rglob('*') if path.is_file()}
        self.studio_hash = tx.sha(self.studio)

    def tearDown(self):
        self.assertTrue(tx.inside(self.base.resolve(), self.temp_root.resolve()))
        self.temp.cleanup()

    def test_success_preserves_archive_flags_release_and_clip_projects(self):
        with redirect_stdout(io.StringIO()):
            tx.apply(self.plan_path)
        with tx.connect(self.database, True) as conn:
            after = tx.all_rows(conn)
            tx.verify_rows(after, self.plan)
            self.assertEqual(tx.other_tables(conn), self.tables)
        self.assertEqual(sum(map(len, self.plan['groups'].values())), 18)
        self.assertEqual(len(self.plan['moves']), 11)
        self.assertEqual(after[3160], self.before[3160], 'release/clip canonical is wholly unchanged')
        self.assertEqual(tx.sha(self.studio), self.studio_hash)
        for song_id in self.plan['preserve_retired_archived_paths']:
            self.assertEqual(after[song_id]['audio_file_path'], self.before[song_id]['audio_file_path'])
            self.assertEqual(after[song_id]['is_archived'], 1)
            self.assertEqual(after[song_id]['audio_file_present'], 0)
        for keeper, duplicates in self.plan['groups'].items():
            for song_id in [int(keeper), *duplicates]:
                for field in tx.DECISION_FIELDS + tx.RELEASE_FIELDS:
                    self.assertEqual(after[song_id][field], self.before[song_id][field])

    def test_mid_move_failure_restores_every_file_and_row(self):
        rename, calls = tx.os.rename, 0

        def fail_once(source, target):
            nonlocal calls
            calls += 1
            if calls == 5:
                raise PermissionError('Simulated file lock')
            return rename(source, target)

        with patch.object(tx.os, 'rename', fail_once):
            with self.assertRaisesRegex(PermissionError, 'Simulated file lock'):
                tx.apply(self.plan_path)
        with tx.connect(self.database, True) as conn:
            self.assertEqual(tx.all_rows(conn), self.before)
        self.assertEqual(tx.sha(self.studio), self.studio_hash)
        for path, expected in self.files.items():
            self.assertEqual(tx.sha(path), expected)
        self.assertTrue(all(not Path(move['target']).exists() for move in self.plan['moves']))

    def test_new_song_link_to_extra_file_aborts_before_moves(self):
        with tx.connect(self.database) as conn:
            conn.execute('INSERT INTO songs(title,audio_file_path,audio_file_present) VALUES (?,?,1)',
                         ['New link', self.plan['moves'][0]['source']])
            conn.commit()
        with self.assertRaisesRegex(RuntimeError, 'gained a song link'):
            tx.apply(self.plan_path)
        for path, expected in self.files.items():
            self.assertEqual(tx.sha(path), expected)

    def test_conflicting_archive_or_release_is_not_safe(self):
        keeper, duplicate = self.before[2419].copy(), self.before[2420].copy()
        duplicate['is_archived'] = 1
        with self.assertRaisesRegex(RuntimeError, 'Archive decision conflict'):
            cleanup.compatible(keeper, duplicate)
        duplicate['is_archived'] = 0
        duplicate['release_date'] = '2027-01-01'
        with self.assertRaisesRegex(RuntimeError, 'Release/artwork conflict'):
            cleanup.compatible(keeper, duplicate)


if __name__ == '__main__':
    unittest.main()
