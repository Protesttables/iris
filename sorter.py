"""
sorter.py -- Rule-based artist sorter for the Suno Song Library

Assigns songs to Stillwater Pace, Amias Voss, Protest V, BDZ, Neutral, or
Unassigned based on the full local record when available.

Rules:
  - Genre family leads the cheap first pass
  - Hip-hop / rap / trap routes to SP unless rock is also primary
  - Rock / hard rock / punk / metal routes to PV
  - Alternative / indie / radio-pop routes to AV when not rock-heavy
  - BDZ requires clear meme/bounce/dirty-confidence signals
  - Neutral is the off-catalog bucket when none of the core artist lanes fit
  - Unassigned is reserved for records that are too thin to sort safely
"""

from __future__ import annotations

import csv
import os
import re
import sqlite3
from collections import Counter
from datetime import datetime
from pathlib import Path


# === Anchor terms =============================================================

SP_ANCHORS = [
    'melodic trap', 'dark trap', 'street rap', 'phonk', 'pluggnb',
    'boom bap', 'trap soul', 'emo-rap', 'emo rap',
    'dark hip-hop', 'trap hip-hop', 'lo-fi hip-hop', 'lo fi hip hop',
    'gangsta rap', 'gangster rap', 'conscious hip-hop', 'conscious hip hop',
    'cloud rap', 'drill rap', 'chicago drill', 'uk drill',
    'chopped and screwed', 'crunk', 'memphis rap', 'memphis phonk',
    'club phonk', 'dark phonk',
]

AV_ANCHORS = [
    'piano ballad', 'piano pop', 'folk-pop', 'folk pop',
    'groove pop', 'funk-pop', 'funk pop',
    'stadium anthem', 'intimate acoustic', 'acoustic pop',
    'soul-pop', 'soul pop', 'pop ballad', 'singer-songwriter',
    'country pop', 'country r&b', 'r&b-pop', 'r&b pop',
    'power pop', 'chamber pop', 'dream pop',
    'indie pop', 'indie folk', 'alt-pop', 'warm alt-pop', 'alt pop',
    'adult alternative', 'adult contemporary',
    'radio pop', 'pop radio', 'radio-friendly pop', 'radio friendly pop',
    'electropop', 'synth pop', 'synth-pop', 'neo soul', 'alt r&b',
    'dance pop', 'disco', 'nu-disco', 'house', 'electro house',
    'progressive house', 'tropical pop', 'afrobeat-pop', 'afrobeat pop',
    'city pop', 'summer pop', 'warm alt-r&b',
]

PV_ANCHORS = [
    'nu-metal', 'rap-rock', 'rap rock', 'hip-hop rock', 'hip hop rock',
    'rock hip-hop', 'rock hip hop', 'trap-metal', 'trap metal',
    'post-hardcore', 'metalcore', 'deathcore', 'screamo',
    'death metal', 'black metal', 'doom metal', 'thrash metal',
    'heavy metal', 'speed metal', 'groove metal',
    'grunge', 'hard rock', 'classic rock', 'blues rock', 'blues-rock',
    'southern rock', 'country rock', 'stoner rock', 'math rock',
    'post-punk', 'post punk', 'punk rock', 'pop-punk', 'pop punk',
    'hardcore punk', 'emo rock', 'emo-rock',
    'industrial rock', 'industrial metal',
    'alt-metal', 'alternative metal',
    'active rock', 'theatrical rock',
    'grime-punk', 'grime punk',
    'alternative rock', 'alt-rock', 'indie rock', 'post-grunge',
    'noise rock', 'progressive rock',
]

BDZ_ANCHORS = [
    'meme rap', 'bouncy trap', 'bounce rap', 'club rap',
    'jersey club comedy rap', 'jersey club rap',
    'uk garage rap', 'glitch-hop bounce', 'glitch hop bounce',
    'dirty pop-rap', 'dirty pop rap', 'electro-rap', 'electro rap',
    'funky rap bounce', 'internet rap', 'bass-heavy party rap',
    'strip-club-adjacent trap', 'strip club adjacent trap',
    'dirty confidence', 'horny validation', 'validation hunger',
    'dopamine bait', 'fake luxury', 'bad-decision swagger',
    'bad decision swagger', 'confirmation-demand hook',
    'confirmation demand hook', 'short-form hook', 'short form hook',
]

NEUTRAL_ANCHORS = [
    'gospel', 'choir', 'orchestral', 'classical', 'ambient', 'soundtrack',
    'experimental', 'synthwave', 'trance', 'techno', 'jazz', 'industrial',
    'downtempo', 'instrumental',
]

# === Support terms: lower weight, used to break ties ==========================

SP_SUPPORT = [
    ('hip-hop', 3), ('hip hop', 3),
    ('808', 2), ('trap', 2),
    ('drill', 3), ('rap', 1),
    ('pop rap', 3), ('melodic rap', 3),
    ('jazz rap', 3), ('fast rap', 3),
    ('chillhop', 3), ('lo-fi beats', 3), ('lo fi beats', 3),
    ('alt r&b', 1), ('hip-hop soul', 2), ('trap soul', 2),
]

AV_SUPPORT = [
    ('acoustic', 3), ('piano', 2),
    ('ballad', 2), ('folk', 2),
    ('ukulele', 3), ('warm', 1),
    ('earnest', 2), ('uplifting', 2),
    ('pop', 1), ('country', 2),
    ('indie', 2), ('alternative', 1), ('radio', 2),
    ('fingerpicked', 3), ('strummed', 2),
    ('romantic', 2), ('playful', 2), ('secure', 2),
    ('forward-moving', 2), ('clear', 1), ('melodic', 1),
    ('soul', 1), ('r&b', 2),
]

PV_SUPPORT = [
    ('rock', 2), ('metal', 3),
    ('punk', 3), ('hardcore', 3),
    ('distorted guitar', 3), ('power chord', 3),
    ('guitar riff', 2), ('screaming', 3),
    ('screamed', 3), ('shredding', 2),
    ('double kick', 3), ('double-kick', 3),
    ('electric guitar', 1),
]

BDZ_SUPPORT = [
    ('meme', 3), ('bounce', 3), ('bouncy', 2),
    ('club', 1), ('dirty', 2), ('raunch', 2),
    ('swagger', 2), ('validation', 3), ('attention', 2),
    ('horny', 3), ('absurd', 2), ('funny', 1), ('comedy', 2),
    ('quote', 2), ('short-form', 3), ('short form', 3),
    ('bad decision', 3), ('fake luxury', 3),
    ('reaction window', 3), ('dopamine', 3),
]

NEUTRAL_SUPPORT = [
    ('gospel', 2), ('choir', 2), ('ambient', 2), ('classical', 3),
    ('orchestral', 3), ('soundtrack', 3), ('experimental', 3),
    ('synthwave', 3), ('trance', 3), ('techno', 3), ('jazz', 3),
    ('industrial', 2), ('instrumental', 3), ('downtempo', 2),
]


def _anchor_score(text, anchors, pts=8):
    return sum(pts for a in anchors if a in text)


def _support_score(text, terms):
    score = 0
    for term, pts in terms:
        if re.search(r'\b' + re.escape(term) + r'\b', text):
            score += pts
    return score


def build_text(title, style='', lyrics='', reason='', ai_reason='',
               source_account='', version='', suno_display_tags=''):
    parts = [title, style, lyrics, reason, ai_reason, source_account, version, suno_display_tags]
    return ' | '.join(str(part).strip() for part in parts if str(part or '').strip()).lower()


def is_thin_record(style, lyrics):
    style_text = (style or '').strip()
    lyrics_text = (lyrics or '').strip()
    return (not style_text or style_text.lower() == '[style]') and not lyrics_text


def suggest_artist(title, style, lyrics='', reason='', ai_reason='',
                   source_account='', version='', suno_display_tags=''):
    """
    Returns a dict:
      artist     - 'Stillwater Pace', 'Amias Voss', 'Protest V', 'BDZ', 'Neutral', or 'Unassigned'
      confidence - 'high', 'medium', 'low', or 'uncertain'
      scores     - per-artist integer scores
    """
    text = build_text(title, style, lyrics, reason, ai_reason, source_account, version, suno_display_tags)
    thin = is_thin_record(style, lyrics)

    sp = _anchor_score(text, SP_ANCHORS)
    av = _anchor_score(text, AV_ANCHORS)
    pv = _anchor_score(text, PV_ANCHORS)
    bdz = _anchor_score(text, BDZ_ANCHORS)
    neutral = _anchor_score(text, NEUTRAL_ANCHORS, pts=6)

    sp += _support_score(text, SP_SUPPORT)
    av += _support_score(text, AV_SUPPORT)
    pv += _support_score(text, PV_SUPPORT)
    bdz += _support_score(text, BDZ_SUPPORT)
    neutral += _support_score(text, NEUTRAL_SUPPORT)

    if re.search(r'(^|\b)bdz\s*[-_:]', text):
        bdz += 12

    has_rap = bool(re.search(r'\b(rap|hip.hop|hip-hop|trap|drill|phonk|chillhop)\b', text))
    has_rock = bool(re.search(r'\b(rock|metal|punk|grunge|hardcore)\b', text))
    has_acoustic = bool(re.search(r'\bacoustic\b', text))
    has_bdz_lock = bool(re.search(
        r'\b(meme|comedy|funny|dirty|raunch|horny|validation|swagger|absurd|'
        r'bad decision|fake luxury|short.form|quote|reaction window|dopamine)\b',
        text,
    ))

    # Rock / rap interplay.
    if has_rap and not has_rock:
        sp += 4
        pv = max(0, pv - 6)
    if has_rap and has_rock:
        pv += 6
        sp = max(0, sp - 4)
        bdz = max(0, bdz - 4)

    # BDZ needs identity locks, not just a bouncy or club-friendly shell.
    if bdz and has_bdz_lock:
        bdz += 3
    elif bdz:
        bdz = max(0, bdz - 6)

    # AV should get warm, radio-friendly lanes when the shell is not rock-heavy.
    if has_acoustic and not has_rock:
        av += 5
    if re.search(r'\b(alt r&b|r&b|neo soul|soul-pop|dance pop|nu-disco|disco|house|electro house|progressive house|tropical pop|afrobeat[- ]pop|city pop|synth pop|electropop)\b', text):
        av += 4

    # Neutral is for off-catalog / non-core-artist family material.
    if re.search(r'\b(gospel|choir|orchestral|classical|ambient|soundtrack|experimental|trance|techno|jazz|instrumental)\b', text):
        neutral += 6

    # Reason / AI note nudges.
    if re.search(r'\b(converted into discipline|coded truth|quiet dominance|pressure|vow|restraint|forward momentum|self-recognition|vulnerability)\b', text):
        sp += 2
    if re.search(r'\b(exposed|fracture|raw|wound|damage|refusal|confront|rupture|betrayal|resentment|renunciation)\b', text):
        pv += 2
    if re.search(r'\b(direct emotional clarity|warm|playful|romantic|secure|forward-moving|accessible|first-listen|singable|joy)\b', text):
        av += 2
    if re.search(r'\b(meme-native|short-form|validation|horny|swagger|attention|quote-first|reaction)\b', text):
        bdz += 2

    scores = {
        'Stillwater Pace': max(0, sp),
        'Amias Voss': max(0, av),
        'Protest V': max(0, pv),
        'BDZ': max(0, bdz),
        'Neutral': max(0, neutral),
    }

    if thin:
        return {'artist': 'Unassigned', 'confidence': 'uncertain', 'scores': scores}

    best = max(scores, key=scores.get)
    best_score = scores[best]
    vals = sorted(scores.values(), reverse=True)
    margin = vals[0] - vals[1] if len(vals) > 1 else vals[0]

    if best == 'Neutral':
        core_scores = {k: v for k, v in scores.items() if k != 'Neutral'}
        best_core = max(core_scores, key=core_scores.get)
        if core_scores[best_core] >= 6:
            best = best_core
            best_score = core_scores[best_core]
            core_vals = sorted(core_scores.values(), reverse=True)
            margin = core_vals[0] - core_vals[1] if len(core_vals) > 1 else core_vals[0]

    if best_score == 0:
        return {'artist': 'Neutral', 'confidence': 'low', 'scores': scores}

    if best_score >= 10 and margin >= 6:
        confidence = 'high'
    elif best_score >= 6 and margin >= 3:
        confidence = 'medium'
    elif best_score >= 3 and margin >= 2:
        confidence = 'low'
    else:
        confidence = 'low'

    return {'artist': best, 'confidence': confidence, 'scores': scores}


def resort_database(db_path, dry_run=True, report_path=None):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT id, title, style_description, lyrics, reason, ai_reason, "
        "version, source_account, suno_display_tags, assigned_artist "
        "FROM songs WHERE COALESCE(release_tracking_enabled, 0) = 0"  # tracked songs keep their artist
    ).fetchall()

    changes = []

    for row in rows:
        suggestion = suggest_artist(
            row['title'],
            row['style_description'],
            row['lyrics'],
            row['reason'],
            row['ai_reason'],
            row['source_account'],
            row['version'],
            row['suno_display_tags'],
        )
        new_artist = suggestion['artist']
        current = row['assigned_artist']

        if new_artist == current:
            continue

        reason_update = None
        if new_artist == 'Unassigned':
            missing = []
            style = (row['style_description'] or '').strip()
            lyrics = (row['lyrics'] or '').strip()
            if not style or style.lower() == '[style]':
                missing.append('style_description')
            if not lyrics:
                missing.append('lyrics')
            if not missing:
                missing.append('insufficient metadata')
            reason_update = 'NEEDS_INFO: missing ' + ' and '.join(missing)

        changes.append({
            'id': row['id'],
            'title': row['title'],
            'from_artist': current,
            'to_artist': new_artist,
            'confidence': suggestion['confidence'],
            'sp': suggestion['scores']['Stillwater Pace'],
            'av': suggestion['scores']['Amias Voss'],
            'pv': suggestion['scores']['Protest V'],
            'bdz': suggestion['scores']['BDZ'],
            'neutral': suggestion['scores']['Neutral'],
            'reason_update': reason_update or '',
        })

        if not dry_run:
            if reason_update is not None:
                conn.execute(
                    "UPDATE songs SET assigned_artist = ?, reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [new_artist, reason_update, row['id']],
                )
            else:
                conn.execute(
                    "UPDATE songs SET assigned_artist = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [new_artist, row['id']],
                )

    if not dry_run:
        conn.commit()

    if report_path:
        with open(report_path, 'w', newline='', encoding='utf-8') as f:
            writer = csv.DictWriter(
                f,
                fieldnames=[
                    'id', 'title', 'from_artist', 'to_artist', 'confidence',
                    'sp', 'av', 'pv', 'bdz', 'neutral', 'reason_update',
                ],
            )
            writer.writeheader()
            writer.writerows(changes)

    conn.close()
    return changes


# === CLI =====================================================================

if __name__ == '__main__':
    import sys

    db_path = os.path.join(os.path.dirname(__file__), 'library_clean.db')

    if len(sys.argv) >= 3:
        # Single song: python sorter.py "Title" "style description"
        result = suggest_artist(sys.argv[1], ' '.join(sys.argv[2:]))
        print("Suggested :", result['artist'], " (confidence:", result['confidence'] + ")")
        s = result['scores']
        print("Scores    : SP=%d  AV=%d  PV=%d  BDZ=%d  N=%d" % (
            s['Stillwater Pace'], s['Amias Voss'], s['Protest V'], s['BDZ'], s['Neutral']))
        sys.exit(0)

    mode = sys.argv[1] if len(sys.argv) > 1 else 'validate'
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row

    if mode == 'resort':
        export_dir = Path(__file__).resolve().parent / 'exports'
        export_dir.mkdir(exist_ok=True)
        report_path = export_dir / f'sorter_resort_review_{datetime.now().strftime("%Y%m%d_%H%M%S")}.csv'
        changes = resort_database(db_path, dry_run=False, report_path=str(report_path))
        counts = Counter(change['to_artist'] for change in changes)
        print("=== Resort complete ===")
        print(f"Changed rows: {len(changes)}")
        for artist in ['Stillwater Pace', 'Amias Voss', 'Protest V', 'BDZ', 'Neutral', 'Unassigned']:
            if counts.get(artist):
                print(f"{artist}: {counts[artist]}")
        print(f"Review report: {report_path}")
        sys.exit(0)

    if mode == 'unassigned':
        rows = conn.execute(
            "SELECT id, title, style_description, lyrics, reason, ai_reason, "
            "version, source_account, suno_display_tags FROM songs "
            "WHERE assigned_artist='Unassigned' ORDER BY title"
        ).fetchall()
        conn.close()
        print("\n=== Suggestions for %d unassigned songs ===\n" % len(rows))
        by_conf = {'high': [], 'medium': [], 'low': [], 'uncertain': []}
        for r in rows:
            res = suggest_artist(
                r['title'], r['style_description'], r['lyrics'], r['reason'],
                r['ai_reason'], r['source_account'], r['version'], r['suno_display_tags']
            )
            by_conf[res['confidence']].append((r, res))
        for conf in ['high', 'medium', 'low', 'uncertain']:
            print("-- %s (%d) --" % (conf.upper(), len(by_conf[conf])))
            for r, res in by_conf[conf]:
                s = res['scores']
                print("  [%s] %s" % (res['artist'], r['title']))
                print("    SP=%d AV=%d PV=%d BDZ=%d N=%d  |  style: %s" % (
                    s['Stillwater Pace'], s['Amias Voss'], s['Protest V'], s['BDZ'], s['Neutral'],
                    (r['style_description'] or '')[:90]))
            print()

    else:
        rows = conn.execute(
            "SELECT title, style_description, lyrics, reason, ai_reason, "
            "version, source_account, suno_display_tags, assigned_artist FROM songs "
            "WHERE assigned_artist IN ('Stillwater Pace','Amias Voss','Protest V','BDZ','Neutral')"
        ).fetchall()
        conn.close()

        total = len(rows)
        correct = wrong = skipped = 0
        wrong_sp, wrong_av, wrong_pv, wrong_bdz, wrong_n = [], [], [], [], []

        for r in rows:
            res = suggest_artist(
                r['title'], r['style_description'], r['lyrics'], r['reason'],
                r['ai_reason'], r['source_account'], r['version'], r['suno_display_tags']
            )
            if res['confidence'] == 'uncertain' or res['artist'] == 'Unassigned':
                skipped += 1
            elif res['artist'] == r['assigned_artist']:
                correct += 1
            else:
                wrong += 1
                entry = {
                    'title': r['title'],
                    'got': res['artist'],
                    'conf': res['confidence'],
                    'style': (r['style_description'] or '')[:90],
                }
                if r['assigned_artist'] == 'Stillwater Pace' and len(wrong_sp) < 6:
                    wrong_sp.append(entry)
                elif r['assigned_artist'] == 'Amias Voss' and len(wrong_av) < 6:
                    wrong_av.append(entry)
                elif r['assigned_artist'] == 'Protest V' and len(wrong_pv) < 6:
                    wrong_pv.append(entry)
                elif r['assigned_artist'] == 'BDZ' and len(wrong_bdz) < 6:
                    wrong_bdz.append(entry)
                elif r['assigned_artist'] == 'Neutral' and len(wrong_n) < 6:
                    wrong_n.append(entry)

        decided = correct + wrong
        print("\n=== Validation (%d assigned songs) ===" % total)
        print("  Decided  : %d  (%.1f%% coverage)" % (decided, 100 * decided / total))
        if decided:
            print("  Correct  : %d  (%.1f%% precision)" % (correct, 100 * correct / decided))
        print("  Wrong    : %d" % wrong)
        print("  Skipped  : %d  (left as Unassigned)" % skipped)

        for label, samples in [('SP', wrong_sp), ('AV', wrong_av), ('PV', wrong_pv), ('BDZ', wrong_bdz), ('N', wrong_n)]:
            if samples:
                print("\n  Wrong calls for %s:" % label)
                for s in samples:
                    print("    [%s] '%s' -> got %s" % (s['conf'], s['title'], s['got']))
                    print("      %s" % s['style'])
