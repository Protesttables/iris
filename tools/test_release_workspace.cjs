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
      if (url.pathname === '/api/app/boot-mark') return route.fulfill({json:{ok:true}});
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
    await page.waitForFunction(()=>R.board && !document.getElementById('startupScreen'));
    assert.equal(await page.evaluate(()=>R.status),'All','startup includes upcoming releases');
    assert.equal(await page.locator('#releaseTabs [data-status="All"]').getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('.release-month-song[data-release-song="1"]').count(),1,'released song remains visible');
    assert.equal(await page.locator('.release-month-song[data-release-song="2"]').count(),1,'scheduled song is visible without changing filters');
    await page.evaluate(()=>{
      const sample=[
        {id:1,title:'Pressure Made Me',assigned_artist:'Protest V',state:'scheduled',release_date:'2026-12-04'},
        {id:2,title:'The Quiet Between',assigned_artist:'Stillwater Pace',state:'scheduled',release_date:'2026-12-04'},
        {id:4,title:'Fault Lines',assigned_artist:'Protest V',state:'scheduled',release_date:'2026-12-11'},
        {id:5,title:'Where the Light Goes',assigned_artist:'Stillwater Pace',state:'scheduled',release_date:'2026-12-11'},
        {id:6,title:'Side of the Noise',assigned_artist:'Protest V',state:'scheduled',release_date:'2026-12-18'},
        {id:7,title:'Slow Water',assigned_artist:'Stillwater Pace',state:'scheduled',release_date:'2026-12-18'},
        {id:8,title:'Static Bloom',assigned_artist:'Protest V',state:'planned',release_date:null},
        {id:9,title:'Morning Glass',assigned_artist:'Stillwater Pace',state:'planned',release_date:null,release_saved_for_later:1},
        {id:10,title:'New Year',assigned_artist:'Stillwater Pace',state:'scheduled',release_date:'2027-01-08'},
        {id:11,title:'Held sketch',assigned_artist:'Amias Voss',state:'planned',release_date:'2026-12-04'},
        {id:12,title:'Unconfirmed date',assigned_artist:'Protest V',state:'planned',release_date:'2026-12-08',is_uploaded:0},
      ].map(s=>({...R.baseSongs[0],...s}));
      R.board={...R.board,today:'2026-12-01',songs:sample};R.baseSongs=sample;R.calMonth=new Date(2026,11,1);
      setReleaseTimelineView('Scheduled');renderReleaseBoard();
    });
    assert.equal(await page.locator('.release-minimal-content > .release-list-entry > .release-minimal-row').count(),6);
    assert.equal(await page.locator('.release-month-song').count(),6);
    assert.equal(await page.locator('.release-month-day').count(),35);
    assert.equal(await page.locator('.release-month-day[data-date="2026-12-04"] .release-month-song').count(),2);
    assert.equal(await page.locator('.release-legacy-tools').evaluate(e=>e.open),false);
    await page.locator('#releaseWorkspaceArtist').selectOption('Protest V');
    assert.equal(await page.locator('.release-minimal-content > .release-list-entry > .release-minimal-row').count(),3);
    assert.equal(await page.locator('.release-month-song').count(),3);
    await page.locator('#releaseWorkspaceArtist').selectOption('Stillwater Pace');
    await page.locator('#releaseListScope').selectOption('all');
    assert.equal(await page.locator('.release-minimal-content > .release-list-entry > .release-minimal-row').count(),4,'all dates includes January');
    await page.getByRole('button',{name:'Next release month',exact:true}).click();
    assert.equal(await page.locator('.release-month-song').count(),1);
    await page.locator('#releaseListScope').selectOption('month');
    assert.equal(await page.locator('.release-minimal-content > .release-list-entry > .release-minimal-row').count(),1,'month scope follows January');
    await page.getByRole('button',{name:'Previous release month',exact:true}).click();
    await page.locator('#releaseWorkspaceArtist').selectOption('all');
    await page.getByRole('tab',{name:/^All/}).click();
    assert.equal(await page.locator('.release-month-song').count(),7,'All shows planned and scheduled dates');
    assert.equal(await page.locator('.release-month-song[data-release-song="11"]').count(),0,'held song stays off calendar');
    await page.locator('#releaseWorkspaceArtist').selectOption('Amias Voss');
    assert.equal(await page.locator('.release-month-song').count(),0);
    assert.equal(await page.locator('[data-release-group=held] .release-minimal-row').count(),1,'held recording remains accessible');
    await page.locator('#releaseWorkspaceArtist').selectOption('all');
    await page.getByRole('tab',{name:/^Scheduled/}).click();
    await page.locator('.release-month-song[data-release-song="1"]').click();
    for(const width of [1920,1672,1440,960,680,400]) {
      await page.setViewportSize({width,height:width===1672?941:1000});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert(await page.locator('#releasePanel').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'no page overflow '+width);
      const list=await page.locator('.release-minimal-list').boundingBox(),cal=await page.locator('.release-month').boundingBox();
      if(width>700)assert(list.x+list.width<=cal.x+1,'list stays beside calendar '+width);
      else assert(list.y+list.height<=cal.y+1,'small windows stack the compact list above calendar');
      assert(await page.locator('.release-minimal-row').evaluateAll(rows=>rows.every(e=>e.getBoundingClientRect().height<=34)),'compact rows');
      assert(await page.locator('.release-month-day').evaluateAll(days=>{
        const heights=days.map(e=>e.getBoundingClientRect().height);return Math.max(...heights)-Math.min(...heights)<2;
      }),'balanced calendar rows');
      assert(await page.locator('.i-rel-head').evaluate(header=>[...header.querySelectorAll('input,select,button')].filter(e=>e.getClientRects().length).every(e=>{
        const r=e.getBoundingClientRect();return r.x>=0 && r.right<=innerWidth+1;
      })),'toolbar controls fit '+width);
      await page.screenshot({path:path.join(output,`release-workspace-${width}.png`)});
    }
    await page.getByRole('button',{name:'Hide release list',exact:true}).click();
    assert(await page.getByRole('button',{name:'Show release list',exact:true}).isVisible());
    await page.getByRole('button',{name:'Show release list',exact:true}).click();
    await page.getByRole('button',{name:'Next release month',exact:true}).click();
    assert.equal(await page.locator('#releaseWorkspaceMonth').innerText(),'January 2027');
    await page.getByRole('button',{name:'Previous release month',exact:true}).click();
    await page.locator('#releaseSearch').fill('Fault');
    await page.waitForFunction(()=>document.querySelectorAll('.release-minimal-content > .release-list-entry > .release-minimal-row').length===1);
    assert.equal(await page.locator('.release-month-song').count(),1,'current search feeds both views');
    await page.locator('#releaseSearch').fill('');
    await page.waitForFunction(()=>R.search==='');
    await page.evaluate(()=>{
      const seed=R.baseSongs[0];
      for(let i=0;i<12;i++)R.baseSongs.push({...seed,id:100+i,title:'A long release title to check crowded calendar days '+i,release_date:'2026-12-04',state:'scheduled'});
      R.board.songs=R.baseSongs;renderReleaseBoard();
    });
    const busy=page.locator('.release-month-day[data-date="2026-12-04"] .release-month-items');
    assert(await busy.evaluate(e=>e.scrollHeight>e.clientHeight),'busy day scrolls without expanding other weeks');
    await page.locator('.release-month-song[data-release-song="111"]').focus();
    assert(await page.locator('.release-month-song[data-release-song="111"]').evaluate(e=>e===document.activeElement),'last busy-day song stays keyboard reachable');
    await page.evaluate(()=>{R.baseSongs=R.baseSongs.filter(s=>s.id<100);R.calMonth=new Date(2026,7,1);renderReleaseBoard();});
    assert.equal(await page.locator('.release-month-day').count(),42,'six-week month remains complete');
    await page.evaluate(()=>{R.calMonth=new Date(2026,11,1);renderReleaseBoard();});
    await page.getByRole('tab',{name:/^Planned/}).click();
    await page.waitForSelector('.release-minimal-content details');
    assert.equal(await page.locator('.release-minimal-content details').count(),3,'undated, saved and held remain separate');
    await page.locator('[data-release-group=undated] > summary').click();
    await page.getByRole('button',{name:'Next release month',exact:true}).click();
    assert(await page.locator('[data-release-group=undated]').evaluate(e=>e.open),'month navigation preserves open group');
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY)).release);
    assert.equal(saved.listScope,'month');assert.equal(saved.calendarMonth,'2027-01-01');assert.equal(saved.artist,'all');
    await page.locator('.release-legacy-tools > summary').click();
    assert(await page.locator('#releaseBoard').isVisible(),'existing detailed release actions are available');
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('#releaseWorkspaceArtist').selectOption('Stillwater Pace');
    await page.locator('#releaseListScope').selectOption('all');
    await page.getByRole('button',{name:'Hide release list',exact:true}).click();
    await page.getByRole('tab',{name:/^Out/}).click();
    await page.reload();
    await page.waitForFunction(()=>R.board && !document.getElementById('startupScreen'));
    assert.equal(await page.evaluate(()=>R.status),'All','old saved Out filter cannot hide upcoming releases on launch');
    assert.equal(await page.locator('#releaseWorkspaceArtist').inputValue(),'Stillwater Pace','artist persists on reopen');
    assert.equal(await page.locator('#releaseListScope').inputValue(),'all','list scope persists on reopen');
    assert.equal(await page.locator('#releaseWorkspaceMonth').innerText(),'January 2027','calendar month persists on reopen');
    assert(await page.getByRole('button',{name:'Show release list',exact:true}).isVisible(),'collapsed preference persists on reopen');
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(external,[]);assert.deepEqual(writes,[]);
    console.log('PASS: Releases split view, compact rows, live dates/search/state, undated/saved groups, collapse, month navigation, preserved detailed tools; 1920/1440/960/680/400px, fixture-only and no mutations.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
