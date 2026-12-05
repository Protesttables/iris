/* Saved clips browser. Groups source IDs, never titles; preview owns its transport. */
const STUDIO_BROWSER = { search: '', artist: '', songSort: 'recent', clipSort: 'position', songId: null, clipId: null, request: 0, ready: false, peaks: [], duration: 0 };
const studioBrowserAudio = new Audio();
studioBrowserAudio.preload = 'metadata';
function studioBrowserLabel(p) {
  const prefix = studioDefaultClipName({title:p.title, assigned_artist:p.artist});
  return p.name === prefix || (p.name.startsWith(prefix + ' ') && /^\d+m\d+s-\d+m\d+s$/.test(p.name.slice(prefix.length + 1)))
    ? `Clip ${studioTime(p.start)}–${studioTime(p.end)}` : p.name;
}
function studioBrowserStop() {
  ++STUDIO_BROWSER.request;
  STUDIO_BROWSER.ready = false;
  studioBrowserAudio.pause();
  studioBrowserAudio.removeAttribute('src');
  studioBrowserAudio.load();
}
function studioBrowserGroups() {
  const groups = new Map(), query = STUDIO_BROWSER.search.trim().toLocaleLowerCase();
  for (const p of STUDIO.projects) {
    if (STUDIO_BROWSER.artist && (p.artist || 'Unassigned') !== STUDIO_BROWSER.artist) continue;
    if (query && !`${p.title} ${p.artist || 'Unassigned'} ${p.version || ''} ${p.name} ${studioTime(p.start)} ${studioTime(p.end)}`.toLocaleLowerCase().includes(query)) continue;
    if (!groups.has(p.song_id)) groups.set(p.song_id, { songId: p.song_id, title: p.title, artist: p.artist || 'Unassigned', version: p.version || '', clips: [], updated: '' });
    const group = groups.get(p.song_id);
    group.clips.push(p);
    group.updated = [group.updated, p.updated_at || ''].sort().pop();
  }
  return [...groups.values()].sort((a,b) => {
    const title = a.title.localeCompare(b.title, undefined, {numeric:true, sensitivity:'base'}) || a.songId-b.songId;
    if (STUDIO_BROWSER.songSort === 'title') return title;
    if (STUDIO_BROWSER.songSort === 'artist') return a.artist.localeCompare(b.artist) || title;
    return b.updated.localeCompare(a.updated) || title;
  });
}
function studioBrowserClips(group) {
  return [...group.clips].sort((a,b) => STUDIO_BROWSER.clipSort === 'recent'
    ? (b.updated_at || '').localeCompare(a.updated_at || '') || b.id-a.id
    : STUDIO_BROWSER.clipSort === 'duration' ? (b.end-b.start)-(a.end-a.start) || a.start-b.start || a.id-b.id
    : a.start-b.start || a.end-b.end || a.id-b.id);
}
function studioBrowserInit() {
  const drawer = document.getElementById('studioProjectDrawer');
  drawer.innerHTML = `<div class="studio-browser-heading"><h2>Saved clips</h2><button id="studioBrowserBack" class="i-btn-ghost" onclick="studioToggleProjects(false)">Back to editor</button></div>
    <div class="studio-browser"><nav class="studio-browser-songs" aria-label="Songs with saved clips"><h3>Songs</h3><p id="studioBrowserCount"></p>
    <label class="studio-browser-field">Search songs or clips<input id="studioBrowserSearch" type="search" placeholder="Search songs or clips" oninput="studioBrowserFilter('search',this.value)"></label>
    <label class="studio-browser-field">Artist<select id="studioBrowserArtist" onchange="studioBrowserFilter('artist',this.value)"></select></label>
    <label class="studio-browser-field">Sort songs<select id="studioBrowserSongSort" onchange="studioBrowserFilter('songSort',this.value)"><option value="recent">Recently worked on</option><option value="title">Song title</option><option value="artist">Artist</option></select></label>
    <div id="studioBrowserSongs"></div></nav><section class="studio-browser-main" aria-label="Clips for selected song"><div id="studioBrowserClips"></div><div id="studioBrowserPreview"></div></section></div>`;
  document.getElementById('studioBrowserSearch').value = STUDIO_BROWSER.search;
  document.getElementById('studioBrowserSongSort').value = STUDIO_BROWSER.songSort;
}
function studioBrowserFilter(key,value) { STUDIO_BROWSER[key] = value; studioBrowserRender(); }
function studioBrowserRender() {
  if (!document.getElementById('studioBrowserSongs')) studioBrowserInit();
  document.getElementById('studioBrowserBack').hidden = !STUDIO.song;
  const artists = [...new Set(STUDIO.projects.map(p => p.artist || 'Unassigned'))].sort();
  if (!artists.includes(STUDIO_BROWSER.artist)) STUDIO_BROWSER.artist = '';
  const artist = document.getElementById('studioBrowserArtist');
  artist.innerHTML = '<option value="">All artists</option>' + artists.map(a=>`<option value="${esc(a)}">${esc(a)}</option>`).join('');
  artist.value = STUDIO_BROWSER.artist;
  const groups = studioBrowserGroups();
  const count = groups.reduce((n,g)=>n+g.clips.length,0);
  document.getElementById('studioBrowserCount').textContent = `${groups.length} songs · ${count} clips${count !== STUDIO.projects.length ? ` of ${STUDIO.projects.length}` : ''}`;
  if (!groups.some(g=>g.songId===STUDIO_BROWSER.songId)) STUDIO_BROWSER.songId = groups[0]?.songId ?? null;
  document.getElementById('studioBrowserSongs').innerHTML = groups.length ? groups.map(g=>`<button class="studio-browser-song ${g.songId===STUDIO_BROWSER.songId ? 'selected' : ''}" aria-pressed="${g.songId===STUDIO_BROWSER.songId}" onclick="studioBrowserSelectSong(${g.songId})">${typeof coverStaticMarkup === 'function' ? coverStaticMarkup({title:g.title},'small') : ''}<span><strong>${esc(g.title)}</strong><small>${esc(g.artist)}${g.version ? ` · ${esc(g.version)}` : ''}</small></span><b>${g.clips.length}</b></button>`).join('') : '<p>No matching songs.</p>';
  const group = groups.find(g=>g.songId===STUDIO_BROWSER.songId);
  if (!group) {
    studioBrowserStop(); STUDIO_BROWSER.clipId = null;
    document.getElementById('studioBrowserClips').innerHTML = `<div class="studio-empty"><h2>${STUDIO.projects.length ? 'No matching clips' : 'Your clip workbench'}</h2><p>${STUDIO.projects.length ? 'Try another search or artist.' : 'Choose “Open in Studio” on a song in Library or the Release Tracker to create your first clip.'}</p></div>`;
    document.getElementById('studioBrowserPreview').innerHTML = ''; return;
  }
  const clips = studioBrowserClips(group);
  if (!clips.some(p=>p.id===STUDIO_BROWSER.clipId)) { studioBrowserStop(); STUDIO_BROWSER.clipId = clips[0].id; }
  document.getElementById('studioBrowserClips').innerHTML = `<div class="studio-browser-song-heading"><div><h2>${esc(group.title)}</h2><p>${esc(group.artist)}${group.version ? ` · ${esc(group.version)}` : ''} · ${clips.length} saved clips</p></div><button class="i-btn-hot" onclick="openStudio(${group.songId})">New clip</button></div>
    <label class="studio-browser-sort">Sort clips<select onchange="studioBrowserFilter('clipSort',this.value)"><option value="position" ${STUDIO_BROWSER.clipSort==='position'?'selected':''}>Song position</option><option value="recent" ${STUDIO_BROWSER.clipSort==='recent'?'selected':''}>Recently worked on</option><option value="duration" ${STUDIO_BROWSER.clipSort==='duration'?'selected':''}>Longest first</option></select></label>
    <div class="studio-browser-table-wrap"><table class="studio-browser-table"><thead><tr><th>Clip</th><th>Section</th><th>Duration</th><th>Lyrics</th><th></th></tr></thead><tbody>${clips.map(p=>`<tr class="${p.id===STUDIO_BROWSER.clipId ? 'selected' : ''}"><td><button class="studio-browser-clip" title="${esc(p.name)}" aria-pressed="${p.id===STUDIO_BROWSER.clipId}" onclick="studioBrowserSelectClip(${p.id})">${esc(studioBrowserLabel(p))}</button></td><td>${studioTime(p.start)}–${studioTime(p.end)}</td><td>${studioTime(p.end-p.start)}</td><td><span class="studio-browser-status ${studioSavedLrcText(p)?'ready':'pending'}">${studioSavedLrcText(p)?'Ready':p.lyrics?.length?'Needs timing':'No lyrics'}</span></td><td><button class="i-text-btn" onclick="studioReopen(${p.id})" aria-label="Edit ${esc(p.name)}">Edit</button></td></tr>`).join('')}</tbody></table></div>`;
  studioBrowserPreview();
}
function studioBrowserSelectSong(id) { STUDIO_BROWSER.songId=id; studioBrowserRender(); }
function studioBrowserSelectClip(id) {
  if (id!==STUDIO_BROWSER.clipId) studioBrowserStop();
  STUDIO_BROWSER.clipId=id; studioBrowserRender();
}
function studioBrowserSelected() { return STUDIO.projects.find(p=>p.id===STUDIO_BROWSER.clipId); }
function studioBrowserPreview() {
  const p = studioBrowserSelected();
  document.getElementById('studioBrowserPreview').innerHTML = `<section class="studio-browser-preview"><h3 title="${esc(p.name)}">${esc(studioBrowserLabel(p))}</h3><p>${studioTime(p.start)}–${studioTime(p.end)} · ${studioTime(p.end-p.start)} duration</p><div class="studio-browser-transport"><button class="i-btn-ghost" id="studioBrowserPlay" onclick="studioBrowserPlay()">Play clip</button><input id="studioBrowserSeek" type="range" aria-label="Clip preview position" min="0" max="${p.end-p.start}" step=".1" value="0" disabled oninput="studioBrowserSeek(+this.value)"><output id="studioBrowserClock">0:00.0 / ${studioTime(p.end-p.start)}</output></div><canvas id="studioBrowserWave" height="80" aria-label="Selected clip waveform" role="img"></canvas><p id="studioBrowserPreviewMessage" role="status" aria-live="polite"></p><div class="studio-browser-actions"><button class="i-btn-hot" onclick="studioReopen(${p.id})">Open in Studio</button><button class="i-btn-ghost" onclick="studioDownloadSaved(${p.id},this)">Download audio</button><button class="i-btn-ghost" onclick="studioCopySavedLyrics(${p.id})" ${studioSavedLrcText(p)?'':'disabled'}>Copy lyrics</button><button class="i-btn-ghost" onclick="studioRevealSaved(${p.id})" ${p.folder?'':'disabled'}>Show in folder</button></div></section>`;
  if (!document.getElementById('studioProjectDrawer').hidden) studioBrowserLoad();
}
async function studioBrowserLoad() {
  const p=studioBrowserSelected(); if (!p) return;
  if (STUDIO_BROWSER.ready) { studioBrowserDraw(); studioBrowserSync(); return; }
  const token=++STUDIO_BROWSER.request;
  const message=document.getElementById('studioBrowserPreviewMessage');
  document.getElementById('studioBrowserPlay').disabled=true;
  message.textContent='Loading preview…';
  try {
    const info=await api(`/api/studio/songs/${p.song_id}`);
    if (token!==STUDIO_BROWSER.request) return;
    if (p.fingerprint!==info.fingerprint) throw new Error('Source audio changed. Create a new clip and check its boundaries.');
    STUDIO_BROWSER.peaks=info.peaks; STUDIO_BROWSER.duration=info.duration;
    studioBrowserAudio.src=`/api/audio/${p.song_id}`;
    studioBrowserAudio.volume=audioEl.volume;
    studioBrowserAudio.currentTime=p.start;
    STUDIO_BROWSER.ready=true;
    message.textContent='Preview plays only this saved section.';
    studioBrowserDraw(); studioBrowserSync();
  } catch(error) { if (token===STUDIO_BROWSER.request) message.textContent=error.message; }
}
async function studioBrowserPlay() {
  const p=studioBrowserSelected(); if (!p || !STUDIO_BROWSER.ready) return;
  if (!studioBrowserAudio.paused) { studioBrowserAudio.pause(); return; }
  studioAudio.pause();
  if (studioBrowserAudio.currentTime<p.start || studioBrowserAudio.currentTime>=p.end-.02) studioBrowserAudio.currentTime=p.start;
  const token=STUDIO_BROWSER.request;
  try { await studioBrowserAudio.play(); } catch(error) {
    if(token===STUDIO_BROWSER.request) document.getElementById('studioBrowserPreviewMessage').textContent='Preview could not play. Check the source audio.';
  }
}
function studioBrowserSeek(value) {
  const p=studioBrowserSelected(); if(p && STUDIO_BROWSER.ready) studioBrowserAudio.currentTime=p.start+Math.max(0,Math.min(p.end-p.start,value));
}
function studioBrowserSync() {
  const p=studioBrowserSelected(), button=document.getElementById('studioBrowserPlay'); if(!p || !button) return;
  button.disabled=!STUDIO_BROWSER.ready; button.textContent=studioBrowserAudio.paused?'Play clip':'Pause';
  const seek=document.getElementById('studioBrowserSeek'); seek.disabled=!STUDIO_BROWSER.ready;
  const time=STUDIO_BROWSER.ready ? Math.max(0,Math.min(p.end-p.start,studioBrowserAudio.currentTime-p.start)) : 0;
  seek.value=time;
  document.getElementById('studioBrowserClock').textContent=`${studioTime(time)} / ${studioTime(p.end-p.start)}`;
}
function studioBrowserDraw() {
  const canvas=document.getElementById('studioBrowserWave'),p=studioBrowserSelected();
  if(!canvas || !p || !STUDIO_BROWSER.ready || !STUDIO_BROWSER.duration) return;
  const width=canvas.getBoundingClientRect().width; if(!width) return;
  const dpr=Math.min(devicePixelRatio||1,2); canvas.width=width*dpr; canvas.height=80*dpr;
  const ctx=canvas.getContext('2d'); ctx.scale(dpr,dpr); ctx.strokeStyle='#b696ef';
  const peaks=STUDIO_BROWSER.peaks;
  for(let x=0;x<width;x+=3) {
    const time=p.start+x/width*(p.end-p.start), value=peaks[Math.min(peaks.length-1,Math.floor(time/STUDIO_BROWSER.duration*peaks.length))] || 0;
    const height=Math.max(1,value*35); ctx.beginPath(); ctx.moveTo(x,40-height);ctx.lineTo(x,40+height);ctx.stroke();
  }
}
function studioBrowserTick() {
  const p=studioBrowserSelected();
  if(!p || document.getElementById('studioProjectDrawer')?.hidden) { studioBrowserAudio.pause(); return; }
  if(studioBrowserAudio.currentTime>=p.end) { studioBrowserAudio.pause(); studioBrowserAudio.currentTime=p.end; }
  studioBrowserSync();
  if(!studioBrowserAudio.paused) requestAnimationFrame(studioBrowserTick);
}
studioBrowserAudio.addEventListener('play',studioBrowserTick);
studioBrowserAudio.addEventListener('pause',studioBrowserSync);
studioBrowserAudio.addEventListener('timeupdate',()=> {
  const p=studioBrowserSelected(); if(p && studioBrowserAudio.currentTime>=p.end && !studioBrowserAudio.paused) {studioBrowserAudio.pause();studioBrowserAudio.currentTime=p.end;}
  studioBrowserSync();
});
studioBrowserAudio.addEventListener('error',()=> {
  const message=document.getElementById('studioBrowserPreviewMessage');
  if(STUDIO_BROWSER.ready && message) {message.textContent='Preview could not read the source audio.';STUDIO_BROWSER.ready=false;studioBrowserSync();}
});
window.addEventListener('resize',studioBrowserDraw);
