"""Isolated UI test server. Copies a supplied backup DB; never writes live data."""
import argparse
import array
import math
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

parser = argparse.ArgumentParser()
parser.add_argument('backup_db')
parser.add_argument('--port', type=int, default=8771)
parser.add_argument('--real-audio', help='Optional existing song for alignment verification; only read, never changed')
args = parser.parse_args()
with tempfile.TemporaryDirectory(prefix='iris-studio-ui-') as folder:
    root = Path(folder)
    db_path = root / 'library.db'
    shutil.copy2(args.backup_db, db_path)
    audio = root / 'verification.wav'
    samples = array.array('h', (int(9000 * math.sin(i * .04) * (1 + math.sin(i / 8000)) / 2)
                               for i in range(8000 * 20)))
    with wave.open(str(audio), 'wb') as output:
        output.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        output.writeframes(samples.tobytes())
    if args.real_audio:
        audio = Path(args.real_audio)
    with sqlite3.connect(db_path) as conn:
        song_id = conn.execute('SELECT MIN(id) FROM songs').fetchone()[0]
        conn.execute('''UPDATE songs SET title='Studio verification audio', assigned_artist='Stillwater Pace',
          version='v5', audio_file_path=?, audio_file_name=?, audio_file_present=1,
          release_tracking_enabled=1, release_date='2026-10-03', is_archived=0, review_status='active',
          lyrics='[Verse]\nFirst test lyric\nSecond test lyric\nThird test lyric'
          WHERE id=?''', [str(audio), audio.name, song_id])
    conn.close()
    if args.real_audio:
        with sqlite3.connect(db_path) as conn:
            conn.execute('UPDATE songs SET lyrics=? WHERE id=?', ["[Verse: whispered]\nI'm not angry at the hunger\nHunger is a thing I understand\nI'm angry at the costume made of hunger\nWorn by people who already have a plan\n[Instrumental break]",song_id])
        conn.close()
    import studio
    original_create = studio.create_studio
    studio.create_studio = lambda get_db, resolve, ffmpeg, ignored: original_create(
        get_db, resolve, ffmpeg, str(root / 'studio.db'))
    import app
    app.DB_PATH = str(db_path)
    print(f'Isolated Studio verification song ID: {song_id}', flush=True)
    app.app.run(host='127.0.0.1', port=args.port, threaded=True, use_reloader=False)
