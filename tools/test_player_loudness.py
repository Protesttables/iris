"""Real FFmpeg measurements against isolated audio and a disposable database."""
import hashlib
from contextlib import closing
import math
from pathlib import Path
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest
import wave

from scan_player_loudness import safe_gain_db
from analyze_wav_loudness import DEFAULT_FFMPEG


class PlaybackLoudnessTest(unittest.TestCase):
    def test_peak_limit(self):
        self.assertEqual(safe_gain_db(-20, -2), 1)
        self.assertEqual(safe_gain_db(-8, 0), -4)
        self.assertEqual(safe_gain_db(-80, -60), 20)

    @unittest.skipUnless(DEFAULT_FFMPEG.is_file(), 'FFmpeg is required')
    def test_measure_cache_and_source_preservation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = [root / name for name in ('quiet.wav', 'loud.wav', 'archived.wav')]
            for path, amplitude in zip(paths, (0.03, 0.5, 0.2)):
                with wave.open(str(path), 'wb') as audio:
                    audio.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
                    audio.writeframes(b''.join(struct.pack('<h', round(32767 * amplitude * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(144000)))
            hashes = [hashlib.sha256(path.read_bytes()).hexdigest() for path in paths]
            database = root / 'library.db'
            with closing(sqlite3.connect(database)) as db:
                db.execute('CREATE TABLE songs (id INTEGER PRIMARY KEY, audio_file_path TEXT, audio_file_present INTEGER, is_archived INTEGER, title TEXT)')
                db.executemany('INSERT INTO songs VALUES (?, ?, 1, ?, ?)', [(i+1, str(p), int(i==2), p.stem) for i,p in enumerate(paths)])
                db.commit()
            command = [sys.executable, str(Path(__file__).with_name('scan_player_loudness.py')), '--database', str(database), '--active-only', '--workers', '1']
            first = subprocess.run(command, capture_output=True, text=True, check=True)
            self.assertIn('2 WAVs measured, 2 song records updated, 0 failures', first.stdout)
            with closing(sqlite3.connect(database)) as db:
                rows = db.execute('SELECT loudness_lufs, loudness_true_peak, playback_gain_db, loudness_scanned_at, title FROM songs ORDER BY id').fetchall()
            self.assertGreater(rows[1][0], rows[0][0] + 20)
            self.assertLess(rows[1][2], rows[0][2])
            for row in rows[:2]:
                self.assertLessEqual(row[1] + row[2], -0.99)
            self.assertIsNone(rows[2][3], 'archived songs are skipped')
            second = subprocess.run(command, capture_output=True, text=True, check=True)
            self.assertIn('0 need measurement', second.stdout)
            self.assertEqual(hashes, [hashlib.sha256(path.read_bytes()).hexdigest() for path in paths])
            self.assertEqual([row[4] for row in rows], [p.stem for p in paths])


if __name__ == '__main__':
    unittest.main()
