/* Dedicated Video Library: real browser/UI, synthetic API records and media only. */
const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.IRIS_BROWSER_OUTPUT || fs.mkdtempSync(path.join(require('os').tmpdir(), 'iris-gallery-'));
fs.mkdirSync(output, { recursive: true });
const post = (state, when) => ({ state, scheduled_at: when, posted_at: state === 'posted' ? when : '', planned_title: '', description: '', url: '' });
const v = (id, name, duration, posts = {}, extra = {}) => ({ id, name, duration, posts, filename: id + '.wav', exists: true,
  preferred: false, created_at: '2026-10-17 12:00:00', mtime: 1, size: 64044,
  status: Object.values(posts).some(p => p.state === 'scheduled') ? 'scheduled' : Object.values(posts).some(p => p.state === 'posted') ? 'posted' : 'unposted', ...extra });
const clips = [
  { id: 1, song_id: 101, title: 'The Quiet Between', artist: 'Stillwater Pace', version: 'v5', name: 'Chorus', song_release_date:'2026-12-04', videos: [
    v(11, 'Portrait edit', 28, { youtube: post('posted', '2026-10-23T18:00') }, { preferred: true }),
    v(12, 'Lyric edit', 28, { tiktok: post('scheduled', '2026-10-23T18:00') }),
  ] },
  { id: 2, song_id: 101, title: 'The Quiet Between', artist: 'Stillwater Pace', version: 'v5', name: 'Opening verse', videos: [v(21, 'Window light', 18)] },
  { id: 3, song_id: 102, title: 'The Quiet Between', artist: 'Stillwater Pace', version: 'v4.5+', name: 'Alternate chorus', videos: [v(31, 'Missing alternate visuals', null, { youtube: post('posted', '2026-10-24T18:00') }, { exists: false })] },
  { id: 4, song_id: 103, title: 'A Line in the Static', artist: 'Protest V', version: 'v5', name: 'First chorus', song_release_planned:true, videos: [
    v(41, 'Performance edit', 30, { youtube: post('scheduled', '2026-10-23T18:00') }, { preferred: true }),
    v(42, 'A longer visual version name without a thumbnail', 32),
  ] },
  { id: 5, song_id: 104, title: 'Legacy Days', artist: 'Unassigned', version: '', name: 'Old clip', videos: [], video: true,
    files: [{ name: 'legacy.wav', kind: 'video', matches: true, size: 64044 }] },
  { id: 6, song_id: 105, title: 'No Visuals Yet', artist: 'Amias Voss', version: 'v5', name: 'Sound only', videos: [], video: false },
].map(c => ({ code: 'c' + c.id, start: 48, end: 76, length: 28, status: 'cut', posts: {}, files: [], in_library: true,
  folder_exists: true, audio: true, video: true, lyrics_timed: true, notes: '', ready: false, updated_at: '2026-10-17 12:00:00', ...c }));
const css = ['iris/iris.css', 'iris/studio.css', 'iris/studio-browser.css', 'iris/clips.css', 'iris/editorial.css', 'iris/library-editorial.css', 'iris/releases-editorial.css', 'iris/studio-editorial.css', 'iris/compact-headers.css'];
const scripts = ['studio.js', 'studio-browser.js', 'studio-lyrics.js', 'studio-timeline.js', 'clips.js', 'clips-video-versions.js', 'clips-gallery.js', 'clips-autosave.js'];
const html = `<!doctype html><html><head><meta charset="utf-8">${css.map(f => `<link rel="stylesheet" href="/static/${f}">`).join('')}</head><body><button id="launch" onclick="openClipsVideos()">Video library</button><script>const audioEl=new Audio();const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const api=async(url,options={})=>{const r=await fetch(url,{headers:{'Content-Type':'application/json'},...options});const d=await r.json();if(!r.ok)throw Error(d.error||'Fixture failure');return d;};const distroKidLyrics=s=>s;const artistDot=a=>a==='Stillwater Pace'?'#55b9e9':a==='Protest V'?'#f570b6':'#beacf0';</script>${scripts.map(f => `<script src="/static/js/${f}"></script>`).join('')}</body></html>`;
const masthead=fs.readFileSync(path.join(root,'templates/index.html'),'utf8').match(/<header class="sidebar i-masthead"[\s\S]*?<\/header>/)[0];
const galleryHtml=html.replace('<body>',`<body><div id="appRoot" class="app">${masthead}</div>`).replace('<script src="/static/js/studio.js">','<script src="/static/js/workspace-navigation.js"></script><script src="/static/js/studio.js">');
const wav = Buffer.alloc(64044);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 32000; i++) wav.writeInt16LE(Math.round(1000 * Math.sin(i * .07)), 44 + i * 2);

(async () => {
  const browser = await chromium.launch(require('./_browser.cjs')());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }), errors = [], writes = [];
    // Keep the fixture's October plans in the future as the real date advances.
    await page.clock.setFixedTime(new Date('2026-10-17T12:00:00'));
    let failNext = false, holdNext = false, releaseHeld;
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      assert.equal(url.origin, 'http://iris.test', 'no external service used');
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: galleryHtml });
      if (url.pathname.startsWith('/static/')) {
        const file = path.resolve(root, '.' + url.pathname); assert(file.startsWith(path.join(root, 'static') + path.sep));
        return route.fulfill({ contentType: { '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf', '.woff2': 'font/woff2' }[path.extname(file)], body: fs.readFileSync(file) });
      }
      if (url.pathname.includes('/thumbnail')) {
        const id = +url.pathname.split('/')[5];
        if (id === 42) return route.fulfill({ status: 404, body: '' });
        const color = id === 12 ? '#805c70' : id === 41 ? '#5b304f' : '#334b62';
        return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="640" height="420" fill="${color}"/><circle cx="420" cy="100" r="66" fill="#ffffff30"/><path d="M0 320L140 80 340 270 450 160 640 340V420H0Z" fill="#111b2a"/></svg>` });
      }
      if (url.pathname.includes('/video/')) return route.fulfill({ contentType: 'audio/wav', body: wav });
      if (url.pathname === '/api/clips') {
        if (failNext) { failNext = false; return route.fulfill({ status: 503, json: { error: 'Fixture refresh failure' } }); }
        return route.fulfill({ json: { clips, root: 'fixture/clips', root_exists: true } });
      }
      const match = url.pathname.match(/^\/api\/clips\/(\d+)\/videos\/(\d+)(?:\/posts\/(\w+))?$/);
      if (match && ['PUT', 'PATCH'].includes(request.method())) {
        const clip = clips.find(c => c.id === +match[1]), video = clip.videos.find(v => v.id === +match[2]), payload = request.postDataJSON();
        writes.push({ clip: clip.id, video: video.id, key: match[3], payload });
        if (holdNext) { holdNext = false; await new Promise(resolve => { releaseHeld = resolve; }); }
        if (match[3]) video.posts[match[3]] = payload;
        else {
          if (payload.preferred) clip.videos.forEach(v => { v.preferred = false; });
          Object.assign(video, payload);
        }
        const active = Object.values(video.posts).filter(p => p.state === 'posted' || p.state === 'scheduled' && p.scheduled_at);
        video.status = active.some(p => p.state === 'scheduled') ? 'scheduled' : active.length ? 'posted' : 'unposted';
        return route.fulfill({ json: { clip } });
      }
      return route.fulfill({ status: 404, json: { error: 'Unexpected fixture request: ' + url.pathname } });
    });
    const card = key => page.locator(`.clips-gallery-card[data-gallery-key="${key}"]`);
    const idle = () => page.waitForFunction(() => !CLIPS_AUTO.busy && [...CLIPS_AUTO.entries.values()].every(e => !e.dirty && !e.sending));
    const open = async key => { if (!await page.locator('#clipsPlat-' + key).evaluate(e => e.open)) await page.locator('#clipsPlat-' + key + '>summary').click(); };
    await page.goto('http://iris.test'); await page.locator('#launch').click();
    await page.waitForSelector('.clips-gallery-card',{state:'attached'});
    await page.locator('#videosModeBtn').click();
    assert.equal(await page.getByLabel('Viewer layout',{exact:true}).inputValue(),'songs','viewer defaults to collapsed song boxes');
    assert(await page.locator('.clips-gallery-song').evaluateAll(nodes=>nodes.length===4&&nodes.every(e=>!e.open)));
    assert.equal(await page.locator('#clipsGallerySong-101 .clips-gallery-song-count').innerText(),'3 clips','song box counts every video across sound clips');
    assert.equal(await page.locator('#clipsGallerySong-102 .clips-gallery-song-count').innerText(),'1 clip','same-title recordings keep their own counts');
    await page.screenshot({path:path.join(output,'clip-viewer-song-boxes.png')});
    await page.getByLabel('Viewer layout',{exact:true}).selectOption('grid');
    await page.waitForSelector('.clips-viewer-grid');
    assert.equal(await page.locator('#videosModeBtn').getAttribute('aria-current'),'page','viewer is its own active section');
    assert.equal(await page.locator('.clips-gallery-preview:visible').count(),7,'viewer starts with all thumbnails visible');
    assert.equal(await page.locator('#clipsMiniPlayer').count(),0,'opening viewer does not autoplay');
    assert.match(await card('1:11').locator('.clips-gallery-song-release').innerText(),/Song release.*Dec 4, 2026/);
    assert.equal(await card('4:41').locator('.clips-gallery-song-release').innerText(),'Release planned · No date yet');
    assert.equal(await card('5:clip').locator('.clips-gallery-song-release').innerText(),'No release plans yet');
    await page.screenshot({path:path.join(output,'clip-viewer-grid.png'),fullPage:true});
    await page.setViewportSize({width:400,height:850});
    assert(await page.locator('#clipsPanel').evaluate(e=>e.scrollWidth<=e.clientWidth),'thumbnail grid fits narrow windows');
    await page.screenshot({path:path.join(output,'clip-viewer-grid-400.png')});
    await page.setViewportSize({width:1440,height:1050});
    await page.evaluate(()=>{
      CLIPS.clips.forEach(c=>{c.song_release_date=c.song_id===101?'2026-12-04':c.song_id===102?'2026-10-02':'';});
      CLIPS.clips.find(c=>c.id===2).updated_at='2099-01-01 12:00:00';
    });
    const keys=()=>page.locator('.clips-viewer-grid .clips-gallery-card').evaluateAll(nodes=>nodes.map(e=>e.dataset.galleryKey));
    const orderBy=async sort=>{await page.locator('#clipsSort').selectOption(sort);return keys();};
    await page.evaluate(()=>{
      CLIPS.clips.find(c=>c.id===1).videos.find(v=>v.id===11).created_at='2026-10-30 12:00:00';
      CLIPS.clips.find(c=>c.id===4).videos.find(v=>v.id===42).created_at='2026-10-01 12:00:00';
    });
    assert.equal((await orderBy('added_newest'))[0],'1:11','added sort ignores a later edit to an older clip');
    assert.equal((await keys()).at(-1),'5:clip','unknown added date stays last');
    assert.equal(await card('1:11').locator('.clips-gallery-added time').getAttribute('datetime'),'2026-10-30T12:00:00.000Z');
    assert.match(await card('1:11').locator('.clips-gallery-added').innerText(),/Added .*2026/);
    assert.equal(await card('5:clip').locator('.clips-gallery-added').innerText(),'Added date unavailable');
    assert.equal((await orderBy('added_oldest'))[0],'4:42','oldest added uses original video registration time');
    assert.equal((await keys()).at(-1),'5:clip','unknown added date stays last in either direction');
    assert.equal((await orderBy('title'))[0],'4:41','title sort uses displayed song title');
    assert.equal((await orderBy('artist'))[0],'4:41','artist sort orders displayed artist');
    assert.equal((await orderBy('duration'))[0],'4:42','length sort orders all thumbnails globally');
    assert.equal((await orderBy('release'))[0],'3:31','release sort uses the song release date, including past dates');
    assert.equal((await orderBy('releaseNewest'))[0],'1:11','latest release first uses source song date');
    assert.equal((await keys()).at(-1),'5:clip','undated songs stay last in latest release sort');
    assert.equal((await orderBy('recent'))[0],'2:21','recent edits take precedence over video creation date');
    await page.getByLabel('Viewer layout',{exact:true}).selectOption('songs');
    assert.equal(await page.locator('.clips-gallery-song').first().getAttribute('data-song-id'),'101','grouped mode follows the same selected order');
    assert(await page.locator('.clips-gallery-song').evaluateAll(nodes=>nodes.every(e=>!e.open)),'all song collections start collapsed');
    await page.screenshot({path:path.join(output,'video-library-collapsed.png')});
    for(const summary of await page.locator('.clips-gallery-song > summary').all())await summary.click();
    assert.equal(await page.locator('#clipsHeading').innerText(), 'Clip viewer');
    assert.equal(await page.locator('.clips-gallery-card').count(), 7, 'every version, missing record, and legacy video is reachable');
    assert.equal(await page.locator('.clips-gallery-song').count(), 4);
    assert.equal(await page.locator('#clipsGallerySong-101 .clips-gallery-card').count(), 3, 'all sound clips share their source song collection');
    assert.equal(await page.locator('#clipsGallerySong-102 .clips-gallery-card').count(), 1, 'same-title recording stays separate by song ID');
    assert.equal(await card('3:31').locator('.clips-gallery-preview').isDisabled(), true);
    await page.waitForSelector('.clips-gallery-preview.thumbnail-missing');
    const aligned=await page.locator('#clipsGallerySong-101 .clips-gallery-preview').evaluateAll(nodes=>nodes.map(e=>e.getBoundingClientRect().toJSON()));
    assert(aligned.every(b=>Math.abs(b.top-aligned[0].top)<1&&Math.abs(b.height-aligned[0].height)<1),'video previews share one aligned row and uniform size');
    await page.screenshot({ path: path.join(output, 'pass3-video-library.png'), fullPage: true });
    await page.locator('#clipsGallerySong-101>summary').click();
    assert.equal(await page.locator('#clipsGallerySong-101').evaluate(e => e.open), false);
    await page.locator('#clipsRefresh').click();
    assert.equal(await page.locator('#clipsGallerySong-101').evaluate(e => e.open), false, 'refresh retains collapsed collections');
    await page.locator('#clipsGallerySong-101>summary').click();
    await page.locator('#clipsSearch').fill('Window light');
    assert.equal(await page.locator('.clips-gallery-card').count(), 1, 'video-name search');
    assert.equal(await page.locator('#clipsGallerySong-101 .clips-gallery-song-count').innerText(),'1 of 3 clips','filter keeps the full song count visible');
    await page.locator('#clipsSearch').fill('');
    await page.locator('.clips-artist').filter({ hasText: 'Protest V' }).click();
    assert.equal(await page.locator('.clips-gallery-card').count(), 2);
    await page.locator('.clips-artist').filter({ hasText: 'All artists' }).click();
    await page.locator('#clipsPlatform').selectOption('posted:youtube');
    assert.equal(await card('1:11').count(), 1);
    assert.equal(await card('1:12').count(), 0, 'a sibling video does not inherit another version’s platform filter match');
    assert.equal(await page.locator('.clips-gallery-card').count(), 2);
    await page.locator('#clipsPlatform').selectOption('all');
    await page.locator('#clipsCounts button').filter({ hasText: /^Needs attention/ }).click();
    assert.equal(await page.locator('.clips-gallery-card').count(), 1, 'missing-video attention targets that version');
    await page.locator('#clipsCounts button').filter({ hasText: /^Needs attention/ }).click();
    await page.locator('#clipsSort').selectOption('duration');
    assert.equal(await page.locator('#clipsGallerySong-103 .clips-gallery-card').first().getAttribute('data-gallery-key'), '4:42');
    await page.locator('#clipsSort').selectOption('title');
    await card('1:12').locator('.clips-gallery-preview').click();
    assert.equal(await page.evaluate(() => CLIPS_PLAYER.videoId), 12, 'mini preview uses clicked video, not preferred sibling');
    assert(await page.locator('#clipsDetail').isHidden(), 'watching does not open posting details');
    await page.waitForFunction(() => !document.getElementById('clipsMiniVideo').paused);
    assert.equal(await card('1:12').locator('#clipsMiniVideo').count(),1,'video plays inside its own thumbnail card');
    assert.equal(await page.locator('#clipsMiniPlayer[role="dialog"]').count(),0,'playback creates no window or dialog');
    assert.equal(await card('1:12').locator('.clips-gallery-preview').isVisible(),false);
    await page.locator('#clipsMiniVideo').evaluate(v=>{window.expandingVideo=v;v.volume=.31;});
    const miniWidth=(await page.locator('#clipsMiniPlayer').boundingBox()).width;
    await page.locator('#clipsViewerExpand').click();
    assert((await page.locator('#clipsMiniPlayer').boundingBox()).width>miniWidth*1.5,'expand grows video within the song grid');
    assert(await page.evaluate(()=>document.getElementById('clipsMiniVideo')===window.expandingVideo&&expandingVideo.volume===.31),'expanding preserves the playing media element');
    await page.screenshot({path:path.join(output,'clip-viewer-inline-expanded.png')});
    await page.locator('#clipsViewerExpand').click();
    await page.locator('#clipsSort').selectOption('added_newest');
    assert(await page.evaluate(()=>document.getElementById('clipsMiniVideo')===window.expandingVideo),'sorting preserves the inline video');
    await page.locator('#clipsGallerySong-101 > summary').click();
    assert(await page.locator('#clipsMiniVideo').evaluate(v=>v.paused),'collapsing song pauses its video');
    await page.locator('#clipsGallerySong-101 > summary').click();
    await page.setViewportSize({width:400,height:700});
    assert(await page.locator('#clipsMiniPlayer').evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}),'inline video fits narrow window');
    await page.setViewportSize({width:1440,height:1050});
    await page.locator('#clipsMiniVideo').evaluate(v => { v.pause(); v.volume = .29; window.testVideo = v; });
    await card('1:12').locator('.clips-gallery-name').click();
    await page.waitForFunction(() => !document.getElementById('clipsMiniVideo').paused);
    assert(await page.evaluate(() => document.getElementById('clipsMiniVideo') === window.testVideo && testVideo.volume === .29), 'reopening the same preview resumes its existing player/volume');
    await page.keyboard.press('Escape');assert.equal(await page.locator('#clipsMiniPlayer').count(),0);assert.equal(await page.locator('#clipsPanel').count(),1,'Escape closes preview without leaving the library');
    assert(await card('1:12').locator('.clips-gallery-preview').evaluate(e=>e===document.activeElement));
    await card('1:12').locator('.clips-gallery-name').click();
    assert.equal(await page.evaluate(()=>CLIPS_PLAYER.videoId),12,'video name opens the mini player');
    await page.locator('#clipsMiniPlayer').getByRole('button', { name:'Posting plan', exact:false }).click();
    assert.equal(await page.locator('#clipsMiniPlayer').count(),0);
    await open('youtube');
    await page.locator('#clipsDescription-youtube').fill('Caption for this lyric version only');
    await idle();
    assert.equal(clips[0].videos[1].posts.youtube.description, 'Caption for this lyric version only');
    assert.equal(clips[0].videos[0].posts.youtube.description, '');
    assert.equal(await page.locator('.clips-video-versions').evaluate(e=>e.open),false,'detail video versions start collapsed');
    await page.locator('.clips-detail-extras > summary').click();
    await page.locator('.clips-video-versions > summary').click();
    const edit = page.locator('.clips-video-more'); if (!await edit.evaluate(e => e.open)) await edit.locator('summary').click();
    await page.locator('#clipsVideoName').fill('Lyric edit renamed'); await idle();
    assert.equal(await card('1:12').locator('.clips-gallery-name').innerText(), 'SP\nThe Quiet Between','card keeps song identity after a video rename');
    await page.getByRole('button', { name: 'Make preferred', exact: true }).click(); await idle();
    assert.equal(clips[0].videos[1].preferred, true);
    assert.equal(await card('1:12').locator('.clips-gallery-preferred').count(), 0,'preferred badge stays out of simple cards');
    assert.equal(await card('1:11').locator('.clips-gallery-preferred').count(), 0);
    assert.equal(await page.evaluate(() => CLIPS.videoId), 12);
    holdNext = true;
    await page.locator('#clipsDescription-youtube').fill('A pending caption for the lyric video');
    await page.waitForFunction(() => clipsAutoEntry('post', 'youtube').sending);
    await card('1:11').locator('.clips-gallery-preview').click();
    await page.locator('#clipsMiniPlayer').getByRole('button',{name:'Posting plan',exact:false}).click();
    await open('youtube');
    await page.locator('#clipsDescription-youtube').fill('Independent portrait caption');
    releaseHeld(); await idle();
    assert.equal(clips[0].videos[1].posts.youtube.description, 'A pending caption for the lyric video');
    assert.equal(clips[0].videos[0].posts.youtube.description, 'Independent portrait caption');
    await page.locator('.clips-detail-close').click();
    assert(await card('1:11').locator('.clips-gallery-preview').evaluate(e => e === document.activeElement), 'close returns focus to the matching gallery card');
    await card('3:31').locator('.clips-gallery-name').click();
    assert.equal(await page.locator('#clipsVideo').count(), 0, 'missing file is not replaced by an unrelated video');
    assert.match(await page.locator('.clips-why').innerText(), /file is missing/);
    await page.locator('.clips-detail-close').click();
    await page.evaluate(()=>clipsGalleryShowClip(2));
    assert.equal(await page.evaluate(() => CLIPS.view), 'list');
    assert.equal(await page.evaluate(() => CLIPS.selectedClipId), 2, 'sound-clip link selects the card’s exact source');
    await page.locator('#clipsView-calendar').click();
    await page.evaluate(() => { CLIPS.month = new Date(2026, 9, 1); clipsRender(); });
    const timeSquare=page.locator('.clips-time-square[data-clip-id="1"][data-video-id="12"]');
    if(await timeSquare.count())await timeSquare.click();
    await page.locator('.clips-tile[data-clip-id="1"][data-video-id="12"]').click();
    await page.locator('.clips-detail-extras > summary').click();
    await page.getByRole('button', { name: 'All videos for this song', exact: false }).click();
    assert.equal(await page.locator('.clips-gallery-song').count(), 1);
    assert.equal(await page.locator('.clips-gallery-card').count(), 3, 'calendar link includes every sound clip of this recording');
    await page.getByRole('button', { name: 'All songs', exact: true }).click();
    assert.equal(await page.locator('.clips-gallery-card').count(), 7);
    failNext = true; await page.locator('#clipsRefresh').click();
    assert.equal(await page.locator('#clipsMessage').innerText(), 'Fixture refresh failure');
    assert.equal(await page.locator('.clips-gallery-card').count(), 7, 'failed refresh retains gallery records');
    for (const width of [1280, 1120, 960, 680, 400]) {
      await page.setViewportSize({ width, height: 950 });
      await card('1:11').locator('.clips-gallery-name').click();
      assert(await page.locator('#clipsDetail').isHidden());
      assert(await page.locator('#clipsPanel').evaluate(e => e.scrollWidth <= e.clientWidth), 'gallery has no outer overflow at ' + width);
      await page.screenshot({ path: path.join(output, `pass3-video-details-${width}.png`) });
      await page.locator('#clipsMiniPlayer [aria-label="Stop video"]').click();
    }
    await page.locator('#clipsSearch').fill('no matching video');
    assert.match(await page.locator('.clips-empty h2').innerText(), /No videos match/);
    await page.evaluate(() => { CLIPS.clips = []; CLIPS.search = ''; clipsRender(); });
    assert.match(await page.locator('.clips-empty h2').innerText(), /starts here/);
    await page.getByRole('button', { name: 'Back to Iris', exact: true }).click();
    await page.evaluate(() => openClips());
    assert.equal(await page.evaluate(() => CLIPS.view), 'calendar', 'normal tracker entry returns to Calendar after video browsing');
    assert.deepEqual(errors, [], 'no browser errors');
    assert(writes.every(w => w.clip === 1 && [11, 12].includes(w.video)), 'writes target only the intended fixture video IDs');
    console.log('PASS: default-collapsed song collections, aligned previews, thumbnail grid, inline playback and expansion without a window, viewport/resize bounds, artist/song/version identity, filters/search, refresh, playback continuity, rename/preferred, queued posting isolation, calendar/source links, focus, empty/error states, 1440/1280/1120/960/680/400px. Fixture data only.');
    console.log('Screenshots: ' + output);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
