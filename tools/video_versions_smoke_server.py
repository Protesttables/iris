"""Temporary integration server: real Iris APIs/scripts, synthetic media and SQLite only."""
from pathlib import Path
from contextlib import closing
import json,os,re,shutil,subprocess,sys
root=Path(os.environ.get('IRIS_TEST_ROOT',str(Path(__file__).resolve().parents[1])))
sys.path.insert(0,str(root))
from tools.test_video_versions import VideoVersionTests
from flask import Flask,jsonify,send_file
from app import find_ffmpeg
fixture=VideoVersionTests('test_add_does_not_replace_and_ids_survive_refresh');fixture.setUp()
fixture.db.execute("UPDATE songs SET title='Night Drive',assigned_artist='Stillwater Pace',version='V2'");fixture.db.commit()
pid=fixture.make_project('Chorus cut');clip=fixture.sync(pid)['clip']
sample=fixture.root/'sample.mp4'
subprocess.run([find_ffmpeg(),'-v','error','-y','-f','lavfi','-i','color=c=purple:s=320x180:r=10','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(sample)],check=True)
fixture.client.put(f'/api/clips/{pid}/posts/x',json={'state':'posted','posted_at':'2026-10-08T12:00','url':'https://example.com/performance'})
clip=fixture.upload(pid,name='Performance edit.mp4',data=sample.read_bytes())
first=clip['videos'][0]['id'];fixture.client.patch(f'/api/clips/{pid}/videos/{first}',json={'name':'Performance edit'})
clip=fixture.upload(pid,name='Lyric video.mp4',data=sample.read_bytes())
second=next(v['id'] for v in clip['videos'] if v['id']!=first)
app=Flask('iris_video_smoke',static_folder=str(root/'static'))
for blueprint in fixture.app.blueprints.values():app.register_blueprint(blueprint)
template=(root/'templates/index.html').read_text(encoding='utf-8')
mascot=template[template.index('<div class="i-mascot"'):template.rfind('<script src=')]
mascot=re.sub(r"\{\{ url_for\('static', filename='([^']+)'\) \}\}",r'/static/\1',mascot)
styles=['iris/iris.css','iris/studio.css','iris/studio-browser.css','iris/clips.css']
scripts=['covers.js','studio.js','studio-browser.js','studio-lyrics.js','studio-timeline.js','clips.js','clips-video-versions.js','clips-gallery.js','clips-autosave.js','mascot.js']
html='''<!doctype html><html><head><meta charset="utf-8">'''+''.join(f'<link rel="stylesheet" href="/static/{s}">' for s in styles)+'''</head><body><main class="app"><aside class="sidebar" style="width:240px"></aside><button id="launch">Iris</button></main>'''+mascot+'''<script>const audioEl=new Audio();audioEl.volume=.5;const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const api=async(url,opts={})=>{const r=await fetch(url,{headers:{'Content-Type':'application/json'},...opts});const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data;};const distroKidLyrics=s=>s;</script>'''+''.join(f'<script src="/static/js/{s}"></script>' for s in scripts)+'</body></html>'
@app.get('/')
def index():return html
@app.get('/__test/state')
def state():return jsonify(clip_id=pid,first=first,second=second,clip=fixture.get(pid))
@app.get('/__test/sample')
def sample_file():return send_file(sample)
@app.post('/__test/external')
def external():
    clip=fixture.get(pid);shutil.copy2(sample,fixture.clip_folder(clip)/'Hand-added visuals.mp4');return jsonify(ok=True)
@app.post('/__test/new-clip')
def new_clip():
    new=fixture.make_project('Second cut');fixture.sync(new);return jsonify(id=new)
print('ISOLATED VIDEO SERVER READY',flush=True)
try:app.run(host='127.0.0.1',port=int(sys.argv[1]) if len(sys.argv)>1 else 8775,threaded=True,use_reloader=False)
finally:fixture.tearDown()
