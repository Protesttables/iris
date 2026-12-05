/* Actual template/scripts, synthetic API records only. No live service, database,
   platform account or managed-library file is accessed. */
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),output=process.env.IRIS_BROWSER_OUTPUT||fs.mkdtempSync(path.join(require('os').tmpdir(),'iris-releases-'));
fs.mkdirSync(output,{recursive:true});
const today='2026-10-17',slots={'Stillwater Pace':1,'Protest V':1,'Amias Voss':0,Neutral:0};
const songs=[
 {id:1,title:'The Quiet Between',assigned_artist:'Stillwater Pace',release_date:'2026-10-16',clip_count:2},
 {id:2,title:'A Line in the Static',assigned_artist:'Protest V',release_date:'2026-10-16'},
 {id:3,title:'The Last Room',assigned_artist:'Neutral',release_date:'2026-10-09'},
 {id:4,title:'Where the River Bends',assigned_artist:'Stillwater Pace',release_date:'2026-10-23',clip_count:1,explicit:1},
 {id:5,title:'A Longer Song Title That Must Remain Readable in Its Release Group',assigned_artist:'Protest V',release_date:'2026-10-23'},
 {id:6,title:'A Tuesday Release',assigned_artist:'Unassigned',release_date:'2026-10-27'},
 {id:7,title:'Where the Light Goes',assigned_artist:'Amias Voss',release_date:'2026-10-23'},
 {id:8,title:'Before the Morning',assigned_artist:'Neutral'},
 {id:9,title:'Unassigned Recording',assigned_artist:'Unassigned'},
 {id:10,title:'After the Rain',assigned_artist:'Stillwater Pace',release_tracking_enabled:0},
 {id:11,title:'The Second Signal',assigned_artist:'Protest V',release_tracking_enabled:0},
].map(s=>({version:'v5',review_status:'active',is_standout:1,is_archived:0,is_favorite:0,is_uploaded:s.release_date?1:0,audio_file_present:1,release_tracking_enabled:1,
 clip_count:0,release_date:null,lyrics:'[Verse]\nThe lights stay on across the street\n\n[Chorus]\nLeave a little room for me',style_description:'Close vocal, textured piano, warm bass, restrained drums.',location:'library',...s}));
const state=s=>!s.release_date||!s.is_uploaded?'planned':s.release_date<=today?'out':'scheduled';
const board=()=>({today,songs:songs.filter(s=>s.release_tracking_enabled).map(s=>({...s,state:state(s)})),slots,ready:Object.fromEntries(Object.keys(slots).map(a=>[a,songs.filter(s=>!s.release_tracking_enabled&&s.assigned_artist===a)])),next_open:{'Stillwater Pace':'2026-10-30','Protest V':'2026-10-30'},runway:{first_friday:'2026-10-23',through:'2026-10-23',fridays:1}});
const sheetClips=[{id:101,song_id:1,name:'Chorus',videos:[
 {id:1011,name:'Released portrait',exists:true,filename:'portrait.mp4',duration:28,posts:{youtube:{state:'posted',posted_at:'2000-01-01T12:00'}}},
 {id:1012,name:'Future release',exists:true,filename:'future.mp4',duration:28,posts:{youtube:{state:'posted',posted_at:'2099-01-01T12:00'}}},
 {id:1013,name:'Unconfirmed past plan',exists:true,filename:'plan.mp4',duration:28,posts:{youtube:{state:'scheduled',scheduled_at:'2000-01-01T12:00'}}},
 ]},{id:102,song_id:1,name:'Verse without video',videos:[]},{id:103,song_id:2,name:'Other song',videos:[]}].map(c=>({title:'The Quiet Between',artist:'Stillwater Pace',code:'c'+c.id,start:0,end:28,length:28,in_library:true,folder_exists:true,audio:true,video:!!c.videos.length,posts:{},files:[],...c}));
const template=fs.readFileSync(path.join(root,'templates/index.html'),'utf8').replace(/\{\{ url_for\('static', filename='([^']+)'(?:,\s*[^)]*)?\) \}\}/g,'/static/$1');
(async()=>{
 const browser=await chromium.launch(require('./_browser.cjs')());
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],unexpected=[],writes=[];
  let failSave=false,failUpload=false,confirmRemove=false;
  let autoDateToday=today;
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>confirmRemove?d.accept():d.dismiss());
  await page.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin!=='http://iris.test'){unexpected.push(u.href);return route.abort();}
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:template});
   if(u.pathname.startsWith('/static/')){
    const file=path.resolve(root,'.'+u.pathname);
    if(!file.startsWith(path.join(root,'static')+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
    return route.fulfill({contentType:{'.css':'text/css','.js':'text/javascript','.ttf':'font/ttf','.png':'image/png','.webp':'image/webp'}[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
   }
   if(u.pathname==='/api/clips/attention')return route.fulfill({json:{overdue:0}});
   if(u.pathname.includes('/thumbnail'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#23485b"/></svg>'});
   if(u.pathname.includes('/video/')){
    const wav=Buffer.alloc(64044);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
    return route.fulfill({contentType:'audio/wav',body:wav});
   }
let data;
   if(req.method()!=='GET'){
    const body=req.postData()?req.postDataJSON():null,id=+u.pathname.split('/')[3],song=songs.find(s=>s.id===id);writes.push({url:u.pathname,method:req.method(),body});
    if(u.pathname==='/api/releases/auto-date'){
     if(failSave){failSave=false;return route.fulfill({status:503,json:{error:'Fixture auto-date failure'}});}
     const reserved=new Set(songs.filter(s=>s.release_tracking_enabled&&s.release_date).map(s=>s.assigned_artist+'|'+s.release_date)),cursors={},assignments=[];
     for(const sid of body.song_ids){
      const target=songs.find(s=>s.id===sid),artist=target.assigned_artist;
      let day=new Date((cursors[artist]||autoDateToday)+'T12:00:00');
      if(!cursors[artist]&&body.start_today)day.setDate(day.getDate()-1);
      do{day.setDate(day.getDate()+1);}while(![2,5].includes(day.getDay())||reserved.has(artist+'|'+day.toISOString().slice(0,10)));
      const release_date=day.toISOString().slice(0,10);target.release_date=release_date;cursors[artist]=release_date;reserved.add(artist+'|'+release_date);assignments.push({id:sid,release_date});
     }
     data={assignments,count:assignments.length};
    }
    else if(u.pathname==='/api/releases/reorder-planned'){
     const dates=body.map(item=>item.release_date).sort();
     const assignments=body.map(({id},i)=>({id,release_date:dates[i]}));
     for(const assignment of assignments) Object.assign(songs.find(s=>s.id===assignment.id),assignment);
     data={assignments};
    }
    else if(/^\/api\/songs\/\d+\/distrokid-upload$/.test(u.pathname)){
     if(failSave){failSave=false;return route.fulfill({status:503,json:{error:'Fixture upload confirmation failure'}});}
     Object.assign(song,{release_date:body.release_date,is_uploaded:1});data=song;
    }
    else if(u.pathname==='/api/releases/slots'){Object.assign(slots,body);data={ok:true};}
    else if(/^\/api\/songs\/\d+$/.test(u.pathname)&&req.method()==='PATCH'){
     if(failUpload){failUpload=false;return route.fulfill({status:503,json:{error:'Fixture upload-status failure'}});}
     Object.assign(song,body);data=song;
    }
    else if(/^\/api\/songs\/\d+\/release\/track$/.test(u.pathname)&&req.method()==='POST'){song.release_tracking_enabled=1;data={song};}
    else if(/^\/api\/songs\/\d+\/release$/.test(u.pathname)&&req.method()==='PATCH'){
     if(failSave){failSave=false;return route.fulfill({status:503,json:{error:'Fixture save failure'}});}
     song.release_tracking_enabled=1;song.release_date=body.release_date||null;data={song};
    }else if(/^\/api\/songs\/\d+\/release$/.test(u.pathname)&&req.method()==='DELETE'){
     if(failSave){failSave=false;return route.fulfill({status:503,json:{error:'Fixture removal failure'}});}
     song.release_tracking_enabled=0;data={ok:true};
    }
    else{unexpected.push(req.method()+' '+u.pathname);return route.fulfill({status:405,json:{error:'Unexpected fixture mutation'}});}
   }else if(u.pathname==='/api/releases/board')data=board();
   else if(u.pathname==='/api/clips')data={clips:process.env.IRIS_SONG_CLIPS_ONLY==='1'?sheetClips.filter(c=>!u.searchParams.has('song_id')||c.song_id===Number(u.searchParams.get('song_id'))):[],root:'fixture/clips',root_exists:true};
   else if(u.pathname==='/api/stats')data={folder_counts:{library:songs.length},release_tracked:songs.filter(s=>s.release_tracking_enabled).length,unreviewed:0,reviewed_today:{},reviewed_all_time:{},all_by_artist:[]};
   else if(u.pathname==='/api/startup_report')data={status:'none'};
   else if(u.pathname==='/api/phone_sync/status')data={state:'no_adb',trash_count:0};
   else if(u.pathname==='/api/phone/trash')data={songs:[]};
   else if(u.pathname==='/api/release_candidates')data={songs:songs.filter(s=>!s.release_tracking_enabled&&s.title.toLowerCase().includes((u.searchParams.get('search')||'').toLowerCase()))};
   else if(u.pathname==='/api/songs')data={songs,total:songs.length};
   else if(/^\/api\/songs\/\d+\/suno_candidates$/.test(u.pathname))data=[];
   else if(/^\/api\/songs\/\d+$/.test(u.pathname))data=songs.find(s=>s.id===+u.pathname.split('/').pop());
   else if(u.pathname==='/api/review/undo')data={available:false};
   else if(u.pathname==='/api/review_queue')data={songs:[],total:0};
   else if(u.pathname==='/api/studio/projects')data={projects:[]};
   else{unexpected.push(u.pathname);return route.fulfill({status:404,json:{error:'Unexpected fixture route'}});}
   return route.fulfill({json:data});
  });
  const shot=async name=>page.screenshot({path:path.join(output,name+'.png')});
  const tab=async status=>page.locator(`#releaseTabs [data-status="${status}"]`).click();
  const date=d=>page.locator(`#scheduleSheet .i-scal-day[data-date="${d}"]`);
  const mini=d=>page.locator(`#releaseMiniCal [data-date="${d}"]`);
  const fit=async(selector,width)=>assert(await page.locator(selector).evaluate(e=>e.scrollWidth<=e.clientWidth+1),selector+' fits '+width);
  await page.goto('http://iris.test');await page.waitForFunction(()=>R.board&&!document.getElementById('startupScreen'));
  if(process.env.IRIS_SONG_CLIPS_ONLY==='1'){
    await page.locator('#releaseBoard [data-song-surface-id="1"] .title').click();
    assert.equal(await page.locator('#songSheetClipsDropdown').evaluate(e=>e.open),false,'clips start behind a closed dropdown');
    await page.locator('#songSheetClipsDropdown > summary').click();
    await page.waitForSelector('#songSheetClips .i-ss-clip-card');
    assert.match(await page.locator('.i-ss-clip-total').innerText(),/3 video clips · 2 sound clips/);
    assert.equal(await page.locator('[data-clips-state="released"] .i-ss-clip-card').count(),1);
    assert.equal(await page.locator('[data-clips-state="unreleased"] .i-ss-clip-card').count(),2,'future confirmed and past unconfirmed plans remain unreleased');
    assert.match(await page.locator('[data-clips-state="released"]').innerText(),/Released portrait/);
    assert.equal(await page.locator('#songSheetClips').getByText('Other song',{exact:true}).count(),0);
    assert(await page.locator('.i-ss-sound-clips').getByText(/Verse without video/).isVisible());
    await page.screenshot({path:path.join(output,'song-clips-sections.png'),fullPage:true});
    await page.locator('[data-clips-state="unreleased"] .i-ss-clip-card').first().click();
    await page.waitForFunction(()=>{const v=document.getElementById('songSheetClipVideo');return v.readyState>=2&&!v.paused;});
    assert.match(await page.locator('#songSheetClipVideo').getAttribute('src'),/101\/video\/future.mp4/);
    assert.equal(await page.locator('#clipsPanel').count(),0,'inline playback never opens a different workspace');
    assert.equal(await page.locator('#songSheet').count(),1);
    await page.waitForFunction(()=>document.getElementById('songSheetClipVideo').currentTime>=.3);
    await page.locator('#songSheetClipVideo').evaluate(v=>{window.inlineClip=v;v.volume=.27;v.pause();window.inlineTime=v.currentTime;});
    await page.locator('#songSheetClipExpand').click();
    assert(await page.locator('#songSheetClipPlayer').evaluate(e=>e.classList.contains('expanded')));
    assert(await page.evaluate(()=>inlineClip===document.getElementById('songSheetClipVideo')&&inlineClip.volume===.27&&Math.abs(inlineClip.currentTime-inlineTime)<.1),'expand preserves media, position and volume');
    await page.screenshot({path:path.join(output,'song-clip-expanded.png')});
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#songSheetClipPlayer.expanded').count(),0);
    assert.equal(await page.locator('#songSheet').count(),1,'Escape returns from expansion to song details');
    await page.locator('#songSheet').getByRole('button',{name:'Edit lyrics',exact:true}).click();
    await page.locator('#songSheetLyricsEditor').fill('My unsaved lyric edit');
    assert(await page.evaluate(()=>inlineClip===document.getElementById('songSheetClipVideo')),'editing lyrics preserves inline player');
    await page.locator('[data-clips-state="released"] .i-ss-clip-card').first().click();
    assert.equal(await page.locator('#songSheetLyricsEditor').inputValue(),'My unsaved lyric edit','clip changes keep lyric draft');
    assert(await page.evaluate(()=>inlineClip.paused),'switching clips pauses old media');
    await page.setViewportSize({width:400,height:850});
    assert(await page.locator('#songSheet .i-sheet').evaluate(e=>e.scrollWidth<=e.clientWidth),'song clip sections fit narrow sheet');
    await page.locator('#songSheetClipExpand').click();
    assert(await page.locator('#songSheetClipPlayer').evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;}),'expanded video fits narrow viewport');
    await page.screenshot({path:path.join(output,'song-clip-expanded-400.png')});
    await page.keyboard.press('Escape');
    await page.locator('#songSheetClipsDropdown > summary').click();
    assert(await page.locator('#songSheetClipVideo').evaluate(v=>v.paused),'closing dropdown pauses playback');
    await page.locator('#songSheet').getByRole('button',{name:'Cancel',exact:true}).click();
    await page.evaluate(()=>{window.closedClip=document.getElementById('songSheetClipVideo');closeSongSheet();openSongSheet(2);});
    assert(await page.evaluate(()=>closedClip.paused),'closing song details stops clip playback');
    assert.equal(await page.locator('#songSheetClipsDropdown').evaluate(e=>e.open),false,'new song starts collapsed');
    await page.locator('#songSheetClipsDropdown > summary').click();
    await page.waitForFunction(()=>SONG_SHEET.clips!==null);
    assert.equal(await page.locator('.i-ss-clip-total').innerText(),'0 video clips · 1 sound clip');
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log('PASS: per-song clip sections, released/unreleased video counts, future/unconfirmed plans, sound-only clips, inline playback/expansion, collapsed dropdown, lyric draft preservation, cleanup, song isolation and narrow layout. Fixture data only.');
    console.log('Screenshots: '+output);return;
  }
  if(process.env.IRIS_RELEASE_CALENDAR_ONLY==='1'){
    await page.locator('#releaseCalendarBtn').click();
    const popup=page.locator('#releaseCalendarPopup');
    assert(await popup.isVisible());
    assert(await popup.evaluate(e=>{const r=e.getBoundingClientRect();return Math.abs(r.x+r.width/2-innerWidth/2)<2&&Math.abs(r.y+r.height/2-innerHeight/2)<2;}),'popup is centered');
    assert.equal(await popup.locator('.release-calendar-day').count(),42);
    const day=popup.locator('[data-date="2026-10-23"]');
    assert.equal(await day.locator('.release-calendar-song').count(),2,'all active songs share their release day, independent of selected tab');
    assert.match(await day.innerText(),/Where the River Bends/);
    assert.match(await day.innerText(),/A Longer Song Title/);
    assert.equal(await popup.getByText('Where the Light Goes',{exact:true}).count(),0,'on-hold artist follows existing release calendar rules');
    assert.equal(await popup.getByText('Before the Morning',{exact:true}).count(),0,'undated songs do not land on a calendar day');
    await popup.getByRole('button',{name:'Next month',exact:true}).click();
    assert.equal(await page.locator('#releaseCalendarMonth').innerText(),'November 2026');
    await popup.getByRole('button',{name:'Previous month',exact:true}).click();
    assert.equal(await page.locator('#releaseCalendarMonth').innerText(),'October 2026');
    await page.screenshot({path:path.join(output,'release-calendar-popup.png')});
    await page.setViewportSize({width:400,height:850});
    assert(await popup.evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;}),'popup fits narrow viewport');
    assert(await day.getByText('Where the River Bends',{exact:true}).isVisible());
    await page.screenshot({path:path.join(output,'release-calendar-popup-400.png')});
    await page.keyboard.press('Escape');
    assert.equal(await popup.count(),0);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'releaseCalendarBtn');
    assert.deepEqual(errors,[]);
    console.log('PASS: release calendar popup, same-day song names, all states, held/undated rules, month navigation, 400px layout, Escape and focus return. Fixture data only.');
    console.log('Screenshots: '+output);return;
  }
  if(process.env.IRIS_RELEASE_DATES_ONLY==='1'){
    await page.evaluate(t=>{localTodayString=()=>t;},today);
    await page.evaluate(()=>setMode('release'));await tab('Unscheduled');
    const tile=page.locator('#releaseBoard [data-song-surface-id="8"]');
    await tile.locator('.release-upload-toggle').click();
    await page.waitForSelector('#releaseUploadDate');
    assert.equal(songs.find(s=>s.id===8).is_uploaded,0,'opening date prompt changes nothing');
    await page.locator('#releaseUploadDate').getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(songs.find(s=>s.id===8).release_date,null,'cancel keeps the date unset');
    assert.equal(writes.length,0,'cancel makes no mutations');
    await tile.locator('.release-upload-toggle').click();
    await page.setViewportSize({width:400,height:950});await fit('.release-upload-date-card',400);
    await page.locator('#releaseUploadDateInput').fill('2026-11-03');
    failSave=true;
    await page.locator('#releaseUploadDate').getByRole('button',{name:'Save date & mark uploaded',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#releaseUploadDate [role="alert"]').textContent.includes('failure'));
    assert.equal(songs.find(s=>s.id===8).is_uploaded,0,'failed confirmation leaves upload status unset');
    assert.equal(songs.find(s=>s.id===8).release_date,null,'failed confirmation leaves date unset');
    await page.locator('#releaseUploadDate').getByRole('button',{name:'Save date & mark uploaded',exact:true}).click();
    await page.waitForSelector('#releaseUploadDate',{state:'detached'});
    assert.equal(songs.find(s=>s.id===8).is_uploaded,1);
    assert.equal(songs.find(s=>s.id===8).release_date,'2026-11-03');
    assert.equal(await page.evaluate(()=>R.status),'Unscheduled','upload confirmation keeps Planned selected');
    assert.equal(await tile.count(),0,'dated uploaded song leaves Planned');
    await tab('Scheduled');assert.equal(await tile.count(),1,'confirmed song appears in Scheduled');
    await page.setViewportSize({width:1440,height:1000});
    Object.assign(songs.find(s=>s.id===8),{is_uploaded:0,release_date:null,assigned_artist:'Stillwater Pace'});
    Object.assign(songs.find(s=>s.id===9),{is_uploaded:0,release_date:null,assigned_artist:'Stillwater Pace'});
    songs.push({...songs.find(s=>s.id===8),id:12,title:'Saved for later',release_saved_for_later:1},
               {...songs.find(s=>s.id===8),id:13,title:'Existing planned date',release_date:'2026-10-20'});
    await page.evaluate(()=>loadReleases());await tab('Unscheduled');
    await page.locator('#releasePlannedRandomize').click();
    const order=await page.locator('#drop-planned [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId));
    failSave=true;await page.locator('#releasePlannedAutoDate').click();
    await page.waitForFunction(()=>!R.autoDating);
    assert(order.every(id=>!songs.find(s=>s.id===id).release_date),'failed auto-date preserves every unset date');
    await page.locator('#releasePlannedAutoDate').click();
    await page.waitForFunction(()=>!R.autoDating&&!document.getElementById('drop-planned'));
    const batch=writes.filter(w=>w.url==='/api/releases/auto-date').at(-1);
    assert.deepEqual(batch.body.song_ids,order,'bulk request follows the randomized DOM order');
    assert.deepEqual(order.map(id=>songs.find(s=>s.id===id).release_date),['2026-10-27','2026-10-30'],'existing same-artist Tuesday/Friday slots are skipped');
    assert(order.every(id=>songs.find(s=>s.id===id).is_uploaded===0),'auto-date does not mark songs uploaded');
    assert.equal(songs.find(s=>s.id===12).release_date,null,'Saved for later remains undated');
    assert.equal(songs.find(s=>s.id===13).release_date,'2026-10-20','existing planned date stays unchanged');
    assert.equal(await page.evaluate(()=>R.status),'Unscheduled','auto-date keeps Planned selected');
    const firstSlot=page.locator('#drop-2026-10-20');
    const lastSlot=page.locator('#drop-2026-10-30');
    await firstSlot.scrollIntoViewIfNeeded();
    const source=await firstSlot.locator('.i-release-group-head').boundingBox();
    const destination=await lastSlot.locator('.i-release-group-head').boundingBox();
    await page.mouse.move(source.x+source.width/2,source.y+source.height/2);
    await page.mouse.down();
    await page.mouse.move(destination.x+destination.width/2,destination.y+destination.height/2,{steps:12});
    await page.mouse.up();
    await page.waitForFunction(()=>!R.reorderingDates&&document.querySelector('#drop-2026-10-30 [data-song-surface-id="13"]'));
    assert.deepEqual(writes.find(w=>w.url==='/api/releases/reorder-planned').body.map(item=>item.id),[...order,13]);
    await page.evaluate(()=>loadReleases());
    assert.equal(await lastSlot.locator('[data-song-surface-id="13"]').count(),1,'dated drag persists across board reload');
    songs.find(s=>s.id===13).release_date='2026-10-20';
    await shot('auto-dated-planned');
    order.forEach(id=>songs.find(s=>s.id===id).release_date=null);
    await page.evaluate(()=>loadReleases());await page.locator('#releasePlannedAZ').click();
    const azOrder=await page.locator('#drop-planned [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId));
    await page.locator('#releasePlannedAutoDate').click();await page.waitForFunction(()=>!R.autoDating);
    assert.deepEqual(writes.filter(w=>w.url==='/api/releases/auto-date').at(-1).body.song_ids,azOrder,'A–Z uses the displayed order too');
    assert.deepEqual(azOrder.map(id=>songs.find(s=>s.id===id).release_date),['2026-10-27','2026-10-30']);
    azOrder.forEach(id=>songs.find(s=>s.id===id).release_date=null);
    await page.evaluate(()=>loadReleases());
    const first=page.locator(`#drop-planned [data-song-surface-id="${azOrder[0]}"]`),last=page.locator(`#drop-planned [data-song-surface-id="${azOrder[1]}"]`);
    const firstBox=await first.boundingBox(),lastBox=await last.boundingBox();
    await page.mouse.move(firstBox.x+5,firstBox.y+5);await page.mouse.down();
    await page.mouse.move(firstBox.x+16,firstBox.y+5,{steps:3});
    await page.mouse.move(lastBox.x+lastBox.width-8,lastBox.y+lastBox.height*.55,{steps:12});await page.mouse.up();
    const manualOrder=await page.locator('#drop-planned [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId));
    assert.deepEqual(manualOrder,[...azOrder].reverse(),'mouse drag sets a custom order before auto-dating');
    await page.locator('#releasePlannedAutoDate').click();await page.waitForFunction(()=>!R.autoDating);
    assert.deepEqual(writes.filter(w=>w.url==='/api/releases/auto-date').at(-1).body.song_ids,manualOrder,'Auto-date submits the manually arranged screen order');
    assert.deepEqual(manualOrder.map(id=>songs.find(s=>s.id===id).release_date),['2026-10-27','2026-10-30']);
    autoDateToday='2026-10-27';
    await page.evaluate(()=>{localTodayString=()=> '2026-10-27';});
    for(const includeToday of [true,false]){
      manualOrder.forEach(id=>songs.find(s=>s.id===id).release_date=null);
      await page.evaluate(()=>loadReleases());
      const writesBeforePrompt=writes.length;
      await page.locator('#releasePlannedAutoDate').click();
      await page.waitForSelector('#releaseAutoDateStart');
      await page.setViewportSize({width:400,height:950});await fit('#releaseAutoDateStart .release-upload-date-card',400);
      await page.locator('#releaseAutoDateStart').getByRole('button',{name:'Cancel',exact:true}).click();
      assert.equal(writes.length,writesBeforePrompt,'cancelling the day choice makes no mutations');
      await page.locator('#releasePlannedAutoDate').click();
      await page.locator('#releaseAutoDateStart').getByRole('button',{name:includeToday?'Start today':'Next available day',exact:true}).click();
      await page.waitForFunction(()=>!R.autoDating);
      const request=writes.filter(w=>w.url==='/api/releases/auto-date').at(-1);
      assert.equal(request.body.start_today,includeToday,'chosen start-day option reaches the server');
      assert.deepEqual(request.body.song_ids,manualOrder,'day choice preserves manual screen order');
      assert.deepEqual(manualOrder.map(id=>songs.find(s=>s.id===id).release_date),includeToday?['2026-10-27','2026-10-30']:['2026-10-30','2026-11-03']);
      await page.setViewportSize({width:1440,height:1000});
    }
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log('PASS: undated upload date prompt, cancel, atomic confirmation and retry, 400px dialog, randomized/A–Z DOM-order auto-dates, occupied slots, saved/date preservation, upload flags and section unchanged. Fixture data only.');return;
  }
  if(process.env.IRIS_LIBRARY_PLANNED_ONLY==='1'){
    await page.evaluate(()=>setMode('library'));await page.waitForFunction(()=>!S.loading&&S.songs.length);
    await page.locator('.i-lib-row[data-id="10"]').click();await page.waitForSelector('#lyricsEl');
    const button=page.getByRole('button',{name:'Send to Release Tracker',exact:true});
    assert.equal(await page.getByRole('button',{name:'Send to Planned',exact:true}).count(),0,'redundant Planned button is removed');
    for(const width of [1440,400]){
      await page.setViewportSize({width,height:950});
      assert(await button.isVisible(),'direct Planned action at '+width);
      await fit('.i-lib-d-actions',width);
    }
    failSave=true;
    await button.click();await page.waitForFunction(()=>!plannedSavePending.size);
    assert.equal(songs.find(s=>s.id===10).release_tracking_enabled,0,'failed save does not change membership');
    assert(await button.isEnabled(),'failed save can be retried');
    await button.click();
    await page.waitForFunction(()=>S.songs.find(s=>s.id===10)?.release_tracking_enabled===1&&document.querySelector('.i-lib-row[data-id="10"] .i-lib-trk.planned'));
    const saved=songs.find(s=>s.id===10);
    assert.equal(saved.release_date,null,'Planned has no assigned date');
    assert.equal(saved.is_standout,1,'song remains Fire');assert.equal(saved.is_uploaded,0,'DistroKid stays pending');
    assert.equal(await page.locator('#scheduleSheet').count(),0,'direct send opens no calendar');
    assert.equal(await button.count(),0,'already-Planned song is not offered again');
    assert(await page.getByRole('button',{name:'Remove from Planned',exact:true}).isVisible(),'main button becomes Remove from Planned');
    assert.equal(await page.evaluate(()=>S.selectedId),10,'details selection retained');
    assert.equal(await page.getByRole('button',{name:'Schedule release',exact:true,includeHidden:true}).count(),1,'scheduling remains available in More options');
    await page.evaluate(()=>setMode('release'));await tab('Unscheduled');
    assert.equal(await page.locator('#releaseBoard [data-song-surface-id="10"]').count(),1,'song appears in Planned');
    assert.equal(await page.locator('#releaseBoard [data-song-surface-id="11"]').count(),0,'other Fire songs are not automatically added');
    await page.evaluate(()=>setMode('library'));await page.waitForFunction(()=>!S.loading&&S.songs.length);
    await page.locator('.i-lib-row[data-id="10"]').click();await page.waitForSelector('#lyricsEl');
    const remove=page.getByRole('button',{name:'Remove from Planned',exact:true});
    failSave=true;await remove.click();await page.waitForFunction(()=>!plannedSavePending.size);
    assert.equal(songs.find(s=>s.id===10).release_tracking_enabled,1,'failed removal preserves Planned membership');
    assert(await remove.isEnabled(),'failed removal can be retried');
    await remove.click();await page.waitForFunction(()=>!plannedSavePending.size);
    assert.equal(songs.find(s=>s.id===10).release_tracking_enabled,0,'removal untracks the song');
    assert.equal(songs.find(s=>s.id===10).is_standout,1,'removal keeps Fire status');
    assert.equal(await page.locator('.i-lib-row[data-id="10"]').count(),1,'removal keeps the library song');
    assert.equal(await page.locator('.i-lib-row[data-id="10"] .i-lib-trk').count(),0,'removal clears the tracker marker');
    assert(await button.isVisible(),'removal restores Send to Release Tracker');
    await button.click();await page.waitForFunction(()=>!plannedSavePending.size);
    assert(await remove.isVisible(),'song can be added again');
    assert(writes.every(w=>w.url==='/api/songs/10/release'&&(w.method==='DELETE'||(w.method==='PATCH'&&JSON.stringify(w.body)==='{"release_date":""}'))));
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log('PASS: direct Send to Planned at 1440/400px, retry on failure, no date/calendar, immediate Library marker and Planned membership, Fire retained, DistroKid pending, no automatic additions.');return;
  }
  if(process.env.IRIS_LIBRARY_RELEASE_MARKER_ONLY==='1'){
    await page.evaluate(()=>setMode('library'));await page.waitForFunction(()=>!S.loading&&S.songs.length);
    await page.locator('.i-lib-row[data-id="10"]').click();await page.waitForSelector('#lyricsEl');
    assert.equal(await page.locator('.i-lib-row[data-id="10"] .i-lib-trk').count(),0);
    await page.getByRole('button',{name:'Send to Release Tracker',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.i-lib-row[data-id="10"] .i-lib-trk.planned'));
    assert.equal(await page.locator('#scheduleSheet').count(),0,'adding opens no date picker');
    await page.getByRole('button',{name:'More song options',exact:true}).click();
    await page.getByRole('button',{name:'Schedule release',exact:true}).click();await page.waitForSelector('#scheduleSheet');
    await page.evaluate(()=>{schSetMonth('2026-11-10');renderScheduleSheet();});
    await date('2026-11-10').click();
    const scheduled=await page.evaluate(()=>SCH.date);
    await page.locator('#scheduleSheet .i-btn-hot').click();await page.waitForSelector('#scheduleSheet',{state:'detached'});
    await page.waitForFunction(()=>document.querySelector('.i-lib-row[data-id="10"] .i-lib-trk.planned'));
    assert.equal(await page.evaluate(()=>S.songs.find(s=>s.id===10).release_date),scheduled);
    assert.match(await page.locator('.i-lib-row[data-id="10"] .i-lib-trk.planned').innerText(),/Nov 10/);
    assert.equal(await page.evaluate(()=>S.selectedId),10,'selected song survives the row refresh');
    assert.equal(await page.getByRole('button',{name:'Change release date',exact:true,includeHidden:true}).count(),1,'details reflect the newly dated release');
    await shot('library-release-marker-scheduled');
    await page.getByRole('button',{name:'More song options',exact:true}).click();
    await page.getByRole('button',{name:'Change release date',exact:true}).click();await page.waitForSelector('#scheduleSheet');
    await date('2026-11-20').click();await page.locator('#scheduleSheet .i-btn-hot').click();await page.waitForSelector('#scheduleSheet',{state:'detached'});
    await page.waitForFunction(()=>S.songs.find(s=>s.id===10)?.release_date==='2026-11-20');
    assert.match(await page.locator('.i-lib-row[data-id="10"] .i-lib-trk.planned').innerText(),/Nov 20/);
    await page.getByRole('button',{name:'More song options',exact:true}).click();
    await page.getByRole('button',{name:'Change release date',exact:true}).click();await page.waitForSelector('#scheduleSheet');
    await page.getByRole('button',{name:'Move to Planned',exact:true}).click();await page.waitForSelector('#scheduleSheet',{state:'detached'});
    await page.waitForFunction(()=>document.querySelector('.i-lib-row[data-id="10"] .i-lib-trk.planned'));
    assert.equal(await page.locator('.i-lib-row[data-id="10"] .i-lib-trk.planned').innerText(),'Planned');
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    assert(writes.every(w=>/^\/api\/songs\/10\/release(?:\/track)?$/.test(w.url)));
    console.log('PASS: sending from Library immediately paints the correct release marker; date changes and Planned update it without reload; selection and details retained. Fixture song only.');return;
  }
  const suggestions=await page.evaluate(()=>{
    const saved={board:R.board,baseSongs:R.baseSongs,song:SCH.song};
    const results=[];
    const run=(name,dates,expected,{today='2026-10-17',capacity=1,artist='Stillwater Pace'}={})=>{
      R.board={...saved.board,today,slots:{...saved.board.slots,'Stillwater Pace':capacity},runway:{first_friday:'2026-10-23'}};
      R.baseSongs=dates.map(([date,assigned_artist='Stillwater Pace'],i)=>({id:i+100,release_date:date,assigned_artist,state:'scheduled'}));
      SCH.song=null;
      results.push({name,actual:schNextOpenDate(artist),expected});
    };
    try{
      run('Friday first when empty',[],'2026-10-23');
      run('Tuesday extra after Friday covered',[['2026-10-23']],'2026-10-20');
      run('next Friday after both days occupied',[['2026-10-23'],['2026-10-20']],'2026-10-30');
      run('Tuesday never covers missing Friday',[['2026-10-20']],'2026-10-23');
      run('slots stay per artist',[['2026-10-23','Protest V']],'2026-10-23');
      run('second optional Tuesday',[['2026-10-23'],['2026-10-20'],['2026-10-30']],'2026-10-27');
      run('skip past Tuesday',[['2026-10-23']],'2026-10-30',{today:'2026-10-21'});
      run('skip today Tuesday',[['2026-10-23']],'2026-10-30',{today:'2026-10-20'});
      run('required Friday capacity',[['2026-10-23']],'2026-10-23',{capacity:2});
      run('optional Tuesday capacity',[['2026-10-23'],['2026-10-23'],['2026-10-20']],'2026-10-20',{capacity:2});
      R.board={...saved.board};R.baseSongs=[{id:100,release_date:'2026-10-23',assigned_artist:'Stillwater Pace',state:'scheduled'},{id:101,release_date:'2026-10-23',assigned_artist:'Protest V',state:'scheduled'}];
      results.push({name:'empty Tuesdays produce no weekly gaps',actual:releaseSlotGaps().length,expected:0});
      return results;
    }finally{R.board=saved.board;R.baseSongs=saved.baseSongs;SCH.song=saved.song;}
  });
  for(const check of suggestions)assert.deepEqual(check.actual,check.expected,check.name);
  await page.evaluate(()=>openScheduleSheet({songId:10}));await page.waitForSelector('#scheduleSheet');
  assert.equal(await page.evaluate(()=>SCH.date),'2026-10-20','sending a song suggests optional Tuesday when Friday already covered');
  assert.match(await page.locator('.i-suggest .k').innerText(),/Optional Tuesday/i);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#releaseCountOut').innerText(),'3');assert.equal(await page.locator('#releaseCountScheduled').innerText(),'3');assert.equal(await page.locator('#releaseCountPlanned').innerText(),'2');
  assert.equal(await page.locator('#releaseHeld [data-song-surface-id="7"]').count(),1,'held artist remains separate');
  assert.equal(await page.locator('#releaseClipTotal').innerText(),'3');
  assert.equal(await page.locator('.release-drag-audio').count(),0,'Out has no audio drag buttons');
  assert.equal(await page.locator('.release-upload-toolbar,.release-upload-toggle').count(),0,'Out keeps its existing controls');
  await tab('Scheduled');
  const scheduledTileWidth=await page.locator('#releaseBoard .i-tile').first().evaluate(e=>e.getBoundingClientRect().width);
  await tab('Unscheduled');
  assert.equal(await page.locator('.release-drag-audio').count(),2,'Planned has upload tools for preparing uploads');
  assert.equal(await page.locator('.release-upload-toolbar').count(),2,'Planned exposes separate copy controls');
  assert(await page.locator('#drop-planned .i-drop-songs').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length>=2),'undated Planned songs spread across desktop columns');
  assert.equal(await page.locator('#drop-planned .release-planned-count').innerText(),'2','undated header counts its main-list songs');
  const plannedTile=page.locator('#releasePlannedMain [data-song-surface-id="8"]');
  assert(Math.abs(await plannedTile.evaluate(e=>e.getBoundingClientRect().width)-scheduledTileWidth)<=1,'Planned tiles match Scheduled tile width');
  await plannedTile.click({position:{x:4,y:4}});
  assert.equal(await page.locator('#songSheet').count(),0,'clicking the tile background does not open details');
  await plannedTile.focus();await page.keyboard.press('Enter');
  assert.equal(await page.locator('#songSheet').count(),0,'Enter on a tile background does not open details');
  await plannedTile.locator('.title').click();await page.waitForSelector('#songSheet');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.plannedAudioCalls=[];window.originalPlannedPlay=playAudio;playAudio=(...args)=>plannedAudioCalls.push(args);});
  await plannedTile.getByRole('button',{name:'Play Before the Morning',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>plannedAudioCalls),[[8,'Before the Morning','Neutral']],'Planned play button uses the selected audio');
  await page.evaluate(()=>{playAudio=originalPlannedPlay;});
  failUpload=true;
  await plannedTile.getByRole('button',{name:'Save for later',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#releasePlannedMain [data-song-surface-id="8"] .release-save-later').disabled);
  assert.equal(await page.locator('#releaseSavedForLater').count(),0,'failed save leaves the song in the main list');
  await plannedTile.getByRole('button',{name:'Save for later',exact:true}).click();
  await page.waitForSelector('#releaseSavedForLater [data-song-surface-id="8"]');
  assert.equal(await plannedTile.count(),0,'saved song leaves the main Planned list');
  assert.equal(await page.locator('#drop-planned .release-planned-count').innerText(),'1','undated count excludes Saved for later');
  assert.equal(await page.evaluate(()=>R.status),'Unscheduled','saving for later keeps the Planned section selected');
  assert.equal(await page.locator('#releaseCountPlanned').innerText(),'2','saved songs remain part of Planned');
  await page.evaluate(()=>loadReleases());
  assert.equal(await page.locator('#releaseSavedForLater [data-song-surface-id="8"]').count(),1,'saved state survives a board reload');
  const writesBeforeOrder=writes.length;
  await page.evaluate(()=>{
    window.orderTestSongs=R.baseSongs;
    const template=R.baseSongs.find(s=>s.id===9);
    R.baseSongs=[...R.baseSongs,
      {...template,id:901,title:'Aardvark',release_date:null,release_saved_for_later:0},
      {...template,id:902,title:'Zebra',release_date:null,release_saved_for_later:0},
      {...template,id:903,title:'A saved song',release_date:null,release_saved_for_later:1},
      {...template,id:904,title:'Dated Planned song',release_date:'2026-10-30',release_saved_for_later:0}];
    renderReleaseBoard();
  });
  const undatedOrder=()=>page.locator('#drop-planned [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId));
  const laterOrder=await page.locator('#releaseSavedForLater [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId));
  const datedOrder=await page.locator('#drop-2026-10-30 [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId));
  const alphabeticalOrder=await undatedOrder();
  assert.deepEqual(alphabeticalOrder,[901,9,902],'A–Z sorts undated titles alphabetically');
  await page.locator('#releasePlannedRandomize').click();
  const randomizedOrder=await undatedOrder();
  assert.notDeepEqual(randomizedOrder,alphabeticalOrder,'Randomize changes the undated order');
  assert.deepEqual([...randomizedOrder].sort(),[...alphabeticalOrder].sort(),'Randomize retains all the same songs');
  await page.evaluate(()=>renderReleaseBoard());
  assert.deepEqual(await undatedOrder(),randomizedOrder,'ordinary re-render keeps the chosen random order');
  assert.equal(await page.evaluate(()=>readWorkspace().release.plannedOrder),'random','random mode is saved in the workspace');
  await page.locator('#releasePlannedRandomize').click();
  assert.notDeepEqual(await undatedOrder(),randomizedOrder,'Randomize can reshuffle again');
  await page.locator('#releasePlannedAZ').click();
  assert.deepEqual(await undatedOrder(),alphabeticalOrder,'A–Z restores alphabetical order');
  const sourceTile=page.locator('#drop-planned [data-song-surface-id="901"]');
  const targetTile=page.locator('#drop-planned [data-song-surface-id="902"]');
  const sourceBox=await sourceTile.boundingBox(),targetBox=await targetTile.boundingBox();
  await page.mouse.move(sourceBox.x+5,sourceBox.y+5);await page.mouse.down();
  await page.mouse.move(sourceBox.x+16,sourceBox.y+5,{steps:3});
  await page.mouse.move(targetBox.x+targetBox.width-8,targetBox.y+targetBox.height*.55,{steps:12});
  await page.mouse.up();
  assert.deepEqual(await undatedOrder(),[9,902,901],'dragging a tile changes the visible order');
  assert.equal(await page.evaluate(()=>readWorkspace().release.plannedOrder),'manual','manual order is remembered');
  assert.equal(await page.locator('#songSheet').count(),0,'dragging does not open details');
  assert.equal(await page.locator('#releasePlannedAZ').getAttribute('aria-pressed'),'false','manual mode does not claim A–Z ordering');
  await sourceTile.focus();await page.keyboard.press('Alt+ArrowLeft');
  assert.deepEqual(await undatedOrder(),[9,901,902],'keyboard ordering moves the focused tile');
  await page.evaluate(()=>renderReleaseBoard());
  assert.deepEqual(await undatedOrder(),[9,901,902],'manual order survives rendering');
  const cancelSource=page.locator('#drop-planned [data-song-surface-id="9"]');
  const cancelBox=await cancelSource.boundingBox(),cancelTarget=await targetTile.boundingBox();
  await page.mouse.move(cancelBox.x+5,cancelBox.y+5);await page.mouse.down();
  await page.mouse.move(cancelBox.x+16,cancelBox.y+5,{steps:3});
  await page.mouse.move(cancelTarget.x+cancelTarget.width-8,cancelTarget.y+cancelTarget.height*.55,{steps:10});
  await page.keyboard.press('Escape');await page.mouse.up();
  assert.deepEqual(await undatedOrder(),[9,901,902],'Escape cancels a drag without changing the chosen order');
  assert.equal(await page.locator('.release-order-ghost').count(),0,'cancelling cleans up the drag preview');
  assert.equal(await page.locator('#releaseSavedForLater .release-reorderable').count(),0,'Saved for later tiles are excluded from manual ordering');
  assert.deepEqual(await page.locator('#releaseSavedForLater [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId)),laterOrder,'Saved for later order stays untouched');
  assert.deepEqual(await page.locator('#drop-2026-10-30 [data-song-surface-id]').evaluateAll(es=>es.map(e=>+e.dataset.songSurfaceId)),datedOrder,'dated Planned groups stay untouched');
  assert.equal(writes.length,writesBeforeOrder,'ordering changes no song metadata');
  await page.locator('#releasePlannedAZ').click();
  assert.deepEqual(await undatedOrder(),alphabeticalOrder,'A–Z also resets a manual order');
  await page.evaluate(()=>{R.baseSongs=orderTestSongs;R.plannedOrder='az';R.plannedRandomIds=[];R.plannedManualIds=[];renderReleaseBoard();persistWorkspace();});
  await shot('planned-saved-for-later-1440');
  await page.setViewportSize({width:400,height:950});
  await fit('#releaseSavedForLater',400);
  assert(await page.locator('#releaseSavedForLater .release-upload-toolbar').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'saved-for-later controls fit narrow tiles');
  await shot('planned-saved-for-later-400');
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('#releaseSavedForLater').getByRole('button',{name:'Return to main list',exact:true}).click();
  await page.waitForSelector('#releasePlannedMain [data-song-surface-id="8"]');
  assert.equal(await page.locator('#releaseSavedForLater').count(),0,'restoring the final saved song removes the empty later section');
  assert.equal(await page.locator('#drop-planned .release-planned-count').innerText(),'2','restoring a song updates the undated count');
  await tab('Released');
  await shot('pass5-out-1440');await tab('Scheduled');
  assert.equal(await page.locator('.release-drag-audio').count(),3,'Scheduled songs have compact audio drag buttons');
  assert(await page.locator('.release-drag-audio').first().isDisabled(),'browser without desktop bridge explains unavailable dragging');
  await page.evaluate(()=>{
    window.audioDrags=[];
    window.pywebview={api:{drag_audio:async id=>{window.audioDrags.push(id);return {ok:true,cancelled:false};}}};
    window.dispatchEvent(new Event('pywebviewready'));
  });
  const audioDrag=page.locator('[data-song-surface-id="4"] .release-drag-audio');
  assert(await audioDrag.isEnabled(),'desktop bridge enables dragging');
  assert(await audioDrag.evaluate(e=>e.getBoundingClientRect().height<=28),'drag button stays small');
  const dragBox=await audioDrag.boundingBox();
  await page.mouse.move(dragBox.x+10,dragBox.y+10);await page.mouse.down();
  await page.mouse.move(dragBox.x+12,dragBox.y+10);
  assert.deepEqual(await page.evaluate(()=>audioDrags),[],'tiny movement does not start a drag');
  await page.mouse.move(dragBox.x+22,dragBox.y+10);await page.mouse.up();
  await page.waitForFunction(()=>audioDrags.length===1);
  assert.deepEqual(await page.evaluate(()=>audioDrags),[4],'drag resolves the selected song ID');
  assert.equal(songs.find(s=>s.id===4).is_uploaded,1,'dragging leaves upload confirmation untouched');
  const uploadTile=page.locator('#releaseBoard [data-song-surface-id="4"]');
  await page.evaluate(()=>{
    window.copiedUploadFields=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>copiedUploadFields.push(text)}});
  });
  const copyTitle=uploadTile.locator('.release-upload-toolbar .release-copy').nth(0);
  const copyLyrics=uploadTile.locator('.release-upload-toolbar .release-copy').nth(1);
  await copyTitle.click();
  assert.equal(await copyTitle.innerText(),'Copied');
  await copyLyrics.click();
  assert.deepEqual(await page.evaluate(()=>copiedUploadFields),['Where the River Bends','The lights stay on across the street\n\nLeave a little room for me']);
  const copyAll=uploadTile.locator('.release-copy-all');
  await copyAll.click();
  assert.equal(await copyAll.innerText(),'Copied');
  assert.equal(await page.evaluate(()=>copiedUploadFields.at(-1)),'SP\n\nWhere the River Bends\n\nThe lights stay on across the street\n\nLeave a little room for me');
  assert.deepEqual(await page.evaluate(()=>['Stillwater Pace','Protest V','Amias Voss','Neutral'].map(assigned_artist=>formatUploadInfo({assigned_artist,title:'Test',lyrics:'Line'}).split('\n')[0])),['SP','PV','AV','N']);
  assert.equal(await page.locator('#songSheet').count(),0,'copying stays on the calendar');
  assert.equal(await uploadTile.locator('.i-distrokid-status,.i-distrokid-upload').count(),0,'Scheduled removes redundant upload badge and button');
  await page.evaluate(()=>{
    const song=R.baseSongs.find(s=>s.id===6);window.savedUploadFields={lyrics:song.lyrics,audio:song.audio_file_present};
    song.lyrics='';song.audio_file_present=0;renderReleaseBoard();
  });
  const missingTile=page.locator('[data-song-surface-id="6"]');
  assert(await missingTile.locator('.release-copy').nth(1).isDisabled(),'missing lyrics disables copying');
  assert(await missingTile.locator('.release-copy-all').isDisabled(),'missing lyrics disables combined copying');
  assert(await missingTile.locator('.release-drag-audio').isDisabled(),'missing audio disables dragging');
  await page.evaluate(()=>{Object.assign(R.baseSongs.find(s=>s.id===6),{lyrics:savedUploadFields.lyrics,audio_file_present:savedUploadFields.audio});renderReleaseBoard();});
  const uploadDate=songs.find(s=>s.id===4).release_date;
  const directUpload=uploadTile.getByRole('button',{name:'Where the River Bends uploaded to DistroKid',exact:true});
  assert(await directUpload.isVisible(),'upload action is visible without opening a menu');
  await directUpload.click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.state==='planned');
  assert.equal(await page.evaluate(()=>R.status),'Scheduled','unchecking keeps the current section');
  assert.equal(await uploadTile.count(),0,'unuploaded song leaves Scheduled');
  await tab('Unscheduled');
  assert.equal(await uploadTile.count(),1,'unchecking moves the song to Planned');
  assert.equal(songs.find(s=>s.id===4).release_date,uploadDate,'moving to Planned preserves the intended date');
  await mini('2026-10-23').click();
  assert.equal(await page.evaluate(()=>R.status),'Unscheduled','calendar pick retains Planned for the planned song');
  failUpload=true;
  await directUpload.click();
  await page.waitForFunction(()=>!document.querySelector('[data-song-surface-id="4"] .release-upload-toggle').disabled);
  assert(!(await directUpload.getAttribute('aria-pressed') === 'true'),'failed save restores the previous checkbox state');
  assert.equal(songs.find(s=>s.id===4).is_uploaded,0,'failed save leaves upload metadata unchanged');
  await directUpload.click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.is_uploaded===1);
  assert.equal(await page.evaluate(()=>R.status),'Unscheduled','marking uploaded keeps the user in Planned');
  assert.equal(await uploadTile.count(),0,'uploaded song leaves Planned');
  await tab('Scheduled');
  assert(await directUpload.getAttribute('aria-pressed') === 'true','completed upload is checked');
  await directUpload.click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.is_uploaded===0);
  await tab('Unscheduled');
  await directUpload.click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.is_uploaded===1);
  await tab('Scheduled');
  await page.locator('#releaseRowMore-4').click();
  await page.locator('#releaseRowMenu-4').getByRole('button',{name:'Mark DistroKid upload needed',exact:true}).click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.is_uploaded===0);
  assert.equal(await page.evaluate(()=>R.status),'Scheduled','menu changes also preserve the current section');
  await tab('Unscheduled');
  assert(await directUpload.isVisible(),'undo restores the direct upload action');
  assert(!(await directUpload.getAttribute('aria-pressed') === 'true'),'menu and checkbox upload status stay in sync');
  await directUpload.click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.state==='scheduled');
  assert.equal(await page.evaluate(()=>R.status),'Unscheduled','successive uploads stay in Planned');
  await tab('Scheduled');
  assert.equal(songs.find(s=>s.id===4).release_date,uploadDate,'upload confirmation never changes the schedule');
  const releaseGroupColumns=await page.locator('#releaseBoard .i-release-groups').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length);
  assert(releaseGroupColumns>=3,'date groups share a responsive multi-column grid on desktop');
  const oct23Group=page.locator('#drop-2026-10-23');
  assert.equal(await oct23Group.locator('.i-tile').count(),2,'songs sharing a date stay together in one group');
  assert.match(await oct23Group.locator('.i-release-group-head').innerText(),/FRIDAY[\s\S]*OCT 23/i,'date is prominent in a shared group header');
  assert(await oct23Group.locator('.i-release-group-date h2').evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=24),'group date is large enough to scan');
  assert.equal(await page.locator('#releaseBoard .release-tile-date').count(),0,'date is not reduced to a per-song label');
  const cleanTile=page.locator('#releaseBoard .i-tile[data-song-surface-id="4"]');
  assert.equal(await cleanTile.getByRole('img',{name:'Explicit content',exact:true}).innerText(),'E','explicit song has a compact labeled symbol');
  assert.equal(await page.locator('#releaseBoard [data-song-surface-id="5"] .i-release-explicit').count(),0,'clean songs have no explicit symbol');
  assert.equal(await cleanTile.locator('.cover-control, .release-play-btn, .release-studio-btn').count(),0,'release tiles omit artwork and playback controls');
  assert.equal(await cleanTile.locator('.title').innerText(),'Where the River Bends');
  assert.equal(await cleanTile.locator('.i-clipcount').innerText(),'1 clip','clip count remains visible');
  assert.doesNotMatch(await cleanTile.locator('.meta').innerText(),/v5|no clips/i,'secondary version and empty-clip labels stay out of the clean tile');
  assert.equal(await cleanTile.locator('.release-row-actions .i-more').count(),1,'three-dot actions remain available');
  await shot('pass5-scheduled-1440');
  assert.match(await page.locator('#releaseNextDrop').innerText(),/Oct 23/);
  const datesBefore=songs.map(s=>s.release_date);
  await mini('2026-10-27').click();assert.equal(await mini('2026-10-27').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#drop-2026-10-27').count(),1,'non-Friday release remains on Tuesday');
  assert.deepEqual(songs.map(s=>s.release_date),datesBefore,'calendar browsing never changes dates');
  await page.locator('#releaseBoard [data-song-surface-id="6"] .title').click();await page.waitForSelector('#songSheet');
  assert.match(await page.locator('#songSheetTitle').innerText(),/Tuesday/);await shot('pass5-song-details');await page.keyboard.press('Escape');
  assert(await page.evaluate(()=>document.activeElement.matches('#releaseBoard [data-song-surface-id="6"] .title')));
  await page.locator('#releaseSearch').fill('River');await page.waitForFunction(()=>R.search==='River');assert.equal(await page.locator('#releaseBoard .i-tile').count(),1);
  assert.equal(await page.locator('#releaseNoClips').count(),0,'obsolete Needs a clip button removed');
  assert.match(await page.locator('#releaseClipsBtn').innerText(),/Clip Calendar/,'calendar shortcut renamed');
  await page.evaluate(()=>releaseSyncClipCounts([]));assert.equal(await page.locator('#releaseBoard .i-tile').count(),1,'clip refresh retains matching releases');
  assert.equal(await page.evaluate(()=>R.search),'River');assert.equal(await page.evaluate(()=>R.status),'Scheduled');
  await page.locator('#releaseSearch').fill('');await page.waitForFunction(()=>R.search==='');
  await mini('2026-10-30').focus();await page.keyboard.press('Enter');await page.waitForSelector('#scheduleSheet');assert.equal(await page.evaluate(()=>SCH.presetDate),'2026-10-30');
  await page.locator('#schSearch').fill('After the Rain');await page.waitForFunction(()=>SCH.results?.length===1);await page.locator('.i-pick-item').filter({hasText:'After the Rain'}).click();
  assert.equal(await page.evaluate(()=>SCH.song.id),10);assert.equal(await page.evaluate(()=>SCH.date),'2026-10-30');
  await date('2026-10-27').click();assert.equal(await date('2026-10-27').getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.date),'2026-10-27','date selection retains keyboard focus');
  assert.match(await page.locator('#scheduleSheet .i-note').innerText(),/Tuesday/);
  await shot('pass5-schedule-1440');
  await page.locator('#scheduleSheet .i-btn-hot').click();await page.waitForSelector('#scheduleSheet',{state:'detached'});await page.waitForFunction(()=>R.baseSongs.some(s=>s.id===10&&s.release_date==='2026-10-27'));
  assert.equal(songs.find(s=>s.id===10).assigned_artist,'Stillwater Pace','scheduling preserves artist');
  assert(writes.some(w=>w.url==='/api/songs/10/release'&&w.body.release_date==='2026-10-27'));
  await page.evaluate(()=>openReleaseEditor(4));await page.waitForSelector('#scheduleSheet');
  assert.equal(await page.locator('#schArtist').count(),0,'tracked artist lock retained');
  const dateBefore=songs.find(s=>s.id===4).release_date;
  await date('2026-10-30').click();failSave=true;await page.locator('#scheduleSheet .i-btn-hot').click();
  await page.waitForFunction(()=>!SCH.saving);assert.equal(await page.locator('#scheduleSheet').count(),1);assert.equal(songs.find(s=>s.id===4).release_date,dateBefore);
  await page.locator('#scheduleSheet .i-btn-hot').click();await page.waitForSelector('#scheduleSheet',{state:'detached'});await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4)?.release_date==='2026-10-30');
  await page.evaluate(()=>openReleaseEditor(4));await page.getByRole('button',{name:'Move to Planned',exact:true}).click();await page.waitForSelector('#scheduleSheet',{state:'detached'});await page.waitForFunction(()=>R.status==='Unscheduled');
  assert.equal(songs.find(s=>s.id===4).release_date,null);await shot('pass5-planned-1440');
  assert.equal(await page.locator('#releaseBoard .i-shelf').count(),0,'Planned does not display the untracked Fire shelf');
  assert.equal(await page.locator('#releaseBoard [data-song-surface-id="11"]').count(),0,'untracked Fire songs remain outside Planned');
  await page.locator('#releaseToolsBtn').click();await page.locator('#releaseAvSlot').check();await page.waitForFunction(()=>R.board.slots['Amias Voss']===1);
  assert(await page.locator('#releaseHeld').isHidden());await tab('Scheduled');assert.equal(await page.locator('#releaseBoard [data-song-surface-id="7"]').count(),1);
  await page.locator('#releaseToolsBtn').click();await page.locator('#releaseAvSlot').uncheck();await page.waitForFunction(()=>R.board.slots['Amias Voss']===0);
  await page.locator('#releaseToolsBtn').click();
  await page.evaluate(()=>openReleaseEditor(5));await page.waitForSelector('#scheduleSheet');
  for(const [year,month] of [[2026,1],[2026,2],[2026,3],[2026,4],[2026,5],[2026,8],[2026,10],[2028,2]]){
   await page.evaluate(({year,month})=>{SCH.month=new Date(year,month-1,1);renderScheduleSheet();R.calMonth=new Date(year,month-1,1);renderReleaseMiniCal();},{year,month});
   assert(await page.locator('.i-scal-day[data-date]').evaluateAll(nodes=>nodes.every(e=>e.classList.contains('fri')===(new Date(e.dataset.date+'T12:00').getDay()===5))));
   assert(await page.locator('.i-scal-day[data-date]').evaluateAll(nodes=>nodes.every(e=>e.classList.contains('tue')===(new Date(e.dataset.date+'T12:00').getDay()===2))));
   assert(await page.locator('#releaseMiniCal [data-date]').evaluateAll(nodes=>nodes.every(e=>e.classList.contains('fri')===(new Date(e.dataset.date+'T12:00').getDay()===5))));
  }
  assert.equal(await page.locator('.i-scal-day[data-date="2028-02-29"]').count(),1);
  await page.evaluate(()=>{SCH.month=new Date(2026,9,1);renderScheduleSheet();});
  await page.locator('#scheduleSheet [aria-label="Next month"]').click();assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Next month');
  await page.keyboard.press('Escape');
  for(const width of [1280,960,680,400]){
   await page.setViewportSize({width,height:950});await tab('Scheduled');await fit('#releasePanel',width);await shot('pass5-scheduled-'+width);
   assert(await page.locator('#releaseBoard [data-song-surface-id="5"] .release-upload-toggle').isVisible(),'upload checkbox remains available at '+width);
   assert(await page.locator('#releaseBoard .release-upload-toolbar').evaluateAll(es=>es.every(e=>e.scrollWidth<=e.clientWidth+1)),'upload toolbar fits each tile at '+width);
   await page.evaluate(()=>openReleaseEditor(5));await page.waitForSelector('#scheduleSheet');await fit('#scheduleSheet .i-sheet',width);
   assert(await page.locator('#scheduleSheet .i-suggest').evaluate(e=>e.scrollHeight<=e.clientHeight+1),'selected date remains fully readable at '+width);
   if(width<680){await page.locator('.i-scal-scroll').evaluate(e=>e.scrollLeft=e.scrollWidth);assert(await date('2026-10-23').isVisible());}
   await shot('pass5-schedule-'+width);await page.keyboard.press('Escape');await tab('Unscheduled');await fit('#releasePanel',width);await shot('pass5-planned-'+width);
   assert(await page.locator('#drop-planned .i-drop-songs').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'undated Planned grid fits '+width);
   if(width===400)assert.equal(await page.locator('#drop-planned .i-drop-songs').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length),1,'undated Planned cards stack on narrow screens');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no document overflow '+width);
  }
  await page.evaluate(()=>openReleaseEditor(9));await page.waitForSelector('#scheduleSheet');
  await page.getByRole('button',{name:'Remove from tracker',exact:true}).click();assert.equal(await page.locator('#scheduleSheet').count(),1,'cancel removal retains song');
  confirmRemove=true;await page.getByRole('button',{name:'Remove from tracker',exact:true}).click();await page.waitForSelector('#scheduleSheet',{state:'detached'});assert.equal(songs.find(s=>s.id===9).release_tracking_enabled,0);
  assert.equal(songs.find(s=>s.id===9).review_status,'active','release removal does not change review decision');
  assert.deepEqual(errors,[],'no browser errors');assert.deepEqual(unexpected,[],'all APIs explicitly isolated');
  assert(writes.every(w=>w.url==='/api/releases/slots'||/^\/api\/songs\/(4|9|10)\/release(?:\/track)?$/.test(w.url)||(w.url==='/api/songs/4'&&Object.keys(w.body).join(',')==='is_uploaded')||(w.url==='/api/songs/8'&&Object.keys(w.body).join(',')==='release_saved_for_later')),'mutations limited to intended fixture records');
  console.log('PASS: release state counts/date groups, non-Friday date retention, song-sheet focus, search/no-clips refresh, new schedule/change-date/failure retry/Planned, artist lock and held slot behavior, actual Friday dates and leap year, selection/month focus, removal guard, multi-column release tiles, 1440/1280/960/680/400px renders. Fixture data only.');console.log('Screenshots: '+output);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
