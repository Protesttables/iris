"""Run from Iris root: python tools/test_clips.py. Never uses the live library or the real X: drive."""
import array
import io
import json
import math
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from flask import Flask
from app import find_ffmpeg
from clips import create_clips, slug, clean_part, timed_lines, srt_text, lrc_text
from studio import create_studio


class ClipTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix='iris-clips-test-')
        self.root = Path(self.folder.name)
        self.clips = self.root / 'Suno Clips'
        self.audio = self.root / 'original.wav'
        samples = array.array('h', (int(9000 * math.sin(i * .03)) for i in range(48000 * 6)))
        with wave.open(str(self.audio), 'wb') as output:
            output.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
            output.writeframes(samples.tobytes())
        self.db = sqlite3.connect(':memory:', check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute('CREATE TABLE songs(id INTEGER PRIMARY KEY,title,assigned_artist,version,audio_file_path,lyrics)')
        self.db.execute('INSERT INTO songs VALUES(1,?,?,?,?,?)', ['Reborn: With/The Lesson?', 'Stillwater Pace', 'v5', str(self.audio), ''])
        self.revealed = []
        project_db = str(self.root / 'studio.db')
        resolve = lambda row, db: row['audio_file_path'] if Path(row['audio_file_path']).is_file() else None
        self.app = Flask(__name__)
        self.app.register_blueprint(create_studio(lambda: self.db, resolve, find_ffmpeg, project_db))
        self.app.register_blueprint(create_clips(lambda: self.db, resolve, find_ffmpeg, project_db, str(self.clips),
                                                 lambda p: self.revealed.append(('file', p)),
                                                 lambda p: self.revealed.append(('folder', p))))
        self.client = self.app.test_client()

    def tearDown(self):
        self.db.close()
        self.folder.cleanup()

    def make_project(self, name='Verse', lyrics=None, start=1.0, end=4.0):
        info = self.client.get('/api/studio/songs/1').json
        if lyrics is None:
            lyrics = [dict(text='First line', time=1.5, end=2.4), dict(text='Second line', time=2.6)]
        response = self.client.post('/api/studio/projects', json=dict(
            song_id=1, fingerprint=info['fingerprint'], start=start, end=end, name=name, lyrics=lyrics))
        self.assertEqual(response.status_code, 200, response.json)
        return response.json['id']

    def sync(self, pid):
        response = self.client.post(f'/api/clips/{pid}/sync')
        self.assertEqual(response.status_code, 200, response.json)
        return response.json

    # ── naming ──
    def test_listing_filters_by_source_song(self):
        first = self.make_project('First song chorus')
        other = self.make_project('Other song chorus')
        with sqlite3.connect(self.root / 'studio.db') as conn:
            conn.execute('UPDATE projects SET song_id=2 WHERE id=?', [other])
        conn.close()
        response = self.client.get('/api/clips?song_id=1')
        self.assertEqual(response.status_code, 200)
        self.assertEqual([clip['id'] for clip in response.json['clips']], [first])
        self.assertEqual(self.client.get('/api/clips?song_id=999').json['clips'], [])
        self.assertEqual(len(self.client.get('/api/clips').json['clips']), 2)
        self.assertEqual(self.client.get('/api/clips?song_id=invalid').status_code, 400)

    def test_song_release_info_uses_current_source_song(self):
        self.db.execute('ALTER TABLE songs ADD COLUMN release_date TEXT')
        self.db.execute('ALTER TABLE songs ADD COLUMN release_tracking_enabled INTEGER DEFAULT 0')
        pid = self.make_project()
        clip = self.client.get(f'/api/clips/{pid}').json['clip']
        self.assertEqual(clip['song_release_date'], '')
        self.assertFalse(clip['song_release_planned'])
        self.db.execute("UPDATE songs SET release_date='2026-12-04', release_tracking_enabled=1 WHERE id=1")
        clip = self.client.get('/api/clips').json['clips'][0]
        self.assertEqual(clip['song_release_date'], '2026-12-04')
        self.assertTrue(clip['song_release_planned'])
        self.db.execute("UPDATE songs SET release_date=NULL WHERE id=1")
        clip = self.client.get(f'/api/clips/{pid}').json['clip']
        self.assertEqual(clip['song_release_date'], '')
        self.assertTrue(clip['song_release_planned'])

    def test_naming_is_safe(self):
        self.assertEqual(slug('Reborn With The Same Lesson — Stillwater Pace'), 'Reborn-With-The-Same-Lesson-Stillwater-Pace')
        self.assertEqual(slug('../../evil'), 'evil')
        self.assertEqual(slug('???'), 'clip')
        self.assertEqual(clean_part('a/b\\c:d*e?', 60, 'x'), 'abcde')
        self.assertEqual(clean_part('..', 60, 'Song 7'), 'Song 7')
        self.assertEqual(clean_part('CON', 60, 'x'), 'CON_')
        self.assertLessEqual(len(slug('x' * 500)), 60)

    # ── bundle ──
    def test_sync_builds_one_paired_folder(self):
        pid = self.make_project()
        clip = self.sync(pid)['clip']
        folder = self.clips / 'Reborn WithThe Lesson' / f'c{pid:04d}_Verse'
        self.assertEqual(clip['folder'], f'Reborn WithThe Lesson/c{pid:04d}_Verse')
        self.assertTrue(folder.is_dir(), list(self.clips.rglob('*')))
        names = sorted(p.name for p in folder.iterdir())
        stem = f'c{pid:04d}_Verse'
        self.assertEqual(names, sorted(['clip.json', stem + '.lrc', stem + '.srt', stem + '.wav']))
        with wave.open(str(folder / (stem + '.wav'))) as clipwav:
            self.assertEqual(clipwav.getnframes(), 3 * 48000)
        lrc = (folder / (stem + '.lrc')).read_text(encoding='utf-8')
        self.assertIn('[00:00.50]First line', lrc)   # relative to the clip start, not the song
        self.assertIn('[00:01.60]Second line', lrc)
        self.assertIn('[ti:Reborn: With/The Lesson?]', lrc)
        srt = (folder / (stem + '.srt')).read_text(encoding='utf-8')
        self.assertIn('00:00:00,500 --> 00:00:01,400', srt)
        self.assertIn('00:00:01,600 --> 00:00:03,000', srt)
        meta = json.loads((folder / 'clip.json').read_text(encoding='utf-8'))
        self.assertEqual(meta['code'], f'c{pid:04d}')
        self.assertEqual(meta['song']['id'], 1)
        self.assertEqual(meta['source']['start'], 1.0)
        self.assertEqual(clip['status'], 'cut')
        self.assertTrue(clip['audio'] and clip['lyrics_file'] and clip['lyrics_timed'])
        self.assertFalse(list(folder.glob('.*')), 'temp files must not be left behind')

    def test_incomplete_lyrics_never_written_and_stale_ones_removed(self):
        pid = self.make_project()
        self.sync(pid)
        stem = f'c{pid:04d}_Verse'
        folder = next(self.clips.rglob(stem))
        self.assertTrue((folder / (stem + '.lrc')).exists())
        info = self.client.get('/api/studio/songs/1').json
        self.client.post('/api/studio/projects', json=dict(
            id=pid, song_id=1, fingerprint=info['fingerprint'], start=1.0, end=4.0, name='Verse',
            lyrics=[dict(text='First line', time=1.5), dict(text='Untimed', time=None)]))
        result = self.sync(pid)
        self.assertFalse(result['lyrics_written'])
        self.assertFalse((folder / (stem + '.lrc')).exists())
        self.assertFalse((folder / (stem + '.srt')).exists())
        self.assertFalse(result['clip']['lyrics_timed'])

    def test_rename_moves_folder_and_every_paired_file(self):
        pid = self.make_project()
        self.sync(pid)
        old_stem = f'c{pid:04d}_Verse'
        folder = next(self.clips.rglob(old_stem))
        (folder / (old_stem + '.mp4')).write_bytes(b'video')
        info = self.client.get('/api/studio/songs/1').json
        self.client.post('/api/studio/projects', json=dict(
            id=pid, song_id=1, fingerprint=info['fingerprint'], start=1.0, end=4.0, name='Hook Cut',
            lyrics=[dict(text='First line', time=1.5)]))
        clip = self.sync(pid)['clip']
        new_stem = f'c{pid:04d}_Hook-Cut'
        new_folder = next(self.clips.rglob(new_stem))
        self.assertFalse(folder.exists())
        names = sorted(p.name for p in new_folder.iterdir())
        self.assertEqual(names, sorted(['clip.json', new_stem + '.lrc', new_stem + '.srt', new_stem + '.wav', new_stem + '.mp4']))
        self.assertTrue(clip['video'])
        self.assertTrue(all(f['matches'] for f in clip['files']))

    def test_stale_flag_after_edit(self):
        pid = self.make_project()
        clip = self.sync(pid)['clip']
        self.assertFalse(clip['stale'])
        self.db.commit()
        with sqlite3.connect(str(self.root / 'studio.db')) as conn:
            conn.execute("UPDATE projects SET updated_at = datetime('now','+5 minutes') WHERE id = ?", [pid])
        self.assertTrue(self.client.get(f'/api/clips/{pid}').json['clip']['stale'])

    def test_source_audio_change_blocks_sync(self):
        pid = self.make_project()
        with wave.open(str(self.audio), 'wb') as output:
            output.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
            output.writeframes(b'\x01\x00' * 48000 * 7)
        response = self.client.post(f'/api/clips/{pid}/sync')
        self.assertEqual(response.status_code, 400)
        self.assertIn('changed', response.json['error'])

    # ── video ──
    def test_attach_video_gets_the_clip_stem(self):
        pid = self.make_project()
        early = self.client.post(f'/api/clips/{pid}/video', data={'file': (io.BytesIO(b'v'), 'x.mp4')}, content_type='multipart/form-data')
        self.assertEqual(early.status_code, 400)
        self.sync(pid)
        ok = self.client.post(f'/api/clips/{pid}/video', data={'file': (io.BytesIO(b'video-bytes'), 'My Export Final(3).MP4')}, content_type='multipart/form-data')
        self.assertEqual(ok.status_code, 200, ok.json)
        stem = f'c{pid:04d}_Verse'
        folder = next(self.clips.rglob(stem))
        self.assertEqual((folder / (stem + '.mp4')).read_bytes(), b'video-bytes')
        self.assertTrue(ok.json['clip']['video'])
        dup = self.client.post(f'/api/clips/{pid}/video', data={'file': (io.BytesIO(b'new'), 'a.mp4')}, content_type='multipart/form-data')
        self.assertEqual(dup.status_code, 409)
        again = self.client.post(f'/api/clips/{pid}/video', data={'file': (io.BytesIO(b'new'), 'a.mp4'), 'replace': '1'}, content_type='multipart/form-data')
        self.assertEqual(again.status_code, 200)
        self.assertEqual((folder / (stem + '.mp4')).read_bytes(), b'new')
        bad = self.client.post(f'/api/clips/{pid}/video', data={'file': (io.BytesIO(b'x'), 'notes.exe')}, content_type='multipart/form-data')
        self.assertEqual(bad.status_code, 400)

    def test_tidy_renames_hand_dropped_video(self):
        pid = self.make_project()
        self.sync(pid)
        stem = f'c{pid:04d}_Verse'
        folder = next(self.clips.rglob(stem))
        (folder / 'CapCut final v2.mov').write_bytes(b'mov')
        result = self.client.post(f'/api/clips/{pid}/tidy').json
        self.assertEqual(result['renamed'], [['CapCut final v2.mov', stem + '.mov']])
        self.assertTrue((folder / (stem + '.mov')).exists())

    # ── posts ──
    def test_post_records_and_status(self):
        pid = self.make_project()
        self.sync(pid)
        put = lambda platform, **body: self.client.put(f'/api/clips/{pid}/posts/{platform}', json=body)
        self.assertEqual(put('myspace', state='posted').status_code, 404)
        self.assertEqual(put('youtube', state='live').status_code, 400)
        self.assertEqual(put('youtube', state='scheduled').status_code, 200)  # Incomplete plans are saved drafts.
        self.assertEqual(put('youtube', state='scheduled', scheduled_at='tomorrow').status_code, 400)
        self.assertEqual(put('x', state='posted', url='javascript:alert(1)').status_code, 400)
        r = put('youtube', state='scheduled', scheduled_at='2999-01-02T18:30')
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(r.json['clip']['status'], 'scheduled')
        self.assertFalse(r.json['clip']['overdue'])
        r = put('tiktok', state='scheduled', scheduled_at='2020-01-02T09:00')
        self.assertTrue(r.json['clip']['overdue'])
        r = put('tiktok', state='posted', posted_at='2026-10-06T09:05', url='https://www.tiktok.com/@x/video/1')
        self.assertEqual(r.json['clip']['posts']['tiktok']['state'], 'posted')
        self.assertFalse(r.json['clip']['overdue'])
        self.assertEqual(r.json['clip']['status'], 'scheduled', 'still pending on YouTube')
        r = self.client.delete(f'/api/clips/{pid}/posts/youtube')
        self.assertEqual(r.json['clip']['status'], 'posted')
        r = put('instagram', state='posted')   # posted_at defaults to now
        self.assertRegex(r.json['clip']['posts']['instagram']['posted_at'], r'^\d{4}-\d\d-\d\dT\d\d:\d\d$')
        folder = next(self.clips.rglob(f'c{pid:04d}_Verse'))
        meta = json.loads((folder / 'clip.json').read_text(encoding='utf-8'))
        self.assertEqual(sorted(meta['posts']), ['instagram', 'tiktok'])

    def test_ready_and_notes_and_status_ladder(self):
        pid = self.make_project()
        self.assertEqual(self.client.get(f'/api/clips/{pid}').json['clip']['status'], 'draft')
        self.sync(pid)
        self.assertEqual(self.client.get(f'/api/clips/{pid}').json['clip']['status'], 'cut')
        r = self.client.patch(f'/api/clips/{pid}', json=dict(ready=True, notes='Use the hook caption'))
        self.assertEqual(r.json['clip']['status'], 'ready')
        self.assertEqual(r.json['clip']['notes'], 'Use the hook caption')

    # ── explorer / safety ──
    def test_reveal(self):
        pid = self.make_project()
        self.assertEqual(self.client.post(f'/api/clips/{pid}/reveal').status_code, 404)
        self.sync(pid)
        self.assertEqual(self.client.post(f'/api/clips/{pid}/reveal').status_code, 200)
        kind, path = self.revealed[-1]
        self.assertEqual(kind, 'file')
        self.assertTrue(path.endswith(f'c{pid:04d}_Verse.wav'))
        Path(path).unlink()
        self.client.post(f'/api/clips/{pid}/reveal')
        self.assertEqual(self.revealed[-1][0], 'folder')
        self.assertEqual(self.client.post('/api/clips/reveal-root').status_code, 200)
        self.assertEqual(self.revealed[-1], ('folder', str(self.clips)))

    def test_tampered_folder_cannot_escape_root(self):
        pid = self.make_project()
        self.client.get('/api/clips')
        with sqlite3.connect(str(self.root / 'studio.db')) as conn:
            conn.execute("UPDATE projects SET folder = '../../outside', stem = 'x' WHERE id = ?", [pid])
        self.assertEqual(self.client.post(f'/api/clips/{pid}/reveal').status_code, 400)
        self.assertEqual(self.client.post(f'/api/clips/{pid}/sync').status_code, 400)

    def test_list_includes_unsaved_and_saved_clips_and_old_projects_survive(self):
        old = self.make_project('Old clip')
        new = self.make_project('New clip')
        self.sync(new)
        data = self.client.get('/api/clips').json
        by_id = {c['id']: c for c in data['clips']}
        self.assertEqual(by_id[old]['status'], 'draft')
        self.assertFalse(by_id[old]['in_library'])
        self.assertEqual(by_id[new]['status'], 'cut')
        self.assertEqual(data['platforms'], ['youtube', 'tiktok', 'x', 'instagram'])
        self.assertEqual(Path(data['root']), self.clips)

    def test_srt_ranges_do_not_overlap(self):
        rows = timed_lines(dict(start=10, end=20, lyrics=[dict(text='a', time=10, end=18), dict(text='b', time=12)]))
        self.assertEqual(rows[0][1], 2)   # clamped to the next line's start
        self.assertEqual(rows[1][1], 10)
        self.assertIsNone(timed_lines(dict(start=10, end=20, lyrics=[dict(text='a', time=9)])))
        self.assertIsNone(timed_lines(dict(start=10, end=20, lyrics=[dict(text='a', time=12), dict(text='b', time=11)])))


if __name__ == '__main__':
    unittest.main()
