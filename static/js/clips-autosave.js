/* Drafts are scoped to clip + video + platform. One write queue prevents stale responses. */
const CLIPS_AUTO = { entries:new Map(), opened:new Map(), ready:new Set(), busy:false };
function clipsAutoScope(id=CLIPS.id,videoId=CLIPS.videoId) {return `${id}:${videoId ?? 'clip'}`;}
function clipsAutoPostSeed(clip,key) {
  const p=clipsEditingPosts(clip)[key] || {};
  return {state:p.state || 'none',scheduled_at:p.scheduled_at || '',posted_at:p.posted_at || '',url:p.url || '',planned_title:p.planned_title || '',description:p.description || '',pinned_comment:p.pinned_comment || ''};
}
function clipsAutoEntry(kind,key='',id=CLIPS.id,videoId=CLIPS.videoId) {
  const clip=clipById(id);if(!clip)return null;
  const video=clip.videos?.find(v=>v.id===videoId);
  const jobVideoId=['post','name','preferred'].includes(kind)?videoId:null;
  const scope=clipsAutoScope(id,jobVideoId), token=`${scope}:${kind}:${key}`;
  let seed,url,method='PATCH';
  if(kind==='post') {
    const p=(video?.posts || clip.posts || {})[key] || {};
    seed={state:p.state || 'none',scheduled_at:p.scheduled_at || '',posted_at:p.posted_at || '',url:p.url || '',planned_title:p.planned_title || '',description:p.description || '',pinned_comment:p.pinned_comment || ''};
    url=videoId==null?`/api/clips/${id}/posts/${key}`:`/api/clips/${id}/videos/${videoId}/posts/${key}`;method='PUT';
  } else if(kind==='name') {seed={name:video?.name || ''};url=`/api/clips/${id}/videos/${videoId}`;}
  else if(kind==='preferred'){seed={preferred:!!video?.preferred};url=`/api/clips/${id}/videos/${videoId}`;}
  else {seed=kind==='notes'?{notes:clip.notes || ''}:{ready:!!clip.ready};url=`/api/clips/${id}`;}
  let entry=CLIPS_AUTO.entries.get(token);
  if(!entry){entry={token,id,videoId:jobVideoId,kind,key,url,method,payload:seed,rev:0,dirty:false,sending:false,status:'idle',error:'',timer:null};CLIPS_AUTO.entries.set(token,entry);}
  else if(!entry.dirty && !entry.sending)entry.payload=seed;
  return entry;
}
function clipsAutoPost(clip,key) {return clipsAutoEntry('post',key,clip.id)?.payload || clipsAutoPostSeed(clip,key);}
function clipsAutoStatusHtml(entry) {
  if(!entry)return '';
  const text=entry.status==='error'?'Couldn’t save':entry.status==='saving'?'Saving…':entry.status==='saved'?'Saved':'';
  return `<span class="clips-auto-status ${entry.status}" data-auto-status="${entry.token}" role="status" aria-live="polite">${text}</span><button class="i-text-btn clips-auto-retry" data-auto-retry="${entry.token}" ${entry.status==='error'?'':'hidden'} onclick="event.preventDefault();event.stopPropagation();clipsAutoRetry('${entry.token}')">Retry</button>`;
}
function clipsAutoUpdateIndicators() {
  for(const node of document.querySelectorAll('[data-auto-status]')) {
    const e=CLIPS_AUTO.entries.get(node.dataset.autoStatus);if(!e)continue;
    node.textContent=e.status==='error'?'Couldn’t save':e.status==='saving'?'Saving…':e.status==='saved'?'Saved':'';
    node.className=`clips-auto-status ${e.status}`;node.title=e.error || '';
  }
  for(const node of document.querySelectorAll('[data-auto-retry]'))node.hidden=CLIPS_AUTO.entries.get(node.dataset.autoRetry)?.status!=='error';
}
function clipsAutoQueue(entry,delay=600) {
  if(!entry)return;
  entry.rev++;entry.dirty=true;entry.status='saving';entry.error='';
  clearTimeout(entry.timer);
  entry.timer=setTimeout(()=>{entry.timer=null;CLIPS_AUTO.ready.add(entry.token);clipsAutoPump();},delay);
  clipsAutoUpdateIndicators();
}
async function clipsAutoPump() {
  if(CLIPS_AUTO.busy)return;
  CLIPS_AUTO.busy=true;
  try {
    while(CLIPS_AUTO.ready.size) {
      const token=CLIPS_AUTO.ready.values().next().value;CLIPS_AUTO.ready.delete(token);
      const entry=CLIPS_AUTO.entries.get(token);if(!entry?.dirty)continue;
      const rev=entry.rev,payload=JSON.stringify(entry.payload);entry.sending=true;
      const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),15000);
      try {
        const result=await api(entry.url,{method:entry.method,body:payload,keepalive:true,signal:controller.signal});
        if(entry.kind==='post') {
          const sent=JSON.parse(payload);
          const owner=entry.videoId==null ? (result.clip.videos?.find(v=>v.preferred)?.posts || result.clip.posts) : result.clip.videos?.find(v=>v.id===entry.videoId)?.posts;
          const saved=owner?.[entry.key];
          if(sent.pinned_comment && saved?.pinned_comment!==sent.pinned_comment)
            throw new Error('Close and reopen Iris to enable saved pinned comments.');
          if((sent.planned_title || sent.description) && (!saved || !('planned_title' in saved) || !('description' in saved)))
            throw new Error('Close and reopen Iris to enable planned titles and descriptions.');
        }
        if(entry.rev===rev){entry.dirty=false;entry.status='saved';entry.error='';}
        entry.sending=false;clipsReplace(result.clip);clipsRender(true);clipsAutoUpdateVisible();
        clipsRefreshAttention();
      } catch(error) {
        entry.sending=false;
        if(entry.rev===rev){entry.status='error';entry.error=error.name==='AbortError'?'Save timed out. Please retry.':error.message;}
      } finally {clearTimeout(timeout);}
      clipsAutoUpdateIndicators();
    }
  } finally {CLIPS_AUTO.busy=false;}
}
function clipsAutoRetry(token) {
  const entry=CLIPS_AUTO.entries.get(token);if(!entry)return;
  entry.status='saving';entry.error='';CLIPS_AUTO.ready.add(token);clipsAutoUpdateIndicators();clipsAutoPump();
}
function clipsAutoFlush(id=CLIPS.id,videoId=CLIPS.videoId) {
  for(const entry of CLIPS_AUTO.entries.values()) {
    if(entry.id!==id || (entry.videoId!==videoId && ['post','name','preferred'].includes(entry.kind)) || !entry.dirty || entry.status==='error')continue;
    clearTimeout(entry.timer);entry.timer=null;CLIPS_AUTO.ready.add(entry.token);
  }
  clipsAutoPump();
}
function clipsAutoField(key,field,value,immediate=false,id=CLIPS.id,videoId=CLIPS.videoId) {
  const entry=clipsAutoEntry('post',key,id,videoId);if(!entry)return;
  entry.payload[field]=value;clipsAutoQueue(entry,immediate?0:600);clipsAutoSummary(key);
  if(id===CLIPS.id && videoId===CLIPS.videoId)clipsUpdateReleaseTime();
}
function clipsAutoBlur(key,id=CLIPS.id,videoId=CLIPS.videoId) {const entry=clipsAutoEntry('post',key,id,videoId);if(entry?.dirty && entry.status!=='error'){clearTimeout(entry.timer);entry.timer=null;CLIPS_AUTO.ready.add(entry.token);clipsAutoPump();}}
function clipsAutoAskScheduledDate(label,time='19:00') {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='clips-schedule-dialog';
    dialog.setAttribute('aria-labelledby','clipsScheduleQuestion');
    dialog.innerHTML=`<form><h2 id="clipsScheduleQuestion">What day did you schedule it for?</h2><p>${esc(label)}</p><label>Goes live on<input name="day" type="date" required></label><label>Time<input name="time" type="time" required value="${esc(time)}"></label><footer><button type="button" class="i-btn-ghost">Cancel</button><button type="submit" class="i-btn-hot">Save scheduled date</button></footer></form>`;
    const finish=value=>{dialog.close();dialog.remove();resolve(value);};
    dialog.querySelector('form').addEventListener('submit',event=>{
      event.preventDefault();
      if(event.target.reportValidity())finish(`${event.target.elements.day.value}T${event.target.elements.time.value}`);
    });
    dialog.querySelector('button[type="button"]').addEventListener('click',()=>finish(null));
    dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
    document.body.appendChild(dialog);dialog.showModal();
    dialog.querySelector('[name="day"]').focus();
  });
}
function clipsAutoCalendarTime(clip,excludeKey) {
  if(!clip)return '';
  const times=[...new Set(Object.keys(CLIP_PLATFORMS).filter(key=>key!==excludeKey).map(key=>clipsAutoPost(clip,key))
    .filter(p=>p.state==='scheduled' || p.state==='posted')
    .map(p=>p.scheduled_at || p.posted_at).filter(when=>clipsParse(when)))];
  const sel=CLIPS.sel;
  const selected=sel?.id===clip.id && (sel.videoId ?? null)===(CLIPS.videoId ?? null)
    ? times.filter(when=>clipsDay(when)===sel.day) : times;
  return selected.length===1?selected[0]:'';
}
async function clipsAutoState(key,state) {
  const entry=clipsAutoEntry('post',key);if(!entry)return;
  if(state==='posted' && !entry.payload.scheduled_at) {
    const when=clipsAutoCalendarTime(clipById(CLIPS.id),key) || await clipsAutoAskScheduledDate(CLIP_PLATFORMS[key].label,'19:00');
    if(!when) {
      const checkbox=document.querySelector(`#clipsPlat-${key} input[type="checkbox"]`);
      if(checkbox)checkbox.checked=entry.payload.state==='posted';
      return;
    }
    entry.payload.scheduled_at=when;
  }
  entry.payload.state=state;
  if(state==='posted' && !entry.payload.posted_at)entry.payload.posted_at=clipsNow();
  CLIPS_AUTO.bulk=false;
  CLIPS_AUTO.opened.set(`${clipsAutoScope()}:${key}`,true);
  clipsAutoQueue(entry,0);
  const node=document.getElementById(`clipsPlat-${key}`);if(node)node.outerHTML=clipsAutoPlatformHtml(clipById(CLIPS.id),key);
  clipsUpdateReleaseTime();clipsAutoSyncAll();
  if(state==='posted')clipsAutoAdvance(key,true);
}
function clipsAutoReleaseDay(clip) {return clip?.song_release_date?String(clip.song_release_date).slice(0,10):'';}
function clipsAutoHasPlan(clip) {
  const sel=CLIPS.sel;
  return !!(sel?.id===clip.id && (sel.videoId ?? null)===(CLIPS.videoId ?? null) && sel.day)
    || Object.keys(CLIP_PLATFORMS).some(key=>{
      const post=clipsAutoPost(clip,key);
      return !!post.scheduled_at || ((post.state==='posted' || post.state==='scheduled') && !!post.posted_at);
    });
}
function clipsAutoAllOn(clip,day) {return !!day && Object.keys(CLIP_PLATFORMS).every(k=>{const p=clipsAutoPost(clip,k);return p.state==='posted' && String(p.scheduled_at||'').slice(0,10)===day;});}
function clipsAutoReleaseAllHtml(clip) {
  if(clipsAutoHasPlan(clip))return '';
  const day=clipsAutoReleaseDay(clip);
  if(!day)return `<button type="button" class="clips-all-sched" id="clipsAllSched" onclick="clipsAutoAll()" title="Choose the scheduled date for all three platforms.">Schedule all</button>`;
  const on=clipsAutoAllOn(clip,day),label=new Date(day+'T12:00').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
  return `<button type="button" class="clips-all-sched ${on?'on':''}" id="clipsAllSched" onclick="clipsAutoAll()" title="Mark all three platforms scheduled for the release day">${on?'✓ ':''}Release day · ${label}</button>`;
}
function clipsAutoSyncAll() {
  const box=document.getElementById('clipsAllSched'),clip=clipById(CLIPS.id);if(!box||!clip)return;
  box.outerHTML=clipsAutoReleaseAllHtml(clip);
}
async function clipsAutoAll() {
  const clip=clipById(CLIPS.id);if(!clip)return;
  const day=clipsAutoReleaseDay(clip),off=day && clipsAutoAllOn(clip,day);
  const time=((clipsAutoPost(clip,'youtube').scheduled_at||'').slice(11))||'19:00';
  const when=day?'':await clipsAutoAskScheduledDate('All three platforms',time);
  if(!day && !when)return;
  for(const key of Object.keys(CLIP_PLATFORMS)) {
    const entry=clipsAutoEntry('post',key);if(!entry)continue;
    if(off){entry.payload.state='none';}
    else{
      entry.payload.state='posted';
      if(!entry.payload.posted_at)entry.payload.posted_at=clipsNow();
      entry.payload.scheduled_at=day?day+'T'+time:when;
    }
    clipsAutoQueue(entry,0);
    const node=document.getElementById(`clipsPlat-${key}`);if(node)node.outerHTML=clipsAutoPlatformHtml(clip,key);
  }
  CLIPS_AUTO.bulk=false;
  if(day && !off)CLIPS_AUTO.lastDate=day+'T'+time;
  clipsUpdateReleaseTime();clipsAutoSyncAll();
}
function clipsAutoAdvance(key,focus=false) {
  const clip=clipById(CLIPS.id);if(!clip)return;
  const next=Object.keys(CLIP_PLATFORMS).find(k=>k!==key && clipsAutoPost(clip,k).state!=='posted');
  const scope=clipsAutoScope();
  for(const k of Object.keys(CLIP_PLATFORMS)) {
    CLIPS_AUTO.opened.set(`${scope}:${k}`,k===next);
    const node=document.getElementById(`clipsPlat-${k}`);if(node)node.open=k===next;
  }
  const target=document.getElementById(`clipsPlat-${next || key}`);
  if(focus)target?.querySelector('summary')?.focus({preventScroll:true});
  if(next)target?.scrollIntoView({block:'nearest'});
}
function clipsAutoToggle(key,open,scope=clipsAutoScope()) {CLIPS_AUTO.opened.set(`${scope}:${key}`,open);if(!open && scope===clipsAutoScope())clipsAutoBlur(key);}
function clipsAutoSummaryText(p) {
  const text=p.state==='posted'?`Scheduled${p.scheduled_at || p.posted_at?' · '+clipsShortWhen(p.scheduled_at || p.posted_at):''}`:p.state==='scheduled'?(p.scheduled_at?'Planned · '+clipsShortWhen(p.scheduled_at):'Planned · Choose a date'):'Not planned';
  return text + (p.planned_title || p.description || p.pinned_comment ? ' · Draft text saved' : '');
}
function clipsAutoSummary(key) {
  const entry=clipsAutoEntry('post',key),node=document.querySelector(`#clipsPlat-${key} .clips-plat-summary-text`);
  if(node && entry)node.textContent=clipsAutoSummaryText(entry.payload).replace('Draft text saved',entry.dirty?'Draft text':'Draft text saved');
  const hint=document.querySelector(`#clipsPlat-${key} .clips-post-date-hint`);if(hint && entry)hint.hidden=!!entry.payload.scheduled_at;
}
function clipsCopyIcon() {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path></svg>';
}
function clipsAutoCopyButton(key,field,label) {
  const name=`Copy ${CLIP_PLATFORMS[key].label} ${label}`;
  return `<button type="button" class="i-btn-ghost clips-copy-icon" aria-label="${name}" title="${name}" onclick="clipsAutoCopy('${key}','${field}')">${clipsCopyIcon()}</button>`;
}
function clipsAutoPlatformHtml(clip,key) {
  const meta=CLIP_PLATFORMS[key],entry=clipsAutoEntry('post',key,clip.id),p=entry.payload;
  const open=CLIPS_AUTO.opened.get(`${clipsAutoScope()}:${key}`) || false;
  const args=`${clip.id},${CLIPS.videoId ?? 'null'}`;
  const showTitle=key==='youtube' || !!p.planned_title; // only YouTube uses a title; keep any older saved title visible
  const hasPlan=clipsAutoHasPlan(clip);
  return `<details class="clips-plat clips-plat-expand plat-${key}" id="clipsPlat-${key}" ${open?'open':''} ontoggle="clipsAutoToggle('${key}',this.open,'${clipsAutoScope()}')"><summary><span class="clips-plat-logo">${CLIP_PLATFORM_ICONS[key]||''}</span><span class="clips-platform-name"><strong>${meta.label}</strong><small class="clips-plat-summary-text">${esc(clipsAutoSummaryText(p).replace('Draft text saved',entry.dirty?'Draft text':'Draft text saved'))}</small></span><span class="clips-auto-indicators">${clipsAutoStatusHtml(entry)}</span><label class="clips-social-scheduled" title="${meta.label} scheduled" onclick="event.stopPropagation()"><input type="checkbox" aria-label="${meta.label} scheduled" ${p.state==='posted'?'checked':''} onchange="clipsAutoState('${key}',this.checked?'posted':'scheduled')"></label></summary><div class="clips-plat-fields">
    ${showTitle?`<div class="clips-field-row"><label>Planned title<input id="clipsTitle-${key}" maxlength="300" value="${esc(p.planned_title)}" oninput="clipsAutoField('${key}','planned_title',this.value,false,${args})" onblur="clipsAutoBlur('${key}',${args})"></label>${clipsAutoCopyButton(key,'planned_title','planned title')}</div>`:''}
    <div class="clips-field-row"><label>Description / caption<textarea id="clipsDescription-${key}" rows="4" maxlength="10000" oninput="clipsAutoField('${key}','description',this.value,false,${args})" onblur="clipsAutoBlur('${key}',${args})">${esc(p.description)}</textarea></label>${clipsAutoCopyButton(key,'description','caption')}</div>
    <div class="clips-field-row"><label>Pinned comment<textarea id="clipsPinnedComment-${key}" rows="3" maxlength="10000" placeholder="Song links or a comment to pin" oninput="clipsAutoField('${key}','pinned_comment',this.value,false,${args})" onblur="clipsAutoBlur('${key}',${args})">${esc(p.pinned_comment)}</textarea></label>${clipsAutoCopyButton(key,'pinned_comment','pinned comment')}</div>
    ${!hasPlan && p.state==='posted'?`<label>Goes live<input id="clipsLive-${key}" type="datetime-local" value="${esc(p.scheduled_at||'')}" oninput="clipsAutoLive('${key}',this.value,${args})" onblur="clipsAutoBlur('${key}',${args})"></label>${clipsAutoReleaseChip(clip,key,p.scheduled_at,args)}`:''}
    ${!hasPlan && p.state==='scheduled'?`<label>Planned for<input id="clipsSched-${key}" type="datetime-local" value="${esc(p.scheduled_at)}" oninput="clipsAutoField('${key}','scheduled_at',this.value,true,${args})" onblur="clipsAutoBlur('${key}',${args})"></label><small class="clips-post-date-hint">Choose a date to put this on the calendar.</small>`:''}
    </div></details>`;
}
async function clipsAutoCopy(key,field) {
  const entry=clipsAutoEntry('post',key);const text=entry?.payload[field] || '';
  try{await navigator.clipboard.writeText(text);clipsMessage(field==='pinned_comment'?'Pinned comment copied.':field==='planned_title'?'Planned title copied.':'Description copied.');}
  catch(error){clipsMessage('Clipboard access failed. Please try again.',true);}
}
function clipsAutoName(value,immediate=false,id=CLIPS.id,videoId=CLIPS.videoId) {
  const entry=clipsAutoEntry('name','',id,videoId);if(!entry)return;
  entry.payload.name=value;clipsAutoQueue(entry,immediate?0:600);
}
function clipsAutoNameHtml(clip,video) {
  const entry=clipsAutoEntry('name','',clip.id,video.id);
  return `<label>Video name<input id="clipsVideoName" maxlength="120" value="${esc(entry.payload.name)}" oninput="clipsAutoName(this.value,false,${clip.id},${video.id})" onblur="clipsAutoFlush(${clip.id},${video.id})"></label><span class="clips-auto-indicators">${clipsAutoStatusHtml(entry)}</span>`;
}
function clipsAutoNotes(value,id=CLIPS.id) {const e=clipsAutoEntry('notes','',id);e.payload.notes=value;clipsAutoQueue(e);}
function clipsAutoReady(value,id=CLIPS.id) {const e=clipsAutoEntry('ready','',id);e.payload.ready=value;clipsAutoQueue(e,0);}
async function clipsAutoWait() {while(CLIPS_AUTO.busy || CLIPS_AUTO.ready.size)await new Promise(resolve=>setTimeout(resolve,20));}
function clipsAutoUpdateVisible() {
  if(!document.getElementById('clipsDetail') || CLIPS.id==null)return;
  const clip=clipById(CLIPS.id);if(!clip)return;
  clipsUpdateReleaseTime();clipsAutoSyncAll();
  for(const key of Object.keys(CLIP_PLATFORMS))clipsAutoSummary(key);
  for(const button of document.querySelectorAll('.clips-video-version[data-video-id]')) {
    const video=clip.videos?.find(v=>v.id===+button.dataset.videoId);if(!video)continue;
    button.querySelector('strong').textContent=video.name;
    button.querySelector('.clips-video-version-text small').textContent=`${video.duration?studioTime(video.duration):'Duration unavailable'}${video.preferred?' · Preferred':''}${video.exists?'':' · File missing'}`;
    const state=button.querySelector('.clips-video-state');state.textContent=video.status==='scheduled'?'Scheduled':video.status==='posted'?'Posted':'Not posted';state.className=`clips-video-state ${video.status}`;
  }
  const preferred=document.getElementById('clipsPreferred');if(preferred){const current=clipsEditingVideo(clip);preferred.disabled=!!current?.preferred;preferred.textContent=current?.preferred?'Preferred video':'Make preferred';}
  const heading=document.getElementById('clipsPlatformsHeading');if(heading)heading.textContent=`Platforms · ${clipsEditingVideo(clip)?.name || 'Sound clip'}`;
  const title=document.getElementById('clipsDetailTitle');if(title)title.textContent=clipsEditingVideo(clip)?.name || clipsShortName(clip);
  clipsAutoUpdateIndicators();
}
window.addEventListener('beforeunload',event=> {
  const pending=[...CLIPS_AUTO.entries.values()].some(e=>e.dirty || e.sending);
  if(!pending)return;
  for(const e of CLIPS_AUTO.entries.values())if(e.dirty && e.status!=='error'){clearTimeout(e.timer);CLIPS_AUTO.ready.add(e.token);}
  clipsAutoPump();event.preventDefault();event.returnValue='';
});

function clipsAutoLive(key,value,id=CLIPS.id,videoId=CLIPS.videoId) {
  if(value)CLIPS_AUTO.lastDate=value;
  const keys=CLIPS_AUTO.bulk?Object.keys(CLIP_PLATFORMS):[key];
  CLIPS_AUTO.bulk=false;
  setTimeout(clipsAutoRefreshChips,0);
  for(const k of keys) {
    const input=document.getElementById(`clipsLive-${k}`);if(input && k!==key)input.value=value;
    clipsAutoField(k,'scheduled_at',value,true,id,videoId);
  }
}

function clipsAutoReleaseChip(clip,key,cur,args) {
  const d=clip.song_release_date;if(!d)return '';
  const day=String(d).slice(0,10),on=String(cur||'').slice(0,10)===day;
  const label=new Date(day+'T12:00').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
  return `<button type="button" class="clips-release-chip ${on?'on':''}" onclick="clipsAutoReleaseUse('${key}','${day}',${args})">Release day · ${label}${on?' ✓':''}</button>`;
}
function clipsAutoReleaseUse(key,day,id,videoId) {
  const i=document.getElementById(`clipsLive-${key}`),v=day+'T'+((i?.value||'').slice(11)||'19:00');
  if(i)i.value=v;clipsAutoLive(key,v,id,videoId);
}
function clipsAutoRefreshChips() {
  const clip=clipById(CLIPS.id);if(!clip||!clip.song_release_date)return;
  const day=String(clip.song_release_date).slice(0,10);
  for(const k of Object.keys(CLIP_PLATFORMS)) {
    const i=document.getElementById(`clipsLive-${k}`),b=i?.parentElement?.nextElementSibling;
    if(i&&b?.classList.contains('clips-release-chip')){const on=i.value.slice(0,10)===day;b.classList.toggle('on',on);b.textContent=b.textContent.replace(' ✓','')+(on?' ✓':'');}
  }
}
