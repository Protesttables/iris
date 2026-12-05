/* Clip calendar: every saved clip, where its files live, and where it is (or will be) posted.
   Records only. Nothing here posts, uploads, or reminds. */
const CLIPS_UI = { more: false, edit: false, versions: false, extras: false, waiting: false, sidebarCollapsed: false };
let clipsAttentionBusy = false, clipsAttentionAgain = false;
async function clipsRefreshAttention() {
  const button=document.getElementById('clipsModeBtn'),badge=document.getElementById('clipsNavAlert');
  if(!button || !badge)return;
  if(clipsAttentionBusy){clipsAttentionAgain=true;return;}
  clipsAttentionBusy=true;
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
  try {
    const data=await api('/api/clips/attention',{signal:controller.signal});
    const count=Math.max(0,Number(data.overdue)||0);
    badge.hidden=count===0;
    button.classList.toggle('clips-has-overdue',count>0);
    const label=count?`Clip Calendar — ${count} overdue clip${count===1?'':'s'} awaiting Scheduled`:'Clip Calendar';
    button.setAttribute('aria-label',label);button.title=label;
  } catch(error) { /* Keep the last known badge on a transient read failure. */ }
  finally {clearTimeout(timeout);clipsAttentionBusy=false;if(clipsAttentionAgain){clipsAttentionAgain=false;clipsRefreshAttention();}}
}
if(document.getElementById('clipsNavAlert')) {
  clipsRefreshAttention();
  setInterval(()=>{if(!document.hidden)clipsRefreshAttention();},30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)clipsRefreshAttention();});
  window.addEventListener('focus',clipsRefreshAttention);
}
const CLIPS = { clips: [], root: '', rootExists: true, view: 'calendar', videoOnly: false, search: '', status: 'all',
  platform: 'all', artist: 'all', sort: 'recent', gallerySort: 'added_newest', songSort: 'recent', songId: null, selectedClipId: null, month: null, id: null, videoId: null, drafts: {}, expanded: {}, inert: null, returnFocus: null, detailFocus: null, request: 0,
  galleryGrouped: true, galleryStatus: 'all', gallerySongId: null, galleryCollapsed: {}, calendarExpanded: {} };
const CLIP_PLATFORMS = {
  youtube: { label: 'YouTube', short: 'YT' }, tiktok: { label: 'TikTok', short: 'TT' },
  x: { label: 'X', short: 'X' } };
const CLIP_PLATFORM_ICONS = {
  youtube: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4.5" fill="currentColor"/><path d="M10 9.2v5.6l5-2.8z" fill="#14141f"/></svg>',
  tiktok: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3h3.2c.2 2.2 1.6 3.8 3.8 4v3.2c-1.4 0-2.7-.4-3.8-1.2v6.3a5.5 5.5 0 1 1-5.5-5.5c.3 0 .6 0 .9.1v3.3a2.3 2.3 0 1 0 1.4 2.1z" fill="currentColor"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16M20 4L4 20" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>' };
const CLIP_STATUS = { draft: 'Draft', cut: 'Cut', ready: 'Ready', scheduled: 'Planned', posted: 'Scheduled' };
const CLIP_STATUS_HINT = {
  draft: 'Saved in Studio, not in the clips folder yet', cut: 'Files saved in the clips folder',
  ready: 'Marked ready to post', scheduled: 'Planned: has a date on at least one platform, not loaded on the sites yet',
  posted: 'Scheduled on every platform it was planned for' };

/* ── time helpers: dates are stored as local "YYYY-MM-DDTHH:MM" strings, never converted ── */
function clipsParse(value) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value || '');
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null;
}
function clipsWhen(value) {
  const d = clipsParse(value);
  return d ? d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
}
function clipsShortWhen(value) {
  const d = clipsParse(value);
  return d ? `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
}
function clipsClock(value) {
  const d = clipsParse(value);
  return d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
}
function clipsNow() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function clipsDay(value) { return String(value || '').slice(0, 10); }
// updated_at/exported_at come from SQLite CURRENT_TIMESTAMP / datetime('now'): UTC, 'YYYY-MM-DD HH:MM:SS'.
function clipsStamp(value) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(value || '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : 0;
}
function clipsRecent(clip) { return Math.max(clipsStamp(clip.updated_at), clipsStamp(clip.exported_at)); }
function clipsAdded(clip) {
  const t = clipsStamp(clip.exported_at) || clipsStamp(clip.updated_at);
  return t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
}
function clipsMessage(text, error = false) {
  for (const id of ['clipsMessage','clipsDetailMessage']) {
    const el = document.getElementById(id);
    if (el) { el.textContent = text; el.classList.toggle('error', error); }
  }
}
function clipById(id) { return CLIPS.clips.find(c => c.id === id); }
function clipsNextRelease(clip) {
  const times = clipsPostingSources(clip).flatMap(source=>Object.values(source.posts)).filter(p => p.state === 'scheduled' && p.scheduled_at).map(p => p.scheduled_at).sort();
  return times[0] || '';
}
function clipsNeedsAttention(clip) {
  return clip.overdue || clip.stale || (clip.in_library && (!clip.folder_exists || !clip.audio)) || clip.files.some(f => !f.matches) || clip.videos?.some(v=>!v.exists);
}
function clipsAttentionReasons(clip) {
  const why = [];
  if (clip.overdue) why.push('A planned post is past due. Mark it scheduled or change the date.');
  if (clip.stale) why.push('Studio edits are newer than the saved files. Update the library files.');
  if (clip.in_library && !clip.folder_exists) why.push('The clip folder is missing from the clips library.');
  else if (clip.in_library && !clip.audio) why.push('The audio file is missing from the clip folder.');
  if (clip.videos?.some(v=>!v.exists)) why.push('A video version’s file is missing. Replace it or restore its file.');
  if (clip.files.some(f => !f.matches)) why.push('A file in the folder does not match the clip name. Use Fix names.');
  return why;
}

/* ── open / close ── */
async function openClips(focusId = null, options = {}) {
  if (typeof clipsAutoFlush === 'function') clipsAutoFlush();
  if (typeof clipsGalleryClosePlayer === 'function') clipsGalleryClosePlayer(false);
  if (document.getElementById('studioPanel')) {
    closeStudio();
    if (document.getElementById('studioPanel')) return;   // user chose to keep editing
  }
  CLIPS.videoOnly = !!options.videoOnly;
  CLIPS.songFocus = false;
  if (CLIPS.videoOnly) {
    CLIPS.galleryGrouped = true;
    CLIPS.viewerSongId = undefined; CLIPS.viewerPages = {}; CLIPS.viewerCalendarOpen = false;
    CLIPS.hideUsed = false; CLIPS.priorityOnly = false;
    CLIPS.view = 'videos'; CLIPS.search = ''; CLIPS.status = 'all'; CLIPS.platform = 'all';
    CLIPS.artist = 'all'; CLIPS.songId = null; CLIPS.selectedClipId = null;
    CLIPS.galleryStatus = 'all'; CLIPS.gallerySongId = null; CLIPS.galleryCollapsed = {};
  } else if (options.view === 'calendar' || (!document.getElementById('clipsPanel') && CLIPS.view === 'videos')) {
    CLIPS.view = 'calendar';
  }
  if (!document.getElementById('clipsPanel')) {
    const panel = document.createElement('section');
    panel.id = 'clipsPanel';
    panel.className = `i-clips${CLIPS.view==='calendar'?' clips-calendar-view':CLIPS.view==='videos'?' clips-gallery-view':''}`;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', 'Clip calendar');
    panel.innerHTML = `<header class="clips-header"><div><span class="studio-kicker" id="clipsKicker">IRIS / CLIPS</span><h1 id="clipsHeading">Clip calendar</h1></div>
        <div class="clips-header-actions"><button class="i-btn-ghost" id="clipsSidebarToggle" type="button" aria-expanded="true" onclick="clipsToggleSidebar()">Hide sidebar</button><button class="i-btn-ghost" id="clipsOpenStudio" type="button" onclick="openStudio()">Open Studio</button><button class="i-btn-ghost" id="clipsRefresh" onclick="clipsRefresh(this)">Refresh</button><button class="i-btn-ghost" id="clipsOpenViewer" onclick="clipsOpenViewer()">▶ Clip viewer</button><button class="i-btn-ghost" onclick="closeClips()">Back to Iris</button></div></header>
      <div class="clips-wrap"><div id="clipsMessage" role="status" aria-live="polite"></div>
        <div class="clips-tools"><div class="clips-sidebar-actions"></div><div class="clips-toolbar">
          <div class="clips-seg" role="group" aria-label="View"><button type="button" id="clipsView-calendar" onclick="clipsSetView('calendar')">Calendar</button><button type="button" id="clipsView-videos" onclick="clipsSetView('videos')">Clip viewer</button><button type="button" id="clipsView-list" onclick="clipsSetView('list')">Songs</button></div>
          <button type="button" class="clips-count" id="clipsVideoOnly" aria-pressed="false" onclick="clipsSetVideoOnly()">▶ Videos only <b id="clipsVideoCount"></b></button>
          <input id="clipsSearch" type="search" placeholder="Search songs or clips" autocomplete="off" aria-label="Search songs or clips" oninput="CLIPS.search=this.value;CLIPS.gallerySongId=null;clipsRender()">
          <span id="clipsFilters" class="clips-filters">
            <select id="clipsPlatform" aria-label="Platform filter" onchange="CLIPS.platform=this.value;clipsRender()">
              <option value="all">All platforms</option>
              ${Object.entries(CLIP_PLATFORMS).map(([k, m]) => `<option value="notposted:${k}">Not scheduled on ${m.label}</option>`).join('')}
              ${Object.entries(CLIP_PLATFORMS).map(([k, m]) => `<option value="posted:${k}">Scheduled on ${m.label}</option>`).join('')}
            </select>
            <select id="clipsSort" aria-label="Sort clips" onchange="if(CLIPS.view==='videos')CLIPS.gallerySort=this.value;else CLIPS.sort=this.value;clipsRender()">
              <option value="position">Song position</option><option value="recent">Recently edited</option><option value="duration">Longest first</option><option value="next">Next release</option><option value="name">Name A–Z</option>
            </select></span></div>
        <div id="clipsArtists" class="clips-artists" aria-label="Clips per artist"></div>
        <div id="clipsCounts" class="clips-counts" aria-label="Filter by status"></div></div>
        <div id="clipsBody"></div>
        <p id="clipsRootNote" class="clips-root-note"></p></div>
      <aside id="clipsDetail" class="clips-detail" aria-label="Clip details" hidden></aside>`;
    document.body.appendChild(panel);
    CLIPS.calendarResize = new ResizeObserver(clipsFitCalendar);
    const wrap = panel.querySelector('.clips-wrap');
    CLIPS.calendarResize.observe(wrap);
    for (const child of wrap.children) if (child.id !== 'clipsBody') CLIPS.calendarResize.observe(child);
    CLIPS.returnFocus = document.activeElement;
    if (typeof irisMountNavigation === 'function') irisMountNavigation(panel, 'clipsModeBtn');
    CLIPS.inert = [...document.body.children].filter(el => el !== panel && el.tagName !== 'SCRIPT' && el.id !== 'irisMascot').map(el => [el, el.inert]);
    CLIPS.inert.forEach(([el]) => { el.inert = true; });
    panel.querySelector('button').focus();
  }
  CLIPS.id = null;
  CLIPS.detailFocus = null;
  // Paint the correct workspace shell before the library request can yield.
  clipsRender();
  await clipsLoad();
  if (focusId != null && clipById(focusId)) clipsOpenDetail(focusId);
}
function openClipsVideos() { return openClips(null, { videoOnly: true }); }
function closeClips() {
  CLIPS.calendarResize?.disconnect();
  CLIPS.calendarResize = null;
  if (typeof clipsGalleryClosePlayer === 'function') clipsGalleryClosePlayer(false);
  if (typeof clipsAutoFlush === 'function') clipsAutoFlush();
  document.getElementById('clipsVideo')?.pause();
  ++CLIPS.request;
  if (typeof irisRestoreNavigation === 'function') irisRestoreNavigation(document.getElementById('clipsPanel'));
  document.getElementById('clipsPanel')?.remove();
  CLIPS.inert?.forEach(([el, value]) => { el.inert = value; });
  CLIPS.inert = null; CLIPS.id = null; CLIPS.drafts = {};
  if (CLIPS.returnFocus?.isConnected) CLIPS.returnFocus.focus();
  else document.getElementById('releaseClipsBtn')?.focus();
}
async function clipsLoad() {
  const token = ++CLIPS.request;
  clipsMessage('Loading clips…');
  try {
    const data = await api('/api/clips');
    if (token !== CLIPS.request) return;
    CLIPS.clips = data.clips; CLIPS.needsClips = data.needs_clips || []; CLIPS.root = data.root; CLIPS.rootExists = data.root_exists;
    clipsMessage('');
    if (typeof releaseSyncClipCounts === 'function') releaseSyncClipCounts(CLIPS.clips);
    clipsRender();
    return true;
  } catch (error) { if (token === CLIPS.request) clipsMessage(error.message, true); return false; }
}
function clipsReplace(clip) {
  const i = CLIPS.clips.findIndex(c => c.id === clip.id);
  if (i >= 0) CLIPS.clips[i] = clip; else CLIPS.clips.unshift(clip);
}
async function clipsRevealRoot() {
  try { await api('/api/clips/reveal-root', { method: 'POST' }); clipsMessage('Opened the clips folder in Explorer.'); }
  catch (error) { clipsMessage(error.message, true); }
}
/* Opens Explorer with the selected video file highlighted. */
async function clipsRevealVideo(id) {
  const videoId = CLIPS.videoId;
  const url = videoId == null ? `/api/clips/${id}/reveal` : `/api/clips/${id}/videos/${videoId}/reveal`;
  try { await api(url, { method: 'POST' }); clipsMessage('Opened Explorer with the video selected.'); }
  catch (error) { clipsMessage(error.message, true); }
}
async function clipsReveal(id) {
  try { await api(`/api/clips/${id}/reveal`, { method: 'POST' }); clipsMessage('Opened in Explorer.'); }
  catch (error) { clipsMessage(error.message, true); }
}
function clipsRowClick(event, id) {
  if (event.target.closest('button, a, input, select, textarea, label')) return;
  clipsOpenDetail(id);
}
function clipsTileKey(event, id) {
  if (!event.target.classList?.contains('clips-selected-card') || !['Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  if (!event.repeat) clipsOpenDetail(id);
}
function clipsNewFromSong(id) {
  const clip = clipById(id);
  if (!clip) return;
  closeClips();
  openStudio(clip.song_id);
}
async function clipsOpenInStudio(id) {
  const clip = clipById(id);
  try {
    const { projects } = await api('/api/studio/projects');
    const project = projects.find(p => p.id === id);
    if (!clip || !project) throw new Error('That clip could not be found in Studio.');
    closeClips();
    openStudio(clip.song_id, project);
  } catch (error) { clipsMessage(error.message, true); }
}

/* ── list / filters ── */
function clipsSetView(view) { CLIPS.songFocus = false; if (view !== 'videos' && typeof clipsGalleryClosePlayer === 'function') clipsGalleryClosePlayer(false); CLIPS.view = view; if (view === 'calendar') CLIPS.videoOnly = false; clipsRender(); }
function clipsSetVideoOnly() { CLIPS.videoOnly = !CLIPS.videoOnly; if (CLIPS.videoOnly) CLIPS.view = 'list'; CLIPS.songId = null; CLIPS.selectedClipId = null; clipsRender(); }
function clipsSetStatus(status) { CLIPS.status = CLIPS.status === status ? 'all' : status; clipsRender(); }
function clipsVisible() {
  const query = CLIPS.search.trim().toLowerCase();
  const [mode, platform] = CLIPS.platform.split(':');
  let list = CLIPS.clips.filter(c => {
    if (CLIPS.videoOnly && !(c.videos?.length || c.video)) return false;
    if (CLIPS.artist !== 'all' && (c.artist || 'Unassigned') !== CLIPS.artist) return false;
    if (query && !`${c.name} ${c.title} ${c.artist} ${c.code}`.toLowerCase().includes(query)) return false;
    if (CLIPS.status === 'attention' ? !clipsNeedsAttention(c) : CLIPS.status !== 'all' && c.status !== CLIPS.status) return false;
    if (mode === 'notposted' && clipsPostingSources(c).every(v=>v.posts[platform]?.state==='posted')) return false;
    if (mode === 'posted' && !clipsPostingSources(c).some(v=>v.posts[platform]?.state==='posted')) return false;
    return true;
  });
  if (CLIPS.sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
  if (CLIPS.sort === 'next') list = [...list].sort((a, b) => (clipsNextRelease(a) || '9999').localeCompare(clipsNextRelease(b) || '9999'));
  if (CLIPS.sort === 'position') list = [...list].sort((a,b) => (a.start || 0)-(b.start || 0) || a.id-b.id);
  if (CLIPS.sort === 'duration') list = [...list].sort((a,b) => (b.length || 0)-(a.length || 0) || a.id-b.id);
  if (CLIPS.sort === 'recent') list = [...list].sort((a,b) => clipsRecent(b)-clipsRecent(a) || b.id-a.id);
  return list;
}
function clipsArtistColor(name) { return name === 'Stillwater Pace' ? '#00d8ff' : name === 'Protest V' ? '#ff297d' : (typeof artistDot === 'function' ? artistDot(name || 'Unassigned') : '#8A8798'); }
function clipsSetArtist(name) { CLIPS.artist = CLIPS.artist === name ? 'all' : name; CLIPS.gallerySongId = null; clipsRender(); }
function clipsArtistStrip() {
  const stats = {};
  for (const name of ['Stillwater Pace', 'Protest V']) stats[name] = { total: 0, posted: 0 };
  for (const c of CLIPS.clips) {
    const name = c.artist || 'Unassigned';
    const row = stats[name] || (stats[name] = { total: 0, posted: 0 });
    row.total++; if (c.status === 'posted') row.posted++;
  }
  return Object.entries(stats).map(([name, v]) => `<button type="button" class="clips-artist ${CLIPS.artist === name ? 'on' : ''}" style="--artist:${clipsArtistColor(name)}" aria-pressed="${CLIPS.artist === name}" title="${esc(`${name}: ${v.total} clip${v.total === 1 ? '' : 's'}, ${v.posted} scheduled. Click to filter.`)}" onclick="clipsSetArtist(${esc(JSON.stringify(name))})"><i></i><span>${esc(name)}</span><b>${v.total}</b>${v.posted ? `<small>${v.posted} scheduled</small>` : ''}</button>`).join('');
}
function clipsToggleSidebar() {
  CLIPS_UI.sidebarCollapsed = !CLIPS_UI.sidebarCollapsed;
  clipsRender(true);
}
function clipsStarHtml(clip) {
  const on = !!clip.priority;
  return `<button type="button" class="clips-star${on ? ' on' : ''}" aria-pressed="${on}" aria-label="${on ? 'Remove priority' : 'Mark as priority'}: ${esc(clip.title || clip.name)}" title="${on ? 'Priority. Click to remove' : 'Mark as priority'}" onclick="clipsTogglePriority(event,${clip.id})">${on ? '\u2605' : '\u2606'}</button>`;
}
async function clipsTogglePriority(event, id) {
  event?.stopPropagation(); event?.preventDefault();
  const clip = clipById(id);
  if (!clip) return;
  try {
    const result = await api(`/api/clips/${id}`, { method: 'PATCH', body: JSON.stringify({ priority: !clip.priority }) });
    clipsReplace(result.clip); clipsRender();
  } catch (error) { clipsMessage(error.message, true); }
}
function clipsPriorityStripHtml(waiting) {
  const picks = waiting.filter(({ clip }) => clip.priority);
  return `<section class="clips-priority-strip" aria-label="Priority queue"><h3><span class="star">\u2605</span> Priority queue <span class="n">${picks.length}</span></h3>${picks.length
    ? `<div class="clips-priority-items">${picks.map(({ clip: c, source: v }) => `<button type="button" class="clips-waiting-item clips-priority-item" style="--artist:${clipsArtistColor(c.artist)}" onclick="clipsOpenDetail(${c.id},${v.id ?? 'null'})"><i></i>${esc(c.title)}<small>${esc(v.id == null ? clipsShortName(c) : v.name)}</small></button>`).join('')}</div>`
    : '<p>Star a clip and it waits here until it is scheduled.</p>'}</section>`;
}
function clipsRender(keepDetail = false) {
  const body = document.getElementById('clipsBody');
  if (!body) return;
  const gallery = CLIPS.view === 'videos';
  const sidebarToggle = document.getElementById('clipsSidebarToggle');
  sidebarToggle.hidden = CLIPS.view !== 'calendar';
  const sidebarLabel=CLIPS_UI.sidebarCollapsed?'Show sidebar':'Hide sidebar';
  sidebarToggle.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>';
  sidebarToggle.setAttribute('aria-label',sidebarLabel);
  sidebarToggle.title=sidebarLabel;
  sidebarToggle.setAttribute('aria-expanded', String(!CLIPS_UI.sidebarCollapsed));
  document.getElementById('clipsPanel').classList.toggle('clips-sidebar-collapsed', CLIPS_UI.sidebarCollapsed);
  if (typeof irisNavigationActive === 'function' && document.getElementById('clipsPanel')?.classList.contains('iris-shared-navigation')) irisNavigationActive(gallery ? 'videosModeBtn' : 'clipsModeBtn');
  document.getElementById('clipsPanel').classList.toggle('clips-gallery-view', gallery);
  document.getElementById('clipsPanel').classList.toggle('clips-calendar-view', CLIPS.view === 'calendar');
  document.getElementById('clipsPanel').classList.toggle('clips-song-focus', !!CLIPS.songFocus && CLIPS.view === 'list');
  document.getElementById('clipsPanel').setAttribute('aria-label', gallery ? 'Clip viewer' : 'Clip calendar');
  document.getElementById('clipsHeading').textContent = gallery ? 'Clip viewer' : 'Clip calendar';
  document.getElementById('clipsKicker').textContent = gallery ? 'IRIS / THE VIDEO COLLECTION' : 'IRIS / CLIPS';
  for (const view of ['list', 'calendar', 'videos']) {
    const button = document.getElementById(`clipsView-${view}`);
    button.classList.toggle('on', CLIPS.view === view); button.setAttribute('aria-pressed', String(CLIPS.view === view));
  }
  document.getElementById('clipsOpenViewer').hidden = gallery;
  document.getElementById('clipsSearch').value = CLIPS.search;
  document.getElementById('clipsSearch').placeholder = gallery ? 'Search songs, clips or video versions' : 'Search songs or clips';
  document.getElementById('clipsSearch').setAttribute('aria-label', gallery ? 'Search songs, clips or video versions' : 'Search songs or clips');
  const videoButton = document.getElementById('clipsVideoOnly');
  videoButton.classList.toggle('on', CLIPS.videoOnly);
  videoButton.setAttribute('aria-pressed', String(CLIPS.videoOnly));
  videoButton.hidden = CLIPS.view !== 'list';
  document.getElementById('clipsVideoCount').textContent = CLIPS.clips.filter(c => c.videos?.length || c.video).length;
  document.getElementById('clipsPlatform').value = CLIPS.platform;
  const sortOptions = gallery
    ? [['tier','Release order: this week, upcoming, released'],['recent','Recently edited'],['added_newest','Recently added'],['added_oldest','Oldest added'],['title','Song title A–Z'],['artist','Artist A–Z'],['release','Song release · Earliest first'],['releaseNewest','Song release · Latest first'],['duration','Longest first'],['position','Song position']]
    : [['position','Song position'],['recent','Recently edited'],['duration','Longest first'],['next','Next release'],['name','Name A–Z']];
  document.getElementById('clipsSort').innerHTML = sortOptions.map(([key,label])=>`<option value="${key}">${label}</option>`).join('');
  document.getElementById('clipsSort').value = gallery ? CLIPS.gallerySort : CLIPS.sort;
  document.getElementById('clipsFilters').hidden = CLIPS.view === 'calendar';
  document.getElementById('clipsSort').setAttribute('aria-label', gallery ? 'Sort videos' : 'Sort clips');
  const counts = { all: CLIPS.clips.length, attention: CLIPS.clips.filter(clipsNeedsAttention).length };
  for (const key of Object.keys(CLIP_STATUS)) counts[key] = CLIPS.clips.filter(c => c.status === key).length;
  const tab = (key, label, title) => `<button type="button" class="clips-count ${CLIPS.status === key ? 'on' : ''} ${key === 'attention' && counts[key] ? 'warn' : ''}" aria-pressed="${CLIPS.status === key}" title="${esc(title)}" onclick="clipsSetStatus('${key}')">${label} <b>${counts[key]}</b></button>`;
  const strip = document.getElementById('clipsArtists'); if (strip) { strip.innerHTML = gallery ? clipsGalleryArtistsHtml() : clipsArtistStrip(); strip.setAttribute('aria-label', gallery ? 'Videos per artist' : 'Clips per artist'); }
  document.getElementById('clipsCounts').innerHTML = gallery ? clipsGalleryCountsHtml() : CLIPS.view === 'list'
    ? Object.entries(CLIP_STATUS).map(([k, label]) => tab(k, label, CLIP_STATUS_HINT[k])).join('') + tab('attention', 'Needs attention', 'Past-due posts, stale files, missing files, or mismatched names')
    : '';
  const tools = document.querySelector('#clipsPanel .clips-tools');
  const header=document.querySelector('#clipsPanel .clips-header');
  const sidebarActions=tools.querySelector('.clips-sidebar-actions');
  const studioButton=document.getElementById('clipsOpenStudio');
  const calendar=CLIPS.view==='calendar';
  header.hidden=calendar || gallery;
  if(calendar)sidebarActions.append(studioButton,sidebarToggle);
  else header.querySelector('.clips-header-actions').prepend(sidebarToggle,studioButton);
  tools.querySelector('.clips-cal-head')?.remove();
  tools.querySelector('.clips-month-list')?.remove();
  const inlinePlayer = document.getElementById('clipsMiniPlayer');
  const inlinePlaying = inlinePlayer && !inlinePlayer.querySelector('video').paused;
  body.innerHTML = gallery ? clipsGalleryHtml() : CLIPS.view === 'calendar' ? clipsCalendarHtml() : clipsListHtml();
  if(typeof clipsViewerToolbar==='function')clipsViewerToolbar(gallery);
  if (inlinePlayer) clipsGalleryRestorePlayer(inlinePlayer,inlinePlaying);
  const clearedViewerDetail=gallery && clipsViewerSyncDetail();
  if (CLIPS.view === 'calendar') {
    tools.appendChild(body.querySelector('.clips-cal-head'));
    tools.appendChild(body.querySelector('.clips-month-list'));
  }
  document.getElementById('clipsRootNote').innerHTML = `Clips folder: <code>${esc(CLIPS.root)}</code>${CLIPS.rootExists ? '' : ' (created when you save your first clip)'}`;
  if (!keepDetail || clearedViewerDetail) clipsRenderDetail();
  requestAnimationFrame(clipsFitCalendar);
}
function clipsFitCalendar() {
  if(typeof clipsViewerKeepSelectionVisible==='function')clipsViewerKeepSelectionVisible();
  const wrap = document.querySelector('#clipsPanel.clips-calendar-view .clips-wrap');
  const calendar = wrap?.querySelector('.clips-cal-scroll');
  if (!calendar) return;
  // Use the unscrolled position so inspecting the waiting list cannot resize the month.
  const top = calendar.getBoundingClientRect().top + wrap.scrollTop;
  const bottom = wrap.getBoundingClientRect().bottom;
  const note = wrap.querySelector('.clips-calendar-note');
  const height = Math.max(180, Math.floor(bottom - top - (note?.offsetHeight || 14) - 22));
  wrap.style.setProperty('--clips-calendar-height', height + 'px');
}
function clipChip(clip, key, videoId = clipsVideoForPost(clip,key)) {
  const meta = CLIP_PLATFORMS[key], post = clip.posts[key];
  const active = post && (post.state==='posted' || (post.state==='scheduled' && post.scheduled_at));
  const state = active ? post.state : 'none';
  const text = !active ? meta.short : post.state === 'posted' ? `${meta.short} ✓` : `${meta.short} ${clipsShortWhen(post.scheduled_at)}`;
  const title = !active ? `${meta.label}: not planned${post?.planned_title || post?.description ? ' · Draft text saved' : ''}` : post.state === 'posted' ? `${meta.label}: scheduled ${clipsWhen(post.posted_at)}` : `${meta.label}: planned ${clipsWhen(post.scheduled_at)}`;
  const late = post?.state === 'scheduled' && post.scheduled_at < clipsNow();
  return `<button type="button" class="clips-chip ${state} ${late ? 'late' : ''}" title="${esc(title)}" onclick="clipsOpenDetail(${clip.id},${videoId ?? 'null'})">${esc(text)}</button>`;
}
function clipsShortName(clip) {
  const prefix = `${clip.title?.trim() || 'Untitled'} — ${clip.artist?.trim() || 'Unassigned'}`;
  return clip.name === prefix || (clip.name.startsWith(prefix + ' ') && /^\d+m\d+s-\d+m\d+s$/.test(clip.name.slice(prefix.length + 1)))
    ? `Clip ${clip.code}` : clip.name;
}
function clipsSongGroups(list = clipsVisible()) {
  const groups = new Map();
  for (const clip of list) {
    if (!groups.has(clip.song_id)) groups.set(clip.song_id, { id:clip.song_id, title:clip.title, artist:clip.artist || 'Unassigned', version:clip.version || '', clips:[], updated:0, next:'' });
    const group=groups.get(clip.song_id);
    group.clips.push(clip);
    group.updated=Math.max(group.updated, clipsRecent(clip));
    const next=clipsNextRelease(clip);
    if (next && (!group.next || next<group.next)) group.next=next;
  }
  return [...groups.values()].sort((a,b)=> {
    const title=a.title.localeCompare(b.title,undefined,{numeric:true,sensitivity:'base'}) || a.id-b.id;
    if(CLIPS.songSort==='title') return title;
    if(CLIPS.songSort==='artist') return a.artist.localeCompare(b.artist) || title;
    if(CLIPS.songSort==='next') return (a.next || '9999').localeCompare(b.next || '9999') || title;
    return b.updated-a.updated || title;
  });
}
function clipsSelectSong(id) {
  CLIPS.songId=id; CLIPS.selectedClipId=null;
  clipsCloseDetail(); clipsRender();
}
function clipsSelectClip(id) {
  const clip=clipById(id); if(!clip) return;
  CLIPS.songId=clip.song_id; CLIPS.selectedClipId=id;
  clipsCloseDetail(); clipsRender();
}
function clipsListHtml() {
  if (!CLIPS.clips.length) return `<div class="clips-empty"><h2>No clips yet</h2><p>Pick a song in Release Tracker, use its menu, Make a clip, choose a start and end, then press <b>Save to library</b>. It lands here, in its own folder with its audio and timestamped lyrics.</p></div>`;
  const list = clipsVisible(), groups=clipsSongGroups(list);
  if (!list.length) return '<div class="clips-empty"><p>No clips match these filters.</p></div>';
  if(!groups.some(g=>g.id===CLIPS.songId)) {CLIPS.songId=groups[0].id;CLIPS.selectedClipId=null;}
  const group=groups.find(g=>g.id===CLIPS.songId);
  if(!group.clips.some(c=>c.id===CLIPS.selectedClipId)) CLIPS.selectedClipId=group.clips[0].id;
  const selected=group.clips.find(c=>c.id===CLIPS.selectedClipId);
  if (CLIPS.songFocus && typeof clipsSongFocusHtml === 'function') return clipsSongFocusHtml({ ...group, clips: CLIPS.clips.filter(c => c.song_id === group.id) });
  const total=CLIPS.clips.filter(c=>c.song_id===group.id).length;
  return `<div class="clips-organizer"><nav class="clips-song-nav" aria-label="Songs with clips"><div class="clips-song-nav-heading"><h2>Songs</h2><small>${groups.length} song${groups.length===1?'':'s'} · ${list.length} clip${list.length===1?'':'s'}${list.length!==CLIPS.clips.length ? ` of ${CLIPS.clips.length}` : ''}</small></div>
    <label class="clips-song-sort">Sort songs<select aria-label="Sort songs" onchange="CLIPS.songSort=this.value;clipsRender()">${[['recent','Recently worked on'],['title','Song title'],['artist','Artist'],['next','Next release']].map(([key,label])=>`<option value="${key}" ${CLIPS.songSort===key?'selected':''}>${label}</option>`).join('')}</select></label>
    <div class="clips-song-list">${groups.map(g=> {
      const all=CLIPS.clips.filter(c=>c.song_id===g.id).length;
      return `<button type="button" class="clips-song-button ${g.id===CLIPS.songId?'selected':''}" style="--artist:${clipsArtistColor(g.artist)}" aria-pressed="${g.id===CLIPS.songId}" onclick="clipsSelectSong(${g.id})">${typeof coverStaticMarkup==='function'?coverStaticMarkup({title:g.title},'small'):''}<span><strong>${esc(g.title)}</strong><small>${esc(g.artist)}${g.version?` · ${esc(g.version)}`:''}</small><small>${g.clips.length===all ? `${all} clip${all===1?'': 's'}` : `${g.clips.length} of ${all} clip${all===1?'': 's'}`}</small></span></button>`;
    }).join('')}</div></nav>
    <section class="clips-song-main" aria-label="Selected song clips"><div class="clips-song-heading"><div><h2>${esc(group.title)}</h2><p><span style="color:${clipsArtistColor(group.artist)}">${esc(group.artist)}</span>${group.version?` · ${esc(group.version)}`:''} · ${group.clips.length===total?`${total} clip${total===1?'': 's'}`:`${group.clips.length} of ${total} clip${total===1?'': 's'} match filters`}</p></div><button class="i-btn-hot" onclick="clipsNewFromSong(${selected.id})">New clip</button></div>
    <div class="clips-song-table-wrap"><table class="clips-song-table"><thead><tr><th>Clip</th><th>Song section</th><th>Duration</th><th>Status</th><th>Video</th><th>Added</th></tr></thead><tbody>${group.clips.map(c=>`<tr class="${c.id===CLIPS.selectedClipId?'selected':''} ${clipsNeedsAttention(c)?'attention':''}" onclick="clipsRowClick(event,${c.id})"><td><button class="clips-song-clip" title="${esc(c.name)}" aria-pressed="${c.id===CLIPS.selectedClipId}" onclick="clipsOpenDetail(${c.id})">${esc(clipsShortName(c))}</button></td><td>${studioTime(c.start)}–${studioTime(c.end)}</td><td>${studioTime(c.length)}</td><td><span class="clips-status ${c.status}" title="${esc(CLIP_STATUS_HINT[c.status])}">${CLIP_STATUS[c.status]}</span>${clipsNeedsAttention(c)?'<span class="clips-song-attention" title="This clip needs attention">!</span>':''}</td><td><span class="clips-song-video ${c.video?'attached':''}">${esc(clipsVideoSummary(c))}</span></td><td>${esc(clipsAdded(c))}</td></tr>`).join('')}</tbody></table></div>
    <section class="clips-selected-card" aria-label="Selected clip. Press Enter to open details." tabindex="0" onclick="clipsRowClick(event,${selected.id})"><div class="clips-selected-heading"><div><span class="studio-kicker">SELECTED CLIP / ${esc(selected.code)}</span><h3 title="${esc(selected.name)}">${esc(clipsShortName(selected))}</h3><p>${studioTime(selected.start)}–${studioTime(selected.end)} · ${studioTime(selected.length)}</p></div><span class="clips-status ${selected.status}">${CLIP_STATUS[selected.status]}</span></div>
    <div class="clips-selected-files"><span>${selected.audio?'Audio saved':'No audio saved'}</span><span>${esc(clipsVideoSummary(selected))}</span><span>${selected.lyrics_timed?'Lyrics timed':'Lyrics need timing'}</span></div>
    <div class="clips-selected-platforms"><span>Platforms</span><div class="clips-chips">${Object.keys(CLIP_PLATFORMS).map(key=>clipChip(selected,key)).join('')}</div></div>
    ${clipsNeedsAttention(selected)?`<ul class="clips-why">${clipsAttentionReasons(selected).map(reason=>`<li>${esc(reason)}</li>`).join('')}</ul>`:''}
    <div class="clips-selected-actions">${selected.video?`<button class="i-btn-hot" onclick="clipsWatch(${selected.id})" aria-label="Watch video">▶ Watch video</button>`:''}<button class="i-btn-ghost" onclick="clipsOpenInStudio(${selected.id})">Open in Studio</button><button class="i-btn-ghost" onclick="clipsReveal(${selected.id})" ${selected.in_library?'':'disabled'}>Show in folder</button></div></section></section></div>`;
}


/* ── calendar ── */
function clipsShiftMonth(delta) {
  const m = CLIPS.month || new Date();
  CLIPS.month = delta === 0 ? new Date() : new Date(m.getFullYear(), m.getMonth() + delta, 1);
  clipsRender();
}
function clipsSetMonth(value) {
  if (!/^\d{4}-\d{2}$/.test(value)) return;
  const [year, month] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12) return;
  const date = new Date(0); date.setFullYear(year, month - 1, 1); date.setHours(0, 0, 0, 0);
  CLIPS.month = date; clipsRender();
  document.getElementById('clipsMonthPicker')?.focus({preventScroll:true});
}
/* Click a platform chip: first click opens the details; once they are open for this clip,
   each click toggles that one platform planned <-> scheduled (green). Keeps the planned time. */
function clipsChipClick(event, id, videoId, key, day) {
  event.stopPropagation();
  const clip = clipById(id); if (!clip) return;
  const open = CLIPS.id === id && (CLIPS.videoId ?? null) === (videoId ?? null) && CLIPS.sel?.day === day;
  if (!open) { clipsOpenDetail(id, videoId, day); return; }
  const source = clipsPostingSources(clip).find(v => (v.id ?? null) === (videoId ?? null)); if (!source) return;
  const post = source.posts[key]; if (!post) return;
  const entry = clipsAutoEntry('post', key, id, videoId); if (!entry) return;
  const markDone = post.state !== 'posted';
  entry.payload.state = markDone ? 'posted' : 'scheduled';
  if (markDone) entry.payload.posted_at = entry.payload.scheduled_at || post.scheduled_at || '';
  clipsAutoQueue(entry, 0);
  const platNode = document.getElementById(`clipsPlat-${key}`); // keep the panel's Planned/Scheduled buttons in step
  if (platNode) platNode.outerHTML = clipsAutoPlatformHtml(clip, key);
  const chip = event.currentTarget;
  chip.classList.remove('scheduled', 'late', 'posted'); chip.classList.add(markDone ? 'posted' : 'scheduled');
  chip.innerHTML = CLIP_PLATFORM_ICONS[key];
  chip.setAttribute('aria-pressed', String(markDone));
  chip.setAttribute('aria-label', `${CLIP_PLATFORMS[key].label}: ${markDone ? 'Scheduled' : 'Planned'}. Toggle scheduled state.`);
  post.state = entry.payload.state; // keep local data in step so "next platform" sees it
  if (markDone) clipsAutoAdvance(key);
}
function clipsExpandDay(day) { CLIPS.expanded[day] = !CLIPS.expanded[day]; clipsRender(); }
function clipsToggleCalendarTile(event,day,id,videoId,expanded) {
  event.stopPropagation();
  CLIPS.calendarExpanded[`${day}:${id}:${videoId ?? 'clip'}`] = expanded;
  clipsRender(true);
  const selector = `.clips-day-items [data-day="${day}"][data-clip-id="${id}"][data-video-id="${videoId ?? ''}"]`;
  document.querySelector(selector)?.focus({preventScroll:true});
}
function clipsCalendarHtml() {
  const month = CLIPS.month || (CLIPS.month = new Date());
  const year = month.getFullYear(), index = month.getMonth();
  const first = new Date(year, index, 1), start = new Date(year, index, 1 - first.getDay());
  const weeks = Math.ceil((first.getDay() + new Date(year, index + 1, 0).getDate()) / 7);
  const query = CLIPS.search.trim().toLowerCase();
  const entries = {};
  for (const clip of CLIPS.clips) {
    if (CLIPS.artist !== 'all' && (clip.artist || 'Unassigned') !== CLIPS.artist) continue;
    if (query && !`${clip.name} ${clip.title} ${clip.artist}`.toLowerCase().includes(query)) continue;
    for (const source of clipsPostingSources(clip)) {
      const days = {};
      for (const [key, post] of Object.entries(source.posts)) {
        if (!CLIP_PLATFORMS[key]) continue;
        if (post.state !== 'posted' && post.state !== 'scheduled') continue;
        const when = post.scheduled_at || post.posted_at; // stay on the planned date; marking it never moves the tile
        if (!when) continue;
        const day = clipsDay(when);
        const tile = days[day] ||= { clip, videoId: source.id, videoName: source.id == null ? '' : source.name, when, posts: {} };
        tile.posts[key] = { post, when };
        if (when < tile.when) tile.when = when;
      }
      for (const [day, tile] of Object.entries(days)) (entries[day] ||= []).push(tile);
    }
  }
  const today = clipsDay(clipsNow());
  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const items = (entries[key] || []).sort((a, b) => a.when.localeCompare(b.when));
    const compact = items.length >= 2;
    const shown = items;
    const pick = items.find(e => Object.values(e.posts).some(x => x.post.state !== 'posted')) || items[0];
    cells.push(`<div class="clips-day ${d.getDay() === 5 ? 'friday' : ''} ${d.getMonth() !== index ? 'other' : ''} ${key === today ? 'today' : ''} ${CLIPS.id != null && CLIPS.sel?.day === key ? 'picked' : ''} ${pick ? 'has-items' : ''}" data-date="${key}" onclick="${pick ? `clipsOpenNext(event,${pick.clip.id},${pick.videoId ?? 'null'},'${key}')` : `clipsGoViewerDay(event,'${key}')`}"><span class="clips-daynum" role="button" title="Open Clip viewer for this week" onclick="clipsGoViewerDay(event,'${key}')">${d.getDate()}${d.getDay() === 5 ? '<small class="clips-friday-note">Fri</small>' : ''}</span>
      <div class="clips-day-items" ${shown.length>1?`tabindex="0" role="region" aria-label="Clips for ${key}"`:''}>${shown.map(e => {
        const label = e.videoName || clipsShortName(e.clip);
        const tileKey = `${key}:${e.clip.id}:${e.videoId ?? 'clip'}`;
        const expanded = !!CLIPS.calendarExpanded[tileKey];
        const overdue = Object.values(e.posts).some(({post,when})=>post.state==='scheduled' && when<clipsNow());
        const tip = `${e.clip.name}${e.videoName ? ' · ' + e.videoName : ''}` + Object.keys(CLIP_PLATFORMS).map(k => { const x = e.posts[k]; return x ? `\n${CLIP_PLATFORMS[k].label}: ${x.post.state === 'posted' ? 'scheduled' : 'planned'} ${clipsWhen(x.when)}` : `\n${CLIP_PLATFORMS[k].label}: nothing planned this day`; }).join('');
        const chips = Object.keys(CLIP_PLATFORMS).map(k => { const x = e.posts[k]; const st = x ? (x.post.state === 'scheduled' && x.when < clipsNow() ? 'late' : x.post.state) : 'none'; return x ? `<button type="button" class="clips-pchip ${st}" data-key="${k}" aria-pressed="${x.post.state === 'posted'}" aria-label="${CLIP_PLATFORMS[k].label}: ${x.post.state === 'posted' ? 'Scheduled' : 'Planned'}. Click to open, click again to toggle scheduled state." title="${CLIP_PLATFORMS[k].label}: click to open, click again to mark scheduled" onclick="clipsChipClick(event,${e.clip.id},${e.videoId ?? 'null'},'${k}','${key}')">${CLIP_PLATFORM_ICONS[k]}</button>` : `<span class="clips-pchip none" aria-label="${CLIP_PLATFORMS[k].label}: nothing planned" title="${CLIP_PLATFORMS[k].label}: nothing planned">${CLIP_PLATFORM_ICONS[k]}</span>`; }).join('');
        if (compact && !expanded) return `<button type="button" class="clips-time-square ${e.clip.priority ? 'clips-priority' : ''} ${overdue ? 'clips-overdue' : ''}" data-clip-id="${e.clip.id}" data-video-id="${e.videoId ?? ''}" data-day="${key}" aria-label="${esc(`${overdue ? 'Overdue. ' : ''}${e.clip.title || label}, ${e.clip.artist || 'Unassigned'}, ${label}, ${clipsWhen(e.when)}. Expand clip.`)}" aria-expanded="false" title="${esc(`${e.clip.title || label} · ${e.clip.artist || 'Unassigned'} · ${label}`)}" style="--artist:${clipsArtistColor(e.clip.artist)}" onclick="clipsToggleCalendarTile(event,'${key}',${e.clip.id},${e.videoId ?? 'null'},true)">${e.clip.priority ? '\u2605 ' : ''}${esc(clipsClock(e.when))}</button>`;
        return `<div class="clips-entry clips-tile ${e.clip.priority ? 'clips-priority' : ''} ${overdue ? 'clips-overdue' : ''} ${CLIPS.id != null && CLIPS.sel && CLIPS.sel.id === e.clip.id && (CLIPS.sel.videoId ?? null) === (e.videoId ?? null) && CLIPS.sel.day === key ? 'picked' : ''}" role="group" tabindex="0" aria-label="${esc(`${overdue ? 'Overdue. ' : ''}${e.clip.title || label}, ${label}, ${clipsWhen(e.when)}. Open video details.`)}" data-clip-id="${e.clip.id}" data-video-id="${e.videoId ?? ''}" data-day="${key}" title="${esc(tip)}" style="--artist:${clipsArtistColor(e.clip.artist)}" onclick="clipsOpenNext(event,${e.clip.id},${e.videoId ?? 'null'},'${key}')" onkeydown="if(event.target===this && (event.key==='Enter'||event.key===' ')){event.preventDefault();clipsOpenNext(event,${e.clip.id},${e.videoId ?? 'null'},'${key}');}">${compact ? `<button type="button" class="clips-tile-collapse" aria-label="Collapse clip" title="Collapse clip" onclick="clipsToggleCalendarTile(event,'${key}',${e.clip.id},${e.videoId ?? 'null'},false)">−</button>` : ''}${overdue ? '<span class="clips-overdue-flag" role="img" aria-label="Overdue: still needs scheduling" title="Past its planned time. Mark each platform Scheduled after scheduling it.">!</span>' : ''}<span class="clips-tile-name"><b>${esc(e.clip.title?.trim() || label)}</b><em>${esc(clipsClock(e.when))}${e.videoName ? ` · ${esc(e.videoName)}` : ""}</em></span><span class="clips-pchips">${chips}</span></div>`;
      }).join('')}
      </div></div>`);
  }
  const waiting = CLIPS.clips.filter(c => CLIPS.artist === 'all' || (c.artist || 'Unassigned') === CLIPS.artist).flatMap(c=>clipsPostingSources(c).filter(v=>!Object.values(v.posts).some(p=>p.state==='posted' || (p.state==='scheduled' && p.scheduled_at)) && (v.id!=null || c.status==='ready' || c.status==='cut')).map(v=>({clip:c,source:v})));
  const nearbyMonths=Array.from({length:7},(_,i)=>{
    const date=new Date(year,index+i-3,1),value=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`;
    return `<button type="button" class="clips-month-option ${i===3?'on':''}" ${i===3?'aria-current="date"':''} onclick="clipsSetMonth('${value}')">${esc(date.toLocaleDateString([], {month:'long',year:'numeric'}))}</button>`;
  }).join('');
  return `<div class="clips-cal-head"><button class="i-btn-ghost" aria-label="Previous month" onclick="clipsShiftMonth(-1)">‹ Previous</button><h2>${month.toLocaleDateString([], { month: 'long', year: 'numeric' })}</h2><button class="i-btn-ghost" aria-label="Next month" onclick="clipsShiftMonth(1)">Next ›</button><button class="i-btn-ghost clips-cal-today" onclick="clipsShiftMonth(0)">Today</button><label class="clips-month-jump">Month<input id="clipsMonthPicker" type="month" aria-label="Calendar month" value="${year}-${String(index + 1).padStart(2, '0')}" onchange="clipsSetMonth(this.value)"></label></div>
    <nav class="clips-month-list" aria-label="Nearby months">${nearbyMonths}</nav>
    ${typeof clipsWeeklyGuideHtml==='function'?clipsWeeklyGuideHtml():''}
    <div class="clips-cal-scroll" role="region" aria-label="Clip release calendar" tabindex="0"><div class="clips-cal" style="--clips-calendar-weeks:${weeks}">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<div class="clips-dow ${i === 5 ? 'friday' : ''}">${d}${i === 5 ? '<small>Release day</small>' : ''}</div>`).join('')}${cells.join('')}</div></div>
    <p class="clips-calendar-note">Fridays highlighted · schedule on any day.</p>
    ${clipsPriorityStripHtml(waiting)}
    <details class="clips-waiting" ${CLIPS_UI.waiting ? 'open' : ''} ontoggle="CLIPS_UI.waiting=this.open"><summary>Unscheduled <span>${waiting.length}</span></summary><div class="clips-waiting-items">${waiting.length ? [...waiting].sort((a,b)=>(b.clip.priority?1:0)-(a.clip.priority?1:0)).map(({clip:c,source:v}) => `<span class="clips-waiting-row${c.priority ? ' clips-priority' : ''}">${clipsStarHtml(c)}<button type="button" class="clips-waiting-item" onclick="clipsOpenDetail(${c.id},${v.id ?? 'null'})">${esc(v.id==null?clipsShortName(c):v.name)}<small>${esc(c.title)}</small></button></span>`).join('') : '<p>No unscheduled clips in this view.</p>'}</div></details>`;
}

/* ── detail drawer ── */
// first platform (YouTube, TikTok, X) not yet marked Scheduled; prefers ones planned on this day
function clipsNextPlatform(id, videoId, day) {
  const clip = clipById(id); if (!clip) return null;
  const src = clipsPostingSources(clip).find(v => (v.id ?? null) === (videoId ?? null)); if (!src) return null;
  const keys = Object.keys(CLIP_PLATFORMS);
  const open = k => src.posts[k]?.state !== 'posted';
  const onDay = k => { const p = src.posts[k], w = p && (p.scheduled_at || p.posted_at); return !!w && clipsDay(w) === day; };
  return keys.find(k => open(k) && onDay(k)) || keys.find(open) || null;
}
function clipsOpenNext(event, id, videoId, day) {
  event?.stopPropagation();
  if (event?.target?.closest?.('.clips-more')) return;
  const key = clipsNextPlatform(id, videoId, day);
  clipsOpenDetail(id, videoId, day);
  if (!key || typeof CLIPS_AUTO === 'undefined') return;
  const scope = clipsAutoScope();
  for (const k of Object.keys(CLIP_PLATFORMS)) CLIPS_AUTO.opened.set(`${scope}:${k}`, k === key);
  clipsRenderDetail();
  document.getElementById(`clipsPlat-${key}`)?.scrollIntoView({ block: 'nearest' });
}
function clipsOpenDetail(id, videoId = null, day = null) {
  CLIPS_UI.versions = false;
  CLIPS_UI.extras = false;
  if (typeof clipsAutoFlush === 'function') clipsAutoFlush();
  const previousId = CLIPS.id;
  const focus = document.activeElement;
  if (day) CLIPS.detailFocus = { id, videoId, day, key: focus?.classList?.contains('clips-pchip') ? focus.dataset.key : null };
  else if (CLIPS.view === 'videos') CLIPS.detailFocus = { galleryClipId: id, galleryVideoId: videoId };
  CLIPS.id = id; CLIPS.drafts = {}; CLIPS.sel = day ? { id, videoId, day } : null;
  const clip = clipById(id);
  if (clip) { CLIPS.songId = clip.song_id; CLIPS.selectedClipId = id; clipsChooseVideo(clip,videoId ?? (previousId===id?CLIPS.videoId:null)); }
  if(CLIPS.view==='videos')clipsViewerRevealVideo(id,CLIPS.videoId);
  if (CLIPS.view === 'list') {
    const body = document.getElementById('clipsBody');
    if (body) body.innerHTML = clipsListHtml();
  }
  clipsRenderDetail();
  if (CLIPS.view === 'calendar' || CLIPS.view === 'videos') clipsRender(true);
  document.querySelector('#clipsDetail .clips-detail-close')?.focus();
}
function clipsCloseDetail() {
  if (typeof clipsAutoFlush === 'function') clipsAutoFlush();
  CLIPS.id = null; CLIPS.drafts = {}; CLIPS.sel = null;
  clipsRenderDetail();
  if (CLIPS.view === 'calendar' || CLIPS.view === 'videos' || (CLIPS.view === 'list' && CLIPS.songFocus)) clipsRender(true);
  const target = CLIPS.detailFocus;
  CLIPS.detailFocus = null;
  if (CLIPS.view === 'calendar' && target) {
    const tile = [...document.querySelectorAll('.clips-tile')].find(el => el.dataset.clipId === String(target.id) && el.dataset.videoId === String(target.videoId ?? '') && el.dataset.day === target.day);
    const trigger = target.key ? tile?.querySelector(`[data-key="${target.key}"]`) || tile : tile;
    (trigger || document.getElementById('clipsView-calendar'))?.focus({ preventScroll: true });
  }
  if (CLIPS.view === 'videos' && target?.galleryClipId != null) clipsGalleryFocus(target);
}
function clipsFiles(clip) {
  if (!clip.in_library) return '<p class="clips-note">Not in the clips folder yet. Saving it from Studio creates its folder, audio, and lyric files.</p>';
  if (!clip.folder_exists) return '<p class="clips-note error">This clip’s folder is missing from the clips library.</p>';
  const icon = { audio: '♪', video: '▶', lyrics: '≡', data: '{}', other: '·' };
  return `<ul class="clips-filelist">${clip.files.filter(f=>f.kind!=='video').map(f => `<li class="${f.matches ? '' : 'mismatch'}"><span aria-hidden="true">${icon[f.kind]}</span><code>${esc(f.name)}</code><small>${f.matches ? (f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB') : 'name does not match this clip'}</small></li>`).join('')}</ul>
    ${clip.files.some(f => !f.matches) ? `<button class="i-btn-ghost" onclick="clipsTidy(${clip.id})">Fix names</button>` : ''}`;
}
function clipsPlatformDraft(clip,key) { return clipsAutoPost(clip,key); }
function clipsPlatformHtml(clip,key) { return clipsAutoPlatformHtml(clip,key); }
function clipsVideoFile(clip) {
  const selected = clipsEditingVideo(clip);
  if (selected) return selected.exists ? {name:selected.filename,size:selected.size,mtime:selected.mtime} : null;
  const videos = (clip.files || []).filter(f => f.kind === 'video');
  return videos.find(f => /_FINAL/i.test(f.name) && f.matches) || videos.find(f => f.matches) || videos[0] || null;
}
function clipsPlayerHtml(clip) {
  const file = clipsVideoFile(clip);
  if (!file) return '';
  const selected=clipsEditingVideo(clip);
  const poster=selected?.exists ? `/api/clips/${clip.id}/videos/${selected.id}/thumbnail?v=${selected.mtime || selected.size}` : '';
  const src = `/api/clips/${clip.id}/video/${encodeURIComponent(file.name)}?v=${file.mtime || file.size}`;
  return `<section class="clips-player"><video id="clipsVideo" controls preload="${CLIPS.view==='videos'?'none':'metadata'}" playsinline poster="${poster}" src="${src}"></video><small>${esc(file.name)}</small></section>`;
}
function clipsUpdateDragHandle() {
  const handle=document.getElementById('clipsDragVideo');
  if(!handle)return;
  const clip=clipById(CLIPS.id);
  const file=clip && clipsVideoFile(clip);
  handle.disabled=!file || typeof window.pywebview?.api?.drag_video!=='function';
  handle.title=!file?'This video file is missing.':handle.disabled?'Open Iris in its desktop window to drag the video.':'Hold and drag this video onto a social upload area.';
}
function clipsDragVideoPointer(event) {
  if(event.button!==0 || event.currentTarget.disabled)return;
  event.preventDefault();
  const handle=event.currentTarget,id=CLIPS.id,videoId=CLIPS.videoId;
  const file=clipsVideoFile(clipById(id));
  const x=event.clientX,y=event.clientY;
  const cleanup=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',cleanup);window.removeEventListener('pointercancel',cleanup);window.removeEventListener('blur',cleanup);};
  const move=async e=>{
    if(CLIPS.id!==id || CLIPS.videoId!==videoId || !handle.isConnected){cleanup();return;}
    if(!(e.buttons&1)){cleanup();return;}
    if(Math.hypot(e.clientX-x,e.clientY-y)<5)return;
    cleanup();
    handle.classList.add('dragging');
    try {
      const result=await window.pywebview.api.drag_video(id,videoId,file.name);
      if(!result.ok && CLIPS.id===id && CLIPS.videoId===videoId)clipsMessage(result.error || 'Could not drag this video.',true);
    } catch(error){if(CLIPS.id===id && CLIPS.videoId===videoId)clipsMessage(error.message,true);}
    finally{handle.classList.remove('dragging');}
  };
  window.addEventListener('pointermove',move);window.addEventListener('pointerup',cleanup);window.addEventListener('pointercancel',cleanup);window.addEventListener('blur',cleanup);
}
window.addEventListener('pywebviewready',clipsUpdateDragHandle);
function clipsWatch(id) {
  CLIPS.autoplay = id;
  const clip=clipById(id);
  const preferred=clip?.videos?.find(v=>v.preferred && v.exists) || clip?.videos?.find(v=>v.exists);
  clipsOpenDetail(id,preferred?.id ?? null);
}
/* every clip + video of the open clip's song, with platform status, one click to jump between them */
function clipsSongSectionHtml(clip) {
  const rows = [];
  for (const c of CLIPS.clips.filter(x => x.song_id === clip.song_id).sort((a, b) => (a.start || 0) - (b.start || 0) || a.id - b.id)) {
    for (const src of clipsPostingSources(c)) rows.push({ c, src });
  }
  const clipCount = new Set(rows.map(r => r.c.id)).size;
  if (clipCount < 2) return '';
  const body = rows.map(({ c, src }) => {
    const current = c.id === clip.id && (src.id ?? null) === (CLIPS.videoId ?? null);
    const posts = src.posts || {};
    const chips = Object.keys(CLIP_PLATFORMS).map(k => {
      const p = posts[k], st = p && (p.state === 'posted' ? 'posted' : (p.state === 'scheduled' && p.scheduled_at ? 'scheduled' : 'none')) || 'none';
      return `<i class="clips-sib-chip ${st}" title="${esc(CLIP_PLATFORMS[k].label + ': ' + (st === 'posted' ? 'scheduled' : st === 'scheduled' ? 'planned' : 'not planned'))}">${CLIP_PLATFORMS[k].short}</i>`;
    }).join('');
    const dates = Object.values(posts).filter(p => p && (p.state === 'posted' || (p.state === 'scheduled' && p.scheduled_at))).map(p => p.scheduled_at || p.posted_at).filter(Boolean).sort();
    const when = dates.length ? clipsShortWhen(dates[0]) : 'no date';
    const label = clipsShortName(c) + (src.id != null ? ` · ${src.name}` : '');
    return `<button type="button" class="clips-sib ${current ? 'current' : ''}" onclick="clipsOpenDetail(${c.id},${src.id ?? 'null'})" aria-current="${current}"><span class="clips-sib-name"><b>${esc(label)}</b><small>${studioTime(c.start)}–${studioTime(c.end)} · ${esc(when)}</small></span><span class="clips-sib-chips">${chips}</span></button>`;
  }).join('');
  return `<section class="clips-song-section"><h3>This song · ${clipCount} clip${clipCount === 1 ? '' : 's'}, ${rows.length} video${rows.length === 1 ? '' : 's'}</h3><div class="clips-sib-list">${body}</div><button type="button" class="i-btn-ghost clips-sib-all" onclick="clipsShowSong(${clip.song_id})">See all in Songs view</button></section>`;
}
async function openClipsForSong(songId) {
  await openClips();
  if (document.getElementById('clipsPanel') && CLIPS.clips.some(c => c.song_id === songId)) clipsShowSong(songId);
}
function clipsShowSong(songId) {
  const c = CLIPS.clips.find(x => x.song_id === songId);
  if (CLIPS.artist !== 'all' && c && (c.artist || 'Unassigned') !== CLIPS.artist) CLIPS.artist = 'all';
  CLIPS.status = 'all'; CLIPS.platform = 'all';
  CLIPS.view = 'list'; CLIPS.songId = songId; CLIPS.selectedClipId = null;
  CLIPS.songFocus = true; CLIPS.songAnimDone = null;
  clipsCloseDetail(); clipsRender();
}
function clipsReleaseTimeHtml(clip) {
  const groups = new Map();
  for (const key of Object.keys(CLIP_PLATFORMS)) {
    const post = clipsAutoPost(clip,key);
    if (post.state !== 'scheduled' && post.state !== 'posted') continue;
    const when = post.scheduled_at || post.posted_at;
    if (!clipsParse(when)) continue;
    if (!groups.has(when)) groups.set(when,[]);
    groups.get(when).push(CLIP_PLATFORMS[key].label);
  }
  const dates = [...groups].sort(([a],[b])=>a.localeCompare(b));
  const selected = dates.filter(([when])=>clipsDay(when)===CLIPS.sel?.day);
  const visible = selected.length ? selected : dates;
  if (!visible.length) return '';
  return `<span class="clips-release-label">Release time</span>${visible.map(([when,platforms])=>`<div><strong>${esc(clipsClock(when))}</strong><time datetime="${esc(when)}">${new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'}).formatToParts(clipsParse(when)).map(part=>part.type==='day'?`<b>${esc(part.value)}</b>`:esc(part.value)).join('')}</time>${visible.length>1?`<small>${esc(platforms.join(' · '))}</small>`:''}</div>`).join('')}`;
}
function clipsUpdateReleaseTime() {
  const node=document.getElementById('clipsReleaseTime'),clip=clipById(CLIPS.id);
  if(node&&clip)node.innerHTML=clipsReleaseTimeHtml(clip);
}
function clipsRenderDetail() {
  const drawer = document.getElementById('clipsDetail');
  if (!drawer) return;
  const clip = CLIPS.id == null ? null : clipById(CLIPS.id);
  drawer.hidden = !clip;
  document.getElementById('clipsPanel')?.classList.toggle('clips-detail-open', !!clip);
  if (!clip) { drawer.querySelector('video')?.pause(); drawer.innerHTML = ''; return; }
  clipsChooseVideo(clip,CLIPS.videoId);
  const editingVideo = clipsEditingVideo(clip);
  const why = clipsAttentionReasons(clip);
  const prev = drawer.querySelector('video');
  const resume = prev ? { src: prev.getAttribute('src'), t: prev.currentTime, paused: prev.paused, volume: prev.volume } : null;
  drawer.innerHTML = `<div class="clips-detail-head"><div><span class="studio-kicker">${CLIPS.sel?.day ? esc(new Date(`${CLIPS.sel.day}T12:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })) : 'Video details'} / ${esc(clip.code)}</span><h2 id="clipsDetailTitle">${esc(editingVideo?.name || clipsShortName(clip))}</h2><p>${esc(clip.title)} · ${esc(clip.artist || 'Unassigned')}</p><p class="clips-detail-context">${esc(clipsShortName(clip))} · ${studioTime(clip.start)}–${studioTime(clip.end)} · ${studioTime(clip.length)}</p></div>${clipsStarHtml(clip)}<button class="i-btn-ghost clips-detail-refresh" onclick="clipsRefresh(this)" aria-label="Refresh clips and videos" title="Refresh">↻</button><button class="i-btn-ghost clips-detail-close" onclick="clipsCloseDetail()" aria-label="Close details">×</button></div>
    <p id="clipsDetailMessage" class="clips-note" role="status" aria-live="polite"></p>
    <section id="clipsReleaseTime" class="clips-release-time" aria-label="Release day and time">${clipsReleaseTimeHtml(clip)}</section>
    <div class="clips-video-transfer"><button type="button" id="clipsDragVideo" class="i-btn-hot clips-drag-video" onpointerdown="clipsDragVideoPointer(event)" onclick="clipsMessage('Hold and drag the video onto the social upload area.')" draggable="false" disabled>⠿ Drag video to upload</button></div>
    <section id="clipsPlatformsSection"><div class="clips-plat-headrow"><h3 id="clipsPlatformsHeading">Platforms · ${esc(editingVideo?.name || 'Sound clip')}</h3>${clipsAutoReleaseAllHtml(clip)}</div>${Object.keys(CLIP_PLATFORMS).map(k => clipsPlatformHtml(clip, k)).join('')}</section>
    ${CLIPS.view === 'videos' && typeof CLIPS_PLAYER !== 'undefined' && CLIPS_PLAYER.clipId === clip.id && (CLIPS_PLAYER.videoId ?? null)===(CLIPS.videoId ?? null) ? '' : clipsPlayerHtml(clip)}
    ${why.length ? `<ul class="clips-why">${why.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    <details class="clips-more-panel" ${CLIPS_UI.more ? 'open' : ''} ontoggle="CLIPS_UI.more=this.open"><summary>Files &amp; actions</summary>
    <div class="clips-detail-actions"><button class="i-btn-ghost" onclick="clipsReveal(${clip.id})" ${clip.in_library ? '' : 'disabled'}>Show in folder</button><button class="i-btn-ghost" onclick="clipsOpenInStudio(${clip.id})">Open in Studio</button><button class="i-btn-ghost" onclick="clipsNewFromSong(${clip.id})">New clip from this song</button><button class="i-btn-ghost" onclick="clipsSync(${clip.id},this)">${clip.in_library ? 'Update library files' : 'Save to library'}</button></div>
    <label class="clips-ready"><input type="checkbox" ${clipsAutoEntry('ready','',clip.id).payload.ready ? 'checked' : ''} onchange="clipsAutoReady(this.checked,${clip.id})"> Ready to post</label><span class="clips-auto-indicators">${clipsAutoStatusHtml(clipsAutoEntry('ready','',clip.id))}</span>
    <section id="clipsFilesSection"><h3>Files</h3>${clipsFiles(clip)}
      <div class="clips-detail-actions">
      <button class="i-btn-ghost clips-copy-icon" aria-label="Copy LRC" title="${clip.lyrics_timed?'Copy LRC':'Time every lyric line in Studio first'}" onclick="clipsCopyLyrics(${clip.id},'lrc')" ${clip.lyrics_timed ? '' : 'disabled'}>${clipsCopyIcon()}</button><button class="i-btn-ghost clips-copy-icon" aria-label="Copy SRT" title="${clip.lyrics_timed?'Copy SRT':'Time every lyric line in Studio first'}" onclick="clipsCopyLyrics(${clip.id},'srt')" ${clip.lyrics_timed ? '' : 'disabled'}>${clipsCopyIcon()}</button></div></section>
    </details>
    <details class="clips-more-panel clips-detail-extras" ${CLIPS_UI.extras ? 'open' : ''} ontoggle="clipsDetailExtrasToggle(this)"><summary>Video versions, song clips &amp; notes</summary><div class="clips-detail-extras-body">
      ${clipsVideosHtml(clip)}
      <button type="button" class="i-btn-ghost clips-detail-gallery" onclick="clipsGalleryShowSong(${clip.song_id})">All videos for this song ↗</button>
      ${clipsSongSectionHtml(clip)}
      <section><h3>Notes</h3><textarea id="clipsNotes" rows="3" maxlength="2000" placeholder="Caption ideas, hashtags, where this fits…" oninput="clipsAutoNotes(this.value,${clip.id})" onblur="clipsAutoFlush(${clip.id},CLIPS.videoId)">${esc(clipsAutoEntry('notes','',clip.id).payload.notes)}</textarea><span class="clips-auto-indicators">${clipsAutoStatusHtml(clipsAutoEntry('notes','',clip.id))}</span></section>
    </div></details>`;
  let video = drawer.querySelector('video');
  if (prev && video && resume.src === video.getAttribute('src')) {
    video.replaceWith(prev);video=prev;
    if (!resume.paused && video.paused) video.play().catch(()=>{});
  } else {
    prev?.pause();
    if (video) {
      video.volume=0.5;
      video.addEventListener('error',()=>video.insertAdjacentHTML('afterend','<p class="clips-player-err">This video could not be played here. Try MP4 (H.264), or use Show in folder.</p>'),{once:true});
      if(CLIPS.autoplay===clip.id)video.play().catch(()=>{});
    }
  }
  CLIPS.autoplay = null;
  clipsUpdateDragHandle();
}
function clipsDetailExtrasToggle(details) {
  if (!details.isConnected) return;
  CLIPS_UI.extras = details.open;
  if (!details.open) details.querySelector('video')?.pause();
}
function clipsReadPlatformInputs(key) {
  const read = id => document.getElementById(id)?.value;
  const draft = CLIPS.drafts[key] || {};
  return { ...draft, scheduled_at: read(`clipsSched-${key}`) ?? draft.scheduled_at ?? '', posted_at: read(`clipsPosted-${key}`) ?? draft.posted_at ?? '', url: read(`clipsUrl-${key}`) ?? draft.url ?? '' };
}
function clipsPlatState(key,state) { clipsAutoState(key,state); }
async function clipsSetReady(id, ready) {
  try { const result = await api(`/api/clips/${id}`, { method: 'PATCH', body: JSON.stringify({ ready }) }); clipsReplace(result.clip); clipsRender(); }
  catch (error) { clipsMessage(error.message, true); clipsRender(); }
}
async function clipsSaveNotes(id, notes) {
  try { const result = await api(`/api/clips/${id}`, { method: 'PATCH', body: JSON.stringify({ notes }) }); clipsReplace(result.clip); clipsMessage('Notes saved.'); }
  catch (error) { clipsMessage(error.message, true); }
}
async function clipsSync(id, button) {
  if (button) button.disabled = true;
  clipsMessage('Writing the clip folder: audio, lyrics, and details…');
  try {
    const result = await api(`/api/clips/${id}/sync`, { method: 'POST' });
    clipsReplace(result.clip); clipsRender();
    clipsMessage(result.lyrics_written ? 'Saved to the clips folder with timestamped lyrics.' : 'Saved to the clips folder. No lyric files: every line needs a timestamp.');
  } catch (error) { clipsMessage(error.message, true); if (button) button.disabled = false; }
}
async function clipsTidy(id) {
  try {
    const result = await api(`/api/clips/${id}/tidy`, { method: 'POST' });
    clipsReplace(result.clip); clipsRender();
    clipsMessage(result.renamed.length ? `Renamed ${result.renamed.length} file${result.renamed.length > 1 ? 's' : ''} to match the clip.` : 'Everything already matches.');
  } catch (error) { clipsMessage(error.message, true); }
}
async function clipsCopyLyrics(id, format) {
  try {
    const { text } = await api(`/api/clips/${id}/lyrics?format=${format}`);
    await navigator.clipboard.writeText(text);
    clipsMessage(`${format.toUpperCase()} lyrics copied.`);
  } catch (error) { clipsMessage(error.message || 'Clipboard access failed.', true); }
}
function clipsUploadVideo(id,input) { return clipsSendVideo(id,input); }

document.addEventListener('keydown', e => {
  if (!document.getElementById('clipsPanel')) return;
  // Library shortcuts (Space to play, arrows to seek) must not fire behind the tracker.
  e.stopImmediatePropagation();
  const viewerFilters=document.querySelector('#clipsPanel .clips-viewer-options[open]');
  if(e.key==='Escape' && viewerFilters) {
    e.preventDefault();viewerFilters.open=false;CLIPS.viewerOptionsOpen=false;
    viewerFilters.querySelector('summary')?.focus();return;
  }
  if (e.target.classList?.contains('clips-tile') && ['Enter', ' '].includes(e.key)) {
    e.preventDefault();
    if (!e.repeat) clipsOpenNext(e, Number(e.target.dataset.clipId), e.target.dataset.videoId ? Number(e.target.dataset.videoId) : null, e.target.dataset.day);
    return;
  }
  if (e.target.classList?.contains('clips-selected-card') && ['Enter', ' '].includes(e.key)) { clipsTileKey(e, CLIPS.selectedClipId); return; }
  if (e.key === 'Escape') { e.preventDefault(); if (document.getElementById('clipsMiniPlayer')?.classList.contains('expanded')) clipsViewerExpand(); else if (document.getElementById('clipsMiniPlayer')) clipsGalleryClosePlayer(); else if (CLIPS.id != null) clipsCloseDetail(); else closeClips(); return; }
  if (e.key === 'Tab') {
    const items = [...document.querySelectorAll('#clipsPanel button,#clipsPanel input,#clipsPanel select,#clipsPanel textarea,#clipsPanel summary,#clipsPanel a[href]')].filter(el => !el.disabled && el.offsetParent !== null && el.type !== 'hidden');
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  }
}, true);
