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
    video(11, 'Portrait edit', { youtube: planned('2026-10-23T18:00'), tiktok: planned('2026-10-23T18:00'), instagram: { ...planned('2026-10-23T18:00'), state: 'posted', posted_at: '2026-10-23T18:00', url:'https://example.invalid/existing-post' } }, true),
    video(12, 'Lyric edit', { youtube: planned('2026-10-24T12:00') }),
  ] },
  { id: 2, song_id: 102, title: 'A Very Long Song Title for Checking Calendar and Drawer Layout', artist: 'Protest V', name: 'Final chorus', videos: [
    video(21, 'Performance edit with a longer visual version name', { x: planned('2026-10-23T17:00'), youtube: planned('2026-10-22T19:00') }, true),
  ] },
].map(c => ({ ...c, code: 'c000' + c.id, version: 'v5', start: 48, end: 76, length: 28, status: 'scheduled', posts: {}, files: [],
  in_library: true, folder_exists: true, audio: true, video: true, lyrics_timed: true, ready: true, stale: c.id === 2, notes: '', updated_at: '2026-10-17 12:00:00', folder: 'fixture/clips' }));
const assets = ['iris/iris.css', 'iris/studio.css', 'iris/studio-browser.css', 'iris/clips.css', 'iris/editorial.css', 'iris/library-editorial.css', 'iris/releases-editorial.css', 'iris/studio-editorial.css', 'iris/compact-headers.css'];
const scripts = ['covers.js', 'studio.js', 'studio-browser.js', 'studio-lyrics.js', 'studio-timeline.js', 'clips.js', 'clips-video-versions.js', 'clips-gallery.js', 'clips-autosave.js'];
const html = `<!doctype html><html><head><meta charset="utf-8">${assets.map(f => `<link rel="stylesheet" href="/static/${f}">`).join('')}</head><body><button id="launch" onclick="openClips()">Open tracker</button><script>const audioEl=new Audio();const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const api=async(url,options={})=>{const r=await fetch(url,{headers:{'Content-Type':'application/json'},...options});const d=await r.json();if(!r.ok)throw Error(d.error||'Fixture request failed');return d;};const distroKidLyrics=s=>s;</script>${scripts.map(f => `<script src="/static/js/${f}"></script>`).join('')}</body></html>`;
const wav = Buffer.alloc(44 + 8000 * 4 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 32000; i++) wav.writeInt16LE(Math.round(1000 * Math.sin(i * .07)), 44 + i * 2);

(async () => {
  const browser = await chromium.launch(require('./_browser.cjs')());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [], writes = [], external = [];
    let failNext = false, holdNext = false, releaseHeld;
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== 'http://iris.test') { external.push(url.href); return route.abort(); }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.pathname.startsWith('/static/')) {
        const target = path.resolve(root, '.' + url.pathname);
        assert(target.startsWith(path.join(root, 'static') + path.sep));
        return route.fulfill({ contentType: { '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf', '.woff2': 'font/woff2' }[path.extname(target)], body: fs.readFileSync(target) });
      }
      if (url.pathname.includes('/thumbnail')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#172d43"/><path d="M0 150L90 45 180 100 240 50 320 160V180H0Z" fill="#354451"/></svg>' });
      if (url.pathname.includes('/video/')) return route.fulfill({ contentType: 'audio/wav', body: wav });
      if (url.pathname === '/api/clips') return route.fulfill({ json: { clips, root: 'fixture/clips', root_exists: true } });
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
    await page.locator('#clipsOpenViewer').click();
    await page.waitForSelector('.clips-gallery-song');
    assert(await page.locator('.clips-gallery-song').evaluateAll(nodes=>nodes.every(e=>!e.open)),'calendar shortcut opens collapsed songs');
    await page.locator('#clipsGallerySong-101 > summary').click();
    assert.equal(await page.locator('.clips-gallery-preview').count(),3,'viewer opens all thumbnails directly from calendar');
    assert.equal(await page.locator('#clipsMiniPlayer').count(),0,'section opens without auto-playing a video');
    await page.locator('.clips-gallery-card[data-gallery-key="1:12"] .clips-gallery-preview').click();
    assert.equal(await page.evaluate(()=>CLIPS_PLAYER.videoId),12,'thumbnail plays the selected version');
    await page.locator('#clipsViewerExpand').click();
    assert(await page.locator('#clipsMiniPlayer').evaluate(e=>e.classList.contains('expanded')));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#clipsMiniPlayer').count(),1,'Escape shrinks expanded video first');
    await page.keyboard.press('Escape');
    await page.locator('#clipsView-calendar').click();
    await page.evaluate(() => { CLIPS.month = new Date(2026, 9, 1); clipsRender(); });
    assert.equal(await page.locator('.clips-waiting').evaluate(e=>e.open),false,'Unscheduled starts collapsed');
    await page.locator('.clips-waiting > summary').click();
    await page.waitForFunction(()=>CLIPS_UI.waiting);
    await page.evaluate(()=>clipsRender());
    assert(await page.locator('.clips-waiting').evaluate(e=>e.open),'Unscheduled stays expanded across rerenders');
    await page.locator('.clips-waiting > summary').click();
    await page.waitForFunction(()=>!CLIPS_UI.waiting);
    const beforeCollapse=await page.locator('.clips-cal').boundingBox();
    await page.locator('#clipsSidebarToggle').click();
    const afterCollapse=await page.locator('.clips-cal').boundingBox();
    assert(afterCollapse.width>beforeCollapse.width+180,'collapsing sidebar gives calendar its width');
    assert.equal(await page.locator('#clipsSidebarToggle').getAttribute('aria-expanded'),'false');
    await page.locator('#clipsSidebarToggle').click();
    assert(await page.locator('#clipsSearch').isVisible(),'sidebar filters return');
    assert.equal(await page.locator('.clips-day.friday').count(), 5);
    assert.equal(await page.locator('.clips-dow.friday').innerText(), 'FRI\nRELEASE DAY');
    assert.equal(await page.locator('.clips-day').count(), 35);
    assert.equal(await tile(1, 12, '2026-10-24').count(), 1, 'Saturday plans stay on Saturday');
    for(const height of [720,1000]) {
      await page.setViewportSize({width:1440,height});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert(await page.locator('.clips-day').evaluateAll(days=>days.every(day=>day.scrollHeight<=day.clientHeight+1)),'release tiles never clipped inside day cells');
      const controls=await page.locator('.clips-tools').boundingBox(),calendar=await page.locator('.clips-cal').boundingBox();
      assert(controls.x+controls.width<=calendar.x,'calendar controls are on the left');
      await page.screenshot({path:path.join(output,`calendar-sidebar-${height}.png`)});
    }
    await page.screenshot({ path: path.join(output, 'pass2-calendar-closed.png') });
    await chip(1, 11, '2026-10-23', 'youtube').click();
    assert.equal(writes.length, 0, 'first click only opens the matching day/video');
    assert.equal(await page.locator('#clipsDetailTitle').innerText(), 'Portrait edit');
    assert.match(await page.locator('#clipsReleaseTime').innerText(),/6:00 PM/,'release time is prominent');
    assert.match(await page.locator('#clipsReleaseTime').innerText(),/Friday, October 23, 2026/,'full local release day is shown');
    assert(await page.locator('#clipsReleaseTime').evaluate(e=>e.nextElementSibling.classList.contains('clips-video-transfer')),'release schedule sits immediately above video transfer controls');
    assert(await page.locator('#clipsDragVideo').isDisabled(),'browser-only mode keeps native drag disabled');
    await page.evaluate(()=>{
      window.dragCalls=[];
      window.pywebview={api:{drag_video:async(...args)=>{dragCalls.push(args);return {ok:true,cancelled:true};}}};
      window.dispatchEvent(new Event('pywebviewready'));
    });
    const drag=page.locator('#clipsDragVideo');
    assert(await drag.isEnabled(),'desktop bridge enables drag');
    const dragBox=await drag.boundingBox();
    assert.equal(await page.locator('.clips-reveal-video').count(),0,'Explorer button removed');
    const transferBox=await page.locator('.clips-video-transfer').boundingBox();
    assert(dragBox.width>=transferBox.width-2,'drag handle fills transfer row');
    await page.mouse.move(dragBox.x+20,dragBox.y+20);await page.mouse.down();await page.mouse.move(dragBox.x+32,dragBox.y+22);await page.mouse.up();
    await page.waitForFunction(()=>dragCalls.length===1);
    assert.deepEqual(await page.evaluate(()=>dragCalls[0]),[1,11,'Portrait edit.wav'],'native bridge receives selected clip/video identity only');
    assert.equal(writes.length,0,'drag never changes social records');
    await page.evaluate(()=>{CLIPS.clips[0].videos[0].posts.tiktok.scheduled_at='2026-10-23T19:00';clipsRenderDetail();});
    assert.equal(await page.locator('#clipsReleaseTime strong').count(),2,'different social times are shown separately');
    assert.match(await page.locator('#clipsReleaseTime').innerText(),/TikTok/,'different times identify their platforms');
    await page.evaluate(()=>{CLIPS.clips[0].videos[0].posts.tiktok.scheduled_at='2026-10-23T18:00';clipsRenderDetail();});
    const calBounds = await page.locator('.clips-cal').boundingBox(), detailBounds = await page.locator('#clipsDetail').boundingBox();
    assert(calBounds.x + calBounds.width <= detailBounds.x, 'wide calendar is beside, not under, the open panel');
    assert(detailBounds.x + detailBounds.width >= 1439, 'docked panel uses the right edge without a legacy padding gutter');
    const toolsBounds = await page.locator('.clips-tools').boundingBox();
    assert(calBounds.width >= 1440 - detailBounds.width - toolsBounds.width - 120, 'calendar keeps width after its controls sidebar');
    assert.equal(await page.locator('.clips-detail-extras').evaluate(e=>e.open),false,'versions, song clips and notes start collapsed');
    assert.equal(await page.locator('#clipsVideo').isVisible(),true,'video remains visible with extras collapsed');
    assert(await page.locator('.clips-player').evaluate(e=>e.previousElementSibling.id==='clipsPlatformsSection'),'only the player sits immediately below platforms');
    assert.equal(await page.locator('#clipsNotes').isVisible(),false);
    assert.equal(await page.locator('.clips-detail-extras').evaluate(e=>e===e.parentElement.lastElementChild),true,'extras is the bottom section');
    assert.equal(await page.locator('[id^="clipsPosted-"],[id^="clipsUrl-"]').count(),0,'scheduled-on and post-link inputs are removed');
    await page.locator('.clips-detail-extras > summary').click();
    await page.waitForFunction(() => document.getElementById('clipsVideo').readyState >= 1);
    await page.screenshot({ path: path.join(output, 'pass2-calendar-open.png') });
    await page.locator('#clipsPlat-youtube>summary').click();
    assert.equal(await page.locator('#clipsPlat-youtube .clips-seg').count(),0,'old state strip removed');
    assert(await page.locator('#clipsPlat-youtube').evaluate(e=>{
      const field=e.querySelector('textarea').getBoundingClientRect(),toggle=e.querySelector('.clips-scheduled-toggle').getBoundingClientRect(),copy=e.querySelector('.clips-caption-actions button').getBoundingClientRect();
      return toggle.x>=field.right&&toggle.bottom<=copy.top&&copy.bottom<=field.bottom+2&&toggle.top>=field.top;
    }),'scheduled checkbox fits above caption Copy within textarea height');
    await page.locator('#clipsPlat-youtube').screenshot({path:path.join(output,'caption-scheduled-toggle.png')});
    await page.locator('#clipsTitle-youtube').scrollIntoViewIfNeeded();
    await page.locator('#clipsDetail').evaluate(e => { e.scrollTop = 650; });
    const stickyHeader = await page.locator('.clips-detail-head').boundingBox();
    assert(stickyHeader.y >= -1, 'selected video/day identity stays visible while editing platform fields');
    await page.screenshot({ path: path.join(output, 'pass2-calendar-editing.png') });
    await page.locator('#clipsVideo').evaluate(async v => { v.volume = .32; v.loop = true; await v.play(); window.testVideo = v; });
    await page.locator('.clips-detail-extras > summary').click();
    assert(await page.locator('#clipsVideo').evaluate(v=>!v.paused),'collapsing extras does not pause the independent player');
    await chip(1, 11, '2026-10-23', 'youtube').click();
    await idle();
    assert.equal(writes.length, 1);
    assert.equal(clips[0].videos[0].posts.youtube.state, 'posted');
    assert.equal(clips[0].videos[0].posts.youtube.scheduled_at, '2026-10-23T18:00');
    assert.equal(await chip(1, 11, '2026-10-23', 'youtube').getAttribute('aria-pressed'), 'true');
    assert(await page.evaluate(() => document.getElementById('clipsVideo') === window.testVideo && !testVideo.paused && testVideo.volume === .32), 'save preserves the active synthetic media element/playback/volume');
    await chip(1, 11, '2026-10-23', 'youtube').focus();
    await page.keyboard.press('Space');
    await idle();
    assert.equal(clips[0].videos[0].posts.youtube.state, 'scheduled', 'keyboard toggles back to Planned');
    assert.equal(clips[0].videos[0].posts.youtube.scheduled_at, '2026-10-23T18:00');
    await page.locator('.clips-detail-close').click();
    assert(await page.evaluate(() => document.activeElement.matches('.clips-pchip[data-key="youtube"]')), 'closing returns focus to the chip that opened the panel');
    assert.equal(await page.locator('#clipsPanel').evaluate(e => e.classList.contains('clips-detail-open')), false);
    await chip(1, 11, '2026-10-23', 'youtube').click();
    const open = async key => { if (!await page.locator('#clipsPlat-' + key).evaluate(e => e.open)) await page.locator('#clipsPlat-' + key + '>summary').click(); };
    await open('youtube');
    failNext = true;
    await page.locator('#clipsTitle-youtube').fill('Keep my failed title');
    await page.waitForFunction(() => clipsAutoEntry('post', 'youtube').status === 'error');
    assert.equal(await page.locator('#clipsTitle-youtube').inputValue(), 'Keep my failed title');
    await page.locator('#clipsPlat-youtube .clips-auto-retry').click();
    await idle();
    assert.equal(clips[0].videos[0].posts.youtube.planned_title, 'Keep my failed title');
    holdNext = true;
    await page.locator('#clipsDescription-youtube').fill('First video caption');
    await page.waitForFunction(() => clipsAutoEntry('post', 'youtube').sending);
    assert(await page.locator('#clipsDetail').evaluate(e=>{
      const transfer=e.querySelector('.clips-video-transfer'),social=e.querySelector('#clipsPlatformsSection'),video=e.querySelector('.clips-player');
      return !!(transfer.compareDocumentPosition(social)&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(social.compareDocumentPosition(video)&Node.DOCUMENT_POSITION_FOLLOWING);
    }),'details retain drag control, socials, then video order');
    assert.equal(await page.locator('.clips-video-versions').evaluate(e=>e.open),false,'versions start collapsed');
    if(!await page.locator('.clips-detail-extras').evaluate(e=>e.open))await page.locator('.clips-detail-extras > summary').click();
    await page.locator('.clips-video-versions > summary').click();
    await page.locator('.clips-video-version[data-video-id="12"]').click();
    assert(await page.locator('.clips-video-versions').evaluate(e=>e.open),'version switching keeps the expanded picker usable');
    await open('youtube');
    await page.locator('#clipsDescription-youtube').fill('Second video caption');
    releaseHeld();
    await idle();
    assert.equal(clips[0].videos[0].posts.youtube.description, 'First video caption');
    assert.equal(clips[0].videos[1].posts.youtube.description, 'Second video caption');
    assert.equal(await page.locator('#clipsDetailTitle').innerText(), 'Lyric edit');
    await page.locator('.clips-video-version[data-video-id="11"]').click();await open('instagram');
    await page.locator('#clipsDescription-instagram').fill('Updated caption with stored scheduling intact');await idle();
    assert.equal(clips[0].videos[0].posts.instagram.posted_at,'2026-10-23T18:00');
    assert.equal(clips[0].videos[0].posts.instagram.url,'https://example.invalid/existing-post','removed inputs do not erase stored links');
    await open('youtube');
    await page.locator('#clipsPlat-youtube').getByRole('checkbox',{name:'YouTube scheduled',exact:true}).click();
    assert.equal(await page.locator('#clipsPlat-youtube').evaluate(e=>e.open),false,'Scheduled closes the completed social');
    assert.equal(await page.locator('#clipsPlat-tiktok').evaluate(e=>e.open),true,'Scheduled advances to the next unscheduled social');
    assert.equal(await page.evaluate(()=>document.activeElement.parentElement.id),'clipsPlat-tiktok','focus follows the next social');
    await page.evaluate(()=>{window.beforeOverdueNow=clipsNow;clipsNow=()=> '2026-10-24T09:00';});
    await open('youtube');
    await page.locator('#clipsPlat-youtube').getByRole('checkbox',{name:'YouTube scheduled',exact:true}).click();
    await idle();
    assert.equal(clips[0].videos[0].posts.youtube.state,'scheduled','unchecked means Planned');
    assert.equal(clips[0].videos[0].posts.youtube.scheduled_at,'2026-10-23T18:00','unchecking retains the planned date');
    assert.equal(await page.locator('#clipsPlat-youtube').evaluate(e=>e.open),true,'returning to Planned keeps the social open');
    assert(await tile(1,11,'2026-10-23').locator('.clips-overdue-flag').isVisible(),'unchecking an overdue social puts a warning on its actual calendar card');
    assert.equal(await tile(1,11,'2026-10-23').evaluate(e=>getComputedStyle(e).animationName),'clips-overdue-glow','overdue card slowly pulses');
    assert.equal(await chip(1,11,'2026-10-23','youtube').evaluate(e=>getComputedStyle(e).animationName),'clips-overdue-symbol','specific overdue social pulses');
    await page.screenshot({path:path.join(output,'overdue-card-after-unchecking.png')});
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await tile(1,11,'2026-10-23').evaluate(e=>getComputedStyle(e).animationName),'none','overdue warning honors reduced motion');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('#clipsPlat-youtube').getByRole('checkbox',{name:'YouTube scheduled',exact:true}).click();
    await page.locator('#clipsPlat-tiktok').getByRole('checkbox',{name:'TikTok scheduled',exact:true}).click();
    assert.equal(await page.locator('#clipsPlat-instagram').evaluate(e=>e.open),false,'already scheduled socials are skipped');
    assert.equal(await page.locator('#clipsPlat-x').evaluate(e=>e.open),true);
    await page.locator('#clipsPlat-x').getByRole('checkbox',{name:'X scheduled',exact:true}).click();
    await idle();
    assert.equal(await page.locator('.clips-plat-expand[open]').count(),0,'finishing the final social leaves all sections closed');
    assert.equal(await tile(1,11,'2026-10-23').locator('.clips-overdue-flag').count(),0,'marking all socials Scheduled removes the calendar warning');
    await page.evaluate(()=>{clipsNow=window.beforeOverdueNow;});
    assert.equal(clips[0].videos[0].posts.youtube.state,'posted','panel scheduling saves to its selected video');
    await page.locator('.clips-detail-close').click();
    await chip(2, 21, '2026-10-23', 'x').click();
    assert.equal(await page.evaluate(() => CLIPS.id), 2, 'another song/day selects its owner');
    assert.equal(await page.locator('#clipsDetailTitle').innerText(), clips[1].videos[0].name);
    assert.match(await page.locator('#clipsReleaseTime').innerText(),/5:00 PM/,'release summary follows the selected calendar day and video');
    assert.doesNotMatch(await page.locator('#clipsReleaseTime').innerText(),/7:00 PM/,'another calendar day is not shown as this release time');
    assert.match(await page.locator('.clips-why').innerText(), /Studio edits are newer/, 'existing attention warnings remain available');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#clipsDetail').isVisible(), false);
    assert.equal(await page.evaluate(() => CLIPS.search), '');
    const writesBeforeKeyboardOpen = writes.length;
    await tile(1, 12, '2026-10-24').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#clipsDetailTitle').innerText(), 'Lyric edit', 'keyboard tile activation opens its video');
    assert.equal(writes.length, writesBeforeKeyboardOpen, 'keyboard tile activation does not change a platform state');
    await page.keyboard.press('Escape');
    await page.evaluate(()=>{
      window.beforeCompact=structuredClone(CLIPS.clips);
      CLIPS.clips[0].videos[1].posts.youtube.scheduled_at='2026-10-23T20:00';
      CLIPS.clips[0].videos.push({...structuredClone(CLIPS.clips[0].videos[1]),id:13,name:'Third edit'});
      CLIPS.month=new Date(2026,9,1);CLIPS.search='';CLIPS.artist='all';clipsRender();
    });
    const busy=page.locator('.clips-day[data-date="2026-10-23"]');
    assert.equal(await busy.locator('.clips-time-square').count(),4,'busy day shows every video as a time square');
    assert.equal(await busy.locator('.clips-tile').count(),0,'busy days start compact');
    const compactWrites=writes.length;
    await page.screenshot({path:path.join(output,'busy-day-compact.png')});
    for(const width of [1120,960,680,400]) {
      await page.setViewportSize({width,height:950});
      assert(await busy.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'compact squares fit their day at '+width);
      assert.equal(await busy.locator('.clips-time-square').count(),4,'no hidden videos at '+width);
    }
    await page.setViewportSize({width:1440,height:1000});
    await busy.locator('.clips-time-square[data-video-id="12"]').focus();await page.keyboard.press('Enter');
    assert.equal(await busy.locator('.clips-time-square').count(),3,'only clicked video expands');
    assert.equal(await busy.locator('.clips-tile').count(),1);
    assert.equal(writes.length,compactWrites,'expanding never changes social state');
    await page.evaluate(()=>clipsRender(true));
    assert.equal(await busy.locator('.clips-tile').count(),1,'refresh preserves expanded tile');
    await page.screenshot({path:path.join(output,'busy-day-expanded.png')});
    await chip(1,12,'2026-10-23','youtube').click();
    assert.equal(await page.evaluate(()=>CLIPS.videoId),12,'expanded socials open the correct video');
    await page.locator('.clips-detail-close').click();
    await busy.getByRole('button',{name:'Collapse clip',exact:true}).click();
    assert.equal(await busy.locator('.clips-time-square').count(),4,'collapse restores compact square');
    await page.evaluate(()=>{CLIPS.artist='Protest V';clipsRender();});
    assert.equal(await busy.locator('.clips-tile').count(),1,'artist filtering restores full card below threshold');
    await page.evaluate(()=>{CLIPS.artist='Stillwater Pace';clipsRender();});
    assert.equal(await busy.locator('.clips-time-square').count(),3,'exactly three visible clips are compact');
    await page.evaluate(()=>{CLIPS.clips[0].videos.pop();clipsRender();});
    assert.equal(await busy.locator('.clips-tile').count(),2,'exactly two visible clips stay full size');
    await page.evaluate(()=>{CLIPS.clips=window.beforeCompact;CLIPS.artist='all';clipsRender();});
    await page.getByLabel('Calendar month',{exact:true}).fill('2027-01');
    await page.getByLabel('Calendar month',{exact:true}).press('Tab');
    await page.waitForFunction(()=>CLIPS.month.getFullYear()===2027&&CLIPS.month.getMonth()===0);
    await page.getByRole('button',{name:'Previous month',exact:true}).click();
    assert.equal(await page.getByLabel('Calendar month',{exact:true}).inputValue(),'2026-12','previous crosses year boundary');
    await page.getByRole('button',{name:'Next month',exact:true}).click();
    assert.equal(await page.getByLabel('Calendar month',{exact:true}).inputValue(),'2027-01','next crosses year boundary');
    await page.getByRole('button',{name:'Today',exact:true}).click();
    assert(await page.evaluate(()=>CLIPS.month.getMonth()===new Date().getMonth()&&CLIPS.month.getFullYear()===new Date().getFullYear()),'Today restores the current month');
    // Every month-start weekday, leap-year boundaries, and month navigation.
    for (const [year, month] of [[2026, 1], [2026, 2], [2026, 3], [2026, 4], [2026, 5], [2026, 7], [2026, 9], [2028, 1]]) {
      await page.evaluate(([y, m]) => { CLIPS.month = new Date(y, m, 1); clipsRender(); }, [year, month]);
      assert(await page.locator('.clips-day.friday').evaluateAll(days => days.length >= 4 && days.length <= 6 && days.every(d => new Date(d.dataset.date + 'T12:00').getDay() === 5)), 'Friday classification follows real dates');
    }
    await page.getByRole('button', { name: 'Next month', exact: true }).click();
    assert.equal(await page.evaluate(() => CLIPS.month.getMonth()), 2);
    await page.evaluate(() => { CLIPS.month = new Date(2026, 9, 1); CLIPS.search = 'Quiet'; clipsRender(); });
    for (const width of [1280, 1120, 960, 680, 400]) {
      await page.setViewportSize({ width, height: 950 });
      await chip(1, 11, '2026-10-23', 'youtube').click();
      const panel = await page.locator('#clipsDetail').boundingBox();
      assert(panel.x >= -1 && panel.x + panel.width <= width + 1, 'details fit ' + width);
      assert(await page.locator('#clipsPanel').evaluate(e => e.scrollWidth <= e.clientWidth), 'tracker has no outer horizontal overflow at ' + width);
      if (width >= 1120) {
        const cal = await page.locator('.clips-cal').boundingBox();
        assert(cal.x + cal.width <= panel.x + 1, 'calendar and panel do not overlap at ' + width);
      }
      await page.screenshot({ path: path.join(output, `pass2-details-${width}.png`) });
      await page.locator('.clips-detail-close').click();
      assert.equal(await page.locator('#clipsSearch').inputValue(), 'Quiet');
    }
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#clipsPanel').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'launch');
    assert.deepEqual(errors, [], 'no browser errors');
    assert.deepEqual(external, [], 'no external services used');
    assert(writes.every(w => [11, 12].includes(w.video) && w.clip === 1), 'only the intended fixture video records were written');
    console.log('PASS: calendar/day-panel layouts, real Friday dates, native social icons and first/second clicks, keyboard toggles, date retention, per-video queues, failure/retry, synthetic media continuity, focus return, search preservation, 1440/1280/1120/960/680/400px. No live data used.');
    console.log('Screenshots: ' + output);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
