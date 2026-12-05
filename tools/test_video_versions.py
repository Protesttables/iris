"""Isolated video-version migration/file/post tests; never touches the live library."""
import gc
import io
import json
import sqlite3
import subprocess
import sys
import unittest
from pathlib import Path
from contextlib import closing
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from tools import test_clips as fixtures
from app import find_ffmpeg

class VideoVersionTests(unittest.TestCase):
    setUp=fixtures.ClipTests.setUp
    make_project=fixtures.ClipTests.make_project
    sync=fixtures.ClipTests.sync
    def tearDown(self):
        gc.collect();fixtures.ClipTests.tearDown(self)
    def upload(self,pid,name='Edit.mp4',data=b'video-one'):
        result=self.client.post(f'/api/clips/{pid}/videos',data={'file':(io.BytesIO(data),name)},content_type='multipart/form-data')
        self.assertEqual(result.status_code,200,result.json)
        return result.json['clip']
    def get(self,pid):return self.client.get(f'/api/clips/{pid}').json['clip']
    def clip_folder(self,clip):return self.clips/clip['folder']
    def test_pinned_comments_persist_migrate_and_stay_scoped(self):
        pid=self.make_project();self.sync(pid)
        text='Listen here:\nhttps://example.com/song?a=1&b=2\nThanks ♥'
        legacy=f'/api/clips/{pid}/posts/youtube'
        response=self.client.put(legacy,json={'pinned_comment':text})
        self.assertEqual(response.status_code,200,response.json)
        self.assertEqual(self.get(pid)['posts']['youtube']['pinned_comment'],text)
        a=self.upload(pid)['videos'][0]
        self.assertEqual(a['posts']['youtube']['pinned_comment'],text,'legacy comment migrates to preferred video')
        clip=self.upload(pid,data=b'other');b=next(v for v in clip['videos'] if v['id']!=a['id'])
        endpoint=f'/api/clips/{pid}/videos/{a["id"]}/posts/youtube'
        self.client.put(endpoint,json={'description':'Caption','state':'scheduled','scheduled_at':'2999-01-01T12:00'})
        self.client.put(f'/api/clips/{pid}/videos/{a["id"]}/posts/tiktok',json={'pinned_comment':'TikTok link'})
        self.client.put(f'/api/clips/{pid}/videos/{b["id"]}/posts/youtube',json={'pinned_comment':'Other edit'})
        videos={v['id']:v for v in self.get(pid)['videos']}
        self.assertEqual(videos[a['id']]['posts']['youtube']['pinned_comment'],text)
        self.assertEqual(videos[a['id']]['posts']['tiktok']['pinned_comment'],'TikTok link')
        self.assertEqual(videos[b['id']]['posts']['youtube']['pinned_comment'],'Other edit')
        self.assertEqual(self.client.put(endpoint,json={'pinned_comment':'x'*10001}).status_code,400)
        self.assertEqual(next(v for v in self.get(pid)['videos'] if v['id']==a['id'])['posts']['youtube']['pinned_comment'],text)
        result=self.client.put(endpoint,json={'pinned_comment':''})
        self.assertEqual(result.status_code,200,result.json)
        saved=next(v for v in self.get(pid)['videos'] if v['id']==a['id'])['posts']['youtube']
        self.assertEqual(saved['pinned_comment'],'')
        self.assertEqual(saved['description'],'Caption')
        self.assertEqual(saved['scheduled_at'],'2999-01-01T12:00')
        meta=json.loads((self.clip_folder(clip)/'clip.json').read_text())
        self.assertEqual(next(v for v in meta['videos'] if v['id']==b['id'])['posts']['youtube']['pinned_comment'],'Other edit')
    def test_overdue_badge_uses_each_videos_unconfirmed_plans(self):
        pid=self.make_project();self.sync(pid)
        clip=self.upload(pid);vid=clip['videos'][0]['id']
        put=lambda key,state,when:self.client.put(f'/api/clips/{pid}/videos/{vid}/posts/{key}',json={'state':state,'scheduled_at':when})
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],0)
        put('youtube','scheduled','2000-01-01T10:00')
        put('tiktok','scheduled','2000-01-01T11:00')
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],1,'platforms on one video count once')
        put('youtube','posted','2000-01-01T10:00')
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],1,'another unscheduled platform keeps the badge')
        put('tiktok','posted','2000-01-01T11:00')
        put('x','scheduled','2099-01-01T10:00')
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],0,'completed and future plans are excluded')
        put('youtube','scheduled','2000-01-01T10:00')
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],1,'returning to Planned restores the alert')
    def test_overdue_badge_supports_legacy_without_double_counting_history(self):
        pid=self.make_project();self.sync(pid)
        self.client.put(f'/api/clips/{pid}/posts/youtube',json={'state':'scheduled','scheduled_at':'2000-01-01T10:00'})
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],1,'legacy clips remain visible')
        clip=self.upload(pid);vid=clip['videos'][0]['id']
        self.client.put(f'/api/clips/{pid}/videos/{vid}/posts/youtube',json={'state':'posted','scheduled_at':'2000-01-01T10:00'})
        self.assertEqual(self.client.get('/api/clips/attention').json['overdue'],0,'legacy history does not override a confirmed video')
    def test_desktop_drag_resolves_only_owned_existing_videos(self):
        pid=self.make_project();self.sync(pid)
        clip=self.upload(pid);video=clip['videos'][0]
        resolve=self.app.blueprints['clips'].resolve_drag_video
        expected=self.clip_folder(clip)/video['filename']
        before=expected.read_bytes()
        self.assertEqual(Path(resolve(pid,video['id'])),expected.resolve())
        self.assertEqual(Path(resolve(pid,None,video['filename'])),expected.resolve())
        other=self.make_project()
        with self.assertRaises(LookupError):resolve(other,video['id'])
        with self.assertRaises(LookupError):resolve(pid,None,'../original.wav')
        with self.assertRaises(LookupError):resolve(pid,None,clip['stem']+'.wav')
        self.assertEqual(expected.read_bytes(),before,'drag resolution preserves source bytes')
        expected.unlink()
        with self.assertRaises(LookupError):resolve(pid,video['id'])
    def test_add_does_not_replace_and_ids_survive_refresh(self):
        pid=self.make_project();initial=self.sync(pid)['clip'];folder=self.clip_folder(initial)
        original=self.audio.read_bytes();audio=(folder/(initial['stem']+'.wav')).read_bytes()
        first=self.upload(pid);first_video=first['videos'][0]
        second=self.upload(pid,data=b'video-two')
        self.assertEqual(len(second['videos']),2)
        self.assertEqual((folder/first_video['filename']).read_bytes(),b'video-one')
        self.assertEqual(len({v['filename'] for v in second['videos']}),2)
        self.assertEqual(sum(v['preferred'] for v in second['videos']),1)
        ids=[v['id'] for v in second['videos']]
        self.assertEqual([v['id'] for v in self.get(pid)['videos']],ids)
        self.assertEqual(self.audio.read_bytes(),original)
        self.assertEqual((folder/(initial['stem']+'.wav')).read_bytes(),audio)
        meta=json.loads((folder/'clip.json').read_text())
        self.assertEqual(len(meta['videos']),2)
    def test_existing_files_and_posts_migrate_once_to_preferred(self):
        pid=self.make_project();clip=self.sync(pid)['clip'];folder=self.clip_folder(clip)
        self.client.put(f'/api/clips/{pid}/posts/x',json={'state':'posted','posted_at':'2026-10-08T12:00'})
        (folder/(clip['stem']+'_FINAL.mp4')).write_bytes(b'final')
        (folder/(clip['stem']+'_alternate.mp4')).write_bytes(b'alternate')
        result=self.get(pid);preferred=next(v for v in result['videos'] if v['preferred']);alternate=next(v for v in result['videos'] if not v['preferred'])
        self.assertTrue(preferred['filename'].endswith('_FINAL.mp4'))
        self.assertEqual(preferred['posts']['x']['state'],'posted');self.assertEqual(alternate['posts'],{})
        self.assertEqual((folder/preferred['filename']).read_bytes(),b'final')
        self.client.delete(f'/api/clips/{pid}/videos/{preferred["id"]}/posts/x')
        self.assertEqual(next(v for v in self.get(pid)['videos'] if v['id']==preferred['id'])['posts'],{},'refresh never reimports historical posts')
        with closing(sqlite3.connect(self.root/'studio.db')) as conn:
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM clip_posts').fetchone()[0],1,'legacy history remains preserved')
    def test_same_platform_records_are_independent(self):
        pid=self.make_project();self.sync(pid);a=self.upload(pid)['videos'][0];clip=self.upload(pid,data=b'other');b=next(v for v in clip['videos'] if v['id']!=a['id'])
        self.client.put(f'/api/clips/{pid}/videos/{a["id"]}/posts/x',json={'state':'posted','posted_at':'2026-10-08T09:00'})
        self.client.put(f'/api/clips/{pid}/videos/{b["id"]}/posts/x',json={'state':'scheduled','scheduled_at':'2999-01-01T12:00'})
        result=self.get(pid);by_id={v['id']:v for v in result['videos']}
        self.assertEqual(by_id[a['id']]['posts']['x']['state'],'posted');self.assertEqual(by_id[b['id']]['posts']['x']['state'],'scheduled')
        self.assertEqual(result['status'],'scheduled')
        self.client.patch(f'/api/clips/{pid}/videos/{b["id"]}',json={'preferred':True,'name':'Lyric version'})
        result=self.get(pid);self.assertEqual(result['preferred_video_id'],b['id'])
        self.client.put(f'/api/clips/{pid}/posts/instagram',json={'state':'posted'})
        result=self.get(pid);by_id={v['id']:v for v in result['videos']}
        self.assertNotIn('instagram',by_id[a['id']]['posts']);self.assertIn('instagram',by_id[b['id']]['posts'])
        self.assertEqual(by_id[b['id']]['name'],'Lyric version')
    def test_replace_only_one_version_preserves_history_and_other_files(self):
        pid=self.make_project();self.sync(pid);a=self.upload(pid)['videos'][0];clip=self.upload(pid,data=b'other');b=next(v for v in clip['videos'] if v['id']!=a['id']);folder=self.clip_folder(clip)
        self.client.put(f'/api/clips/{pid}/videos/{a["id"]}/posts/x',json={'state':'posted'})
        result=self.client.post(f'/api/clips/{pid}/videos/{a["id"]}/file',data={'file':(io.BytesIO(b'replacement'),'replacement.mov')},content_type='multipart/form-data')
        self.assertEqual(result.status_code,200,result.json);versions={v['id']:v for v in result.json['clip']['videos']}
        self.assertEqual(len(versions),2);self.assertEqual((folder/versions[a['id']]['filename']).read_bytes(),b'replacement')
        self.assertEqual((folder/b['filename']).read_bytes(),b'other');self.assertIn('x',versions[a['id']]['posts'])
        self.assertEqual(next((folder/'.video-history').iterdir()).read_bytes(),b'video-one')
    def test_external_add_remove_restore_and_tidy_preserve_version_identity(self):
        pid=self.make_project();clip=self.sync(pid)['clip'];folder=self.clip_folder(clip)
        external=folder/'external edit.mp4';external.write_bytes(b'external');first=self.get(pid)['videos'][0]
        self.client.put(f'/api/clips/{pid}/videos/{first["id"]}/posts/x',json={'state':'posted'})
        tidy=self.client.post(f'/api/clips/{pid}/tidy').json['clip'];after=tidy['videos'][0]
        self.assertEqual(after['id'],first['id']);self.assertIn('x',after['posts']);self.assertTrue(after['exists'])
        full=folder/after['filename'];content=full.read_bytes();full.unlink();missing=self.get(pid)['videos'][0]
        self.assertFalse(missing['exists']);self.assertIn('x',missing['posts'])
        full.write_bytes(content);self.assertEqual(self.get(pid)['videos'][0]['id'],first['id'])
    def test_external_filename_rename_preserves_version_and_social_plans(self):
        pid=self.make_project();self.sync(pid);clip=self.upload(pid)
        version=clip['videos'][0];folder=self.clip_folder(clip)
        self.client.patch(f'/api/clips/{pid}/videos/{version["id"]}',json={'name':'My performance'})
        self.client.put(f'/api/clips/{pid}/videos/{version["id"]}/posts/youtube',json={
            'state':'scheduled','scheduled_at':'2999-01-01T12:00',
            'planned_title':'Planned title','description':'Keep this description'})
        (folder/version['filename']).rename(folder/'consistent-name.mp4')
        refreshed=self.get(pid)
        self.assertEqual(len(refreshed['videos']),1)
        after=refreshed['videos'][0]
        self.assertEqual(after['id'],version['id']);self.assertTrue(after['exists'])
        self.assertTrue(after['preferred']);self.assertEqual(after['name'],'My performance')
        self.assertEqual(after['filename'],'consistent-name.mp4')
        self.assertEqual(after['posts']['youtube']['planned_title'],'Planned title')
        self.assertEqual(after['posts']['youtube']['description'],'Keep this description')
        self.assertEqual(self.get(pid)['videos'],refreshed['videos'])

    def test_unrelated_same_size_file_does_not_relink_missing_video(self):
        pid=self.make_project();self.sync(pid);clip=self.upload(pid,data=b'original!')
        version=clip['videos'][0];folder=self.clip_folder(clip)
        # Keep the original allocated outside the scanned folder to prevent inode reuse.
        (folder/version['filename']).rename(self.root/'removed.mp4')
        (folder/'other.mp4').write_bytes(b'different')
        versions={v['id']:v for v in self.get(pid)['videos']}
        self.assertEqual(len(versions),2);self.assertFalse(versions[version['id']]['exists'])
        self.assertTrue(next(v for vid,v in versions.items() if vid!=version['id'])['exists'])

    def test_source_rename_preserves_version_ids_and_posts(self):
        pid=self.make_project();clip=self.sync(pid)['clip'];clip=self.upload(pid);version=clip['videos'][0]
        self.client.put(f'/api/clips/{pid}/videos/{version["id"]}/posts/x',json={'state':'posted'})
        with closing(sqlite3.connect(self.root/'studio.db')) as conn:
            conn.execute('UPDATE projects SET name=? WHERE id=?',['New clip name',pid]);conn.commit()
        renamed=self.sync(pid)['clip'];current=renamed['videos'][0]
        self.assertEqual(current['id'],version['id']);self.assertIn('x',current['posts']);self.assertTrue(current['exists'])
        self.assertNotEqual(current['filename'],version['filename'])
    def test_ownership_validation_and_empty_upload(self):
        pid=self.make_project();self.sync(pid);version=self.upload(pid)['videos'][0];other=self.make_project('Other');self.sync(other)
        self.assertEqual(self.client.patch(f'/api/clips/{other}/videos/{version["id"]}',json={'name':'Wrong'}).status_code,404)
        self.assertEqual(self.client.put(f'/api/clips/{other}/videos/{version["id"]}/posts/x',json={'state':'posted'}).status_code,404)
        self.assertEqual(self.client.put(f'/api/clips/{pid}/videos/{version["id"]}/posts/x',json={'state':'scheduled'}).status_code,200)  # No date yet: draft, not a calendar event.
        self.assertEqual(self.client.patch(f'/api/clips/{pid}/videos/{version["id"]}',json={'name':''}).status_code,400)
        result=self.client.post(f'/api/clips/{pid}/videos',data={'file':(io.BytesIO(b''),'empty.mp4')},content_type='multipart/form-data')
        self.assertEqual(result.status_code,400);self.assertEqual(len(self.get(pid)['videos']),1)
    def test_real_video_duration_and_thumbnail(self):
        ffmpeg=find_ffmpeg()
        if not ffmpeg:self.skipTest('FFmpeg unavailable')
        sample=self.root/'sample.mp4'
        subprocess.run([ffmpeg,'-v','error','-y','-f','lavfi','-i','color=c=purple:s=160x90:r=10','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(sample)],check=True)
        pid=self.make_project();self.sync(pid);version=self.upload(pid,data=sample.read_bytes())['videos'][0]
        self.assertAlmostEqual(version['duration'],1,delta=.15)
        thumb=self.client.get(f'/api/clips/{pid}/videos/{version["id"]}/thumbnail')
        self.assertEqual(thumb.status_code,200);self.assertEqual(thumb.mimetype,'image/jpeg');self.assertTrue(thumb.data.startswith(b'\xff\xd8'))

if __name__=='__main__':unittest.main()
