/* Full app/scripts with isolated API records and synthetic audio. Never contacts
   the running app, scans files, or changes the user's library. */
const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.IRIS_BROWSER_OUTPUT || fs.mkdtempSync(path.join(require('os').tmpdir(), 'iris-library-'));
fs.mkdirSync(output, { recursive: true });
const songs = [
  { id:1, title:'The Quiet Between', assigned_artist:'Stillwater Pace', review_status:'active', release_tracking_enabled:1, release_date:'2026-10-23', state:'scheduled' },
  { id:2, title:'A Line in the Static', assigned_artist:'Protest V', review_status:'unreviewed', lyrics:'[Verse | whispered]\n(guitar solo)\n'+Array.from({length:60},(_,i)=>`I keep the light on for you ${i+1}`).join('\n')+'\n\n[Chorus]\nLeave a little room for me' },
  { id:3, title:'Where the Light Goes When There Is Nothing Left to Say', assigned_artist:'Amias Voss', review_status:'hold', version:'v4.5+' },
  { id:4, title:'The Quiet Between', assigned_artist:'Stillwater Pace', review_status:'unreviewed', version:'v5.5' },
  { id:5, title:'An Unfinished Letter', assigned_artist:'Neutral', review_status:'unreviewed', audio_file_present:0, lyrics:'' },
  { id:6, title:'Last Light', assigned_artist:'Protest V', review_status:'active', is_standout:1 },
].map(s => ({ version:'v5', review_status:'unreviewed', audio_file_present:1, is_archived:0, is_favorite:0, is_standout:0, is_uploaded:s.release_date?1:0,
  release_tracking_enabled:0, release_date:null, clip_count:0, location:'library', first_seen_at:'2026-10-01T12:00:00', needs_review_since_at:'2026-10-10T12:00:00',
  lyrics:'[Verse]\nThe light stays on across the street\nI count the steps beneath my feet\n\n[Chorus]\nLeave a little room for me\nWhere the quiet used to be',
  style_description:'Intimate close-mic vocal, warm piano, brushed drums, a restrained arrangement that opens into a luminous final chorus.', source_account:'Fixture account', ...s }));
const template = fs.readFileSync(path.join(root,'templates/index.html'),'utf8').replace(/\{\{ url_for\('static', filename='([^']+)'(?:,\s*[^)]*)?\) \}\}/g,'/static/$1');
const wav=Buffer.alloc(44+8000*120*2); wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
const board=()=>({songs:songs.filter(s=>s.release_tracking_enabled),today:'2026-10-17',ready:{},next_open:{},slots:{'Stillwater Pace':1,'Protest V':0,'Amias Voss':0,Neutral:0},runway:{first_friday:'2026-10-23',through:'2026-10-23',fridays:0}});
(async()=>{
  const browser=await chromium.launch(require('./_browser.cjs')());
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],unexpected=[],writes=[];
    let paging=false;const pages=[],songQueries=[],reviewHistory=[];
    const undoPayload=()=>reviewHistory.length ? {available:true,action_id:reviewHistory.length,primary_song_id:reviewHistory.at(-1).song.id,action:'keep',label:'Keep',title:reviewHistory.at(-1).song.title} : {available:false};
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',dialog=>dialog.dismiss());
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),p=u.searchParams;
      if(u.origin!=='http://iris.test') {unexpected.push(u.href);return route.abort();}
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:template});
      if(u.pathname.startsWith('/static/')){
        const file=path.resolve(root,'.'+u.pathname);
        if(!file.startsWith(path.join(root,'static')+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
        return route.fulfill({contentType:{'.css':'text/css','.js':'text/javascript','.ttf':'font/ttf','.png':'image/png','.webp':'image/webp'}[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
      }
      if(/^\/api\/audio\/\d+$/.test(u.pathname)){
        const range=req.headers().range?.match(/bytes=(\d+)-(\d*)/);
        const start=range?+range[1]:0,end=range&&range[2]?Math.min(+range[2],wav.length-1):wav.length-1;
        return route.fulfill({status:range?206:200,contentType:'audio/wav',headers:{'Accept-Ranges':'bytes','Content-Length':String(end-start+1),...(range?{'Content-Range':`bytes ${start}-${end}/${wav.length}`}:{})},body:wav.subarray(start,end+1)});
      }
      if(u.pathname==='/api/clips/attention')return route.fulfill({json:{overdue:0}});
let data;
      if(req.method()!=='GET'){
        const body=req.postDataJSON(),id=+u.pathname.split('/')[3],song=songs.find(s=>s.id===id);
        writes.push({url:u.pathname,body});
        if(req.method()==='PATCH'&&/^\/api\/songs\/\d+$/.test(u.pathname)){Object.assign(song,body);data=song;}
        else if(req.method()==='POST'&&/^\/api\/songs\/\d+\/review$/.test(u.pathname)){if(process.env.IRIS_NEARBY_ONLY)reviewHistory.push({song:{...song}});Object.assign(song,body);data={song};}
        else if(req.method()==='POST'&&u.pathname==='/api/review/undo'&&process.env.IRIS_NEARBY_ONLY){const previous=reviewHistory.pop().song;Object.assign(songs.find(s=>s.id===previous.id),previous);data={undone:true,primary_song_id:previous.id,next:undoPayload()};}
        else if(req.method()==='POST'&&u.pathname==='/api/songs/restore'&&process.env.IRIS_NEARBY_ONLY){body.song_ids.forEach(id=>{songs.find(s=>s.id===id).is_archived=0;});data={restored:body.song_ids.length};}
        else if(req.method()==='POST'&&/^\/api\/songs\/\d+\/review_artist$/.test(u.pathname)){song.assigned_artist=body.assigned_artist;data={song};}
        else {unexpected.push(req.method()+' '+u.pathname);return route.fulfill({status:405,json:{error:'Fixture mutation not allowed'}});}
      }else if(u.pathname==='/api/stats')data={folder_counts:{library:process.env.IRIS_COUNTS_ONLY ? 1 : 6,all_songs:6,review_queue:2},review_queue_total:2,release_tracked:1,unreviewed:process.env.IRIS_COUNTS_ONLY ? 1 : 3,needs_review:1,reviewed_today:{total:2},reviewed_all_time:{total:4,active:2,hold:1},all_by_artist:[]};
      else if(u.pathname==='/api/releases/board')data=board();
      else if(u.pathname==='/api/startup_report')data={status:'none'};
      else if(u.pathname==='/api/phone_sync/status')data={state:'no_adb',trash_count:0};
      else if(u.pathname==='/api/phone/trash')data={songs:[]};
      else if(u.pathname==='/api/review/undo')data=process.env.IRIS_NEARBY_ONLY ? undoPayload() : {available:false};
      else if(/^\/api\/songs\/\d+\/suno_candidates$/.test(u.pathname))data=[];
      else if(/^\/api\/songs\/\d+$/.test(u.pathname))data=songs.find(s=>s.id===+u.pathname.split('/').pop());
      else if(u.pathname==='/api/review_queue'){
        const scope=p.get('scope'),artist=p.get('artist');
        const list=songs.filter(s=>s.audio_file_present&&(artist==='all'||s.assigned_artist===artist)&&(scope==='needs_review'?s.review_status==='hold':scope==='keeps'?s.review_status==='active'&&!s.is_standout:scope==='top_tier'?s.is_standout:s.review_status==='unreviewed'));
        data={songs:list,total:list.length};
      }else if(u.pathname==='/api/songs'){
        songQueries.push(Object.fromEntries(p));
        let list=songs.filter(s=>(!p.get('search')||s.title.toLowerCase().includes(p.get('search').toLowerCase()))&&(!p.get('artists')||p.get('artists').split(',').includes(s.assigned_artist))&&(!p.get('versions')||p.get('versions').split(',').includes(s.version))&&(p.get('tracker')!=='1'||s.release_tracking_enabled));
        if(process.env.IRIS_LIBRARY_DEFAULT_FIRE_ONLY==='1'&&p.get('standouts')==='1')list=list.filter(s=>s.is_standout);
        list.sort((a,b)=>p.get('sort')==='title_desc'?b.title.localeCompare(a.title):a.title.localeCompare(b.title));
        const pageNumber=+(p.get('page')||1);if(paging)pages.push(pageNumber);
        data={songs:paging?list.slice((pageNumber-1)*3,pageNumber*3):list,total:list.length};
      }else{unexpected.push(u.pathname);return route.fulfill({status:404,json:{error:'Unexpected fixture request'}});}
      if(u.pathname==='/api/stats'&&process.env.IRIS_REVIEW_ARTIST_STATS_ONLY==='1'){
        data.reviewed_all_time={top_tier:10,keep:14,maybe:18,archive:22,total:54};
        data.reviewed_today={top_tier:10,keep:20,maybe:0,archive:10,total:40};
        data.review_stats_by_artist=Object.fromEntries(['Stillwater Pace','Protest V','Amias Voss','Neutral'].map((artist,i)=>[artist,{reviewed_all_time:{top_tier:i+1,keep:i+2,maybe:i+3,archive:i+4,total:3*i+9},reviewed_today:{top_tier:i+1,keep:2*(i+1),maybe:0,archive:i+1,total:4*(i+1)}}]));
      }
      return route.fulfill({json:data});
    });
    const shot=async name=>page.screenshot({path:path.join(output,name+'.png')});
    const ready=()=>page.waitForFunction(()=>!S.loading&&!Q.loading);
    const fit=async(selector,width)=>assert(await page.locator(selector).evaluate(e=>e.scrollWidth<=e.clientWidth+1),selector+' fits at '+width);
    const checkReviewLyrics=async()=>{
      const reviewLyrics=page.locator('.i-rv-lyrics-content');
      assert.deepEqual(await reviewLyrics.locator('.ln').allTextContents(),await page.evaluate(()=>distroKidLyrics(Q.songs[0].lyrics).split('\n').filter(line=>line.trim())),'review shows the DistroKid lyrics without labels or directions');
      assert.doesNotMatch(await reviewLyrics.innerText(),/whispered|guitar solo|\[Verse|\[Chorus/);
      await reviewLyrics.evaluate(e=>e.scrollTop=0);
      await reviewLyrics.hover();await page.mouse.wheel(0,350);
      await page.waitForFunction(()=>document.querySelector('.i-rv-lyrics-content').scrollTop>0);
      const beforeKey=await reviewLyrics.evaluate(e=>e.scrollTop);
      await reviewLyrics.focus();await page.keyboard.press('PageDown');
      await page.waitForFunction(before=>document.querySelector('.i-rv-lyrics-content').scrollTop>before,beforeKey);
    };
    if(process.env.IRIS_REVIEW_THEME_ONLY==='1')await page.addInitScript(()=>localStorage.setItem('iris.mascot.settings',JSON.stringify({energy:'off',voice:false})));
    await page.goto('http://iris.test'); await page.waitForFunction(()=>R.board&&!document.getElementById('startupScreen'));
    if(process.env.IRIS_ADDED_DATES_ONLY==='1'){
      songs[0].first_seen_at='2026-10-30 12:00:00';
      songs[1].first_seen_at=null;
      await page.evaluate(()=>setMode('library'));await ready();
      await page.evaluate(()=>setLibraryTab('all'));await ready();
      await page.evaluate(()=>setLibrarySort('added_newest'));await ready();
      assert.equal(songQueries.at(-1).sort,'added_newest');
      assert.match(await page.locator('.i-lib-row[data-id="1"] .i-lib-added').innerText(),/Added: .*2026/);
      assert.equal(await page.locator('.i-lib-row[data-id="2"] .i-lib-added').innerText(),'Added: Date unavailable');
      await page.evaluate(()=>setLibrarySort('added_oldest'));await ready();
      assert.equal(songQueries.at(-1).sort,'added_oldest');
      assert(await page.locator('.i-lib-row[data-id="1"] .i-lib-added').isVisible());
      await page.setViewportSize({width:400,height:850});await fit('#songList',400);
      await shot('library-added-dates-400');
      await page.evaluate(()=>setLibrarySort('title'));await ready();
      assert.equal(await page.locator('.i-lib-added').count(),0,'extra date line is limited to added-date browsing');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: existing Library added-date sorts show recorded dates, unknown dates, clean default rows and 400px layout. Fixture data only.');return;
    }
    if(process.env.IRIS_REVIEW_ARTIST_STATS_ONLY==='1'){
      await page.evaluate(()=>openReviewQueue());await ready();
      const check=async (artist,index)=>{
        const expected=index===null?[10,14,18,22,40]:[index+1,index+2,index+3,index+4,4*(index+1)];
        assert.deepEqual(await page.evaluate(()=>['reviewAllTimeTopTier','reviewAllTimeKeep','reviewAllTimeMaybe','reviewAllTimeArchive','reviewTodayTotal'].map(id=>Number(document.getElementById(id).textContent))),expected,artist);
      };
      for(const width of [1440,400]){
        await page.setViewportSize({width,height:950});
        for(const [index,artist] of ['Stillwater Pace','Protest V','Amias Voss','Neutral'].entries()){
          const label=['SP','PV','AV','Neutral'][index];
          await page.locator('.i-rv-artists').getByRole('button',{name:label,exact:true}).click();await ready();
          await check(artist,index);
          assert.match(await page.locator('#reviewStatsCard h3').innerText(),new RegExp(label,'i'));
          await page.locator('#reviewStatsCard .i-rv-stat.fire').click();await ready();
          assert.equal(await page.evaluate(()=>Q.artist),artist,'stat drilldown retains artist');
          await check(artist,index);
          await page.evaluate(()=>loadStats());await check(artist,index);
        }
        await page.locator('.i-rv-artists').getByRole('button',{name:'All',exact:true}).click();await ready();await check('all',null);
        assert(await page.locator('#reviewStatsCard').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'stats fit '+width);
      }
      await page.evaluate(()=>{latestReviewStats.review_stats_by_artist['Amias Voss']={reviewed_all_time:{},reviewed_today:{}};setReviewQueueArtist('Amias Voss');});await ready();
      assert.equal(await page.locator('#reviewAllTimeKeep').innerText(),'0','empty artist totals never fall back to global totals');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(writes,[]);
      console.log('PASS: artist chips filter all-time and Today counts, All restores combined totals, category clicks retain artist, stats refresh retains scope, zero totals, 1440/400px.');return;
    }
    if(process.env.IRIS_LEVELER_ONLY==='1'){
      Object.assign(songs[0],{loudness_scanned_at:'2026-10-30',playback_gain_db:-6});
      Object.assign(songs[3],{loudness_scanned_at:'2026-10-30',playback_gain_db:4});
      await page.evaluate(()=>setLibraryTab('all'));await ready();
      const play=async id=>{
        await page.evaluate(id=>{const s=S.songs.find(s=>s.id===id);playAudio(id,s.title,s.assigned_artist,s);},id);
        await page.waitForFunction(id=>playerSongId===id&&playerGainNode!==null,id);
      };
      const gain=async db=>page.waitForFunction(db=>Math.abs(playerGainNode.gain.value-10**(db/20))<0.00001,db);
      await play(1);await gain(-6);
      assert.match(await page.locator('#playerLoudness').innerText(),/Level matched -6.0 dB/);
      await page.locator('#playerBar [data-leveler-toggle]').click();await gain(0);
      assert.equal(await page.evaluate(()=>localStorage.getItem('iris.player.leveler')),'off');
      await play(4);await gain(0);
      await page.locator('#playerBar [data-leveler-toggle]').click();await gain(4);
      await play(2);await gain(0);
      assert.match(await page.locator('#playerLoudness').innerText(),/awaiting measurement/);
      // A scan completed since the cached Library results loaded.
      Object.assign(songs[1],{loudness_scanned_at:'2026-10-30',playback_gain_db:-3});
      await play(1);await play(2);
      await page.waitForFunction(()=>Math.abs(playerGainNode.gain.value-10**(-3/20))<0.00001);
      for(const width of [1440,400]){
        await page.setViewportSize({width,height:950});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'player fits '+width);
        assert(await page.locator('#playerBar [data-leveler-toggle]').isVisible(),'leveler remains available at '+width);
        assert(await page.locator('#playerBar').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'controls fit inside player at '+width);
      }
      await page.evaluate(()=>openReviewQueue());await ready();
      assert.equal(await page.locator('#reviewPanel [data-leveler-toggle]').getAttribute('aria-pressed'),'true');
      await page.locator('#reviewPanel [data-leveler-toggle]').click();await gain(0);
      assert.equal(await page.locator('#playerBar [data-leveler-toggle]').getAttribute('aria-pressed'),'false');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Review fits 400px');
      await shot('leveler-review-400');
      await page.reload();await page.waitForFunction(()=>R.board&&!document.getElementById('startupScreen'));
      assert.equal(await page.evaluate(()=>playerLevelerEnabled),false,'Off preference survives reload');
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: Leveler applies measured gains, Off persists across tracks/reload, unmeasured tracks reset gain, fresh measurements load, Review shares setting, 1440/400px, no writes.');return;
    }
    if(process.env.IRIS_LIBRARY_LYRICS_FOCUS_ONLY==='1'){
      songs.find(s=>s.id===1).lyrics=Array.from({length:160},(_,i)=>`A full line of the song, verse ${i+1}`).join('\n');
      await page.evaluate(()=>setLibraryTab('all'));await ready();
      for(const [width,height] of [[1440,950],[960,750],[400,950],[400,650]]){
        await page.setViewportSize({width,height});
        await page.evaluate(()=>closeDetail());
        await page.locator('.i-lib-row[data-id="1"] .lib-play').click();
        await page.waitForFunction(()=>S.selectedId===1&&document.querySelector('#detailInner')?.dataset.songSurfaceId==='1'&&document.getElementById('detailInner').scrollTop>0);
        const bounds=await page.evaluate(()=>{
          const inner=document.getElementById('detailInner').getBoundingClientRect(),box=document.getElementById('lyricsEl').getBoundingClientRect(),head=document.querySelector('.i-lib-lyrics-panel .i-ss-head').getBoundingClientRect();
          return {inner:{top:inner.top,bottom:inner.bottom},box:{top:box.top,bottom:box.bottom,height:box.height},head:{top:head.top,bottom:head.bottom},scrollable:lyricsEl.scrollHeight>lyricsEl.clientHeight};
        });
        assert(bounds.head.top>=bounds.inner.top-1,'lyrics heading visible at '+width+'x'+height);
        assert(bounds.box.bottom<=bounds.inner.bottom+1,'whole lyrics box fits within details at '+width+'x'+height);
        assert(bounds.box.height>200,'lyrics have meaningful reading space');assert(bounds.scrollable,'long lyrics scroll inside the box');
        assert.equal(await page.locator('#detailInner .i-lib-dec, #detailInner .i-lib-decisions').count(),0);
        assert.equal(await page.locator('#detailInner [onclick*="setLibraryDecision"], #detailInner [onclick*="restoreFromDetail"]').count(),0);
        assert(await page.locator('.i-lib-saved-decision').count(),'saved decision remains available as information');
        await shot(`library-lyrics-focus-${width}-${height}`);
      }
      await page.locator('#lyricsEl').hover();await page.mouse.wheel(0,500);
      await page.waitForFunction(()=>document.getElementById('lyricsEl').scrollTop>0);
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: Library decision buttons removed; playback automatically reveals the whole lyrics box, long lyrics scroll internally, desktop and 400px windows including 650px height. No writes.');return;
    }
    if(process.env.IRIS_LIBRARY_DEFAULT_FIRE_ONLY==='1'){
      await page.evaluate(()=>{S.search='stale search';S.folder='archive';S.archive='archived';S.versions=['v4'];S.noLyrics=true;return setMode('library');});await ready();
      assert.equal(songQueries.at(-1).standouts,'1');assert.equal(songQueries.at(-1).archive,'active');
      assert.equal(songQueries.at(-1).search,'');assert.equal(songQueries.at(-1).versions,'');
      assert.equal(await page.locator('#libraryFilters [role="tab"][aria-selected="true"]').innerText(),'Fire 1');
      assert.equal(await page.locator('.i-lib-row').count(),1);assert.equal(await page.locator('.i-lib-row').getAttribute('data-id'),'6');
      await page.getByRole('tab',{name:'All',exact:false}).filter({hasText:/^All/}).click();await ready();
      assert.equal(songQueries.at(-1).standouts,'0','All remains available within the Library');
      await page.evaluate(()=>openReviewQueue());await ready();
      await page.getByRole('tab',{name:/^All songs/}).click();await ready();
      assert.equal(songQueries.at(-1).standouts,'1','entering Library from Review defaults to Fire again');
      for(const width of [1440,400]){
        await page.setViewportSize({width,height:950});
        assert.match(await page.locator('#libraryFilters [role="tab"][aria-selected="true"]').innerText(),/^Fire/);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: Library defaults to Fire from Releases and Review; stale filters cleared, All still selectable, Fire restored on re-entry, 1440/400px.');return;
    }
    if(process.env.IRIS_SAVED_DECISION_ONLY==='1'){
      Object.assign(songs.find(s=>s.id===2), {is_standout:1,review_status:'active',reviewed_at:'2026-10-30 15:19:56',location:'review_queue',missing_info:1});
      await page.evaluate(()=>setLibraryTab('all'));await ready();
      await page.locator('.i-lib-row[data-id="2"]').click();await page.waitForSelector('.i-lib-saved-decision');
      assert.match(await page.locator('.i-lib-row[data-id="2"]').innerText(),/File folder: Review Queue/);
      assert.match(await page.locator('.i-lib-saved-decision').innerText(),/Saved decision: Fire.*Reviewed:/);
      await page.evaluate(()=>{Q.view='list';});
      await page.getByRole('button',{name:'Open in Review',exact:true}).click();await ready();
      assert.equal(await page.evaluate(()=>Q.songs[0].id),2);
      assert.equal(await page.evaluate(()=>Q.scope),'top_tier','saved decision takes priority over metadata warnings');
      assert.match(await page.locator('.i-rv-saved-decision').innerText(),/Saved decision: Fire.*Reviewed:/);
      assert(await page.locator('.i-rv-act.keep').isEnabled());
      assert(await page.locator('.i-rv-act.hold').isEnabled());
      assert(await page.locator('.i-rv-act.archive').isEnabled());
      for(const width of [1440,400]){
        await page.setViewportSize({width,height:950});
        assert(await page.locator('.i-rv-saved-decision').isVisible());
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await shot('saved-decision-'+width);
      }
      assert.deepEqual(writes,[],'opening a reviewed song preserves its decision');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: folder and saved Fire decision are distinct; review date and decision controls remain visible when reopening from All Songs, including list-mode and metadata-warning cases. 1440/400px.');return;
    }
    if(process.env.IRIS_REVIEW_THEME_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>window.copiedReviewText=text}}));
      assert.equal(await page.locator('body').getAttribute('data-review-theme'),'pv');
      assert.equal(await page.locator('.i-rv-style-panel').getAttribute('open'),null);
      await page.getByRole('button',{name:'Copy style',exact:true}).click();
      assert.equal(await page.evaluate(()=>window.copiedReviewText),songs[1].style_description);
      assert.equal(await page.locator('.i-rv-style-panel').getAttribute('open'),null,'copy does not expand Style');
      await page.getByRole('button',{name:'Copy title',exact:true}).click();
      assert.equal(await page.evaluate(()=>window.copiedReviewText),songs[1].title);
      await page.locator('.i-rv-lyrics .i-lyrics-copy').click();
      assert.equal(await page.evaluate(()=>window.copiedReviewText),await page.evaluate(()=>distroKidLyrics(Q.songs[0].lyrics)));
      await page.locator('#reviewPlayerPlay').click();
      await page.waitForFunction(()=>playerSongId===2&&!audioEl.paused&&audioEl.duration>0);
      await page.evaluate(()=>{audioEl.pause();reviewSeek(25);reviewSetVolume(.3);});
      assert(Math.abs(await page.evaluate(()=>audioEl.currentTime)-30)<1);
      assert.equal(await page.evaluate(()=>audioEl.volume),.3);
      await page.locator('.review-artist-choice[data-artist="Amias Voss"]').click();
      assert.equal(await page.locator('body').getAttribute('data-review-theme'),'pv','staging artist does not change saved theme');
      await page.locator('#reviewArtistCancel').click();
      await page.locator('.copy-toast').evaluateAll(elements=>elements.forEach(e=>e.remove()));
      const decisionColors=[];
      for(const [artist,key] of [['Stillwater Pace','sp'],['Protest V','pv'],['Amias Voss','av'],['Neutral','neutral'],['Other artist','neutral']]){
        await page.evaluate(artist=>{Q.artist='all';Q.songs[0].assigned_artist=artist;Q.songs[0].suggested_artist='Protest V';Q.songs[0].suggestion_confidence='high';renderReviewQueue();},artist);
        assert.equal(await page.locator('body').getAttribute('data-review-theme'),key);
        const bg=await page.evaluate(()=>getComputedStyle(document.body,'::before').backgroundImage);
        assert(bg.includes('/'+key+'.webp'),'correct scenery '+key);
        await page.evaluate(async()=>{const src=getComputedStyle(document.body).getPropertyValue('--review-background').match(/url\(['"]?([^'")]+)/)[1];const image=new Image();image.src=new URL(src,new URL('/static/iris/',location.href)).href;await image.decode();});
        decisionColors.push(await page.locator('.i-rv-actions .keep').evaluate(e=>getComputedStyle(e).backgroundColor));
        if(artist!=='Other artist')await shot('theme-'+key+'-1440');
      }
      assert.equal(new Set(decisionColors).size,1,'Keep means the same thing in every theme');
      await page.evaluate(()=>{Q.songs[0].assigned_artist='Protest V';Q.songs[0].style_description=('Angular guitars, close lead vocals, changing energy. ').repeat(100);renderReviewQueue();});
      for(const [width,height] of [[1920,1080],[1440,900],[1280,800],[1100,700],[960,800],[680,900],[400,850],[320,740]]){
        await page.setViewportSize({width,height});await page.evaluate(()=>fitReviewSongCard());
        for(const open of [false,true]){
          await page.locator('.i-rv-style-panel').evaluate((e,open)=>e.open=open,open);
          await shot('theme-pv-'+width+(open?'-style':'-lyrics'));
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page fits '+width);
          for(const sel of ['.i-rv','.i-rv-title-row','.i-rv-player','.i-rv-body-grid','.i-rv-side'])await fit(sel,width);
          const card=await page.locator('.i-rv-workspace > .i-rv').boundingBox();
          const actions=await page.locator('.i-rv-actions').boundingBox();
          if(width>1000){
            assert(Math.abs(card.y+card.height-height)<2,'card reaches bottom '+width);
            assert(actions.y+actions.height<=height+1,'buttons visible '+width+' open='+open);
            const left=await page.locator('.i-rv-left').boundingBox(),right=await page.locator('.i-rv-side').boundingBox(),song=await page.locator('.i-rv-song').boundingBox(),player=await page.locator('.i-rv-player').boundingBox();
            assert(left.x+left.width<=card.x&&right.x>=song.x+song.width&&right.x+right.width<=card.x+card.width,'controls beside title inside song card '+width);
            assert(right.y+right.height<=player.y,'controls above player '+width);
          }
          assert(actions.y+actions.height<=card.y+card.height+1,'actions within card');
          const lyric=await page.locator('.i-rv-lyrics-content').boundingBox();assert(lyric.height>=75,'usable lyrics '+width);
          if(open){assert(await page.locator('.i-rv-style-content').evaluate(e=>e.scrollHeight>e.clientHeight),'style scroll bounded');}
        }
      }
      await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>fitReviewSongCard());
      await page.locator('.i-rv-style-panel').evaluate(e=>e.open=false);
      await checkReviewLyrics();
      await page.locator('.i-rv-style-panel > summary').click();
      await page.locator('.i-rv-style-content').focus();await page.keyboard.press('End');
      await page.waitForFunction(()=>document.querySelector('.i-rv-style-content').scrollTop>0);
      await page.locator('.i-rv-card-layout').getByRole('button',{name:'List',exact:true}).click();await page.waitForSelector('.i-rv-rows');
      assert.equal(await page.locator('body').getAttribute('data-review-theme'),'pv');
      await page.getByRole('group',{name:'Review layout',exact:true}).getByRole('button',{name:'Lyrics',exact:true}).click();
      await page.evaluate(()=>setReviewQueueScope('needs_review'));await ready();
      assert.equal(await page.locator('body').getAttribute('data-review-theme'),'av');
      assert(await page.getByText('More details',{exact:true}).isVisible());
      for(const width of [1440,1100]){
        await page.setViewportSize({width,height:800});await page.evaluate(()=>fitReviewSongCard());
        await page.locator('.i-rv-style-panel').evaluate(e=>e.open=true);
        const actions=await page.locator('.i-rv-actions').boundingBox();
        await shot('theme-long-title-'+width);
        assert(actions.y+actions.height<=801,'long title buttons visible '+width);
      }
      await page.evaluate(()=>setReviewQueueScope('keeps'));await ready();
      assert(await page.locator('.i-lock-chip').isVisible(),'Release Tracker artist remains locked');
      assert.equal(await page.locator('.review-artist-choice').count(),0);
      assert.equal(await page.locator('body').getAttribute('data-review-theme'),'sp');
      assert.equal(songs[0].release_date,'2026-10-23');
      await page.evaluate(()=>{Q.songs=[];Q.total=0;renderReviewQueue();});
      assert.equal(await page.locator('body').getAttribute('data-review-theme'),'neutral');
      assert(await page.getByText('Nothing left here',{exact:true}).isVisible());
      await page.locator('#releaseModeBtn').click();
      assert.equal(await page.evaluate(()=>getComputedStyle(document.body,'::before').display),'none','scenery ends when leaving Review');
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: four saved-artist themes and fallback; staged choice safety; images, playback/seek/volume, copy icons, Style and lyrics scroll, 1920–320px layout, desktop buttons, list/empty states, workspace isolation. Screenshots: '+output);return;
    }
    if(process.env.IRIS_REVIEW_COPY_FIT_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.evaluate(()=>{
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>window.copiedReviewText=text}});
        Q.songs[0].style_description=('Fast technical alternative rock with flamenco rhythm, angular guitars, close lead vocal and changing energy. ').repeat(35);
        renderReviewQueue();
        document.querySelector('.i-rv-style-panel').open=true;
      });
      for(const [width,height] of [[1920,1080],[1440,900],[1280,800],[960,800],[680,900],[400,850]]){
        await page.setViewportSize({width,height});
        const result=await page.evaluate(()=>{
          const actions=[...document.querySelectorAll('.i-rv-actions button')].map(e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom};});
          const style=document.querySelector('.i-rv-style-content');
          return {actions,styleHeight:style.clientHeight,styleScroll:style.scrollHeight,overflow:document.documentElement.scrollWidth>innerWidth};
        });
        if(width>1000)assert(result.actions.every(r=>r.top>=0&&r.bottom<=height+1),'decision buttons stay in viewport '+width+'x'+height);
        else {await page.locator('.i-rv-actions').scrollIntoViewIfNeeded();assert(await page.locator('.i-rv-actions').isVisible(),'mobile actions reachable');}
        assert(result.styleScroll>result.styleHeight,'long style scrolls internally');assert(!result.overflow);
        await fit('.i-rv-title-row',width);await fit('.i-rv-body-grid',width);
        if(width===1920||width===400)await shot('review-copy-fit-'+width);
      }
      await page.setViewportSize({width:1440,height:1000});
      for(const [label,field] of [['Copy title','title'],['Copy style','style']]){
        const button=page.getByRole('button',{name:label,exact:true});
        assert.equal(await button.innerText(),'','icon-only '+label);
        await button.click();
        assert.equal(await page.evaluate(()=>window.copiedReviewText),await page.evaluate(field=>field==='title'?Q.songs[0].title.trim():cleanStyle(Q.songs[0].style_description),field));
      }
      const style=page.locator('.i-rv-style-content');await style.focus();await page.keyboard.press('End');
      await page.waitForFunction(()=>document.querySelector('.i-rv-style-content').scrollTop>0);
      await page.locator('.i-rv-lyrics .i-lyrics-copy').click();
      assert.equal(await page.evaluate(()=>window.copiedReviewText),await page.evaluate(()=>distroKidLyrics(Q.songs[0].lyrics)));
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: expanded Style scrolls internally; desktop decision buttons stay visible, mobile actions reachable; title/style/lyrics copy correct text. Screenshots: '+output);return;
    }
    if(process.env.IRIS_REVIEW_SIDE_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.evaluate(()=>{latestReviewStats.reviewed_all_time={top_tier:172,keep:619,maybe:44,archive:536,total:1371};latestReviewStats.reviewed_today={total:18,top_tier:4,keep:6,archive:8};renderReviewQueue();});
      assert.equal(await page.getByText('File & source',{exact:true}).count(),0,'File & source box removed');
      assert.equal(await page.locator('#reviewStatsCard').count(),1);
      for(const width of [1920,1440,1280,1100,960,680,400]){
        await page.setViewportSize({width,height:1000});
        for(const selector of ['.i-rv-page','.i-rv-workspace','.i-rv','.i-rv-body-grid','.i-rv-lyrics-content','.i-rv-side','#reviewStatsCard'])await fit(selector,width);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page fits '+width);
        const rects=await page.evaluate(()=>Object.fromEntries(['.i-rv','.i-rv-side','.i-rv-page'].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,{left:r.left,right:r.right,top:r.top,width:r.width}];})));
        assert.equal(await page.locator('.i-rv-workspace > .i-rv-side').count(),0,'no external right sidebar');
        const song=await page.locator('.i-rv-song').boundingBox(),side=await page.locator('.i-rv-side').boundingBox(),player=await page.locator('.i-rv-player').boundingBox();
        assert(side.y+side.height<=player.y,'controls and totals above playback');
        if(width>=1100)assert(side.x>=song.x+song.width,'controls beside song title at '+width);
        if(width>=1280){
          assert(await page.locator('.i-rv-left .i-rv-primary-tabs').isVisible(),'tabs in left navigation');
          assert(await page.locator('.i-rv-header .i-rv-side .i-rv-queue-line').isVisible(),'count and filters in header panel');
          const card=await page.locator('.i-rv-workspace > .i-rv').boundingBox();
          assert(Math.abs(card.y+card.height-1000)<2,'song card reaches viewport bottom');
          const layout=await page.locator('.i-rv-card-layout').boundingBox();
          assert(layout.x+layout.width<=song.x+song.width+1&&layout.y>=song.y&&layout.y<song.y+5,'layout toggle at top right of title area');
        }
        if(width===1920)assert(rects['.i-rv-page'].width>=1500,'review uses more of the wide viewport');
        if(width===1440||width===400)await shot('review-totals-right-'+width);
      }
      await page.setViewportSize({width:1440,height:1000});
      await page.locator('.i-rv-card-layout').getByRole('button',{name:'List',exact:true}).click();
      await page.waitForSelector('.i-rv-rows');
      await page.getByRole('group',{name:'Review layout',exact:true}).getByRole('button',{name:'Lyrics',exact:true}).click();
      await page.waitForSelector('.i-rv-card-layout');
      await page.locator('#reviewStatsCard .i-rv-stat.keep').click();await page.waitForFunction(()=>!Q.loading&&Q.scope==='keeps');
      await page.locator('.i-rv-more-sets').getByRole('tab',{name:/^Needs review/}).click();await page.waitForFunction(()=>!Q.loading&&Q.songs[0]?.id===3);
      assert.equal(await page.locator('#reviewStatsCard').count(),1,'Needs review has one visible totals card');
      assert(await page.locator('#reviewStatsCard').isVisible());
      await page.getByText('More details',{exact:true}).scrollIntoViewIfNeeded();
      assert(await page.getByText('More details',{exact:true}).isVisible(),'Needs review context retained');
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: controls/totals beside title and above playback; layout toggle in title top right; responsive through 400px; totals navigation and Needs review context intact. Screenshots: '+output);return;
    }
    if(process.env.IRIS_NEARBY_DENSITY_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.evaluate(()=>{
        const artists=['Stillwater Pace','Protest V','Amias Voss','Neutral'];
        Q.recentDecisions=Array.from({length:80},(_,i)=>({id:1000+i,title:`Recent song ${i+1}`,assigned_artist:artists[i%4],review_status:'active'}));
        const current=Q.songs.find(song=>song.id===4);
        Q.songs=[current,...Array.from({length:100},(_,i)=>({id:2000+i,title:`Upcoming song ${i+1}`,assigned_artist:artists[i%4],review_status:'unreviewed'}))];
        renderReviewQueue();
      });
      for(const [width,height] of [[2560,1400],[1440,1000],[1100,720],[960,1000],[680,1000],[400,1000]]){
        await page.setViewportSize({width,height});
        await page.evaluate(()=>fitReviewSongCard());
        const metrics=await page.locator('.i-rv-nearby-scroll').evaluate(scroll=>{
          const viewport=scroll.getBoundingClientRect(),current=scroll.querySelector('.current').getBoundingClientRect();
          const rows=[...scroll.querySelectorAll('.i-rv-nearby-song')];
          const visible=rows.filter(row=>{const r=row.getBoundingClientRect();return r.top>=viewport.top&&r.bottom<=viewport.bottom;});
          return {height:viewport.height,scrollable:scroll.scrollHeight>scroll.clientHeight,count:rows.length,
            rowHeight:rows[0].getBoundingClientRect().height,visible:visible.length,
            above:visible.filter(row=>row.getBoundingClientRect().bottom<=current.top).length,
            below:visible.filter(row=>row.getBoundingClientRect().top>=current.bottom).length,
            currentVisible:current.top>=viewport.top&&current.bottom<=viewport.bottom,
            colors:[...new Set(rows.slice(0,4).map(row=>getComputedStyle(row).borderLeftColor))]};
        });
        assert.equal(metrics.count,181,'all history and loaded queue rows are available');
        assert(metrics.scrollable);assert(metrics.rowHeight<=40,'thin rows');
        assert.equal(metrics.above,3,'three recent decisions visible at '+width);
        assert(metrics.below>=3,'remaining space shows upcoming songs at '+width);
        assert(metrics.currentVisible,'current song stays visible');assert.equal(metrics.colors.length,4,'artist colors differ');
        if(width>1000){
          const sidebar=await page.locator('.i-rv-left').boundingBox();
          assert(Math.abs(sidebar.y+sidebar.height-height)<2,'sidebar reaches viewport bottom at '+width);
          const scroll=await page.locator('.i-rv-nearby-scroll').boundingBox();
          assert(Math.abs(scroll.y+scroll.height-(height-13))<2,'list fills sidebar to its bottom padding');
        }
        await fit('.i-rv-nearby',width);
        if(width===1440||width===2560)await shot('nearby-full-height-'+width);
      }
      const scroll=page.locator('.i-rv-nearby-scroll');
      await scroll.evaluate(e=>e.scrollTop=0);await scroll.hover({position:{x:12,y:20}});await page.mouse.wheel(0,400);
      await page.waitForFunction(()=>document.querySelector('.i-rv-nearby-scroll').scrollTop>0);
      const before=await scroll.evaluate(e=>e.scrollTop);await page.evaluate(()=>renderReviewQueue());
      assert.equal(await scroll.evaluate(e=>e.scrollTop),before,'redraw preserves manual browsing');
      await scroll.focus();await page.keyboard.press('End');
      await page.waitForFunction(()=>{const e=document.querySelector('.i-rv-nearby-scroll');return e.scrollTop>e.scrollHeight-e.clientHeight-5;});
      await page.evaluate(()=>{Q.songs=[Q.songs[1],...Q.songs.filter((_,i)=>i!==1)];renderReviewQueue();});
      assert(await scroll.locator('.current').isVisible(),'new current scrolls into view');
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: full-height desktop sidebar; 181 accessible rows; three recent decisions then current and upcoming songs at 2560/1440/1100/960/680/400px; mouse/keyboard scrolling; manual position preserved; new current revealed. Screenshots: '+output);return;
    }
    if(process.env.IRIS_NEARBY_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.evaluate(()=>reviewCurrent('active'));
      assert.equal(await page.evaluate(()=>Q.songs[0].id),4);
      assert(await page.locator('.i-rv-nearby-recent button').isVisible());
      const remaining=await page.evaluate(()=>Q.total);
      await page.locator('.i-rv-nearby-recent button').click();await ready();
      assert.equal(await page.evaluate(()=>Q.songs[0].id),2);
      assert.equal(await page.evaluate(()=>Q.songs[0].review_status),'active','clicking preserves decision');
      assert.equal(writes.length,1,'history navigation does not mutate');
      await page.evaluate(()=>reviewCurrent('hold'));
      assert.equal(await page.evaluate(()=>Q.songs[0].id),4);
      assert.equal(await page.evaluate(()=>Q.total),remaining,'re-deciding does not consume a pending song');
      await page.evaluate(()=>{Q.artist='Stillwater Pace';Q.view='list';});
      await page.evaluate(()=>undoLastReviewDecision());
      assert.equal(await page.evaluate(()=>Q.songs[0].id),2,'undo opens exact song outside artist filter');
      assert.equal(await page.evaluate(()=>Q.view),'lyrics');
      assert(await page.locator('.i-rv-song .i-review-undone-decision').isVisible());
      await page.evaluate(async()=>{await api('/api/songs/6',{method:'PATCH',body:JSON.stringify({is_archived:1})});await revisitReviewSong(6);});
      assert(await page.getByRole('button',{name:'Restore song',exact:true}).isVisible(),'archived history offers restore');
      await page.getByRole('button',{name:'Restore song',exact:true}).click();
      await page.waitForFunction(()=>!reviewArchivePending);
      assert.equal(await page.evaluate(()=>Q.songs[0].id),6,'restore keeps revisited song open for a new decision');
      assert(await page.locator('.i-rv-act.hold').isVisible());
      for(const width of [1440,1280,960,680,400]){
        await page.setViewportSize({width,height:1000});
        await fit('.i-rv-workspace',width);await fit('.i-rv-nearby',width);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page fits '+width);
        if(width===1440||width===400)await shot('nearby-'+width);
      }
      await page.evaluate(async()=>{
        await api('/api/songs/2',{method:'PATCH',body:JSON.stringify({audio_file_present:0,audio_link_blocked:1})});
        await revisitReviewSong(2);
      });
      assert.equal(await page.evaluate(()=>Q.songs[0].id),6,'retired duplicate in stale history cannot reopen');
      await page.evaluate(()=>loadReviewQueue({preferredSongId:2}));
      assert.notEqual(await page.evaluate(()=>Q.songs[0]?.id),2,'retired preferred ID cannot reenter queue');
      await page.evaluate(()=>{Q.songs=[];renderReviewQueue();});
      assert(await page.locator('.i-rv-nearby-recent button').count()>0,'history stays accessible on empty queue');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: exact-song undo across filters/list mode, clickable history, preserved decisions and queue count, archive restore entry, empty queue history, responsive 1440/1280/960/680/400px. Screenshots: '+output);return;
    }
    if(process.env.IRIS_FILE_RELEASE_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      const checks=await page.evaluate(async()=>{
        const events=[];
        api=async(path,options)=>{
          if(options?.method){events.push({path,stopped:playerSongId===null,src:audioEl.getAttribute('src')});return {};}
          return {};
        };
        const start=()=>{playerSongId=2;audioEl.src='/api/audio/2';audioEl.load();};
        for(const operation of [()=>setReviewStatus(2,'active'),()=>setReviewStatus(2,'hold'),
          ()=>patchSong(2,{is_standout:1}),()=>archiveSongs([2],'Not for active catalog'),()=>restoreSongs([2])]){
          start();await operation();
        }
        Q.songs[0].audio_file_path='X:/Shared.wav';
        Q.songs.push({id:999,audio_file_path:'X:/Shared.wav'});
        start();await setReviewStatus(999,'active');
        start();await setReviewStatus(12345,'active');
        stopPlayer();
        return events;
      });
      assert.equal(checks.length,7);
      assert(checks.slice(0,6).every(e=>e.stopped&&e.src===null),'moving this recording releases the media source before the request');
      assert(!checks[6].stopped&&checks[6].src,'unrelated decisions do not stop playback');
      assert.deepEqual(errors,[]);
      console.log('PASS: Keep/Revisit/Fire/Trash/restore release their current or shared audio before mutation; unrelated playback continues.');return;
    }
    if(process.env.IRIS_UNDO_REMINDER_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.evaluate(()=>{
        const originalApi=api;
        api=async(path,opts)=>path==='/api/review/undo'
          ? (opts?.method==='POST' ? {undone:true,primary_song_id:2,next:{available:false},label:'old label'} : {available:false})
          : originalApi(path,opts);
      });
      for(const [action,label] of [['keep','Keep'],['maybe','Revisit'],['standout_on','Fire'],['archive','Trash']]){
        await page.evaluate(async action=>{Q.undo={available:true,action_id:901,action};await undoLastReviewDecision();},action);
        assert.match((await page.locator('.i-rv-song .i-review-undone-decision').innerText()).replace(/\s+/g,' '),new RegExp(`Previous decision: ${label}.*undone`));
        await page.evaluate(()=>renderReviewQueue());
        assert(await page.locator('.i-review-undone-decision').isVisible(),'reminder survives redraw');
      }
      await page.evaluate(()=>{Q.undo={available:true,action_id:902};renderReviewQueue();});
      assert.equal(await page.locator('.i-review-undone-decision').count(),0,'a subsequent decision hides the old reminder');
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
      console.log('PASS: Undo shows the reversed Keep/Revisit/Fire/Trash decision on its song; reminder survives redraw and clears after a new decision.');return;
    }
    if(process.env.IRIS_LYRIC_COPY_ONLY==='1'){
      await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedLyrics=text;}}}));
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.locator('.i-rv-lyrics .i-lyrics-copy').click();
      await page.waitForFunction(()=>window.copiedLyrics);
      assert.equal(await page.evaluate(()=>window.copiedLyrics),await page.evaluate(()=>distroKidLyrics(Q.songs[0].lyrics)));
      await page.getByRole('tab',{name:/^All songs/}).click();await page.waitForSelector('.i-lib-row');
      await page.locator('.i-lib-row[data-id="1"]').click();await page.waitForSelector('#lyricsEl');
      await page.locator('.i-lib-panel[aria-label="Lyrics"] .i-lyrics-copy').click();
      assert.equal(await page.evaluate(()=>window.copiedLyrics),await page.evaluate(()=>distroKidLyrics(_copyCache.lyrics)));
      await page.getByRole('button',{name:'Original',exact:true}).click();
      await page.locator('.i-lib-panel[aria-label="Lyrics"] .i-lyrics-copy').click();
      assert.equal(await page.evaluate(()=>window.copiedLyrics),await page.evaluate(()=>stripKnownContamination(_copyCache.lyrics)));
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
      console.log('PASS: floating copy in Review and All Songs copies displayed lyrics, including Original view; no song writes.');return;
    }
    if(process.env.IRIS_METADATA_EDITOR_ONLY==='1'){
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.getByRole('tab',{name:/^All songs/}).click();await page.waitForSelector('.i-lib-row');
      await page.locator('.i-lib-row[data-id="1"]').click();await page.waitForSelector('.i-lib-d-title');
      await page.locator('.i-lib-d-actions').getByRole('button',{name:'Edit metadata',exact:true}).click();
      await page.locator('#ef-title').fill('A Distinct Fixture Title');
      await page.locator('#ef-lyrics').fill('[Verse]\nSaved metadata lyrics');
      await page.getByRole('button',{name:'Save changes',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.i-lib-d-title')?.textContent==='A Distinct Fixture Title');
      assert.equal(songs[0].title,'A Distinct Fixture Title');
      assert.equal(songs[0].lyrics,'[Verse]\nSaved metadata lyrics');
      assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/songs/1');
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      await page.locator('.i-rv-more > summary').click();
      await page.locator('.i-rv-more').getByRole('button',{name:'Edit metadata',exact:true}).click();
      await page.waitForSelector('#ef-title');
      assert.equal(await page.locator('#ef-title').inputValue(),'A Line in the Static','Review opens the editor for its current recording');
      assert.equal(writes.length,1,'opening metadata never edits a different recording');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: desktop metadata edit from All Songs and Review; saved title/lyrics persist on the selected fixture record. No device or live-library writes.');return;
    }
    if(process.env.IRIS_COUNTS_ONLY==='1'){
      assert.match(await page.locator('#totalLabel').innerText(),/^6 library songs/,'masthead counts all songs, not the root folder');
      assert.equal(await page.locator('#cnt-unreviewed').innerText(),'2','queue button uses actual queue count');
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      const badge=page.locator('.i-rv-primary-tabs button').first().locator('span');
      assert.equal(await badge.innerText(),'2','queue tab uses queue total, not older eligibility count');
      assert.equal(await page.locator('.i-rv-queue-line h2').innerText(),'2 songs to review');
      await page.locator('.i-rv-artists button').filter({hasText:'PV'}).click();await ready();
      assert.equal(await badge.innerText(),'1','badge follows artist-filtered queue');
      assert.equal(await page.locator('.i-rv-queue-line h2').innerText(),'1 song to review');
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: full-library masthead count; queue badges and heading match actual and artist-filtered queues despite conflicting legacy statistics. Fixture data only.');return;
    }
    if(process.env.IRIS_REVIEW_ARTIST_ONLY==='1'){
      await page.evaluate(()=>openReviewQueue());await page.waitForSelector('.i-rv-song');
      assert.equal(await page.locator('.review-artist-choice').count(),4);
      assert.equal(await page.locator('#reviewArtistConfirm').isChecked(),false);
      for(const selector of ['.i-rv-act.keep','.i-rv-act.hold','.i-rv-act.archive','.standout-toggle-review']) assert(await page.locator(selector).isEnabled(),'judgment available without artist confirmation: '+selector);
      for(const width of [1440,680,400]){await page.setViewportSize({width,height:1000});await fit('.i-rv-artist',width);await shot('review-artists-'+width);}
      await page.setViewportSize({width:1440,height:1000});
      await page.locator('.review-artist-choice[data-artist="Stillwater Pace"]').click();
      assert.equal(await page.locator('#reviewArtistConfirm').isChecked(),false);assert.deepEqual(writes,[],'choosing an artist only stages it');
      await page.evaluate(()=>renderReviewQueue());
      assert.equal(await page.locator('.review-artist-choice[data-artist="Stillwater Pace"]').getAttribute('aria-pressed'),'true','staged choice survives player or queue rerenders');
      await page.locator('#reviewArtistConfirm').check();await page.waitForFunction(()=>!reviewArtistPending&&Q.songs[0].assigned_artist==='Stillwater Pace');
      assert(await page.locator('#reviewArtistConfirm').isChecked(),'successful confirmation checks the box');
      await page.locator('.review-artist-choice[data-artist="Amias Voss"]').click();
      assert.equal(await page.locator('#reviewArtistConfirm').isChecked(),false,'a new artist choice clears confirmation');
      await page.locator('.i-rv-act.keep').click();await page.waitForFunction(()=>!reviewDecisionPending&&Q.songs[0]?.id!==2);
      assert.equal(songs.find(s=>s.id===2).assigned_artist,'Stillwater Pace','judgment does not save an unconfirmed artist choice');
      assert(writes.some(w=>w.url==='/api/songs/2/review'&&w.body.review_status==='active'),'Keep works without reconfirming the artist');
      assert.equal(writes.filter(w=>w.url.endsWith('/review_artist')).length,1,'only the checked artist choice is saved');
      assert(await page.locator('.standout-toggle-review').isEnabled());
      await page.locator('.standout-toggle-review').click();await page.waitForFunction(()=>!reviewArchivePending&&!standoutPending.size);
      assert(writes.some(w=>w.url==='/api/songs/4'&&w.body.is_standout===1),'Fire works without artist confirmation');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS: colored artist choices, checkbox save/reset, independent Keep and Fire, unconfirmed artist not saved by judgment, 1440/680/400px. Fixture data only.');return;
    }
    if(process.env.IRIS_REVIEW_LYRICS_ONLY==='1'){
      await page.evaluate(()=>openReviewQueue());await page.waitForSelector('.i-rv-song');
      assert.equal(await page.evaluate(()=>Q.songs[0].id),2);
      for(const width of [1920,1440,680,400]){
        await page.setViewportSize({width,height:1000});await checkReviewLyrics();await fit('.i-rv-lyrics-content',width);await shot('review-lyrics-'+width);
        const panels=await page.evaluate(()=>Object.fromEntries(['.i-rv-style-panel','.i-rv-lyrics'].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,{width:r.width,height:r.height}];})));
        assert(panels['.i-rv-lyrics'].height>=200&&panels['.i-rv-lyrics'].height<1000,'bounded lyric panel at '+width);
        assert(panels['.i-rv-style-panel'].height<50,'Style is a compact collapsed strip');
      }
      assert.equal(await page.evaluate(()=>Q.songs[0].lyrics),songs.find(s=>s.id===2).lyrics,'original lyrics remain intact');
      assert.deepEqual(writes,[],'lyrics display does not write song data');assert.deepEqual(errors,[],'no browser errors');assert.deepEqual(unexpected,[],'isolated fixture routes only');
      console.log('PASS: full-width lyrics and collapsed Style; formatting and mouse/keyboard scrolling at 1920/1440/680/400px; original lyrics unchanged. Fixture data only.');return;
    }
    await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song, .i-lib-row');if(await page.locator('.i-rv-song').isVisible())await page.getByRole('tab',{name:/^All songs/}).click();await page.waitForSelector('.i-lib-row');
    await page.locator('.i-lib-row[data-id="1"]').click();await page.waitForFunction(()=>S.selectedId===1&&document.querySelector('.i-lib-d-title'));
    assert((await page.locator('.i-lib-d-top .cover-thumb').boundingBox()).height>100,'inspector artwork has real dimensions');
    await page.evaluate(()=>closeDetail());
    await page.locator('.i-lib-row[data-id="1"] .lib-play').click();await page.waitForFunction(()=>playerSongId===1&&!audioEl.paused&&audioEl.duration>0);
    await page.waitForFunction(()=>S.selectedId===1&&document.getElementById('appRoot').classList.contains('detail-open')&&document.querySelector('.i-lib-d-title')?.textContent==='The Quiet Between');
    assert(await page.locator('#detailInner').isVisible(),'library playback opens the matching details');
    const playingRow=page.locator('.i-lib-row[data-id="1"]');
    await page.waitForFunction(()=>document.querySelector('.i-lib-row[data-id="1"]')?.classList.contains('now-playing'));
    assert.notEqual(await playingRow.evaluate(e=>getComputedStyle(e).backgroundColor),'rgba(0, 0, 0, 0)','playing row has a full background highlight');
    await page.locator('.i-lib-row[data-id="4"]').click();
    assert.equal(await page.locator('.i-lib-row.now-playing').getAttribute('data-id'),'1','browsing details does not move the playback highlight');
    await page.evaluate(()=>renderList());
    assert.equal(await page.locator('.i-lib-row.now-playing').getAttribute('data-id'),'1','highlight survives list redraw');
    for(const width of [1440,400]){
      await page.setViewportSize({width,height:950});
      await page.evaluate(()=>closeDetail());
      await page.locator('.i-lib-row[data-id="4"] .cover-thumb').click();
      await page.waitForFunction(()=>playerSongId===4&&S.selectedId===4&&document.querySelector('#detailInner')?.dataset.songSurfaceId==='4'&&document.getElementById('appRoot').classList.contains('detail-open'));
      assert.equal(await page.locator('.i-lib-row.now-playing').getAttribute('data-id'),'4','highlight follows artwork playback');
      assert(await page.locator('.i-lib-d-title').isVisible(),'artwork playback opens visible details at '+width);
      await page.evaluate(()=>{closeDetail();playNextLibrarySong();});
      await page.waitForFunction(()=>S.selectedId===playerSongId&&document.querySelector('#detailInner')?.dataset.songSurfaceId===String(playerSongId)&&document.getElementById('appRoot').classList.contains('detail-open'));
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>{const song=S.songs.find(s=>s.id===1);playAudio(song.id,song.title,song.assigned_artist,song);});
    await page.waitForFunction(()=>S.selectedId===1&&document.querySelector('#detailInner')?.dataset.songSurfaceId==='1'&&audioEl.duration>0);
    await page.evaluate(()=>{audioEl.pause();audioEl.currentTime=30;audioEl.volume=.32;window.fixtureAudio=audioEl;});
    await shot('pass4-library-1440');
    await page.locator('#headerSearchInput').fill('Quiet');await page.waitForFunction(()=>S.search==='Quiet'&&!S.loading&&S.songs.length===2);
    assert.equal(await page.locator('.i-lib-row').count(),2,'same-title recordings retain their rows');
    await page.locator('.i-lib-row[data-id="4"]').click();await page.waitForFunction(()=>S.selectedId===4);
    assert.match(await page.locator('.i-lib-d-meta').first().innerText(),/v5.5/);
    await page.locator('#libraryFilters .i-chip').getByText('SP',{exact:true}).click();await ready();
    await page.locator('.i-lib-select-field').filter({hasText:/^Version/}).locator('select').selectOption('v5.5');await ready();
    await page.waitForFunction(()=>S.songs.length===1);assert.equal(await page.locator('.i-lib-row').getAttribute('data-id'),'4');
    await page.locator('.i-lib-select-field').filter({hasText:'Sort'}).locator('select').selectOption('title_desc');await ready();
    const saved=await page.evaluate(()=>({search:S.search,artists:S.artists,versions:S.versions,sort:S.sort}));
    if(process.env.IRIS_ALL_SONGS_ONLY==='1'){
      assert.equal(songQueries.at(-1).folder,'all_songs');
      assert.equal(songQueries.at(-1).archive,'active');
      assert(!songQueries.some(p=>p.everywhere==='1'),'search retains scope and filters');
      assert.equal(songQueries.at(-1).search,'Quiet');
      assert.equal(songQueries.at(-1).artists,'Stillwater Pace');
      assert.equal(songQueries.at(-1).versions,'v5.5');
      const restoredScope=await page.evaluate(()=>{restoreLibraryFilters({folder:'library'});const migrated=S.folder;restoreLibraryFilters({search:'Quiet',artists:['Stillwater Pace'],versions:['v5.5'],sort:'title_desc',folder:'all_songs'});return migrated;});
      assert.equal(restoredScope,'all_songs','saved root-only view migrates to combined All Songs');
      assert.equal(await page.locator('#libraryPanel .i-eyebrow').innerText(),'ALL SONGS');
      assert.equal(await page.locator('#detailInner .i-lib-dec').count(),0,'review decision controls are absent from Library details');
      assert.equal(await page.locator('.detail-panel').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(13, 17, 19)');
      for(const width of [1440,960,680,400]){
        await page.setViewportSize({width,height:950});await fit('#libraryPanel',width);
        await page.locator('.i-lib-row').first().click();await page.waitForSelector('.i-lib-d-title');
        await fit('#detailInner',width);await shot('all-songs-detail-'+width);
        if(width<=780)await page.locator('#detailClose').click();else await page.evaluate(()=>closeDetail());await shot('all-songs-list-'+width);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no document overflow at '+width);
      }
      await page.setViewportSize({width:1440,height:950});
      await page.locator('#headerSearchInput').fill('No matching fixture song');
      await page.waitForSelector('.i-lib-none');assert.equal(await page.locator('#resultCount').innerText(),'0 results');
      paging=true;
      for(const width of [1440,400]){
        pages.length=0;await page.setViewportSize({width,height:650});
        await page.evaluate(async()=>{S.search='';S.artists=[];S.versions=[];S.sort='title';await loadSongs(1,false);});
        await page.evaluate(()=>{for(const id of ['libraryPanel','songList']){const e=document.getElementById(id);e.scrollTop=e.scrollHeight;}});
        await page.waitForFunction(()=>S.songs.length===6&&!S.loading);
        assert(pages.includes(2),'next page loads at '+width);assert(!pages.some(p=>p>2),'paging stops at total');
      }
      assert.deepEqual(writes,[],'All Songs checks do not modify records');
      assert.deepEqual(errors,[],'no browser errors');assert.deepEqual(unexpected,[],'isolated fixture routes only');
      console.log('PASS: All Songs search, artist/version filters, sorting, same-title selection, playback, status labels, neutral inspector, empty search, pagination and 1440/960/680/400px layouts. Fixture data only.');return;
    }
    await page.locator('#reviewQueueBtn').click();await page.waitForSelector('.i-rv-song');
    assert.equal(await page.evaluate(()=>Q.songs[0].id),2);
    await checkReviewLyrics();
    await page.locator('#reviewPlayerPlay').click();await page.waitForFunction(()=>playerSongId===2&&!audioEl.paused);
    await page.evaluate(()=>{audioEl.pause();audioEl.currentTime=40;reviewSetVolume(.28);syncReviewPlayer();});
    await shot('pass4-review-1440');
    await page.locator('.i-rv-card-layout .i-seg button').filter({hasText:'List'}).click();await page.waitForSelector('.i-rv-row');
    await page.locator('.i-rv-row-main').filter({hasText:'The Quiet Between'}).click();await page.waitForSelector('.i-rv-song');
    assert.equal(await page.evaluate(()=>Q.songs[0].id),4,'browse selects correct recording');
    assert(await page.locator('.i-rv-act.keep').isEnabled(),'artist confirmation is optional for judgment');
    await page.locator('#reviewArtistConfirm').click();
    await page.locator('.i-rv-act.keep').click();await page.waitForFunction(()=>!reviewDecisionPending&&Q.songs[0]?.id!==4);
    assert(writes.some(w=>w.url==='/api/songs/4/review'&&w.body.review_status==='active'),'Keep targets selected queue song');
    await page.locator('.i-rv-more-sets > summary').click();
    await page.locator('.i-rv-scopes button').filter({hasText:'Needs review'}).click();await page.waitForFunction(()=>!Q.loading&&Q.songs[0]?.id===3);
    await shot('pass4-needs-review-1440');
    assert.equal(await page.locator('.i-rv-act.skip').count(),1);
    await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song, .i-lib-row');if(await page.locator('.i-rv-song').isVisible())await page.getByRole('tab',{name:/^All songs/}).click();await ready();
    assert.deepEqual(await page.evaluate(()=>({search:S.search,artists:S.artists,versions:S.versions,sort:S.sort})),saved,'Review preserves Library filters and sort');
    assert(await page.evaluate(()=>audioEl===window.fixtureAudio),'all screens retain one audio element');
    await page.locator('#releaseModeBtn').click();
    await page.evaluate(()=>{R.status='Scheduled';renderReleaseBoard();document.querySelector('#releasePanel [data-song-surface-id="1"] .title').focus();openSongSheet(1);});
    await page.waitForSelector('#songSheet');
    await page.locator('.i-ss-play').click();await page.waitForFunction(()=>playerSongId===1&&!audioEl.paused&&audioEl.duration>0);
    await page.evaluate(()=>{audioEl.pause();audioEl.currentTime=30;updateSongSheetPlayback();});
    await page.locator('[data-song-sheet-fine-toggle]').click();
    const windowBefore=await page.evaluate(()=>({...SONG_SHEET.fineWindow}));
    await page.locator('[data-song-sheet-fine-progress]').fill('60');
    assert.deepEqual(await page.evaluate(()=>SONG_SHEET.fineWindow),windowBefore,'fine window remains fixed while seeking');
    assert(Math.abs(await page.evaluate(()=>audioEl.currentTime)-31)<.15,JSON.stringify(await page.evaluate(()=>({time:audioEl.currentTime,window:SONG_SHEET.fineWindow,duration:audioEl.duration}))));
    await page.getByRole('button',{name:'+0.1s',exact:true}).click();assert(Math.abs(await page.evaluate(()=>audioEl.currentTime)-31.1)<.15);
    await page.locator('[data-song-sheet-volume]').fill('0.44');assert.equal(await page.evaluate(()=>audioEl.volume),.44);
    await shot('pass4-song-sheet-1440');
    await page.getByRole('button',{name:'Edit lyrics',exact:true}).click();await page.locator('#songSheetLyricsEditor').fill('[Verse]\nSaved fixture lyrics');
    await page.getByRole('button',{name:'Save lyrics',exact:true}).click();await page.waitForFunction(()=>!SONG_SHEET.lyricsSaving&&SONG_SHEET.lyricsDraft===null);
    assert.equal(songs[0].lyrics,'[Verse]\nSaved fixture lyrics');
    await page.getByRole('button',{name:'Edit lyrics',exact:true}).click();await page.locator('#songSheetLyricsEditor').fill('Discarded draft');
    await page.keyboard.press('Escape');assert.equal(await page.locator('#songSheet').count(),1,'dismissed discard confirmation retains lyric draft');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();await page.keyboard.press('Escape');
    assert(await page.evaluate(()=>document.activeElement.matches('#releasePanel [data-song-surface-id="1"] .title')),'sheet returns focus to the recording after lyric save rerenders its opener');
    for(const width of [1280,960,680,400]){
      await page.setViewportSize({width,height:950});await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song, .i-lib-row');if(await page.locator('.i-rv-song').isVisible())await page.getByRole('tab',{name:/^All songs/}).click();await ready();
      await fit('#libraryPanel',width);await page.locator('.i-lib-row').first().click();await page.waitForSelector('.i-lib-d-title');await fit('#detailInner',width);
      await shot('pass4-library-'+width);
      if(width<=780){await page.locator('#detailClose').click();assert(await page.evaluate(()=>document.activeElement.matches('.i-lib-row')),'narrow inspector returns focus');}
      await page.evaluate(()=>{Q.scope='needs_review';openReviewQueue();});await page.waitForSelector('.i-rv-song');await fit('#reviewPanel',width);await shot('pass4-review-'+width);
      await page.locator('#releaseModeBtn').click();await page.evaluate(()=>openSongSheet(1));await page.waitForSelector('#songSheet');await fit('.i-song-sheet',width);await shot('pass4-song-sheet-'+width);await page.keyboard.press('Escape');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no document overflow at '+width);
    }
    await page.emulateMedia({reducedMotion:'reduce'});await page.evaluate(()=>{Q.scope='unreviewed';openReviewQueue();});await page.waitForSelector('.i-rv-song');
    assert.equal(await page.locator('.review-wave i').first().evaluate(e=>getComputedStyle(e).animationName),'none');
    paging=true;
    for(const width of [1440,400]){
      pages.length=0;await page.setViewportSize({width,height:650});await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song, .i-lib-row');if(await page.locator('.i-rv-song').isVisible())await page.getByRole('tab',{name:/^All songs/}).click();await ready();
      await page.evaluate(async()=>{S.search='';S.artists=[];S.versions=[];S.sort='title';await loadSongs(1,false);});
      await page.evaluate(()=>{for(const id of ['libraryPanel','songList']){const el=document.getElementById(id);el.scrollTop=el.scrollHeight;}});
      await page.waitForFunction(()=>S.songs.length===6&&!S.loading,{},{timeout:5000}).catch(async()=>{throw Error(JSON.stringify({width,pages,state:await page.evaluate(()=>({count:S.songs.length,total:S.total,loading:S.loading,panels:['libraryPanel','songList','scrollSentinel'].map(id=>{const e=document.getElementById(id);return{id,rect:e.getBoundingClientRect().toJSON(),top:e.scrollTop,height:e.scrollHeight};})}))}));});
      assert(pages.includes(2),'scroll loads the next page at '+width);
      assert(!pages.some(p=>p>2),'pagination stops at the real total');
    }
    assert.deepEqual(errors,[],'no browser errors');assert.deepEqual(unexpected,[],'all requests remain inside explicit fixture');
    assert(writes.every(w=>['/api/songs/4/review','/api/songs/1'].includes(w.url)),'only intended fixture songs were changed');
    console.log('PASS: full-template Library filters/sorts and same-title selection, inspector artwork/focus, shared synthetic playback, Review browse/Keep/artist guard/Needs review, Library state retention, fixed-window fine seek/nudges/volume, lyric save/discard, sheet focus after rerender, desktop/narrow pagination, reduced motion, 1440/1280/960/680/400px layouts. Fixture data only.');
    console.log('Screenshots: '+output);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
