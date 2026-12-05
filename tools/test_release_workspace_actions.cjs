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
   if(u.pathname==='/api/app/boot-mark')return route.fulfill({json:{ok:true}});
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
   else if(u.pathname==='/api/clips')data={clips:sheetClips.filter(c=>!u.searchParams.has('song_id')||c.song_id===Number(u.searchParams.get('song_id'))),root:'fixture/clips',root_exists:true};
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
  await page.goto('http://iris.test');await page.waitForFunction(()=>R.board&&!document.getElementById('startupScreen'));
  await page.evaluate(()=>{setReleaseTimelineView('All');R.calMonth=new Date(2026,9,1);renderReleaseBoard();});
  const row=id=>page.locator(`.release-minimal-row[data-release-song="${id}"]`);
  const card=id=>page.locator(`.release-month-song[data-release-song="${id}"]`);
  const more=(id,source='list')=>page.locator(`[data-release-menu="${id}"][data-menu-source="${source}"]`);
  const action=label=>page.locator('#releaseWorkspaceMenu').getByRole('menuitem',{name:label,exact:true});
  await row(1).click();
  assert.equal(await row(1).getAttribute('aria-pressed'),'true');assert.equal(await card(1).getAttribute('aria-pressed'),'true');
  await card(4).click();
  assert.equal(await row(4).getAttribute('aria-pressed'),'true');assert.equal(await card(4).getAttribute('aria-pressed'),'true');
  assert.equal(await row(1).getAttribute('aria-pressed'),'false');
  assert.equal(await page.locator('#songSheet').count(),0,'selection does not open a sheet');
  await more(4).click();
  await page.keyboard.press('End');assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Remove from tracker');
  await page.keyboard.press('Escape');assert.equal(await page.locator('#releaseWorkspaceMenu').count(),0);
  assert(await more(4).evaluate(e=>e===document.activeElement),'Escape returns focus');
  await more(4).click();await action('Song info').click();await page.waitForSelector('#songSheet');
  assert.equal(await page.evaluate(()=>SONG_SHEET.song.id),4);
  await page.evaluate(()=>closeSongSheet());assert(await more(4).evaluate(e=>e===document.activeElement));
  await page.evaluate(()=>{
    window.copied=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}});
  });
  await more(4).click();await action('Copy title').click();
  assert.equal(await page.evaluate(()=>copied.at(-1)),songs.find(s=>s.id===4).title);
  await more(4).click();await action('Change date').click();await page.waitForSelector('#scheduleSheet');
  assert.equal(await page.evaluate(()=>SCH.song.id),4);
  await page.locator('#scheduleSheet').getByRole('button',{name:'Next month',exact:true}).click();
  await page.locator('#scheduleSheet .i-scal-day[data-date="2026-11-06"]').click();
  await page.locator('#scheduleSheet .i-sheet-foot .i-btn-hot').click();
  await page.waitForFunction(()=>!document.getElementById('scheduleSheet') && R.baseSongs.find(s=>s.id===4).release_date==='2026-11-06');
  assert.equal(songs.find(s=>s.id===4).release_date,'2026-11-06');
  assert.equal(await page.locator('#releaseWorkspaceMonth').innerText(),'November 2026','date save reveals the new month');
  assert.equal(await card(4).getAttribute('aria-pressed'),'true');
  assert(await row(4).evaluate(e=>e===document.activeElement),'saved date returns focus to the compact list');
  assert.equal(await page.evaluate(()=>R.status),'All','All state survives date save');
  assert.equal(songs.find(s=>s.id===5).release_date,'2026-10-23','other release is untouched');
  await more(4).click();await action('Change date').click();
  await page.locator('#scheduleSheet .i-scal-day[data-date="2026-11-13"]').click();
  failSave=true;
  await page.locator('#scheduleSheet .i-sheet-foot .i-btn-hot').click();
  await page.waitForFunction(()=>!SCH.saving && document.body.innerText.includes('Could not save'));
  assert.equal(songs.find(s=>s.id===4).release_date,'2026-11-06','failed date save preserves the release date');
  assert.equal(await page.locator('#scheduleSheet').count(),1,'failed date editor stays open');
  await page.locator('#scheduleSheet').getByRole('button',{name:'Cancel',exact:true}).click();
  await more(4).click();await action('Mark DistroKid upload needed').click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4).is_uploaded===0);
  assert.equal(songs.find(s=>s.id===4).is_uploaded,0);
  failUpload=true;
  await more(4).click();await action('Mark uploaded to DistroKid').click();
  await page.waitForFunction(()=>document.body.innerText.includes('Could not update DistroKid status'));
  assert.equal(songs.find(s=>s.id===4).is_uploaded,0,'failed upload update does not change data');
  await more(4).click();await action('Mark uploaded to DistroKid').click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===4).is_uploaded===1);
  await page.locator('[data-release-group=undated] > summary').click();
  await row(8).click();await more(8).click();await action('Save for later').click();
  await page.waitForFunction(()=>R.baseSongs.find(s=>s.id===8).release_saved_for_later===1);
  assert(await page.locator('[data-release-group=saved]').evaluate(e=>e.open),'saving reveals the destination group');await row(8).click();
  await more(8).click();await action('Return to main list').click();
  await page.waitForFunction(()=>!R.baseSongs.find(s=>s.id===8).release_saved_for_later);
  await page.locator('#releaseListScope').selectOption('all');
  await row(1).click();assert.equal(await page.locator('#releaseWorkspaceMonth').innerText(),'October 2026','out-of-month list selection brings calendar to its month');
  await more(1).click();await action('View clips (2)').click();await page.waitForSelector('#clipsPanel');
  assert.equal(await page.evaluate(()=>CLIPS.gallerySongId || CLIPS.songId),1);
  await page.evaluate(()=>setMode('release'));
  await page.evaluate(()=>{setReleaseTimelineView('All');R.calMonth=new Date(2026,9,1);renderReleaseBoard();});
  await row(1).click();await more(1).click();await action('Remove from tracker').click();
  assert.equal(songs.find(s=>s.id===1).release_tracking_enabled,1,'cancel keeps tracked release');
  for(const width of [1440,960,400]) {
    await page.setViewportSize({width,height:1000});await more(1).click();
    const bounds=await page.locator('#releaseWorkspaceMenu').boundingBox();
    assert(bounds.x>=0 && bounds.x+bounds.width<=width && bounds.y+bounds.height<=1000,'menu stays inside window');
    await page.screenshot({path:path.join(output,`release-actions-${width}.png`)});
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  assert(writes.every(w=>/^\/api\/songs\/(4|8)\b/.test(w.url)),'only intended fixture songs are mutated');
  console.log('PASS: synchronized selection, month reveal, keyboard menu/focus, song info, Copy, saved date, upload failure/retry, saved-for-later, clip navigation, cancellation, and responsive menus. Synthetic data only.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
