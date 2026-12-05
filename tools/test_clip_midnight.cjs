/* Real tracker/scripts, isolated fixture records and media. No live service,
   library, SQLite, platform account, or user file is read or changed. */
const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.IRIS_BROWSER_OUTPUT || fs.mkdtempSync(path.join(require('os').tmpdir(), 'iris-calendar-'));
fs.mkdirSync(output, { recursive: true });
const planned = when => ({ state: 'scheduled', scheduled_at: when, posted_at: '', url: '', planned_title: '', description: '' });
const video = (id, name, posts, preferred = false) => ({ id, name, filename: name + '.wav', exists: true, duration: 4, size: 64044, mtime: 1, preferred, status: 'scheduled', posts });
const clips = [
  { id: 1, song_id: 101, title: 'The Quiet Between', artist: 'Stillwater Pace', name: 'First chorus', videos: [
    video(11, 'Portrait edit', { youtube: planned('2026-12-01T18:00'), tiktok: planned('2026-12-01T18:00'), instagram: { ...planned('2026-12-01T18:00'), state: 'posted', posted_at: '2026-12-01T18:00', url:'https://example.invalid/existing-post' } }, true),
    video(12, 'Lyric edit', { youtube: planned('2026-12-03T12:00') }),
  ] },
  { id: 2, song_id: 102, title: 'A Very Long Song Title for Checking Calendar and Drawer Layout', artist: 'Protest V', name: 'Final chorus', videos: [
    video(21, 'Performance edit with a longer visual version name', { x: planned('2026-12-01T17:00'), youtube: planned('2026-12-04T19:00') }, true),
  ] },
].map(c => ({ ...c, code: 'c000' + c.id, version: 'v5', start: 48, end: 76, length: 28, status: 'scheduled', posts: {}, files: [],
  in_library: true, folder_exists: true, audio: true, video: true, lyrics_timed: true, ready: true, stale: c.id === 2, notes: '', updated_at: '2026-10-17 12:00:00', folder: 'fixture/clips' }));
const assets = ['iris/iris.css', 'iris/studio.css', 'iris/studio-browser.css', 'iris/clips.css', 'iris/editorial.css', 'iris/library-editorial.css', 'iris/releases-editorial.css', 'iris/studio-editorial.css', 'iris/compact-headers.css', 'iris/clips-midnight.css', 'iris/masthead-midnight.css'];
const scripts = ['covers.js', 'studio.js', 'studio-browser.js', 'studio-lyrics.js', 'studio-timeline.js', 'clips.js', 'clips-video-versions.js', 'clips-gallery.js', 'clips-viewer-cal.js', 'clips-song.js', 'clips-autosave.js', 'clips-weekly-guide.js', 'workspace-navigation.js'];
const masthead = fs.readFileSync(path.join(root,'templates/index.html'),'utf8').match(/<header class="sidebar i-masthead"[\s\S]*?<\/header>/)[0];
const html = `<!doctype html><html><head><meta charset="utf-8">${assets.map(f => `<link rel="stylesheet" href="/static/${f}">`).join('')}</head><body>${masthead}<button id="launch" onclick="openClips()">Open tracker</button><script>const audioEl=new Audio();const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const api=async(url,options={})=>{const r=await fetch(url,{headers:{'Content-Type':'application/json'},...options});const d=await r.json();if(!r.ok)throw Error(d.error||'Fixture request failed');return d;};const distroKidLyrics=s=>s;</script>${scripts.map(f => `<script src="/static/js/${f}"></script>`).join('')}</body></html>`;
const wav = Buffer.alloc(44 + 8000 * 4 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 32000; i++) wav.writeInt16LE(Math.round(1000 * Math.sin(i * .07)), 44 + i * 2);

(async () => {
  const browser = await chromium.launch(require('./_browser.cjs')());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [], writes = [], external = [];
    let failNext = false, holdNext = false, releaseHeld;
    let holdInitialLoad=true,releaseInitialLoad,initialLoadStarted;
    const initialLoadReady=new Promise(resolve=>{initialLoadStarted=resolve;});
    const thumbnailRequests=[],mediaRequests=[];
    page.on('request',request=>{if(request.url().includes('/thumbnail'))thumbnailRequests.push(request.url());if(request.url().includes('/video/'))mediaRequests.push(request.url());});
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== 'http://iris.test') { external.push(url.href); return route.abort(); }
      if (url.pathname === '/api/clips/attention') return route.fulfill({json:{overdue:0}});
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.pathname.startsWith('/static/')) {
        const target = path.resolve(root, '.' + url.pathname);
        assert(target.startsWith(path.join(root, 'static') + path.sep));
        return route.fulfill({ contentType: { '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf', '.woff2': 'font/woff2' }[path.extname(target)], body: fs.readFileSync(target) });
      }
      if (url.pathname.includes('/thumbnail')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#172d43"/><path d="M0 150L90 45 180 100 240 50 320 160V180H0Z" fill="#354451"/></svg>' });
      if (url.pathname.includes('/video/')) return route.fulfill({ contentType: 'audio/wav', body: wav });
      if (url.pathname === '/api/clips') {
        if(holdInitialLoad) {
          holdInitialLoad=false;
          const pending=new Promise(resolve=>{releaseInitialLoad=resolve;});
          initialLoadStarted();await pending;
        }
        return route.fulfill({ json: { clips, root: 'fixture/clips', root_exists: true } });
      }
      if (url.pathname === '/api/clips/reveal-root' || /^\/api\/clips\/\d+\/reveal$/.test(url.pathname)) return route.fulfill({json:{ok:true}});
      const post = url.pathname.match(/^\/api\/clips\/(\d+)\/videos\/(\d+)\/posts\/(\w+)$/);
      if (post && request.method() === 'PUT') {
        const payload = request.postDataJSON(); writes.push({ clip: +post[1], video: +post[2], key: post[3], payload });
        if (holdNext) { holdNext = false; await new Promise(resolve => { releaseHeld = resolve; }); }
        if (failNext) { failNext = false; return route.fulfill({ status: 500, json: { error: 'Fixture save failure' } }); }
        const clip = clips.find(c => c.id === +post[1]), v = clip.videos.find(v => v.id === +post[2]);
        v.posts[post[3]] = payload;
        return route.fulfill({ json: { clip } });
      }
      throw Error('Unexpected fixture request: ' + request.method() + ' ' + url.pathname);
    });
    const idle = () => page.waitForFunction(() => !CLIPS_AUTO.busy && [...CLIPS_AUTO.entries.values()].every(e => !e.dirty && !e.sending));
    const tile = (clip, v, day) => page.locator(`.clips-tile[data-clip-id="${clip}"][data-video-id="${v}"][data-day="${day}"]`);
    const chip = (clip, v, day, key) => tile(clip, v, day).locator(`[data-key="${key}"]`);
    await page.goto('http://iris.test');
    await page.locator('#launch').click();
    await initialLoadReady;
    assert(await page.locator('#clipsPanel').evaluate(e=>e.classList.contains('clips-calendar-view')),'Midnight theme is applied before clips load');
    assert(await page.locator('.clips-header').isHidden(),'action strip is absent before clips load');
    assert.equal(await page.locator('.clips-tools #clipsOpenStudio').count(),1,'Studio is in the sidebar before loading');
    assert.equal(await page.locator('#clipsPanel').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(11, 17, 27)','initial loading shell has the final background');
    assert.equal(await page.locator('.clips-header h1').evaluate(e=>getComputedStyle(e).fontFamily.includes('Bodoni')),false,'no old serif heading while loading');
    assert.equal(await page.locator('#clipsMessage').innerText(),'Loading clips…');
    releaseInitialLoad();
    await page.waitForFunction(()=>CLIPS.clips.length===2);
    await page.evaluate(()=>{CLIPS.month=new Date(2026,11,1);clipsNow=()=> '2026-12-01T09:00';clipsRender();});
    await page.locator('.clips-time-square[data-clip-id="1"][data-video-id="11"]').click();
    await chip(1,11,'2026-12-01','youtube').click();
    const open=async key=>{if(!await page.locator('#clipsPlat-'+key).evaluate(e=>e.open))await page.locator('#clipsPlat-'+key+'>summary').click();};
    await open('youtube');
    assert.equal(await page.locator('#clipsPlat-youtube .clips-field-row > button, #clipsPlat-youtube .clips-caption-actions > button').count(),3,'title, caption and pinned comment retain Copy buttons');
    assert.equal(await page.locator('#clipsDragVideo').count(),1,'file dragger remains in the right panel');
    assert.equal(await page.locator('#clipsPlat-youtube > summary input[type=checkbox]').count(),1,'scheduled checkbox is in the social header');
    assert.equal(await page.locator('#clipsPlat-youtube > summary input[type=checkbox]').evaluate(e=>getComputedStyle(e).borderTopColor),'rgb(106, 203, 156)','scheduled checkbox has a green outline');
    assert.equal(await page.locator('#clipsDetail input[type=datetime-local], #clipsDetail .clips-release-chip, #clipsAllSched').count(),0,'planned clip has no release-date choices in the right panel');
    assert(await page.locator('#clipsPlat-youtube .clips-copy-icon').evaluateAll(buttons=>buttons.length===3 && buttons.every(b=>!b.textContent.trim() && b.querySelector('svg') && b.getAttribute('aria-label'))),'each field has an accessible copy icon');
    assert.equal(await page.locator('#clipsPanel').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(11, 17, 27)');
    assert.equal(await page.locator('.clips-header h1').evaluate(e=>getComputedStyle(e).fontFamily.includes('Bodoni')),false);
    assert.equal(await page.locator('#clipsWeeklyGuide input[type=checkbox]').count(),14);
    await page.locator('#clipsPinnedComment-youtube').fill('Full song: https://example.invalid/song');await idle();
    assert.equal(clips[0].videos[0].posts.youtube.pinned_comment,'Full song: https://example.invalid/song');
    await page.getByRole('checkbox',{name:'YouTube scheduled',exact:true}).click();await idle();
    assert.equal(await page.locator('.clips-schedule-dialog').count(),0);
    assert.equal(clips[0].videos[0].posts.youtube.scheduled_at,'2026-12-01T18:00');
    assert.equal(clips[0].videos[0].posts.youtube.state,'posted');
    await open('youtube');
    for(const width of [1920,1440,1280,1120,960,680,400]) {
      await page.setViewportSize({width,height:1000});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const panel=await page.locator('#clipsDetail').boundingBox();
      assert(panel.x>=-1 && panel.x+panel.width<=width+1,'detail fits '+width);
      assert(await page.locator('#clipsPanel').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'no outer overflow '+width);
      assert(await page.locator('#clipsWeeklyGuide').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'guide fits '+width);
      if(width>=1120) {
        const cal=await page.locator('.clips-cal').boundingBox();
        assert(cal.x+cal.width<=panel.x+1,'calendar and detail do not overlap '+width);
      }
      await page.screenshot({path:path.join(output,`midnight-${width}.png`)});
    }
    // Compare at the concept image's exact dimensions and accordion state.
    await page.setViewportSize({width:1672,height:941});
    await page.evaluate(()=>{
      document.querySelectorAll('.clips-plat').forEach(node=>node.open=node.id==='clipsPlat-youtube');
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert(await page.locator('#clipsWeeklyGuide').evaluate(e=>e.getBoundingClientRect().height<=205),'guide stays close to the concept height');
    assert(await page.locator('.clips-player').evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight),'preview fits below posting controls');
    assert(await page.locator('.clips-day').evaluateAll(days=>{
      const heights=days.map(e=>e.getBoundingClientRect().height);return Math.max(...heights)-Math.min(...heights)<2;
    }),'busy days do not shrink other week rows');
    assert.equal(await page.locator('.clips-day').count(),35,'December uses five calendar weeks');
    await page.screenshot({path:path.join(output,'midnight-compare-1672.png')});
    assert(await page.locator('.clips-artist span').evaluateAll(nodes=>nodes.every(e=>e.getBoundingClientRect().width>30)),'artist names remain readable');
    console.log('Comparison bounds: '+JSON.stringify(await page.evaluate(()=>Object.fromEntries(
      ['.clips-tools','#clipsWeeklyGuide','.clips-cal-scroll','#clipsDetail','.clips-player'].map(selector=>{
        const rect=document.querySelector(selector).getBoundingClientRect();
        return [selector,{x:Math.round(rect.x),y:Math.round(rect.y),width:Math.round(rect.width),height:Math.round(rect.height)}];
      })
    ))));
    await page.setViewportSize({width:1920,height:1080});
    await page.locator('.clips-detail-close').click();
    await page.locator('#clipsSidebarToggle').click();
    assert(await page.locator('#clipsPanel').evaluate(e=>e.classList.contains('clips-sidebar-collapsed')));
    assert(await page.locator('#clipsSidebarToggle').isVisible(),'reopen arrow remains visible');
    assert.equal(await page.locator('#clipsSidebarToggle').getAttribute('aria-label'),'Show sidebar');
    await page.locator('#clipsSidebarToggle').click();
    await page.getByRole('button',{name:'Next posting week',exact:true}).click();
    await page.getByRole('button',{name:'Previous posting week',exact:true}).click();
    await page.locator('#clipsWeeklyGuide input[type=checkbox]').first().check();
    await page.evaluate(()=>clipsRender());
    assert(await page.locator('#clipsWeeklyGuide input[type=checkbox]').first().isChecked());
    assert(await page.locator('#clipsBody').evaluate(body=>{
      const guide=body.querySelector('#clipsWeeklyGuide'),cal=body.querySelector('.clips-cal-scroll');
      return guide.nextElementSibling===cal;
    }),'month grid follows guide without a title or action strip');
    for(let i=0;i<10;i++)clips[0].videos.push({...clips[0].videos[0],id:100+i,name:'Distinct video version '+i,filename:'version-'+i+'.wav',posts:{}});
    await page.evaluate(()=>{
      const clip=CLIPS.clips.find(c=>c.id===1),seed=clip.videos[0];
      for(let i=0;i<10;i++)clip.videos.push({...seed,id:100+i,name:'Distinct video version '+i,filename:'version-'+i+'.wav',posts:{}});
      clipsCloseDetail();clipsSetView('videos');
    });
    assert(await page.locator('#clipsPanel > .clips-header').isHidden());
    assert.equal(await page.locator('.clips-viewer-song-list .clips-viewer-song').count(),2,'song list labels both recordings');
    assert.equal(await page.locator('.clips-viewer-stage').count(),1,'one selected song owns the video stage');
    await page.evaluate(()=>clipsViewerPick(101));
    assert.equal(await page.locator('#clipsGallerySong-101 .clips-gallery-card').count(),2,'only two videos render for the selected song');
    assert.equal(await page.locator('.clips-viewer-song-list img').count(),0,'song list does not request extra thumbnails');
    assert.equal(await page.locator('.clips-gallery-card').count(),2,'other pages are not mounted');
    assert(!thumbnailRequests.some(url=>/videos\/(108|109)\/thumbnail/.test(url)),'unopened pages do not request their thumbnails');
    assert.equal(await page.locator('#clipsViewerSongHeading').innerText(),'The Quiet Between');
    assert.equal(await page.locator('#clipsViewerSong-101').getAttribute('aria-pressed'),'true');
    const mediaBeforePaging=mediaRequests.length;
    const firstKeys=await page.locator('.clips-gallery-card').evaluateAll(cards=>cards.map(c=>c.dataset.galleryKey));
    await page.getByRole('button',{name:'Next',exact:true}).click();
    assert.equal(await page.locator('.clips-gallery-card').count(),2);
    assert.notDeepEqual(await page.locator('.clips-gallery-card').evaluateAll(cards=>cards.map(c=>c.dataset.galleryKey)),firstKeys,'next page mounts a different batch');
    assert(!thumbnailRequests.some(url=>/videos\/(108|109)\/thumbnail/.test(url)),'paging requests only the current batch, not later pages');
    assert.equal(mediaRequests.length,mediaBeforePaging,'browsing pages does not fetch video files');
    await page.getByRole('button',{name:'Previous',exact:true}).click();
    assert(await page.getByRole('button',{name:'Previous',exact:true}).isDisabled(),'first page has no previous batch');
    for(const width of [1920,1440,1120,960,680,400]) {
      await page.setViewportSize({width,height:1000});
      assert(await page.locator('#clipsPanel').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'viewer fits window '+width);
      const preview=await page.locator('.clips-gallery-preview').first().boundingBox();
      assert(preview && preview.width>=280,'previews are large enough to see '+width);
      assert(preview.y<1000,'first video appears immediately '+width);
      assert(await page.locator('#clipsArtists').isHidden(),'artist button strip is replaced by dropdown '+width);
      assert(await page.locator('#clipsCounts').isHidden(),'status filters are tucked into menu '+width);
      assert(await page.locator('.clips-toolbar').evaluate(e=>[...e.querySelectorAll('input,select,summary')].filter(n=>n.getClientRects().length).every(n=>{const r=n.getBoundingClientRect();return r.x>=0 && r.right<=innerWidth+1;})),'toolbar fits window '+width);
      await page.screenshot({path:path.join(output,'midnight-viewer-'+width+'.png')});
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.getByLabel('Video artist',{exact:true}).selectOption('Protest V');
    assert.equal(await page.locator('.clips-viewer-song').count(),1,'artist dropdown filters song list');
    assert.equal(await page.locator('.clips-gallery-card').count(),1);
    await page.getByLabel('Video artist',{exact:true}).selectOption('all');
    await page.locator('.clips-viewer-options > summary').click();
    await page.getByLabel('Video posting status',{exact:true}).selectOption('attention');
    assert.equal(await page.locator('.clips-gallery-card').count(),1,'advanced posting filter is retained');
    await page.getByLabel('Video posting status',{exact:true}).selectOption('all');
    await page.getByLabel('Video platform',{exact:true}).selectOption('posted:youtube');
    assert.equal(await page.locator('.clips-gallery-card').count(),1,'advanced platform filter is retained');
    await page.getByLabel('Video platform',{exact:true}).selectOption('all');
    await page.locator('.clips-viewer-options > summary').focus();
    await page.keyboard.press('Escape');
    assert(await page.locator('#clipsPanel').isVisible(),'Escape closes filters without leaving viewer');
    assert(!(await page.locator('.clips-viewer-options').evaluate(e=>e.open)));
    await page.locator('#clipsViewerSong-101').click();
    assert.equal(await page.locator('.clips-gallery-name').first().innerText(),'Portrait edit','caption identifies the video version');
    // Keep clipboard and native file dragging inside the fixture.
    await page.evaluate(()=>{
      window.phase3Clipboard='';window.phase3Drag=null;
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.phase3Clipboard=text;}}});
      window.pywebview={api:{drag_video:async(...args)=>{window.phase3Drag=args;return{ok:true};}}};
    });
    const unopenedMedia=mediaRequests.length;
    await page.locator('[data-gallery-key="1:11"] .clips-card-schedule').click();
    await open('youtube');
    assert.equal(await page.locator('#clipsDetailTitle').innerText(),'Portrait edit');
    assert(await page.locator('[data-gallery-key="1:11"]').evaluate(e=>e.classList.contains('selected')));
    assert.equal(await page.locator('#clipsMiniVideo').count(),0,'Schedule opens posting details without playing');
    assert.equal(await page.locator('#clipsVideo').getAttribute('preload'),'none');
    await page.locator('#clipsTitle-youtube').fill('Portrait posting title');await idle();
    await page.locator('[data-gallery-key="1:12"] .clips-card-schedule').click();
    await open('youtube');
    assert.equal(await page.locator('#clipsDetailTitle').innerText(),'Lyric edit');
    assert.equal(await page.locator('#clipsPlatformsHeading').textContent(),'Platforms · Lyric edit');
    assert.equal(await page.locator('#clipsTitle-youtube').inputValue(),'','another version has its own posting text');
    await page.locator('#clipsTitle-youtube').fill('Lyric posting title');
    await page.locator('#clipsDescription-youtube').fill('Lyric caption');
    await page.locator('#clipsPinnedComment-youtube').fill('Lyric song link');await idle();
    for(const [label,expected] of [['planned title','Lyric posting title'],['caption','Lyric caption'],['pinned comment','Lyric song link']]) {
      await page.getByRole('button',{name:'Copy YouTube '+label,exact:true}).click();
      assert.equal(await page.evaluate(()=>phase3Clipboard),expected,'copy uses selected video '+label);
    }
    assert.equal(clips[0].videos[0].posts.youtube.planned_title,'Portrait posting title');
    assert.equal(clips[0].videos[1].posts.youtube.planned_title,'Lyric posting title');
    assert.equal(clips[0].videos[1].posts.youtube.pinned_comment,'Lyric song link');
    const handle=page.locator('#clipsDragVideo');assert(await handle.isEnabled());
    await handle.dispatchEvent('pointerdown',{button:0,buttons:1,clientX:20,clientY:20});
    await page.evaluate(()=>window.dispatchEvent(new PointerEvent('pointermove',{buttons:1,clientX:40,clientY:40})));
    assert.deepEqual(await page.evaluate(()=>phase3Drag),[1,12,'Lyric edit.wav'],'dragger targets the selected video file');
    assert.equal(mediaRequests.length,unopenedMedia,'posting and copying do not download video files');
    const stageBounds=await page.locator('.clips-viewer-stage').boundingBox(),drawerBounds=await page.locator('#clipsDetail').boundingBox();
    assert(stageBounds.x+stageBounds.width<=drawerBounds.x+1,'posting panel leaves room for the preview stage');
    for(const width of [1920,1440,1120,960,680,400]) {
      await page.setViewportSize({width,height:1000});
      assert(await page.locator('#clipsDetail').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'posting fields fit window '+width);
      assert(await page.locator('#clipsDragVideo').isEnabled(),'selected-file dragger retained '+width);
      assert.equal(await page.locator('#clipsPlat-youtube .clips-copy-icon').count(),3);
      if(width>=1120) {
        const stage=await page.locator('.clips-viewer-stage').boundingBox(),drawer=await page.locator('#clipsDetail').boundingBox();
        assert(stage.x+stage.width<=drawer.x+1,'stage remains beside posting panel '+width);
      }
      await page.screenshot({path:path.join(output,'midnight-viewer-posting-'+width+'.png')});
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.screenshot({path:path.join(output,'midnight-viewer-selected-posting.png')});
    await page.locator('[data-gallery-key="1:11"] .clips-gallery-preview').click();
    await page.locator('[data-gallery-key="1:12"] .clips-card-schedule').click();
    assert.equal(await page.locator('#clipsDetailTitle').innerText(),'Lyric edit','posting version can differ from the playing version');
    assert.equal(await page.locator('#clipsVideo').getAttribute('preload'),'none','selected version has a separate on-demand preview');
    assert(await page.locator('#clipsMiniVideo').getAttribute('src').then(src=>src.includes('Portrait%20edit')));
    await page.locator('#clipsViewerSong-102').click();
    assert.equal(await page.locator('#clipsViewerSong-102').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#clipsViewerSongHeading').innerText(),clips[1].title);
    assert(await page.locator('#clipsViewerSong-102').evaluate(e=>e===document.activeElement),'song selection retains keyboard focus');
    assert.equal(await page.locator('.clips-gallery-card').count(),1,'opening another song loads only its videos');
    assert.equal(await page.locator('.cvc').count(),0,'calendar stays out of the browsing area until requested');
    await page.locator('.clips-viewer-options > summary').click();
    await page.getByRole('button',{name:'Show calendar',exact:true}).click();
    assert(await page.locator('.cvc').isVisible());
    await page.getByRole('button',{name:'Hide calendar',exact:true}).click();
    await page.locator('.clips-viewer-options > summary').click();
    await page.locator('.clips-gallery-preview').first().click();
    assert(await page.locator('#clipsMiniVideo').isVisible(),'thumbnail opens inline playback');
    assert(await page.locator('#clipsDetail').isVisible(),'posting drawer remains available');
    assert(await page.locator('#clipsDetail .clips-copy-icon').count()>0);
    await page.screenshot({path:path.join(output,'midnight-viewer-posting.png')});
    await page.evaluate(()=>{window.phase2OldPlayer=document.getElementById('clipsMiniVideo');clipsViewerPick(101);});
    assert.equal(await page.locator('#clipsMiniVideo').count(),0,'switching songs stops and removes the previous player');
    assert(await page.evaluate(()=>phase2OldPlayer.paused && !phase2OldPlayer.hasAttribute('src')),'switching songs releases the old media source');
    assert(await page.locator('#clipsDetail').isHidden(),'switching songs clears the previous posting panel');
    await page.locator('.clips-gallery-preview').first().click();
    await page.evaluate(()=>{window.phase2OldPlayer=document.getElementById('clipsMiniVideo');});
    await page.getByRole('button',{name:'Next',exact:true}).click();
    assert.equal(await page.locator('#clipsMiniVideo').count(),0,'changing pages removes playback');
    assert(await page.evaluate(()=>phase2OldPlayer.paused && !phase2OldPlayer.hasAttribute('src')),'changing pages cancels the old media load');
    assert(await page.locator('#clipsDetail').isHidden(),'paging clears the previous video posting panel');
    assert.equal(await page.locator('#clipsDragVideo').count(),0,'no stale file dragger remains after paging');
    const beforeLastPage=mediaRequests.length;
    await page.evaluate(()=>clipsViewerPage(101,999));
    assert(await page.getByRole('button',{name:'Next',exact:true}).isDisabled(),'last page has no next batch');
    assert.equal(await page.locator('.clips-gallery-card').count(),2);
    assert.equal(mediaRequests.length,beforeLastPage,'unplayed batches do not load video files: '+JSON.stringify(mediaRequests));
    await page.locator('.clips-card-schedule').first().click();
    await page.evaluate(()=>clipsSelectVideo(12));
    assert.equal(await page.locator('#clipsDetailTitle').innerText(),'Lyric edit','drawer version selection reveals the correct video page');
    assert.equal(await page.locator('[data-gallery-key="1:12"]').count(),1);
    assert.equal(await page.locator('.clips-gallery-card').count(),2,'drawer version switching retains two-video batching');
    await page.locator('#clipsSearch').fill('Very Long Song');
    assert(await page.locator('#clipsDetail').isHidden(),'filtering a selected video out clears its posting controls');
    assert.equal(await page.locator('#clipsDragVideo').count(),0);
    await page.locator('#clipsSearch').fill('');
    await page.evaluate(()=>clipsSetView('calendar'));
    assert(await page.locator('.clips-header').isHidden(),'calendar strip stays removed after workspace switches');
    assert.equal(await page.locator('.clips-tools #clipsOpenStudio').count(),1,'Studio returns to sidebar');
    assert.equal(await page.locator('#clipsPanel .clips-header').count(),1,'no duplicate controls');
    await page.locator('.clips-month-option').filter({hasText:'January 2027'}).click();
    assert.equal(await page.locator('#clipsMonthPicker').inputValue(),'2027-01');
    for(const [year,month,weeks] of [[2026,1,4],[2026,11,5],[2026,7,6]]) {
      await page.evaluate(([year,month])=>{CLIPS.month=new Date(year,month,1);clipsRender();},[year,month]);
      assert.equal(await page.locator('.clips-day').count(),weeks*7);
    }
    await page.evaluate(()=>{CLIPS.month=new Date(2026,11,1);clipsRender();});
    await page.screenshot({path:path.join(output,'midnight-calendar.png')});
    await page.evaluate(()=>closeClips());
    assert.equal(await page.locator('.app-title-desk').evaluate(e=>getComputedStyle(e).fontFamily.includes('Bodoni')),false,'shared top bar stays Midnight after leaving Calendar');
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    console.log('PASS: Midnight styles, calendar dates, social toggle, pinned-comment save, weekly checks, sidebar, 1920/1440/1280/1120/960/680/400 layouts');
    console.log('Screenshots: '+output);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
