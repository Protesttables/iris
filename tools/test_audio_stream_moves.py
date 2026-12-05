"""Real open-stream/file-move regression, including native Windows sharing semantics."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, write_wav


class AudioStreamMoveTests(unittest.TestCase):
    def setUp(self):
        self.env = IrisEnv()
        self.path = write_wav(self.env.library / 'Review Queue' / 'SP - Stream Test.wav', seconds=20)
        self.original = self.path.read_bytes()
        self.sid = self.env.add_song('Stream Test', audio_file_present=1, audio_file_path=str(self.path),
                                     audio_file_name=self.path.name, lyrics='Words', style_description='Style')

    def tearDown(self):
        self.env.close()

    def test_keep_can_move_file_while_old_response_is_still_open(self):
        response = self.env.client.get(f'/api/audio/{self.sid}', buffered=False)
        try:
            self.assertEqual(response.status_code, 200)
            result = self.env.client.post(f'/api/songs/{self.sid}/review', json={'review_status': 'active'})
            self.assertEqual(result.status_code, 200, result.json)
            moved = Path(self.env.row(self.sid)['audio_file_path'])
            self.assertNotEqual(moved, self.path)
            self.assertTrue(moved.is_file())
            self.assertEqual(response.get_data(), self.original)
        finally:
            response.close()

    def test_seeking_range_remains_byte_exact(self):
        response = self.env.client.get(f'/api/audio/{self.sid}', headers={'Range': 'bytes=100-999'})
        try:
            self.assertEqual(response.status_code, 206)
            self.assertEqual(response.headers['Content-Range'], f'bytes 100-999/{len(self.original)}')
            self.assertEqual(response.get_data(), self.original[100:1000])
        finally:
            response.close()

    def test_head_and_cache_validation_preserve_headers(self):
        response = self.env.client.head(f'/api/audio/{self.sid}')
        etag = response.headers['ETag']
        self.assertEqual(response.content_length, len(self.original))
        self.assertEqual(response.get_data(), b'')
        response.close()
        response = self.env.client.get(f'/api/audio/{self.sid}', headers={'If-None-Match': etag})
        self.assertEqual(response.status_code, 304)
        response.close()

    def test_unsatisfiable_range_closes_handle(self):
        response = self.env.client.get(f'/api/audio/{self.sid}', headers={'Range': 'bytes=999999999-'})
        self.assertEqual(response.status_code, 416)
        response.close()
        destination = self.path.with_name('SP - Released.wav')
        self.path.rename(destination)
        self.assertTrue(destination.is_file())


if __name__ == '__main__':
    unittest.main()
