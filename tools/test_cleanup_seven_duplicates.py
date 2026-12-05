"""Exercise scoped cleanup and rename rollback using synthetic files and a database copy."""
import argparse
import contextlib
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import cleanup_seven_duplicates as cleanup


class CleanupTests(unittest.TestCase):
    def setUp(self):
        self.temp_root = Path(__file__).resolve().parents[1] / '.iris-test-tmp' / 'duplicate-cleanup'
        self.temp_root.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='iris-dedupe-test-', dir=self.temp_root)
        self.base = Path(self.temp.name)
        self.root = self.base / 'audio'
        self.root.mkdir()
        self.database = self.base / 'library.sqlite'
        live = Path(__file__).resolve().parents[1] / 'library_clean.db'
        recovery = live.parent / 'reports' / 'duplicate-cleanup-2026-10-27-seven-v2' / 'library-before.sqlite'
        if recovery.exists():
            live = recovery
        with cleanup.connect(live, True) as source, contextlib.closing(sqlite3.connect(self.database)) as target:
            source.backup(target)
        with cleanup.connect(self.database) as conn:
            rows = cleanup.all_rows(conn)
            for keeper, duplicates in cleanup.GROUPS.items():
                payload = ('Synthetic recording ' + str(keeper)).encode() * 1024
                for song_id in [keeper, *duplicates]:
                    path = self.root / ('Archive' if rows[song_id]['is_archived'] else 'Review Queue') / Path(rows[song_id]['audio_file_path']).name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(payload)
                    conn.execute('UPDATE songs SET audio_file_path=? WHERE id=?', [str(path), song_id])
            conn.commit()
            self.before = cleanup.all_rows(conn)
            self.tables = cleanup.other_tables(conn)
        self.original_files = {str(p): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        args = argparse.Namespace(output=self.base / 'recovery', audio_root=self.root,
                                  quarantine=self.base / 'quarantine', database=self.database)
        with contextlib.redirect_stdout(io.StringIO()):
            cleanup.prepare(args)
        self.plan_path = args.output / 'plan.json'
        self.plan = json.loads(self.plan_path.read_text(encoding='utf-8'))

    def tearDown(self):
        self.assertTrue(cleanup.inside(self.base.resolve(), self.temp_root.resolve()))
        self.temp.cleanup()

    def test_success_preserves_every_decision_release_and_history(self):
        with contextlib.redirect_stdout(io.StringIO()):
            cleanup.apply(self.plan_path)
        with cleanup.connect(self.database, True) as conn:
            rows = cleanup.all_rows(conn)
            cleanup.verify_rows(rows, self.plan)
            self.assertEqual(cleanup.other_tables(conn), self.tables)
            self.assertEqual(len(rows), len(self.before))
        self.assertEqual(rows[5415]['assigned_artist'], 'Stillwater Pace')
        self.assertEqual(rows[5415]['lyrics'], self.before[5455]['lyrics'])
        self.assertEqual(rows[2883]['google_drive_promo_link'], self.before[2883]['google_drive_promo_link'])
        for move in self.plan['moves']:
            self.assertFalse(Path(move['source']).exists())
            self.assertEqual(Path(move['target']).read_bytes(), self.original_files[move['source']])
        with cleanup.connect(self.base / 'recovery' / 'library-before.sqlite', True) as backup:
            self.assertEqual(cleanup.all_rows(backup), self.before)
        with self.assertRaisesRegex(RuntimeError, 'already been executed'):
            cleanup.apply(self.plan_path)

    def test_rename_failure_rolls_back_files_and_database(self):
        rename = cleanup.os.rename
        calls = 0

        def fail_once(source, target):
            nonlocal calls
            calls += 1
            if calls == 4:
                raise PermissionError('Simulated media lock')
            return rename(source, target)

        with patch.object(cleanup.os, 'rename', fail_once):
            with self.assertRaisesRegex(PermissionError, 'Simulated media lock'):
                cleanup.apply(self.plan_path)
        with cleanup.connect(self.database, True) as conn:
            self.assertEqual(cleanup.all_rows(conn), self.before)
            self.assertEqual(cleanup.other_tables(conn), self.tables)
        for path, payload in self.original_files.items():
            self.assertEqual(Path(path).read_bytes(), payload)
        for move in self.plan['moves']:
            self.assertFalse(Path(move['target']).exists())
        journal = json.loads((self.base / 'recovery' / 'execution.json').read_text())
        self.assertEqual(journal['status'], 'rolled_back')

    def test_concurrent_decision_aborts_before_any_file_moves(self):
        with cleanup.connect(self.database) as conn:
            conn.execute("UPDATE songs SET review_status='hold' WHERE id=3301")
            conn.commit()
        with self.assertRaisesRegex(RuntimeError, 'Song changed since preparation'):
            cleanup.apply(self.plan_path)
        for path, payload in self.original_files.items():
            self.assertEqual(Path(path).read_bytes(), payload)


if __name__ == '__main__':
    unittest.main()
