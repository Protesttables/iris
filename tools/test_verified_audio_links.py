"""Verified negative audio links must survive automatic lookup and repeated scans."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, write_wav


class VerifiedAudioLinksTests(unittest.TestCase):
    def setUp(self):
        self.env = IrisEnv()
        self.m = self.env.app_module
        self.path = write_wav(self.env.library / 'Review Queue' / 'SP - Shadow Work.wav')
        self.winner = self.env.add_song('Shadow Work', audio_file_path=str(self.path),
            audio_file_name=self.path.name, audio_file_present=1, lyrics='Verified words', style_description='Verified style')
        self.loser = self.env.add_song('Shadow Work', audio_link_blocked=1,
            lyrics='Other words', style_description='Other style')

    def tearDown(self):
        self.env.close()

    def test_repeated_scan_does_not_relink_rejected_record(self):
        before = self.env.row(self.loser)
        for _ in range(2):
            self.m.rescan_audio_library(self.env.db)
        self.assertEqual(self.env.row(self.loser), before)
        self.assertEqual(self.env.row(self.winner)['audio_file_path'], str(self.path))
        self.assertEqual(self.env.db.execute('SELECT COUNT(*) FROM songs').fetchone()[0], 2)

    def test_lazy_title_lookup_cannot_attach_wrong_lyrics(self):
        self.assertIsNone(self.m.resolve_audio_path(self.env.row(self.loser), self.env.db))
        self.assertEqual(self.env.row(self.loser)['audio_file_present'], 0)
        response = self.env.client.get(f'/api/audio/{self.winner}')
        self.assertEqual(response.status_code, 200)
        response.close()
        self.assertEqual(self.env.client.get(f'/api/audio/{self.loser}').status_code, 404)

    def test_low_level_automatic_link_cannot_override_guard(self):
        self.m.update_resolved_audio_path(self.env.db, self.loser, str(self.path))
        self.assertIsNone(self.env.row(self.loser)['audio_file_path'])

    def test_blocked_archived_provenance_path_cannot_play_or_relink(self):
        self.env.db.execute('UPDATE songs SET is_archived=1, audio_file_path=?, audio_file_name=? WHERE id=?',
                            [str(self.path), self.path.name, self.loser])
        self.env.db.commit()
        before = self.env.row(self.loser)
        self.assertIsNone(self.m.resolve_audio_path(before, self.env.db))
        self.assertEqual(self.env.client.get(f'/api/audio/{self.loser}').status_code, 404)
        for _ in range(2):
            self.m.rescan_audio_library(self.env.db)
        self.assertEqual(self.env.row(self.loser), before)

    def test_regular_missing_record_can_still_relink(self):
        sid = self.env.add_song('Shadow Work')
        self.m.rescan_audio_library(self.env.db)
        self.assertEqual(self.env.row(sid)['audio_file_path'], str(self.path))
        self.assertEqual(self.env.row(sid)['audio_file_present'], 1)

    def test_legacy_audio_scanner_respects_the_same_guard(self):
        import sync_audio_library as legacy
        with patch.object(legacy, 'DB_PATH', str(self.env.db_path)), patch.object(legacy, 'AUDIO_DIR', self.env.library):
            legacy.sync(dry_run=False)
        self.assertIsNone(self.env.row(self.loser)['audio_file_path'])
        self.assertEqual(self.env.row(self.loser)['lyrics'], 'Other words')
        self.assertEqual(self.env.row(self.winner)['audio_file_present'], 1)


if __name__ == '__main__':
    unittest.main()
