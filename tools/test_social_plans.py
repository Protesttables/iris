"""Temporary DB/media checks for planned social copy, migration, and incomplete schedules."""
import gc,json,sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from tools import test_video_versions as fixtures
class SocialPlanTests(unittest.TestCase):
    setUp=fixtures.VideoVersionTests.setUp
    tearDown=fixtures.VideoVersionTests.tearDown
    make_project=fixtures.VideoVersionTests.make_project
    sync=fixtures.VideoVersionTests.sync
    upload=fixtures.VideoVersionTests.upload
    get=fixtures.VideoVersionTests.get
    clip_folder=fixtures.VideoVersionTests.clip_folder
    def test_unplanned_copy_is_persistent_and_not_a_release(self):
        pid=self.make_project();self.sync(pid);v=self.upload(pid)['videos'][0]
        url=f'/api/clips/{pid}/videos/{v["id"]}/posts/youtube'
        title='My title <with markup> 🎵';description='First line\nSecond line\n#music'
        result=self.client.put(url,json={'state':'none','planned_title':title,'description':description})
        self.assertEqual(result.status_code,200,result.json)
        clip=self.get(pid);post=clip['videos'][0]['posts']['youtube']
        self.assertEqual(post['planned_title'],title);self.assertEqual(post['description'],description)
        self.assertEqual(clip['status'],'cut');self.assertEqual(clip['videos'][0]['status'],'unposted');self.assertEqual(clip['posts'],{})
        meta=json.loads((self.clip_folder(clip)/'clip.json').read_text(encoding='utf-8'))
        self.assertEqual(meta['videos'][0]['posts']['youtube']['description'],description)
        self.client.put(url,json={'state':'scheduled'})
        clip=self.get(pid);self.assertEqual(clip['status'],'cut');self.assertEqual(clip['videos'][0]['posts']['youtube']['planned_title'],title)
        self.client.put(url,json={'scheduled_at':'2999-01-01T12:00'})
        self.assertEqual(self.get(pid)['status'],'scheduled')
        self.client.put(url,json={'state':'none'})
        post=self.get(pid)['videos'][0]['posts']['youtube'];self.assertEqual(post['planned_title'],title);self.assertEqual(post['description'],description);self.assertEqual(post['scheduled_at'],'2999-01-01T12:00')
        self.assertEqual(self.get(pid)['status'],'cut')
    def test_copy_is_separate_for_each_platform_and_video(self):
        pid=self.make_project();self.sync(pid);a=self.upload(pid)['videos'][0];clip=self.upload(pid);b=next(v for v in clip['videos'] if v['id']!=a['id'])
        for video,key,title in [(a,'youtube','A on YouTube'),(a,'x','A on X'),(b,'youtube','B on YouTube')]:
            response=self.client.put(f'/api/clips/{pid}/videos/{video["id"]}/posts/{key}',json={'state':'none','planned_title':title,'description':title+' caption'})
            self.assertEqual(response.status_code,200)
        videos={v['id']:v for v in self.get(pid)['videos']}
        self.assertEqual(videos[a['id']]['posts']['youtube']['planned_title'],'A on YouTube');self.assertEqual(videos[a['id']]['posts']['x']['planned_title'],'A on X');self.assertEqual(videos[b['id']]['posts']['youtube']['planned_title'],'B on YouTube');self.assertNotIn('x',videos[b['id']]['posts'])
    def test_legacy_draft_migrates_to_first_video_without_losing_copy(self):
        pid=self.make_project();self.sync(pid)
        response=self.client.put(f'/api/clips/{pid}/posts/instagram',json={'state':'none','planned_title':'Legacy title','description':'Legacy caption'})
        self.assertEqual(response.status_code,200,response.json)
        before=self.get(pid);self.assertEqual(before['posts']['instagram']['description'],'Legacy caption');self.assertEqual(before['status'],'cut')
        first=self.upload(pid);self.assertEqual(first['videos'][0]['posts']['instagram']['description'],'Legacy caption')
        second=self.upload(pid);self.assertEqual(sum('instagram' in v['posts'] for v in second['videos']),1)
    def test_invalid_inputs_do_not_erase_saved_copy(self):
        pid=self.make_project();self.sync(pid);v=self.upload(pid)['videos'][0];url=f'/api/clips/{pid}/videos/{v["id"]}/posts/x'
        self.client.put(url,json={'state':'none','planned_title':'Keep me','description':'Keep caption'})
        for data in [{'planned_title':'x'*301},{'description':'x'*10001},{'scheduled_at':'invalid'}, {'url':'javascript:alert(1)'}, {'state':'bad'}]:
            self.assertEqual(self.client.put(url,json=data).status_code,400)
        self.assertEqual(self.get(pid)['videos'][0]['posts']['x']['planned_title'],'Keep me')
if __name__=='__main__':unittest.main()
