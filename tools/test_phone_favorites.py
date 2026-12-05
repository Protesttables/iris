"""Iris Fire -> phone favorites. Temporary databases and fake USB only."""
import base64
import json
from pathlib import Path
import shlex
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from phone_favorites import favorite_jobs, sync_favorites
from tools.iris_fixture import IrisEnv


class PhoneFavoritesTests(unittest.TestCase):
    def setUp(self):
        self.env=IrisEnv()
        self.key=self.env.app_module.phone_file_key
        self.calls=[]

    def tearDown(self):
        self.env.close()

    def row(self,name='PV - Song.wav',fire=1,folder='X:/Music'):
        return {'title':'Same title','audio_file_path':folder+'/'+name,'is_standout':fire}

    def phone(self,name='PV - Song.flac',uri='content://phone/document/song'):
        return {'name':name,'uri':uri}

    def payload(self,*tracks,**kwargs):
        return {'favorite_sync':True,'recordings':list(tracks),'favorites':[],'trash':[],**kwargs}

    def adb(self,args,timeout):
        batch=json.loads(base64.b64decode(shlex.split(args[-1])[-1]))
        self.calls.append((args,batch))
        return 0,f'Result: Bundle[{{matched={len(batch)}, updated={len(batch)}}}]',''

    def seed(self,name='PV - Song.wav',**fields):
        return self.env.add_song('Song',audio_file_path='X:/Music/'+name,
            audio_file_present=1,is_standout=1,**fields)

    def test_add_only_fire_and_leave_existing_phone_favorites(self):
        fire=self.phone();keep=self.phone('SP - Keep.flac','keep');existing=self.phone('Other.flac','existing')
        jobs,held=favorite_jobs([self.row(),self.row('SP - Keep.wav',fire=0)],self.payload(fire,keep,existing,favorites=[existing]),self.key)
        self.assertEqual(jobs,[fire]);self.assertEqual(held,[])
        self.assertEqual(favorite_jobs([self.row()],self.payload(fire,favorites=[fire]),self.key),([],[]))

    def test_same_title_takes_match_exact_recordings(self):
        a=self.phone('PV - Song.flac','a');b=self.phone('PV - Song (1).flac','b')
        jobs,held=favorite_jobs([self.row(fire=0),self.row('PV - Song (1).wav')],self.payload(a,b),self.key)
        self.assertEqual(jobs,[b]);self.assertFalse(held)

    def test_missing_phone_recording_waits_for_copy(self):
        self.assertEqual(favorite_jobs([self.row()],self.payload(self.phone('PV - Different.flac')),self.key),([],[]))

    def test_ambiguous_desktop_paths_are_held(self):
        jobs,held=favorite_jobs([self.row(),self.row(folder='X:/Other')],self.payload(self.phone()),self.key)
        self.assertFalse(jobs);self.assertIn('Ambiguous',held[0]['error'])

    def test_shared_metadata_for_one_physical_file_is_safe(self):
        track=self.phone()
        self.assertEqual(favorite_jobs([self.row(),self.row(fire=0)],self.payload(track),self.key),([track],[]))

    def test_ambiguous_phone_recordings_are_held(self):
        jobs,held=favorite_jobs([self.row()],self.payload(self.phone(uri='a'),self.phone(uri='b')),self.key)
        self.assertFalse(jobs);self.assertIn('Ambiguous',held[0]['error'])

    def test_warning_marker_and_legacy_prefix_match_only_when_unique(self):
        track=self.phone('PV_ Song ⚠.flac')
        self.assertEqual(favorite_jobs([self.row()],self.payload(track),self.key),([track],[]))
        jobs,held=favorite_jobs([self.row(),self.row('PV - Song ⚠.wav')],self.payload(self.phone('PV - Song ⚠️.flac')),self.key)
        self.assertFalse(jobs);self.assertTrue(held)

    def test_phone_trash_is_not_restored_or_favorited(self):
        track=self.phone()
        jobs,held=favorite_jobs([self.row()],self.payload(track,trash=[track]),self.key)
        self.assertFalse(jobs);self.assertIn('phone trash',held[0]['error'])

    def test_sync_filters_archived_missing_and_blocked_audio_without_desktop_writes(self):
        self.seed()
        self.seed('PV - Archived.wav',is_archived=1)
        self.seed('PV - Blocked.wav',audio_link_blocked=1)
        before=[dict(r) for r in self.env.db.execute('SELECT * FROM songs')]
        payload=self.payload(self.phone(),self.phone('PV - Archived.flac','arch'),self.phone('PV - Blocked.flac','block'))
        result=sync_favorites(self.env.db,payload,'serial',self.key,self.adb)
        self.assertEqual(result['phone_favorites_added'],1)
        self.assertEqual(self.calls[0][1],[self.phone()])
        self.assertEqual([dict(r) for r in self.env.db.execute('SELECT * FROM songs')],before)

    def test_batches_confirm_counts_and_second_sync_does_nothing(self):
        tracks=[]
        for i in range(80):
            self.seed(f'PV - Song{i}.wav');tracks.append(self.phone(f'PV - Song{i}.flac',f'uri{i}'))
        payload=self.payload(*tracks)
        result=sync_favorites(self.env.db,payload,'serial',self.key,self.adb)
        self.assertEqual(result['phone_favorites_added'],80)
        self.assertEqual([len(b) for _,b in self.calls],[75,5])
        self.calls.clear();payload['favorites']=tracks
        self.assertEqual(sync_favorites(self.env.db,payload,'serial',self.key,self.adb)['phone_favorites_added'],0)
        self.assertEqual(self.calls,[])

    def test_usb_failure_or_bad_ack_is_reported_and_retried(self):
        self.seed();payload=self.payload(self.phone())
        for reply in [(1,'','USB disconnected'),(0,'Result: Bundle[{updated=1}]',''),(0,'Result: Bundle[{matched=0, updated=0}]','')]:
            result=sync_favorites(self.env.db,payload,'serial',self.key,lambda *a,**k:reply)
            self.assertEqual(result['phone_favorites_added'],0);self.assertTrue(result['favorite_sync_errors'])
        self.assertEqual(sync_favorites(self.env.db,payload,'serial',self.key,self.adb)['phone_favorites_added'],1)

    def test_old_phone_and_missing_inventory_do_not_write(self):
        result=sync_favorites(self.env.db,{},'serial',self.key,self.adb)
        self.assertFalse(result['phone_favorites_supported']);self.assertEqual(self.calls,[])
        result=sync_favorites(self.env.db,{'favorite_sync':True},'serial',self.key,self.adb)
        self.assertTrue(result['favorite_sync_errors']);self.assertEqual(self.calls,[])


if __name__=='__main__':unittest.main()
