/* Isolated rendered checks: NODE_PATH must include Playwright. Uses synthetic clips/audio; never contacts the live app. Set IRIS_BROWSER_OUTPUT to preserve screenshots in a chosen folder. */
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const output=process.env.IRIS_BROWSER_OUTPUT || fs.mkdtempSync(path.join(require('os').tmpdir(),'iris-browser-test-'));
const projects=[
 {id:1,song_id:10,title:'Night Drive',artist:'Stillwater',version:'V2',name:'First chorus',start:2,end:5,updated_at:'2026-10-09 12:00:00',fingerprint:'a',lyrics:[{text:'First line',time:2}],folder:'test'},
 {id:2,song_id:10,title:'Night Drive',artist:'Stillwater',version:'V2',name:'Second chorus',start:8,end:12,updated_at:'2026-10-08 12:00:00',fingerprint:'a',lyrics:[{text:'Second line',time:null}]},
 {id:3,song_id:10,title:'Night Drive',artist:'Stillwater',version:'V2',name:'Bridge ending',start:13,end:18,updated_at:'2026-10-07 12:00:00',fingerprint:'a',lyrics:[{text:'Bridge line',time:13}]},
 {id:4,song_id:11,title:'Night Drive',artist:'Stillwater',version:'V1',name:'Alternate take',start:0,end:4,updated_at:'2026-10-06 12:00:00',fingerprint:'a',lyrics:[]},
 {id:5,song_id:12,title:'Glass Houses',artist:'Parallax Vow',version:'V1',name:'Short hook',start:1,end:3,updated_at:'2026-10-05 12:00:00',fingerprint:'a',lyrics:[]},
 {id:6,song_id:13,title:'Static Bloom',artist:'Mirror Division',version:'V3',name:'Ending',start:4,end:9,updated_at:'2026-10-04 12:00:00',fingerprint:'a',lyrics:[]}
];
const wav=Buffer.alloc(44+8000*20*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
for(let i=0;i<160000;i++)wav.writeInt16LE(Math.round(1000*Math.sin(i*.07)),44+i*2);
(async()=>{
 const browser=await chromium.launch(require('./_browser.cjs')());
 const page=await browser.newPage({viewport:{width:1420,height:920}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const css=['iris/iris.css','iris/studio.css','iris/studio-browser.css','iris/editorial.css','iris/studio-editorial.css'].map(f=>fs.readFileSync(path.join(root,'static',f),'utf8')).join('\n');
 const scripts=['covers.js','studio.js','studio-browser.js','studio-lyrics.js','studio-timeline.js'].map(f=>fs.readFileSync(path.join(root,'static/js',f),'utf8')).join('\n');
 const html=`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><button id="launch">Studio</button><script>const audioEl=new Audio(); audioEl.volume=.5; const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const api=async(url,opts={})=>{const r=await fetch(url,{headers:{'Content-Type':'application/json'},...opts});if(!r.ok)throw Error('request failed');return r.json()};function distroKidLyrics(s){return s;}function openClips(){closeStudio();} ${scripts}</script></body></html>`;
 let stale=false,failSave=false;const writes=[];
 await page.route('http://iris.test/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
   if(route.request().method()==='POST'){
     const payload=route.request().postDataJSON();writes.push({url:url.pathname,payload});
     if(url.pathname==='/api/studio/projects'){
       if(failSave){failSave=false;return route.fulfill({status:503,json:{error:'Fixture save failure'}});}
       const p=projects.find(p=>p.id===payload.id),id=payload.id||7;
       const source=projects.find(p=>p.song_id===payload.song_id);
       if(p)Object.assign(p,payload);else projects.push({...payload,id,title:source.title,artist:source.artist,version:source.version,updated_at:'2026-10-17'});
       return route.fulfill({json:{id}});
     }
     if(url.pathname==='/api/clips/7/sync'){projects.find(p=>p.id===7).folder='fixture/clip7';return route.fulfill({json:{clip:{folder:'fixture/clip7'},lyrics_written:true}});}
     if(url.pathname==='/api/studio/export')return route.fulfill({contentType:'audio/wav',headers:{'Content-Disposition':'attachment; filename="Fixture clip.wav"'},body:wav});
     throw Error('Unexpected fixture write '+url.pathname);
   }
   if(url.pathname==='/api/studio/projects')return route.fulfill({json:{projects}});
   if(url.pathname.startsWith('/api/studio/songs/')){const id=+url.pathname.split('/').pop(),p=projects.find(p=>p.song_id===id);return route.fulfill({json:{song:{id,title:p.title,assigned_artist:p.artist,version:p.version,lyrics:'First line\nSecond line'},fingerprint:stale?'changed':'a',duration:20,peaks:Array.from({length:600},(_,i)=>.4+Math.sin(i*.2)*.3)}});}
   if(url.pathname.startsWith('/api/audio/')) {
     const range=route.request().headers().range, match=range?.match(/bytes=(\d+)-(\d*)/);
     if(match) {const start=+match[1],end=match[2]?Math.min(+match[2],wav.length-1):wav.length-1;return route.fulfill({status:206,headers:{'Content-Type':'audio/wav','Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${wav.length}`},body:wav.subarray(start,end+1)});}
     return route.fulfill({headers:{'Content-Type':'audio/wav','Accept-Ranges':'bytes'},body:wav});
   }
   if(url.pathname.startsWith('/fonts/'))return route.fulfill({contentType:url.pathname.endsWith('.ttf')?'font/ttf':'font/woff2',body:fs.readFileSync(path.join(root,'static/iris',url.pathname))});
   return route.fulfill({status:404,body:''});
 });
 await page.goto('http://iris.test'); await page.evaluate(()=>openStudio());
 await page.waitForFunction(()=>STUDIO_BROWSER.ready);
 assert.equal(await page.evaluate(()=>studioBrowserLabel({title:'Song',artist:'Artist',name:'Song — Artist 0m42s-1m08s',start:42,end:68})), 'Clip 0:42.0–1:08.0');
 assert.equal(await page.evaluate(()=>studioBrowserLabel({title:'Song',artist:'Artist',name:'Favorite chorus',start:42,end:68})), 'Favorite chorus');
 assert.equal(await page.locator('.studio-browser-song').count(),4,'same title different source IDs stay separate');
 assert.equal(await page.locator('.studio-browser-table tbody tr').count(),3);
 await page.screenshot({path:path.join(output,'iris-studio-browser.png'),fullPage:true});
 await page.locator('#studioBrowserSearch').fill('bridge');
 assert.equal(await page.locator('.studio-browser-song').count(),1);assert.equal(await page.locator('.studio-browser-table tbody tr').count(),1);
 await page.locator('#studioBrowserSearch').fill('');
 await page.locator('#studioBrowserArtist').selectOption('Parallax Vow');assert.equal(await page.locator('.studio-browser-song').count(),1);
 await page.locator('#studioBrowserArtist').selectOption('');
 await page.locator('#studioBrowserSongSort').selectOption('title');
 assert.match(await page.locator('.studio-browser-song').first().innerText(),/Glass Houses/);
 await page.locator('.studio-browser-song').filter({hasText:'Night Drive'}).first().click();
 await page.locator('.studio-browser-sort select').selectOption('duration');
 assert.equal(await page.locator('.studio-browser-clip').first().innerText(),'Bridge ending');
 await page.locator('.studio-browser-clip').filter({hasText:'First chorus'}).click();await page.waitForFunction(()=>STUDIO_BROWSER.ready);
 await page.evaluate(()=>{window.audioEvents=[];for(const event of ['play','pause','seeking','seeked','waiting','playing','timeupdate'])studioBrowserAudio.addEventListener(event,()=>audioEvents.push([event,studioBrowserAudio.currentTime,studioBrowserAudio.paused]));});
 await page.locator('#studioBrowserPlay').click();await page.waitForFunction(()=>!studioBrowserAudio.paused);
 await page.waitForFunction(()=>studioBrowserAudio.readyState>=2);await page.evaluate(()=>studioBrowserSeek(2.9));
 try {await page.waitForFunction(()=>studioBrowserAudio.paused,{},{timeout:5000});}catch(e){console.log(await page.evaluate(()=>({p:studioBrowserSelected(),time:studioBrowserAudio.currentTime,paused:studioBrowserAudio.paused,ready:studioBrowserAudio.readyState,duration:studioBrowserAudio.duration,error:studioBrowserAudio.error?.message,hidden:document.getElementById('studioProjectDrawer').hidden,events:audioEvents.slice(-30)})));console.log(errors);throw e;}
 assert.equal(await page.evaluate(()=>studioBrowserAudio.currentTime),5,'preview stops at clip boundary');
 await page.locator('#studioBrowserSeek').evaluate(el=>{el.value='1';el.dispatchEvent(new Event('input',{bubbles:true}));});
 await page.waitForFunction(()=>Math.abs(studioBrowserAudio.currentTime-3)<.1);
 await page.locator('#studioBrowserPlay').click();await page.waitForFunction(()=>!studioBrowserAudio.paused);
 await page.locator('#studioBrowserSearch').fill('no matches');assert.equal(await page.locator('.studio-browser-song').count(),0);
 assert.equal(await page.evaluate(()=>studioBrowserAudio.paused),true,'hidden selection stops audio');
 await page.locator('#studioBrowserSearch').fill('');await page.waitForFunction(()=>STUDIO_BROWSER.ready);
 await page.locator('.studio-browser-actions').getByRole('button',{name:'Open in Studio',exact:true}).click();
 await page.waitForFunction(()=>STUDIO.song && document.getElementById('studioWave'));
 assert.equal(await page.locator('#studioProjectDrawer').isHidden(),true);
 assert.equal(await page.locator('#studioEditor').isVisible(),true);
 await page.evaluate(()=>STUDIO.dirty=true);
 await page.locator('#studioProjectsToggle').click();
 assert.equal(await page.evaluate(()=>STUDIO.dirty),true,'browsing preserves dirty edits');
 page.once('dialog',d=>d.dismiss()); await page.locator('.studio-browser-song-heading').getByRole('button',{name:'New clip'}).click();
 assert.equal(await page.evaluate(()=>STUDIO.dirty),true,'canceling discard retains edits');
 assert.equal(await page.locator('#studioProjectDrawer').isVisible(),true);
 page.once('dialog',d=>d.accept()); await page.locator('.studio-browser-song-heading').getByRole('button',{name:'New clip'}).click();
 await page.waitForFunction(()=>STUDIO.song && STUDIO.id===null);
 assert.equal(await page.evaluate(()=>STUDIO.id),null,'new clip does not overwrite existing record');
 await page.locator('#studioProjectsToggle').click();stale=true;
 await page.evaluate(()=>{studioBrowserStop();studioBrowserRender();});
 await page.waitForFunction(()=>document.getElementById('studioBrowserPreviewMessage').textContent.includes('Source audio changed'));
 assert.equal(await page.locator('#studioBrowserPlay').isDisabled(),true,'stale fingerprint prevents preview');
 stale=false; await page.evaluate(()=>{studioBrowserStop();studioBrowserRender();});await page.waitForFunction(()=>STUDIO_BROWSER.ready);
 await page.setViewportSize({width:700,height:900});
 await page.screenshot({path:path.join(output,'iris-studio-browser-narrow.png'),fullPage:true});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'narrow layout contains horizontal overflow');
 await page.locator('.studio-browser-song-heading').getByRole('button',{name:'New clip'}).click();
 await page.waitForFunction(()=>STUDIO.song&&STUDIO.id===null&&!STUDIO.browserOpen);
 const selectedSourceId=await page.evaluate(()=>STUDIO.song.id);
 await page.locator('#studioTime-start').fill('0:02.0');await page.locator('#studioTime-start').press('Tab');
 await page.locator('#studioLock-start').click();assert.equal(await page.evaluate(()=>STUDIO.selectionStage),'end');
 await page.locator('#studioTime-end').fill('0:08.0');await page.locator('#studioTime-end').press('Tab');
 await page.locator('#studioFineBtn-end').click();
 const fineBefore=await page.locator('#studioFineRange-end').evaluate(e=>({min:e.min,max:e.max}));
 await page.locator('#studioFineRange-end').fill('8.1');
 assert.deepEqual(await page.locator('#studioFineRange-end').evaluate(e=>({min:e.min,max:e.max})),fineBefore,'fine adjustment keeps a fixed window');
 await page.locator('#studioTime-end').fill('0:08.0');await page.locator('#studioTime-end').press('Tab');
 await page.locator('#studioLock-end').click();assert.equal(await page.evaluate(()=>STUDIO.selectionStage),'locked');
 await page.locator('#studioTab-lyrics').click();await page.waitForSelector('#studioPickList');
 await page.locator('[data-pick="0"]').click();await page.locator('[data-pick="1"]').click();await page.locator('#studioPickUse').click();
 await page.locator('#studioTapSync').click();await page.evaluate(()=>studioAudio.pause());
 await page.locator('#studioLyricTime-0').fill('0:00.00');await page.locator('#studioLyricTime-0').press('Tab');
 await page.locator('#studioLyricTime-1').fill('0:01.50');await page.locator('#studioLyricTime-1').press('Tab');
 assert.match(await page.locator('#studioLrcPreview').inputValue(),/\[00:01\.50\].*Second line/);
 const lyricBefore=await page.evaluate(()=>STUDIO.lyrics.map(l=>({...l})));
 await page.locator('[aria-label="Lyric line 1"]').fill('Edited first line');
 await page.locator('.studio-manual-timing summary').click();await page.locator('#studioUndoLyrics').click();
 assert.deepEqual(await page.evaluate(()=>STUDIO.lyrics),lyricBefore,'timing/edit undo keeps original lines');
 const lrcDownloadPromise=page.waitForEvent('download');await page.locator('#studioDownloadLrc').click();const lrcDownload=await lrcDownloadPromise;
 const lrcStream=await lrcDownload.createReadStream(),lrcChunks=[];for await(const chunk of lrcStream)lrcChunks.push(chunk);
 assert.match(Buffer.concat(lrcChunks).toString(),/\[00:01\.50\].*Second line/,'download contains actual clip-relative LRC');
 failSave=true;await page.locator('#studioToLibrary').click();await page.waitForFunction(()=>!STUDIO.saving&&document.getElementById('studioMessage').classList.contains('error'));
 assert.equal(await page.evaluate(()=>STUDIO.id),null,'failed save does not create a project identity');
 await page.locator('#studioToLibrary').click();await page.waitForFunction(()=>!STUDIO.saving&&STUDIO.id===7&&STUDIO.folder==='fixture/clip7');
 const savedPayload=writes.filter(w=>w.url==='/api/studio/projects').at(-1).payload;
 assert.equal(savedPayload.song_id,selectedSourceId);assert.equal(savedPayload.start,2);assert.equal(savedPayload.end,8);assert.equal(savedPayload.lyrics[1].time,3.5,'saved lyric time uses source-song position');
 assert.equal(await page.locator('#studioPanel').count(),0,'successful Save to library follows the existing Clip Tracker return route');
 await page.evaluate(()=>openStudio());await page.waitForFunction(()=>STUDIO_BROWSER.ready);
 await page.evaluate(()=>studioReopen(7));await page.waitForSelector('#studioTab-clip');
 for(const width of [1440,960,680,400]){
   await page.setViewportSize({width,height:950});await page.locator('#studioTab-clip').click();
   assert(await page.locator('#studioPanel').evaluate(e=>e.scrollWidth<=e.clientWidth),'cutting controls fit '+width);
   await page.screenshot({path:path.join(output,'pass6-cutting-'+width+'.png')});
   await page.locator('#studioTab-lyrics').click();
   assert(await page.locator('#studioPanel').evaluate(e=>e.scrollWidth<=e.clientWidth),'timing controls fit '+width);
   await page.screenshot({path:path.join(output,'pass6-timing-'+width+'.png')});
 }
 await page.locator('#studioProjectsToggle').click();await page.locator('[onclick="studioBrowserSelectClip(7)"]').click();
 const audioDownloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Download audio',exact:true}).click();const audioDownload=await audioDownloadPromise;
 assert.equal(audioDownload.suggestedFilename(),'Fixture clip.wav');
 const exportPayload=writes.find(w=>w.url==='/api/studio/export').payload;assert.equal(exportPayload.start,2);assert.equal(exportPayload.end,8);
 await page.getByRole('button',{name:'Back to Iris',exact:true}).click();assert.equal(await page.locator('#studioPanel').count(),0);
 assert.equal(await page.evaluate(()=>studioBrowserAudio.paused),true);
 assert.deepEqual(errors,[]);
 console.log('PASS: saved-clip grouping/filter/sort, bounded synthetic audio and stale guard, dirty-edit preservation, new clip, boundary locks/fixed fine adjustment, lyric pick/timing/undo, actual LRC download, failed save/retry payloads, audio download request, cutting/timing at 1440/960/680/400px, close cleanup. Fixture data only; no page errors.');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1);});
