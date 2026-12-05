"""Release Tracker backend tests. Run from Iris root: python tools/test_releases.py
Real Flask app + throwaway database via tools.iris_fixture; never touches the live library, studio.db or X:.

Owner rules covered: a future date plus DistroKid upload confirmation schedules a release; unuploaded songs stay Planned. Anything sent to the
tracker becomes Fire; tracked songs keep their artist; Amias Voss is held back (slot 0) until switched on;
release housekeeping (untrack, slots, export, explicit scan, board) never touches review decisions."""
import csv
import datetime as _dt
import json
import os
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, REVIEW_FIELDS, write_wav

WED = (2026, 10, 14)   # Wednesday: the next Friday is 2026-10-16
FRI = (2026, 10, 16)
EXPLICIT = 'I said fuck the rules tonight'


def fixed_date(y, m, d):
    class FixedDate(_dt.date):
        @classmethod
        def today(cls):
            return cls(y, m, d)
    return FixedDate


class ReleaseCase(unittest.TestCase):
    today = WED

    def setUp(self):
        self.env = IrisEnv()
        self.app = self.env.app_module
        self._saved = (self.app.date, self.app.studio_clip_counts, self.app.open_explorer_folder)
        self.app.date = fixed_date(*self.today)
        self.app.studio_clip_counts = lambda: {}          # board must not read the live studio.db
        self.opened = []
        self.app.open_explorer_folder = lambda p: self.opened.append(p)
        self.c = self.env.client
        # The live DB carries these two legacy columns (nothing in the Python creates them); mirror that.
        for column in ('cover_art', 'release_checklist'):
            self.env.db.execute(f'ALTER TABLE songs ADD COLUMN {column} TEXT')
        self.env.db.commit()

    def tearDown(self):
        self.app.date, self.app.studio_clip_counts, self.app.open_explorer_folder = self._saved
        self.env.close()

    # helpers
    def song(self, title='S', **f):
        return self.env.add_song(title, **f)

    def release(self, sid, **body):
        return self.c.patch(f'/api/songs/{sid}/release', json=body)

    def tracked(self, title, date=None, **f):
        f.setdefault('is_uploaded', int(bool(date)))
        sid = self.song(title, **f)
        r = self.release(sid, release_date=date or '')
        self.assertEqual(r.status_code, 200, r.json)
        return sid

    def row(self, sid):
        return self.env.row(sid)

    def undo_count(self):
        return self.env.db.execute('SELECT COUNT(*) FROM review_undo_actions').fetchone()[0]

    def titles(self, **params):
        return [s['title'] for s in self.c.get('/api/releases', query_string=params).json['songs']]


class DatedPlannedOrder(ReleaseCase):
    def reorder(self, *entries):
        return self.c.post('/api/releases/reorder-planned', json=[
            {'id': sid, 'release_date': day} for sid, day in entries
        ])

    def test_reorder_shifts_existing_dates_and_rejects_a_stale_move(self):
        days = ['2026-10-20', '2026-10-23', '2026-10-27']
        a, b, c = [self.tracked(str(i), day, is_uploaded=0, assigned_artist='Stillwater Pace')
                   for i, day in enumerate(days)]
        scheduled = self.tracked('Scheduled', days[1], assigned_artist='Protest V')
        order = ((b, days[1]), (c, days[2]), (a, days[0]))
        self.assertEqual(self.reorder(*order).status_code, 200)
        self.assertEqual([self.row(sid)['release_date'] for sid in (b, c, a, scheduled)], days + [days[1]])
        self.assertEqual(self.reorder(*order).status_code, 409)
        self.assertEqual(self.reorder((scheduled, days[1]), (a, days[2])).status_code, 409)
        self.assertEqual([self.row(sid)['release_date'] for sid in (b, c, a, scheduled)], days + [days[1]])

    def test_reorder_rejects_a_new_artist_date_conflict(self):
        first, second = '2026-10-20', '2026-10-23'
        a = self.tracked('A', first, is_uploaded=0, assigned_artist='Stillwater Pace')
        b = self.tracked('B', second, is_uploaded=0, assigned_artist='Protest V')
        scheduled = self.tracked('Scheduled', second, assigned_artist='Stillwater Pace')
        self.assertEqual(self.reorder((b, second), (a, first)).status_code, 409)
        self.assertEqual([self.row(sid)['release_date'] for sid in (a, b, scheduled)], [first, second, second])


class AudioDrag(ReleaseCase):
    def test_resolves_selected_audio_without_changing_upload_status(self):
        audio = write_wav(self.env.library / 'Upload.wav')
        sid = self.tracked('Upload', '2026-11-06', audio_file_path=str(audio),
                           audio_file_name=audio.name, audio_file_present=1, is_uploaded=0)
        before = self.env.row(sid)
        self.assertEqual(Path(self.app.resolve_drag_audio(sid)), audio.resolve())
        self.assertEqual(self.env.row(sid), before)

    def test_missing_song_and_missing_audio_are_reported(self):
        with self.assertRaisesRegex(LookupError, 'Song not found'):
            self.app.resolve_drag_audio(999999)
        sid = self.tracked('Missing', '2026-11-06')
        with self.assertRaisesRegex(LookupError, 'Audio file not found'):
            self.app.resolve_drag_audio(sid)


class StatusRules(ReleaseCase):
    def test_status_helpers_follow_the_clock(self):
        rs, rl = self.app.release_status_value, self.app.release_state_label
        self.assertEqual([rs(None,1), rs('',1), rs('2026-10-13',1), rs('2026-10-14',1), rs('2026-10-15',1)],
                         ['Unscheduled', 'Unscheduled', 'Released', 'Released', 'Scheduled'])
        self.assertEqual([rl(None,1), rl('2026-10-14',1), rl('2026-10-15',1)], ['Planned', 'Out', 'Scheduled'])
        self.assertTrue(all(rs(d,0)=='Unscheduled' for d in (None,'2026-10-13','2026-10-15')))

    def test_dated_release_is_tracked_and_reported(self):
        sid = self.song('Dated')
        r = self.release(sid, release_date='2026-11-06')
        self.assertEqual((r.status_code, r.json['release_status'], r.json['release_date']), (200, 'Unscheduled', '2026-11-06'))
        self.assertEqual((self.row(sid)['release_tracking_enabled'], self.row(sid)['release_date']), (1, '2026-11-06'))

    def test_no_date_means_planned_not_distributed(self):
        sid = self.tracked('Planned')
        self.assertEqual(self.row(sid)['release_date'], None)
        board = {s['id']: s['state'] for s in self.c.get('/api/releases/board').json['songs']}
        self.assertEqual(board[sid], 'planned')
        self.assertEqual(self.c.get('/api/releases').json['summary']['unscheduled'], 1)

    def test_board_states_out_scheduled_planned(self):
        a, b, p = self.tracked('Out', '2026-10-01'), self.tracked('Soon', '2026-10-30'), self.tracked('None')
        state = {s['id']: s['state'] for s in self.c.get('/api/releases/board').json['songs']}
        self.assertEqual(state, {a: 'out', b: 'scheduled', p: 'planned'})
        self.assertEqual(self.c.get('/api/releases/board').json['counts'], {'out': 1, 'scheduled': 1, 'planned': 1})

    def test_a_release_dated_today_is_already_out(self):
        sid = self.tracked('Today', '2026-10-14')
        self.assertEqual(self.c.get('/api/releases/board').json['songs'][0]['state'], 'out')
        self.assertEqual(self.c.get('/api/releases').json['active_ids'], [sid])

    def test_bad_input_is_rejected_without_side_effects(self):
        sid = self.song('Bad')
        for body in ({'release_date': '11/06/2026'}, {'release_date': '2026-1-6'}, {'assigned_artist': 'Nobody'}):
            r = self.release(sid, **body)
            self.assertEqual(r.status_code, 400, body)
        self.assertEqual((self.row(sid)['release_tracking_enabled'], self.row(sid)['is_standout']), (0, 0))
        self.assertEqual(self.release(9999, release_date='2026-11-06').status_code, 404)
        self.assertEqual(self.c.post('/api/songs/9999/release/track').status_code, 404)

    def test_archived_and_artifact_songs_cannot_enter_the_tracker(self):
        arch = self.song('Archived', is_archived=1)
        art = self.song('Artifact', release_artifacts=1)
        for sid in (arch, art):
            self.assertEqual(self.release(sid, release_date='2026-11-06').status_code, 409)
            self.assertEqual(self.c.post(f'/api/songs/{sid}/release/track').status_code, 409)
            self.assertEqual(self.row(sid)['release_tracking_enabled'], 0)
        self.assertEqual(self.undo_count(), 0)


class FireRule(ReleaseCase):
    def test_untracking_planned_song_keeps_fire_and_returns_it_to_ready(self):
        sid = self.tracked('Fire only', None)
        self.env.db.execute('UPDATE songs SET audio_file_present=1 WHERE id=?', [sid])
        self.env.db.commit()
        before = self.row(sid)
        response = self.c.delete(f'/api/songs/{sid}/release')
        self.assertEqual(response.status_code, 200)
        after = self.row(sid)
        for field in REVIEW_FIELDS + ('is_favorite','release_date','release_notes'):
            self.assertEqual(after[field], before[field], field)
        self.assertEqual(after['release_tracking_enabled'], 0)
        board = self.c.get('/api/releases/board').json
        self.assertNotIn(sid, [s['id'] for s in board['songs']])
        self.assertIn(sid, [s['id'] for items in board['ready'].values() for s in items])

    def assert_fire(self, sid):
        r = self.row(sid)
        self.assertEqual((r['is_standout'], r['is_favorite'], r['review_status']), (1, 1, 'active'))
        self.assertIsNotNone(r['reviewed_at'])
        self.assertIsNone(r['needs_review_since_at'])

    def test_release_patch_makes_the_song_fire(self):
        sid = self.song('F', needs_review_since_at='2026-10-01')
        self.release(sid, release_date='2026-11-06')
        self.assert_fire(sid)
        kinds = [r[0] for r in self.env.db.execute('SELECT action_type FROM review_undo_actions')]
        self.assertEqual(kinds, ['standout_on'])

    def test_track_without_date_also_makes_it_fire_and_stays_planned(self):
        sid = self.song('F2')
        r = self.c.post(f'/api/songs/{sid}/release/track')
        self.assertEqual((r.status_code, r.json['release_status']), (200, 'Unscheduled'))
        self.assert_fire(sid)
        self.assertIsNone(self.row(sid)['release_date'])

    def test_fire_is_idempotent_and_keeps_the_original_review_time(self):
        sid = self.tracked('Again', '2026-11-06')
        first = self.row(sid)['reviewed_at']
        self.env.db.execute("UPDATE songs SET reviewed_at='2020-01-01 00:00:00' WHERE id=?", [sid]); self.env.db.commit()
        self.release(sid, release_date='2026-11-13'); self.c.post(f'/api/songs/{sid}/release/track')
        self.assertEqual(self.row(sid)['reviewed_at'], '2020-01-01 00:00:00')
        self.assertEqual(self.undo_count(), 1, 'already-Fire songs must not pile up undo entries')
        self.assertIsNotNone(first)

    def test_tracking_one_song_never_touches_other_songs_review_state(self):
        others = [self.song('o1'), self.song('o2', review_status='hold'),
                  self.song('o3', review_status='active', is_standout=1, reviewed_at='2026-09-01 10:00:00')]
        before = self.env.snapshot(REVIEW_FIELDS + ('is_favorite',))
        target = self.song('target')
        self.release(target, release_date='2026-11-06')
        after = self.env.snapshot(REVIEW_FIELDS + ('is_favorite',))
        for sid in others:
            self.assertEqual(after[sid], before[sid])

    def test_fire_moves_the_wav_out_of_review_queue_into_the_library(self):
        # The move compares LOWER(db path) with path_key(), which only lowercases on Windows; mimic that here.
        saved_key = self.app.path_key
        self.app.path_key = lambda p: os.path.normcase(os.path.normpath(p or '')).lower()
        self.addCleanup(setattr, self.app, 'path_key', saved_key)
        queued = write_wav(self.env.library / 'Review Queue' / 'Queued.wav')
        sid = self.song('Queued', audio_file_path=str(queued), audio_file_name='Queued.wav', audio_file_present=1)
        self.release(sid, release_date='2026-11-06')
        row = self.row(sid)
        self.assertEqual(Path(row['audio_file_path']), self.env.library / 'Queued.wav')
        self.assertTrue((self.env.library / 'Queued.wav').is_file())
        self.assertFalse(queued.exists())

    def test_backfill_makes_existing_tracked_songs_fire_once(self):
        a = self.song('A', release_tracking_enabled=1)
        b = self.song('B', release_tracking_enabled=1, is_archived=1)
        c = self.song('C')
        self.assertEqual(self.app.backfill_release_fire(), 1)
        self.assert_fire(a)
        self.assertEqual((self.row(b)['is_standout'], self.row(c)['is_standout']), (0, 0))
        self.assertEqual(self.env.metadata('release_fire_backfill_version'), self.app.RELEASE_FIRE_BACKFILL_VERSION)
        self.assertEqual(self.app.backfill_release_fire(), 0)


class ArtistLock(ReleaseCase):
    def test_tracked_song_cannot_change_artist_via_release_patch(self):
        sid = self.tracked('Locked', '2026-11-06')
        r = self.release(sid, release_date='2026-11-06', assigned_artist='Protest V')
        self.assertEqual((r.status_code, r.json.get('artist_locked'), r.json['error']), (409, True, self.app.RELEASE_ARTIST_LOCKED))
        self.assertEqual(self.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_tracked_song_cannot_change_artist_via_generic_patch(self):
        sid = self.tracked('Locked2')
        r = self.c.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Protest V'})
        self.assertEqual((r.status_code, r.json.get('artist_locked')), (409, True))
        self.assertEqual(self.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_same_artist_and_missing_artist_are_allowed(self):
        sid = self.tracked('Same')
        self.assertEqual(self.c.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Stillwater Pace'}).status_code, 200)
        blank = self.tracked('Blank', assigned_artist='Unassigned')
        self.assertEqual(self.c.patch(f'/api/songs/{blank}', json={'assigned_artist': 'Protest V'}).status_code, 200)
        self.assertEqual(self.row(blank)['assigned_artist'], 'Protest V')

    def test_untracked_song_can_change_artist_and_so_can_a_song_removed_from_the_tracker(self):
        free = self.song('Free')
        self.assertEqual(self.c.patch(f'/api/songs/{free}', json={'assigned_artist': 'Protest V'}).status_code, 200)
        sid = self.tracked('Was tracked')
        self.c.delete(f'/api/songs/{sid}/release')
        self.assertEqual(self.c.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Protest V'}).status_code, 200)
        self.assertEqual(self.row(sid)['assigned_artist'], 'Protest V')

    def test_release_patch_can_set_the_artist_when_first_tracking_an_untracked_song(self):
        sid = self.song('Pick', assigned_artist='Neutral')
        r = self.release(sid, release_date='2026-11-06', assigned_artist='Protest V')
        self.assertEqual((r.status_code, r.json['assigned_artist']), (200, 'Protest V'))


class Untrack(ReleaseCase):
    def test_untrack_removes_from_tracker_keeps_everything_else(self):
        sid = self.tracked('Keep', '2026-11-06', lyrics='la la', release_notes='notes', cover_art='cover.png',
                           release_checklist='{"a":1}')
        before = self.row(sid)
        self.assertEqual(self.c.delete(f'/api/songs/{sid}/release').json, {'ok': True})
        after = self.row(sid)
        self.assertEqual(after['release_tracking_enabled'], 0)
        for field in ('title', 'lyrics', 'assigned_artist', 'is_favorite', 'is_standout', 'review_status', 'reviewed_at',
                      'release_notes', 'cover_art', 'release_checklist', 'release_date', 'audio_file_path'):
            self.assertEqual(after[field], before[field], field)
        self.assertEqual(self.titles(), [])
        cands = [s['id'] for s in self.c.get('/api/release_candidates').json['songs']]
        self.assertIn(sid, cands)

    def test_untracking_unknown_id_creates_nothing(self):
        before = self.env.rows()
        self.assertEqual(self.c.delete('/api/songs/424242/release').status_code, 200)
        self.assertEqual(self.env.rows(), before)


class Idempotence(ReleaseCase):
    def test_repeating_the_same_patch_changes_nothing_that_matters(self):
        sid = self.song('Twice', lyrics='clean words')
        self.release(sid, release_date='2026-11-06')
        first = self.row(sid)
        self.release(sid, release_date='2026-11-06')
        second = self.row(sid)
        for key in first:
            if key not in ('release_updated_at', 'updated_at'):
                self.assertEqual(second[key], first[key], key)
        self.assertEqual(self.undo_count(), 1)

    def test_changing_only_the_date_leaves_other_fields_alone(self):
        sid = self.tracked('Move', '2026-11-06', release_notes='n', cover_art='c.png')
        before = self.row(sid)
        self.release(sid, release_date='2026-11-13')
        after = self.row(sid)
        self.assertEqual(after['release_date'], '2026-11-13')
        for key in ('title', 'assigned_artist', 'release_notes', 'cover_art', 'release_created_at', 'is_standout', 'review_status'):
            self.assertEqual(after[key], before[key], key)

    def test_promo_link_is_kept_unless_the_body_sends_one(self):
        sid = self.song('Link', google_drive_promo_link='https://drive.example/x')
        self.release(sid, release_date='2026-11-06')
        self.assertEqual(self.row(sid)['google_drive_promo_link'], 'https://drive.example/x')
        self.release(sid, release_date='2026-11-06', google_drive_promo_link='https://drive.example/y')
        self.assertEqual(self.row(sid)['google_drive_promo_link'], 'https://drive.example/y')

    def test_legacy_dated_rows_become_tracked_by_the_migration(self):
        path = self.env.root / 'legacy.db'
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row      # get_db() sets this in the real app
        conn.execute('CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, assigned_artist TEXT, lyrics TEXT, '
                     'version TEXT, is_favorite INTEGER, created_at, updated_at, style_description TEXT, source_account TEXT, reason TEXT)')
        conn.execute('ALTER TABLE songs ADD COLUMN release_date TEXT')
        conn.execute("INSERT INTO songs (id,title,release_date) VALUES (1,'Dated','2026-05-01'),(2,'Plain',NULL)")
        self.app.ensure_schema(conn)
        got = {r[0]: r[1] for r in conn.execute('SELECT id, release_tracking_enabled FROM songs')}
        conn.close()
        self.assertEqual(got, {1: 1, 2: 0})


class DistroKidStatus(ReleaseCase):
    def test_new_schedule_needs_upload_and_board_exposes_it(self):
        sid = self.tracked('New schedule', '2026-11-06', is_uploaded=0)
        self.assertEqual(self.row(sid)['is_uploaded'],0)
        board = self.c.get('/api/releases/board').json
        self.assertEqual(next(s for s in board['songs'] if s['id']==sid)['is_uploaded'],0)
        self.assertEqual(next(s for s in self.c.get('/api/releases').json['songs'] if s['id']==sid)['is_uploaded'],0)

    def test_upload_confirmation_is_reversible_and_preserves_date_and_decisions(self):
        sid = self.tracked('Upload status', '2026-11-06', release_notes='keep this', is_uploaded=0)
        for flag in (1,0):
            before = self.row(sid)
            response = self.c.patch(f'/api/songs/{sid}',json={'is_uploaded':flag})
            self.assertEqual(response.status_code,200,response.json)
            after = self.row(sid)
            self.assertEqual(after,dict(before,is_uploaded=flag,updated_at=after['updated_at']))
            board = self.c.get('/api/releases/board').json
            self.assertEqual(next(s for s in board['songs'] if s['id']==sid)['is_uploaded'],flag)
            self.assertEqual(next(s for s in board['songs'] if s['id']==sid)['state'],'scheduled' if flag else 'planned')
            self.assertEqual(self.c.get('/api/releases').json['songs'][0]['release_status'],'Scheduled' if flag else 'Unscheduled')

    def test_unuploaded_past_and_future_dates_stay_planned_and_do_not_fill_runway(self):
        for title,rd in [('Past','2026-10-01'),('Future','2026-10-16')]:
            self.tracked(title,rd,is_uploaded=0)
        board=self.c.get('/api/releases/board').json
        self.assertEqual(board['counts'],{'out':0,'scheduled':0,'planned':2})
        self.assertEqual(board['runway']['fridays'],0)
        self.assertEqual(self.c.get('/api/releases').json['active_ids'],[])

    def test_uploaded_without_date_stays_planned_until_dated(self):
        sid=self.tracked('Uploaded without date',is_uploaded=1)
        self.assertEqual(self.c.get('/api/releases/board').json['songs'][0]['state'],'planned')
        self.release(sid,release_date='2026-11-06')
        self.assertEqual(self.c.get('/api/releases/board').json['songs'][0]['state'],'scheduled')

    def test_changing_date_does_not_change_upload_confirmation(self):
        sid = self.tracked('Confirmed','2026-11-06',is_uploaded=1)
        self.assertEqual(self.release(sid,release_date='2026-11-13').status_code,200)
        self.assertEqual(self.row(sid)['is_uploaded'],1)

    def test_upload_status_rejects_invalid_values(self):
        sid = self.tracked('Validation','2026-11-06',is_uploaded=0)
        for value in ('yes',2,None):
            self.assertEqual(self.c.patch(f'/api/songs/{sid}',json={'is_uploaded':value}).status_code,400)
        self.assertEqual(self.row(sid)['is_uploaded'],0)


class SavedForLater(ReleaseCase):
    def test_save_and_restore_preserve_song_and_release_details(self):
        sid=self.tracked('Later','2026-11-06',is_uploaded=0,release_notes='keep this')
        for flag in (1,0):
            before=self.row(sid)
            result=self.c.patch(f'/api/songs/{sid}',json={'release_saved_for_later':flag})
            self.assertEqual(result.status_code,200,result.json)
            after=self.row(sid)
            self.assertEqual(after,dict(before,release_saved_for_later=flag,updated_at=after['updated_at']))
            item=next(s for s in self.c.get('/api/releases/board').json['songs'] if s['id']==sid)
            self.assertEqual((item['state'],item['release_saved_for_later']),('planned',flag))

    def test_only_planned_songs_can_be_saved(self):
        for sid in (self.song('Untracked'),self.tracked('Scheduled','2026-11-06',is_uploaded=1),self.tracked('Out','2026-10-01',is_uploaded=1)):
            self.assertEqual(self.c.patch(f'/api/songs/{sid}',json={'release_saved_for_later':1}).status_code,409)
            self.assertEqual(self.row(sid)['release_saved_for_later'],0)

    def test_reject_invalid_values(self):
        sid=self.tracked('Validation')
        for value in (None,'yes',2,-1):
            self.assertEqual(self.c.patch(f'/api/songs/{sid}',json={'release_saved_for_later':value}).status_code,400)


class AutomaticDates(ReleaseCase):
    def test_today_or_next_choice_on_tuesdays_and_fridays(self):
        ids=[self.tracked('First'),self.tracked('Second')]
        for today,include,expected in [
                ((2026,10,20),True,['2026-10-20','2026-10-23']),
                ((2026,10,20),False,['2026-10-23','2026-10-27']),
                ((2026,10,16),True,['2026-10-16','2026-10-20']),
                ((2026,10,16),False,['2026-10-20','2026-10-23'])]:
            with self.subTest(today=today,include=include):
                self.app.date=fixed_date(*today)
                self.env.db.execute('UPDATE songs SET release_date=NULL');self.env.db.commit()
                result=self.c.post('/api/releases/auto-date',json={'song_ids':ids,'start_today':include})
                self.assertEqual(result.status_code,200,result.json)
                self.assertEqual([a['release_date'] for a in result.json['assignments']],expected)

    def test_start_today_still_skips_occupied_artist_slots(self):
        self.app.date=fixed_date(2026,10,20)
        self.tracked('Reserved today','2026-10-20')
        sid=self.tracked('Undated')
        result=self.c.post('/api/releases/auto-date',json={'song_ids':[sid],'start_today':True})
        self.assertEqual(result.json['assignments'][0]['release_date'],'2026-10-23')

    def test_invalid_start_today_choice_changes_nothing(self):
        sid=self.tracked('Undated')
        before=self.row(sid)
        for value in (True,'yes',1,None):
            self.assertEqual(self.c.post('/api/releases/auto-date',json={'song_ids':[sid],'start_today':value}).status_code,400)
            self.assertEqual(self.row(sid),before)

    def test_assigns_tuesday_friday_dates_in_requested_order_and_preserves_other_fields(self):
        self.tracked('Reserved Friday','2026-10-16')
        self.tracked('Reserved Tuesday','2026-10-20',is_uploaded=0)
        self.tracked('Other artist','2026-10-23',assigned_artist='Protest V')
        saved=self.tracked('Saved',release_saved_for_later=1)
        ids=[self.tracked(name,is_uploaded=0) for name in ('Zebra','Alpha','Middle')]
        order=[ids[2],ids[0],ids[1]]
        before={sid:self.row(sid) for sid in ids+[saved]}
        result=self.c.post('/api/releases/auto-date',json={'song_ids':order})
        self.assertEqual(result.status_code,200,result.json)
        self.assertEqual(result.json['assignments'],[{'id':sid,'release_date':rd} for sid,rd in zip(order,['2026-10-23','2026-10-27','2026-10-30'])])
        for sid in ids:
            after=self.row(sid)
            self.assertEqual(after,dict(before[sid],release_date=after['release_date'],release_updated_at=after['release_updated_at'],updated_at=after['updated_at']))
            self.assertEqual(after['is_uploaded'],0)
        self.assertEqual(self.row(saved),before[saved])

    def test_stale_or_saved_selection_changes_nothing(self):
        good=self.tracked('Undated')
        dated=self.tracked('Dated','2026-10-16',is_uploaded=0)
        saved=self.tracked('Saved',release_saved_for_later=1)
        for bad in (dated,saved,999999):
            before=self.row(good)
            result=self.c.post('/api/releases/auto-date',json={'song_ids':[good,bad]})
            self.assertEqual(result.status_code,409)
            self.assertEqual(self.row(good),before)

    def test_bad_order_lists_are_rejected(self):
        for ids in ([],[1,1],['1'],[True],None):
            self.assertEqual(self.c.post('/api/releases/auto-date',json={'song_ids':ids}).status_code,400)

    def test_database_failure_rolls_back_the_entire_batch(self):
        first=self.tracked('First')
        second=self.tracked('Second')
        before={sid:self.row(sid) for sid in (first,second)}
        self.env.db.execute(f"CREATE TRIGGER reject_test_date BEFORE UPDATE OF release_date ON songs WHEN NEW.id={second} BEGIN SELECT RAISE(ABORT,'Fixture date failure'); END")
        self.env.db.commit()
        self.assertEqual(self.c.post('/api/releases/auto-date',json={'song_ids':[first,second]}).status_code,409)
        self.assertEqual({sid:self.row(sid) for sid in (first,second)},before)

    def test_upload_confirmation_saves_both_fields_together(self):
        sid=self.tracked('Upload')
        before=self.row(sid)
        result=self.c.post(f'/api/songs/{sid}/distrokid-upload',json={'release_date':'2026-11-06'})
        self.assertEqual(result.status_code,200,result.json)
        after=self.row(sid)
        self.assertEqual(after,dict(before,release_date='2026-11-06',is_uploaded=1,release_updated_at=after['release_updated_at'],updated_at=after['updated_at']))
        self.assertEqual(next(s for s in self.c.get('/api/releases/board').json['songs'] if s['id']==sid)['state'],'scheduled')

    def test_bad_or_conflicting_upload_date_changes_neither_field(self):
        sid=self.tracked('Upload')
        for rd in ('','2026-02-30','11/06/2026',None):
            before=self.row(sid)
            self.assertEqual(self.c.post(f'/api/songs/{sid}/distrokid-upload',json={'release_date':rd}).status_code,400)
            self.assertEqual(self.row(sid),before)
        self.release(sid,release_date='2026-11-13')
        before=self.row(sid)
        self.assertEqual(self.c.post(f'/api/songs/{sid}/distrokid-upload',json={'release_date':'2026-11-06'}).status_code,409)
        self.assertEqual(self.row(sid),before)


class Explicit(ReleaseCase):
    def test_detection_uses_whole_words(self):
        d = self.app.detect_explicit
        self.assertTrue(all(map(d, ['Fuck this', 'what a BITCH', 'hoes mad', 'so f**k', 'shit.'])))
        self.assertFalse(any(map(d, ['', None, 'class assume cocktail', 'Scunthorpe', 'document the dickens'])))

    def test_common_explicit_inflections_are_recognized(self):
        for lyrics in ['motherfuckers', 'fucks', 'fuckers', 'shitty', 'shits', 'bitching', 'bullshitters']:
            with self.subTest(lyrics=lyrics):
                self.assertTrue(self.app.detect_explicit(lyrics))

    def test_startup_refresh_repairs_old_labels_without_changing_decisions(self):
        sid = self.song('Stale label', lyrics='those motherfuckers', explicit=0,
                        review_status='active', is_standout=1, reviewed_at='2026-10-01 12:00:00')
        before = self.row(sid)
        self.env.db.execute("UPDATE app_metadata SET value='1' WHERE key='explicit_label_sync_version'")
        self.app.ensure_schema(self.env.db)
        self.env.db.commit()
        after = self.row(sid)
        self.assertEqual(after['explicit'],1)
        for field in REVIEW_FIELDS + ('release_date','release_tracking_enabled','assigned_artist','lyrics'):
            self.assertEqual(after[field],before[field],field)
        self.app.ensure_schema(self.env.db)
        self.env.db.commit()
        self.assertEqual(self.row(sid),after,'second startup is idempotent')

    def test_editing_lyrics_refreshes_explicit_both_directions_without_tracking(self):
        sid = self.song('Velvet example', lyrics='clean words')
        response = self.c.patch(f'/api/songs/{sid}', json={'lyrics':'...shit.\nBut reason gets real fucking quiet'})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(self.row(sid)['explicit'], 1)
        self.assertEqual(self.row(sid)['release_tracking_enabled'], 0)
        response = self.c.patch(f'/api/songs/{sid}', json={'lyrics':'quiet words'})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(self.row(sid)['explicit'], 0)

    def test_release_and_track_set_the_flag_from_lyrics(self):
        a, b = self.song('Dirty', lyrics=EXPLICIT), self.song('Clean', lyrics='sunshine')
        self.release(a, release_date='2026-11-06'); self.c.post(f'/api/songs/{b}/release/track')
        self.assertEqual((self.row(a)['explicit'], self.row(b)['explicit']), (1, 0))

    def test_scan_updates_only_tracked_non_artifact_songs(self):
        t = self.tracked('Tracked', lyrics='fine')
        art = self.song('Art', release_tracking_enabled=1, release_artifacts=1, lyrics=EXPLICIT)
        free = self.song('Free', lyrics=EXPLICIT)
        self.env.db.execute('UPDATE songs SET lyrics=? WHERE id=?', [EXPLICIT, t]); self.env.db.commit()
        r = self.c.post('/api/releases/scan_explicit').json
        self.assertEqual(r, {'scanned': 1, 'explicit': 1})
        self.assertEqual((self.row(t)['explicit'], self.row(art)['explicit'], self.row(free)['explicit']), (1, 0, 0))

    def test_explicit_filter_on_the_list(self):
        self.tracked('Dirty', lyrics=EXPLICIT); self.tracked('Clean', lyrics='nice')
        self.assertEqual(self.titles(explicit='Explicit'), ['Dirty'])
        self.assertEqual(self.titles(explicit='Clean'), ['Clean'])
        self.assertEqual(sorted(self.titles(explicit='All')), ['Clean', 'Dirty'])


class Listing(ReleaseCase):
    def test_only_live_tracked_songs_are_listed(self):
        self.tracked('Yes')
        self.song('Untracked')
        self.song('Archived', release_tracking_enabled=1, is_archived=1)
        self.song('Artifact', release_tracking_enabled=1, release_artifacts=1)
        self.assertEqual(self.titles(), ['Yes'])
        self.assertEqual(self.c.get('/api/releases').json['summary']['total'], 1)

    def test_default_order_is_dated_newest_first_then_planned_by_title(self):
        self.tracked('Zed'); self.tracked('Alpha')
        self.tracked('Old', '2026-09-01'); self.tracked('New', '2026-12-01')
        self.assertEqual(self.titles(), ['New', 'Old', 'Alpha', 'Zed'])

    def test_filters_by_status_artist_and_search(self):
        self.tracked('Out Song', '2026-09-01'); self.tracked('Soon Song', '2026-12-01')
        self.tracked('Plan Song', assigned_artist='Protest V')
        self.assertEqual(self.titles(status='Released'), ['Out Song'])
        self.assertEqual(self.titles(status='Scheduled'), ['Soon Song'])
        self.assertEqual(self.titles(status='Unscheduled'), ['Plan Song'])
        self.assertEqual(self.titles(artist='Protest V'), ['Plan Song'])
        self.assertEqual(self.titles(search='soon'), ['Soon Song'])

    def test_summary_reports_dates_counts_and_active_release(self):
        self.tracked('Old', '2026-09-01'); self.tracked('Newer', '2026-10-10')
        self.tracked('Later', '2026-11-20'); self.tracked('Soon', '2026-10-30'); self.tracked('Plan')
        j = self.c.get('/api/releases').json
        s = j['summary']
        self.assertEqual((s['released'], s['scheduled'], s['unscheduled'], s['total']), (2, 2, 1, 5))
        self.assertEqual((s['last_released_date'], s['next_scheduled_date']), ('2026-10-10', '2026-10-30'))
        self.assertEqual(s['active_titles'], ['Newer'])
        self.assertEqual(len(s['calendar_releases']), 4, 'planned songs have no calendar entry')
        self.assertEqual(s['by_artist'], [{'assigned_artist': 'Stillwater Pace', 'count': 5}])

    def test_candidates_exclude_tracked_archived_artifact_and_copyright_songs(self):
        self.tracked('Tracked'); self.song('Archived', is_archived=1); self.song('Artifact', release_artifacts=1)
        cr = self.env.library / 'Copyright Music' / 'c.wav'
        self.song('Copyright', audio_file_path=str(cr), audio_file_name='c.wav', audio_file_present=1)
        self.song('Good')
        self.assertEqual([s['title'] for s in self.c.get('/api/release_candidates').json['songs']], ['Good'])

    def test_candidates_order_filter_and_limit(self):
        self.song('b-noaudio'); self.song('a-audio', audio=True); self.song('z-fire-audio', audio=True, is_standout=1)
        self.song('p', assigned_artist='Protest V')
        order = [s['title'] for s in self.c.get('/api/release_candidates').json['songs']]
        self.assertEqual(order[:3], ['z-fire-audio', 'a-audio', 'b-noaudio'])
        self.assertEqual([s['title'] for s in self.c.get('/api/release_candidates?artist=Protest V').json['songs']], ['p'])
        self.assertEqual([s['title'] for s in self.c.get('/api/release_candidates?search=audio').json['songs']],
                         ['z-fire-audio', 'a-audio', 'b-noaudio'])
        self.assertEqual([s['title'] for s in self.c.get('/api/release_candidates?search=fire').json['songs']], ['z-fire-audio'])
        for i in range(15):
            self.song(f'many{i:02d}')
        self.assertEqual(len(self.c.get('/api/release_candidates').json['songs']), 12)


class Slots(ReleaseCase):
    def test_defaults_hold_amias_voss_back(self):
        self.assertEqual(self.c.get('/api/releases/slots').json,
                         {'Stillwater Pace': 1, 'Protest V': 1, 'Amias Voss': 0, 'Neutral': 0})

    def test_put_clamps_ignores_unknown_artists_and_persists(self):
        r = self.c.put('/api/releases/slots', json={'Amias Voss': 9, 'Protest V': -3, 'Nobody': 2}).json
        self.assertEqual((r['Amias Voss'], r['Protest V'], r['Stillwater Pace'], 'Nobody' in r), (4, 0, 1, False))
        self.assertEqual(self.c.get('/api/releases/slots').json, r)

    def test_invalid_count_is_rejected_and_nothing_is_saved(self):
        self.assertEqual(self.c.put('/api/releases/slots', json={'Amias Voss': 'lots'}).status_code, 400)
        self.assertIsNone(self.env.metadata('release_slots'))
        self.assertEqual(self.c.get('/api/releases/slots').json['Amias Voss'], 0)

    def test_corrupt_saved_slots_fall_back_to_defaults(self):
        self.env.db.execute("INSERT INTO app_metadata VALUES ('release_slots','{not json')"); self.env.db.commit()
        self.assertEqual(self.c.get('/api/releases/slots').json['Stillwater Pace'], 1)


class Board(ReleaseCase):
    def test_optional_tuesdays_do_not_fill_or_gate_required_friday_runway(self):
        self.tracked('SP Tuesday','2026-10-20')
        self.tracked('PV Tuesday','2026-10-20',assigned_artist='Protest V')
        self.assertEqual(self.board()['runway']['fridays'],0)
        self.tracked('SP Friday','2026-10-16')
        self.tracked('PV Friday','2026-10-16',assigned_artist='Protest V')
        self.assertEqual(self.board()['runway']['fridays'],1,'empty Tuesday before Friday does not create a gap')

    def board(self):
        return self.c.get('/api/releases/board').json

    def test_first_friday_is_the_next_friday_and_skips_today_when_today_is_friday(self):
        self.assertEqual(self.board()['runway']['first_friday'], '2026-10-16')
        self.app.date = fixed_date(*FRI)
        self.assertEqual(self.board()['runway']['first_friday'], '2026-10-23')

    def test_runway_counts_consecutive_fridays_where_every_active_slot_is_filled(self):
        for d in ('2026-10-16', '2026-10-23'):
            self.tracked(f'SP {d}', d); self.tracked(f'PV {d}', d, assigned_artist='Protest V')
        self.tracked('SP later', '2026-10-30')           # Protest V missing on the 30th
        self.assertEqual(self.board()['runway'], {'fridays': 2, 'through': '2026-10-23', 'first_friday': '2026-10-16'})

    def test_amias_voss_does_not_gate_the_runway_until_its_slot_is_on(self):
        self.tracked('SP', '2026-10-16'); self.tracked('PV', '2026-10-16', assigned_artist='Protest V')
        self.assertEqual(self.board()['runway']['fridays'], 1)
        self.c.put('/api/releases/slots', json={'Amias Voss': 1})
        self.assertEqual(self.board()['runway']['fridays'], 0, 'AV now needs a song on that Friday too')
        self.tracked('AV', '2026-10-16', assigned_artist='Amias Voss')
        self.assertEqual(self.board()['runway']['fridays'], 1)

    def test_a_tracked_amias_voss_song_is_listed_but_planned_while_the_slot_is_off(self):
        sid = self.tracked('Held', assigned_artist='Amias Voss')
        item = next(s for s in self.board()['songs'] if s['id'] == sid)
        self.assertEqual((item['assigned_artist'], item['state']), ('Amias Voss', 'planned'))
        self.assertEqual(self.board()['slots']['Amias Voss'], 0)

    def test_dates_not_after_today_do_not_occupy_a_slot(self):
        self.tracked('SP today', '2026-10-14'); self.tracked('PV past', '2026-10-01', assigned_artist='Protest V')
        self.assertEqual(self.board()['runway']['fridays'], 0)

    def test_next_open_friday_per_artist_respects_slot_counts(self):
        self.tracked('SP', '2026-10-16')
        n = self.board()['next_open']
        self.assertEqual((n['Stillwater Pace'], n['Protest V'], n['Amias Voss'], n['Neutral']),
                         ('2026-10-23', '2026-10-16', '2026-10-16', '2026-10-16'))
        self.c.put('/api/releases/slots', json={'Stillwater Pace': 2})
        self.assertEqual(self.board()['next_open']['Stillwater Pace'], '2026-10-16')

    def test_ready_to_release_lists_fire_songs_that_are_not_yet_tracked(self):
        ok = self.song('Ready', audio=True, is_standout=1, review_status='active', reviewed_at='2026-10-01 10:00:00')
        self.song('No audio', is_standout=1); self.song('Not fire', audio=True)
        self.song('Archived', audio=True, is_standout=1, is_archived=1); self.song('Art', audio=True, is_standout=1, release_artifacts=1)
        self.tracked('Already', audio=True)
        ready = self.board()['ready']
        self.assertEqual({k: [s['id'] for s in v] for k, v in ready.items()}, {'Stillwater Pace': [ok]})


class Export(ReleaseCase):
    def export(self, query=''):
        r = self.c.post('/api/releases/export' + query)
        self.assertEqual(r.status_code, 200, r.json)
        return r.json

    def test_export_writes_matching_json_and_csv_with_correct_states(self):
        self.tracked('Planned'); self.tracked('Out', '2026-09-01', lyrics=EXPLICIT, release_notes='n'); self.tracked('Soon', '2026-12-01')
        self.song('Hidden', release_tracking_enabled=1, is_archived=1)
        out = self.export('?open=0')
        self.assertEqual(out['count'], 3)
        csv_path, json_path = [Path(p) for p in out['files']]
        records = json.loads(json_path.read_text('utf-8'))['releases']
        self.assertEqual([(r['title'], r['state']) for r in records], [('Out', 'Out'), ('Soon', 'Scheduled'), ('Planned', 'Planned')])
        self.assertEqual((records[0]['explicit'], records[0]['fire'], records[0]['notes']), (True, True, 'n'))
        with open(csv_path, encoding='utf-8-sig', newline='') as fh:
            rows = list(csv.DictReader(fh))
        self.assertEqual([r['title'] for r in rows], ['Out', 'Soon', 'Planned'])
        self.assertEqual(csv_path.parent, self.env.library / 'Release Exports')

    def test_open_flag_controls_whether_explorer_is_launched(self):
        self.tracked('One')
        self.export('?open=0'); self.assertEqual(self.opened, [])
        out = self.export(); self.assertEqual(self.opened, [out['folder']])

    def test_empty_export_still_produces_valid_files(self):
        out = self.export('?open=0')
        self.assertEqual(out['count'], 0)
        csv_path, json_path = [Path(p) for p in out['files']]
        self.assertEqual(json.loads(json_path.read_text('utf-8'))['releases'], [])
        self.assertEqual(csv_path.read_text('utf-8-sig').strip(), 'title')


class DataSafety(ReleaseCase):
    def seed(self):
        self.song('A', review_status='hold', reviewed_at='2026-09-01 09:00:00', cover_art='a.png', release_checklist='{"x":1}')
        self.song('B', review_status='active', is_standout=1, is_favorite=1, reviewed_at='2026-09-02 09:00:00', lyrics=EXPLICIT)
        self.tracked('C', '2026-11-06', lyrics=EXPLICIT, cover_art='c.png', release_notes='keep me')
        self.song('D')

    def test_housekeeping_calls_never_change_any_review_decision(self):
        self.seed()
        before = self.env.snapshot(REVIEW_FIELDS + ('is_favorite', 'assigned_artist', 'cover_art', 'release_checklist', 'release_notes'))
        tracked_id = self.env.rows('release_tracking_enabled = 1')[0]['id']
        self.c.post('/api/releases/scan_explicit')
        self.c.put('/api/releases/slots', json={'Amias Voss': 1, 'Neutral': 2})
        self.c.post('/api/releases/export?open=0')
        for url in ('/api/releases', '/api/releases/board', '/api/release_candidates', '/api/releases/slots'):
            self.assertEqual(self.c.get(url).status_code, 200)
        self.c.delete(f'/api/songs/{tracked_id}/release')
        after = self.env.snapshot(REVIEW_FIELDS + ('is_favorite', 'assigned_artist', 'cover_art', 'release_checklist', 'release_notes'))
        self.assertEqual(after, before)

    def test_tracking_only_ever_promotes_the_target_song(self):
        self.seed()
        before = self.env.snapshot(REVIEW_FIELDS + ('is_favorite',))
        a = self.env.rows("title = 'A'")[0]['id']                      # on hold
        self.release(a, release_date='2026-12-01')
        after = self.env.snapshot(REVIEW_FIELDS + ('is_favorite',))
        self.assertEqual({k: v for k, v in after.items() if k != a}, {k: v for k, v in before.items() if k != a})
        self.assertEqual((after[a]['review_status'], after[a]['is_standout']), ('active', 1))

    def test_cover_art_checklist_and_notes_survive_every_release_operation(self):
        sid = self.song('Keeper', cover_art='keep.png', release_checklist='{"done":true}', release_notes='note')
        self.release(sid, release_date='2026-11-06'); self.c.post(f'/api/songs/{sid}/release/track')
        self.release(sid, release_date=''); self.c.post('/api/releases/scan_explicit')
        self.c.delete(f'/api/songs/{sid}/release')
        r = self.row(sid)
        self.assertEqual((r['cover_art'], r['release_checklist'], r['release_notes']), ('keep.png', '{"done":true}', 'note'))

    def test_every_request_repairs_a_fire_song_that_is_not_active(self):
        # Characterisation: ensure_schema() runs per request and forces standout => review_status 'active'.
        sid = self.song('Odd', is_standout=1, review_status='hold')
        self.c.get('/api/releases/slots')
        self.assertEqual(self.row(sid)['review_status'], 'active')

    def test_a_failed_request_leaves_the_song_exactly_as_it_was(self):
        sid = self.song('Safe', lyrics='x')
        before = self.row(sid)
        self.release(sid, release_date='bad-date')
        self.assertEqual(self.row(sid), before)
        self.assertEqual(self.undo_count(), 0)


if __name__ == '__main__':
    unittest.main(verbosity=1)
