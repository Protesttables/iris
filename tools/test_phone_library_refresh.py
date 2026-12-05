"""Sync/copy completion against fake USB and an isolated Iris database."""
import json
import threading
import time
import unittest
from tools.test_phone_sync import PhoneTestCase


class AutoRefreshTests(PhoneTestCase):
    def test_sync_refreshes_after_archive_removal_and_updates_inventory(self):
        self.lib_song('A', 'SP - A.wav')
        self.lib_song('Gone', 'SP - Gone.wav', is_archived=1)
        self.phone.set_payload(files=['SP - A.flac','SP - Gone.flac'],library_refresh=True)
        code, result = self.sync()
        self.assertEqual(code,200)
        self.assertTrue(result['library_refreshed'])
        self.assertEqual(result['inventory']['on_phone'],1)
        commands=[c[-1] for c in self.phone.calls if 'shell' in c]
        self.assertLess(next(i for i,c in enumerate(commands) if c.startswith('rm -f -- ')),next(i for i,c in enumerate(commands) if '--method refresh_library' in c))
        self.assertNotIn('SP - Gone.flac',self.phone.payload['files'])

    def test_copy_refreshes_after_last_push_clears_pending_and_adds_fire_favorite(self):
        self.lib_song('Fire', 'SP - Fire.wav', is_standout=1,review_status='active')
        self.phone.set_payload(library_refresh=True,favorite_sync=True)
        self.prime_inventory()
        result=self.run_copy()
        self.assertTrue(result['library_refreshed'])
        calls=self.phone.calls
        self.assertGreater(max(i for i,c in enumerate(calls) if '--method refresh_library' in c[-1]),max(i for i,c in enumerate(calls) if 'push' in c))
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_PENDING_KEY)),[])
        self.assertEqual(self.client.get('/api/phone_sync/status').json['inventory']['waiting_rescan'],0)
        self.assertEqual(len(self.phone.favorite_updates),1)
        self.assertEqual(self.phone.favorite_updates[0]['name'],'SP - Fire.flac')

    def test_refresh_failure_keeps_copied_pending_and_retries_on_next_sync(self):
        self.lib_song('A','SP - A.wav')
        self.phone.set_payload(library_refresh=True)
        self.prime_inventory()
        self.phone.refresh_result=(0,'Result: Bundle[{error=Folder unavailable}]','')
        result=self.run_copy()
        self.assertFalse(result['library_refreshed'])
        self.assertTrue(result['library_refresh_errors'])
        self.assertEqual(json.loads(self.env.metadata(self.m.PHONE_PENDING_KEY)),['sp - a'])
        saved=json.loads(self.env.metadata(self.m.PHONE_COPY_LAST_KEY))
        self.assertEqual(saved['library_refresh_errors'],result['library_refresh_errors'])
        self.phone.refresh_result=None
        code,result=self.sync()
        self.assertEqual(code,200)
        self.assertTrue(result['library_refreshed'])
        self.assertEqual(result['inventory']['waiting_rescan'],0)

    def test_sync_cannot_refresh_during_copy_completion(self):
        self.lib_song('A','SP - A.wav')
        self.phone.set_payload(library_refresh=True)
        self.prime_inventory()
        self.phone.refresh_gate=threading.Event()
        self.assertEqual(self.start_copy().status_code,200)
        try:
            deadline=time.time()+10
            while not self.phone.pushed and time.time()<deadline:time.sleep(.01)
            self.assertTrue(self.m.PHONE_COPY['running'])
            code,result=self.sync()
            self.assertEqual(code,409)
            self.assertIn('copy and library refresh',result['error'])
        finally:
            self.phone.refresh_gate.set()
            self.wait_copy()

    def test_older_phone_is_not_sent_an_unsupported_refresh_command(self):
        code,result=self.sync()
        self.assertEqual(code,200)
        self.assertFalse(result['library_refresh_supported'])
        self.assertFalse(any('--method refresh_library' in c[-1] for c in self.phone.calls))

    def test_sync_retains_automatic_volume_status_and_pending_count(self):
        self.phone.set_payload(library_refresh=True)
        self.phone.refresh_result=(0,'Result: Bundle[{refreshed=true, tracks=1053, volume_status=waiting_for_charging, volume_pending=11}]','')
        code,result=self.sync()
        self.assertEqual(code,200)
        self.assertEqual(result['volume_check_status'],'waiting_for_charging')
        self.assertEqual(result['volume_check_pending'],11)
        self.assertEqual(result['last']['details']['volume_check_status'],'waiting_for_charging')

    def test_volume_queue_failure_does_not_report_library_refresh_failed(self):
        self.phone.set_payload(library_refresh=True)
        self.phone.refresh_result=(0,'Result: Bundle[{refreshed=true, tracks=1, volume_status=failed}]','')
        code,result=self.sync()
        self.assertEqual(code,200)
        self.assertTrue(result['library_refreshed'])
        self.assertFalse(result['library_refresh_errors'])
        self.assertEqual(result['volume_check_status'],'failed')

    def test_copy_retains_volume_status_across_desktop_restart(self):
        self.lib_song('A','SP - A.wav')
        self.phone.set_payload(library_refresh=True)
        self.prime_inventory()
        self.phone.refresh_result=(0,'Result: Bundle[{refreshed=true, tracks=1, volume_status=queued, volume_pending=1}]','')
        result=self.run_copy()
        self.assertEqual(result['volume_check_status'],'queued')
        saved=json.loads(self.env.metadata(self.m.PHONE_COPY_LAST_KEY))
        self.assertEqual(saved['volume_check_pending'],1)


if __name__=='__main__':unittest.main()
