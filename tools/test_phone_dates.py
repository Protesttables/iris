import base64
import json
from pathlib import Path
import shlex
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from phone_dates import date_jobs, epoch_millis, sync_dates


def key(name):
    return name.rsplit('.', 1)[0].replace('_ ', ' - ').casefold()


def song(path='X:/Review Queue/PV_ Song.wav', first='2026-10-23 12:00:00', created='2026-04-23 00:00:00'):
    return dict(title='Song', audio_file_path=path, first_seen_at=first, created_at=created)


class PhoneDatesTests(unittest.TestCase):
    def test_earliest_record_date_prevents_relinks_appearing_new(self):
        jobs, held = date_jobs([song()], ['PV - Song.flac'], {}, key)
        self.assertEqual(jobs, [{'name': 'PV - Song.flac', 'addedAt': epoch_millis('2026-04-23 00:00:00')}])
        self.assertEqual(held, [])

    def test_legacy_uses_desktop_record_date_and_missing_dates_stay_unchanged(self):
        jobs, _ = date_jobs([song(first=None)], ['PV_ Song.flac'], {}, key)
        self.assertEqual(jobs[0]['addedAt'], epoch_millis('2026-04-23 00:00:00'))
        self.assertEqual(date_jobs([song(first=None, created=None)], ['PV_ Song.flac'], {}, key)[0], [])

    def test_matching_current_date_is_not_sent_again(self):
        self.assertEqual(date_jobs([song()], ['PV_ Song.flac'], {'PV_ Song.flac': epoch_millis(song()['created_at'])}, key)[0], [])

    def test_ambiguous_file_matches_are_held(self):
        jobs, held = date_jobs([song()], ['PV_ Song.flac', 'PV - Song.wav'], {}, key)
        self.assertEqual(jobs, [])
        self.assertEqual(len(held), 1)
        jobs, held = date_jobs([song(), song(path='X:/Other/PV - Song.wav')], ['PV_ Song.flac'], {}, key)
        self.assertEqual(jobs, [])
        self.assertEqual(len(held), 1)

    def test_duplicate_records_for_same_file_use_earliest_discovery(self):
        jobs, held = date_jobs([song(), song(first='2026-10-24 12:00:00')], ['PV_ Song.flac'], {}, key)
        self.assertEqual(jobs[0]['addedAt'], epoch_millis('2026-04-23 00:00:00'))
        self.assertEqual(held, [])

    def test_unique_removed_warning_marker_keeps_old_date(self):
        jobs, held = date_jobs([song()], ['PV_ Song ⚠.flac'], {}, key)
        self.assertEqual(jobs[0]['name'], 'PV_ Song ⚠.flac')
        self.assertEqual(jobs[0]['addedAt'], epoch_millis(song()['created_at']))
        self.assertEqual(held, [])

    def test_warning_marker_fallback_never_merges_different_paths(self):
        jobs, held = date_jobs([song(), song(path='X:/Other/PV - Song.wav')], ['PV_ Song ⚠.flac'], {}, key)
        self.assertEqual(jobs, [])
        self.assertEqual(len(held), 1)

    def test_sqlite_dates_are_utc_and_invalid_dates_are_not_guessed(self):
        self.assertEqual(epoch_millis('2026-10-23 12:00:00'), epoch_millis('2026-10-23T08:00:00-04:00'))
        for value in [None, '', 'unknown', '2026-99-99', '1960-01-01']:
            self.assertIsNone(epoch_millis(value))

    def test_archived_desktop_record_can_date_an_existing_phone_entry_without_deleting_it(self):
        db = sqlite3.connect(':memory:')
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE songs(title,audio_file_path,first_seen_at,created_at,is_archived,audio_file_present)')
        db.execute("INSERT INTO songs VALUES ('Old song','X:/Archive/Music/PV - Old song.wav',NULL,'2026-04-23 00:00:00',1,1)")
        calls = []
        def adb(args, timeout):
            calls.append(args)
            return 0, 'Result: Bundle[{updated=1}]', ''
        result = sync_dates(db, {'date_sync': True, 'files': ['PV - Old song.flac']}, 'serial', key, adb)
        self.assertEqual(result['dates_updated'], 1)
        self.assertEqual(len(calls), 1)
        self.assertIn('--method sync_dates', calls[0][-1])
        self.assertEqual(db.execute('SELECT is_archived FROM songs').fetchone()[0], 1)
        db.close()

    def test_sync_batches_and_reports_failure_without_changing_desktop_rows(self):
        rows = [song(path=f'X:/PV - Song{i}.wav') for i in range(80)]
        class DB:
            def execute(self, query):
                assert query.startswith('SELECT ')
                return self
            def fetchall(self):
                return rows
        calls = []
        def adb(args, timeout):
            batch = json.loads(base64.b64decode(shlex.split(args[-1])[-1]))
            calls.append(batch)
            return 0, f"Result: Bundle[{{updated={len(batch)}}}]", ''
        payload = {'date_sync': True, 'files': [f'PV - Song{i}.flac' for i in range(80)]}
        result = sync_dates(DB(), payload, 'serial', key, adb)
        self.assertEqual([len(batch) for batch in calls], [75, 5])
        self.assertEqual(result, {'dates_updated': 80, 'date_sync_errors': []})
        result = sync_dates(DB(), payload, 'serial', key, lambda *a, **k: (1, '', 'USB disconnected'))
        self.assertEqual(result['dates_updated'], 0)
        self.assertIn('USB disconnected', result['date_sync_errors'][0]['error'])


if __name__ == '__main__':
    unittest.main()
