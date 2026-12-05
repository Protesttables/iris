"""Video versions of a saved sound clip. Existing files and legacy posts are preserved."""
import io
import json
import os
import shutil
import subprocess
import uuid
from datetime import datetime
from contextlib import closing
from functools import lru_cache
from flask import jsonify, request, send_file

VIDEO_EXT = {'.mp4', '.mov', '.mkv', '.webm', '.m4v'}
PLATFORMS = ('youtube', 'tiktok', 'x', 'instagram')

def ensure_video_schema(conn):
    conn.execute('''CREATE TABLE IF NOT EXISTS clip_videos (
        id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, filename TEXT NOT NULL,
        name TEXT NOT NULL, preferred INTEGER NOT NULL DEFAULT 0, duration REAL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(project_id, filename))''')
    columns = {row[1] for row in conn.execute('PRAGMA table_info(clip_videos)')}
    if 'file_identity' not in columns:
        conn.execute("ALTER TABLE clip_videos ADD COLUMN file_identity TEXT NOT NULL DEFAULT ''")
    if 'used' not in columns:
        conn.execute("ALTER TABLE clip_videos ADD COLUMN used INTEGER NOT NULL DEFAULT 0")
    conn.execute('''CREATE UNIQUE INDEX IF NOT EXISTS clip_video_preferred
        ON clip_videos(project_id) WHERE preferred = 1''')
    conn.execute('''CREATE TABLE IF NOT EXISTS clip_video_posts (
        id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL, platform TEXT NOT NULL,
        state TEXT NOT NULL, scheduled_at TEXT NOT NULL DEFAULT '', posted_at TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(video_id, platform))''')
    for table in ('clip_posts', 'clip_video_posts'):
        columns = {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}
        for name in ('planned_title', 'description', 'pinned_comment'):
            if name not in columns: conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} TEXT NOT NULL DEFAULT ''")


def active_post(post):
    return post['state'] == 'posted' or (post['state'] == 'scheduled' and bool(post['scheduled_at']))

def normalize_post(data, clean_date):
    if not isinstance(data, dict): raise ValueError('Choose a valid posting record.')
    state = data.get('state', 'none')
    if state not in ('none', 'scheduled', 'posted'): raise ValueError('Choose not planned, scheduled, or posted.')
    scheduled, posted = clean_date(data.get('scheduled_at')), clean_date(data.get('posted_at'))
    if state == 'posted' and not posted: posted = datetime.now().strftime('%Y-%m-%dT%H:%M')
    link = str(data.get('url') or '').strip()
    if link and (len(link) > 500 or not link.lower().startswith(('http://', 'https://'))):
        raise ValueError('Paste the full post link, starting with https://.')
    title, description = str(data.get('planned_title') or ''), str(data.get('description') or '')
    if len(title) > 300 or len(description) > 10000: raise ValueError('Use up to 300 characters for the title and 10,000 for the description.')
    pinned_comment = str(data.get('pinned_comment') or '')
    if len(pinned_comment) > 10000: raise ValueError('Use up to 10,000 characters for the pinned comment.')
    return state, scheduled, posted, link, title, description, pinned_comment

def combined_posts(versions):
    """Compatibility summary; individual records always remain with their video."""
    result = {}
    for video in versions:
        for platform, post in video['posts'].items():
            if not active_post(post): continue
            old = result.get(platform)
            if old is None or (post['state'] == 'scheduled' and
                    (old['state'] != 'scheduled' or post['scheduled_at'] < old['scheduled_at'])):
                result[platform] = post
    return result

class VideoVersions:
    def __init__(self, bp, connect, load, absolute, scan, describe, sidecar, ffmpeg, clean_date, reveal_file=None):
        self.connect, self.load, self.absolute, self.scan = connect, load, absolute, scan
        self.reveal_file = reveal_file
        self.describe, self.sidecar, self.ffmpeg, self.clean_date = describe, sidecar, ffmpeg, clean_date
        bp.add_url_rule('/<int:project_id>/videos', view_func=self.attach, endpoint="video_versions_attach", methods=['POST'])
        bp.add_url_rule('/<int:project_id>/videos/<int:video_id>', view_func=self.update, endpoint="video_versions_update", methods=['PATCH'])
        bp.add_url_rule('/<int:project_id>/videos/<int:video_id>/file', view_func=self.replace, endpoint="video_versions_replace", methods=['POST'])
        bp.add_url_rule('/<int:project_id>/videos/<int:video_id>/posts/<platform>', view_func=self.post, endpoint="video_versions_post", methods=['PUT', 'DELETE'])
        bp.add_url_rule('/<int:project_id>/videos/<int:video_id>/thumbnail', view_func=self.thumbnail, endpoint="video_versions_thumbnail")
        bp.add_url_rule('/<int:project_id>/videos/<int:video_id>/reveal', view_func=self.reveal, endpoint="video_versions_reveal", methods=['POST'])

    def posts(self, conn, video_id):
        return {row['platform']:dict(state=row['state'], scheduled_at=row['scheduled_at'],
                  posted_at=row['posted_at'],url=row['url'],planned_title=row['planned_title'],description=row['description'],pinned_comment=row['pinned_comment']) for row in conn.execute(
                  'SELECT * FROM clip_video_posts WHERE video_id=?', [video_id])}

    def duration(self, path):
        ffmpeg=self.ffmpeg()
        if not ffmpeg: return None
        probe=os.path.join(os.path.dirname(ffmpeg), 'ffprobe.exe' if os.name=='nt' else 'ffprobe')
        if not os.path.isfile(probe): probe=shutil.which('ffprobe')
        if not probe: return None
        try:
            result=subprocess.run([probe,'-v','error','-show_entries','format=duration','-of','json',path],
                capture_output=True,timeout=15,creationflags=0x08000000 if os.name=='nt' else 0)
            value=float(json.loads(result.stdout).get('format',{}).get('duration',0))
            return value if 0<value<1000000 else None
        except (OSError,ValueError,subprocess.TimeoutExpired): return None

    def file_identity(self, path):
        """A rename keeps the filesystem ID, size and modification time.

        Never infer identity from duration or a filename suffix: different edits
        of the same sound clip often have identical durations.
        """
        try:
            stat = os.stat(path)
            if not stat.st_ino: return ''
            return f'{stat.st_dev}:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}'
        except OSError:
            return ''

    def list_for(self, conn, project, files):
        video_files=[f for f in files if f['kind']=='video']
        names={f['name'] for f in video_files}
        identities={f['name']:self.file_identity(self.absolute(project['folder']+'/'+f['name'])) for f in video_files}
        registered={row['filename']:dict(row) for row in conn.execute(
            'SELECT * FROM clip_videos WHERE project_id=?', [project['id']])}
        missing=[row for name,row in registered.items() if name not in names]
        for file in video_files:
            identity=identities[file['name']]
            row=registered.get(file['name'])
            if row:
                if row['file_identity']!=identity:
                    conn.execute('UPDATE clip_videos SET file_identity=? WHERE id=?',[identity,row['id']])
                continue
            matches=[row for row in missing if identity and row['file_identity']==identity]
            if len(matches)==1 and list(identities.values()).count(identity)==1:
                row=matches[0]
                conn.execute('UPDATE clip_videos SET filename=? WHERE id=?',[file['name'],row['id']])
                missing.remove(row)
                continue
            label=os.path.splitext(file['name'])[0]
            if label.startswith(project['stem']): label=label[len(project['stem']):].strip('_ -')
            count=conn.execute('SELECT COUNT(*) FROM clip_videos WHERE project_id=?',[project['id']]).fetchone()[0]
            label=label[:120] or f'Video {count+1}'
            conn.execute('INSERT OR IGNORE INTO clip_videos(project_id,filename,name,duration,file_identity) VALUES(?,?,?,?,?)',
                [project['id'],file['name'],label,self.duration(self.absolute(project['folder']+'/'+file['name'])),identity])
        rows=conn.execute('SELECT * FROM clip_videos WHERE project_id=? ORDER BY id',[project['id']]).fetchall()
        if rows and not any(row['preferred'] for row in rows):
            chosen=next((f for f in video_files if '_FINAL' in f['name'].upper() and f['matches']),
                         next((f for f in video_files if f['matches']),video_files[0] if video_files else None))
            preferred=next((r for r in rows if chosen and r['filename']==chosen['name']), rows[0])
            conn.execute('UPDATE clip_videos SET preferred=1 WHERE id=?',[preferred['id']])
        migrated=conn.execute('SELECT video_posts_migrated FROM projects WHERE id=?',[project['id']]).fetchone()[0]
        if rows and not migrated:
            preferred=conn.execute('SELECT id FROM clip_videos WHERE project_id=? AND preferred=1',[project['id']]).fetchone()[0]
            conn.execute('''INSERT OR IGNORE INTO clip_video_posts(video_id,platform,state,scheduled_at,posted_at,url,updated_at,planned_title,description,pinned_comment)
                SELECT ?,platform,state,scheduled_at,posted_at,url,updated_at,planned_title,description,pinned_comment FROM clip_posts WHERE project_id=?''',
                [preferred,project['id']])
            conn.execute('UPDATE projects SET video_posts_migrated=1 WHERE id=?',[project['id']])
        conn.commit()
        file_map={f['name']:f for f in video_files}
        result=[]
        for row in conn.execute('SELECT * FROM clip_videos WHERE project_id=? ORDER BY created_at DESC,id DESC',[project['id']]):
            item=dict(row); item.pop('file_identity',None); item['preferred']=bool(item['preferred']);item['used']=bool(item.get('used'));item['posts']=self.posts(conn,row['id'])
            item['exists']=row['filename'] in file_map;item['size']=file_map.get(row['filename'],{}).get('size',0)
            item['mtime']=str(os.stat(self.absolute(project['folder']+'/'+row['filename'])).st_mtime_ns) if item['exists'] else ''
            states=[p['state'] for p in item['posts'].values() if active_post(p)]
            item['status']='scheduled' if 'scheduled' in states else 'posted' if states else 'unposted'
            result.append(item)
        return result

    def owned(self,conn,project_id,video_id):
        row=conn.execute('SELECT * FROM clip_videos WHERE project_id=? AND id=?',[project_id,video_id]).fetchone()
        if not row: raise LookupError('That video version does not belong to this sound clip.')
        return dict(row)

    def full_path(self,project,video):
        filename=video['filename']
        if not project['folder'] or os.path.basename(filename)!=filename or os.path.splitext(filename)[1].lower() not in VIDEO_EXT:
            raise LookupError('That video is not part of this clip.')
        path=os.path.join(self.absolute(project['folder']),filename)
        # Resolve the complete file too, so symlinks cannot point outside the library.
        checked=self.absolute(project['folder']+'/'+filename)
        if not os.path.isfile(checked): raise LookupError('This video file is missing. Add or replace the version to restore it.')
        return path

    def upload(self):
        upload=request.files.get('file')
        if not upload or not upload.filename: raise ValueError('Choose a video file.')
        ext=os.path.splitext(upload.filename)[1].lower()
        if ext not in VIDEO_EXT: raise ValueError('Choose an MP4, MOV, MKV, WEBM, or M4V video.')
        return upload,ext

    def saved(self,conn,project):
        self.sidecar(conn,project)
        return jsonify(clip=self.describe(conn,project))

    def attach(self,project_id):
        upload,ext=self.upload()
        with closing(self.connect()) as conn:
            project=self.load(conn,project_id)
            if not project['folder'] or not os.path.isdir(self.absolute(project['folder'])):
                raise ValueError('Save this sound clip to the library before adding videos.')
            folder=self.absolute(project['folder'])
            self.list_for(conn,project,self.scan(folder,project['stem']) or [])
            placeholder='.'+uuid.uuid4().hex+ext
            video_id=conn.execute('INSERT INTO clip_videos(project_id,filename,name) VALUES(?,?,?)',
                [project_id,placeholder,os.path.splitext(os.path.basename(upload.filename))[0][:120] or 'Video']).lastrowid
            filename=f"{project['stem']}_v{video_id:04d}{ext}"
            target=os.path.join(folder,filename);temp=os.path.join(folder,placeholder)
            try:
                if os.path.exists(target): raise ValueError('A file already uses this version name. Refresh and try again.')
                upload.save(temp)
                if os.path.getsize(temp)==0: raise ValueError('Choose a nonempty video file.')
                duration=self.duration(temp)
                os.replace(temp,target)
                conn.execute('UPDATE clip_videos SET filename=?,duration=? WHERE id=?',[filename,duration,video_id])
                conn.commit()
                self.list_for(conn,project,self.scan(folder,project['stem']) or [])
                result=self.saved(conn,project)
                return result
            finally:
                if os.path.exists(temp):os.remove(temp)

    def replace(self,project_id,video_id):
        upload,ext=self.upload()
        with closing(self.connect()) as conn:
            project=self.load(conn,project_id);video=self.owned(conn,project_id,video_id)
            if not project['folder'] or os.path.basename(video['filename'])!=video['filename']:
                raise ValueError('That video is not part of this clip.')
            folder=self.absolute(project['folder'])
            if not os.path.isdir(folder):raise ValueError('This clip folder is missing.')
            old=self.absolute(project['folder']+'/'+video['filename'])
            filename=f"{project['stem']}_v{video_id:04d}{ext}";target=os.path.join(folder,filename)
            if target!=old and os.path.exists(target):raise ValueError('A different file already uses this version name.')
            temp=os.path.join(folder,'.'+uuid.uuid4().hex+ext)
            try:
                upload.save(temp)
                if not os.path.getsize(temp):raise ValueError('Choose a nonempty video file.')
                duration=self.duration(temp)
                if os.path.isfile(old):
                    history=os.path.join(folder,'.video-history');os.makedirs(history,exist_ok=True)
                    shutil.copy2(old,os.path.join(history,uuid.uuid4().hex+'_'+video['filename']))
                os.replace(temp,target)
                conn.execute('UPDATE clip_videos SET filename=?,duration=? WHERE id=?',[filename,duration,video_id]);conn.commit()
                if old!=target and os.path.isfile(old):os.remove(old)
                return self.saved(conn,project)
            finally:
                if os.path.exists(temp):os.remove(temp)

    def update(self,project_id,video_id):
        data=request.get_json(silent=True)
        if not isinstance(data,dict):raise ValueError('Choose a video version first.')
        with closing(self.connect()) as conn:
            project=self.load(conn,project_id);self.owned(conn,project_id,video_id)
            if 'name' in data:
                name=str(data['name'] or '').strip()
                if not name or len(name)>120:raise ValueError('Name the video using 1–120 characters.')
                conn.execute('UPDATE clip_videos SET name=? WHERE id=?',[name,video_id])
            if isinstance(data.get('used'),bool):
                conn.execute('UPDATE clip_videos SET used=? WHERE id=?',[1 if data['used'] else 0,video_id])
            if data.get('preferred') is True:
                conn.execute('UPDATE clip_videos SET preferred=0 WHERE project_id=?',[project_id])
                conn.execute('UPDATE clip_videos SET preferred=1 WHERE id=?',[video_id])
            conn.commit();return self.saved(conn,project)

    def post(self,project_id,video_id,platform):
        if platform not in PLATFORMS:raise LookupError('Unknown platform.')
        with closing(self.connect()) as conn:
            project=self.load(conn,project_id);self.owned(conn,project_id,video_id)
            if request.method=='DELETE':
                conn.execute('DELETE FROM clip_video_posts WHERE video_id=? AND platform=?',[video_id,platform])
            else:
                data=request.get_json(silent=True)
                if not isinstance(data,dict):raise ValueError('Choose a valid posting record.')
                current=self.posts(conn,video_id).get(platform,{})
                state,scheduled,posted,link,title,description,pinned_comment=normalize_post({**current,**data},self.clean_date)
                conn.execute('''INSERT INTO clip_video_posts(video_id,platform,state,scheduled_at,posted_at,url,planned_title,description,pinned_comment)
                    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(video_id,platform) DO UPDATE SET
                    state=excluded.state,scheduled_at=excluded.scheduled_at,posted_at=excluded.posted_at,
                    url=excluded.url,planned_title=excluded.planned_title,description=excluded.description,pinned_comment=excluded.pinned_comment,updated_at=CURRENT_TIMESTAMP''',
                    [video_id,platform,state,scheduled,posted,link,title,description,pinned_comment])
            conn.commit();return self.saved(conn,project)

    @lru_cache(maxsize=96)
    def image(self,path,size,mtime):
        ffmpeg=self.ffmpeg()
        if not ffmpeg:raise LookupError('Video preview is unavailable.')
        try:
            result=subprocess.run([ffmpeg,'-v','error','-i',path,'-frames:v','1','-vf','scale=192:108:force_original_aspect_ratio=decrease','-f','image2pipe','-vcodec','mjpeg','pipe:1'],
                capture_output=True,timeout=15,creationflags=0x08000000 if os.name=='nt' else 0)
        except subprocess.TimeoutExpired:raise LookupError('Video preview is unavailable.')
        if result.returncode or not result.stdout:raise LookupError('Video preview is unavailable.')
        return result.stdout

    def reveal(self,project_id,video_id):
        with closing(self.connect()) as conn:
            project=self.load(conn,project_id);video=self.owned(conn,project_id,video_id)
        path=self.full_path(project,video)
        if not os.path.isfile(path): raise LookupError('This video file is missing from the clip folder.')
        self.reveal_file(path)
        return jsonify(ok=True)

    def thumbnail(self,project_id,video_id):
        with closing(self.connect()) as conn:
            project=self.load(conn,project_id);video=self.owned(conn,project_id,video_id)
        path=self.full_path(project,video);stat=os.stat(path)
        return send_file(io.BytesIO(self.image(path,stat.st_size,stat.st_mtime_ns)),mimetype='image/jpeg',max_age=0)
