/* Render the real app template/scripts with intercepted fixture APIs only.
   No live server, database, media library, phone, or external request is used. */
const fs = require('fs'), path = require('path'), os = require('os');
const assert = require('assert/strict');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.IRIS_BROWSER_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'iris-shell-'));
fs.mkdirSync(output, { recursive: true });
const songs = [
  { id: 1, title: 'The Quiet Between', assigned_artist: 'Stillwater Pace', release_date: '2026-10-16', state: 'out' },
  { id: 2, title: 'A Line in the Static', assigned_artist: 'Protest V', release_date: '2026-10-23', state: 'scheduled' },
  { id: 3, title: 'Where the Light Goes', assigned_artist: 'Amias Voss', release_date: null, state: 'planned' },
].map(song => ({ ...song, version: 'v5', review_status: 'active', is_standout: 1,
  audio_file_present: false, is_archived: 0, is_favorite: 0, release_tracking_enabled: 1,
  clip_count: 0, location: 'library', lyrics: '[Verse]\nAn illustrative lyric line',
  style_description: 'Illustrative style', source_account: 'Test fixture', explicit: false }));
const board = { songs, today: '2026-10-17', ready: {}, next_open: {},
  slots: { 'Stillwater Pace': 1, 'Protest V': 1, 'Amias Voss': 0, Neutral: 0 },
  runway: { first_friday: '2026-10-23', through: '2026-10-23', fridays: 0 } };
const template = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8')
  .replace(/\{\{ url_for\('static', filename='([^']+)'(?:,\s*[^)]*)?\) \}\}/g, '/static/$1');

(async () => {
  const browser = await chromium.launch(require('./_browser.cjs')());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [], unexpected = [], writes = [], external = [];
    let queueHasSongs = process.env.IRIS_LIBRARY_NAV_ONLY === '1';
    let attentionCount=0;
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== 'http://iris.test') { external.push(url.href); return route.abort(); }
      if (request.method() !== 'GET') { writes.push(url.pathname); return route.fulfill({ status: 405, json: { error: 'Fixture is read only' } }); }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: template });
      if (url.pathname.startsWith('/static/')) {
        const target = path.resolve(root, '.' + url.pathname);
        if (!target.startsWith(path.join(root, 'static') + path.sep) || !fs.existsSync(target)) return route.fulfill({ status: 404, body: '' });
        const type = { '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(target)] || 'application/octet-stream';
        return route.fulfill({ contentType: type, body: fs.readFileSync(target) });
      }
      if (url.pathname === '/api/clips/attention') return route.fulfill({json:{overdue:attentionCount}});
      let data;
      if (url.pathname === '/api/stats') data = { folder_counts: { library: 3 }, release_tracked: 3, unreviewed: 1, reviewed_today: {}, reviewed_all_time: {}, all_by_artist: [] };
      else if (url.pathname === '/api/releases/board') data = board;
      else if (url.pathname === '/api/startup_report') data = { status: 'none' };
      else if (url.pathname === '/api/phone_sync/status') data = { state: 'no_adb', trash_count: 0 };
      else if (url.pathname === '/api/phone/trash') data = { songs: [] };
      else if (/^\/api\/songs\/\d+\/suno_candidates$/.test(url.pathname)) data = [];
      else if (url.pathname === '/api/songs') {
        const query = (url.searchParams.get('search') || '').toLowerCase();
        const selected = songs.filter(song => !query || song.title.toLowerCase().includes(query));
        data = { songs: selected, total: selected.length };
      } else if (/^\/api\/songs\/\d+$/.test(url.pathname)) data = songs.find(song => song.id === +url.pathname.split('/').pop());
      else if (url.pathname === '/api/review_queue') data = queueHasSongs ? { songs: [{ ...songs[0], review_status:'unreviewed', release_tracking_enabled:0, audio_file_present:1 }], total:1 } : { songs: [], total: 0 };
      else if (url.pathname === '/api/review/undo') data = { available: false };
      else if (url.pathname === '/api/studio/projects') data = { projects: [] };
      else if (url.pathname === '/api/clips') data = { clips: [], root: 'fixture/clips', root_exists: true };
      else { unexpected.push(url.pathname); return route.fulfill({ status: 404, json: { error: 'Unstubbed fixture route' } }); }
      return route.fulfill({ json: data });
    });
    await page.goto('http://iris.test');
    await page.waitForFunction(() => R.board && !document.getElementById('startupScreen'));
    if (process.env.IRIS_HISTORY_ONLY === '1') {
      const mouse = await page.context().newCDPSession(page);
      const clickSide = async button => {
        await mouse.send('Input.dispatchMouseEvent', {type:'mousePressed', x:20, y:20, button, buttons:button === 'back' ? 8 : 16, clickCount:1});
        await mouse.send('Input.dispatchMouseEvent', {type:'mouseReleased', x:20, y:20, button, buttons:0, clickCount:1});
      };
      const settled = () => page.waitForFunction(() => IRIS_HISTORY.ready && !IRIS_HISTORY.depth && !IRIS_HISTORY.applying && !IRIS_HISTORY.correcting);
      const sideButton = async (button, check) => {
        await settled();
        await clickSide(button);
        await page.waitForFunction(check);
        await settled();
      };
      await settled();
      const initialTab = await page.evaluate(() => R.status);
      await page.evaluate(() => { setReleaseTimelineView('Unscheduled'); renderReleaseBoard(); });
      await sideButton('back', () => R.status !== 'Unscheduled');
      assert.equal(await page.evaluate(() => R.status), initialTab, 'Back restores the previous Releases tab');
      await sideButton('forward', () => R.status === 'Unscheduled');
      await page.evaluate(() => openSongSheet(2));
      await page.waitForSelector('#songSheet');
      await sideButton('back', () => !document.getElementById('songSheet'));
      await sideButton('forward', () => !!document.getElementById('songSheet'));
      await page.evaluate(() => closeSongSheet());
      await page.evaluate(() => setMode('library'));
      await page.locator('#headerSearchInput').fill('Quiet');
      await page.waitForFunction(() => S.songs.length === 1 && S.search === 'Quiet');
      await page.evaluate(() => selectSong(1));
      await settled();
      await page.getByRole('button', {name:'Edit metadata', exact:true}).click();
      await page.waitForSelector('#ef-title');
      await page.locator('#ef-title').fill('Unsaved title');
      let discard = false;
      page.on('dialog', dialog => discard ? dialog.accept() : dialog.dismiss());
      const editorIndex = await page.evaluate(() => IRIS_HISTORY.index);
      await clickSide('back');
      await page.waitForFunction(index => !IRIS_HISTORY.applying && !IRIS_HISTORY.correcting && history.state.irisIndex === index, editorIndex);
      assert.equal(await page.locator('#ef-title').inputValue(), 'Unsaved title', 'cancel keeps the editor draft');
      discard = true;
      await sideButton('back', () => !document.getElementById('ef-title') && document.getElementById('detailInner').dataset.songSurfaceId === '1');
      await sideButton('forward', () => !!document.getElementById('ef-title'));
      assert.equal(await page.locator('#ef-title').inputValue(), songs[0].title, 'forward opens the latest saved info');
      await sideButton('back', () => !document.getElementById('ef-title'));
      await sideButton('back', () => !document.getElementById('appRoot').classList.contains('detail-open'));
      await sideButton('back', () => S.search === '');
      await sideButton('back', () => document.getElementById('appRoot').classList.contains('release-mode'));
      await sideButton('forward', () => !document.getElementById('appRoot').classList.contains('release-mode'));
      await sideButton('forward', () => S.search === 'Quiet');
      assert.equal(await page.locator('#headerSearchInput').inputValue(), 'Quiet', 'Forward restores the Library search');
      await page.evaluate(() => openClips());
      await page.waitForSelector('#clipsPanel');
      await settled();
      await sideButton('back', () => !document.getElementById('clipsPanel'));
      await sideButton('forward', () => !!document.getElementById('clipsPanel'));
      await page.evaluate(() => clipsSetView('videos'));
      await settled();
      await sideButton('back', () => !!document.getElementById('clipsPanel') && CLIPS.view === 'calendar');
      await sideButton('forward', () => !!document.getElementById('clipsPanel') && CLIPS.view === 'videos');
      await page.evaluate(() => openStudio());
      await page.waitForSelector('#studioPanel');
      await settled();
      await page.evaluate(() => { STUDIO.dirty = true; });
      discard = false;
      const studioIndex = await page.evaluate(() => IRIS_HISTORY.index);
      await clickSide('back');
      await page.waitForFunction(index => !IRIS_HISTORY.applying && !IRIS_HISTORY.correcting && history.state.irisIndex === index, studioIndex);
      assert(await page.locator('#studioPanel').count(), 'cancel keeps unsaved Studio changes open');
      discard = true;
      await sideButton('back', () => !!document.getElementById('clipsPanel') && !document.getElementById('studioPanel'));
      await sideButton('forward', () => !!document.getElementById('studioPanel'));
      await page.keyboard.press('Alt+ArrowLeft');
      await page.waitForFunction(() => !!document.getElementById('clipsPanel') && !IRIS_HISTORY.applying);
      await page.evaluate(() => history.forward());
      await page.waitForFunction(() => !!document.getElementById('studioPanel') && !IRIS_HISTORY.applying);
      await settled();
      await sideButton('back', () => !!document.getElementById('clipsPanel'));
      await page.evaluate(() => setMode('release'));
      await settled();
      assert.equal(await page.evaluate(() => IRIS_HISTORY.index), await page.evaluate(() => IRIS_HISTORY.max), 'new navigation replaces the forward branch');
      assert.equal(writes.length, 0, 'navigation never saves or repeats a mutation');
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpected, []);
      assert.deepEqual(external, []);
      console.log('PASS: mouse Back/Forward, detail/editor history, discard cancellation, Clips/Studio, Alt arrows, native browser history and forward branch replacement. Fixture data only.');
      return;
    }
    const enterClipsWorkspace=async kind=>{
      await page.locator('#clipsModeBtn').click();await page.waitForSelector('#clipsPanel');
      if(kind==='studio'){await page.locator('#clipsOpenStudio').click();await page.waitForSelector('#studioPanel');}
      if(kind==='videos'){await page.locator('#videosModeBtn').click();await page.waitForFunction(()=>CLIPS.view==='videos');}
    };
    if(process.env.IRIS_LIBRARY_NAV_ONLY === '1'){
      assert.deepEqual(await page.locator('.i-masthead .workspace-btn .btn-name').allTextContents(),['Releases','Clip Calendar','Clip Viewer','Review']);
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');
      assert(await page.locator('#reviewPanel').isVisible(),'Review enters the queue when songs are waiting');
      await page.locator('#libraryModeBtn').click();assert(await page.locator('#reviewPanel').isVisible(),'active Review keeps the current review view');
      await page.getByRole('tab',{name:/^All songs/}).click();await page.waitForSelector('.i-lib-row');
      await page.locator('#headerSearchInput').fill('Quiet');await page.waitForFunction(()=>S.search==='Quiet'&&S.songs.length===1);
      await page.locator('#reviewQueueBtn').click();await page.waitForSelector('.i-rv-song');
      assert.equal(await page.evaluate(()=>Q.songs[0].id),1,'review position survives All Songs');
      for(const [kind,panel] of [['calendar','clipsPanel'],['videos','clipsPanel'],['studio','studioPanel']]){
        await enterClipsWorkspace(kind);
        assert.equal(await page.locator(kind==='videos'?'#videosModeBtn':'#clipsModeBtn').getAttribute('aria-current'),'page');
        assert(await page.locator('#phoneSyncBtn').isVisible(),'Phone Sync is available in '+kind);
        if(panel==='studioPanel'){
          await page.evaluate(()=>STUDIO.dirty=true);
          page.once('dialog',d=>d.dismiss());await page.locator('#libraryModeBtn').click();
          assert.equal(await page.locator('#studioPanel').count(),1,'canceling navigation keeps unsaved Studio open');
          page.once('dialog',d=>d.accept());
        }
        await page.locator('#libraryModeBtn').click();await page.waitForSelector('#'+panel,{state:'detached'});
        await page.waitForSelector('.i-rv-song');assert(await page.locator('#reviewPanel').isVisible(),'Review closes '+panel+' before showing the queue');
        assert.equal(await page.locator('#libraryModeBtn').getAttribute('aria-current'),'page');
        await page.getByRole('tab',{name:/^All songs/}).click();await page.waitForSelector('.i-lib-row');
        assert.equal(await page.evaluate(()=>S.search),'Quiet','All Songs filter survives '+kind);
      }
      for(const kind of ['calendar','videos','studio']){
        await enterClipsWorkspace(kind);await page.locator('#irisHomeBtn').click();
        await page.waitForSelector('#clipsPanel,#studioPanel',{state:'detached'});
        assert(await page.locator('#releasePanel').isVisible(),'Iris logo returns to Releases from '+kind);
        assert.equal(await page.locator('#releaseModeBtn').getAttribute('aria-current'),'page');
      }
      queueHasSongs=false;
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-lib-row');
      assert(!(await page.locator('#reviewPanel').isVisible()),'empty queue opens the full Library directly');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(writes,[]);assert.deepEqual(external,[]);
      console.log('PASS: three-section navigation, Review/All Songs with filters and position preserved, nested Video Library/Studio, active sections, Phone Sync access, logo navigation, unsaved Studio guard, empty queue fallback. Fixture data only.');return;
    }
    assert.equal(await page.evaluate(() => R.status), 'Released', 'launch stays on Releases / Out');
    assert(await page.locator('#releaseModeBtn').evaluate(e => e.classList.contains('active')));
    await page.evaluate(() => document.fonts.ready);
    assert(await page.evaluate(() => document.fonts.check('400 58px "Bodoni Moda"')), 'display font loads locally');
    assert.equal(await page.evaluate(() => document.querySelector('.i-masthead').getBoundingClientRect().width), 1440);
    const navOrder = await page.locator('.i-masthead .workspace-btn').evaluateAll(nodes => nodes.map(e => ({ id: e.id, x: e.getBoundingClientRect().x })));
    assert.equal(navOrder[1].id,'clipsModeBtn','Clip Calendar is second in DOM and keyboard order');
    const brandBox=await page.locator('.i-masthead .sidebar-top').boundingBox();
    const sectionBox=await page.locator('.i-masthead .nav-scroll').boundingBox();
    const phoneBox=await page.locator('.i-phone-topbar').boundingBox();
    assert(sectionBox.x>=brandBox.x+brandBox.width&&sectionBox.x<brandBox.x+brandBox.width+35,'section tabs sit directly beside the brand on the left');
    assert(phoneBox.x>1000&&phoneBox.x>=sectionBox.x+sectionBox.width,'Phone Sync stays on the right');
    assert(await page.locator('#clipsNavAlert').isHidden(),'no overdue plans means no badge');
    attentionCount=2;await page.evaluate(()=>clipsRefreshAttention());
    await page.waitForFunction(()=>!document.getElementById('clipsNavAlert').hidden);
    assert.match(await page.locator('#clipsModeBtn').getAttribute('aria-label'),/2 overdue clips/);
    assert.equal(await page.locator('#clipsNavAlert').evaluate(e=>getComputedStyle(e).animationName),'clips-alert-pulse','badge slowly pulses');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('#clipsNavAlert').evaluate(e=>getComputedStyle(e).animationName),'none','reduced motion keeps a static badge');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.screenshot({path:path.join(output,'calendar-overdue-notification.png')});
    attentionCount=0;await page.evaluate(()=>clipsRefreshAttention());
    await page.waitForFunction(()=>document.getElementById('clipsNavAlert').hidden);
    assert.deepEqual([...navOrder].sort((a, b) => a.x - b.x).map(e => e.id), navOrder.map(e => e.id), 'visual navigation order matches keyboard/DOM order');
    await page.screenshot({ path: path.join(output, 'pass1-releases-1440.png') });
    await page.locator('#libraryModeBtn').click();
    await page.waitForSelector('.i-lib-row');
    assert.equal(await page.locator('.i-lib-row').count(), 3);
    await page.locator('#headerSearchInput').fill('Quiet');
    await page.waitForFunction(() => S.songs.length === 1 && S.search === 'Quiet');
    await page.locator('.i-lib-row').click();
    await page.waitForFunction(() => S.selectedId === 1);
    await page.screenshot({ path: path.join(output, 'pass1-library-1440.png') });
    await enterClipsWorkspace('studio');
    await page.waitForSelector('#studioPanel');
    assert.equal(await page.evaluate(() => S.search), 'Quiet', 'opening Studio retains Library search');
    await page.getByRole('button', { name: 'Back to Iris', exact: true }).click();
    assert.equal(await page.locator('#studioPanel').count(), 0);
    await page.locator('#clipsModeBtn').click();
    await page.waitForSelector('#clipsPanel');
    assert.equal(await page.evaluate(() => CLIPS.view), 'calendar', 'Clip Tracker opens on Calendar');
    assert.equal(await page.locator('#clipsView-calendar').getAttribute('class'), 'on');
    await page.getByRole('button', { name: 'Back to Iris', exact: true }).click();
    await enterClipsWorkspace('videos');
    assert.equal(await page.evaluate(() => CLIPS.view), 'videos', 'Videos opens the dedicated gallery view');
    await page.getByRole('button', { name: 'Back to Iris', exact: true }).click();
    await page.locator('#reviewQueueBtn').click();
    assert(await page.locator('#libraryPanel').isVisible(),'empty queue keeps All Songs visible');
    await page.locator('#releaseModeBtn').click();
    assert.equal(await page.locator('#reviewPanel').isVisible(), false);
    await page.locator('#libraryModeBtn').click();
    assert.equal(await page.evaluate(() => S.search), 'Quiet', 'Library state survives workspace changes');
    for (const width of [960, 680, 400]) {
      await page.setViewportSize({ width, height: 950 });
      const nav = await page.locator('.i-masthead').boundingBox();
      for (const id of ['releaseModeBtn', 'clipsModeBtn', 'videosModeBtn', 'libraryModeBtn']) {
        const b = await page.locator('#' + id).boundingBox();
        assert(b && b.x >= 0 && b.x + b.width <= width + 1 && b.y >= nav.y && b.y + b.height <= nav.y + nav.height + 1, `${id} fits at ${width}px`);
      }
      if (width < 780) {
        await page.locator('.i-lib-row').first().click();
        assert(await page.locator('#detailPanel').isVisible(), 'narrow selected-song details remain reachable');
        await page.locator('#detailClose').click();
        assert(!(await page.locator('#detailPanel').isVisible()), 'narrow details close back to the list');
      }
      await page.locator('#releaseModeBtn').click();
      await page.screenshot({ path: path.join(output, `pass1-releases-${width}.png`) });
      const overflow = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
        elements: [...document.querySelectorAll('body *')].filter(e => {
          const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1);
        }).slice(0, 12).map(e => ({ tag: e.tagName, cls: e.className, right: e.getBoundingClientRect().right })) }));
      assert(overflow.scroll <= width, 'no document overflow: ' + JSON.stringify(overflow));
      await page.locator('#libraryModeBtn').click();
    }
    await page.evaluate(()=>window.originalMasthead=document.querySelector('.i-masthead'));
    for (const width of [1440,960,680,400]) {
      await page.setViewportSize({width,height:950});await page.locator('#releaseModeBtn').click();
      const base=await page.locator('.i-masthead').boundingBox();
      for(const [button,owner] of [['studio','studioPanel'],['calendar','clipsPanel'],['videos','clipsPanel']]){
        await enterClipsWorkspace(button);await page.waitForSelector('#'+owner);
        assert(await page.evaluate(owner=>document.querySelector('.i-masthead')===window.originalMasthead&&document.querySelector('.i-masthead').parentElement.id===owner,owner),'one live masthead follows '+owner);
        const box=await page.locator('.i-masthead').boundingBox();
        assert(Math.abs(box.width-base.width)<1&&Math.abs(box.x-base.x)<1&&Math.abs(box.y-base.y)<1,'consistent masthead bounds '+owner+' '+width);
        assert(box.height <= (width > 900 ? 74 : 112),'masthead stays compact at '+width);
        const header=page.locator(owner==='studioPanel'?'.studio-header':'.clips-header');
        const heading=await header.locator('h1').boundingBox(),actions=await header.locator(owner==='studioPanel'?'.studio-header-actions':'.clips-header-actions').boundingBox(),headerBox=await header.boundingBox();
        assert(Math.abs(heading.x+heading.width/2-headerBox.x-headerBox.width/2)<2,'section title centered '+owner);
        assert(Math.abs(actions.x+actions.width/2-headerBox.x-headerBox.width/2)<2&&actions.y>=heading.y+heading.height,'header actions centered below title '+owner);
        assert.equal(await page.locator(button==='videos'?'#videosModeBtn':'#clipsModeBtn').getAttribute('aria-current'),'page');
        assert.equal(await page.locator('.i-masthead').count(),1,'no duplicate navigation IDs');
        const mascot=await page.locator('#irisMascot').evaluate(e=>({opacity:getComputedStyle(e).opacity,inert:e.inert}));
        assert.equal(mascot.opacity,'1','mascot remains fully opaque in '+owner);assert.equal(mascot.inert,false);
        if(button==='calendar') {
          for(const height of [720,950]) {
            await page.setViewportSize({width,height});
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            assert.equal(await page.locator('.clips-day').count(),42,'all six weeks retained');
            const last=await page.locator('.clips-day').last().boundingBox();
            if(width>=900) {
              assert(last.y+last.height<=height-10,'empty month fits beside controls '+width+'x'+height);
              const tools=await page.locator('.clips-tools').boundingBox(),cal=await page.locator('.clips-cal').boundingBox();
              assert(tools.x+tools.width<=cal.x,'controls sit to the left of calendar');
            }
            assert.equal(await page.locator('.clips-wrap').evaluate(e=>e.scrollTop),0,'month starts at top');
            if(height===720) await page.screenshot({path:path.join(output,`calendar-fit-${width}x${height}.png`)});
          }
        }
        await page.screenshot({path:path.join(output,`shared-nav-${button}-${width}.png`)});
      }
      await page.locator('#libraryModeBtn').click();
      assert.equal(await page.locator('#clipsPanel,#studioPanel').count(),0,'navigation closes the previous workspace');
      assert(await page.evaluate(()=>document.querySelector('.i-masthead').parentElement.id==='appRoot'),'masthead restored to home');
      assert.equal(await page.evaluate(()=>S.search),'Quiet');
    }
    await enterClipsWorkspace('studio');await page.waitForSelector('#studioPanel');await page.evaluate(()=>STUDIO.dirty=true);
    page.once('dialog',d=>d.dismiss());await page.locator('#libraryModeBtn').click();assert.equal(await page.locator('#studioPanel').count(),1,'canceling navigation retains dirty Studio');
    assert(await page.evaluate(()=>document.querySelector('.i-masthead').parentElement.id==='studioPanel'));
    page.once('dialog',d=>d.accept());await page.locator('#libraryModeBtn').click();assert.equal(await page.locator('#studioPanel').count(),0);
    await page.reload();
    await page.waitForFunction(() => R.board && !document.getElementById('startupScreen'));
    assert.equal(await page.evaluate(() => R.status), 'Released', 'restoring a saved workspace still launches Out');
    assert.equal(await page.evaluate(() => S.search), 'Quiet', 'saved Library search restores');
    assert.deepEqual(errors, [], 'no browser script errors');
    assert.deepEqual(writes, [], 'no mutation APIs used');
    assert.deepEqual(unexpected, [], 'all API requests were explicit fixture reads');
    assert.deepEqual(external, [], 'font and app assets require no external connection');
    console.log('PASS: real-template shell navigation, launch/restore, search, detail panel, Studio/Clip/Videos entry points, offline typography, 1440/960/680/400px layouts; fixture reads only, no browser errors.');
    console.log('Screenshots: ' + output);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
