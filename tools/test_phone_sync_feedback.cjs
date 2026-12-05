/* Real phone UI script, fake sync results. Never contacts a device or live app. */
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
  const browser=await chromium.launch(require('./_browser.cjs')());
  try {
    const page=await browser.newPage({viewport:{width:1440,height:950}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const source=fs.readFileSync(path.join(root,'static/js/phone-sync.js'),'utf8').replace(/setTimeout\(phonePoll, 2500\);|setTimeout\(loadPhoneTrash, 3000\);/g,'');
    const css=fs.readFileSync(path.join(root,'static/iris/compact-headers.css'),'utf8');
    await page.setContent(`<style>${css}</style><button id="phoneSyncBtn" onclick="togglePhonePanel(event)">Phone</button><span id="phoneBadge" hidden></span><div id="phonePanel" hidden></div><button id="outside">Other section</button>`);
    await page.evaluate(()=>{
      window.setTimeout=()=>0;
      window.esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      window.showAppToast=message=>{window.lastToast=message;};window.artistDot=()=> '#00e4ff';
      window.requests=[];window.fail=false;window.refreshFails=false;
      window.testResult={added:[{title:'New song'}],favorites_updated:[{title:'Existing song'}],phone_favorites_supported:true,phone_favorites_added:3,favorite_sync_errors:[{title:'Ambiguous take',error:'Ambiguous recording'}],trash:2,
        check:[{phone_name:'Same title',candidates:[{title:'Take A',file:'A.wav'},{title:'Take B',file:'B.wav'}]}],
        unmatched:['Not matched'],skipped:[],archived_removed:[{title:'Old song'}],archive_remove_errors:[{title:'Retry',error:'USB error'}],
        titles_updated:[{title:'Renamed song'}],title_update_errors:[{title:'Held title',error:'Ambiguous recording'}],
        dates_updated:2,date_sync_errors:[{title:'Held date',error:'Ambiguous recording'}],library_refreshed:true,library_refresh_supported:true,library_refresh_errors:[],volume_check_status:'queued',volume_check_pending:11,
        inventory:{on_phone:10,wanted:17,missing:3,waiting_rescan:4},last:{at:'2026-10-24T12:00:00',added:1}};
      window.api=async(url,options)=>{requests.push([url,options?.method||'GET']);
        if(url==='/api/phone_sync/status')return {state:'ready',serial:'fixture',inventory:null,trash_count:0};
        if(url==='/api/phone/trash')return {songs:[]};
        if(url==='/api/phone_sync'){if(fail)throw Error('USB disconnected');return testResult;}
        if(url==='/api/phone/copy'){
          window.copyPayload=JSON.parse(options.body);
          if(window.copyFails)throw Error('Copy is busy');
          return {running:true,total:1};
        }
        throw Error('Unexpected fixture route '+url);};
      window.loadReleases=async()=>{if(refreshFails)throw Error('Release refresh failed');};
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>phonePoll());
    await page.waitForFunction(()=>!PHONE.busy&&document.querySelector('#phoneSyncNotice')?.innerText.includes('Phone sync complete'));
    const notice=page.locator('#phoneSyncNotice');
    assert.match(await notice.innerText(),/favorites added to Fire/);
    assert.match(await notice.innerText(),/3 Iris Fire songs marked favorite on phone/);
    assert.doesNotMatch(await notice.innerText(),/Planned/);
    assert.match(await notice.innerText(),/1 song titles updated on phone/);
    assert.match(await notice.innerText(),/1 title updates waiting/);
    assert.match(await notice.innerText(),/2 song dates synced from desktop/);
    assert.match(await notice.innerText(),/Phone library refreshed automatically/);
    assert.match(await notice.innerText(),/11 new or changed songs queued for volume matching/);
    const volumeLines=await page.evaluate(()=>Object.fromEntries(['waiting_for_charging','disabled','up_to_date','failed'].map(status=>[status,phoneSyncSummaryLines({...testResult,volume_check_status:status,volume_check_pending:3}).join('\n')])));
    assert.match(volumeLines.waiting_for_charging,/3 songs will be checked.*phone is charging/);
    assert.match(volumeLines.disabled,/Match volumes is off/);
    assert.match(volumeLines.up_to_date,/Volume measurements are up to date/);
    assert.match(volumeLines.failed,/could not start.*retry/);
    await page.evaluate(()=>{PHONE.copy={done:2,errors:[],library_refreshed:true,volume_check_status:'queued',volume_check_pending:2};window.beforeCopyNoticeRequests=requests.length;phoneCopyFinished();});
    assert.equal(await page.evaluate(()=>requests.length),await page.evaluate(()=>beforeCopyNoticeRequests),'copy completion avoids a duplicate full refresh');
    assert.match(await page.evaluate(()=>lastToast),/Phone library refreshed automatically/);
    assert.match(await page.evaluate(()=>lastToast),/2 songs queued for volume matching/);
    assert.doesNotMatch(await page.evaluate(()=>lastToast),/tap Rescan/);
    for(const text of ['1 favorites added','1 existing songs','2 phone trash','1 ambiguous matches','1 phone favorites not found','1 archived files removed','1 archived files could not','3 songs still need copying','4 copied songs waiting'])assert((await notice.innerText()).includes(text),text);
    await page.locator('#outside').click();assert(await notice.isVisible(),'result persists across other app interactions');
    await notice.getByRole('button',{name:'View phone details'}).click();
    assert(await page.locator('#phonePanel').isVisible(),'result action opens phone panel');
    assert.match(await page.locator('.phone-sync-result').innerText(),/Take A.*Take B/,'conflicting candidates visible in phone panel');
    assert.match(await page.locator('.phone-sync-result').innerText(),/Ambiguous take.*Ambiguous recording/);
    assert.match(await page.locator('.phone-sync-result').innerText(),/Held title.*Ambiguous recording/);
    assert.match(await page.locator('.phone-sync-result').innerText(),/Held date.*Ambiguous recording/);
    await page.evaluate(()=>{PHONE.open=false;document.getElementById('phonePanel').hidden=true;testResult={added:[],favorites_updated:[],unmatched:[],check:[],skipped:[],trash:0,last:{at:'2026-10-24T12:01:00'}};return runPhoneSync(true);});
    assert.match(await notice.innerText(),/No new favorites/);assert.match(await notice.innerText(),/No phone trash decisions waiting/);
    await notice.getByRole('button',{name:'Dismiss phone sync result'}).click();assert(await notice.isHidden());
    await page.evaluate(()=>{PHONE.result=null;PHONE.last={at:'2026-10-24T12:01:00',details:testResult};PHONE.open=true;document.getElementById('phonePanel').hidden=false;renderPhonePanel();});
    assert.match(await page.locator('.phone-sync-result').innerText(),/No new favorites/,'saved result survives clearing the in-memory response');
    await page.evaluate(()=>{refreshFails=true;return runPhoneSync(true);});
    assert.match(await notice.innerText(),/Phone sync complete/,'release refresh error does not report sync failure');
    await page.evaluate(()=>{testResult.songs_updated=2;testResult.inventory={changed_ids:[1],missing:4};return runPhoneSync(true);});
    assert.deepEqual(await page.evaluate(()=>copyPayload),{changed_only:true},'automatic copy targets changed recordings');
    assert.match(await notice.innerText(),/Updating changed audio/);
    await page.evaluate(()=>{PHONE.copy=null;copyFails=true;return runPhoneSync(true);});
    assert.match(await notice.innerText(),/Song info synced; audio updates are waiting/,'copy failure retains the successful metadata result');
    await page.evaluate(()=>{fail=true;return runPhoneSync(true);});
    assert.match(await notice.innerText(),/Phone sync failed/);assert.match(await notice.innerText(),/USB disconnected/);
    for(const width of [1440,680,400]){
      await page.setViewportSize({width,height:950});
      const box=await notice.boundingBox();assert(box.x>=0&&box.x+box.width<=width,'notice fits '+width);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: plug-in auto-sync feedback, persistent results, no-change result, errors, details/conflicts, restored summary, narrow widths. Fake phone only.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
