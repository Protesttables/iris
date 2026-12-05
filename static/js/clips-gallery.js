/* Video Library is a presentation of the existing clip/video records.
   Sound clips keep their audio/lyrics; every real video retains its own posts. */
let _clipsEntriesMemo = null;
function clipsGalleryEntries() {
  if (_clipsEntriesMemo) return _clipsEntriesMemo;
  const list = clipsGalleryEntriesRaw();
  _clipsEntriesMemo = list; queueMicrotask(() => { _clipsEntriesMemo = null; });
  return list;
}
function clipsGalleryEntriesRaw() {
  return CLIPS.clips.flatMap(clip => {
    if (clip.videos?.length) return clip.videos.map(video => ({ clip, video }));
    // Older exports can have a video file without a clip_videos row.
    const file = clipsVideoFile(clip);
    return clip.video || file ? [{ clip, video: { id: null, name: clipsShortName(clip), filename: file?.name || '',
      exists: !!file, duration: null, preferred: false, status: clip.status, posts: clip.posts || {}, mtime: file?.mtime, size: file?.size } }] : [];
  });
}
function clipsVideoUsedByPosts(video) {
  return Object.values(video.posts || {}).some(p => p && (p.state === 'scheduled' || p.state === 'posted'));
}
function clipsVideoUsed(video) { return !!video.used || clipsVideoUsedByPosts(video); }
function clipsHideUsed() {
  if (CLIPS.hideUsed === undefined) { try { CLIPS.hideUsed = localStorage.getItem('irisClipsHideUsed') === '1'; } catch (_) { CLIPS.hideUsed = false; } }
  return CLIPS.hideUsed;
}
function clipsSetHideUsed(on) { CLIPS.hideUsed = !!on; try { localStorage.setItem('irisClipsHideUsed', on ? '1' : '0'); } catch (_) {} clipsRender(); }
function clipsViewerStopPlayback() {
  clipsGalleryClosePlayer(false);
  const drawerVideo=document.getElementById('clipsVideo');
  if(drawerVideo) { drawerVideo.pause(); drawerVideo.removeAttribute('src'); drawerVideo.load(); }
}
function clipsViewerPick(songId) { if(CLIPS.viewerSongId!==songId)clipsViewerStopPlayback(); CLIPS.viewerSongId = songId; if (typeof clipsCalFocusSong === 'function') clipsCalFocusSong(songId); clipsRender(); document.getElementById('clipsViewerSong-'+songId)?.focus({preventScroll:true}); }
function clipsViewerRevealVideo(id,videoId) {
  const clip=clipById(id);if(!clip)return false;
  const entries=clipsGalleryVisible().filter(entry=>entry.clip.song_id===clip.song_id);
  const index=entries.findIndex(entry=>entry.clip.id===id && (entry.video.id ?? null)===(videoId ?? null));
  if(index<0)return false;
  CLIPS.viewerSongId=clip.song_id; CLIPS.viewerPages ||= {};
  CLIPS.viewerPages[clip.song_id]=Math.floor(index/CLIPS_VIEWER_PAGE_SIZE);
  return true;
}
function clipsViewerSyncDetail() {
  if(CLIPS.id==null || clipsGalleryPlayerCard(CLIPS.id,CLIPS.videoId))return false;
  if(typeof clipsAutoFlush==='function')clipsAutoFlush();
  clipsViewerStopPlayback();
  Object.assign(CLIPS,{id:null,videoId:null,drafts:{},sel:null,detailFocus:null});
  return true;
}
async function clipsToggleUsed(clipId, videoId, used) {
  try {
    const result = await api(`/api/clips/${clipId}/videos/${videoId}`, { method: 'PATCH', body: JSON.stringify({ used }) });
    clipsReplace(result.clip); clipsRender();
  } catch (error) { clipsMessage(error.message, true); }
}
function clipsGalleryState(video) {
  return video.status === 'posted' ? 'posted' : video.status === 'scheduled' ? 'scheduled' : video.used ? 'used' : 'notplanned';
}
function clipsGalleryNext(video) {
  return Object.values(video.posts || {}).filter(p => p.state === 'scheduled' && p.scheduled_at).map(p => p.scheduled_at).sort()[0] || '';
}
function clipsGalleryAttention({ clip, video }) {
  return !video.exists || clip.stale || (clip.in_library && (!clip.folder_exists || !clip.audio)) ||
    clip.files.some(file => !file.matches) || Object.values(video.posts || {}).some(p => p.state === 'scheduled' && p.scheduled_at && p.scheduled_at < clipsNow());
}
function clipsSetPriorityOnly(on) { CLIPS.priorityOnly = !!on; clipsRender(); }
function clipsPriorityFirst(entries) { return [...entries.filter(e => e.clip.priority), ...entries.filter(e => !e.clip.priority)]; }
function clipsGalleryVisible() {
  const query = CLIPS.search.trim().toLowerCase(), [mode, platform] = CLIPS.platform.split(':');
  const entries = clipsGalleryEntries().filter(entry => {
    const { clip, video } = entry;
    if (CLIPS.gallerySongId != null && clip.song_id !== CLIPS.gallerySongId) return false;
    if (CLIPS.priorityOnly && !clip.priority) return false;
    if (CLIPS.artist !== 'all' && (clip.artist || 'Unassigned') !== CLIPS.artist) return false;
    if (query && !`${clip.title} ${clip.artist} ${clip.version} ${clip.code} ${clip.name} ${video.name} ${video.filename}`.toLowerCase().includes(query)) return false;
    if (clipsHideUsed() && CLIPS.galleryStatus === 'all' && CLIPS.gallerySongId == null && clipsVideoUsed(video)) return false;
    if (CLIPS.galleryStatus === 'attention' ? !clipsGalleryAttention(entry) : CLIPS.galleryStatus !== 'all' && clipsGalleryState(video) !== CLIPS.galleryStatus) return false;
    if (mode === 'posted' && video.posts?.[platform]?.state !== 'posted') return false;
    if (mode === 'notposted' && video.posts?.[platform]?.state === 'posted') return false;
    return true;
  });
  const recent = entry => Math.max(clipsStamp(entry.video.created_at), clipsRecent(entry.clip));
  const text = (a,b) => String(a || '').localeCompare(String(b || ''),undefined,{numeric:true,sensitivity:'base'});
  const title = (a,b) => text(a.clip.title,b.clip.title);
  const tie = (a, b) => title(a,b) || text(a.clip.artist,b.clip.artist) || a.clip.song_id-b.clip.song_id || a.clip.start-b.clip.start || a.clip.id-b.clip.id || (a.video.id || 0)-(b.video.id || 0);
  return entries.sort((a, b) => {
    const sort = CLIPS.gallerySort;
    if (sort === 'added_newest' || sort === 'added_oldest') {
      const addedA=clipsStamp(a.video.created_at),addedB=clipsStamp(b.video.created_at);
      if (!addedA || !addedB) return (addedA ? -1 : addedB ? 1 : 0) || tie(a,b);
      const direction=sort === 'added_newest' ? -1 : 1;
      return direction*(addedA-addedB) || direction*((a.video.id || 0)-(b.video.id || 0)) || tie(a,b);
    }
    if (sort === 'tier') {
      const ia = clipsReleaseInfo(a.clip.song_release_date), ib = clipsReleaseInfo(b.clip.song_release_date);
      const da = a.clip.song_release_date || '', db = b.clip.song_release_date || '';
      const dir = ia.tier === 1 ? 1 : -1; // upcoming: soonest first; released: newest first
      return ia.tier - ib.tier || (ia.tier === 3 ? 0 : dir * da.localeCompare(db)) || a.clip.song_id - b.clip.song_id || (b.clip.priority ? 1 : 0) - (a.clip.priority ? 1 : 0) || recent(b) - recent(a) || tie(a, b);
    }
    if (sort === 'title') return title(a,b) || tie(a,b);
    if (sort === 'artist') return text(a.clip.artist || 'Unassigned',b.clip.artist || 'Unassigned') || tie(a,b);
    if (sort === 'duration') return (b.video.duration || b.clip.length || 0) - (a.video.duration || a.clip.length || 0) || tie(a, b);
    if (sort === 'position') return a.clip.start - b.clip.start || tie(a, b);
    if (sort === 'release' || sort === 'releaseNewest') {
      const dayA=a.clip.song_release_date || '',dayB=b.clip.song_release_date || '';
      if (!dayA || !dayB) return (dayA ? -1 : dayB ? 1 : 0) || tie(a,b);
      return (sort === 'releaseNewest' ? dayB.localeCompare(dayA) : dayA.localeCompare(dayB)) || tie(a,b);
    }
    return recent(b) - recent(a) || tie(a, b);
  });
}
function clipsGallerySetStatus(status) {
  CLIPS.galleryStatus = CLIPS.galleryStatus === status ? 'all' : status;
  clipsRender();
}
function clipsGalleryCountsHtml() {
  const entries = clipsGalleryEntries();
  return [['all', 'All videos'], ['notplanned', 'Unused'], ['scheduled', 'Planned'], ['posted', 'Scheduled'], ['attention', 'Needs attention']].map(([key, label]) => {
    const count = entries.filter(e => key === 'all' || (key === 'attention' ? clipsGalleryAttention(e) : clipsGalleryState(e.video) === key)).length;
    return `<button type="button" class="clips-count ${CLIPS.galleryStatus === key ? 'on' : ''} ${key === 'attention' && count ? 'warn' : ''}" aria-pressed="${CLIPS.galleryStatus === key}" onclick="clipsGallerySetStatus('${key}')">${label} <b>${count}</b></button>`;
  }).join('');
}
function clipsGalleryArtistsHtml() {
  const stats = new Map();
  for (const { clip } of clipsGalleryEntries()) {
    const name = clip.artist || 'Unassigned'; stats.set(name, (stats.get(name) || 0) + 1);
  }
  const button = (name, count, all = false) => `<button type="button" class="clips-artist ${CLIPS.artist === name ? 'on' : ''}" style="--artist:${all ? 'var(--i-cyan)' : clipsArtistColor(name)}" aria-pressed="${CLIPS.artist === name}" onclick="clipsSetArtist(${esc(JSON.stringify(name))})"><i></i><span>${esc(all ? 'All artists' : name)}</span><b>${count}</b></button>`;
  return button('all', clipsGalleryEntries().length, true) + [...stats.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => button(name, count)).join('');
}
function clipsGalleryToggleSong(id, open) { CLIPS.galleryCollapsed[id] = !open; if(!open)document.getElementById('clipsGallerySong-'+id)?.querySelector('video')?.pause(); }
function clipsGalleryShowAllClips() {
  CLIPS.view = 'list'; CLIPS.videoOnly = false; CLIPS.status = 'all'; CLIPS.search = ''; CLIPS.platform = 'all';
  clipsCloseDetail(); clipsRender();
}
function clipsGalleryShowClip(id) {
  const clip = clipById(id); if (!clip) return;
  CLIPS.view = 'list'; CLIPS.videoOnly = false; CLIPS.search = ''; CLIPS.status = 'all'; CLIPS.platform = 'all';
  if (CLIPS.artist !== 'all' && CLIPS.artist !== (clip.artist || 'Unassigned')) CLIPS.artist = 'all';
  clipsSelectClip(id);
}
function clipsGalleryShowSong(songId = null) {
  CLIPS.view = 'videos'; CLIPS.videoOnly = true; CLIPS.search = ''; CLIPS.galleryStatus = 'all'; CLIPS.platform = 'all';
  CLIPS.gallerySongId = songId;
  CLIPS.viewerSongId = songId == null ? undefined : songId;
  if (songId != null) {
    CLIPS.artist = 'all'; CLIPS.galleryCollapsed[songId] = false;
  }
  clipsCloseDetail(); clipsRender();
  document.querySelector(songId == null ? '#clipsView-videos' : `#clipsGallerySong-${songId} > summary`)?.focus({ preventScroll: true });
}
function clipsGalleryOpen(id, videoId, watch = false) {
  const clip = clipById(id); if (!clip) return;
  const video = clip.videos?.find(v => v.id === videoId);
  if (watch && (videoId != null ? !video?.exists : !clipsVideoFile(clip))) return;
  if (watch) { clipsGalleryPlay(id, videoId); return; }
  clipsGalleryClosePlayer(false);
  CLIPS.detailFocus = { galleryClipId: id, galleryVideoId: videoId };
  clipsOpenDetail(id, videoId);
}
const CLIPS_PLAYER = { clipId:null, videoId:null, trigger:null, songPlay:null };
/* Open the posting-plan drawer without stopping a clip that is playing inline. */
function clipsGallerySchedule(id, videoId = null) {
  CLIPS.detailFocus = { galleryClipId: id, galleryVideoId: videoId };
  clipsOpenDetail(id, videoId);
}
function clipsOpenViewer() {
  CLIPS.galleryGrouped = true;
  return openClipsVideos();
}
function clipsViewerExpand() {
  const player = document.getElementById('clipsMiniPlayer'); if (!player) return;
  const expanded = player.classList.toggle('expanded');
  player.closest('.clips-gallery-card')?.classList.toggle('playing-expanded',expanded);
  const button = document.getElementById('clipsViewerExpand');
  button.textContent = expanded ? 'Reduce video' : 'Expand video';
  button.setAttribute('aria-expanded',String(expanded));
  if (expanded) player.scrollIntoView({block:'center'});
}
function clipsGalleryPlayerCard(id,videoId) {
  const key = `${id}:${videoId ?? 'clip'}`;
  return [...document.querySelectorAll('.clips-gallery-card')].find(card=>card.dataset.galleryKey===key);
}
function clipsGalleryRestorePlayer(player, playing = false) {
  if (!player) return;
  const card = CLIPS.view === 'videos' ? clipsGalleryPlayerCard(CLIPS_PLAYER.clipId,CLIPS_PLAYER.videoId) : null;
  if (!card) {
    const media=player.querySelector('video');
    if(media){media.pause();media.removeAttribute('src');media.load();}
    player.remove();clipsGalleryClosePlayer(false);return;
  }
  card.querySelector('.clips-gallery-preview').hidden = true;
  card.classList.toggle('playing-expanded',player.classList.contains('expanded'));
  card.querySelector('.clips-gallery-preview').after(player);
  const closed = card.closest('.clips-gallery-song:not([open])');
  if (closed) player.querySelector('video').pause();
  else if (playing) player.querySelector('video').play().catch(()=>{});
}
function clipsGalleryPlay(id, videoId) {
  const clip=clipById(id), video=clip?.videos?.find(v=>v.id===videoId);
  const file=videoId == null && clip ? clipsVideoFile(clip) : video?.exists ? {name:video.filename,mtime:video.mtime,size:video.size} : null;
  if (!file) return;
  if (CLIPS_PLAYER.clipId===id && CLIPS_PLAYER.videoId===videoId && document.getElementById('clipsMiniVideo')) {
    document.getElementById('clipsMiniVideo').play().catch(()=>{}); return;
  }
  const trigger=document.activeElement;
  clipsGalleryClosePlayer(false);
  if (CLIPS.id != null) clipsCloseDetail();
  if (!clipsGalleryPlayerCard(id,videoId)) return;
  document.getElementById('clipsVideo')?.pause(); audioEl.pause();
  const player=document.createElement('section');
  player.id='clipsMiniPlayer'; player.className='clips-inline-player'; player.setAttribute('aria-label','Inline video playback');
  CLIPS_PLAYER.clipId=id; CLIPS_PLAYER.videoId=videoId; CLIPS_PLAYER.trigger=trigger;
  const poster=videoId == null ? '' : `/api/clips/${id}/videos/${videoId}/thumbnail?v=${encodeURIComponent(video.mtime || video.size || '')}`;
  player.innerHTML=`<video id="clipsMiniVideo" controls playsinline autoplay preload="metadata" ${poster?`poster="${poster}"`:''} src="/api/clips/${id}/video/${encodeURIComponent(file.name)}?v=${encodeURIComponent(file.mtime || file.size || '')}"></video><p id="clipsMiniStatus" role="status"></p><footer><button type="button" class="i-btn-ghost" id="clipsViewerExpand" aria-expanded="false" onclick="clipsViewerExpand()">Expand video</button><button type="button" class="i-btn-hot clips-schedule-btn" onclick="clipsGallerySchedule(${id},${videoId ?? 'null'})">Schedule posts</button><button type="button" class="i-btn-ghost" aria-label="Stop video" onclick="clipsGalleryClosePlayer()">×</button></footer>`;
  clipsGalleryRestorePlayer(player);
  const media=player.querySelector('video');media.volume=audioEl.volume;
  media.addEventListener('error',()=>{player.querySelector('#clipsMiniStatus').textContent='This video could not be played. Try MP4 (H.264).';});
  CLIPS_PLAYER.songPlay=()=>media.pause();audioEl.addEventListener('play',CLIPS_PLAYER.songPlay);
  media.play().catch(()=>{});
  clipsGallerySchedule(id, videoId);   // posting plan opens beside the clip you are watching
  document.getElementById('clipsMiniVideo')?.focus({preventScroll:true});
}
function clipsGalleryClosePlayer(restoreFocus = true) {
  const player=document.getElementById('clipsMiniPlayer'),trigger=CLIPS_PLAYER.trigger;
  const target={galleryClipId:CLIPS_PLAYER.clipId,galleryVideoId:CLIPS_PLAYER.videoId};
  const card=player?.closest('.clips-gallery-card');
  const media=player?.querySelector('video');
  if(media) { media.pause(); media.removeAttribute('src'); media.load(); }
  player?.remove();
  card?.classList.remove('playing-expanded');
  const preview=card?.querySelector('.clips-gallery-preview');if(preview)preview.hidden=false;
  if(CLIPS_PLAYER.songPlay)audioEl.removeEventListener('play',CLIPS_PLAYER.songPlay);
  CLIPS_PLAYER.songPlay=null;CLIPS_PLAYER.clipId=null;CLIPS_PLAYER.videoId=null;CLIPS_PLAYER.trigger=null;
  if(restoreFocus && player){if(trigger?.isConnected)trigger.focus({preventScroll:true});else clipsGalleryFocus(target);}
  if(restoreFocus && player && CLIPS.view==='videos' && CLIPS.id!=null) clipsRenderDetail();   // drawer gets its own player back
}
function clipsGalleryFocus(target) {
  const key = `${target.galleryClipId}:${target.galleryVideoId ?? 'clip'}`;
  const cards = [...document.querySelectorAll('.clips-gallery-card')];
  const card = cards.find(el => el.dataset.galleryKey === key);
  const preview = card?.querySelector('.clips-gallery-preview:not(:disabled)');
  (preview || card?.querySelector('.clips-gallery-name') || document.getElementById('clipsView-videos'))?.focus({ preventScroll: true });
}
function clipsGallerySongRelease(clip) {
  const day = clip.song_release_date;
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const date = new Date(`${day}T12:00:00`);
    if (!Number.isNaN(date.getTime())) return `Song release · ${date.toLocaleDateString([], {month:'short',day:'numeric',year:'numeric'})}`;
  }
  return clip.song_release_planned ? 'Release planned · No date yet' : 'No release plans yet';
}
function clipsGalleryAddedHtml(video) {
  const added = clipsStamp(video.created_at);
  if (!added) return '<p class="clips-gallery-added">Added date unavailable</p>';
  const date = new Date(added);
  const label = date.toLocaleString([], {month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
  return `<p class="clips-gallery-added" title="Added to Iris"><time datetime="${date.toISOString()}">Added ${esc(label)}</time></p>`;
}
function clipsGalleryCardHtml({ clip, video }) {
  const id = video.id ?? 'null', key = `${clip.id}:${video.id ?? 'clip'}`;
  const artist = clip.artist || 'Unassigned';
  const abbreviation = {'Stillwater Pace':'SP','Protest V':'PV','Amias Voss':'AV','Neutral':'N','Unassigned':'U'}[artist] || artist.split(/\s+/).map(word=>word[0]).join('').slice(0,3).toUpperCase();
  const duration = (video.duration || clip.length) > 0 ? studioTime(video.duration || clip.length) : '—';
  const thumb = video.id != null && video.exists ? `/api/clips/${clip.id}/videos/${video.id}/thumbnail?v=${encodeURIComponent(video.mtime || video.size || '')}` : '';
  const used = clipsVideoUsed(video);
  const pills = Object.entries(CLIP_PLATFORMS).map(([k, m]) => {
    const st = video.posts?.[k]?.state;
    const cls = st === 'posted' ? 'done' : st === 'scheduled' ? 'plan' : '';
    const label = st === 'posted' ? 'Scheduled' : st === 'scheduled' ? 'Planned' : 'not planned';
    return `<button type="button" class="clips-pchip ${cls}" onclick="clipsGallerySchedule(${clip.id},${id})" title="${esc(m.label)}: ${label}">${esc(m.short)}${st === 'posted' ? ' ✓' : ''}</button>`;
  }).join('');
  const markBtn = video.id != null && !clipsVideoUsedByPosts(video)
    ? `<button type="button" class="cg-used" title="${video.used ? 'Put this clip back in the unused pile' : 'Hide this clip from the unused pile'}" onclick="clipsToggleUsed(${clip.id},${id},${!video.used})">${video.used ? 'Unmark used' : 'Mark used'}</button>` : '';
  return `<article class="clips-gallery-card cg-card ${!video.exists ? 'missing' : ''} ${used ? 'cg-used-card' : ''} ${CLIPS.id === clip.id && (CLIPS.videoId ?? null) === (video.id ?? null) ? 'selected' : ''} ${clipsReleaseCls(clip.song_release_date, 'cg')} ${CLIPS_CAL.sel && CLIPS_CAL.sel.clipId === clip.id && (CLIPS_CAL.sel.videoId ?? null) === (video.id ?? null) ? 'cal-sel' : ''}" data-gallery-key="${key}" data-clip="${clip.id}" data-video="${video.id ?? 'null'}" draggable="true" style="--artist:${clipsArtistColor(artist)}">
    <div class="cg-media">
      <button type="button" class="clips-gallery-preview" onclick="clipsGalleryOpen(${clip.id},${id},true)" aria-label="Watch ${esc(video.name)} — ${esc(clip.title)}" ${video.exists ? '' : 'disabled'}>
        <span class="clips-gallery-placeholder" aria-hidden="true"></span>
        ${thumb ? `<img loading="lazy" src="${thumb}" alt="" onerror="this.hidden=true;this.parentElement.classList.add('thumbnail-missing')">` : ''}
        ${video.exists ? '<span class="clips-gallery-play" aria-hidden="true">▶</span>' : '<span class="cg-missing">File missing</span>'}
        <span class="clips-gallery-duration">${esc(duration)}</span>
      </button>
      ${clipsReleaseTag(clip.song_release_date) ? `<span class="cg-week-badge ${clipsReleaseInfo(clip.song_release_date).level ? 'up-' + clipsReleaseInfo(clip.song_release_date).level : ''}">${esc(clipsReleaseTag(clip.song_release_date))}</span>` : ''}
      <span class="cg-star">${clipsStarHtml(clip)}</span>
      ${used ? '<span class="clips-used-badge" role="img" aria-label="Used" title="Used: planned or scheduled on a platform, or marked by hand">U</span>' : ''}
    </div>
    <div class="cg-info">
      <button type="button" class="clips-gallery-name" title="${esc(artist)} · ${esc(video.name)}${video.exists ? '' : ' · File missing'}" onclick="clipsGalleryOpen(${clip.id},${id},${video.exists ? 'true' : 'false'})"><span class="cg-title">${esc(video.name || clip.name)}</span></button>
      <p class="cg-version">${esc(duration)}</p><p class="cg-meta">${esc(clipsGallerySongRelease(clip))}</p>
      <button type="button" class="i-btn-ghost clips-card-schedule" aria-label="Schedule posts for ${esc(video.name || clip.name)}" onclick="clipsGallerySchedule(${clip.id},${id})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/></svg>Schedule</button>
      <div class="clips-platform-strip">${pills}</div>
      ${markBtn}
    </div>
  </article>`;
}
const CLIPS_VIEWER_PAGE_SIZE = 2;
function clipsViewerPage(id,step) {
  CLIPS.viewerPages ||= {};
  const count=clipsGalleryVisible().filter(entry=>entry.clip.song_id===id).length;
  const last=Math.max(0,Math.ceil(count/CLIPS_VIEWER_PAGE_SIZE)-1);
  const current=CLIPS.viewerPages[id] || 0,next=Math.max(0,Math.min(last,current+step));
  if(next===current)return;
  clipsViewerStopPlayback();
  CLIPS.viewerPages[id]=next;
  clipsRender();
  document.getElementById('clipsGallerySong-'+id)?.querySelector('.clips-viewer-page')?.focus({preventScroll:true});
}
function clipsGalleryHtml() {
  const entries=clipsGalleryVisible();
  const bySong=new Map();
  for(const entry of entries) {
    const id=entry.clip.song_id;
    if(!bySong.has(id))bySong.set(id,[]);
    bySong.get(id).push(entry);
  }
  const groups=clipsSongGroups([...new Map(entries.map(e=>[e.clip.id,e.clip])).values()]);
  const order=new Map([...bySong.keys()].map((id,index)=>[id,index]));
  groups.sort((a,b)=>order.get(a.id)-order.get(b.id));
  if(!bySong.has(CLIPS.viewerSongId))CLIPS.viewerSongId=groups[0]?.id;
  const active=CLIPS.priorityOnly || clipsHideUsed() || CLIPS.platform!=='all' || CLIPS.galleryStatus!=='all';
  const stateOptions=[['all','All videos'],['notplanned','Unused'],['scheduled','Planned'],['posted','Scheduled'],['attention','Needs attention']];
  const controls=`<div class="clips-gallery-bar"><details class="clips-viewer-options" ${CLIPS.viewerOptionsOpen?'open':''} ontoggle="if(this.isConnected)CLIPS.viewerOptionsOpen=this.open"><summary aria-label="Video filters${active?' — active':''}" title="Video filters" class="${active?'active':''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg><span class="i-sr">Filters${active?' · active':''}</span></summary><div><label>Posting status<select aria-label="Video posting status" onchange="CLIPS.galleryStatus=this.value;clipsRender()">${stateOptions.map(([key,label])=>`<option value="${key}" ${CLIPS.galleryStatus===key?'selected':''}>${label}</option>`).join('')}</select></label><label>Platform<select aria-label="Video platform" onchange="CLIPS.platform=this.value;clipsRender()">${document.getElementById('clipsPlatform').innerHTML}</select></label><label class="clips-hide-used"><input type="checkbox" ${CLIPS.priorityOnly?'checked':''} onchange="clipsSetPriorityOnly(this.checked)"> Priority only</label><label class="clips-hide-used"><input type="checkbox" ${clipsHideUsed()?'checked':''} onchange="clipsSetHideUsed(this.checked)"> Hide used clips</label><button type="button" class="i-btn-ghost" aria-expanded="${!!CLIPS.viewerCalendarOpen}" onclick="CLIPS.viewerCalendarOpen=!CLIPS.viewerCalendarOpen;clipsRender()">${CLIPS.viewerCalendarOpen?'Hide':'Show'} calendar</button><button type="button" class="i-btn-ghost" onclick="clipsRevealRoot()">Clips folder</button>${CLIPS.gallerySongId!=null?'<button type="button" class="i-btn-ghost" onclick="clipsGalleryShowSong()">All songs</button>':''}</div></details></div>`;

  if(!entries.length)return controls+`<div class="clips-empty"><h2>${clipsGalleryEntries().length?'No videos match':'Your video collection starts here'}</h2><p>${clipsGalleryEntries().length?'Try another artist, search, or posting filter.':'Add a video to a saved clip to see it here.'}</p><button type="button" class="i-btn-ghost" onclick="clipsGalleryShowAllClips()">Browse sound clips</button></div>`;
  const songList=groups.map(group=>`<button type="button" class="clips-viewer-song ${CLIPS.viewerSongId===group.id?'on':''}" id="clipsViewerSong-${group.id}" data-song-id="${group.id}" aria-pressed="${CLIPS.viewerSongId===group.id}" style="--artist:${clipsArtistColor(group.artist)}" onclick="clipsViewerPick(${group.id})"><i class="clips-viewer-artist-dot" aria-hidden="true"></i><span><h3>${esc(group.title)}</h3><small>${esc(group.artist)} · ${esc(group.version || 'Unspecified recording')}</small><small>${bySong.get(group.id).length} video${bySong.get(group.id).length===1?'':'s'}</small></span></button>`).join('');
  const group=groups.find(g=>g.id===CLIPS.viewerSongId),mine=bySong.get(group.id);
  const pages=Math.ceil(mine.length/CLIPS_VIEWER_PAGE_SIZE);
  const page=Math.min(CLIPS.viewerPages?.[group.id] || 0,pages-1);
  CLIPS.viewerPages ||= {}; CLIPS.viewerPages[group.id]=page;
  const visible=mine.slice(page*CLIPS_VIEWER_PAGE_SIZE,(page+1)*CLIPS_VIEWER_PAGE_SIZE);
  const pager=pages>1?`<nav class="clips-viewer-page" tabindex="-1" aria-label="Videos for ${esc(group.title)}"><span>${page*CLIPS_VIEWER_PAGE_SIZE+1}–${Math.min((page+1)*CLIPS_VIEWER_PAGE_SIZE,mine.length)} of ${mine.length}</span><button class="i-btn-ghost" type="button" ${page===0?'disabled':''} onclick="clipsViewerPage(${group.id},-1)">Previous</button><button class="i-btn-ghost" type="button" ${page===pages-1?'disabled':''} onclick="clipsViewerPage(${group.id},1)">Next</button></nav>`:'';
  const stage=`<section class="clips-viewer-stage" id="clipsGallerySong-${group.id}" aria-labelledby="clipsViewerSongHeading"><header class="clips-viewer-stage-head"><div><h2 id="clipsViewerSongHeading">${esc(group.title)}</h2><p><i class="clips-viewer-artist-dot" style="--artist:${clipsArtistColor(group.artist)}" aria-hidden="true"></i>${esc(group.artist)} · ${mine.length} video${mine.length===1?'':'s'}</p></div>${pager}</header><div class="clips-gallery-grid">${visible.map(clipsGalleryCardHtml).join('')}</div></section>`;
  return controls+`<div class="cvc-wrap"><div class="cvc-main clips-viewer-browser"><div class="clips-viewer-library"><aside class="clips-viewer-song-list" aria-label="Songs"><h2>Songs <small>${groups.length}</small></h2>${songList}</aside>${stage}</div></div>${CLIPS.viewerCalendarOpen?clipsCalHtml():''}</div>`;
}

function clipsViewerToolbar(gallery) {
  const toolbar=document.querySelector('#clipsPanel .clips-toolbar');if(!toolbar)return;
  toolbar.querySelector('.clips-viewer-options')?.remove();
  if(!gallery){toolbar.querySelector('.clips-viewer-heading')?.remove();toolbar.querySelector('.clips-viewer-artist')?.remove();return;}
  if(!toolbar.querySelector('.clips-viewer-heading'))toolbar.insertAdjacentHTML('afterbegin','<h1 class="clips-viewer-heading">Clip Viewer</h1>');
  let artist=toolbar.querySelector('.clips-viewer-artist');
  if(!artist) {
    artist=document.createElement('label');artist.className='clips-viewer-artist';
    artist.innerHTML='<span class="i-sr">Video artist</span><select aria-label="Video artist" onchange="clipsSetArtist(this.value)"></select>';
    toolbar.insertBefore(artist,document.getElementById('clipsFilters'));
  }
  const names=[...new Set(clipsGalleryEntries().map(e=>e.clip.artist || 'Unassigned'))].sort();
  const select=artist.querySelector('select');
  select.innerHTML='<option value="all">All artists</option>'+names.map(name=>`<option value="${esc(name)}">${esc(name)}</option>`).join('');select.value=CLIPS.artist;
  const options=document.querySelector('#clipsBody .clips-viewer-options');
  if(options){toolbar.append(options);options.querySelector('[aria-label="Video platform"]').value=CLIPS.platform;}
}
function clipsViewerKeepSelectionVisible() {
  const list=document.querySelector('#clipsPanel.clips-gallery-view .clips-viewer-song-list');
  const selected=list?.querySelector('.clips-viewer-song.on');if(!selected)return;
  const bounds=list.getBoundingClientRect(),row=selected.getBoundingClientRect();
  if(row.top<bounds.top)list.scrollTop+=row.top-bounds.top;
  else if(row.bottom>bounds.bottom)list.scrollTop+=row.bottom-bounds.bottom;
}
