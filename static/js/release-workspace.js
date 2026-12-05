/* Calendar + compact list. Release records and mutations stay with their owners. */
const RELEASE_WORKSPACE = { openGroups:new Set() };
function releaseWorkspaceFocus(id,source='list') {
  let node=document.querySelector(`#releaseWorkspace .${source==='calendar'?'release-month-song':'release-minimal-row'}[data-release-song="${id}"]`);
  if(!node?.getClientRects().length)node=[...document.querySelectorAll(`#releaseWorkspace [data-release-song="${id}"]`)].find(e=>e.getClientRects().length);
  node?.focus({preventScroll:true});return node;
}
function releaseWorkspaceSelect(id,source='list') {
  const song=R.baseSongs.find(s=>s.id===id);if(!song)return;
  R.selectedReleaseId=id;
  if(song.release_date && !releaseIsHeld(song) && !Number(song.release_saved_for_later)) {
    const date=dateFromYmd(song.release_date);if(date)R.calMonth=new Date(date.getFullYear(),date.getMonth(),1);
  }
  renderReleaseWorkspace();persistWorkspace();
  releaseWorkspaceFocus(id,source);
  const counterpart=document.querySelector(`#releaseWorkspace .${source==='calendar'?'release-minimal-row':'release-month-song'}[data-release-song="${id}"]`);
  if(counterpart?.getClientRects().length)counterpart.scrollIntoView({block:'nearest',inline:'nearest'});
}
function releaseWorkspaceMore(song,source) {
  return song.id===R.selectedReleaseId?`<button type="button" class="release-selection-more" data-release-menu="${song.id}" data-menu-source="${source}" aria-label="Actions for ${esc(song.title)}" aria-haspopup="menu" aria-expanded="false" onclick="releaseWorkspaceMenu(event,${song.id},'${source}')">${SVG_MORE}</button>`:'';
}
function releaseWorkspaceCloseMenu(focus=false) {
  const menu=document.getElementById('releaseWorkspaceMenu');if(!menu)return;
  const {songId,source}=menu.dataset;menu.remove();
  const trigger=document.querySelector(`[data-release-menu="${songId}"][data-menu-source="${source}"]`);
  trigger?.setAttribute('aria-expanded','false');
  if(focus){if(trigger)trigger.focus({preventScroll:true});else releaseWorkspaceFocus(Number(songId),source);}
}
function releaseWorkspaceMenu(event,id,source='list') {
  event.stopPropagation();
  const old=document.getElementById('releaseWorkspaceMenu');
  if(old?.dataset.songId===String(id) && old.dataset.source===source){releaseWorkspaceCloseMenu(true);return;}
  releaseWorkspaceCloseMenu();
  const song=R.baseSongs.find(s=>s.id===id);if(!song)return;
  const items=[['info','Song info'],['edit','Edit song info'],['date',song.release_date?'Change date':'Choose date'],
    ['uploaded',Number(song.is_uploaded)===1?'Mark DistroKid upload needed':'Mark uploaded to DistroKid'],['title','Copy title']];
  if(song.lyrics)items.push(['lyrics','Copy lyrics (DistroKid)'],['uploadInfo','Copy artist, title & lyrics']);
  if(Number(song.clip_count)>0)items.push(['clips',`View clips (${song.clip_count})`]);
  if(song.audio_file_present)items.push(['studio','Make a clip']);
  if(song.state==='planned')items.push(['saved',Number(song.release_saved_for_later)?'Return to main list':'Save for later']);
  items.push(['remove','Remove from tracker']);
  const menu=document.createElement('div');menu.id='releaseWorkspaceMenu';menu.className='release-workspace-menu';
  menu.setAttribute('role','menu');menu.setAttribute('aria-label',`Actions for ${song.title}`);
  menu.dataset.songId=id;menu.dataset.source=source;
  menu.innerHTML=items.map(([action,label])=>`<button type="button" role="menuitem" ${action==='remove'?'class="danger"':''} onclick="releaseWorkspaceAction('${action}',${id},event)">${esc(label)}</button>`).join('');
  document.body.appendChild(menu);
  const anchor=event.currentTarget,rect=anchor.getBoundingClientRect(),bounds=menu.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(rect.right-bounds.width,innerWidth-bounds.width-8))+'px';
  menu.style.top=Math.max(8,Math.min(rect.bottom+5,innerHeight-bounds.height-8))+'px';
  anchor.setAttribute('aria-expanded','true');menu.querySelector('button')?.focus({preventScroll:true});
}
async function releaseWorkspaceAction(action,id,event) {
  const song=R.baseSongs.find(s=>s.id===id);if(!song)return;
  releaseWorkspaceCloseMenu(true);
  try {
    if(action==='info')await openSongSheet(id);
    else if(action==='edit')await editReleaseSongInfo(id);
    else if(action==='date')await openReleaseEditor(id);
    else if(action==='uploaded')await setDistroKidUploaded(id,Number(song.is_uploaded)===1?0:1);
    else if(['title','lyrics','uploadInfo'].includes(action))copySongField(id,action,event);
    else if(action==='clips')await openClipsForSong(id);
    else if(action==='studio')await openStudio(id);
    else if(action==='saved') {
      const saved=Number(song.release_saved_for_later)?0:1;
      await releaseSaveForLater(id,saved);
      if(Number(R.baseSongs.find(s=>s.id===id)?.release_saved_for_later || 0)===saved) {
        RELEASE_WORKSPACE.openGroups.add(saved?'saved':'undated');renderReleaseWorkspace();
        if(R.selectedReleaseId===id)releaseWorkspaceFocus(id);
      }
    }
    else if(action==='remove')await removeFromReleaseTracker(id);
  } catch(error){showAppToast('Could not complete release action: '+error.message);}
}
document.addEventListener('pointerdown',event=>{
  if(!event.target.closest('#releaseWorkspaceMenu,[data-release-menu]'))releaseWorkspaceCloseMenu();
});
document.addEventListener('keydown',event=>{
  const menu=document.getElementById('releaseWorkspaceMenu');if(!menu)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();releaseWorkspaceCloseMenu(true);return;}
  if(event.key==='Tab'){releaseWorkspaceCloseMenu(true);return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();const items=[...menu.querySelectorAll('button')],index=items.indexOf(document.activeElement);
  const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
  items[next]?.focus();
},true);
function releaseWorkspaceArtist(artist) {
  R.artist=artist;renderReleaseBoard();persistWorkspace();
  document.getElementById('releaseWorkspaceArtist')?.focus();
}
function releaseWorkspaceScope(scope) {
  R.listScope=scope==='all'?'all':'month';renderReleaseWorkspace();persistWorkspace();
  document.getElementById('releaseListScope')?.focus();
}
function releaseWorkspaceGroup(key,label,songs) {
  return songs.length?`<details data-release-group="${key}" ${RELEASE_WORKSPACE.openGroups.has(key)?'open':''} ontoggle="if(this.open)RELEASE_WORKSPACE.openGroups.add('${key}');else RELEASE_WORKSPACE.openGroups.delete('${key}')"><summary>${label} (${songs.length})</summary>${songs.map(releaseWorkspaceRow).join('')}</details>`:'';
}
function releaseWorkspaceMonth(step) {
  const current=R.calMonth || dateFromYmd(releaseToday());
  const date=step===0?dateFromYmd(releaseToday()):new Date(current.getFullYear(),current.getMonth()+step,1);
  R.calMonth=new Date(date.getFullYear(),date.getMonth(),1);
  renderReleaseWorkspace();
  persistWorkspace();
  document.querySelector(`#releaseWorkspace [data-month-step="${step}"]`)?.focus({preventScroll:true});
}
function releaseWorkspaceToggle() {
  R.listCollapsed=!R.listCollapsed;
  renderReleaseWorkspace();
  persistWorkspace();
  document.getElementById('releaseListToggle')?.focus({preventScroll:true});
}
function releaseWorkspaceRow(song) {
  const date=dateFromYmd(song.release_date);
  const label=date?date.toLocaleDateString('en-US',{month:'short',day:'numeric'}):'No date';
  return `<div class="release-list-entry ${song.id===R.selectedReleaseId?'selected':''}"><button type="button" class="release-minimal-row ${song.state==='out'?'is-out':''}" data-release-song="${song.id}" aria-pressed="${song.id===R.selectedReleaseId}" style="--artist:${artistDot(song.assigned_artist)}" title="${esc(`${song.title} · ${song.assigned_artist || 'Unassigned'} · ${formatReleaseDate(song.release_date)}`)}" onclick="releaseWorkspaceSelect(${song.id},'list')" ondblclick="openSongSheet(${song.id})"><i aria-hidden="true"></i><span>${esc(song.title || 'Untitled')}</span>${song.state==='out'?'<b class="release-out-mark">✓ Out</b>':''}<time ${date?`datetime="${song.release_date}"`:''}>${label}</time></button>${releaseWorkspaceMore(song,'list')}</div>`;
}
function renderReleaseWorkspace() {
  const host=document.getElementById('releaseWorkspace');if(!host || !R.board)return;
  releaseWorkspaceCloseMenu();
  const month=R.calMonth || dateFromYmd(releaseToday()),year=month.getFullYear(),m=month.getMonth();
  const state=RELEASE_TAB_STATE[R.status] || 'out';
  const available=releaseActiveSongs().filter(releaseMatchesSearch);
  const sort=(a,b)=>(a.release_date || '9999').localeCompare(b.release_date || '9999') || releaseArtistOrder(a)-releaseArtistOrder(b) || (a.title || '').localeCompare(b.title || '');
  const songs=available.filter(song=>state==='all' || song.state===state).sort(sort);
  const dated=songs.filter(s=>s.release_date && !Number(s.release_saved_for_later));
  const monthKey=ymdFromDate(new Date(year,m,1)).slice(0,7);
  const listed=R.listScope==='all'?dated:dated.filter(s=>s.release_date.slice(0,7)===monthKey);
  const undated=available.filter(s=>!s.release_date && !Number(s.release_saved_for_later)).sort(sort);
  const saved=available.filter(s=>Number(s.release_saved_for_later)).sort(sort);
  const held=releaseHeldSongs().filter(releaseMatchesSearch).sort(sort);
  const artistFilter=document.getElementById('releaseWorkspaceArtist');
  if(artistFilter) {
    const artists=[...new Set(['Stillwater Pace','Protest V',...(R.baseSongs || []).map(s=>s.assigned_artist || 'Unassigned'),...(R.artist!=='all'?[R.artist]:[])])];
    artistFilter.innerHTML='<option value="all">All artists</option>'+artists.map(a=>`<option value="${esc(a)}">${esc(a)}</option>`).join('');
    artistFilter.value=R.artist;
  }
  const byDay=new Map();
  for(const song of dated){if(!byDay.has(song.release_date))byDay.set(song.release_date,[]);byDay.get(song.release_date).push(song);}
  const weeks=Math.ceil((new Date(year,m,1).getDay()+new Date(year,m+1,0).getDate())/7);
  let cells='';
  for(let i=0;i<weeks*7;i++) {
    const date=new Date(year,m,1-month.getDay()+i),day=ymdFromDate(date),items=byDay.get(day)||[];
    cells+=`<section class="release-month-day ${date.getMonth()!==m?'other':''} ${day===releaseToday()?'today':''} ${date.getDay()===5?'friday':''}" data-date="${day}" aria-label="${esc(formatReleaseDate(day))}"><time datetime="${day}">${date.getDate()}</time><div class="release-month-items" ${items.length>1?`tabindex="0" role="region" aria-label="Releases for ${day}"`:''}>${items.map(song=>`<div class="release-month-entry ${song.id===R.selectedReleaseId?'selected':''}"><button type="button" class="release-month-song ${song.state==='out'?'is-out':''}" data-release-song="${song.id}" aria-pressed="${song.id===R.selectedReleaseId}" style="--artist:${artistDot(song.assigned_artist)}" title="${esc(`${song.title} · ${song.assigned_artist || 'Unassigned'}`)}" onclick="releaseWorkspaceSelect(${song.id},'calendar')" ondblclick="openSongSheet(${song.id})"><strong>${esc(song.title || 'Untitled')}</strong><small><i aria-hidden="true"></i>${esc(song.assigned_artist || 'Unassigned')}${song.state==='out'?'<b class="release-out-mark">✓ Out</b>':''}</small></button>${releaseWorkspaceMore(song,'calendar')}</div>`).join('')}</div></section>`;
  }
  host.classList.toggle('list-collapsed',R.listCollapsed);
  host.innerHTML=`<aside class="release-minimal-list" aria-label="Release list"><header><h2>Release list</h2><label class="release-list-options"><span class="i-sr">List dates</span><select id="releaseListScope" aria-label="Release list date scope" onchange="releaseWorkspaceScope(this.value)"><option value="month" ${R.listScope!=='all'?'selected':''}>This month</option><option value="all" ${R.listScope==='all'?'selected':''}>All dates</option></select></label><button type="button" class="i-btn-ghost" id="releaseListToggle" title="${R.listCollapsed?'Show release list':'Hide release list'}" aria-label="${R.listCollapsed?'Show release list':'Hide release list'}" aria-expanded="${!R.listCollapsed}" onclick="releaseWorkspaceToggle()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="${R.listCollapsed?'m9 6 6 6-6 6':'m15 6-6 6 6 6'}"></path></svg></button></header><div class="release-minimal-content"><p class="release-list-scope">${esc(state==='all'?'All release states':RELEASE_STATE_LABEL[state])} · ${listed.length} dated</p>${listed.length?listed.map(releaseWorkspaceRow).join(''):'<p class="release-list-empty">No dated releases match this view.</p>'}${releaseWorkspaceGroup('undated','No date yet',undated)}${releaseWorkspaceGroup('saved','Saved for later',saved)}${releaseWorkspaceGroup('held','On hold',held)}</div></aside><section class="release-month" aria-label="Release calendar"><header><nav aria-label="Release calendar month"><button type="button" class="i-btn-ghost" data-month-step="-1" aria-label="Previous release month" onclick="releaseWorkspaceMonth(-1)">‹</button><h2 id="releaseWorkspaceMonth" aria-live="polite">${month.toLocaleDateString('en-US',{month:'long',year:'numeric'})}</h2><button type="button" class="i-btn-ghost" data-month-step="1" aria-label="Next release month" onclick="releaseWorkspaceMonth(1)">›</button><button type="button" class="i-btn-ghost" data-month-step="0" onclick="releaseWorkspaceMonth(0)">Today</button></nav></header><div class="release-month-scroll"><div class="release-month-grid" style="--release-weeks:${weeks}" aria-labelledby="releaseWorkspaceMonth">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=>`<div class="release-month-weekday">${d}</div>`).join('')}${cells}</div></div></section>`;
}
