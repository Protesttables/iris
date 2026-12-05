"""Turn the saved Suno lyric alignments (backups/suno-align-*/<suno_id>.txt) into suno_timing/<song_id>.json.
Lines that Suno packed into one word share a start time; they are spread evenly across that span and marked est.
Re-run any time: python import_suno_timing.py"""
import glob, json, os, sqlite3
here = os.path.dirname(os.path.abspath(__file__))
dur = {}
for ln in open(os.path.join(here, 'backups/suno-info-20261117/pulled.txt'), encoding='utf-8'):
    p = ln.rstrip('\n').split('|')
    if len(p) > 3: dur[p[0]] = float(p[3])
lib = sqlite3.connect(os.path.join(here, 'library_clean.db'))
song_of = {}
for sid, suno in lib.execute("SELECT id, suno_id FROM songs WHERE suno_id IS NOT NULL AND suno_id != ''"):
    song_of.setdefault(suno, sid)
os.makedirs(os.path.join(here, 'suno_timing'), exist_ok=True)
done = skipped = 0
for f in sorted(glob.glob(os.path.join(here, 'backups/suno-align-*/*.txt'))):
    suno = os.path.basename(f)[:-4]
    rows = []
    for ln in open(f, encoding='utf-8').read().split('\n'):
        p = ln.split('|', 3)
        if len(p) == 4 and ln.strip():
            rows.append([float(p[1]), float(p[2]), p[3].strip()])
    if suno not in song_of or not rows:
        skipped += 1; print('skip', suno[:8], 'no song' if suno not in song_of else 'no rows'); continue
    out, i = [], 0
    while i < len(rows):
        j = i
        while j + 1 < len(rows) and abs(rows[j + 1][0] - rows[i][0]) < 0.001: j += 1
        n = j - i + 1
        if n == 1:
            out.append({'text': rows[i][2], 'start': round(rows[i][0], 3), 'end': round(max(rows[i][1], rows[i][0]), 3), 'est': False})
        else:
            s = rows[i][0]; e = max(r[1] for r in rows[i:j + 1])
            if e <= s: e = s + 0.5 * n
            for k in range(n):
                a = s + (e - s) * k / n; b = s + (e - s) * (k + 1) / n
                out.append({'text': rows[i + k][2], 'start': round(a, 3), 'end': round(b, 3), 'est': k > 0})
        i = j + 1
    est = sum(1 for o in out if o['est'])
    json.dump({'song_id': song_of[suno], 'suno_id': suno, 'suno_duration': dur.get(suno), 'est_lines': est, 'lines': out},
              open(os.path.join(here, 'suno_timing', f'{song_of[suno]}.json'), 'w', encoding='utf-8'))
    done += 1
print('written', done, 'skipped', skipped)
