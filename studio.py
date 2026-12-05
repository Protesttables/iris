"""Non-destructive Studio clips. Projects are separate from library metadata."""
import array
import json
import math
import os
import re
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
from collections import OrderedDict
from contextlib import closing

from flask import Blueprint, jsonify, request, send_file
from studio_alignment import LocalAligner
from clips import ensure_clip_schema


def create_studio(get_db, resolve_audio_path, find_ffmpeg, project_db, aligner=None):
    bp = Blueprint('studio', __name__, url_prefix='/api/studio')
    cache = OrderedDict()
    lock = threading.Lock()
    aligner = aligner or LocalAligner()
    jobs = OrderedDict()

    def run(command, timeout=90):
        result = subprocess.run(command, capture_output=True, timeout=timeout,
                                creationflags=0x08000000 if os.name == 'nt' else 0)
        if result.returncode:
            raise ValueError('Audio processing failed. Check that the source audio is readable.')
        return result.stdout

    def source(song_id):
        row = get_db().execute('SELECT * FROM songs WHERE id = ?', [song_id]).fetchone()
        if not row:
            raise LookupError('This song is no longer in the library.')
        # Do not repair or mutate library metadata from Studio.
        path = resolve_audio_path(row, None)
        if not path:
            raise LookupError('Source audio is missing. Reconnect its drive or run Library Scan.')
        stat = os.stat(path)
        fingerprint = f'{stat.st_size}:{stat.st_mtime_ns}'
        return dict(row), path, fingerprint

    def analysis(path, fingerprint):
        key = (path, fingerprint)
        with lock:
            if key in cache:
                cache.move_to_end(key)
                return cache[key]
        ffmpeg = find_ffmpeg()
        if not ffmpeg:
            raise ValueError('Studio needs FFmpeg. Iris could not find it on this PC.')
        probe = os.path.join(os.path.dirname(ffmpeg), 'ffprobe.exe' if os.name == 'nt' else 'ffprobe')
        duration = float(run([probe, '-v', 'error', '-show_entries', 'format=duration',
                              '-of', 'default=nw=1:nk=1', path], 20).strip())
        if not math.isfinite(duration) or not 0 < duration <= 7200:
            raise ValueError('Studio supports audio up to two hours long.')
        # Real audio envelope; bounded memory even for long songs.
        pcm = run([ffmpeg, '-v', 'error', '-i', path, '-map', '0:a:0', '-t', '7200',
                   '-ac', '1', '-ar', '4000', '-f', 's16le', '-'])
        samples = array.array('h')
        samples.frombytes(pcm)
        if not samples:
            raise ValueError('No audio samples could be read.')
        width = max(1, math.ceil(len(samples) / 2400))
        peaks = [max(abs(v) for v in samples[i:i + width]) / 32768
                 for i in range(0, len(samples), width)]
        result = {'duration': duration, 'peaks': peaks}
        with lock:
            cache[key] = result
            while len(cache) > 8:
                cache.popitem(last=False)
        return result

    def project_connection():
        conn = sqlite3.connect(project_db, timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute('''CREATE TABLE IF NOT EXISTS projects (
            id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL,
            title TEXT NOT NULL, artist TEXT NOT NULL, version TEXT NOT NULL,
            name TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL,
            fingerprint TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')
        with lock:
            columns = {row[1] for row in conn.execute('PRAGMA table_info(projects)')}
            if 'lyrics_json' not in columns:
                conn.execute("ALTER TABLE projects ADD COLUMN lyrics_json TEXT NOT NULL DEFAULT '[]'")
            if 'selection_stage' not in columns:
                conn.execute("ALTER TABLE projects ADD COLUMN selection_stage TEXT NOT NULL DEFAULT 'locked'")
            if 'created_at' not in columns:
                conn.execute("ALTER TABLE projects ADD COLUMN created_at TEXT")
                conn.execute("UPDATE projects SET created_at=updated_at WHERE created_at IS NULL")
            conn.commit()
        ensure_clip_schema(conn)
        return conn

    def lyric_lines(data, duration):
        lines = data.get('lyrics', [])
        if not isinstance(lines, list) or len(lines) > 1000:
            raise ValueError('Choose up to 1,000 lyric lines.')
        result = []
        for line in lines:
            if not isinstance(line, dict) or not isinstance(line.get('text'), str):
                raise ValueError('Each lyric line needs text.')
            text = line['text']
            if len(text) > 2000 or '\n' in text or '\r' in text:
                raise ValueError('Keep each lyric line on one line, under 2,000 characters.')
            timestamp = line.get('time')
            if timestamp is not None:
                if isinstance(timestamp, bool) or not isinstance(timestamp, (int, float)) or not math.isfinite(timestamp) or not 0 <= timestamp <= duration:
                    raise ValueError('Lyric timestamps must be within the full song.')
            item = {'text': text, 'time': timestamp}
            end = line.get('end')
            if end is not None:
                if isinstance(end, bool) or not isinstance(end, (int, float)) or not math.isfinite(end) or timestamp is None or not timestamp < end <= duration:
                    raise ValueError('Lyric ends must follow their start and be within the full song.')
                item['end'] = end
            result.append(item)
        return json.dumps(result, ensure_ascii=False)

    def selection(data, duration):
        try:
            start, end = float(data['start']), float(data['end'])
        except (KeyError, TypeError, ValueError):
            raise ValueError('Enter valid start and end times.')
        if not all(map(math.isfinite, [start, end])) or not 0 <= start < end <= duration + .001:
            raise ValueError('Choose a section inside the song, with end after start.')
        if end - start < .05:
            raise ValueError('Choose at least 0.05 seconds of audio.')
        return start, min(end, duration)

    def checked_source(data):
        try:
            song_id = int(data['song_id'])
        except (KeyError, ValueError, TypeError):
            raise ValueError('Choose a song first.')
        song, path, fingerprint = source(song_id)
        if data.get('fingerprint') != fingerprint:
            raise ValueError('Source audio changed. Reopen the song before saving or exporting.')
        info = analysis(path, fingerprint)
        start, end = selection(data, info['duration'])
        return song, path, fingerprint, start, end

    @bp.errorhandler(ValueError)
    def invalid(error):
        return jsonify(error=str(error)), 400

    @bp.errorhandler(LookupError)
    def missing(error):
        return jsonify(error=str(error)), 404

    @bp.errorhandler(subprocess.TimeoutExpired)
    def timeout(error):
        return jsonify(error='Audio processing took too long. Try a shorter source.'), 503

    @bp.errorhandler(OSError)
    def unavailable(error):
        return jsonify(error='Studio could not read or write a required file. Check drive availability and permissions.'), 503

    @bp.route('/songs/<int:song_id>')
    def song_info(song_id):
        song, path, fingerprint = source(song_id)
        return jsonify(song={k: song.get(k) for k in ['id', 'title', 'assigned_artist', 'version', 'lyrics']},
                       fingerprint=fingerprint, **analysis(path, fingerprint))

    @bp.route('/songs/<int:song_id>/suno-timing')
    def suno_timing(song_id):
        """Line timing pulled from Suno for this song (see import_suno_timing.py). 404 when there is none."""
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'suno_timing', f'{int(song_id)}.json')
        if not os.path.isfile(path):
            return jsonify(error='No Suno timing saved for this song.'), 404
        with open(path, encoding='utf-8') as handle:
            return jsonify(json.load(handle))

    @bp.route('/projects', methods=['GET', 'POST'])
    def projects():
        if request.method == 'GET':
            with closing(project_connection()) as conn:
                rows = [dict(row) for row in conn.execute('SELECT * FROM projects ORDER BY updated_at DESC, id DESC')]
                for row in rows:
                    row['lyrics'] = json.loads(row.pop('lyrics_json'))
                return jsonify(projects=rows)
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            raise ValueError('Invalid project data.')
        song, path, fingerprint, start, end = checked_source(data)
        lyrics = lyric_lines(data, analysis(path, fingerprint)['duration'])
        stage = data.get('selection_stage', 'locked')
        if stage not in ('start', 'end', 'locked'):
            raise ValueError('Invalid clip selection stage.')
        name = str(data.get('name') or 'Untitled clip').strip()[:120] or 'Untitled clip'
        with closing(project_connection()) as conn:
            values = [song['id'], song.get('title') or '', song.get('assigned_artist') or '',
                      song.get('version') or '', name, start, end, fingerprint]
            project_id = data.get('id')
            if project_id is not None:
                if not isinstance(project_id, int):
                    raise ValueError('Invalid project.')
                current = conn.execute('SELECT song_id, lyrics_json, selection_stage FROM projects WHERE id=?', [project_id]).fetchone()
                if not current or current['song_id'] != song['id']:
                    raise ValueError('Project not found for this song.')
                conn.execute('''UPDATE projects SET song_id=?, title=?, artist=?, version=?,
                    name=?, start=?, end=?, fingerprint=?, lyrics_json=?, selection_stage=?, updated_at=CURRENT_TIMESTAMP WHERE id=?''',
                             values + [lyrics if 'lyrics' in data else current['lyrics_json'],
                                       stage if 'selection_stage' in data else current['selection_stage'], project_id])
            else:
                project_id = conn.execute('''INSERT INTO projects
                    (song_id,title,artist,version,name,start,end,fingerprint,lyrics_json,selection_stage,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)''',
                                          values + [lyrics, stage]).lastrowid
            conn.commit()
            return jsonify(id=project_id)

    @bp.route('/alignment/status')
    def alignment_status():
        return jsonify(available=aligner.available())

    @bp.route('/alignment', methods=['POST'])
    def alignment_start():
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            raise ValueError('Invalid alignment data.')
        song, path, fingerprint, start, end = checked_source(data)
        if end - start > 600:
            raise ValueError('Align clips up to ten minutes long.')
        lines = data.get('text', '')
        if not isinstance(lines, str) or len(lines) > 100000:
            raise ValueError('Choose the lyrics for this clip first.')
        lines = [line.strip() for line in lines.splitlines() if line.strip()]
        if not lines or len(lines) > 1000 or any(len(line) > 2000 for line in lines):
            raise ValueError('Choose up to 1,000 lyric lines, under 2,000 characters each.')
        model = data.get('model', 'base')
        if model not in ('tiny', 'base', 'small', 'medium', 'large', 'large-v2', 'large-v3'):
            raise ValueError('Choose a supported alignment model.')
        language = data.get('language', '')
        if not isinstance(language, str) or not re.fullmatch(r'[a-z]{0,3}', language):
            raise ValueError('Choose a supported language.')
        job_id = uuid.uuid4().hex
        with lock:
            if any(job['status'] not in ('done', 'error') for job in jobs.values()):
                raise ValueError('An alignment is already running. Wait for it to finish.')
            jobs[job_id] = dict(status='preparing', message='Preparing the selected clip…',
                                result=None, error=None, start=start, end=end, fingerprint=fingerprint)
            while len(jobs) > 20:
                jobs.popitem(last=False)

        def update(**values):
            with lock:
                jobs[job_id].update(values)

        def worker():
            try:
                aligner.ensure_running()
                with tempfile.TemporaryDirectory(prefix='iris-align-') as folder:
                    clip = os.path.join(folder, 'clip.wav')
                    run([find_ffmpeg(), '-v', 'error', '-i', path, '-map', '0:a:0', '-vn',
                         '-af', f'atrim=start={start:.6f}:end={end:.6f},asetpts=PTS-STARTPTS',
                         '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', clip], 180)
                    remote_id = aligner.submit(clip, '\n'.join(lines), model, language, data.get('vocal_isolation') is True)
                deadline = time.monotonic() + 3600
                while time.monotonic() < deadline:
                    result = aligner.poll(remote_id)
                    if result.get('status') == 'error':
                        raise ValueError(result.get('error') or 'LRCGen alignment failed.')
                    if result.get('status') == 'done':
                        segments = (result.get('result') or {}).get('segments', [])
                        if len(segments) != len(lines):
                            raise ValueError('LRCGen could not match every lyric line. Check the clip lyrics or use Tap sync.')
                        aligned = []
                        previous = 0.0
                        span = end - start
                        nudged = 0
                        for number, (text, segment) in enumerate(zip(lines, segments), 1):
                            try:
                                relative = float(segment['start'])
                                finish = float(segment['end'])
                            except (KeyError, TypeError, ValueError):
                                raise ValueError(f'LRCGen gave no timing for line {number} ("{text[:40]}"). Retry or use Tap sync.')
                            if not math.isfinite(relative) or not math.isfinite(finish):
                                raise ValueError(f'LRCGen gave unusable timing for line {number} ("{text[:40]}"). Retry or use Tap sync.')
                            if relative >= span:
                                raise ValueError(f'Line {number} ("{text[:40]}") landed past the end of the clip. '
                                                 'It is probably not sung inside this selection. Remove it or widen the clip.')
                            # Small glitches are fixed in place: negative starts, lines that jump
                            # backwards, and zero-length lines. The blocks stay editable afterwards.
                            if relative < previous or finish <= relative or relative < 0:
                                nudged += 1
                            relative = max(relative, previous, 0.0)
                            if finish <= relative:
                                finish = relative + 0.4
                            finish = min(span, finish)
                            timestamp = round(start + relative, 3)
                            lyric_end = round(start + finish, 3)
                            if lyric_end <= timestamp:
                                raise ValueError(f'Line {number} ("{text[:40]}") has no room inside the clip. Widen the clip or use Tap sync.')
                            aligned.append(dict(text=text, time=timestamp, end=lyric_end))
                            previous = relative
                        # Whisper often overlaps line windows. Keep boxes separately editable.
                        for current, following in zip(aligned, aligned[1:]):
                            if following['time'] > current['time']:
                                current['end'] = min(current['end'], following['time'])
                        stat = os.stat(path)
                        if f'{stat.st_size}:{stat.st_mtime_ns}' != fingerprint:
                            raise ValueError('Source audio changed during alignment. Reopen the song and retry.')
                        update(status='done', message=('Alignment ready. Drag the lyric blocks to fine-tune.' if not nudged else
                                       f'Alignment ready. {nudged} line{"" if nudged == 1 else "s"} had odd timing and was adjusted, so check the blocks.'), result=aligned)
                        return
                    update(status=result.get('status', 'aligning'), message=result.get('message') or 'Aligning lyrics…')
                    time.sleep(1)
                raise ValueError('Alignment took too long. Restart LRCGen and retry.')
            except Exception as error:
                update(status='error', error=str(error), message='Alignment failed.')

        threading.Thread(target=worker, daemon=True).start()
        return jsonify(job_id=job_id), 202

    @bp.route('/alignment/<job_id>')
    def alignment_job(job_id):
        with lock:
            job = jobs.get(job_id)
            if job is None:
                raise LookupError('Alignment job not found. Retry alignment.')
            return jsonify(job)

    @bp.route('/export', methods=['POST'])
    def export():
        data = request.get_json(silent=True) or {}
        song, path, fingerprint, start, end = checked_source(data)
        # Decode and trim to sample boundaries, preserving source sample rate/channels.
        # Temporary output is never placed beside or written over the original.
        folder = tempfile.TemporaryDirectory(prefix='iris-clip-')
        output = os.path.join(folder.name, 'clip.wav')
        try:
            run([find_ffmpeg(), '-v', 'error', '-i', path, '-map', '0:a:0', '-vn',
                 '-af', f'atrim=start={start:.6f}:end={end:.6f},asetpts=PTS-STARTPTS',
                 '-c:a', 'pcm_s16le', output], 180)
            if not os.path.isfile(output) or os.path.getsize(output) <= 44:
                raise ValueError('No clip audio was produced.')
            stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_',
                          f"{song.get('title') or 'Song'} - {data.get('name') or 'clip'}")[:140].strip(' .')
            response = send_file(output, mimetype='audio/wav', as_attachment=True,
                                 conditional=False,
                                 download_name=f'{stem or "clip"} [{start:.1f}-{end:.1f}].wav')
            response.direct_passthrough = False
            response.call_on_close(folder.cleanup)
            return response
        except BaseException:
            folder.cleanup()
            raise

    return bp
