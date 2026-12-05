/* Full template; all reads/writes are intercepted synthetic fixtures. No live
   database, library scan, file move, source file or external service is used. */
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),output=process.env.IRIS_BROWSER_OUTPUT||fs.mkdtempSync(path.join(require('os').tmpdir(),'iris-secondary-'));fs.mkdirSync(output,{recursive:true});
const songs=[{id:1,title:'The Quiet Between',assigned_artist:'Stillwater Pace',version:'v5',review_status:'active',is_standout:0,is_archived:0,is_favorite:0,audio_file_present:0,release_tracking_enabled:0,location:'library',lyrics:'A fixture lyric',style_description:'Warm piano and intimate vocal'}];
const report={status:'done',finished_at:'2026-10-17T10:00:00Z',new_audio_count:2,new_info_count:1,lyrics_attached:1,details_filled:2,relinked:1,missing:1,files_scanned:{audio:12,info:10},errors:[],new_audio_songs:[{title:'A New Recording',artist:'Protest V'}],lyrics_attached_songs:[{title:'The Quiet Between'}]};
const health={generated_at:'Fixture time',categories:[{key:'missing_audio',count:1,items:[{song_id:1,title:'A Very Long Missing Recording Name for Checking the Expanded Scan Report',artist:'Stillwater Pace',detail:'Source file missing',path:'fixture/a-long-path/recording.wav'}]},{key:'missing_lyrics',count:0,items:[]}]};
const template=fs.readFileSync(path.join(root,'templates/index.html'),'utf8').replace(/\{\{ url_for\('static', filename='([^']+)'\) \}\}/g,'/static/$1');
(async()=>{const browser=await chromium.launch(require('./_browser.cjs')());try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],unexpected=[],writes=[];
 let reportReady=false,failHealth=false,failScan=true;
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.dismiss());
 await page.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url());
  if(u.origin!=='http://iris.test'){unexpected.push(u.href);return route.abort();}
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:template});
  if(u.pathname.startsWith('/static/')){const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(path.join(root,'static')+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});return route.fulfill({contentType:{'.css':'text/css','.js':'text/javascript','.ttf':'font/ttf','.png':'image/png','.webp':'image/webp'}[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});}
  if(u.pathname==='/api/clips/attention')return route.fulfill({json:{overdue:0}});
let data;
  if(req.method()!=='GET'){
   const body=req.postData()?req.postDataJSON():null;writes.push({url:u.pathname,method:req.method(),body});
   if(u.pathname==='/api/songs'&&req.method()==='POST'){data={...songs[0],...body,id:2};songs.push(data);}
   else if(u.pathname==='/api/songs/1'&&req.method()==='PATCH'){Object.assign(songs[0],body);data=songs[0];}
   else if(u.pathname==='/api/library_scan'){if(failScan){failScan=false;return route.fulfill({status:503,json:{error:'Fixture scan failure'}});}data=report;}
   else if(u.pathname==='/api/startup_report/seen')data={ok:true};
   else{unexpected.push(req.method()+' '+u.pathname);return route.fulfill({status:405,json:{error:'Unexpected fixture mutation'}});}
  }else if(u.pathname==='/api/releases/board')data={songs:[],today:'2026-10-17',ready:{},next_open:{},slots:{'Stillwater Pace':1,'Protest V':1,'Amias Voss':0},runway:{first_friday:'2026-10-23',through:'2026-10-23',fridays:0}};
  else if(u.pathname==='/api/stats')data={folder_counts:{library:songs.length},release_tracked:0,unreviewed:0,reviewed_today:{},reviewed_all_time:{},all_by_artist:[]};
  else if(u.pathname==='/api/startup_report')data=reportReady?report:{status:'none'};
  else if(u.pathname==='/api/library_health'){if(failHealth)return route.fulfill({status:503,json:{error:'Fixture health failure'}});data=health;}
  else if(u.pathname==='/api/phone_sync/status')data={state:'no_adb',trash_count:0};
  else if(u.pathname==='/api/phone/trash')data={songs:[]};
  else if(u.pathname==='/api/songs')data={songs,total:songs.length};
  else if(/^\/api\/songs\/\d+\/suno_candidates$/.test(u.pathname))data=[];
  else if(/^\/api\/songs\/\d+$/.test(u.pathname))data=songs.find(s=>s.id===+u.pathname.split('/').pop());
  else if(u.pathname==='/api/review/undo')data={available:false};
  else{unexpected.push(u.pathname);return route.fulfill({status:404,json:{error:'Unexpected fixture route'}});}
  return route.fulfill({json:data});
 });
 const shot=async name=>page.screenshot({path:path.join(output,name+'.png')});
 const fit=async(selector,width)=>assert(await page.locator(selector).evaluate(e=>e.scrollWidth<=e.clientWidth+1),selector+' fits '+width);
 await page.goto('http://iris.test');await page.waitForFunction(()=>R.board&&!document.getElementById('startupScreen'));await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-lib-row');
 await page.locator('#addSongBtn').click();await page.waitForSelector('#nf-title');await shot('pass6-add-song-1440');
 await page.locator('.btn-save').click();assert.equal(writes.length,0,'blank title guard prevents creation');
 await page.locator('#nf-title').fill('Fixture new recording');await page.locator('#nf-artist').selectOption('Protest V');await page.locator('#nf-version').fill('v5.5');await page.locator('#nf-lyrics').fill('Fixture lyrics');
 await page.locator('.btn-save').click();await page.waitForFunction(()=>S.selectedId===2&&document.querySelector('.i-lib-d-title')?.textContent==='Fixture new recording');
 assert.equal(songs[1].assigned_artist,'Protest V');assert.equal(songs[1].version,'v5.5');
 await page.locator('.i-lib-row[data-id="1"]').click();await page.waitForFunction(()=>S.selectedId===1);await page.evaluate(()=>enterEditMode(1));await page.waitForSelector('#ef-title');await shot('pass6-edit-song-1440');
 await page.locator('#ef-version').fill('v6');await page.locator('.btn-save').click();await page.waitForSelector('.i-lib-d-title');assert.equal(songs[0].version,'v6');assert.equal(songs[0].assigned_artist,'Stillwater Pace');
 await page.locator('#archiveSelectToggle').click();await page.locator('.i-lib-row[data-id="1"] .archive-select-box').check();assert.match(await page.locator('#archiveSelectionCount').innerText(),/1 selected/);await shot('pass6-selection-1440');await page.locator('#archiveSelectToggle').click();
 reportReady=true;await page.locator('#libraryHealthBtn').click();await page.waitForSelector('.i-check-head');await page.locator('.i-check.warn .i-check-head').click();await page.waitForSelector('.i-check-item');await shot('pass6-scan-1440');
 assert.match(await page.locator('.i-check-item').innerText(),/Source file missing/);
 await page.locator('.i-scan-go').click();await page.waitForFunction(()=>!H.scanning);assert.match(await page.locator('.app-toast').innerText(),/Fixture scan failure/);
 await page.locator('.i-scan-go').click();await page.waitForFunction(()=>!H.scanning&&H.scan.status==='done');
 for(const width of [960,680,400]){
  await page.setViewportSize({width,height:950});await fit('#healthPanel',width);await shot('pass6-scan-'+width);
  await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-lib-row');await page.locator('#addSongBtn').click();await page.waitForSelector('#nf-title');await fit('#detailInner',width);await shot('pass6-add-song-'+width);
  await page.locator('.btn-cancel').click();await page.locator('.i-lib-row[data-id="1"]').click();await page.waitForFunction(()=>S.selectedId===1);await page.evaluate(()=>enterEditMode(1));await page.waitForSelector('#ef-title');await fit('#detailInner',width);await shot('pass6-edit-song-'+width);
  if(width<=780)await page.locator('#detailClose').click();
  await page.locator('#libraryHealthBtn').click();await page.waitForSelector('.i-check-head');assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no document overflow at '+width);
 }
 failHealth=true;await page.evaluate(()=>loadLibraryHealth(true));await page.waitForSelector('#healthContent .loading-msg');assert.match(await page.locator('#healthContent .loading-msg').innerText(),/Fixture health failure/);
 await page.emulateMedia({reducedMotion:'reduce'});await page.evaluate(()=>showAppToast('Fixture feedback'));assert.equal(await page.locator('.app-toast').evaluate(e=>getComputedStyle(e).animationName),'none');
 assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert(writes.every(w=>['/api/songs','/api/songs/1','/api/library_scan','/api/startup_report/seen'].includes(w.url)),'all mutations confined to explicit fixtures');
 console.log('PASS: full-template Add/Edit validation and field ownership, archive selection without file operations, expanded Scan report, scan failure/retry and health error feedback, reduced motion, 1440/960/680/400px layouts. Synthetic records only.');console.log('Screenshots: '+output);
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
