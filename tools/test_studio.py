"""Run from Iris root: python tools/test_studio.py. Never uses the live library."""
import array
import hashlib
import io
import math
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import unittest
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from flask import Flask
from app import find_ffmpeg
from studio import create_studio


class StudioTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix='iris-studio-test-')
        self.root = Path(self.folder.name)
        self.audio = self.root / 'original.wav'
        samples = array.array('h')
        for i in range(48000 * 4):
            samples.extend([int(10000 * math.sin(i * .025)), int(5000 * math.cos(i * .03))])
        self.pcm = samples.tobytes()
        with wave.open(str(self.audio), 'wb') as output:
            output.setparams((2, 2, 48000, 0, 'NONE', 'not compressed'))
            output.writeframes(self.pcm)
        self.original_hash = hashlib.sha256(self.audio.read_bytes()).hexdigest()
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.execute('CREATE TABLE songs(id INTEGER PRIMARY KEY,title,assigned_artist,version,audio_file_path,lyrics)')
        self.db.execute('INSERT INTO songs VALUES(1,?,?,?,?,?)', ['Source title', 'Artist', 'v5', str(self.audio), 'Unchanged lyrics'])
        self.app = Flask(__name__)
        self.app.register_blueprint(create_studio(lambda: self.db,
            lambda row, db: row['audio_file_path'] if Path(row['audio_file_path']).is_file() else None,
            find_ffmpeg, str(self.root / 'studio.db')))
        self.client = self.app.test_client()

    def tearDown(self):
        self.db.close()
        self.folder.cleanup()

    def payload(self):
        response = self.client.get('/api/studio/songs/1')
        self.assertEqual(response.status_code, 200, response.json)
        self.assertAlmostEqual(response.json['duration'], 4, places=2)
        self.assertGreater(max(response.json['peaks']), .1)
        return dict(song_id=1, fingerprint=response.json['fingerprint'], start=.6, end=2.1, name='Verse')

    def test_export_exact_audio_and_source_preservation(self):
        response = self.client.post('/api/studio/export', json=self.payload())
        self.assertEqual(response.status_code, 200, response.data[:500])
        with wave.open(io.BytesIO(response.data), 'rb') as clip:
            self.assertEqual(clip.getnchannels(), 2)
            self.assertEqual(clip.getframerate(), 48000)
            self.assertEqual(clip.getnframes(), 72000)
            self.assertEqual(clip.readframes(72000), self.pcm[28800 * 4:100800 * 4])
        response.close()
        self.assertEqual(hashlib.sha256(self.audio.read_bytes()).hexdigest(), self.original_hash)
        self.assertEqual(self.db.execute('SELECT lyrics FROM songs').fetchone()[0], 'Unchanged lyrics')

    def test_save_update_and_reopen(self):
        payload = self.payload()
        response = self.client.post('/api/studio/projects', json=payload)
        self.assertEqual(response.status_code, 200)
        payload['id'] = response.json['id']
        payload['start'] = .7
        self.assertEqual(self.client.post('/api/studio/projects', json=payload).status_code, 200)
        projects = self.client.get('/api/studio/projects').json['projects']
        self.assertEqual(len(projects), 1)
        self.assertEqual(projects[0]['start'], .7)
        self.assertEqual(projects[0]['song_id'], 1)
        self.assertEqual(projects[0]['version'], 'v5')

    def test_invalid_bounds_and_changed_source_are_rejected(self):
        payload = self.payload()
        for start, end in [(-1, 2), (2, 1), (0, 5), (1, 1), (float('nan'), 2)]:
            self.assertEqual(self.client.post('/api/studio/export', json={**payload, 'start': start, 'end': end}).status_code, 400)
        payload['fingerprint'] = 'old-source'
        self.assertEqual(self.client.post('/api/studio/projects', json=payload).status_code, 400)
        self.assertEqual(self.client.post('/api/studio/export', json=payload).status_code, 400)

    def test_missing_sources_and_bad_project_ids(self):
        payload = self.payload()
        self.assertEqual(self.client.get('/api/studio/songs/999').status_code, 404)
        self.assertEqual(self.client.post('/api/studio/projects', json={**payload, 'id': 999}).status_code, 400)
        self.audio.unlink()
        self.assertEqual(self.client.get('/api/studio/songs/1').status_code, 404)

    def test_lyrics_persist_in_song_coordinates_and_old_client_preserves_them(self):
        payload = self.payload()
        payload.update(lyrics=[{'text': 'First line', 'time': .8}, {'text': 'Second line', 'time': 1.9},
                               {'text': 'Not timed yet', 'time': None}], selection_stage='end')
        saved = self.client.post('/api/studio/projects', json=payload)
        self.assertEqual(saved.status_code, 200)
        legacy = self.payload()
        legacy.update(id=saved.json['id'], start=1.0)
        self.assertEqual(self.client.post('/api/studio/projects', json=legacy).status_code, 200)
        project = self.client.get('/api/studio/projects').json['projects'][0]
        self.assertEqual(project['lyrics'], payload['lyrics'])
        self.assertEqual(project['selection_stage'], 'end')
        self.assertEqual(project['start'], 1.0)
        self.assertEqual(self.client.get('/api/studio/songs/1').json['song']['lyrics'], 'Unchanged lyrics')
        invalid = {**payload, 'lyrics': [{'text': 'Bad timestamp', 'time': float('nan')}]}
        self.assertEqual(self.client.post('/api/studio/projects', json=invalid).status_code, 400)

    def test_old_project_database_migrates_without_losing_clips(self):
        with sqlite3.connect(self.root / 'studio.db') as conn:
            conn.execute('''CREATE TABLE projects(id INTEGER PRIMARY KEY,song_id INTEGER,title TEXT,
                artist TEXT,version TEXT,name TEXT,start REAL,end REAL,fingerprint TEXT,updated_at TEXT)''')
            conn.execute("INSERT INTO projects VALUES(7,1,'Original title','Artist','v5','Saved clip',.5,2,'source','2026-10-03')")
        conn.close()
        response = self.client.get('/api/studio/projects')
        self.assertEqual(response.status_code, 200)
        project = response.json['projects'][0]
        self.assertEqual(project['id'], 7)
        self.assertEqual(project['name'], 'Saved clip')
        self.assertEqual(project['start'], .5)
        self.assertEqual(project['lyrics'], [])
        self.assertEqual(project['selection_stage'], 'locked')

    def test_alignment_trims_audio_and_rebases_start_and_end(self):
        class Aligner:
            def available(self): return True
            def ensure_running(self): pass
            def submit(engine, clip, lyrics, model, language, isolation):
                with wave.open(clip) as audio:
                    engine.frames = audio.getnframes()
                    engine.rate = audio.getframerate()
                engine.lyrics = lyrics
                return 'test'
            def poll(self, job):
                return {'status': 'done', 'result': {'segments': [
                    {'start': .1, 'end': .4, 'text': 'One'}, {'start': .7, 'end': 1.2, 'text': 'Two'}]}}
        engine = Aligner()
        app = Flask('alignment-test')
        app.register_blueprint(create_studio(lambda:self.db,lambda row,db:row['audio_file_path'],
                                             find_ffmpeg,str(self.root / 'aligned.db'),engine))
        client = app.test_client()
        payload = self.payload()
        reply = client.post('/api/studio/alignment',json={**payload,'text':'One\nTwo','vocal_isolation':True})
        self.assertEqual(reply.status_code,202,reply.json)
        for _ in range(300):
            job = client.get('/api/studio/alignment/'+reply.json['job_id']).json
            if job['status'] in ('done','error'): break
            time.sleep(.01)
        self.assertEqual(job['status'],'done',job)
        self.assertEqual(engine.frames,24000)
        self.assertEqual(engine.rate,16000)
        self.assertEqual(engine.lyrics,'One\nTwo')
        self.assertEqual(job['result'],[{'text':'One','time':.7,'end':1.0},{'text':'Two','time':1.3,'end':1.8}])
        saved = client.post('/api/studio/projects',json={**payload,'lyrics':job['result']})
        self.assertEqual(saved.status_code,200,saved.json)
        self.assertEqual(client.get('/api/studio/projects').json['projects'][0]['lyrics'],job['result'])
        self.assertEqual(hashlib.sha256(self.audio.read_bytes()).hexdigest(),self.original_hash)
        self.assertEqual(client.post('/api/studio/projects',json={**payload,'lyrics':[{'text':'One','time':1,'end':.5}]}).status_code,400)

    def _run_alignment(self, segments, text='One\nTwo'):
        class Aligner:
            def available(self): return True
            def ensure_running(self): pass
            def submit(engine, *args): return 'test'
            def poll(engine, job): return {'status': 'done', 'result': {'segments': segments}}
        app = Flask('alignment-glitch-test')
        app.register_blueprint(create_studio(lambda:self.db,lambda row,db:row['audio_file_path'],
                                             find_ffmpeg,str(self.root / 'glitch.db'),Aligner()))
        client = app.test_client()
        reply = client.post('/api/studio/alignment',json={**self.payload(),'text':text})
        self.assertEqual(reply.status_code,202,reply.json)
        for _ in range(300):
            job = client.get('/api/studio/alignment/'+reply.json['job_id']).json
            if job['status'] in ('done','error'): return job
            time.sleep(.01)

    def test_alignment_repairs_small_timing_glitches(self):
        job = self._run_alignment([{'start': .5, 'end': .5}, {'start': .2, 'end': .3}])
        self.assertEqual(job['status'], 'done', job)
        first, second = job['result']
        self.assertGreater(first['end'], first['time'])
        self.assertGreaterEqual(second['time'], first['time'])
        self.assertGreater(second['end'], second['time'])
        self.assertIn('adjusted', job['message'])

    def test_alignment_names_a_line_that_is_not_in_the_clip(self):
        job = self._run_alignment([{'start': .1, 'end': .4}, {'start': 99, 'end': 100}])
        self.assertEqual(job['status'], 'error')
        self.assertIn('Line 2', job['error'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
