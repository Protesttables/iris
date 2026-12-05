"""Shared test fixture: the real Iris Flask app running against a throwaway database.

    from tools.iris_fixture import IrisEnv
    env = IrisEnv()                       # in setUp
    sid = env.add_song(title='A', assigned_artist='Stillwater Pace')
    env.client.get('/api/songs')          # Flask test client
    env.row(sid)                          # dict of the song row straight from SQLite
    env.close()                           # in tearDown

Safety rules this fixture enforces (do not weaken them):
  * app.DB_PATH points at a temp file. The live library_clean.db is never opened.
  * Studio/Clips blueprints are rebuilt against a temp studio.db and temp clips folder BEFORE
    `app` is imported, so importing app cannot touch the live studio.db or the X: drive.
  * SUNO_AUDIO_LIBRARY_ROOT / SUNO_CLIPS_ROOT are set to temp folders before the import.
  * One IrisEnv per test process at a time: `app` is a module-level singleton, so the fixture
    re-points its globals on every IrisEnv() and restores nothing (each test file is its own
    process under tools/run_all.py).

The songs table starts as the ORIGINAL 11-column legacy table and app.ensure_schema() migrates it,
so every test also exercises the real migration path.
"""
import array
import math
import os
import sqlite3
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

LEGACY_SONGS_TABLE = '''CREATE TABLE songs (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    title            TEXT    NOT NULL,
    style_description TEXT   DEFAULT "",
    lyrics           TEXT    DEFAULT "",
    version          TEXT    DEFAULT "Unknown",
    source_account   TEXT    DEFAULT "",
    assigned_artist  TEXT    DEFAULT "Unassigned",
    reason           TEXT    DEFAULT "",
    is_favorite      INTEGER DEFAULT 0,
    created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)'''

# Fields that hold the owner's decisions. The data-safety tests treat these as sacred.
REVIEW_FIELDS = ('review_status', 'reviewed_at', 'is_standout', 'review_requeued_at')
RELEASE_FIELDS = ('release_date', 'release_tracking_enabled', 'release_notes', 'release_created_at',
                  'release_updated_at', 'explicit', 'release_checklist', 'cover_art', 'google_drive_promo_link')
PROTECTED_FIELDS = REVIEW_FIELDS + RELEASE_FIELDS + ('is_favorite', 'assigned_artist', 'is_archived')


def _import_app_safely(root):
    """Import app.py with every filesystem/DB path redirected into `root`."""
    os.environ['SUNO_AUDIO_LIBRARY_ROOT'] = str(root / 'library')
    os.environ['SUNO_CLIPS_ROOT'] = str(root / 'clips')
    if 'app' in sys.modules:
        return sys.modules['app']
    import studio
    import clips
    real_studio, real_clips = studio.create_studio, clips.create_clips
    project_db = str(root / 'studio.db')
    studio.create_studio = lambda get_db, resolve, ffmpeg, _db: real_studio(get_db, resolve, ffmpeg, project_db)
    clips.create_clips = lambda get_db, resolve, ffmpeg, _db, _root, reveal_file, reveal_folder: real_clips(
        get_db, resolve, ffmpeg, project_db, str(root / 'clips'), reveal_file, reveal_folder)
    try:
        import app as app_module
    finally:
        studio.create_studio, clips.create_clips = real_studio, real_clips
    return app_module


def write_wav(path, seconds=1, rate=8000):
    """A tiny valid WAV (silent-ish tone) so audio-presence logic sees a real file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    samples = array.array('h', (int(3000 * math.sin(i * .05)) for i in range(rate * seconds)))
    with wave.open(str(path), 'wb') as out:
        out.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        out.writeframes(samples.tobytes())
    return path


class IrisEnv:
    def __init__(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='iris-test-')
        self.root = Path(self._tmp.name)
        self.library = self.root / 'library'
        self.library.mkdir()
        self.db_path = self.root / 'library_clean.db'
        self.app_module = _import_app_safely(self.root)
        self.app_module.DB_PATH = str(self.db_path)
        self.app_module.AUDIO_LIBRARY_ROOT = str(self.library)
        self.app_module.app.config['TESTING'] = True
        setup = sqlite3.connect(self.db_path)
        setup.execute(LEGACY_SONGS_TABLE)
        self.app_module.ensure_schema(setup)
        setup.commit()
        setup.close()
        self.db = sqlite3.connect(self.db_path)
        self.db.row_factory = sqlite3.Row
        self.client = self.app_module.app.test_client()

    # -- data helpers ------------------------------------------------------
    def add_song(self, title='Test Song', audio=False, **fields):
        """Insert a song; `fields` are raw column values. audio=True writes a real WAV and marks it present."""
        fields.setdefault('assigned_artist', 'Stillwater Pace')
        fields.setdefault('version', 'v5')
        if audio:
            name = fields.get('audio_file_name') or f'{title}.wav'
            path = write_wav(self.library / name)
            fields.update(audio_file_name=name, audio_file_path=str(path), audio_file_present=1)
        columns = ['title'] + list(fields)
        cursor = self.db.execute(
            f'INSERT INTO songs ({",".join(columns)}) VALUES ({",".join("?" * len(columns))})',
            [title] + list(fields.values()))
        self.db.commit()
        return cursor.lastrowid

    def row(self, song_id):
        found = self.db.execute('SELECT * FROM songs WHERE id=?', [song_id]).fetchone()
        return dict(found) if found else None

    def rows(self, where='1=1', args=()):
        return [dict(r) for r in self.db.execute(f'SELECT * FROM songs WHERE {where} ORDER BY id', args)]

    def metadata(self, key):
        found = self.db.execute('SELECT value FROM app_metadata WHERE key=?', [key]).fetchone()
        return found['value'] if found else None

    def snapshot(self, fields=PROTECTED_FIELDS):
        """{song_id: {field: value}} for every song, used to prove nothing was reset."""
        have = {c[1] for c in self.db.execute('PRAGMA table_info(songs)')}
        fields = [f for f in fields if f in have]   # release_checklist/cover_art are not created by ensure_schema
        return {r['id']: {f: r[f] for f in fields} for r in self.rows()}

    def close(self):
        try:
            self.db.close()
        finally:
            self._tmp.cleanup()
