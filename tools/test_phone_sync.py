"""Phone sync tests: adb discovery, favorites import, trash confirm list, inventory and USB copy.

Run from the Iris root:  python tools/test_phone_sync.py

ADB, FFmpeg and the phone are never real. The narrowest seams are replaced:
  * app.find_adb / app.run_adb           -> FakePhone (scripted `adb` output, records every call)
  * app.subprocess (only the module attr) -> a shim whose run() fakes the FFmpeg encode
  * app.find_ffmpeg                        -> a fake path
The real Flask routes, SQLite schema and matching/copy code run against a throwaway database.
"""
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, write_wav, PROTECTED_FIELDS as _WANTED_FIELDS  # noqa: E402

# The fixture lists every decision column; a freshly migrated test DB may lack a few lazily-added ones.
SERIAL = 'R5CT1234XYZ'
TREE = 'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FIris'
ROOT_ON_PHONE = '/sdcard/Music/Iris'


class FakePhone:
    """Scripted adb. Set the attributes a test cares about; everything else behaves like a healthy phone."""

    def __init__(self):
        self.adb_path = '/fake/adb'
        self.devices = [(SERIAL, 'device')]
        self.devices_error = None          # exception raised by `adb devices`
        self.query_out = None              # raw text returned by the favorites query
        self.query_err = ''
        self.query_code = 0
        self.mkdir_result = (0, '', '')
        self.push_gate = None              # threading.Event: push blocks until set
        self.push_hook = None              # fn(tmp, dest) -> (code, out, err) overrides a push
        self.ffmpeg_fail = {}              # basename of source wav -> stderr text
        self.calls = []                    # every adb arg list
        self.pushed = []                   # (dest, bytes) for successful pushes
        self.removed = []                  # remote paths removed through archive sync
        self.remove_result = (0, '', '')
        self.ffmpeg_cmds = []
        self.favorite_updates = []
        self.refresh_result = None
        self.refresh_gate = None
        self.payload = {'favorites': [], 'trash': [], 'files': [], 'root': TREE}

    def set_payload(self, **kw):
        self.payload.update(kw)
        self.query_out = 'Row: 0 json=' + json.dumps(self.payload)

    def run_adb(self, args, timeout=20):
        args = list(args)
        self.calls.append(args)
        if args == ['devices']:
            if self.devices_error:
                raise self.devices_error
            text = 'List of devices attached\n' + ''.join(f'{s}\t{st}\n' for s, st in self.devices) + '\n'
            return 0, text, ''
        if 'query' in args:
            out = self.query_out if self.query_out is not None else 'Row: 0 json=' + json.dumps(self.payload)
            return self.query_code, out, self.query_err
        if 'shell' in args:
            command = args[-1]
            if command.startswith('mv -f -- '):
                import shlex
                source, destination = shlex.split(command)[-2:]
                self.pushed = [(destination if path == source else path, data) for path, data in self.pushed]
                return 0, '', ''
            if '--method refresh_library' in command:
                if self.refresh_gate is not None:
                    self.refresh_gate.wait(10)
                if self.refresh_result is not None:
                    return self.refresh_result
                from urllib.parse import quote
                removed = {p.rsplit('/', 1)[-1] for p in self.removed}
                files = sorted((set(self.payload['files']) - removed) | {p.rsplit('/', 1)[-1] for p, _ in self.pushed})
                self.payload['files'] = files
                self.payload['recordings'] = [{'name': name, 'uri': TREE + '/document/' + quote('primary:Music/Iris/' + name, safe='')} for name in files]
                self.query_out = 'Row: 0 json=' + json.dumps(self.payload)
                return 0, f'Result: Bundle[{{refreshed=true, tracks={len(files)}}}]', ''
            if '--method sync_favorites ' in command:
                import base64, shlex
                batch = json.loads(base64.b64decode(shlex.split(command)[-1]))
                self.favorite_updates.extend(batch)
                known = {item.get('uri') for item in self.payload['favorites']}
                self.payload['favorites'].extend({**item,'title':'','artist':''} for item in batch if item['uri'] not in known)
                self.query_out = 'Row: 0 json=' + json.dumps(self.payload)
                return 0, f'Result: Bundle[{{matched={len(batch)}, updated={len(batch)}}}]', ''
            if command.startswith('rm -f -- '):
                if self.remove_result[0] == 0:
                    import shlex
                    self.removed.append(shlex.split(command)[-1])
                return self.remove_result
            return self.mkdir_result
        if 'push' in args:
            tmp, dest = args[args.index('push') + 1], args[args.index('push') + 2]
            if self.push_gate is not None:
                self.push_gate.wait(10)
            if self.push_hook:
                result = self.push_hook(tmp, dest)
                if result[0] != 0:
                    return result
            with open(tmp, 'rb') as handle:
                self.pushed.append((dest, handle.read()))
            return 0, '1 file pushed', ''
        return 0, '', ''

    def run_subprocess(self, cmd, **kwargs):
        """Fake FFmpeg: writes the output file named by the last argument."""
        self.ffmpeg_cmds.append(list(cmd))
        src = cmd[cmd.index('-i') + 1]
        failure = self.ffmpeg_fail.get(os.path.basename(src))
        if failure:
            return types.SimpleNamespace(returncode=1, stdout=b'', stderr=failure.encode())
        with open(cmd[-1], 'wb') as handle:
            handle.write(b'FLAC:' + os.path.basename(src).encode('utf-8'))
        return types.SimpleNamespace(returncode=0, stdout=b'', stderr=b'')


class SubprocessShim:
    """Stands in for app.subprocess: fake run(), real everything else (TimeoutExpired etc.)."""

    def __init__(self, phone):
        import subprocess as real
        self._real = real
        self._phone = phone
        self.CREATE_NO_WINDOW = 0

    def run(self, cmd, **kwargs):
        return self._phone.run_subprocess(cmd, **kwargs)

    def __getattr__(self, name):
        return getattr(self._real, name)


class PhoneTestCase(unittest.TestCase):
    def setUp(self):
        self.env = IrisEnv()
        self.m = self.env.app_module
        self.client = self.env.client
        self.phone = FakePhone()
        self.phone.set_payload()
        self._saved = (self.m.find_adb, self.m.run_adb, self.m.subprocess, self.m.find_ffmpeg, tempfile.tempdir)
        self.m.find_adb = lambda: self.phone.adb_path
        self.m.run_adb = self.phone.run_adb
        self.m.find_ffmpeg = lambda: '/fake/ffmpeg'
        tempfile.tempdir = str(self.env.root)          # the copy worker's scratch folder
        self._reset_copy_state()
        if self.m.PHONE_SYNC_LOCK.locked():
            self.m.PHONE_SYNC_LOCK.release()

    def tearDown(self):
        if self.phone.push_gate is not None:
            self.phone.push_gate.set()
        self.m.PHONE_COPY['cancel'] = True
        self.join_copy()
        self.m.find_adb, self.m.run_adb, self.m.subprocess, self.m.find_ffmpeg, tempfile.tempdir = self._saved
        self._reset_copy_state()
        self.env.close()

    # -- helpers -----------------------------------------------------------
    def _reset_copy_state(self):
        self.m.PHONE_COPY.update({'running': False, 'cancel': False, 'done': 0, 'total': 0, 'current': '',
                                  'errors': [], 'finished_at': None, 'copied': []})
        self.m.PHONE_COPY.pop('dest', None)

    def use_fake_ffmpeg(self):
        self.m.subprocess = SubprocessShim(self.phone)

    def join_copy(self, timeout=15):
        for thread in list(threading.enumerate()):
            if thread.name == 'iris-phone-copy':
                thread.join(timeout)
                self.assertFalse(thread.is_alive(), 'copy worker did not stop')

    def wait_copy(self):
        deadline = time.time() + 15
        while self.m.PHONE_COPY['running'] and time.time() < deadline:
            time.sleep(0.02)
        self.join_copy()
        self.assertFalse(self.m.PHONE_COPY['running'])

    @property
    def fields(self):
        have = {r[1] for r in self.env.db.execute('PRAGMA table_info(songs)')}
        return tuple(f for f in _WANTED_FIELDS if f in have)

    def snap(self):
        return self.env.snapshot(self.fields)

    def lib_song(self, title, filename, folder=None, **fields):
        """A song with a real WAV in the managed library (or a subfolder such as 'Copyright Music')."""
        directory = self.env.library / folder if folder else self.env.library
        path = write_wav(directory / filename)
        fields.setdefault('audio_file_present', 1)
        return self.env.add_song(title, audio_file_name=filename, audio_file_path=str(path), **fields)

    def sync(self):
        response = self.client.post('/api/phone_sync')
        return response.status_code, response.json

    def fav(self, name, **extra):
        return dict({'name': name}, **extra)

    def prime_inventory(self, files=(), root=TREE):
        """Run a sync so Iris knows what is on the phone (needed before a copy)."""
        self.phone.set_payload(files=list(files), root=root)
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        return body['inventory']

    def start_copy(self):
        self.use_fake_ffmpeg()
        response = self.client.post('/api/phone/copy')
        return response

    def run_copy(self):
        response = self.start_copy()
        self.assertEqual(response.status_code, 200, response.json)
        self.wait_copy()
        return dict(self.m.PHONE_COPY)


# ────────────────────────── adb discovery ──────────────────────────
class AdbDiscoveryTests(PhoneTestCase):
    def setUp(self):
        super().setUp()
        self.m.find_adb, self.m.run_adb = self._saved[0], self._saved[1]   # these tests use the real functions
        self._env = {k: os.environ.get(k) for k in ('IRIS_ADB', 'PATH', 'LOCALAPPDATA')}
        self._file = self.m.__file__
        self.m.__file__ = str(self.env.root / 'app.py')     # so the sibling private_music_player lookup stays in the temp dir
        self.empty = self.env.root / 'empty'
        self.empty.mkdir()
        os.environ['PATH'] = str(self.empty)
        os.environ['LOCALAPPDATA'] = str(self.empty)
        os.environ.pop('IRIS_ADB', None)

    def tearDown(self):
        self.m.__file__ = self._file
        for key, value in self._env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        super().tearDown()

    def test_find_adb_honours_iris_adb(self):
        fake = self.env.root / 'my-adb.exe'
        fake.write_bytes(b'x')
        os.environ['IRIS_ADB'] = str(fake)
        self.assertEqual(self.m.find_adb(), os.path.abspath(fake))

    def test_find_adb_is_none_when_nothing_exists(self):
        os.environ['IRIS_ADB'] = str(self.env.root / 'nope.exe')
        self.assertIsNone(self.m.find_adb())

    def test_run_adb_raises_plainly_when_adb_missing(self):
        with self.assertRaisesRegex(RuntimeError, 'adb was not found'):
            self.m.run_adb(['devices'])

    def test_run_adb_decodes_bytes_and_survives_bad_utf8(self):
        fake = self.env.root / 'adb.exe'
        fake.write_bytes(b'x')
        os.environ['IRIS_ADB'] = str(fake)
        seen = {}

        def run(cmd, **kwargs):
            seen['cmd'] = cmd
            return types.SimpleNamespace(returncode=0, stdout='caf\u00e9 \u2713'.encode('utf-8') + b'\xff\xfe', stderr=b'')
        shim = types.SimpleNamespace(run=run, CREATE_NO_WINDOW=0)
        original = self.m.subprocess
        self.m.subprocess = shim
        try:
            code, out, err = self.m.run_adb(['devices'])
        finally:
            self.m.subprocess = original
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith('caf\u00e9 \u2713'))
        self.assertEqual(seen['cmd'][1:], ['devices'])


# ────────────────────────── status ──────────────────────────
class PhoneStatusTests(PhoneTestCase):
    def test_no_adb(self):
        self.phone.adb_path = None
        self.assertEqual(self.m.phone_status(), {'adb': False, 'state': 'no_adb'})

    def test_no_device(self):
        self.phone.devices = []
        self.assertEqual(self.m.phone_status()['state'], 'none')

    def test_unauthorized(self):
        self.phone.devices = [(SERIAL, 'unauthorized')]
        self.assertEqual(self.m.phone_status()['state'], 'unauthorized')

    def test_offline_is_not_ready(self):
        self.phone.devices = [(SERIAL, 'offline')]
        self.assertEqual(self.m.phone_status()['state'], 'none')

    def test_ready_picks_the_authorised_phone(self):
        self.phone.devices = [('AAA', 'unauthorized'), (SERIAL, 'device')]
        self.assertEqual(self.m.phone_status(), {'adb': True, 'state': 'ready', 'serial': SERIAL})

    def test_adb_failure_is_reported_not_raised(self):
        self.phone.devices_error = RuntimeError('adb server died')
        status = self.m.phone_status()
        self.assertEqual(status['state'], 'error')
        self.assertIn('adb server died', status['error'])

    def test_adb_devices_nonzero_exit_means_no_devices(self):
        self.m.run_adb = lambda args, timeout=20: (1, '', 'daemon not running')
        self.assertEqual(self.m.phone_devices(), [])

    def test_status_endpoint_shape_before_any_sync(self):
        body = self.client.get('/api/phone_sync/status').json
        self.assertEqual(body['state'], 'ready')
        self.assertIsNone(body['last'])
        self.assertIsNone(body['inventory'])
        self.assertEqual(body['trash_count'], 0)

    def test_status_endpoint_survives_adb_crash(self):
        self.phone.devices_error = OSError('usb gone')
        response = self.client.get('/api/phone_sync/status')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json['state'], 'error')


# ────────────────────────── reading the phone ──────────────────────────
class ReadFavoritesTests(PhoneTestCase):
    def test_parses_payload(self):
        self.phone.set_payload(favorites=[{'name': 'SP - A.wav'}])
        self.assertEqual(self.m.read_phone_favorites(SERIAL)['favorites'], [{'name': 'SP - A.wav'}])

    def test_old_phone_app_gets_a_helpful_message(self):
        for text, err in (('', 'Error: Could not find provider'), ('No result found.', ''), ('', '')):
            self.phone.query_out, self.phone.query_err = text, err
            with self.assertRaisesRegex(RuntimeError, 'needs the update with PC sync'):
                self.m.read_phone_favorites(SERIAL)

    def test_other_adb_errors_surface_their_last_line(self):
        self.phone.query_out, self.phone.query_err = '', 'line one\nSecurity exception: denied'
        with self.assertRaisesRegex(RuntimeError, 'Security exception: denied'):
            self.m.read_phone_favorites(SERIAL)

    def test_phone_app_error_field(self):
        self.phone.query_out = 'Row: 0 json=' + json.dumps({'error': 'storage locked'})
        with self.assertRaisesRegex(RuntimeError, 'Phone app: storage locked'):
            self.m.read_phone_favorites(SERIAL)

    def test_truncated_json_fails_the_sync_cleanly_and_changes_nothing(self):
        sid = self.lib_song('Song', 'SP - Song.wav', review_status='hold')
        before = self.snap()
        self.phone.query_out = 'Row: 0 json={"favorites": [{"name": "SP - Song.wav"'   # USB cut mid-transfer
        code, body = self.sync()
        self.assertEqual(code, 502)
        self.assertIn('error', body)
        self.assertEqual(self.snap(), before)
        self.assertIsNone(self.env.metadata(self.m.PHONE_SYNC_LAST_KEY))
        self.assertEqual(self.env.row(sid)['review_status'], 'hold')

    def test_sync_refuses_when_phone_not_ready(self):
        for setup, state in ((lambda: setattr(self.phone, 'adb_path', None), 'no_adb'),
                             (lambda: setattr(self.phone, 'devices', []), 'none'),
                             (lambda: setattr(self.phone, 'devices', [(SERIAL, 'unauthorized')]), 'unauthorized')):
            self.phone.adb_path, self.phone.devices = '/fake/adb', [(SERIAL, 'device')]
            setup()
            code, body = self.sync()
            self.assertEqual(code, 409, state)
            self.assertEqual(body['state'], state)
            self.assertTrue(body['error'])
        self.assertFalse([c for c in self.phone.calls if 'query' in c], 'must not query a phone that is not ready')

    def test_sync_already_running_returns_409(self):
        self.assertTrue(self.m.PHONE_SYNC_LOCK.acquire(blocking=False))
        try:
            code, body = self.sync()
        finally:
            self.m.PHONE_SYNC_LOCK.release()
        self.assertEqual(code, 409)
        self.assertIn('already running', body['error'])


# ────────────────────────── matching ──────────────────────────
class MatchingTests(PhoneTestCase):
    def match(self, *favs):
        return self.m.match_phone_favorites(self.env.db, list(favs))

    def test_exact_file_name_beats_loose_match(self):
        plain = self.lib_song('Midnight', 'SP - Midnight.wav')
        dashed = self.lib_song('Midnight', 'SP - Midnight-.wav')
        a, b = self.match(self.fav('SP - Midnight-.mp3'), self.fav('SP - Midnight.flac'))
        self.assertEqual((a['how'], a['song']['id'], a['guessed']), ('file', dashed, False))
        self.assertEqual((b['how'], b['song']['id'], b['guessed']), ('file', plain, False))

    def test_exact_match_ignores_format_and_case(self):
        sid = self.lib_song('Song', 'SP - Song.wav')
        item, = self.match(self.fav('sp - SONG.MP3'))
        self.assertEqual((item['how'], item['song']['id']), ('file', sid))

    def test_loose_match_when_only_the_take_marker_differs(self):
        self.lib_song('Song', 'SP - Song-.wav')
        item, = self.match(self.fav('SP - Song.mp3'))
        self.assertEqual(item['how'], 'loose')
        self.assertFalse(item['guessed'], 'a single candidate is not a guess')

    def test_title_only_pick_between_different_takes_is_flagged(self):
        self.lib_song('Echoes', 'SP - Echoes-.wav')
        self.lib_song('Echoes', 'SP - Echoes (1).wav')
        item, = self.match(self.fav('something-else.mp3', title='Echoes', artist='Stillwater Pace'))
        self.assertEqual(item['how'], 'title')
        self.assertTrue(item['guessed'])
        self.assertEqual(item['options'], 2)

    def test_loose_pick_between_two_files_is_flagged(self):
        self.lib_song('Echoes', 'SP - Echoes-.wav')
        self.lib_song('Echoes', 'SP - Echoes_.wav')
        item, = self.match(self.fav('SP - Echoes.mp3'))
        self.assertEqual(item['how'], 'loose')
        self.assertTrue(item['guessed'])

    def test_records_sharing_one_wav_are_one_recording_not_a_guess(self):
        path = write_wav(self.env.library / 'SP - Shared.wav')
        for _ in range(2):
            self.env.add_song('Shared', audio_file_name='SP - Shared.wav', audio_file_path=str(path), audio_file_present=1)
        item, = self.match(self.fav('SP - Shared-.mp3'))
        self.assertEqual(item['how'], 'loose')
        self.assertFalse(item['guessed'])

    def test_artist_prefix_picks_the_right_artist_for_a_shared_title(self):
        sp = self.env.add_song('Dawn', assigned_artist='Stillwater Pace')
        av = self.env.add_song('Dawn', assigned_artist='Amias Voss')
        item_av, item_sp = self.match(self.fav('AV - Dawn.mp3'), self.fav('SP - Dawn.mp3'))
        self.assertEqual(item_av['song']['id'], av)
        self.assertEqual(item_sp['song']['id'], sp)
        self.assertEqual(item_av['how'], 'title')

    def test_artist_field_filters_when_name_has_no_prefix(self):
        self.env.add_song('Dawn', assigned_artist='Stillwater Pace')
        pv = self.env.add_song('Dawn', assigned_artist='Protest V')
        item, = self.match(self.fav('dawn.mp3', title='Dawn', artist='Protest V'))
        self.assertEqual(item['song']['id'], pv)

    def test_unknown_song_is_unmatched(self):
        item, = self.match(self.fav('SP - Nothing Like It.mp3'))
        self.assertIsNone(item['song'])

    def test_ranking_prefers_tracked_then_standout_then_active_and_never_archived(self):
        archived = self.lib_song('Rank', 'a/SP - Rank.wav'.replace('a/', ''), is_archived=1)
        plain = self.env.add_song('Rank', assigned_artist='Stillwater Pace', audio_file_name='x1.wav', audio_file_path=str(self.env.library / 'x1.wav'))
        active = self.env.add_song('Rank', assigned_artist='Stillwater Pace', review_status='active', audio_file_name='x2.wav', audio_file_path=str(self.env.library / 'x2.wav'))
        standout = self.env.add_song('Rank', assigned_artist='Stillwater Pace', is_standout=1, audio_file_name='x3.wav', audio_file_path=str(self.env.library / 'x3.wav'))
        tracked = self.env.add_song('Rank', assigned_artist='Stillwater Pace', release_tracking_enabled=1, audio_file_name='x4.wav', audio_file_path=str(self.env.library / 'x4.wav'))
        fav = self.fav('nothing.mp3', title='Rank', artist='Stillwater Pace')
        self.assertEqual(self.match(fav)[0]['song']['id'], tracked)
        self.env.db.execute('UPDATE songs SET release_tracking_enabled=0 WHERE id=?', [tracked])
        self.assertEqual(self.match(fav)[0]['song']['id'], standout)
        self.env.db.execute('UPDATE songs SET is_standout=0 WHERE id=?', [standout])
        self.assertEqual(self.match(fav)[0]['song']['id'], active)
        self.env.db.execute('UPDATE songs SET review_status=? WHERE id=?', ['unreviewed', active])
        self.assertEqual(self.match(fav)[0]['song']['id'], plain)
        self.env.db.execute('UPDATE songs SET assigned_artist=? WHERE id=?', ['Neutral', plain])
        for sid in (active, standout, tracked):
            self.env.db.execute('UPDATE songs SET assigned_artist=? WHERE id=?', ['Neutral', sid])
        self.assertEqual(self.match(fav)[0]['song']['id'], archived, 'archived is the last resort, not excluded here')

    def test_unicode_curly_quotes_and_odd_names(self):
        a = self.lib_song("Don't Look", "SP - Don\u2019t Look.wav")
        b = self.lib_song('Caf\u00e9 \u00d1and\u00fa \u2013 Remix', 'SP - Caf\u00e9 \u00d1and\u00fa \u2013 Remix.wav')
        c = self.env.add_song('Back Slash', audio_file_path='X:\\Suno\\SP - Back Slash.wav')   # no audio_file_name: path basename is used
        one, two, three = self.match(self.fav("SP - Don't Look.mp3"), self.fav('SP - Caf\u00e9 \u00d1and\u00fa \u2013 Remix.flac'),
                                     self.fav('SP - Back Slash.mp3'))
        self.assertEqual(one['song']['id'], a)
        self.assertEqual(two['song']['id'], b)
        self.assertEqual(three['song']['id'], c)

    def test_malformed_favorite_entries_do_not_crash_matching(self):
        self.lib_song('Song', 'SP - Song.wav')
        items = self.match({}, {'name': None, 'title': None}, {'name': ''}, self.fav('SP - Song.mp3'))
        self.assertEqual(len(items), 4)
        self.assertEqual([bool(i['song']) for i in items], [False, False, False, True])


# ────────────────────────── favorites import ──────────────────────────
class FavoritesImportTests(PhoneTestCase):
    def test_iris_fire_is_added_to_phone_favorites_and_reported_without_planning(self):
        sid = self.lib_song('Desktop Fire','SP - Desktop Fire.wav',is_standout=1,is_favorite=1,review_status='active')
        track = {'name':'SP - Desktop Fire.flac','uri':'content://phone/desktop-fire'}
        self.phone.set_payload(favorite_sync=True,recordings=[track],files=[track['name']])
        code,body = self.sync()
        self.assertEqual(code,200,body)
        self.assertEqual(self.phone.favorite_updates,[track])
        self.assertEqual(body['phone_favorites_added'],1)
        self.assertEqual(body['favorite_sync_errors'],[])
        self.assertEqual(body['last']['details']['phone_favorites_added'],1)
        self.assertEqual(self.env.row(sid)['release_tracking_enabled'],0)
        self.assertEqual(self.env.row(sid)['is_standout'],1)
        code,body = self.sync()
        self.assertEqual(code,200,body)
        self.assertEqual(body['phone_favorites_added'],0)
        self.assertEqual(self.phone.favorite_updates,[track],'second sync does not re-add the favorite')

    def test_favoriting_review_queue_song_adds_fire_and_moves_it_out_of_queue(self):
        sid = self.lib_song('Queued Song', 'SP - Queued Song.wav', folder='Review Queue')
        self.phone.set_payload(favorites=[self.fav('SP - Queued Song.wav')])
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        row = self.env.row(sid)
        self.assertEqual(row['release_tracking_enabled'], 0)
        self.assertEqual((row['is_standout'], row['is_favorite'], row['review_status']), (1, 1, 'active'))
        self.assertNotIn('Review Queue', row['audio_file_path'])

    def test_favorite_lands_in_fire_without_entering_planned(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        self.assertEqual([a['id'] for a in body['added']], [sid])
        row = self.env.row(sid)
        self.assertEqual(row['release_tracking_enabled'], 0, 'Fire does not automatically enter the Release Tracker')
        self.assertFalse(row['release_date'])
        self.assertIsNone(row['release_created_at'])
        self.assertEqual((row['is_standout'], row['is_favorite'], row['review_status']), (1, 1, 'active'), 'Fire')
        board = {s['id']: s for s in self.client.get('/api/releases').json['songs']}
        self.assertNotIn(sid, board, 'phone favorites stay out of Planned')

    def test_fire_is_recorded_in_review_undo(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        self.sync()
        rows = self.env.db.execute('SELECT action_type FROM review_undo_actions WHERE primary_song_id=?', [sid]).fetchall()
        self.assertEqual([r['action_type'] for r in rows], ['standout_on'])

    def test_second_sync_is_idempotent(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        self.sync()
        first = self.env.row(sid)
        code, body = self.sync()
        self.assertEqual(code, 200)
        self.assertEqual(body['added'], [])
        self.assertEqual(body['already'], 1)
        second = self.env.row(sid)
        for field in self.fields + ('release_created_at',):
            self.assertEqual(first[field], second[field], field)

    def test_already_tracked_song_keeps_its_release_date(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav', release_tracking_enabled=1, release_date='2026-11-06',
                            review_status='active', is_standout=1, reviewed_at='2026-10-01 10:00:00')
        before = self.env.row(sid)
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        code, body = self.sync()
        self.assertEqual((code, body['already'], body['added']), (200, 1, []))
        after = self.env.row(sid)
        for field in self.fields:
            self.assertEqual(1 if field == 'is_favorite' else before[field], after[field], field)

    def test_song_you_removed_from_the_tracker_is_not_readded(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        self.sync()
        self.env.db.execute('UPDATE songs SET release_tracking_enabled=0, release_date=NULL WHERE id=?', [sid])
        self.env.db.commit()
        code, body = self.sync()
        self.assertEqual(body['added'], [])
        self.assertEqual(body['already'], 1)
        self.assertEqual(self.env.row(sid)['release_tracking_enabled'], 0)

    def test_unfavoriting_on_the_phone_removes_nothing(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        self.sync()
        self.phone.set_payload(favorites=[])
        code, body = self.sync()
        self.assertEqual(code, 200)
        self.assertEqual(self.env.row(sid)['release_tracking_enabled'], 0)
        self.assertEqual(self.env.row(sid)['is_standout'], 1)

    def test_archived_and_artifact_flagged_songs_are_skipped_with_reasons(self):
        arch = self.lib_song('Gone', 'SP - Gone.wav', is_archived=1)
        art = self.lib_song('Glitchy', 'SP - Glitchy.wav', release_artifacts=1)
        self.phone.set_payload(favorites=[self.fav('SP - Gone.mp3'), self.fav('SP - Glitchy.mp3')])
        code, body = self.sync()
        reasons = {s['id']: s['reason'] for s in body['skipped']}
        self.assertEqual(reasons, {arch: 'archived in Iris', art: 'flagged for artifacts'})
        for sid in (arch, art):
            self.assertEqual(self.env.row(sid)['release_tracking_enabled'], 0)

    def test_unmatched_favorites_are_listed_not_invented(self):
        count = len(self.env.rows())
        self.phone.set_payload(favorites=[self.fav('SP - Ghost.mp3')])
        code, body = self.sync()
        self.assertEqual(body['unmatched'], ['SP - Ghost.mp3'])
        self.assertEqual(len(self.env.rows()), count)

    def test_ambiguous_title_match_is_held_for_user_choice(self):
        self.lib_song('Echoes', 'SP - Echoes-.wav')
        self.lib_song('Echoes', 'SP - Echoes (1).wav')
        self.phone.set_payload(favorites=[self.fav('whatever.mp3', title='Echoes', artist='Stillwater Pace')])
        code, body = self.sync()
        self.assertEqual(len(body['check']), 1, 'a title-only match between takes must be held')
        self.assertEqual(body['check'][0]['options'], 2)
        self.assertEqual(body['check'][0]['phone_name'], 'whatever.mp3')
        self.assertEqual(len(body['check'][0]['candidates']), 2)
        self.assertEqual(body['added'], [], 'ambiguous favorites must not be imported automatically')
        self.assertEqual([row['release_tracking_enabled'] for row in self.env.rows()], [0, 0])

    def test_phone_favorite_marks_already_tracked_song_favorite_in_iris(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav', release_tracking_enabled=1,
                            is_favorite=0, is_standout=0)
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        code, body = self.sync()
        self.assertEqual(code, 200)
        self.assertEqual(body['already'], 1)
        self.assertEqual(self.env.row(sid)['is_favorite'], 1)
        self.assertEqual([song['id'] for song in body['favorites_updated']], [sid])

    def test_exact_name_pick_is_not_flagged(self):
        self.lib_song('Echoes', 'SP - Echoes-.wav')
        self.lib_song('Echoes', 'SP - Echoes.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Echoes-.mp3')])
        code, body = self.sync()
        self.assertEqual(body['check'], [])

    def test_amias_voss_favorite_matches_the_av_song_only(self):
        sp = self.lib_song('Dawn', 'SP - Dawn.wav')
        av = self.env.add_song('Dawn', assigned_artist='Amias Voss')
        self.phone.set_payload(favorites=[self.fav('AV - Dawn.mp3')])
        code, body = self.sync()
        self.assertEqual([a['id'] for a in body['added']], [av])
        self.assertEqual(body['added'][0]['assigned_artist'], 'Amias Voss')
        self.assertEqual(self.env.row(av)['release_tracking_enabled'], 0)
        self.assertEqual(self.env.row(av)['is_standout'], 1)
        self.assertEqual(self.env.row(sp)['release_tracking_enabled'], 0, 'the Stillwater twin must not be pulled in')
        self.assertEqual(self.env.row(av)['assigned_artist'], 'Amias Voss', 'artist is never rewritten by sync')

    def test_explicit_lyrics_flag_is_set(self):
        self.assertTrue(self.m.detect_explicit('this is fuck'), 'fixture assumption')
        sid = self.lib_song('Rough', 'SP - Rough.wav', lyrics='this is fuck')
        clean = self.lib_song('Clean', 'SP - Clean.wav', lyrics='la la la')
        self.phone.set_payload(favorites=[self.fav('SP - Rough.mp3'), self.fav('SP - Clean.mp3')])
        self.sync()
        self.assertEqual((self.env.row(sid)['explicit'], self.env.row(clean)['explicit']), (1, 0))

    def test_sync_never_resets_decisions_on_other_songs(self):
        hold = self.lib_song('Held', 'SP - Held.wav', review_status='hold', reviewed_at='2026-09-01 09:00:00')
        rel = self.lib_song('Out', 'SP - Out.wav', release_tracking_enabled=1, release_date='2026-10-30',
                            review_status='active', is_standout=1, release_notes='n', explicit=1)
        fav_song = self.lib_song('Midnight', 'SP - Midnight.wav', review_status='active', reviewed_at='2026-09-02 09:00:00')
        archived = self.lib_song('Old', 'SP - Old.wav', is_archived=1, review_status='hold')
        before = self.snap()
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3'), self.fav('SP - Out.mp3'), self.fav('SP - Old.mp3'),
                                          self.fav('SP - Missing.mp3')],
                               trash=[self.fav('SP - Held.mp3'), self.fav('SP - Old.mp3')], files=['SP - Held.flac'])
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        after = self.snap()
        for sid in (hold, rel, archived):
            expected = {**before[sid], **({'is_favorite': 1} if sid == rel else {})}
            self.assertEqual(after[sid], expected, f'song {sid} changed beyond its phone favorite flag')
        self.assertEqual(after[fav_song]['reviewed_at'], before[fav_song]['reviewed_at'], 'existing reviewed_at kept')
        self.assertEqual(after[fav_song]['release_date'], before[fav_song]['release_date'])

    def test_failed_add_is_rolled_back_and_reported(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        real = self.m.mark_release_fire

        def boom(db, song_id):
            db.execute("UPDATE songs SET is_standout = 1 WHERE id = ?", [song_id])   # half-done work
            raise self.m.ManagedLibraryFileError('X: drive is offline')
        self.m.mark_release_fire = boom
        try:
            self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
            code, body = self.sync()
        finally:
            self.m.mark_release_fire = real
        self.assertEqual(code, 200)
        self.assertEqual(body['added'], [])
        self.assertIn('could not add', body['skipped'][0]['reason'])
        row = self.env.row(sid)
        self.assertEqual((row['release_tracking_enabled'], row['is_standout']), (0, 0), 'rolled back completely')
        imported = json.loads(self.env.metadata(self.m.PHONE_SYNC_IMPORTED_KEY))
        self.assertNotIn(str(sid), imported, 'a failed add must not be remembered as imported')

    def test_corrupt_imported_marker_is_tolerated(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.env.db.execute("INSERT INTO app_metadata(key,value) VALUES(?,?)", [self.m.PHONE_SYNC_IMPORTED_KEY, '{not json'])
        self.env.db.commit()
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')])
        code, body = self.sync()
        self.assertEqual((code, len(body['added'])), (200, 1))

    def test_malformed_favorite_entry_fails_before_anything_is_written(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3'), 'not-a-dict'])
        code, body = self.sync()
        self.assertEqual(code, 502)
        self.assertEqual(self.env.row(sid)['release_tracking_enabled'], 0, 'all-or-nothing on a bad payload')

    def test_malformed_trash_section_does_not_lose_the_favorites_already_added(self):
        sid = self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3')], trash='oops')
        code, body = self.sync()
        # whichever status is chosen, a committed add must be remembered so it is not re-added or lost
        self.assertEqual(self.env.row(sid)['release_tracking_enabled'], 0)
        self.assertEqual(self.env.row(sid)['is_standout'], 1)
        self.assertIn(str(sid), json.loads(self.env.metadata(self.m.PHONE_SYNC_IMPORTED_KEY)))

    def test_last_sync_summary_is_stored_and_served(self):
        self.lib_song('Midnight', 'SP - Midnight.wav')
        self.phone.set_payload(favorites=[self.fav('SP - Midnight.mp3'), self.fav('SP - Ghost.mp3')])
        self.sync()
        last = self.client.get('/api/phone_sync/status').json['last']
        self.assertEqual((last['total'], last['added'], last['unmatched']), (2, 1, 1))
        self.assertEqual(len(last['details']['added']), 1)
        self.assertEqual(len(last['details']['unmatched']), 1)
        self.assertIn('trash', last['details'])
        self.assertIn('inventory', last['details'])


# ────────────────────────── trash confirm list ──────────────────────────
class TrashTests(PhoneTestCase):
    def trashed(self, *names, **extra):
        self.phone.set_payload(trash=[self.fav(n) for n in names], **extra)
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        return body

    def test_trashed_on_phone_goes_to_a_confirm_list_and_nothing_is_archived(self):
        sid = self.lib_song('Meh', 'SP - Meh.wav', review_status='active')
        before = self.env.row(sid)
        body = self.trashed('SP - Meh.mp3')
        self.assertEqual(body['trash'], 1)
        listed = self.client.get('/api/phone/trash').json['songs']
        self.assertEqual([s['id'] for s in listed], [sid])
        self.assertEqual(listed[0]['phone_name'], 'SP - Meh.mp3')
        after = self.env.row(sid)
        self.assertEqual(after, before, 'the song row is untouched until the owner confirms')
        self.assertTrue(Path(after['audio_file_path']).exists(), 'the WAV is untouched')

    def test_keep_removes_it_and_it_stays_dismissed_across_syncs(self):
        sid = self.lib_song('Meh', 'SP - Meh.wav')
        self.trashed('SP - Meh.mp3')
        self.assertEqual(self.client.post(f'/api/phone/trash/{sid}/keep').json, {'ok': True})
        self.assertEqual(self.client.get('/api/phone/trash').json['songs'], [])
        self.trashed('SP - Meh.mp3')
        self.assertEqual(self.client.get('/api/phone/trash').json['songs'], [], 'still dismissed')
        self.assertEqual(self.client.get('/api/phone_sync/status').json['trash_count'], 0)

    def test_dismissal_resets_after_restoring_on_the_phone_and_trashing_again(self):
        sid = self.lib_song('Meh', 'SP - Meh.wav')
        self.trashed('SP - Meh.mp3')
        self.client.post(f'/api/phone/trash/{sid}/keep')
        self.trashed()                                   # restored on the phone
        self.trashed('SP - Meh.mp3')                     # trashed again later
        self.assertEqual([s['id'] for s in self.client.get('/api/phone/trash').json['songs']], [sid])

    def test_restoring_on_the_phone_takes_it_off_the_list(self):
        sid = self.lib_song('Meh', 'SP - Meh.wav')
        self.trashed('SP - Meh.mp3')
        self.trashed()
        self.assertEqual(self.client.get('/api/phone/trash').json['songs'], [])

    def test_archived_songs_and_unknown_names_never_appear(self):
        self.lib_song('Old', 'SP - Old.wav', is_archived=1)
        body = self.trashed('SP - Old.mp3', 'SP - Not In Iris.mp3')
        self.assertEqual(body['trash'], 0)

    def test_keep_on_unknown_id_is_harmless(self):
        self.assertEqual(self.client.post('/api/phone/trash/99999/keep').status_code, 200)
        self.assertEqual(self.client.get('/api/phone/trash').json['songs'], [])

    def test_song_archived_after_listing_disappears_from_the_list(self):
        sid = self.lib_song('Meh', 'SP - Meh.wav')
        self.trashed('SP - Meh.mp3')
        self.env.db.execute('UPDATE songs SET is_archived=1 WHERE id=?', [sid])
        self.env.db.commit()
        self.assertEqual(self.client.get('/api/phone/trash').json['songs'], [])


# ────────────────────────── inventory ──────────────────────────
class InventoryTests(PhoneTestCase):
    def test_phone_tree_to_path(self):
        f = self.m.phone_tree_to_path
        self.assertEqual(f(TREE), '/sdcard/Music/Iris')
        self.assertEqual(f('content://com.android.externalstorage.documents/tree/1A2B-3C4D%3AMy%20Music%2FIris%20%C3%9F'),
                         '/storage/1A2B-3C4D/My Music/Iris \u00df')
        self.assertEqual(f('content://com.android.externalstorage.documents/tree/primary%3A'), '/sdcard')
        self.assertIsNone(f(None))
        self.assertIsNone(f('content://nothing/here'))

    def test_wanted_songs_include_unreviewed_and_needs_review_but_skip_archive(self):
        lib = self.lib_song('Lib', 'SP - Lib.wav')
        cr = self.lib_song('Rights', 'PV - Rights.wav', folder='Copyright Music')
        queued = self.lib_song('Queued', 'SP - Queued.wav', folder='Review Queue')
        needs = self.lib_song('Needs', 'SP - Needs.wav', folder='Needs Review')
        self.lib_song('Arch', 'SP - Arch.wav', is_archived=1)
        self.env.add_song('NoAudio', assigned_artist='Neutral')
        dup_path = str(self.env.library / 'SP - Lib.wav').upper()
        self.env.add_song('Lib again', audio_file_name='SP - Lib.wav', audio_file_path=dup_path, audio_file_present=1)
        wanted = self.m.phone_wanted_songs(self.env.db)
        self.assertEqual([(w['id'], w['copyright']) for w in wanted],
                         [(lib, False), (cr, True), (queued, False), (needs, False)])

    def test_counts_missing_on_phone_and_waiting_rescan(self):
        a = self.lib_song('A', 'SP - A.wav')
        b = self.lib_song('B', 'SP - B.wav')
        c = self.lib_song('C', 'SP - C.wav')
        self.env.db.execute("INSERT INTO app_metadata(key,value) VALUES(?,?)", [self.m.PHONE_PENDING_KEY, json.dumps(['sp - c'])])
        self.env.db.commit()
        summary = self.prime_inventory(files=['SP - A.flac'])
        self.assertEqual((summary['wanted'], summary['on_phone'], summary['missing'], summary['waiting_rescan']), (3, 1, 1, 1))
        inv = json.loads(self.env.metadata(self.m.PHONE_INVENTORY_KEY))
        self.assertEqual(inv['missing_ids'], [b])
        self.assertEqual(summary['root'], ROOT_ON_PHONE)
        self.assertNotIn('missing_ids', summary)

    def test_pending_clears_once_the_phone_reports_the_file(self):
        self.lib_song('C', 'SP - C.wav')
        self.env.db.execute("INSERT INTO app_metadata(key,value) VALUES(?,?)", [self.m.PHONE_PENDING_KEY, json.dumps(['sp - c'])])
        self.env.db.commit()
        summary = self.prime_inventory(files=['SP - C.flac'])
        self.assertEqual((summary['on_phone'], summary['missing'], summary['waiting_rescan']), (1, 0, 0))
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_PENDING_KEY)), [])

    def test_take_marker_is_part_of_the_identity_for_inventory(self):
        self.lib_song('A', 'SP - A.wav')
        self.lib_song('A', 'SP - A-.wav')
        summary = self.prime_inventory(files=['SP - A.flac'])
        self.assertEqual((summary['on_phone'], summary['missing']), (1, 1), "'SP - A-' is a different file from 'SP - A'")

    def test_legacy_artist_underscore_matches_normalized_phone_filename(self):
        self.lib_song('Weatherproof', 'PV_ Weatherproof [4caae94a-a10d-4200-be13-77e04ff4369e].wav')
        summary = self.prime_inventory(files=['PV - Weatherproof [4caae94a-a10d-4200-be13-77e04ff4369e].flac'])
        self.assertEqual((summary['on_phone'], summary['missing']), (1, 0))

    def test_recopy_queue_makes_an_on_phone_song_missing_again(self):
        sid = self.lib_song('A', 'SP - A.wav')
        self.env.db.execute("INSERT INTO app_metadata(key,value) VALUES(?,?)", [self.m.PHONE_RECOPY_KEY, json.dumps(['sp - a'])])
        self.env.db.commit()
        summary = self.prime_inventory(files=['SP - A.flac'])
        self.assertEqual(summary['missing'], 1)
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_INVENTORY_KEY))['missing_ids'], [sid])

    def test_changing_the_artist_of_a_song_on_the_phone_queues_a_recopy(self):
        sid = self.lib_song('A', 'SP - A.wav')
        self.prime_inventory(files=['SP - A.flac'])
        response = self.client.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Protest V'})
        self.assertIn(response.status_code, (200, 400, 409))
        queued = json.loads(self.env.metadata(self.m.PHONE_RECOPY_KEY) or '[]')
        self.assertTrue(queued, 'artist change should queue the file for re-copy so the phone gets the new artist tag')

    def test_odd_phone_file_lists_do_not_corrupt_inventory(self):
        self.lib_song('A', 'SP - A.wav')
        summary = self.prime_inventory(files=['', 'SP - A.FLAC', 'caf\u00e9/\u2713.mp3'])
        self.assertEqual(summary['on_phone'], 1)

    def test_non_string_file_entry_is_reported_not_swallowed_silently(self):
        self.lib_song('A', 'SP - A.wav')
        self.phone.set_payload(files=[123])
        code, body = self.sync()
        self.assertIn(code, (200, 502))
        if code == 502:
            self.assertTrue(body['error'])


# ────────────────────────── USB copy ──────────────────────────
class CopyTests(PhoneTestCase):
    def test_title_edit_queues_phone_metadata_refresh_without_renaming_audio(self):
        sid = self.lib_song('A', 'SP - A.wav')
        before = self.env.row(sid)
        payload = self.client.patch(f'/api/songs/{sid}', json={'title': 'A Different Name'}).json
        self.assertEqual(payload['title'], 'A Different Name')
        self.assertEqual(payload['audio_file_path'], before['audio_file_path'])
        self.assertTrue(Path(before['audio_file_path']).exists())
        recopy = json.loads(self.env.metadata(self.m.PHONE_TITLES_KEY))
        self.assertIn(self.m.phone_file_key('SP - A.wav'), recopy)
        summary = self.prime_inventory(files=['SP - A.flac'])
        self.assertEqual(summary['missing'], 0, 'title refresh does not recopy an existing recording')

    def test_sync_refreshes_queued_title_and_preserves_decisions(self):
        from unittest.mock import patch
        sid = self.lib_song('A', 'PV_ A.wav', assigned_artist='Protest V')
        self.client.patch(f'/api/songs/{sid}', json={'title': 'New Title'})
        self.phone.set_payload(files=['PV_ A.flac'], title_refresh=True)
        before = self.snap()
        with patch('phone_titles.update_title') as update:
            code, result = self.sync()
        self.assertEqual(code, 200)
        self.assertEqual(result['titles_updated'], [{'title': 'New Title'}])
        self.assertEqual(result['title_update_errors'], [])
        update.assert_called_once_with('/fake/adb', SERIAL, ROOT_ON_PHONE, 'PV_ A.flac', 'New Title', '/fake/ffmpeg')
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_TITLES_KEY)), [])
        self.assertEqual(self.snap(), before)

    def test_failed_title_refresh_is_retained_for_retry_and_reported(self):
        from unittest.mock import patch
        sid = self.lib_song('A', 'SP - A.wav')
        self.client.patch(f'/api/songs/{sid}', json={'title': 'New Title'})
        self.phone.set_payload(files=['SP - A.flac'], title_refresh=True)
        with patch('phone_titles.update_title', side_effect=RuntimeError('Phone unplugged')):
            code, result = self.sync()
        self.assertEqual(code, 200)
        self.assertIn('Phone unplugged', result['title_update_errors'][0]['error'])
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_TITLES_KEY)), ['sp - a'])
        self.assertEqual(result['last']['details']['title_update_errors'], result['title_update_errors'])

    def test_ambiguous_phone_files_are_never_guessed_for_title_update(self):
        from unittest.mock import patch
        sid = self.lib_song('A', 'SP - A.wav')
        self.client.patch(f'/api/songs/{sid}', json={'title': 'New Title'})
        self.phone.set_payload(files=['SP - A.flac', 'SP - A.wav'], title_refresh=True)
        with patch('phone_titles.update_title') as update:
            code, result = self.sync()
        update.assert_not_called()
        self.assertIn('Ambiguous', result['title_update_errors'][0]['error'])

    def test_old_phone_app_keeps_title_queued_without_touching_files(self):
        sid = self.lib_song('A', 'SP - A.wav')
        self.client.patch(f'/api/songs/{sid}', json={'title': 'New Title'})
        self.phone.set_payload(files=['SP - A.flac'])
        _, result = self.sync()
        self.assertIn('Update Iris', result['title_update_errors'][0]['error'])
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_TITLES_KEY)), ['sp - a'])

    def test_preconditions_each_refuse_with_a_clear_message(self):
        self.lib_song('A', 'SP - A.wav')
        self.use_fake_ffmpeg()

        def post():
            response = self.client.post('/api/phone/copy')
            return response.status_code, response.json['error']
        self.phone.devices = []
        self.assertEqual(post(), (409, 'Plug your phone in first.'))
        self.phone.devices = [(SERIAL, 'device')]
        self.assertEqual(post(), (409, 'Sync the phone first so Iris knows what is on it.'))
        self.prime_inventory(files=[])
        self.phone.devices = [('OTHER-PHONE', 'device')]
        self.assertEqual(post()[0], 409, 'inventory belongs to a different phone')
        self.phone.devices = [(SERIAL, 'device')]
        self.m.find_ffmpeg = lambda: None
        self.assertEqual(post(), (409, 'FFmpeg was not found on this PC.'))
        self.m.find_ffmpeg = lambda: '/fake/ffmpeg'
        self.prime_inventory(files=['SP - A.flac'])
        self.assertEqual(post(), (409, 'Nothing is missing on the phone.'))
        self.prime_inventory(files=[], root=None)
        self.assertEqual(post(), (409, 'Pick a music folder in the phone app first.'))
        self.assertEqual(self.phone.pushed, [])

    def test_copy_only_sends_what_is_missing_and_never_touches_files_already_on_the_phone(self):
        have = self.lib_song('Have', 'SP - Have.wav')
        need = self.lib_song('Need', 'SP - Need.wav')
        self.prime_inventory(files=['SP - Have.flac'])
        state = self.run_copy()
        self.assertEqual([d for d, _ in self.phone.pushed], [f'{ROOT_ON_PHONE}/SP - Need.flac'])
        self.assertEqual((state['done'], state['total'], state['errors']), (1, 1, []))
        self.assertEqual(state['copied'], ['SP - Need'])
        self.assertFalse([c for c in self.phone.calls if 'push' in c and 'Have' in ' '.join(c)])

    def test_copyright_songs_go_to_their_own_subfolder_and_mkdir_runs_once_per_folder(self):
        self.lib_song('One', 'SP - One.wav')
        self.lib_song('Two', 'SP - Two.wav')
        self.lib_song('Rights', 'PV - Rights.wav', folder='Copyright Music')
        self.prime_inventory()
        self.run_copy()
        dests = sorted(d for d, _ in self.phone.pushed)
        self.assertEqual(dests, [f'{ROOT_ON_PHONE}/Copyright Music/PV - Rights.flac', f'{ROOT_ON_PHONE}/SP - One.flac',
                                 f'{ROOT_ON_PHONE}/SP - Two.flac'])
        mkdirs = [c[-1] for c in self.phone.calls if 'shell' in c]
        self.assertEqual(sorted(mkdirs), sorted([f"mkdir -p '{ROOT_ON_PHONE}'", f"mkdir -p '{ROOT_ON_PHONE}/Copyright Music'"]))

    def test_mkdir_quotes_apostrophes_in_the_folder_name(self):
        self.lib_song('One', 'SP - One.wav')
        root = 'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FDevan%27s%20Iris'
        self.prime_inventory(root=root)
        self.run_copy()
        mkdir = [c[-1] for c in self.phone.calls if 'shell' in c][0]
        self.assertEqual(mkdir, "mkdir -p '/sdcard/Music/Devan'\\''s Iris'")

    def test_flac_encode_carries_title_and_artist_but_not_unassigned(self):
        self.lib_song('Tagged', 'SP - Tagged.wav', assigned_artist='Stillwater Pace')
        self.lib_song('Loose', 'x - Loose.wav', assigned_artist='Unassigned')
        self.prime_inventory()
        self.run_copy()
        cmds = {os.path.basename(c[c.index('-i') + 1]): c for c in self.phone.ffmpeg_cmds}
        tagged, loose = cmds['SP - Tagged.wav'], cmds['x - Loose.wav']
        self.assertIn('title=Tagged', tagged)
        self.assertIn('artist=Stillwater Pace', tagged)
        self.assertIn('flac', tagged)
        self.assertIn('title=Loose', loose)
        self.assertFalse([a for a in loose if a.startswith('artist=')])
        self.assertTrue(all(c[-1].endswith('next.flac') for c in self.phone.ffmpeg_cmds))

    def test_unicode_filenames_copy_with_their_names_intact(self):
        self.lib_song('Caf\u00e9', 'SP - Caf\u00e9 \u00d1and\u00fa \u2013 Remix.wav')
        self.prime_inventory()
        self.run_copy()
        self.assertEqual([d for d, _ in self.phone.pushed], [f'{ROOT_ON_PHONE}/SP - Caf\u00e9 \u00d1and\u00fa \u2013 Remix.flac'])

    def test_copy_normalizes_legacy_artist_separator_and_shows_clean_name(self):
        self.lib_song('Weatherproof', 'PV_ Weatherproof [4caae94a-a10d-4200-be13-77e04ff4369e].wav')
        self.prime_inventory()
        self.phone.push_gate = threading.Event()
        response = self.start_copy()
        self.assertEqual(response.status_code, 200, response.json)
        deadline = time.time() + 10
        while not any('push' in call for call in self.phone.calls) and time.time() < deadline:
            time.sleep(0.02)
        self.assertEqual(self.m.PHONE_COPY['current'], 'PV - Weatherproof')
        self.phone.push_gate.set()
        self.wait_copy()
        self.assertEqual([d for d, _ in self.phone.pushed],
                         [f'{ROOT_ON_PHONE}/PV - Weatherproof [4caae94a-a10d-4200-be13-77e04ff4369e].flac'])

    def test_phone_sync_removes_only_an_archived_song_file(self):
        self.lib_song('Keep Me', 'SP - Keep Me.wav')
        archived = self.lib_song('Bad Take', 'PV_ Bad Take [abc123].wav')
        response = self.client.post('/api/songs/archive', json={'song_ids': [archived], 'reason': 'Not for active catalog'})
        self.assertEqual(response.status_code, 200, response.json)
        self.phone.set_payload(files=['SP - Keep Me.flac', 'PV_ Bad Take [abc123].flac'])
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        self.assertEqual(self.phone.removed, [f'{ROOT_ON_PHONE}/PV_ Bad Take [abc123].flac'])
        self.assertEqual([song['id'] for song in body['archived_removed']], [archived])
        self.assertEqual(body['archive_remove_errors'], [])
        row = self.env.row(archived)
        self.assertTrue(row['is_archived'])
        self.assertIn('Archive', row['audio_file_path'])

    def test_phone_sync_leaves_a_name_shared_with_a_live_song_untouched(self):
        name = 'PV_ Shared [4caae94a-a10d-4200-be13-77e04ff4369e].wav'
        self.lib_song('Live Copy', name)
        archived = self.lib_song('Archived Copy', name, folder='Review Queue')
        response = self.client.post('/api/songs/archive', json={'song_ids': [archived], 'reason': 'Not for active catalog'})
        self.assertEqual(response.status_code, 200, response.json)
        self.phone.set_payload(files=['PV - Shared [4caae94a-a10d-4200-be13-77e04ff4369e].flac'])
        code, body = self.sync()
        self.assertEqual(code, 200, body)
        self.assertEqual(self.phone.removed, [])
        self.assertEqual(len(body['archive_remove_errors']), 1)
        self.assertIn('live Iris song', body['archive_remove_errors'][0]['error'])

    def test_each_failure_is_kept_with_its_title_and_the_rest_still_copy(self):
        self.lib_song('Bad Encode', 'SP - A bad.wav')
        self.lib_song('Bad Push', 'SP - B push.wav')
        self.lib_song('Fine', 'SP - C fine.wav')
        gone = self.lib_song('Gone', 'SP - D gone.wav')
        os.remove(self.env.row(gone)['audio_file_path'])
        self.prime_inventory()
        self.phone.ffmpeg_fail = {'SP - A bad.wav': 'Invalid data found when processing input'}
        self.phone.push_hook = lambda tmp, dest: (1, '', 'adb: failed to copy: No space left on device') if 'B push' in dest else (0, '', '')
        state = self.run_copy()
        errors = {e['title']: e['error'] for e in state['errors']}
        self.assertEqual(set(errors), {'Bad Encode', 'Bad Push', 'Gone'})
        self.assertIn('Invalid data', errors['Bad Encode'])
        self.assertIn('No space left', errors['Bad Push'])
        self.assertEqual(errors['Gone'], 'WAV not found on X:')
        self.assertEqual(state['copied'], ['SP - C fine'])
        self.assertEqual((state['done'], state['total']), (4, 4))
        last = json.loads(self.env.metadata(self.m.PHONE_COPY_LAST_KEY))
        self.assertEqual(len(last['errors']), 3, 'every error message survives a restart')
        pending = json.loads(self.env.metadata(self.m.PHONE_PENDING_KEY))
        self.assertEqual(pending, ['sp - c fine'], 'only what really copied counts as on the phone')

    def test_usb_dropping_mid_copy_reports_errors_and_ends_cleanly(self):
        for n in range(3):
            self.lib_song(f'S{n}', f'SP - S{n}.wav')
        self.prime_inventory()
        calls = {'n': 0}

        def drop(tmp, dest):
            calls['n'] += 1
            return (0, '', '') if calls['n'] == 1 else (1, '', 'error: no devices/emulators found')
        self.phone.push_hook = drop
        state = self.run_copy()
        self.assertFalse(state['running'])
        self.assertEqual(len(state['copied']), 1)
        self.assertEqual(len(state['errors']), 2)
        self.assertTrue(all('no devices' in e['error'] for e in state['errors']))
        self.assertTrue(state['finished_at'])
        self.assertFalse(os.path.exists(os.path.join(tempfile.gettempdir(), 'iris-phone-copy', 'next.flac')), 'scratch file cleaned up')

    def test_adb_exception_during_push_is_an_error_not_a_dead_worker(self):
        self.lib_song('One', 'SP - One.wav')
        self.lib_song('Two', 'SP - Two.wav')
        self.prime_inventory()

        def explode(tmp, dest):
            raise TimeoutError('adb push timed out')
        self.phone.push_hook = explode
        state = self.run_copy()
        self.assertEqual((state['done'], len(state['errors'])), (2, 2))
        self.assertIn('timed out', state['errors'][0]['error'])

    def test_mkdir_failure_blocks_the_push_and_is_reported(self):
        self.lib_song('One', 'SP - One.wav')
        self.prime_inventory()
        self.phone.mkdir_result = (1, '', 'mkdir: Read-only file system')
        state = self.run_copy()
        self.assertEqual(self.phone.pushed, [])
        self.assertIn('mkdir on phone failed', state['errors'][0]['error'])
        self.assertIn('Read-only', state['errors'][0]['error'])

    def test_cancel_stops_after_the_current_song(self):
        for n in range(3):
            self.lib_song(f'S{n}', f'SP - S{n}.wav')
        self.prime_inventory()
        self.phone.push_gate = threading.Event()
        response = self.start_copy()
        self.assertEqual(response.status_code, 200)
        deadline = time.time() + 10
        while not any('push' in c for c in self.phone.calls) and time.time() < deadline:
            time.sleep(0.02)
        self.assertTrue(self.client.delete('/api/phone/copy').json['cancel'])
        self.phone.push_gate.set()
        self.wait_copy()
        self.assertEqual(self.m.PHONE_COPY['done'], 1)
        self.assertEqual(len(self.phone.pushed), 1)
        self.assertFalse(self.m.PHONE_COPY['running'])

    def test_second_copy_while_running_is_refused(self):
        for n in range(2):
            self.lib_song(f'S{n}', f'SP - S{n}.wav')
        self.prime_inventory()
        self.phone.push_gate = threading.Event()
        self.assertEqual(self.start_copy().status_code, 200)
        again = self.client.post('/api/phone/copy')
        self.assertEqual((again.status_code, again.json['error']), (409, 'A copy is already running.'))
        self.phone.push_gate.set()
        self.wait_copy()

    def test_copied_songs_count_as_waiting_until_the_phone_rescans(self):
        a = self.lib_song('A', 'SP - A.wav')
        self.prime_inventory()
        self.run_copy()
        status = self.client.get('/api/phone_sync/status').json
        self.assertEqual(status['copy']['copied'], ['SP - A'])
        summary = self.prime_inventory(files=[])                  # phone has not rescanned yet
        self.assertEqual((summary['missing'], summary['waiting_rescan']), (0, 1), 'not re-sent while it waits for the rescan')
        summary = self.prime_inventory(files=['SP - A.flac'])     # now it shows up
        self.assertEqual((summary['on_phone'], summary['waiting_rescan']), (1, 0))

    def test_recopy_is_sent_again_and_then_cleared(self):
        self.lib_song('A', 'SP - A.wav')
        self.env.db.execute("INSERT INTO app_metadata(key,value) VALUES(?,?)", [self.m.PHONE_RECOPY_KEY, json.dumps(['sp - a'])])
        self.env.db.commit()
        self.prime_inventory(files=['SP - A.flac'])
        self.run_copy()
        self.assertEqual([d for d, _ in self.phone.pushed], [f'{ROOT_ON_PHONE}/SP - A.flac'])
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_RECOPY_KEY)), [])

    def test_changed_wav_keeps_its_phone_filename_and_copies_audio_losslessly(self):
        self.lib_song('A', 'SP - A.wav')
        self.env.db.execute("INSERT INTO app_metadata(key,value) VALUES(?,?)",
                            [self.m.PHONE_RECOPY_KEY, json.dumps(['sp - a'])])
        self.env.db.commit()
        self.prime_inventory(files=['SP - A.wav'])
        self.run_copy()
        self.assertEqual([destination for destination, _ in self.phone.pushed], [f'{ROOT_ON_PHONE}/SP - A.wav'])
        conversion = self.phone.ffmpeg_cmds[-1]
        self.assertEqual(conversion[conversion.index('-c:a') + 1], 'copy')
        self.assertEqual(conversion[conversion.index('-f') + 1], 'wav')

    def test_copy_never_changes_decisions_in_the_library(self):
        self.lib_song('A', 'SP - A.wav', review_status='active', is_standout=1, release_tracking_enabled=1, release_date='2026-11-06')
        self.lib_song('B', 'SP - B.wav', review_status='hold')
        self.prime_inventory()
        before = self.snap()
        self.run_copy()
        self.assertEqual(self.snap(), before)

    def test_get_reports_progress_shape(self):
        body = self.client.get('/api/phone/copy').json
        for key in ('running', 'cancel', 'done', 'total', 'current', 'errors', 'finished_at', 'copied'):
            self.assertIn(key, body)


if __name__ == '__main__':
    unittest.main(verbosity=2)
