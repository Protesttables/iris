"""Run from Iris root: python tools/test_review_queue.py   Temp database and temp library only.

Review queue, review decisions, Undo, Archive/Restore (real file moves), artist rename, song CRUD,
Suno candidates, and the "Copyright Music never enters the library" rule. Everything runs the real
Flask routes in app.py against a throwaway library (tools/iris_fixture.py); the live DB and the X:
drive are never touched.
"""
import hashlib
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv

QUEUE, HOLD, ARCHIVE_MUSIC, ARCHIVE_LYRICS = 'Review Queue', 'Needs Review', 'Archive/Music', 'Archive/Lyrics'


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class IrisCase(unittest.TestCase):
    # The app is Windows-first: path_key() relies on os.path.normcase() lowercasing, and SQL compares
    # LOWER(stored path) with it. On case-sensitive systems that would never match, so outside Windows
    # setUp() swaps in a lowercasing path_key to emulate Windows and keep realistic mixed-case names.
    LOWER_NAMES = False

    def fname(self, name):
        return name.lower() if self.LOWER_NAMES else name

    def setUp(self):
        self.env = IrisEnv()
        self.lib = self.env.library
        self.app = self.env.app_module
        self.client = self.env.client
        if os.name != 'nt':
            self.app.path_key = lambda path: os.path.normcase(os.path.normpath(path or '')).lower()

    def tearDown(self):
        self.env.close()

    # -- helpers ------------------------------------------------------------
    def path(self, name, folder=''):
        name = self.fname(name)
        return (self.lib / folder / name) if folder else (self.lib / name)

    def put(self, name, folder='', data=None):
        target = self.path(name, folder)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data if data is not None else (f'audio:{folder}/{name}'.encode() * 40))
        return target

    def song(self, title, folder='', name=None, data=None, **fields):
        """A song whose real file lives in the temp library. Complete metadata by default."""
        name = self.fname(name or f'{title}.wav')
        target = self.put(name, folder, data)
        fields.setdefault('style_description', 'a style')
        fields.setdefault('lyrics', 'some words')
        fields.setdefault('source_account', 'acct')
        fields.setdefault('version', 'v5')
        return self.env.add_song(title, audio_file_name=name, audio_file_path=str(target),
                                 audio_file_present=1, **fields)

    def sql(self, query, args=()):
        self.env.db.execute(query, args)
        self.env.db.commit()

    def post(self, url, body=None):
        return self.client.post(url, json=body if body is not None else {})

    def review(self, song_id, status):
        return self.post(f'/api/songs/{song_id}/review', {'review_status': status})

    def titles(self, response):
        return [s['title'] for s in response.json['songs']]

    def queue_titles(self, scope, **args):
        query = '&'.join(f'{k}={v}' for k, v in dict(scope=scope, **args).items())
        response = self.client.get('/api/review_queue?' + query)
        self.assertEqual(response.status_code, 200, response.json)
        return self.titles(response)

    def decision_state(self, song_id):
        row = self.env.row(song_id)
        return {f: row[f] for f in self.app.REVIEW_UNDO_FIELDS if f != 'id'} | {
            'path': row['audio_file_path'], 'name': row['audio_file_name']}


# ─────────────────────────────── /api/songs ───────────────────────────────
class ListSongsTests(IrisCase):
    def test_default_list_shows_only_active_playable_songs(self):
        self.song('Playable')
        self.song('Archived', is_archived=1)
        self.env.add_song('No Audio')  # audio_file_present = 0
        response = self.client.get('/api/songs')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.titles(response), ['Playable'])
        self.assertEqual(response.json['total'], 1)

    def test_archive_filter_only_and_all(self):
        self.song('Live')
        self.song('Gone', is_archived=1, archive_reason='Other')
        self.assertEqual(self.titles(self.client.get('/api/songs?archive=only')), ['Gone'])
        self.assertEqual(sorted(self.titles(self.client.get('/api/songs?archive=all'))), ['Gone', 'Live'])

    def test_artist_filters_and_invalid_artist(self):
        self.song('A', assigned_artist='Stillwater Pace')
        self.song('B', assigned_artist='Protest V')
        self.song('C', assigned_artist='Amias Voss')
        self.assertEqual(self.titles(self.client.get('/api/songs?artist=Protest V')), ['B'])
        self.assertEqual(self.titles(self.client.get('/api/songs?artists=Stillwater Pace,Amias Voss')), ['A', 'C'])
        self.assertEqual(self.client.get('/api/songs?artists=Nobody').status_code, 400)

    def test_search_favorites_and_standout_filters(self):
        self.song('Moonlight Drive', is_favorite=1)
        self.song('Daylight', is_standout=1)
        self.song('Plain')
        self.assertEqual(self.titles(self.client.get('/api/songs?search=light')), ['Daylight', 'Moonlight Drive'])
        self.assertEqual(self.titles(self.client.get('/api/songs?favorites=1')), ['Moonlight Drive'])
        self.assertEqual(self.titles(self.client.get('/api/songs?standouts=1')), ['Daylight'])
        self.assertEqual(self.titles(self.client.get('/api/songs?standouts=exclude')), ['Moonlight Drive', 'Plain'])

    def test_review_filter_validates_and_filters(self):
        self.song('U')
        self.song('K', review_status='active')
        self.song('H', review_status='hold')
        self.assertEqual(self.titles(self.client.get('/api/songs?review=hold')), ['H'])
        self.assertEqual(self.titles(self.client.get('/api/songs?review=active')), ['K'])
        self.assertEqual(self.client.get('/api/songs?review=bogus').status_code, 400)

    def test_invalid_filters_are_rejected(self):
        self.assertEqual(self.client.get('/api/songs?added_recent=99').status_code, 400)
        self.assertEqual(self.client.get('/api/songs?states=nonsense').status_code, 400)
        self.assertEqual(self.client.get('/api/songs?folder=nowhere').status_code, 400)

    def test_title_sorts_are_alphabetical_across_all_model_versions(self):
        self.song('Zebra', version='v5')
        self.song('Apple', version='v3')
        self.song('Mango', version='Unknown')
        self.song('Yak', version='v4.5')
        response = self.client.get('/api/songs?sort=title')
        order = self.titles(response)
        self.assertEqual(order, ['Apple', 'Mango', 'Yak', 'Zebra'])
        self.assertEqual(self.titles(self.client.get('/api/songs?sort=title_desc')), ['Zebra', 'Yak', 'Mango', 'Apple'])
        flags = {s['title']: s['is_legacy'] for s in response.json['songs']}
        self.assertEqual(flags, {'Zebra': 0, 'Yak': 0, 'Apple': 1, 'Mango': 1})
        self.assertEqual(self.titles(self.client.get('/api/songs?legacy=only')) and sorted(
            self.titles(self.client.get('/api/songs?legacy=only'))), ['Apple', 'Mango'])
        self.assertEqual(sorted(self.titles(self.client.get('/api/songs?legacy=no'))), ['Yak', 'Zebra'])

    def test_all_songs_title_paging_stays_sorted_with_mixed_versions_and_duplicate_titles(self):
        fixtures = [('Yak','v5'),('Delta','Unknown'),('Apple','v3'),('Zebra','v6'),
                    ('Delta','v5.5'),('Mango','v4'),('Bravo','Unclassified')]
        records=[]
        for i,(title,version) in enumerate(fixtures):
            sid=self.song(title,name=f'Ordering {i}.wav',version=version)
            records.append((title,sid))
        original_limit=self.app.PER_PAGE
        self.app.PER_PAGE=3
        try:
            for sort in ('title','title_desc'):
                with self.subTest(sort=sort):
                    expected=sorted(records,key=lambda r:r[1])
                    expected.sort(key=lambda r:r[0].casefold(),reverse=sort=='title_desc')
                    pages=[self.client.get(f'/api/songs?folder=all_songs&sort={sort}&page={page}').json for page in (1,2,3)]
                    actual=[(s['title'],s['id']) for page in pages for s in page['songs']]
                    self.assertEqual(actual,expected)
                    self.assertEqual(len({sid for _,sid in actual}),len(fixtures))
                    self.assertEqual(pages[0]['songs'],self.client.get(f'/api/songs?folder=all_songs&sort={sort}&page=1').json['songs'])
        finally:
            self.app.PER_PAGE=original_limit

    def test_paging_is_stable_complete_and_disjoint(self):
        per_page = self.app.PER_PAGE
        total = per_page + 7
        for i in range(total):
            self.env.add_song(f'Song {i:03d}', audio_file_present=1)
        first = self.client.get('/api/songs?page=1')
        second = self.client.get('/api/songs?page=2')
        self.assertEqual(first.json['total'], total)
        self.assertEqual(len(first.json['songs']), per_page)
        self.assertEqual(len(second.json['songs']), 7)
        ids_one = [s['id'] for s in first.json['songs']]
        ids_two = [s['id'] for s in second.json['songs']]
        self.assertFalse(set(ids_one) & set(ids_two))
        self.assertEqual(len(set(ids_one + ids_two)), total)
        self.assertEqual(self.titles(first), sorted(self.titles(first)))
        self.assertEqual([s['id'] for s in self.client.get('/api/songs?page=1').json['songs']], ids_one)
        self.assertEqual(self.client.get('/api/songs?page=3').json['songs'], [])

    def test_added_newest_and_oldest_sorts(self):
        self.song('Old', first_seen_at='2026-01-01 00:00:00')
        self.song('New', first_seen_at='2026-06-01 00:00:00')
        self.song('Unknown Date')  # NULL first_seen_at always sorts last
        self.assertEqual(self.titles(self.client.get('/api/songs?sort=added_newest')), ['New', 'Old', 'Unknown Date'])
        self.assertEqual(self.titles(self.client.get('/api/songs?sort=added_oldest')), ['Old', 'New', 'Unknown Date'])

    def test_folder_views_and_location_labels(self):
        self.song('Root')
        self.song('Queued', QUEUE)
        self.song('Held', HOLD)
        self.assertEqual(self.titles(self.client.get('/api/songs?folder=library')), ['Root'])
        self.assertEqual(self.titles(self.client.get('/api/songs?folder=review_queue')), ['Queued'])
        self.assertEqual(self.titles(self.client.get('/api/songs?folder=needs_review')), ['Held'])
        where = {s['title']: s['location'] for s in self.client.get('/api/songs').json['songs']}
        self.assertEqual(where, {'Root': 'library', 'Queued': 'review_queue', 'Held': 'needs_review'})

    def test_folder_view_counts_each_physical_recording_once(self):
        shared = self.put('Twin.wav', QUEUE)
        self.env.add_song('Twin A', audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        self.env.add_song('Twin B', audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        response = self.client.get('/api/songs?folder=review_queue')
        self.assertEqual(response.json['total'], 1)
        self.assertEqual(len(response.json['songs']), 1)


# ─────────────────────────────── /api/review_queue ───────────────────────────────
class ReviewQueueScopeTests(IrisCase):
    def test_invalid_scope_and_bad_numbers_rejected(self):
        self.assertEqual(self.client.get('/api/review_queue?scope=nope').status_code, 400)
        self.assertEqual(self.client.get('/api/review_queue?page=abc').status_code, 400)
        self.assertEqual(self.client.get('/api/review_queue?limit=abc').status_code, 400)

    def test_unreviewed_scope_is_the_physical_review_queue_folder(self):
        self.song('In Queue', QUEUE)
        self.song('At Root Unreviewed')  # unreviewed but not in the queue folder
        self.song('Held Back', HOLD)
        self.song('Archived', QUEUE, is_archived=1)
        self.song('Decided', QUEUE, review_status='active')
        self.env.add_song('No Audio')
        self.assertEqual(self.queue_titles('unreviewed'), ['In Queue'])

    def test_clean_and_metadata_scopes_split_the_queue(self):
        self.song('Clean One', QUEUE)
        self.song('Needs Lyrics', QUEUE, lyrics='')
        self.song('Needs Style', QUEUE, style_description='')
        self.assertEqual(self.queue_titles('clean'), ['Clean One'])
        self.assertEqual(sorted(self.queue_titles('metadata')), ['Needs Lyrics', 'Needs Style'])
        self.assertEqual(sorted(self.queue_titles('unreviewed')), ['Clean One', 'Needs Lyrics', 'Needs Style'])

    def test_queue_order_requeued_first_then_oldest(self):
        self.song('Oldest', QUEUE, created_at='2026-01-01 00:00:00')
        self.song('Newer', QUEUE, created_at='2026-03-01 00:00:00')
        self.song('Requeued', QUEUE, created_at='2026-05-01 00:00:00', review_requeued_at='2026-09-01 10:00:00.000')
        self.assertEqual(self.queue_titles('unreviewed'), ['Requeued', 'Oldest', 'Newer'])

    def test_queue_counts_a_shared_recording_once(self):
        shared = self.put('Twin.wav', QUEUE)
        for title in ('Twin A', 'Twin B'):
            self.env.add_song(title, audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        response = self.client.get('/api/review_queue?scope=unreviewed')
        self.assertEqual(response.json['total'], 1)
        self.assertEqual(len(response.json['songs']), 1)

    def test_decision_scopes_show_the_right_songs(self):
        self.song('Kept', review_status='active', reviewed_at='2026-10-01 10:00:00')
        self.song('Fire', review_status='active', is_standout=1, reviewed_at='2026-10-02 10:00:00')
        self.song('Maybe', HOLD, review_status='hold', reviewed_at='2026-10-03 10:00:00')
        self.assertEqual(self.queue_titles('keeps'), ['Kept'])
        self.assertEqual(self.queue_titles('top_tier'), ['Fire'])
        self.assertEqual(self.queue_titles('needs_review'), ['Maybe'])
        self.assertEqual(self.queue_titles('reviewed'), ['Maybe', 'Fire', 'Kept'])

    def test_decision_scopes_hide_legacy_versions_and_incomplete_metadata(self):
        self.song('Modern Keep', review_status='active')
        self.song('Legacy Keep', review_status='active', version='v3')
        self.song('No Lyrics Keep', review_status='active', lyrics='')
        self.assertEqual(self.queue_titles('keeps'), ['Modern Keep'])

    def test_archived_scope_lists_archived_songs_only(self):
        self.song('Live')
        self.song('Shelved', is_archived=1, archive_reason='Other', archived_at='2026-10-01 00:00:00')
        self.assertEqual(self.queue_titles('archived'), ['Shelved'])
        self.assertNotIn('Shelved', self.queue_titles('keeps'))

    def test_recent_scope_only_includes_last_seven_days(self):
        self.song('Fresh', review_status='active', reviewed_at=self.env.db.execute(
            "SELECT datetime('now','-1 days')").fetchone()[0])
        self.song('Stale', review_status='active', reviewed_at=self.env.db.execute(
            "SELECT datetime('now','-30 days')").fetchone()[0])
        self.assertEqual(self.queue_titles('recent'), ['Fresh'])

    def test_neutral_artist_filter_includes_unassigned_without_rewriting_it(self):
        self.song('Core', QUEUE, assigned_artist='Stillwater Pace')
        self.song('Drifter', QUEUE, assigned_artist='Unassigned')
        self.song('Neut', QUEUE, assigned_artist='Neutral')
        self.assertEqual(sorted(self.queue_titles('unreviewed', artist='Neutral')), ['Drifter', 'Neut'])
        self.assertEqual(self.queue_titles('unreviewed', artist='Stillwater Pace'), ['Core'])
        self.assertEqual(self.env.row(self.env.db.execute(
            "SELECT id FROM songs WHERE title='Drifter'").fetchone()[0])['assigned_artist'], 'Unassigned')

    def test_paging_and_limit(self):
        for i in range(5):
            self.song(f'Q{i}', QUEUE, created_at=f'2026-01-0{i + 1} 00:00:00')
        page1 = self.client.get('/api/review_queue?scope=unreviewed&limit=2&page=1').json
        page2 = self.client.get('/api/review_queue?scope=unreviewed&limit=2&page=2').json
        page3 = self.client.get('/api/review_queue?scope=unreviewed&limit=2&page=3').json
        self.assertEqual([s['title'] for s in page1['songs']], ['Q0', 'Q1'])
        self.assertEqual([s['title'] for s in page2['songs']], ['Q2', 'Q3'])
        self.assertEqual([s['title'] for s in page3['songs']], ['Q4'])
        self.assertEqual(page1['total'], 5)


# ─────────────────────────────── review decisions ───────────────────────────────
class ReviewDecisionTests(IrisCase):
    def test_keep_persists_and_moves_file_to_library_root_intact(self):
        sid = self.song('Keeper', QUEUE)
        before = digest(self.path('Keeper.wav', QUEUE))
        response = self.review(sid, 'active')
        self.assertEqual(response.status_code, 200, response.json)
        row = self.env.row(sid)
        self.assertEqual(row['review_status'], 'active')
        self.assertIsNotNone(row['reviewed_at'])
        self.assertEqual(row['audio_file_path'], str(self.path('Keeper.wav')))
        self.assertFalse(self.path('Keeper.wav', QUEUE).exists())
        self.assertEqual(digest(self.path('Keeper.wav')), before)
        self.assertEqual(self.client.get(f'/api/songs/{sid}').json['review_status'], 'active')
        self.assertEqual(self.queue_titles('keeps'), ['Keeper'])
        self.assertEqual(self.queue_titles('unreviewed'), [])

    def test_hold_moves_to_needs_review_clears_fire_and_stamps_time(self):
        sid = self.song('Maybe', review_status='active', is_standout=1)
        self.assertEqual(self.review(sid, 'hold').status_code, 200)
        row = self.env.row(sid)
        self.assertEqual((row['review_status'], row['is_standout']), ('hold', 0))
        self.assertIsNotNone(row['needs_review_since_at'])
        self.assertEqual(row['audio_file_path'], str(self.path('Maybe.wav', HOLD)))
        self.assertTrue(self.path('Maybe.wav', HOLD).is_file())
        self.assertEqual(self.queue_titles('needs_review'), ['Maybe'])

    def test_repeat_hold_keeps_original_needs_review_since(self):
        sid = self.song('Maybe', HOLD, review_status='hold', needs_review_since_at='2020-01-01 00:00:00')
        self.assertEqual(self.review(sid, 'hold').status_code, 200)
        self.assertEqual(self.env.row(sid)['needs_review_since_at'], '2020-01-01 00:00:00')

    def test_back_to_unreviewed_returns_file_to_queue(self):
        sid = self.song('Round Trip', review_status='active')
        self.assertEqual(self.review(sid, 'unreviewed').status_code, 200)
        self.assertEqual(self.env.row(sid)['audio_file_path'], str(self.path('Round Trip.wav', QUEUE)))
        self.assertEqual(self.queue_titles('unreviewed'), ['Round Trip'])

    def test_review_rejects_bad_status_missing_and_archived(self):
        sid = self.song('Plain', QUEUE)
        self.assertEqual(self.review(sid, 'excellent').status_code, 400)
        self.assertEqual(self.review(99999, 'active').status_code, 404)
        shelved = self.song('Shelved', is_archived=1)
        self.assertEqual(self.review(shelved, 'active').status_code, 409)
        self.assertEqual(self.env.row(sid)['review_status'], 'unreviewed')
        self.assertEqual(self.env.row(shelved)['review_status'], 'unreviewed')

    def test_conflicting_shared_decision_is_rejected_without_saving_or_moving(self):
        shared = self.put('Twin.wav', QUEUE)
        a = self.env.add_song('Twin A', audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        b = self.env.add_song('Twin B', audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        response = self.review(a, 'active')
        self.assertEqual(response.status_code, 409)
        self.assertIn('different review decisions', response.json['error'])
        self.assertEqual(self.env.row(a)['review_status'], 'unreviewed')
        self.assertEqual(self.env.row(b)['review_status'], 'unreviewed')
        self.assertTrue(shared.is_file())
        self.assertEqual(self.env.row(a)['audio_file_path'], str(shared))

    def test_archived_duplicate_does_not_strand_a_live_fire_song_in_queue(self):
        sid = self.song('Live Fire', QUEUE)
        before = self.env.row(sid)
        duplicate = self.env.add_song('Archived interpretation', is_archived=1,
            audio_file_path=before['audio_file_path'], audio_file_name=before['audio_file_name'], audio_file_present=1)
        archived_before = self.env.row(duplicate)
        response = self.client.patch(f'/api/songs/{sid}', json={'is_standout':1})
        self.assertEqual(response.status_code, 200, response.json)
        target = str(self.path('Live Fire.wav'))
        self.assertEqual(self.env.row(sid)['audio_file_path'], target)
        self.assertEqual(self.env.row(duplicate), dict(archived_before,
            audio_file_path=target, audio_file_name=self.fname('Live Fire.wav'),
            audio_file_last_seen=self.env.row(duplicate)['audio_file_last_seen'],
            updated_at=self.env.row(duplicate)['updated_at']))

    def test_fire_from_queue_or_revisit_moves_to_library_without_planning_release(self):
        for folder, status in [(QUEUE, 'unreviewed'), (HOLD, 'hold')]:
            with self.subTest(folder=folder):
                sid = self.song('Fire ' + status, folder, review_status=status)
                original = digest(Path(self.env.row(sid)['audio_file_path']))
                response = self.client.patch(f'/api/songs/{sid}', json={'is_standout':1})
                self.assertEqual(response.status_code, 200, response.json)
                row = self.env.row(sid)
                self.assertEqual(row['audio_file_path'], str(self.path('Fire ' + status + '.wav')))
                self.assertEqual(digest(row['audio_file_path']), original)
                self.assertEqual(row['release_tracking_enabled'], 0)
                self.assertIsNone(row['release_date'])

    def test_failed_fire_move_rolls_back_decision_and_preserves_both_files(self):
        sid = self.song('Collision', QUEUE)
        before = self.env.row(sid)
        source_hash = digest(before['audio_file_path'])
        destination = self.put('Collision.wav', data=b'existing other audio')
        destination_hash = digest(destination)
        response = self.client.patch(f'/api/songs/{sid}', json={'is_standout':1})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.env.row(sid), before)
        self.assertEqual(digest(before['audio_file_path']), source_hash)
        self.assertEqual(digest(destination), destination_hash)

    def test_review_does_not_touch_release_data_or_artist(self):
        sid = self.song('Tracked', QUEUE, release_tracking_enabled=1, release_date='2026-12-04',
                        release_notes='keep me', assigned_artist='Protest V', is_favorite=1)
        keep = {k: self.env.row(sid)[k] for k in ('release_tracking_enabled', 'release_date', 'release_notes',
                                                   'assigned_artist', 'is_favorite', 'title', 'lyrics')}
        for status in ('active', 'hold', 'unreviewed', 'active'):
            self.assertEqual(self.review(sid, status).status_code, 200)
        row = self.env.row(sid)
        self.assertEqual({k: row[k] for k in keep}, keep)

    def test_standout_via_patch_means_keep_favorite_and_is_undoable(self):
        sid = self.song('Fire', review_status='unreviewed')
        response = self.client.patch(f'/api/songs/{sid}', json={'is_standout': 1})
        self.assertEqual(response.status_code, 200, response.json)
        row = self.env.row(sid)
        self.assertEqual((row['is_standout'], row['review_status'], row['is_favorite']), (1, 'active', 1))
        self.assertIsNotNone(row['reviewed_at'])
        undo = self.client.get('/api/review/undo').json
        self.assertTrue(undo['available'])
        self.assertEqual(undo['action'], 'standout_on')

    def test_standout_validation_and_archived_refusal(self):
        sid = self.song('Plain')
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'is_standout': 2}).status_code, 400)
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'is_standout': 'yes'}).status_code, 400)
        shelved = self.song('Shelved', is_archived=1)
        self.assertEqual(self.client.patch(f'/api/songs/{shelved}', json={'is_standout': 1}).status_code, 409)
        self.assertEqual(self.env.row(shelved)['is_standout'], 0)

    def test_standout_on_a_queued_song_also_moves_its_file_out_of_the_queue(self):
        sid = self.song('Fire Queued', QUEUE)
        original = digest(self.path('Fire Queued.wav', QUEUE))
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'is_standout': 1}).status_code, 200)
        self.assertEqual(self.env.row(sid)['audio_file_path'], str(self.path('Fire Queued.wav')))
        self.assertEqual(digest(self.path('Fire Queued.wav')), original)
        self.assertFalse(self.path('Fire Queued.wav', QUEUE).exists())
        self.assertEqual(self.post('/api/review/undo').status_code, 200)
        self.assertEqual(self.env.row(sid)['review_status'], 'unreviewed')
        self.assertEqual(digest(self.path('Fire Queued.wav', QUEUE)), original)

    def test_requeue_resets_decision_but_keeps_everything_else(self):
        sid = self.song('Back Again', review_status='active', is_standout=1, is_favorite=1,
                        reviewed_at='2026-10-01 10:00:00', assigned_artist='Protest V',
                        release_date='2026-12-04', release_tracking_enabled=1, lyrics='precious words')
        response = self.post(f'/api/songs/{sid}/requeue')
        self.assertEqual(response.status_code, 200, response.json)
        row = self.env.row(sid)
        self.assertEqual((row['review_status'], row['is_standout'], row['reviewed_at']), ('unreviewed', 0, None))
        self.assertIsNotNone(row['review_requeued_at'])
        self.assertEqual((row['is_favorite'], row['assigned_artist'], row['release_date'],
                          row['release_tracking_enabled'], row['lyrics']),
                         (1, 'Protest V', '2026-12-04', 1, 'precious words'))
        self.assertEqual(row['audio_file_path'], str(self.path('Back Again.wav', QUEUE)))
        self.assertEqual(self.queue_titles('unreviewed'), ['Back Again'])

    def test_requeue_of_archived_song_restores_its_files_first(self):
        sid = self.song('Shelved', review_status='active')
        original = digest(self.path('Shelved.wav'))
        self.assertEqual(self.post(f'/api/songs/{sid}/archive', {'reason': 'Other'}).status_code, 200)
        self.assertTrue(self.path('Shelved.wav', ARCHIVE_MUSIC).is_file())
        response = self.post(f'/api/songs/{sid}/requeue')
        self.assertEqual(response.status_code, 200, response.json)
        row = self.env.row(sid)
        self.assertEqual((row['is_archived'], row['review_status']), (0, 'unreviewed'))
        self.assertEqual(row['audio_file_path'], str(self.path('Shelved.wav', QUEUE)))
        self.assertEqual(digest(row['audio_file_path']), original)
        self.assertFalse(self.path('Shelved.wav', ARCHIVE_MUSIC).exists())

    def test_requeue_missing_song_is_404(self):
        self.assertEqual(self.post('/api/songs/424242/requeue').status_code, 404)


# ─────────────────────────────── Undo ───────────────────────────────
class UndoTests(IrisCase):
    def test_nothing_to_undo_initially(self):
        self.assertEqual(self.client.get('/api/review/undo').json, {'available': False})
        self.assertEqual(self.post('/api/review/undo').status_code, 409)

    def test_undo_restores_exact_before_state_and_file_location(self):
        sid = self.song('Undo Me', QUEUE)
        before = self.decision_state(sid)
        original = digest(self.path('Undo Me.wav', QUEUE))
        self.assertEqual(self.review(sid, 'active').status_code, 200)
        self.assertNotEqual(self.decision_state(sid), before)
        payload = self.client.get('/api/review/undo').json
        self.assertTrue(payload['available'])
        self.assertEqual((payload['action'], payload['label'], payload['song_ids']), ('keep', 'Keep', [sid]))
        response = self.post('/api/review/undo', {'action_id': payload['action_id']})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertTrue(response.json['undone'])
        self.assertEqual(self.decision_state(sid), before)
        self.assertEqual(digest(self.path('Undo Me.wav', QUEUE)), original)
        self.assertFalse(self.path('Undo Me.wav').exists())

    def test_undo_cannot_be_applied_twice(self):
        sid = self.song('Once', QUEUE)
        self.review(sid, 'hold')
        action_id = self.client.get('/api/review/undo').json['action_id']
        self.assertEqual(self.post('/api/review/undo', {'action_id': action_id}).status_code, 200)
        state_after_undo = self.decision_state(sid)
        again = self.post('/api/review/undo', {'action_id': action_id})
        self.assertEqual(again.status_code, 409)
        self.assertEqual(self.decision_state(sid), state_after_undo)
        self.assertIsNotNone(self.env.db.execute(
            'SELECT undone_at FROM review_undo_actions WHERE id=?', [action_id]).fetchone()[0])
        self.assertEqual(self.client.get('/api/review/undo').json, {'available': False})

    def test_undo_walks_back_one_decision_at_a_time(self):
        sid = self.song('Steps', QUEUE)
        self.review(sid, 'active')
        self.review(sid, 'hold')
        self.assertEqual(self.post('/api/review/undo').status_code, 200)
        self.assertEqual(self.env.row(sid)['review_status'], 'active')
        self.assertEqual(self.post('/api/review/undo').status_code, 200)
        self.assertEqual(self.env.row(sid)['review_status'], 'unreviewed')
        self.assertEqual(self.post('/api/review/undo').status_code, 409)

    def test_stale_action_id_is_refused(self):
        sid = self.song('Stale', QUEUE)
        self.review(sid, 'active')
        first = self.client.get('/api/review/undo').json['action_id']
        self.review(sid, 'hold')
        response = self.post('/api/review/undo', {'action_id': first})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.env.row(sid)['review_status'], 'hold')
        self.assertEqual(self.post('/api/review/undo', {'action_id': 'x'}).status_code, 400)
        self.assertEqual(self.post('/api/review/undo', {'action_id': True}).status_code, 400)

    def test_undo_refuses_to_overwrite_a_newer_change(self):
        sid = self.song('Conflict', QUEUE)
        self.review(sid, 'active')
        self.sql('UPDATE songs SET is_standout = 1 WHERE id = ?', [sid])  # a newer decision elsewhere
        status = self.client.get('/api/review/undo').json
        self.assertFalse(status['available'])
        self.assertTrue(status['conflicted'])
        response = self.post('/api/review/undo')
        self.assertEqual(response.status_code, 409)
        row = self.env.row(sid)
        self.assertEqual((row['review_status'], row['is_standout']), ('active', 1))

    def test_undo_of_archive_brings_files_and_flags_back(self):
        sid = self.song('Shelve Undo', review_status='active')
        before = self.decision_state(sid)
        original = digest(self.path('Shelve Undo.wav'))
        self.assertEqual(self.post(f'/api/songs/{sid}/archive', {'reason': 'Duplicate or weaker version'}).status_code, 200)
        self.assertEqual(self.client.get('/api/review/undo').json['action'], 'archive')
        self.assertEqual(self.post('/api/review/undo').status_code, 200)
        self.assertEqual(self.decision_state(sid), before)
        self.assertEqual(digest(self.path('Shelve Undo.wav')), original)
        self.assertFalse(self.path('Shelve Undo.wav', ARCHIVE_MUSIC).exists())

    def test_undo_of_fire_restores_favorite_and_status(self):
        sid = self.song('Fire Undo', QUEUE, is_favorite=0)
        before = self.decision_state(sid)
        self.client.patch(f'/api/songs/{sid}', json={'is_standout': 1})
        self.assertEqual(self.post('/api/review/undo').status_code, 200)
        row = self.env.row(sid)
        self.assertEqual({k: row[k] for k in ('is_standout', 'is_favorite', 'review_status', 'reviewed_at')},
                         {k: before[k] for k in ('is_standout', 'is_favorite', 'review_status', 'reviewed_at')})


# ─────────────────────────────── Archive / Restore ───────────────────────────────
class ArchiveRestoreTests(IrisCase):
    def test_archive_moves_never_deletes_and_restore_is_byte_identical(self):
        sid = self.song('Shelf', review_status='active', data=b'RIFF-real-bytes-' + os.urandom(2048))
        source = self.path('Shelf.wav')
        original = digest(source)
        response = self.post(f'/api/songs/{sid}/archive', {'reason': 'Rights concern'})
        self.assertEqual(response.status_code, 200, response.json)
        archived = self.path('Shelf.wav', ARCHIVE_MUSIC)
        row = self.env.row(sid)
        self.assertEqual((row['is_archived'], row['archive_reason']), (1, 'Rights concern'))
        self.assertIsNotNone(row['archived_at'])
        self.assertFalse(source.exists())
        self.assertEqual(digest(archived), original)
        self.assertEqual(row['audio_file_path'], str(archived))
        restore = self.post(f'/api/songs/{sid}/restore')
        self.assertEqual(restore.status_code, 200, restore.json)
        row = self.env.row(sid)
        self.assertEqual((row['is_archived'], row['archive_reason'], row['archived_at']), (0, None, None))
        self.assertEqual(row['audio_file_path'], str(source))
        self.assertEqual(digest(source), original)
        self.assertFalse(archived.exists())
        self.assertEqual(self.env.db.execute(
            'SELECT COUNT(*) FROM archive_file_moves WHERE restored_at IS NULL').fetchone()[0], 0)

    def test_archived_songs_leave_default_views_and_appear_in_archive_views(self):
        sid = self.song('Hidden', QUEUE)
        self.post(f'/api/songs/{sid}/archive', {})
        self.assertEqual(self.titles(self.client.get('/api/songs')), [])
        self.assertEqual(self.titles(self.client.get('/api/songs?archive=only')), ['Hidden'])
        self.assertEqual(self.queue_titles('unreviewed'), [])
        self.assertEqual(self.queue_titles('archived'), ['Hidden'])
        self.assertEqual(self.titles(self.client.get('/api/songs?folder=archive&archive=all')), ['Hidden'])

    def test_lyric_sidecars_travel_with_the_audio_and_come_back(self):
        sid = self.song('Words', review_status='active')
        sidecar = self.put('Words.txt', 'Lyrics', b'the lyric text')
        self.assertEqual(self.post(f'/api/songs/{sid}/archive', {}).status_code, 200)
        self.assertFalse(sidecar.exists())
        self.assertEqual(self.path('Words.txt', ARCHIVE_LYRICS).read_bytes(), b'the lyric text')
        self.assertEqual(self.post(f'/api/songs/{sid}/restore').status_code, 200)
        self.assertEqual(sidecar.read_bytes(), b'the lyric text')
        self.assertFalse(self.path('Words.txt', ARCHIVE_LYRICS).exists())

    def test_audio_dotext_sidecar_naming_is_also_moved(self):
        sid = self.song('Named', review_status='active')
        sidecar = self.put('Named.wav.txt', 'Lyrics', b'x')
        self.post(f'/api/songs/{sid}/archive', {})
        self.assertTrue(self.path('Named.wav.txt', ARCHIVE_LYRICS).is_file())
        self.assertFalse(sidecar.exists())

    def test_bulk_archive_and_restore(self):
        ids = [self.song(f'Bulk {i}', review_status='active') for i in range(3)]
        keep = self.song('Untouched', review_status='active')
        response = self.post('/api/songs/archive', {'song_ids': ids, 'reason': 'Experimental/reference'})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual((response.json['archived'], response.json['song_ids']), (3, sorted(ids)))
        self.assertTrue(all(self.env.row(i)['is_archived'] for i in ids))
        self.assertEqual(self.env.row(keep)['is_archived'], 0)
        self.assertTrue(self.path('Untouched.wav').is_file())
        restored = self.post('/api/songs/restore', {'song_ids': ids})
        self.assertEqual(restored.json['restored'], 3)
        self.assertTrue(all(self.path(f'Bulk {i}.wav').is_file() for i in range(3)))

    def test_archive_input_validation(self):
        sid = self.song('V')
        self.assertEqual(self.post('/api/songs/archive', {'song_ids': 'nope'}).status_code, 400)
        self.assertEqual(self.post('/api/songs/archive', {'song_ids': [True]}).status_code, 400)
        self.assertEqual(self.post('/api/songs/archive', {'song_ids': []}).status_code, 400)
        self.assertEqual(self.post(f'/api/songs/{sid}/archive', {'reason': 'because'}).status_code, 400)
        self.assertEqual(self.post('/api/songs/777/archive', {}).status_code, 404)
        self.assertEqual(self.post('/api/songs/restore', {'song_ids': [777]}).status_code, 404)
        self.assertEqual(self.env.row(sid)['is_archived'], 0)
        self.assertTrue(self.path('V.wav').is_file())

    def test_release_tracked_songs_cannot_be_archived(self):
        sid = self.song('Tracked', release_tracking_enabled=1, release_date='2026-12-04')
        response = self.post(f'/api/songs/{sid}/archive', {})
        self.assertEqual(response.status_code, 409)
        self.assertIn('release tracking', response.json['error'].lower())
        self.assertEqual(self.env.row(sid)['is_archived'], 0)
        self.assertTrue(self.path('Tracked.wav').is_file())

    def test_one_tracked_song_in_a_bulk_blocks_the_whole_batch(self):
        ok = self.song('Fine')
        tracked = self.song('Tracked', release_tracking_enabled=1)
        response = self.post('/api/songs/archive', {'song_ids': [ok, tracked]})
        self.assertEqual(response.status_code, 409)
        self.assertEqual((self.env.row(ok)['is_archived'], self.env.row(tracked)['is_archived']), (0, 0))
        self.assertTrue(self.path('Fine.wav').is_file())

    def test_archive_name_collision_refuses_and_leaves_everything_alone(self):
        sid = self.song('Clash', review_status='active', data=b'mine')
        squatter = self.put('Clash.wav', ARCHIVE_MUSIC, b'someone elses file')
        response = self.post(f'/api/songs/{sid}/archive', {})
        self.assertEqual(response.status_code, 409, response.json)
        self.assertEqual(self.path('Clash.wav').read_bytes(), b'mine')
        self.assertEqual(squatter.read_bytes(), b'someone elses file')
        row = self.env.row(sid)
        self.assertEqual((row['is_archived'], row['audio_file_path']), (0, str(self.path('Clash.wav'))))

    def test_restore_name_collision_refuses_and_both_files_survive(self):
        sid = self.song('Clash2', review_status='active', data=b'archived original')
        self.post(f'/api/songs/{sid}/archive', {})
        intruder = self.put('Clash2.wav', '', b'new file that took the name')
        response = self.post(f'/api/songs/{sid}/restore')
        self.assertEqual(response.status_code, 409, response.json)
        self.assertEqual(intruder.read_bytes(), b'new file that took the name')
        self.assertEqual(self.path('Clash2.wav', ARCHIVE_MUSIC).read_bytes(), b'archived original')
        self.assertEqual(self.env.row(sid)['is_archived'], 1)

    def test_files_outside_the_managed_library_are_never_moved(self):
        outside = self.env.root / 'elsewhere' / 'Foreign.wav'
        outside.parent.mkdir()
        outside.write_bytes(b'not yours')
        sid = self.env.add_song('Foreign', audio_file_name='Foreign.wav', audio_file_path=str(outside), audio_file_present=1)
        response = self.post(f'/api/songs/{sid}/archive', {})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(outside.read_bytes(), b'not yours')
        self.assertEqual(self.env.row(sid)['is_archived'], 0)

    def test_shared_recording_archives_and_restores_as_one_unit(self):
        shared = self.put('Twin.wav', '', b'shared bytes')
        a = self.env.add_song('Twin A', audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        b = self.env.add_song('Twin B', audio_file_name=self.fname('Twin.wav'), audio_file_path=str(shared), audio_file_present=1)
        self.assertEqual(self.post(f'/api/songs/{a}/archive', {}).status_code, 200)
        self.assertEqual((self.env.row(a)['is_archived'], self.env.row(b)['is_archived']), (1, 1))
        self.assertEqual(self.env.db.execute("SELECT COUNT(*) FROM archive_file_moves WHERE media_kind='audio'").fetchone()[0], 1)
        self.assertEqual(self.post(f'/api/songs/{b}/restore').status_code, 200)
        self.assertEqual((self.env.row(a)['is_archived'], self.env.row(b)['is_archived']), (0, 0))
        # Restored to the old spot, then routed by review status (both unreviewed -> Review Queue).
        self.assertEqual(self.path('Twin.wav', QUEUE).read_bytes(), b'shared bytes')
        self.assertFalse(self.path('Twin.wav', ARCHIVE_MUSIC).exists())

    def test_archiving_a_song_with_no_audio_only_sets_flags(self):
        sid = self.env.add_song('Ghost', audio_file_present=0)
        self.assertEqual(self.post(f'/api/songs/{sid}/archive', {'reason': 'Other'}).status_code, 200)
        self.assertEqual(self.env.row(sid)['is_archived'], 1)
        self.assertEqual(self.post(f'/api/songs/{sid}/restore').status_code, 200)
        self.assertEqual(self.env.row(sid)['is_archived'], 0)

    def test_archiving_twice_is_harmless(self):
        sid = self.song('Twice', review_status='active')
        self.post(f'/api/songs/{sid}/archive', {})
        again = self.post(f'/api/songs/{sid}/archive', {})
        self.assertEqual(again.status_code, 200)
        self.assertTrue(self.path('Twice.wav', ARCHIVE_MUSIC).is_file())
        self.assertEqual(self.env.db.execute("SELECT COUNT(*) FROM archive_file_moves WHERE media_kind='audio'").fetchone()[0], 1)

    def test_restore_returns_unreviewed_song_to_the_review_queue_folder(self):
        sid = self.song('Back To Queue', QUEUE)
        self.post(f'/api/songs/{sid}/archive', {})
        self.post(f'/api/songs/{sid}/restore')
        self.assertEqual(self.env.row(sid)['audio_file_path'], str(self.path('Back To Queue.wav', QUEUE)))

    def test_archive_and_restore_keep_review_decision_and_release_data(self):
        sid = self.song('Keeps Facts', review_status='active', is_standout=1, is_favorite=1,
                        reviewed_at='2026-10-01 10:00:00', release_notes='n', assigned_artist='Protest V')
        keep = ('review_status', 'is_standout', 'is_favorite', 'reviewed_at', 'release_notes', 'assigned_artist', 'title', 'lyrics')
        before = {k: self.env.row(sid)[k] for k in keep}
        self.post(f'/api/songs/{sid}/archive', {})
        self.post(f'/api/songs/{sid}/restore')
        self.assertEqual({k: self.env.row(sid)[k] for k in keep}, before)


# ─────────────────────────────── artist rename ───────────────────────────────
class ArtistRenameTests(IrisCase):
    LOWER_NAMES = False

    def assign(self, sid, artist, **extra):
        return self.post(f'/api/songs/{sid}/review_artist', dict(assigned_artist=artist, **extra))

    def test_rename_swaps_prefix_updates_db_and_keeps_bytes(self):
        sid = self.song('Foo', name='SP - Foo.wav', data=b'precious', assigned_artist='Stillwater Pace')
        response = self.assign(sid, 'Protest V')
        self.assertEqual(response.status_code, 200, response.json)
        self.assertTrue(response.json['filename_renamed'])
        self.assertEqual((response.json['previous_filename'], response.json['audio_filename']), ('SP - Foo.wav', 'PV - Foo.wav'))
        row = self.env.row(sid)
        self.assertEqual((row['assigned_artist'], row['audio_file_name']), ('Protest V', 'PV - Foo.wav'))
        self.assertEqual(row['audio_file_path'], str(self.path('PV - Foo.wav')))
        self.assertFalse(self.path('SP - Foo.wav').exists())
        self.assertEqual(self.path('PV - Foo.wav').read_bytes(), b'precious')

    def test_lyric_sidecars_are_renamed_with_the_audio(self):
        sid = self.song('Foo', name='SP - Foo.wav', assigned_artist='Stillwater Pace')
        a = self.put('SP - Foo.txt', 'Lyrics', b'lyrics a')
        response = self.assign(sid, 'Amias Voss')
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json['lyric_files_renamed'], 1)
        self.assertFalse(a.exists())
        self.assertEqual(self.path('AV - Foo.txt', 'Lyrics').read_bytes(), b'lyrics a')

    def test_same_artist_changes_no_filenames(self):
        sid = self.song('Foo', name='SP - Foo.wav', assigned_artist='Unassigned')
        response = self.assign(sid, 'Stillwater Pace')
        self.assertEqual(response.status_code, 200, response.json)
        self.assertFalse(response.json['filename_renamed'])
        self.assertTrue(self.path('SP - Foo.wav').is_file())
        self.assertEqual(self.env.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_target_file_already_on_disk_refuses_and_nothing_changes(self):
        sid = self.song('Foo', name='SP - Foo.wav', data=b'mine', assigned_artist='Stillwater Pace')
        squatter = self.put('PV - Foo.wav', '', b'theirs')
        response = self.assign(sid, 'Protest V')
        self.assertEqual(response.status_code, 409, response.json)
        self.assertEqual(self.path('SP - Foo.wav').read_bytes(), b'mine')
        self.assertEqual(squatter.read_bytes(), b'theirs')
        self.assertEqual(self.env.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_target_linked_by_another_record_refuses(self):
        sid = self.song('Foo', name='SP - Foo.wav', assigned_artist='Stillwater Pace')
        self.env.add_song('Other', audio_file_name='PV - Foo.wav', audio_file_path=str(self.path('PV - Foo.wav')))
        response = self.assign(sid, 'Protest V')
        self.assertEqual(response.status_code, 409)
        self.assertTrue(self.path('SP - Foo.wav').is_file())

    def test_tracked_song_cannot_change_artist_through_rename(self):
        sid = self.song('Foo', name='SP - Foo.wav', assigned_artist='Stillwater Pace',
                        release_tracking_enabled=1, release_date='2026-12-04')
        response = self.assign(sid, 'Protest V')
        self.assertEqual(response.status_code, 409)
        self.assertTrue(response.json.get('artist_locked'))
        self.assertTrue(self.path('SP - Foo.wav').is_file())
        self.assertEqual(self.env.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_tracked_song_cannot_change_artist_through_patch_either(self):
        sid = self.env.add_song('Tracked', assigned_artist='Stillwater Pace', release_tracking_enabled=1)
        response = self.client.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Protest V'})
        self.assertEqual(response.status_code, 409)
        self.assertTrue(response.json.get('artist_locked'))
        self.assertEqual(self.env.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_tracked_song_with_missing_artist_may_be_filled_in(self):
        sid = self.env.add_song('Tracked', assigned_artist='Unassigned', release_tracking_enabled=1)
        response = self.client.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Protest V'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.env.row(sid)['assigned_artist'], 'Protest V')

    def test_filename_without_a_prefix_is_not_renamed(self):
        sid = self.song('Plain', name='Plain.wav', assigned_artist='Stillwater Pace')
        response = self.assign(sid, 'Protest V')
        self.assertEqual(response.status_code, 409)
        self.assertTrue(self.path('Plain.wav').is_file())
        self.assertEqual(self.env.row(sid)['assigned_artist'], 'Stillwater Pace')

    def test_input_validation_and_archived_refusal(self):
        sid = self.song('Foo', name='SP - Foo.wav')
        self.assertEqual(self.assign(sid, 'Unassigned').status_code, 400)
        self.assertEqual(self.assign(sid, 'Nobody').status_code, 400)
        self.assertEqual(self.assign(sid, 'Protest V', shared_audio_resolution='bogus').status_code, 400)
        self.assertEqual(self.assign(31337, 'Protest V').status_code, 404)
        shelved = self.song('Old', name='SP - Old.wav', is_archived=1)
        self.assertEqual(self.assign(shelved, 'Protest V').status_code, 409)
        self.assertTrue(self.path('SP - Foo.wav').is_file() and self.path('SP - Old.wav').is_file())

    def test_shared_audio_with_a_different_artist_needs_explicit_resolution(self):
        shared = self.put('SP - Twin.wav', '', b'twin')
        a = self.env.add_song('Twin A', assigned_artist='Stillwater Pace', audio_file_name='SP - Twin.wav',
                              audio_file_path=str(shared), audio_file_present=1)
        b = self.env.add_song('Twin B', assigned_artist='Neutral', audio_file_name='SP - Twin.wav',
                              audio_file_path=str(shared), audio_file_present=1)
        blocked = self.assign(a, 'Protest V')
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.json['resolution_required'], 'assign_all')
        self.assertTrue(shared.is_file())
        ok = self.assign(a, 'Protest V', shared_audio_resolution='assign_all')
        self.assertEqual(ok.status_code, 200, ok.json)
        self.assertEqual({self.env.row(a)['assigned_artist'], self.env.row(b)['assigned_artist']}, {'Protest V'})
        self.assertEqual(self.env.row(b)['audio_file_path'], str(self.path('PV - Twin.wav')))
        self.assertEqual(self.path('PV - Twin.wav').read_bytes(), b'twin')

    def test_prefix_helper_is_prefix_only(self):
        self.assertEqual(self.app.renamed_artist_filename('/x/SP - Take Two (v5).wav', 'Amias Voss'),
                         os.path.join('/x', 'AV - Take Two (v5).wav'))
        self.assertIsNone(self.app.renamed_artist_filename('/x/No Prefix.wav', 'Amias Voss'))
        self.assertIsNone(self.app.renamed_artist_filename('/x/SP - .wav', 'Amias Voss'))
        self.assertIsNone(self.app.renamed_artist_filename('/x/SP - A.wav', 'Unassigned'))


# ─────────────────────────────── song CRUD ───────────────────────────────
class SongCrudTests(IrisCase):
    def test_create_song_defaults_and_cleaning(self):
        response = self.post('/api/songs', {'title': ' SP - New   Song ', 'assigned_artist': 'Wizard', 'version': 'v5'})
        self.assertEqual(response.status_code, 201, response.json)
        song = response.json
        self.assertEqual((song['title'], song['assigned_artist']), ('New Song', 'Unassigned'))
        self.assertEqual((song['review_status'], song['audio_file_present'], song['is_archived']), ('unreviewed', 0, 0))
        self.assertEqual(self.post('/api/songs', {'title': '   '}).status_code, 400)
        self.assertEqual(self.post('/api/songs', {'title': 'SP - '}).status_code, 400)

    def test_get_song_and_missing(self):
        sid = self.song('Readable', version='v3')
        got = self.client.get(f'/api/songs/{sid}').json
        self.assertEqual((got['title'], got['is_legacy'], got['suno_candidate_count']), ('Readable', 1, 0))
        self.assertEqual(self.client.get('/api/songs/9999').status_code, 404)

    def test_patch_validation(self):
        sid = self.song('P')
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'bogus': 1}).status_code, 400)
        self.assertEqual(self.client.patch('/api/songs/9999', json={'title': 'x'}).status_code, 404)
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'title': '  '}).status_code, 400)
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'assigned_artist': 'Nobody'}).status_code, 400)
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'release_artifacts': 7}).status_code, 400)
        self.assertEqual(self.env.row(sid)['title'], 'P')

    def test_patch_ignores_protected_fields_it_does_not_own(self):
        sid = self.song('Guarded', review_status='active', release_date='2026-12-04', release_tracking_enabled=1)
        response = self.client.patch(f'/api/songs/{sid}', json={
            'title': 'Renamed', 'review_status': 'hold', 'release_date': '1999-01-01',
            'release_tracking_enabled': 0, 'is_archived': 1})
        self.assertEqual(response.status_code, 200)
        row = self.env.row(sid)
        self.assertEqual((row['title'], row['review_status'], row['release_date'],
                          row['release_tracking_enabled'], row['is_archived']),
                         ('Renamed', 'active', '2026-12-04', 1, 0))

    def test_blank_lyrics_adds_marker_to_filename_and_restoring_them_removes_it(self):
        sid = self.song('Marked', data=b'wavbytes')
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'lyrics': ''}).status_code, 200)
        marked = self.path('Marked ⚠.wav')
        self.assertTrue(marked.is_file())
        self.assertFalse(self.path('Marked.wav').exists())
        self.assertEqual(self.env.row(sid)['audio_file_path'], str(marked))
        self.assertEqual(self.client.patch(f'/api/songs/{sid}', json={'lyrics': 'back again'}).status_code, 200)
        self.assertEqual(self.path('Marked.wav').read_bytes(), b'wavbytes')
        self.assertFalse(marked.exists())

    def test_delete_removes_row_and_candidates_but_never_the_audio_file(self):
        sid = self.song('Doomed', data=b'keep this file')
        self.env.db.execute("INSERT INTO suno_match_candidates (song_id, suno_id) VALUES (?, 'abc')", [sid])
        self.env.db.commit()
        response = self.client.delete(f'/api/songs/{sid}')
        self.assertEqual((response.status_code, response.json), (200, {'ok': True}))
        self.assertIsNone(self.env.row(sid))
        self.assertEqual(self.env.db.execute('SELECT COUNT(*) FROM suno_match_candidates').fetchone()[0], 0)
        self.assertEqual(self.path('Doomed.wav').read_bytes(), b'keep this file')

    def test_delete_has_no_server_side_guard_documenting_current_behavior(self):
        # RISK (documented, not asserted as a bug): DELETE /api/songs/<id> removes a row even when it is in
        # the Release Tracker or archived, and answers ok for ids that never existed. Protection is UI-only.
        tracked = self.song('Tracked', release_tracking_enabled=1, release_date='2026-12-04')
        self.assertEqual(self.client.delete(f'/api/songs/{tracked}').status_code, 200)
        self.assertIsNone(self.env.row(tracked))
        self.assertEqual(self.client.delete('/api/songs/987654').json, {'ok': True})


# ─────────────────────────────── Suno candidates ───────────────────────────────
class SunoCandidateTests(IrisCase):
    def candidate(self, song_id, suno_id, confidence='ambiguous', duration=100.0, **extra):
        fields = dict(song_id=song_id, suno_id=suno_id, confidence=confidence, duration=duration,
                      suno_url='https://suno.example/' + suno_id, style_description='cand style',
                      lyrics='cand lyrics', version='v5', metadata_json=json.dumps({'source_files': ['a.txt', 'b.txt']}))
        fields.update(extra)
        cur = self.env.db.execute(
            f'INSERT INTO suno_match_candidates ({",".join(fields)}) VALUES ({",".join("?" * len(fields))})',
            list(fields.values()))
        self.env.db.commit()
        return cur.lastrowid

    def test_candidates_list_selected_first_then_by_confidence(self):
        sid = self.song('S')
        self.candidate(sid, 'weak', 'ambiguous', 300)
        self.candidate(sid, 'unique', 'unique_title', 50)
        self.candidate(sid, 'dur', 'duration_resolved', 10)
        self.candidate(sid, 'picked', 'ambiguous', 1, is_selected=1)
        order = [c['suno_id'] for c in self.client.get(f'/api/songs/{sid}/suno_candidates').json]
        self.assertEqual(order, ['picked', 'dur', 'unique', 'weak'])

    def test_apply_copies_metadata_selects_it_and_prunes_others_by_default(self):
        sid = self.song('S', style_description='old', lyrics='old')
        keep = self.candidate(sid, 'keep')
        other = self.candidate(sid, 'other')
        response = self.post(f'/api/songs/{sid}/suno_candidates/{keep}/apply')
        self.assertEqual(response.status_code, 200, response.json)
        row = self.env.row(sid)
        self.assertEqual((row['suno_id'], row['style_description'], row['lyrics'], row['suno_import_batch']),
                         ('keep', 'cand style', 'cand lyrics', 'suno_candidate_selected'))
        self.assertEqual(row['suno_source_files'], 'a.txt\nb.txt')
        left = self.env.db.execute('SELECT id, is_selected FROM suno_match_candidates').fetchall()
        self.assertEqual([(r['id'], r['is_selected']) for r in left], [(keep, 1)])
        self.assertNotIn(other, [r['id'] for r in left])

    def test_apply_can_keep_the_other_candidates(self):
        sid = self.song('S')
        a, b = self.candidate(sid, 'a'), self.candidate(sid, 'b')
        self.post(f'/api/songs/{sid}/suno_candidates/{a}/apply', {'delete_others': False})
        self.assertEqual(self.env.db.execute('SELECT COUNT(*) FROM suno_match_candidates').fetchone()[0], 2)
        self.assertEqual(self.env.db.execute('SELECT is_selected FROM suno_match_candidates WHERE id=?', [b]).fetchone()[0], 0)

    def test_apply_never_touches_decisions_release_or_artist(self):
        sid = self.song('S', review_status='active', is_standout=1, is_favorite=1, assigned_artist='Protest V',
                        release_date='2026-12-04', release_tracking_enabled=1, release_notes='n',
                        reviewed_at='2026-10-01 10:00:00')
        keep = ('review_status', 'is_standout', 'is_favorite', 'assigned_artist', 'release_date',
                'release_tracking_enabled', 'release_notes', 'reviewed_at', 'title', 'is_archived')
        before = {k: self.env.row(sid)[k] for k in keep}
        cid = self.candidate(sid, 'x')
        self.assertEqual(self.post(f'/api/songs/{sid}/suno_candidates/{cid}/apply').status_code, 200)
        self.assertEqual({k: self.env.row(sid)[k] for k in keep}, before)

    def test_apply_unknown_or_foreign_candidate_is_404(self):
        a, b = self.song('A'), self.song('B')
        cid = self.candidate(a, 'x')
        self.assertEqual(self.post(f'/api/songs/{a}/suno_candidates/9999/apply').status_code, 404)
        self.assertEqual(self.post(f'/api/songs/{b}/suno_candidates/{cid}/apply').status_code, 404)
        self.assertEqual(self.env.row(b)['suno_id'], None)

    def test_applying_complete_metadata_clears_the_filename_warning_marker(self):
        sid = self.song('Marked ⚠', name='Marked ⚠.wav', style_description='', lyrics='', data=b'wb')
        cid = self.candidate(sid, 'fills')
        self.assertEqual(self.post(f'/api/songs/{sid}/suno_candidates/{cid}/apply').status_code, 200)
        self.assertEqual(self.path('Marked.wav').read_bytes(), b'wb')
        self.assertFalse(self.path('Marked ⚠.wav').exists())

    def test_delete_candidate_removes_only_that_one(self):
        sid = self.song('S')
        a, b = self.candidate(sid, 'a'), self.candidate(sid, 'b')
        self.assertEqual(self.client.delete(f'/api/suno_candidates/{a}').status_code, 200)
        ids = [r[0] for r in self.env.db.execute('SELECT id FROM suno_match_candidates')]
        self.assertEqual(ids, [b])
        self.assertIsNotNone(self.env.row(sid))


# ─────────────────────────────── Copyright Music rule ───────────────────────────────
class CopyrightRuleTests(IrisCase):
    COPYRIGHT = 'Copyright Music'

    def test_rescan_never_adds_songs_from_copyright_or_archive_folders(self):
        self.put('SP - Fresh.wav', '', b'root file')
        self.put('SP - Hot.wav', self.COPYRIGHT, b'copyrighted')
        self.put('SP - Old.wav', ARCHIVE_MUSIC, b'archived')
        response = self.post('/api/rescan_audio')
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json['discovered'], 1)
        titles = [r['title'] for r in self.env.rows()]
        self.assertEqual(titles, ['Fresh'])
        self.assertTrue(self.path('SP - Hot.wav', self.COPYRIGHT).is_file())
        self.assertTrue(self.path('SP - Old.wav', ARCHIVE_MUSIC).is_file())

    def test_rescan_discovered_song_goes_to_the_review_queue_with_artist_from_prefix(self):
        self.put('PV - Found.wav', '', b'x')
        self.post('/api/rescan_audio')
        row = self.env.rows()[0]
        self.assertEqual((row['title'], row['assigned_artist'], row['review_status']), ('Found', 'Protest V', 'unreviewed'))
        self.assertEqual(row['audio_file_path'], str(self.path('PV - Found.wav', QUEUE)))
        self.assertEqual(self.queue_titles('unreviewed'), ['Found'])

    def test_rescan_does_not_mark_existing_copyright_rows_missing_or_move_them(self):
        sid = self.song('Hot', self.COPYRIGHT, name='SP - Hot.wav')
        self.post('/api/rescan_audio')
        row = self.env.row(sid)
        self.assertEqual(row['audio_file_present'], 1)
        self.assertEqual(row['audio_file_path'], str(self.path('SP - Hot.wav', self.COPYRIGHT)))

    def test_copyright_songs_are_not_queued_for_review_or_offered_for_release(self):
        hot = self.song('Hot', self.COPYRIGHT, name='SP - Hot.wav')
        clean = self.song('Clean', QUEUE, name='SP - Clean.wav')
        self.assertEqual(self.queue_titles('unreviewed'), ['Clean'])
        offered = [s['title'] for s in self.client.get('/api/release_candidates').json['songs']]
        self.assertIn('Clean', offered)
        self.assertNotIn('Hot', offered)
        self.assertEqual(self.env.row(hot)['release_tracking_enabled'], 0)

    def test_copyright_folder_view_and_location_label(self):
        self.song('Hot', self.COPYRIGHT, name='SP - Hot.wav')
        self.song('Fine')
        listing = self.client.get('/api/songs?folder=copyright').json
        self.assertEqual([(s['title'], s['location']) for s in listing['songs']], [('Hot', 'copyright')])
        self.assertEqual(self.titles(self.client.get('/api/songs?folder=library')), ['Fine'])

    @unittest.expectedFailure
    def test_library_health_ignores_copyright_songs(self):
        # BUG: library_health_snapshot() excludes Copyright Music from its main query (app.py ~1191) but the
        # separate missing_metadata query (app.py ~1250) has no such filter, so a Copyright Music song with
        # blank style/lyrics is reported under "Missing metadata".
        self.song('Hot', self.COPYRIGHT, name='SP - Hot.wav', lyrics='', style_description='')
        health = self.client.get('/api/library_health')
        self.assertEqual(health.status_code, 200)
        self.assertNotIn('Hot', json.dumps(health.json))

    @unittest.expectedFailure
    def test_copyright_songs_never_appear_in_any_review_scope(self):
        # BUG (likely): only the unreviewed/clean/metadata scopes are limited to the Review Queue folder.
        # The decision scopes (keeps/top_tier/reviewed/...) have no copyright exclusion (app.py ~1922-1943),
        # so a Copyright Music song with review_status 'active' is listed in "Keeps" for review/playback.
        self.song('Hot', self.COPYRIGHT, name='SP - Hot.wav', review_status='active')
        self.assertNotIn('Hot', self.queue_titles('keeps'))


if __name__ == '__main__':
    unittest.main(verbosity=1)
