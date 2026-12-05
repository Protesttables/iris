/* Isolated mascot overlay checks. Real scripts/styles; synthetic clip data. */
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const output=process.env.IRIS_BROWSER_OUTPUT || fs.mkdtempSync(path.join(require('os').tmpdir(),'iris-mascot-test-'));
const template=fs.readFileSync(path.join(root,'templates/index.html'),'utf8');
const mascot=template.slice(template.indexOf('<div class="i-mascot"'),template.lastIndexOf('<script src='))
 .replace(/\{\{ url_for\('static', filename='([^']+)'\) \}\}/g,'/static/$1');
const css=['iris/iris.css','iris/studio.css','iris/studio-browser.css','iris/clips.css'].map(f=>fs.readFileSync(path.join(root,'static',f),'utf8')).join('\n');
const scripts=['covers.js','studio.js','studio-browser.js','studio-lyrics.js','studio-timeline.js','clips.js','clips-video-versions.js','clips-gallery.js','clips-autosave.js','mascot.js'].map(f=>fs.readFileSync(path.join(root,'static/js',f),'utf8')).join('\n');
const clip={id:1,song_id:1,title:'Test song',artist:'Stillwater Pace',version:'V1',code:'c0001',name:'Test cut',start:1,end:4,length:3,status:'cut',files:[],posts:{},in_library:true,folder_exists:true,audio:true,video:false,lyrics_timed:true,ready:false,notes:'',updated_at:'2026-10-09 12:00:00',fingerprint:'a',lyrics:[{text:'Test lyric',time:1}],selection_stage:'locked'};
const html=`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><main class="app"><aside class="sidebar" style="width:240px"></aside><h1 id="screenName">Library</h1><textarea id="preservedInput">unsaved test text</textarea><div id="reviewPanel" style="display:none"></div></main>${mascot}<script>const audioEl=new Audio();const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const api=async(url,options)=>{const r=await fetch(url,options);if(!r.ok)throw Error('request failed');return r.json()};const distroKidLyrics=s=>s;${scripts}</script></body></html>`;
(async()=>{
 const browser=await chromium.launch(require('./_browser.cjs')());
 try {
 for(const surface of ['Library','Release Tracker','Review','Song sheet','Schedule sheet','Shared audio review','Clip Tracker','Clip details','Studio clip','Studio lyrics','Studio saved clips'].filter(surface=>!process.env.IRIS_MASCOT_SURFACE || surface===process.env.IRIS_MASCOT_SURFACE)) {
   const page=await browser.newPage({viewport:{width:1420,height:920}}),errors=[],requests=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.clock.install();
   await page.route('http://iris.test/**',async route=> {
     const request=route.request(),url=new URL(request.url());requests.push([request.method(),url.pathname]);
     if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
     if(url.pathname.startsWith('/static/'))return route.fulfill({body:fs.readFileSync(path.join(root,url.pathname.slice(1))),contentType:url.pathname.endsWith('.webp')?'image/webp':'font/woff2'});
     if(url.pathname.startsWith('/fonts/'))return route.fulfill({body:fs.readFileSync(path.join(root,'static/iris',url.pathname)),contentType:'font/woff2'});
     if(url.pathname==='/api/clips')return route.fulfill({json:{clips:[clip],root:'X:/test',root_exists:true}});
     if(url.pathname==='/api/studio/projects')return route.fulfill({json:{projects:[clip]}});
     if(url.pathname==='/api/studio/songs/1')return route.fulfill({json:{song:{id:1,title:clip.title,assigned_artist:clip.artist,version:clip.version,lyrics:'Test lyric'},fingerprint:'a',duration:6,peaks:Array.from({length:60},()=>.4)}});
     return route.fulfill({status:404,body:''});
   });
   await page.goto('http://iris.test');
   if(surface==='Clip Tracker' || surface==='Clip details') await page.evaluate(id=>openClips(id),surface==='Clip details'?1:null);
   else if(surface.startsWith('Studio')) {
     await page.evaluate(project=>openStudio(1,project),clip);
     if(surface==='Studio clip') await page.evaluate(()=>studioSetTab('clip'));
     if(surface==='Studio lyrics') await page.evaluate(()=>studioSetTab('lyrics'));
     if(surface==='Studio saved clips') await page.evaluate(()=>studioToggleProjects(true));
     await page.evaluate(()=>STUDIO.dirty=true);
   } else if(['Song sheet','Schedule sheet','Shared audio review'].includes(surface)) {
     await page.evaluate(surface=>{const overlay=document.createElement('section');overlay.id='testDialog';overlay.className=surface==='Shared audio review'?'release-modal-backdrop':'i-sheet-backdrop';overlay.innerHTML='<div class="i-sheet"><textarea id="dialogDraft">unsaved dialog text</textarea></div>';document.body.append(overlay);},surface);
   } else await page.locator('#screenName').evaluate((el,text)=>el.textContent=text,surface);
   const mascotBox=await page.locator('#irisMascot').boundingBox();
   assert.ok(mascotBox,surface+': mascot visible');
   // Actual pointer clicks exercise the rapid-click counter and pointer capture.
   if(surface.startsWith('Clip')) {
     await page.waitForTimeout(400); // real time: let the CSS opacity transition finish
     const look=await page.locator('#irisMascot').evaluate(el=>{const s=getComputedStyle(el);return {opacity:+s.opacity,pointerEvents:s.pointerEvents};});
     assert.equal(look.pointerEvents,'none',surface+': mascot is click-through while the Clip Tracker is open');
     assert.equal(look.opacity,1,surface+': mascot retains its full color in the Clip Tracker');
     await page.evaluate(()=>IrisMascot.meltdown()); // clicks cannot reach him here, so start the meltdown directly
   } else {
     for(let i=0;i<10;i++)await page.mouse.click(mascotBox.x+mascotBox.width/2,mascotBox.y+mascotBox.height/2,{delay:5});
   }
   await page.clock.runFor(1600);
   assert.equal(await page.locator('body').evaluate(el=>el.classList.contains('m-glitching')),true,surface+': meltdown glitches the app');
   const screen=surface.startsWith('Studio')?'#studioPanel':surface.startsWith('Clip')?'#clipsPanel':surface.includes('sheet') || surface==='Shared audio review'?'#testDialog':'.app';
   assert.equal(await page.locator(screen).evaluate(el=>getComputedStyle(el).animationName), 'm-gx',surface+': current screen glitches');
   await page.clock.runFor(1200);
   assert.equal(await page.locator('.m-crash').count(),1,surface+': crash appears');
   assert.equal(await page.evaluate(()=>!!document.elementFromPoint(700,300)?.closest('.m-crash')),true,surface+': crash covers active screen');
   if(surface==='Clip details') await page.screenshot({path:path.join(output,'iris-mascot-crash-over-clips.png')});
   if(surface==='Studio saved clips') {
     await page.clock.runFor(7000); // full automatic recovery, not a skip
   } else if(surface==='Clip details') {
     await page.mouse.dblclick(700,300);await page.clock.runFor(350);
   } else {await page.keyboard.press('Escape');await page.clock.runFor(350);}
   assert.equal(await page.locator('.m-crash').count(),0,surface+': recovery removes crash');
   assert.equal(await page.locator('.m-glitchfx').count(),0);
   assert.equal(await page.locator(screen).count(),1,surface+': skip preserves current screen');
   assert.equal(await page.locator('#preservedInput').inputValue(),'unsaved test text');
   if(surface==='Clip details')assert.equal(await page.evaluate(()=>CLIPS.id),1,'double-click leaves details open');
   if(surface.startsWith('Studio'))assert.equal(await page.evaluate(()=>STUDIO.dirty),true,'recovery preserves unsaved Studio edits');
   if(await page.locator('#dialogDraft').count())assert.equal(await page.locator('#dialogDraft').inputValue(),'unsaved dialog text');
   // Mascot Enter reaches its handler even with Studio/Clips shortcut capture.
   await page.locator('#irisMascot').focus();await page.keyboard.press('Enter');
   assert.notEqual(await page.locator('#irisMascot').getAttribute('data-act'),null);
   if(surface==='Studio clip') {
     await page.clock.fastForward(26000);
     await page.locator('#irisMascot').focus();
     for(let i=0;i<10;i++)await page.keyboard.press('Enter');
     await page.clock.runFor(1600);
     assert.equal(await page.locator('body').evaluate(el=>el.classList.contains('m-glitching')),true,'keyboard rapid pokes reach mascot ahead of Studio shortcuts');
     await page.keyboard.press('Escape');await page.clock.runFor(350);
     assert.equal(await page.evaluate(()=>STUDIO.dirty),true);
   }
   assert.deepEqual(errors,[],surface+': no page errors');
   assert.equal(requests.some(([method])=>method!=='GET'),false,'easter egg never writes data');
   console.log('PASS:',surface,'rapid clicks, visible effects, recovery, preserved screen/data, keyboard poke');
   await page.close();
 }
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
