"""Clip library and release tracker.

Finished clips live on disk as one folder per clip, and every file for that clip
(audio, video, lyrics) shares one stem that starts with the clip's permanent code:

    <clips root>/<Song title>/c0042_<clip-name>/c0042_<clip-name>.wav|.mp4|.lrc|.srt|clip.json

The code is the clip's database id, so folder, filenames and database row cannot drift
apart. Video versions use the same stem plus a stable _v#### suffix.
Per-platform video posts live in clip_video_posts; clip_posts preserves legacy history.
Records only: nothing here posts, uploads, or reminds.
"""
import json
import math
import os
import re
import sqlite3
import subprocess
import threading
from contextlib import closing
from datetime import datetime

from flask import Blueprint, jsonify, request, send_file
from clip_video_versions import VideoVersions, ensure_video_schema, combined_posts, normalize_post, active_post

PLATFORMS = ('youtube', 'tiktok', 'x', 'instagram')
POST_STATES = ('scheduled', 'posted')
AUDIO_EXT = {'.wav', '.mp3', '.flac', '.m4a'}
VIDEO_EXT = {'.mp4', '.mov', '.mkv', '.webm', '.m4v'}
LYRIC_EXT = {'.lrc', '.srt'}
RESERVED = {'CON', 'PRN', 'AUX', 'NUL', *(f'COM{i}' for i in range(1, 10)), *(f'LPT{i}' for i in range(1, 10))}
CLIP_COLUMNS = (
    ('folder', "TEXT NOT NULL DEFAULT ''"),
    ('stem', "TEXT NOT NULL DEFAULT ''"),
    ('ready', 'INTEGER NOT NULL DEFAULT 0'),
    ('priority', 'INTEGER NOT NULL DEFAULT 0'),
    ('notes', "TEXT NOT NULL DEFAULT ''"),
    ('exported_at', "TEXT NOT NULL DEFAULT ''"),
    ('video_posts_migrated', 'INTEGER NOT NULL DEFAULT 0'),
)
_schema_lock = threading.Lock()


def ensure_clip_schema(conn):
    """Add the tracker's columns/tables. Safe to call repeatedly from any connection."""
    with _schema_lock:
        conn.execute('''CREATE TABLE IF NOT EXISTS clip_posts (
            id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, platform TEXT NOT NULL,
            state TEXT NOT NULL, scheduled_at TEXT NOT NULL DEFAULT '', posted_at TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(project_id, platform))''')
        columns = {row[1] for row in conn.execute('PRAGMA table_info(projects)')}
        if columns:
            for name, ddl in CLIP_COLUMNS:
                if name not in columns:
                    try:
                        conn.execute(f'ALTER TABLE projects ADD COLUMN {name} {ddl}')
                    except sqlite3.OperationalError as error:
                        if 'duplicate column' not in str(error).lower():
                            raise
        ensure_video_schema(conn)
        conn.commit()


# ── naming ──────────────────────────────────────────────────────────────────
def clip_code(project_id):
    return f'c{int(project_id):04d}'


def clean_part(text, limit, fallback):
    """A readable folder name: illegal Windows characters out, length capped."""
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '', str(text or ''))
    text = re.sub(r'\s+', ' ', text).strip(' .')[:limit].strip(' .')
    if not text:
        return fallback
    if text.split('.')[0].upper() in RESERVED:
        text += '_'
    return text


def slug(text, limit=60):
    value = re.sub(r'[^\w]+', '-', str(text or ''), flags=re.UNICODE).replace('_', '-')
    value = re.sub(r'-+', '-', value).strip('-')[:limit].strip('-')
    return value or 'clip'


def clip_stem(project):
    return f"{clip_code(project['id'])}_{slug(project['name'])}"


def clip_rel_folder(project):
    song_dir = clean_part(project['title'], 60, f"Song {project['song_id']}")
    return f"{song_dir}/{clip_stem(project)}"


# ── lyric files ─────────────────────────────────────────────────────────────
def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def timed_lines(project):
    """[(start, end, text)] relative to the clip start, or None unless every line is timed
    and inside the clip. A half-timed lyric file is worse than none, so it is never written."""
    lines = project.get('lyrics') or []
    if not lines:
        return None
    length = project['end'] - project['start']
    rows, previous = [], -1.0
    for line in lines:
        text = str(line.get('text') or '').strip()
        stamp = line.get('time')
        if not text or not number(stamp) or stamp < project['start'] or stamp >= project['end'] or stamp < previous:
            return None
        previous = stamp
        rows.append([stamp - project['start'], line.get('end'), text])
    for i, row in enumerate(rows):
        following = rows[i + 1][0] if i + 1 < len(rows) else length
        end = row[1] - project['start'] if number(row[1]) else following
        end = min(end, following if following > row[0] else length, length)
        if end <= row[0]:
            end = min(length, row[0] + .5)
        row[1] = end
    return [tuple(row) for row in rows]


def lrc_time(seconds):
    n = round(max(0, seconds) * 100)
    return f'{n // 6000:02d}:{n % 6000 // 100:02d}.{n % 100:02d}'


def srt_time(seconds):
    ms = round(max(0, seconds) * 1000)
    return f'{ms // 3600000:02d}:{ms % 3600000 // 60000:02d}:{ms % 60000 // 1000:02d},{ms % 1000:03d}'


def lrc_text(project, rows):
    length = project['end'] - project['start']
    head = [f"[ti:{project['title']}]", f"[ar:{project['artist'] or 'Unassigned'}]",
            f'[length:{int(length // 60)}:{int(length % 60):02d}]']
    return '\n'.join(head + [f'[{lrc_time(a)}]{c}' for a, _b, c in rows]) + '\n'


def srt_text(rows):
    return '\n'.join(f'{i}\n{srt_time(a)} --> {srt_time(b)}\n{c}\n' for i, (a, b, c) in enumerate(rows, 1))


def clean_datetime(value):
    value = str(value or '').strip()
    if not value:
        return ''
    try:
        return datetime.strptime(value, '%Y-%m-%dT%H:%M').strftime('%Y-%m-%dT%H:%M')
    except ValueError:
        raise ValueError('Use a valid date and time.')


def create_clips(get_db, resolve_audio_path, find_ffmpeg, project_db, clips_root, reveal_file, reveal_folder):
    bp = Blueprint('clips', __name__, url_prefix='/api/clips')
    root = os.path.abspath(clips_root)

    # ── db / paths ──
    def connect():
        conn = sqlite3.connect(project_db, timeout=15)
        conn.row_factory = sqlite3.Row
        ensure_clip_schema(conn)
        return conn

    def inside(path):
        base = os.path.normcase(os.path.realpath(root))
        target = os.path.normcase(os.path.realpath(path))
        return target == base or target.startswith(base + os.sep)

    def absolute(rel):
        path = os.path.join(root, *[part for part in rel.split('/') if part])
        if not inside(path):
            raise ValueError('That folder is outside the clips library.')
        return path

    def load(conn, project_id):
        row = conn.execute('SELECT * FROM projects WHERE id = ?', [project_id]).fetchone()
        if not row:
            raise LookupError('That clip no longer exists.')
        project = dict(row)
        project['lyrics'] = json.loads(project.pop('lyrics_json') or '[]')
        return project

    def posts_for(conn, project_id):
        return {row['platform']: dict(state=row['state'], scheduled_at=row['scheduled_at'],
                                      posted_at=row['posted_at'], url=row['url'], planned_title=row['planned_title'], description=row['description'], pinned_comment=row['pinned_comment'])
                for row in conn.execute('SELECT * FROM clip_posts WHERE project_id = ?', [project_id])}

    def scan(folder, stem):
        try:
            names = sorted(os.listdir(folder))
        except OSError:
            return None
        files = []
        for name in names:
            full = os.path.join(folder, name)
            if name.startswith('.') or not os.path.isfile(full):
                continue
            ext = os.path.splitext(name)[1].lower()
            kind = ('audio' if ext in AUDIO_EXT else 'video' if ext in VIDEO_EXT
                    else 'lyrics' if ext in LYRIC_EXT else 'data' if name == 'clip.json' else 'other')
            files.append(dict(name=name, kind=kind, size=os.path.getsize(full), matches=name.startswith(stem) or name == 'clip.json'))
        return files

    def describe(conn, project):
        song_row = get_db().execute('SELECT * FROM songs WHERE id = ?', [project['song_id']]).fetchone()
        song = dict(song_row) if song_row else {}
        folder_rel, stem = project['folder'], project['stem']
        files = scan(absolute(folder_rel), stem) if folder_rel else None
        have = lambda kind: bool(files) and any(f['kind'] == kind for f in files)
        versions = videos.list_for(conn, project, files or [])
        posts = combined_posts(versions) if versions else posts_for(conn, project['id'])
        now = datetime.now().strftime('%Y-%m-%dT%H:%M')
        states = [post['state'] for post in posts.values() if active_post(post)]
        audio, video = have('audio'), have('video')
        status = ('scheduled' if 'scheduled' in states else 'posted' if 'posted' in states
                  else 'ready' if project['ready'] else 'cut' if audio else 'draft')
        return dict(
            id=project['id'], code=clip_code(project['id']), name=project['name'], song_id=project['song_id'],
            title=project['title'], artist=project['artist'], version=project['version'],
            song_release_date=song.get('release_date') or '',
            song_release_planned=bool(song.get('release_tracking_enabled')),
            start=project['start'], end=project['end'], length=project['end'] - project['start'],
            ready=bool(project['ready']), priority=bool(project.get('priority')), notes=project['notes'], status=status, posts=posts,
            folder=folder_rel, stem=stem, in_library=bool(folder_rel), folder_exists=files is not None,
            audio=audio, video=video, videos=versions, video_count=len(versions), preferred_video_id=next((v['id'] for v in versions if v['preferred']), None), lyrics_file=have('lyrics'), lyrics_timed=timed_lines(project) is not None,
            files=files or [], exported_at=project['exported_at'], updated_at=project['updated_at'],
            stale=bool(project['exported_at']) and project['updated_at'] > project['exported_at'],
            overdue=any(p['state'] == 'scheduled' and p['scheduled_at'] and p['scheduled_at'] < now for p in posts.values()))

    def write_text(path, text):
        temp = os.path.join(os.path.dirname(path), '.' + os.path.basename(path) + '.tmp')
        with open(temp, 'w', encoding='utf-8', newline='\n') as handle:
            handle.write(text)
        os.replace(temp, path)

    def write_sidecar(conn, project):
        """clip.json: the folder describes itself, so it can be rebuilt without the database."""
        if not project['folder']:
            return
        folder = absolute(project['folder'])
        if not os.path.isdir(folder):
            return
        files = [f['name'] for f in (scan(folder, project['stem']) or []) if f['name'] != 'clip.json']
        write_text(os.path.join(folder, 'clip.json'), json.dumps({
            'id': project['id'], 'code': clip_code(project['id']), 'name': project['name'],
            'song': {'id': project['song_id'], 'title': project['title'], 'artist': project['artist'], 'version': project['version']},
            'source': {'start': project['start'], 'end': project['end'], 'length': project['end'] - project['start'],
                       'fingerprint': project['fingerprint'],
                       'note': 'Lyric times in the .lrc/.srt files are relative to the clip start; "lyrics" below are song-absolute.'},
            'lyrics': project['lyrics'], 'ready': bool(project['ready']), 'notes': project['notes'],
            'posts': posts_for(conn, project['id']), 'videos': videos.list_for(conn, project, scan(folder, project['stem']) or []),
            'video_posts_migrated': bool(conn.execute('SELECT video_posts_migrated FROM projects WHERE id=?', [project['id']]).fetchone()[0]), 'files': files,
            'exported_at': project['exported_at']}, ensure_ascii=False, indent=2))

    def run(command, timeout=180):
        result = subprocess.run(command, capture_output=True, timeout=timeout,
                                creationflags=0x08000000 if os.name == 'nt' else 0)
        if result.returncode:
            raise ValueError('Audio processing failed. Check that the source audio is readable.')

    @bp.errorhandler(ValueError)
    def invalid(error):
        return jsonify(error=str(error)), 400

    @bp.errorhandler(LookupError)
    def missing(error):
        return jsonify(error=str(error)), 404

    @bp.errorhandler(subprocess.TimeoutExpired)
    def timeout(error):
        return jsonify(error='Audio processing took too long. Try a shorter clip.'), 503

    @bp.errorhandler(OSError)
    def unavailable(error):
        return jsonify(error='Iris could not read or write the clips folder. Check that the X: drive is connected and the file is not open in another program.'), 503

    # ── routes ──
    @bp.route('/attention')
    def attention():
        # Read posting records only; do not scan media files for a nav badge.
        now = datetime.now().strftime('%Y-%m-%dT%H:%M:%S')
        with closing(connect()) as conn:
            if not conn.execute('PRAGMA table_info(projects)').fetchall():
                return jsonify(overdue=0)
            row = conn.execute('''SELECT COUNT(*) FROM (
                SELECT v.project_id, v.id AS video_id
                FROM clip_video_posts p JOIN clip_videos v ON v.id=p.video_id
                JOIN projects c ON c.id=v.project_id
                WHERE p.state='scheduled' AND datetime(p.scheduled_at) IS NOT NULL
                  AND p.scheduled_at < ?
                GROUP BY v.project_id, v.id
                UNION ALL
                SELECT p.project_id, NULL AS video_id FROM clip_posts p
                JOIN projects c ON c.id=p.project_id
                WHERE p.state='scheduled' AND datetime(p.scheduled_at) IS NOT NULL
                  AND p.scheduled_at < ?
                  AND NOT EXISTS (SELECT 1 FROM clip_videos v WHERE v.project_id=p.project_id)
                GROUP BY p.project_id
            )''', [now,now]).fetchone()
        return jsonify(overdue=row[0])

    @bp.route('')
    def listing():
        song_id = request.args.get('song_id', type=int)
        if 'song_id' in request.args and (song_id is None or song_id <= 0):
            return jsonify(error='Use a valid song ID.'), 400
        with closing(connect()) as conn:
            if not conn.execute('PRAGMA table_info(projects)').fetchall():
                return jsonify(root=root, root_exists=os.path.isdir(root), platforms=PLATFORMS, clips=[])
            rows = conn.execute('SELECT * FROM projects' + (' WHERE song_id = ?' if song_id is not None else '') +
                                ' ORDER BY updated_at DESC, id DESC', [song_id] if song_id is not None else []).fetchall()
            clips = []
            for row in rows:
                project = dict(row)
                project['lyrics'] = json.loads(project.pop('lyrics_json') or '[]')
                clips.append(describe(conn, project))
            needs = []
            if song_id is None:
                # Upcoming scheduled releases that have no clips yet, so the viewer can flag them.
                have = {r[0] for r in conn.execute('SELECT DISTINCT song_id FROM projects')}
                today = datetime.now().strftime('%Y-%m-%d')
                for s in get_db().execute(
                        "SELECT id, title, version, assigned_artist, release_date FROM songs "
                        "WHERE release_tracking_enabled=1 AND COALESCE(is_archived,0)=0 "
                        "AND release_date IS NOT NULL AND release_date >= ? ORDER BY release_date, title", [today]).fetchall():
                    if s['id'] not in have:
                        needs.append(dict(song_id=s['id'], title=s['title'], version=s['version'] or '',
                                          artist=s['assigned_artist'] or 'Unassigned', release_date=s['release_date']))
            return jsonify(root=root, root_exists=os.path.isdir(root), platforms=PLATFORMS, clips=clips, needs_clips=needs)

    @bp.route('/<int:project_id>')
    def one(project_id):
        with closing(connect()) as conn:
            return jsonify(clip=describe(conn, load(conn, project_id)))

    @bp.route('/<int:project_id>/sync', methods=['POST'])
    def sync(project_id):
        """Save the clip into the library: folder, audio, lyrics, and clip.json, all sharing one stem."""
        with closing(connect()) as conn:
            project = load(conn, project_id)
            song = get_db().execute('SELECT * FROM songs WHERE id = ?', [project['song_id']]).fetchone()
            if not song:
                raise LookupError('This song is no longer in the library.')
            source = resolve_audio_path(song, None)
            if not source:
                raise LookupError('Source audio is missing. Reconnect its drive or run Library Scan.')
            stat = os.stat(source)
            if f'{stat.st_size}:{stat.st_mtime_ns}' != project['fingerprint']:
                raise ValueError('The source audio changed since this clip was saved. Reopen it in Studio, check the boundaries, and save again.')
            ffmpeg = find_ffmpeg()
            if not ffmpeg:
                raise ValueError('Studio needs FFmpeg. Iris could not find it on this PC.')
            stem, rel = clip_stem(project), clip_rel_folder(project)
            folder = absolute(rel)
            old_rel = project['folder']
            if old_rel and old_rel != rel:
                old = absolute(old_rel)
                if os.path.isdir(old):
                    if os.path.exists(folder):
                        raise ValueError('A clip folder with the new name already exists. Pick a different clip name.')
                    os.makedirs(os.path.dirname(folder), exist_ok=True)
                    os.rename(old, folder)
                    if project['stem']:
                        for name in os.listdir(folder):
                            if name.startswith(project['stem']):
                                new_name = stem + name[len(project['stem']):]
                                os.rename(os.path.join(folder, name), os.path.join(folder, new_name))
                                conn.execute('UPDATE clip_videos SET filename=? WHERE project_id=? AND filename=?', [new_name, project_id, name])
                    try:
                        os.rmdir(os.path.dirname(old))  # only succeeds when the old song folder is empty
                    except OSError:
                        pass
            os.makedirs(folder, exist_ok=True)
            final = os.path.join(folder, stem + '.wav')
            temp = os.path.join(folder, f'.{stem}.rendering.wav')
            try:
                run([ffmpeg, '-v', 'error', '-y', '-i', source, '-map', '0:a:0', '-vn',
                     '-af', f"atrim=start={project['start']:.6f}:end={project['end']:.6f},asetpts=PTS-STARTPTS",
                     '-c:a', 'pcm_s16le', '-f', 'wav', temp])
                if not os.path.isfile(temp) or os.path.getsize(temp) <= 44:
                    raise ValueError('No clip audio was produced.')
                os.replace(temp, final)
            finally:
                if os.path.exists(temp):
                    os.remove(temp)
            rows = timed_lines(project)
            for ext, text in (('.lrc', lrc_text(project, rows) if rows else None), ('.srt', srt_text(rows) if rows else None)):
                path = os.path.join(folder, stem + ext)
                if text is not None:
                    write_text(path, text)
                elif os.path.exists(path):
                    os.remove(path)  # never leave lyrics that no longer match the audio
            conn.execute("UPDATE projects SET folder = ?, stem = ?, exported_at = datetime('now') WHERE id = ?",
                         [rel, stem, project_id])
            conn.commit()
            project = load(conn, project_id)
            write_sidecar(conn, project)
            return jsonify(clip=describe(conn, project), lyrics_written=bool(rows))

    @bp.route('/<int:project_id>', methods=['PATCH'])
    def update(project_id):
        data = request.get_json(silent=True) or {}
        with closing(connect()) as conn:
            load(conn, project_id)
            if 'ready' in data:
                conn.execute('UPDATE projects SET ready = ? WHERE id = ?', [1 if data['ready'] is True else 0, project_id])
            if 'notes' in data:
                conn.execute('UPDATE projects SET notes = ? WHERE id = ?', [str(data['notes'] or '')[:2000], project_id])
            if 'priority' in data:
                conn.execute('UPDATE projects SET priority = ? WHERE id = ?', [1 if data['priority'] is True else 0, project_id])
            conn.commit()
            project = load(conn, project_id)
            try:
                write_sidecar(conn, project)
            except OSError:
                pass
            return jsonify(clip=describe(conn, project))

    @bp.route('/<int:project_id>/posts/<platform>', methods=['PUT', 'DELETE'])
    def post_record(project_id, platform):
        with closing(connect()) as version_conn:
            project = load(version_conn, project_id)
            versions = videos.list_for(version_conn, project, scan(absolute(project['folder']), project['stem']) or [] if project['folder'] else [])
        if versions:
            preferred = next(v for v in versions if v['preferred'])
            return videos.post(project_id, preferred['id'], platform)
        if platform not in PLATFORMS:
            raise LookupError('Unknown platform.')
        with closing(connect()) as conn:
            load(conn, project_id)
            if request.method == 'DELETE':
                conn.execute('DELETE FROM clip_posts WHERE project_id = ? AND platform = ?', [project_id, platform])
            else:
                data = request.get_json(silent=True)
                if not isinstance(data, dict): raise ValueError('Choose a valid posting record.')
                current = posts_for(conn, project_id).get(platform, {})
                state, scheduled, posted, link, title, description, pinned_comment = normalize_post({**current, **data}, clean_datetime)
                conn.execute('''INSERT INTO clip_posts(project_id,platform,state,scheduled_at,posted_at,url,planned_title,description,pinned_comment)
                    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,platform) DO UPDATE SET
                    state=excluded.state,scheduled_at=excluded.scheduled_at,posted_at=excluded.posted_at,
                    url=excluded.url,planned_title=excluded.planned_title,description=excluded.description,pinned_comment=excluded.pinned_comment,updated_at=CURRENT_TIMESTAMP''',
                    [project_id, platform, state, scheduled, posted, link, title, description, pinned_comment])
            conn.commit()
            project = load(conn, project_id)
            try:
                write_sidecar(conn, project)
            except OSError:
                pass  # the record is saved; the sidecar catches up on the next sync
            return jsonify(clip=describe(conn, project))

    @bp.route('/<int:project_id>/reveal', methods=['POST'])
    def reveal(project_id):
        with closing(connect()) as conn:
            project = load(conn, project_id)
        if not project['folder']:
            raise LookupError('This clip is not in the library yet. Save it to the library from Studio first.')
        folder = absolute(project['folder'])
        if not os.path.isdir(folder):
            raise LookupError('This clip’s folder is missing from the clips library. Re-save it from Studio to rebuild it.')
        audio = os.path.join(folder, project['stem'] + '.wav')
        if os.path.isfile(audio):
            reveal_file(audio)
        else:
            reveal_folder(folder)
        return jsonify(ok=True)

    @bp.route('/reveal-root', methods=['POST'])
    def reveal_root():
        os.makedirs(root, exist_ok=True)
        reveal_folder(root)
        return jsonify(ok=True)

    @bp.route('/<int:project_id>/lyrics')
    def lyrics_text(project_id):
        with closing(connect()) as conn:
            project = load(conn, project_id)
        kind = request.args.get('format', 'lrc')
        if kind == 'text':
            # plain lines sung inside this clip, in order, no timestamps
            picked = [str(l.get('text') or '').strip() for l in (project.get('lyrics') or [])
                      if number(l.get('time')) and project['start'] <= l['time'] < project['end']]
            picked = [t for t in picked if t]
            if not picked:
                raise ValueError('No lyric lines are timed inside this clip yet. Time them in Studio first.')
            return jsonify(text='\n'.join(picked) + '\n')
        rows = timed_lines(project)
        if not rows:
            raise ValueError('This clip has no complete timestamped lyrics. Time every line in Studio first.')
        if kind not in ('lrc', 'srt'):
            raise ValueError('Choose lrc, srt or text.')
        return jsonify(text=lrc_text(project, rows) if kind == 'lrc' else srt_text(rows))

    @bp.route('/<int:project_id>/video/<path:name>')
    def watch_video(project_id, name):
        """Stream one of the clip's own video files so the app can play it (supports seeking)."""
        with closing(connect()) as conn:
            project = load(conn, project_id)
        if not project['folder'] or os.path.basename(name) != name or os.path.splitext(name)[1].lower() not in VIDEO_EXT:
            raise LookupError('That video is not part of this clip.')
        full = absolute(project['folder'] + '/' + name)
        if not os.path.isfile(full):
            raise LookupError('That video is not part of this clip.')
        return send_file(full, conditional=True, max_age=0)

    @bp.route('/<int:project_id>/video', methods=['POST'])
    def attach_video(project_id):
        upload = request.files.get('file')
        if not upload or not upload.filename:
            raise ValueError('Choose a video file.')
        ext = os.path.splitext(upload.filename)[1].lower()
        if ext not in VIDEO_EXT:
            raise ValueError('Choose an MP4, MOV, MKV, WEBM, or M4V video.')
        with closing(connect()) as conn:
            project = load(conn, project_id)
            if not project['folder'] or not os.path.isdir(absolute(project['folder'])):
                raise ValueError('Save this clip to the library first, then attach its video.')
            folder = absolute(project['folder'])
            target = os.path.join(folder, project['stem'] + ext)
            if os.path.exists(target) and request.form.get('replace') != '1':
                return jsonify(error='A video with this name is already attached.', exists=True), 409
            temp = os.path.join(folder, f".{project['stem']}.upload{ext}")
            try:
                upload.save(temp)
                os.replace(temp, target)
            finally:
                if os.path.exists(temp):
                    os.remove(temp)
            write_sidecar(conn, project)
            return jsonify(clip=describe(conn, project))

    @bp.route('/<int:project_id>/tidy', methods=['POST'])
    def tidy(project_id):
        """Videos dropped into the folder by hand get the clip's stem, so every file stays paired."""
        with closing(connect()) as conn:
            project = load(conn, project_id)
            if not project['folder'] or not os.path.isdir(absolute(project['folder'])):
                raise ValueError('This clip has no folder yet.')
            folder, stem, renamed = absolute(project['folder']), project['stem'], []
            for item in scan(folder, stem) or []:
                if item['kind'] != 'video' or item['matches']:
                    continue
                ext = os.path.splitext(item['name'])[1].lower()
                target, n = stem + ext, 2
                while os.path.exists(os.path.join(folder, target)):
                    target, n = f'{stem}_{n}{ext}', n + 1
                os.rename(os.path.join(folder, item['name']), os.path.join(folder, target))
                conn.execute('UPDATE clip_videos SET filename=? WHERE project_id=? AND filename=?', [target, project_id, item['name']])
                renamed.append([item['name'], target])
            write_sidecar(conn, project)
            return jsonify(clip=describe(conn, project), renamed=renamed)

    videos = VideoVersions(bp, connect, load, absolute, scan, describe, write_sidecar, find_ffmpeg, clean_datetime, reveal_file)

    def resolve_drag_video(project_id, video_id=None, filename=None):
        with closing(connect()) as conn:
            project = load(conn, project_id)
            if video_id is not None:
                video = videos.owned(conn, project_id, video_id)
                path = videos.full_path(project, video)
            else:
                if not project['folder']:
                    raise LookupError('Save this clip to the library first.')
                folder = absolute(project['folder'])
                names = {f['name'] for f in (scan(folder, project['stem']) or []) if f['kind'] == 'video'}
                if filename not in names:
                    raise LookupError('This video file is no longer in the clip folder.')
                path = os.path.join(folder, filename)
        if not inside(path) or not os.path.isfile(path):
            raise LookupError('This video file is missing from the clips library.')
        return os.path.abspath(path)

    bp.resolve_drag_video = resolve_drag_video
    return bp
