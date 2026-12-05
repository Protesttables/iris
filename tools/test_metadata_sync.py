"""Run from Iris root: python tools/test_metadata_sync.py. Temp database only.
Bare Suno metadata must never become a library entry; only existing songs get filled in."""
from collections import Counter
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from dataclasses import replace
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sync_song_metadata as sync_mod

SCHEMA = '''CREATE TABLE songs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, style_description TEXT DEFAULT "",
  lyrics TEXT DEFAULT "", version TEXT DEFAULT "Unknown", source_account TEXT DEFAULT "", assigned_artist TEXT DEFAULT "Unassigned",
  reason TEXT DEFAULT "", is_favorite INTEGER DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  audio_file_path TEXT, audio_file_name TEXT, audio_file_present INTEGER NOT NULL DEFAULT 0,
  suno_id TEXT, suno_source_files TEXT, suno_import_batch TEXT, explicit INTEGER DEFAULT 0)'''


def meta(title, suno_id='', lyrics='LYRICS'):
    return sync_mod.SongMetadata(path=Path('x.txt'), title=title, title_artist_hint='', source_account='acct',
                                 musical_key='', style_description='STYLE', lyrics=lyrics, suno_id=suno_id, generated_at='')


class MetadataSyncTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix='iris-meta-test-')
        self.db = str(Path(self.folder.name) / 'library.db')
        conn = sqlite3.connect(self.db)
        conn.execute(SCHEMA)
        conn.execute("INSERT INTO songs (title, audio_file_present) VALUES ('Has Audio', 1)")
        conn.commit(); conn.close()
        self.saved = (sync_mod.DB_PATH, sync_mod.parsed_metadata, sync_mod.ensure_schema)
        sync_mod.DB_PATH = self.db
        sync_mod.ensure_schema = lambda conn: None
        sync_mod.parsed_metadata = lambda *a, **k: ([meta('Has Audio'), meta('Metadata Only', 'sid-1')], Counter())

    def tearDown(self):
        sync_mod.DB_PATH, sync_mod.parsed_metadata, sync_mod.ensure_schema = self.saved
        self.folder.cleanup()

    def titles(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            return [r[0] for r in conn.execute('SELECT title FROM songs ORDER BY id')]

    def test_default_fills_existing_and_skips_metadata_only(self):
        stats = sync_mod.sync(dry_run=False)
        self.assertEqual(self.titles(), ['Has Audio'])
        self.assertEqual(stats['skipped_no_audio_metadata'], 1)
        self.assertNotIn('inserted_songs', stats)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            self.assertEqual(conn.execute("SELECT lyrics, style_description FROM songs").fetchone(), ('LYRICS', 'STYLE'))

    def test_imported_lyrics_refresh_explicit_in_both_directions(self):
        sync_mod.parsed_metadata = lambda *a, **k: ([meta('Has Audio', lyrics='those motherfuckers')], Counter())
        sync_mod.sync(dry_run=False)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('SELECT explicit FROM songs').fetchone()[0], 1)
        sync_mod.parsed_metadata = lambda *a, **k: ([meta('Has Audio', lyrics='clean words')], Counter())
        sync_mod.sync(dry_run=False, overwrite=True)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('SELECT explicit FROM songs').fetchone()[0], 0)

    def test_flag_restores_old_behaviour(self):
        stats = sync_mod.sync(dry_run=False, insert_missing=True)
        self.assertEqual(self.titles(), ['Has Audio', 'Metadata Only'])
        self.assertEqual(len(stats['inserted_songs']), 1)

    def test_exact_id_batch_does_not_match_an_older_same_title_recording(self):
        incoming = replace(meta('Has Audio', 'new-recording'), exact_id_only=True)
        sync_mod.parsed_metadata = lambda *a, **k: ([incoming], Counter())
        stats = sync_mod.sync(dry_run=False)
        self.assertEqual(stats['pending_exact_suno_id'], 1)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            self.assertEqual(conn.execute('SELECT lyrics, suno_id FROM songs').fetchone(), ('', None))

    def test_exact_id_batch_fills_the_recording_once_its_id_is_linked(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE songs SET suno_id='correct-recording'")
        incoming = replace(meta('Has Audio', 'correct-recording'), exact_id_only=True)
        sync_mod.parsed_metadata = lambda *a, **k: ([incoming], Counter())
        stats = sync_mod.sync(dry_run=False)
        self.assertEqual(stats['matched_by_suno_id'], 1)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            self.assertEqual(conn.execute('SELECT lyrics FROM songs').fetchone()[0], 'LYRICS')


if __name__ == '__main__':
    unittest.main()
