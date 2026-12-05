/* Real browser prompt + autosave checks, using only synthetic clip records. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
  const browser=await chromium.launch(require('./_browser.cjs')());
  try {
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<html><body><div id="platforms"></div></body></html>');
    for(const file of ['clips.js','clips-video-versions.js','clips-autosave.js'])
      await page.addScriptTag({content:fs.readFileSync(path.join(root,'static/js',file),'utf8')});
    await page.evaluate(()=>{
      window.esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      window.writes=[];
      CLIPS.clips=[{id:1,posts:{},videos:[{id:11,posts:{instagram:{state:'posted',scheduled_at:'2026-10-23T18:00'}}},{id:12,posts:{}}]}];CLIPS.id=1;CLIPS.videoId=11;
      clipsRender=()=>{};clipsRefreshAttention=()=>{};
      window.api=async(url,options)=>{
        const payload=JSON.parse(options.body);writes.push({url,payload});
        const video=CLIPS.clips[0].videos.find(v=>url.includes(`/videos/${v.id}/`));
        video.posts[url.split('/').pop()]=payload;
        return {clip:JSON.parse(JSON.stringify(CLIPS.clips[0]))};
      };
      window.render=()=>{document.getElementById('platforms').innerHTML=clipsAutoPlatformHtml(CLIPS.clips[0],'youtube');};
      render();document.getElementById('clipsPlat-youtube').open=true;
    });
    const checkbox=page.getByRole('checkbox',{name:'YouTube scheduled',exact:true});
    assert.deepEqual(await page.evaluate(()=>Object.keys(CLIP_PLATFORMS)),['youtube','tiktok','x'],'only three scheduling platforms');
    await checkbox.check();
    const dialog=page.getByRole('dialog');
    await dialog.waitFor();
    assert.equal(await dialog.locator('[name=day]').inputValue(),'','no guessed day');
    assert.equal(await page.evaluate(()=>writes.length),0,'opening prompt does not save');
    await dialog.getByRole('button',{name:'Save scheduled date'}).click();
    assert.equal(await dialog.count(),1,'date is required');
    assert.equal(await page.evaluate(()=>writes.length),0);
    await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await checkbox.isChecked(),false,'cancel restores checkbox');
    assert.equal(await page.evaluate(()=>writes.length),0);
    await checkbox.check();
    await dialog.locator('[name=day]').fill('2026-12-09');
    await dialog.locator('[name=time]').fill('14:35');
    await dialog.getByRole('button',{name:'Save scheduled date'}).click();
    await page.waitForFunction(()=>writes.length===1 && !CLIPS_AUTO.busy);
    assert.deepEqual(await page.evaluate(()=>({url:writes[0].url,state:writes[0].payload.state,when:writes[0].payload.scheduled_at,other:CLIPS.clips[0].videos[1].posts})),{
      url:'/api/clips/1/videos/11/posts/youtube',state:'posted',when:'2026-12-09T14:35',other:{}
    });
    assert.equal(await page.locator('.clips-plat-summary-text').innerText(),await page.evaluate(()=>`Scheduled · ${clipsShortWhen('2026-12-09T14:35')}`),'summary uses go-live day');
    await page.locator('#clipsPlat-youtube > summary').click();
    await checkbox.uncheck();
    await page.waitForFunction(()=>writes.length===2 && !CLIPS_AUTO.busy);
    await checkbox.click();
    await page.waitForFunction(()=>writes.length===3 && !CLIPS_AUTO.busy);
    assert.equal(await dialog.count(),0,'existing planned dates skip the prompt');
    assert.equal(await page.evaluate(()=>writes[2].payload.scheduled_at),'2026-12-09T14:35','toggle keeps the planned day and time');
    await page.locator('#clipsPlat-youtube > summary').click();
    await checkbox.uncheck();
    await page.waitForFunction(()=>writes.length===4 && !CLIPS_AUTO.busy);
    await page.evaluate(()=>{
      CLIPS.clips[0].videos[0].posts.youtube.scheduled_at='';
      render();document.getElementById('clipsPlat-youtube').open=true;
    });
    await checkbox.check();
    assert.equal(await dialog.locator('[name=day]').inputValue(),'','missing dates still require confirmation');
    await page.keyboard.press('Escape');
    assert.equal(await checkbox.isChecked(),false);
    assert.equal(await page.evaluate(()=>writes.length),4,'escape does not save');
    await page.evaluate(()=>{void clipsAutoAll();});
    await dialog.waitFor();
    assert.equal(await dialog.locator('[name=day]').inputValue(),'','schedule all also asks');
    await dialog.locator('[name=day]').fill('2026-12-12');
    await dialog.getByRole('button',{name:'Save scheduled date'}).click();
    await page.waitForFunction(()=>writes.length===7 && !CLIPS_AUTO.busy);
    assert.equal(await page.evaluate(()=>writes.slice(4).every(w=>w.payload.scheduled_at.startsWith('2026-12-12T'))),true);
    assert.equal(await page.evaluate(()=>writes.some(w=>w.url.endsWith('/instagram'))),false,'schedule all skips Instagram');
    assert.equal(await page.evaluate(()=>CLIPS.clips[0].videos[0].posts.instagram.scheduled_at),'2026-10-23T18:00','stored Instagram data stays intact');
    await page.evaluate(()=>{
      CLIPS_AUTO.entries.clear();
      CLIPS.clips[0].videos[0].posts={
        youtube:{state:'none',planned_title:'Saved title',description:'Saved caption'},
        tiktok:{state:'scheduled',scheduled_at:'2026-12-02T18:00'},
        x:{state:'posted',scheduled_at:'2026-12-01T10:45'}
      };
      CLIPS.clips[0].videos[1].posts={x:{state:'posted',scheduled_at:'2026-12-01T09:00'}};
      CLIPS.sel={id:1,videoId:11,day:'2026-12-01'};
      render();document.getElementById('clipsPlat-youtube').open=true;
    });
    await checkbox.click();
    await page.waitForFunction(()=>writes.length===8 && !CLIPS_AUTO.busy);
    assert.equal(await dialog.count(),0,'undated social reuses the selected calendar time without prompting');
    assert.deepEqual(await page.evaluate(()=>({endpoint:writes[7].url,state:writes[7].payload.state,
      when:writes[7].payload.scheduled_at,title:writes[7].payload.planned_title,caption:writes[7].payload.description})),{
      endpoint:'/api/clips/1/videos/11/posts/youtube',state:'posted',when:'2026-12-01T10:45',
      title:'Saved title',caption:'Saved caption'
    });
    assert.equal(await page.evaluate(()=>CLIPS.clips[0].videos[1].posts.x.scheduled_at),'2026-12-01T09:00','other video stays untouched');
    await page.evaluate(()=>{
      window.copied=[];
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}});
      clipsMessage=()=>{};
      document.getElementById('platforms').innerHTML=Object.keys(CLIP_PLATFORMS).map(key=>clipsAutoPlatformHtml(CLIPS.clips[0],key)).join('');
      document.querySelectorAll('.clips-plat').forEach(node=>node.open=true);
    });
    for(const [key,label] of [['youtube','YouTube'],['tiktok','TikTok'],['x','X']]) {
      const comment=`${label} song link:\nhttps://example.com/song?a=1&b=2 ♥`;
      await page.locator(`#clipsPinnedComment-${key}`).fill(comment);
      await page.getByRole('button',{name:`Copy ${label} pinned comment`,exact:true}).click();
      await page.waitForFunction(()=>!CLIPS_AUTO.busy && [...CLIPS_AUTO.entries.values()].every(e=>!e.dirty));
      assert.equal(await page.evaluate(()=>copied.at(-1)),comment,'copy uses the current comment');
      assert.equal(await page.evaluate(k=>CLIPS.clips[0].videos[0].posts[k].pinned_comment,key),comment,'comment autosaves to its social');
    }
    await page.evaluate(()=>{
      CLIPS_AUTO.entries.clear();
      document.getElementById('platforms').innerHTML=clipsAutoPlatformHtml(CLIPS.clips[0],'youtube');
      document.getElementById('clipsPlat-youtube').open=true;
    });
    assert.match(await page.locator('#clipsPinnedComment-youtube').inputValue(),/^YouTube song link:/,'comment survives rebuilding from saved records');
    for(const [id,label,text] of [['clipsTitle-youtube','Copy YouTube planned title','Title to copy'],['clipsDescription-youtube','Copy YouTube caption','Caption to copy']]) {
      await page.locator('#'+id).fill(text);
      await page.getByRole('button',{name:label,exact:true}).click();
      await page.waitForFunction(()=>!CLIPS_AUTO.busy && [...CLIPS_AUTO.entries.values()].every(e=>!e.dirty));
      assert.equal(await page.evaluate(()=>copied.at(-1)),text,'copy icon uses current field text');
    }
    assert.equal(await page.locator('#clipsPlat-youtube input[type=datetime-local]').count(),0,'planned clip has no date editor');
    const before=await page.evaluate(()=>writes.length);
    await page.getByRole('checkbox',{name:'YouTube scheduled',exact:true}).focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(n=>writes.length===n+1 && !CLIPS_AUTO.busy,before);
    assert.equal(await page.evaluate(()=>writes.at(-1).payload.state),'scheduled','Space unchecks the header control');
    assert.equal(await page.evaluate(()=>writes.at(-1).payload.scheduled_at),'2026-12-01T10:45','header checkbox preserves planned time');
    assert.equal(await page.evaluate(()=>CLIPS.clips[0].videos[1].posts.youtube?.pinned_comment || ''),'','other edit is untouched');
    assert.deepEqual(errors,[]);
    console.log('PASS: scheduling dates, cancel/Escape, video isolation, summary, schedule all, pinned comment autosave and Copy for all socials');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
