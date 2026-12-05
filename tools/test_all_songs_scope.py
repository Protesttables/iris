"""All Songs query regression. Temporary fixture database; no library writes."""
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import app as iris


class AllSongsScopeTests(unittest.TestCase):
    def test_combined_scope_and_filters(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / 'fixture.db'
            source = sqlite3.connect((ROOT / 'library_clean.db').as_uri() + '?mode=ro', uri=True)
            db = sqlite3.connect(target)
            source.backup(db)
            source.close()
            db.execute('DELETE FROM songs')
            root = Path(iris.AUDIO_LIBRARY_ROOT)
            fixtures = [
                (1, 'Shared Main', 'main.wav', 0, 'active', 'Stillwater Pace', 1),
                (2, 'Shared Queue', 'Review Queue/queue.wav', 0, 'unreviewed', 'Protest V', 1),
                (3, 'Shared Revisit', 'Needs Review/revisit.wav', 0, 'hold', 'Stillwater Pace', 1),
                (4, 'Shared Trash', 'Archive/Music/trash.wav', 1, 'unreviewed', 'Protest V', 1),
                (5, 'Shared Copyright', 'Copyright Music/rights.wav', 0, 'active', 'Protest V', 1),
                (6, 'Missing', 'missing.wav', 0, 'active', 'Stillwater Pace', 0),
                (7, 'Duplicate queue metadata', 'Review Queue/queue.wav', 0, 'unreviewed', 'Protest V', 1),
            ]
            for id_, title, path, archived, status, artist, present in fixtures:
                db.execute('INSERT INTO songs (id,title,audio_file_path,is_archived,review_status,assigned_artist,audio_file_present,version) VALUES (?,?,?,?,?,?,?,?)',
                           (id_, title, str(root / path), archived, status, artist, present, 'v5'))
            db.commit()
            db.close()
            with patch.object(iris, 'DB_PATH', str(target)):
                client = iris.app.test_client()

                def query(**filters):
                    response = client.get('/api/songs', query_string={'folder': 'all_songs', **filters})
                    self.assertEqual(response.status_code, 200)
                    return response.get_json()

                self.assertEqual(query()['total'], 3)
                self.assertEqual({s['id'] for s in query()['songs']}, {1, 2, 3})
                self.assertEqual(query(search='Shared')['total'], 3)
                self.assertEqual(query(search='Trash')['total'], 0)
                self.assertEqual(query(search='Copyright')['total'], 0)
                self.assertEqual(query(artists='Stillwater Pace')['total'], 2)
                self.assertEqual(query(versions='v4')['total'], 0)
                self.assertEqual(query(review='hold')['songs'][0]['id'], 3)
                self.assertEqual(query(folder='archive', archive='only')['songs'][0]['id'], 4)
                self.assertEqual(query(folder='copyright')['songs'][0]['id'], 5)
                self.assertEqual(client.get('/api/stats').get_json()['folder_counts']['all_songs'], 3)
                # Queue badges must include incomplete metadata and older models,
                # and count duplicate metadata for one recording only once.
                with sqlite3.connect(target) as fixture:
                    fixture.execute('INSERT INTO songs (id,title,audio_file_path,is_archived,review_status,assigned_artist,audio_file_present,version) VALUES (?,?,?,?,?,?,?,?)',
                                    (8, 'Legacy queued song', str(root / 'Review Queue/legacy.wav'), 0, 'unreviewed', 'Protest V', 1, 'v4'))
                fixture.close()
                queue = client.get('/api/review_queue?scope=unreviewed&artist=all').get_json()
                statistics = client.get('/api/stats').get_json()
                self.assertEqual(queue['total'], 2)
                self.assertEqual(statistics['review_queue_total'], queue['total'])
                self.assertEqual({s['id'] for s in queue['songs']}, {2, 8})
                self.assertEqual(statistics['folder_counts']['all_songs'], 4)


if __name__ == '__main__':
    unittest.main()
