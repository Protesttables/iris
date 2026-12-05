const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
  const browser=await chromium.launch(require('./_browser.cjs')());
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const scripts=['clips.js','clips-weekly-guide.js'].map(f=>fs.readFileSync(path.join(root,'static/js',f),'utf8'));
    await page.route('http://guide.test/',route=>route.fulfill({contentType:'text/html',body:`<html><head><style>:root{--i-fg:#eee;--i-dim:#aab;--i-cyan:#00d8ff}body{background:#080a0c;color:#eee;font-family:Arial}${fs.readFileSync(path.join(root,'static/iris/clips.css'),'utf8')}</style></head><body><div id="clipsBody"></div><script>const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;');</script>${scripts.map(s=>`<script>${s}</script>`).join('')}<script>CLIPS.month=new Date(2026,11,1);CLIPS_GUIDE.week='2026-11-30';document.getElementById('clipsBody').innerHTML=clipsCalendarHtml();</script></body></html>`}));
    await page.goto('http://guide.test/');
    assert.equal(await page.locator('#clipsWeeklyGuide input').count(),14);
    const clip=page.getByRole('checkbox',{name:'Monday clip posted, 2026-11-30',exact:true});
    const text=page.getByRole('checkbox',{name:'Monday text posted, 2026-11-30',exact:true});
    await clip.check();assert.equal(await text.isChecked(),false);
    await text.check();await clip.uncheck();assert.equal(await text.isChecked(),true);
    await page.reload();assert.equal(await text.isChecked(),true);assert.equal(await clip.isChecked(),false);
    await page.getByRole('button',{name:'Next posting week',exact:true}).click();
    assert.equal(await page.getByRole('checkbox',{name:'Monday text posted, 2026-12-07',exact:true}).isChecked(),false);
    await page.getByRole('button',{name:'Previous posting week',exact:true}).click();assert.equal(await text.isChecked(),true);
    await page.locator('#clipsWeeklyGuide > summary').click();
    await page.evaluate(()=>document.getElementById('clipsBody').innerHTML=clipsCalendarHtml());
    assert.equal(await page.locator('#clipsWeeklyGuide').evaluate(e=>e.open),false);
    await page.locator('#clipsWeeklyGuide > summary').click();
    for(const width of [1440,960,400]) {
      await page.setViewportSize({width,height:1000});
      assert(await page.locator('#clipsWeeklyGuide').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: calendar integration, 14 independent checks, reload persistence, separate weeks, collapse retention, responsive widths');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
