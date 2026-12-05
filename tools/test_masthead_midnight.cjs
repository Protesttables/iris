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
    await page.evaluate(()=>window.referenceMasthead=document.getElementById('irisMasthead'));
    const appearance=()=>page.locator('#irisMasthead').evaluate(e=>{
      const s=getComputedStyle(e),logo=getComputedStyle(e.querySelector('.app-title-desk'));
      const active=e.querySelector('.workspace-btn.active'),a=active&&getComputedStyle(active);
      return {background:s.backgroundImage,border:s.borderBottomColor,padding:s.padding,font:logo.fontFamily,
        logoSize:logo.fontSize,logoColor:logo.color,activeBg:a?.backgroundColor,activeColor:a?.color};
    });
    for(const width of [1440,960,680,400]) {
      await page.setViewportSize({width,height:1000});
      await page.evaluate(()=>setMode('release'));
      const reference=await appearance();
      const check=async name=>{
        assert.deepEqual(await appearance(),reference,'uniform top bar in '+name+' at '+width);
        assert.equal(await page.locator('#irisMasthead').count(),1);
        assert(await page.evaluate(()=>document.getElementById('irisMasthead')===referenceMasthead),'same live top bar');
        const rect=await page.locator('#irisMasthead').boundingBox();
        assert(rect.x>=-1 && rect.x+rect.width<=width+1,'top bar fits '+name);
        assert(await page.locator('#phoneSyncBtn').isVisible(),'Phone Sync remains available');
      };
      await check('Releases');
      await page.evaluate(()=>openClips(null,{view:'calendar'}));await check('Calendar');
      await page.evaluate(()=>clipsSetView('videos'));await check('Viewer');
      await page.evaluate(()=>openStudio());await page.waitForSelector('#studioPanel');await check('Studio');
      await page.evaluate(()=>setMode('release'));
      queueHasSongs=true;
      await page.locator('#libraryModeBtn').click();await page.waitForSelector('.i-rv-song');await check('Review');
      await page.getByRole('tab',{name:/^All songs/}).click();await page.waitForSelector('.i-lib-row');await check('All songs');
      if(width===1440)await page.screenshot({path:path.join(output,'midnight-topbar-review.png')});
    }
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(external,[]);assert.deepEqual(writes,[]);
    console.log('PASS: identical top bar appearance, original live element, navigation and Phone Sync across Releases, Calendar, Viewer, Studio, Review and All songs at 1440/960/680/400px.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
