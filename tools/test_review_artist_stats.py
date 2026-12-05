"""Review artist totals against an isolated database and library."""
import unittest
from tools.test_review_queue import IrisCase


class ReviewArtistStatsTests(IrisCase):
    def test_artist_totals_match_global_snapshot_and_active_today_actions(self):
        sp = self.song('SP Fire', assigned_artist='Stillwater Pace', review_status='active', is_standout=1)
        self.song('SP Keep', assigned_artist='Stillwater Pace', review_status='active')
        self.song('SP Hold', assigned_artist='Stillwater Pace', review_status='hold')
        self.song('SP Archive', assigned_artist='Stillwater Pace', is_archived=1)
        pv = self.song('PV Fire', assigned_artist='Protest V', review_status='active', is_standout=1)
        self.song('PV Archive', assigned_artist='Protest V', is_archived=1)
        neutral = self.song('Neutral Hold', assigned_artist='Neutral', review_status='hold')
        self.song('AV Queue', assigned_artist='Amias Voss')
        # Incomplete metadata is excluded from the existing all-time snapshot.
        self.song('Incomplete Keep', assigned_artist='Protest V', review_status='active', lyrics='')
        for action, song, undone, date in [('keep', sp, None, 'CURRENT_TIMESTAMP'), ('standout_on', pv, None, 'CURRENT_TIMESTAMP'), ('maybe', neutral, None, 'CURRENT_TIMESTAMP'), ('archive', sp, 'undone', 'CURRENT_TIMESTAMP'), ('keep', pv, None, "datetime('now','-2 days')")]:
            self.sql("INSERT INTO review_undo_actions (action_type,primary_song_id,before_json,after_json,undone_at,created_at) VALUES (?,?,'[]','[]',?,"+date+")", (action, song, undone))
        data = self.client.get('/api/stats').get_json()
        artists = data['review_stats_by_artist']
        self.assertEqual(artists['Stillwater Pace']['reviewed_all_time'], {'keep': 2, 'maybe': 1, 'archive': 1, 'top_tier': 1, 'total': 4})
        self.assertEqual(artists['Protest V']['reviewed_all_time'], {'keep': 1, 'maybe': 0, 'archive': 1, 'top_tier': 1, 'total': 2})
        self.assertEqual(artists['Neutral']['reviewed_all_time']['maybe'], 1)
        self.assertEqual(artists['Amias Voss']['reviewed_all_time']['total'], 0)
        self.assertEqual(artists['Stillwater Pace']['reviewed_today']['total'], 1)
        self.assertEqual(artists['Protest V']['reviewed_today']['top_tier'], 1)
        self.assertEqual(artists['Neutral']['reviewed_today']['maybe'], 1)
        for period in ('reviewed_all_time', 'reviewed_today'):
            for key, count in data[period].items():
                self.assertEqual(sum(s[period][key] for s in artists.values()), count, (period,key))
        self.sql('UPDATE review_undo_actions SET undone_at=CURRENT_TIMESTAMP WHERE primary_song_id=?', (pv,))
        refreshed = self.client.get('/api/stats').get_json()
        self.assertEqual(refreshed['review_stats_by_artist']['Protest V']['reviewed_today']['total'], 0)
        self.assertEqual(refreshed['review_stats_by_artist']['Protest V']['reviewed_all_time'], artists['Protest V']['reviewed_all_time'])


if __name__ == '__main__':
    unittest.main()
