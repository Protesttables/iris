"""Song revisions, acknowledged audio replacement and ambiguous identities use fixtures only."""
import base64
import json
from pathlib import Path
import os
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv
from phone_song_sync import collect_changes, source_revision, sync_changes


class SongChanges(unittest.TestCase):
    def setUp(self):
        self.env = IrisEnv()
        self.id = self.env.add_song('Original title', audio=True, lyrics='Original lyrics')
        self.app = self.env.app_module
        with self.app.app.app_context():
            self.wanted = self.app.phone_wanted_songs(self.app.get_db())
        self.song = self.wanted[0]
        self.recording = {'name': Path(self.song['path']).stem + '.flac', 'uri': 'content://phone/song',
                          'modifiedAt': 9999999999999}
        self.payload = {'song_sync': True, 'root': 'content://phone/root', 'recordings': [self.recording]}

    def tearDown(self):
        self.env.close()

    def plan(self, copied=None):
        return collect_changes(self.env.db, self.payload, self.wanted, self.app.phone_file_key, copied)

    def acknowledge(self, job):
        self.recording.update(job)

    def test_metadata_edits_sync_and_second_connection_is_idle(self):
        jobs, audio, errors = self.plan()
        self.assertEqual((len(jobs), audio, errors), (1, [], []))
        self.acknowledge(jobs[0])
        self.assertEqual(self.plan(), ([], [], []))
        self.env.db.execute("UPDATE songs SET title='Clean title',lyrics='Corrected word' WHERE id=?", [self.id])
        self.env.db.commit()
        self.wanted[0]['title'] = 'Clean title'
        jobs, audio, errors = self.plan()
        self.assertEqual((jobs[0]['title'], jobs[0]['lyrics']), ('Clean title', 'Corrected word'))
        self.assertEqual((audio, errors), ([], []))

    def test_changed_audio_waits_for_the_exact_successful_copy(self):
        self.acknowledge(self.plan()[0][0])
        original_revision = self.recording['audioRevision']
        path = Path(self.song['path'])
        path.write_bytes(path.read_bytes() + b'changed')
        jobs, audio, errors = self.plan()
        self.assertEqual(len(audio), 1)
        self.assertEqual(jobs, [], 'audio is not acknowledged by a metadata-only sync')
        self.assertNotEqual(original_revision, source_revision(path))
        jobs, audio, errors = self.plan({self.id: source_revision(path)})
        self.assertEqual(audio, [])
        self.assertEqual(jobs[0]['audioRevision'], source_revision(path))
        self.acknowledge(jobs[0])
        self.assertEqual(self.plan(), ([], [], []))
        path.write_bytes(path.read_bytes() + b'newer')
        self.assertEqual(len(self.plan({self.id: original_revision})[1]), 1)

    def test_initial_connection_detects_a_newer_desktop_file(self):
        self.recording['modifiedAt'] = 1
        self.assertEqual(len(self.plan()[1]), 1)
        job = self.plan()[0][0]
        self.assertTrue(job['audioRevision'].startswith('pending:'))
        self.acknowledge(job)
        self.recording['modifiedAt'] = 9999999999999
        self.assertEqual(len(self.plan()[1]), 1, 'a pending replacement survives a changed phone timestamp')

    def test_a_newer_edit_during_copy_is_not_acknowledged_by_the_old_transfer(self):
        self.recording['modifiedAt'] = 9999999999999
        _, audio, _ = self.plan({self.id: 'earlier-transfer'})
        self.assertEqual(len(audio), 1)

    def test_existing_wav_copy_can_be_replaced_without_changing_identity(self):
        self.recording['name'] = Path(self.song['path']).name
        self.recording['modifiedAt'] = 1
        metadata, audio, errors = self.plan()
        self.assertEqual(errors, [])
        self.assertEqual(audio[0]['phone_name'], self.recording['name'])
        self.assertEqual(metadata[0]['uri'], self.recording['uri'])

    def test_stable_identity_survives_a_desktop_filename_change(self):
        self.acknowledge(self.plan()[0][0])
        old_path = Path(self.song['path'])
        new_path = old_path.with_name('Renamed recording.wav')
        old_path.rename(new_path)
        self.song['path'] = str(new_path)
        self.env.db.execute('UPDATE songs SET audio_file_path=?,audio_file_name=? WHERE id=?',
                            [str(new_path), new_path.name, self.id])
        self.env.db.commit()
        self.assertEqual(self.plan(), ([], [], []))
        payload = {**self.payload, 'files': [self.recording['name']]}
        with self.app.app.app_context():
            inventory = self.app.update_phone_inventory(self.app.get_db(), payload, 'phone')
        self.assertEqual((inventory['missing'], inventory['on_phone']), (0, 1))

    def test_ambiguous_or_reassigned_recordings_are_held(self):
        self.payload['recordings'].append(dict(self.recording))
        jobs, audio, errors = self.plan()
        self.assertEqual((jobs, audio, len(errors)), ([], [], 1))
        self.payload['recordings'].pop()
        self.recording['desktopId'] = self.id + 1
        self.assertEqual(len(self.plan()[2]), 1)

    def test_usb_failure_retries_until_phone_acknowledges(self):
        def fail(*args, **kwargs):
            return 1, '', 'Disconnected'
        result = sync_changes(self.env.db, self.payload, self.wanted, 'serial', self.app.phone_file_key, fail)
        self.assertEqual((result['songs_updated'], len(result['song_update_errors'])), (0, 1))
        def succeed(args, **kwargs):
            import shlex
            request = json.loads(base64.b64decode(shlex.split(args[-1])[-1]))
            self.acknowledge(request['songs'][0])
            return 0, 'Bundle[{updated=1}]', ''
        result = sync_changes(self.env.db, self.payload, self.wanted, 'serial', self.app.phone_file_key, succeed)
        self.assertEqual((result['songs_updated'], result['song_update_errors']), (1, []))
        self.assertEqual(self.plan(), ([], [], []))


if __name__ == '__main__':
    unittest.main()
