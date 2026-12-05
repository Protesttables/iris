/* ─────────────────────────────────────────────────────
   Song info sheet: opens from any Release Tracker tile.
   Copy title / style / lyrics (DistroKid-ready) one at a time.
───────────────────────────────────────────────────── */
const SONG_SHEET = { song: null, lyricsMode: 'dk', lyricsDraft: null, lyricsSaving: false, precisionSeek: null, fineWindow: null, returnFocus: null };
const FINE_SEEK_HALF_WINDOW_SECONDS = 5;
const SVG_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h9"></path></svg>';
const SVG_REWIND_10 = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"></path><path d="M3 4v5h5"></path><path d="M10 9v6l4-3z"></path></svg>';
const SVG_FORWARD_10 = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"></path><path d="M21 4v5h-5"></path><path d="M10 9v6l4-3z"></path></svg>';

function songSheetPlaybackControls(song) {
  return `<section class="i-ss-playback" aria-label="Playback controls">
      <div class="i-ss-playback-head"><span>Playback</span><span class="i-ss-playback-hint">Choose a point, then use Fine seek</span></div>
      <div class="i-ss-transport">
        <button class="i-ss-skip" type="button" onclick="songSheetSkip(-10)" aria-label="Back 10 seconds" title="Back 10 seconds">${SVG_REWIND_10}<span>10</span></button>
        <button class="i-ss-play" type="button" onclick="songSheetTogglePlayback()" aria-label="Play this song">${SVG_PLAY}</button>
        <button class="i-ss-skip" type="button" onclick="songSheetSkip(10)" aria-label="Forward 10 seconds" title="Forward 10 seconds">${SVG_FORWARD_10}<span>10</span></button>
        <button class="i-btn-ghost" data-song-sheet-fine-toggle type="button" onclick="toggleSongSheetFineSeek()" aria-expanded="false">Fine seek</button>
        <div class="i-ss-volume">
          <button class="i-ss-skip i-ss-mute" type="button" onclick="toggleMute();songSheetSyncVolume()" aria-label="Mute or unmute" title="Mute or unmute"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg></button>
          <input class="i-ss-volume-slider" data-song-sheet-volume type="range" min="0" max="1" step="0.02" value="${audioEl.volume}" aria-label="Volume" oninput="songSheetSetVolume(this.value)" />
        </div>
      </div>
      <div class="i-ss-progress-wrap">
        <span class="i-ss-time" data-song-sheet-current>0:00</span>
        <input class="i-ss-progress" data-song-sheet-progress type="range" min="0" max="100" value="0" step="0.01" disabled aria-label="Song position" onpointerdown="beginSongSheetSeek(event)" onpointerup="endSongSheetSeek(event)" onpointercancel="endSongSheetSeek(event)" onlostpointercapture="endSongSheetSeek(event)" oninput="songSheetSeek(this.value, this)">
        <span class="i-ss-time" data-song-sheet-duration>0:00</span>
      </div>
      <div class="i-ss-fine" data-song-sheet-fine-panel hidden>
        <div class="i-ss-fine-head"><span>Fine seek · fixed 10-second window</span><button class="i-btn-ghost" type="button" onclick="recenterSongSheetFineSeek()">Recenter here</button></div>
        <div class="i-ss-progress-wrap">
          <span class="i-ss-time" data-song-sheet-fine-start></span>
          <input class="i-ss-progress" data-song-sheet-fine-progress type="range" min="0" max="100" value="50" step="0.1" aria-label="Fine song position" onpointerdown="beginSongSheetSeek(event)" onpointerup="endSongSheetSeek(event)" onpointercancel="endSongSheetSeek(event)" onlostpointercapture="endSongSheetSeek(event)" oninput="songSheetSeek(this.value, this)">
          <span class="i-ss-time" data-song-sheet-fine-end></span>
        </div>
        <div class="i-ss-fine-steps"><button class="i-btn-ghost" type="button" onclick="songSheetNudge(-1)">−0.1s</button><span data-song-sheet-fine-time></span><button class="i-btn-ghost" type="button" onclick="songSheetNudge(1)">+0.1s</button></div>
      </div>
    </section>`;
}

function songSheetSyncVolume() {
  document.querySelectorAll('[data-song-sheet-volume]').forEach(el => { el.value = audioEl.volume; });
}

function songSheetSetVolume(value) {
  const volume = Math.max(0, Math.min(1, Number(value)));
  audioEl.volume = volume;
  try { localStorage.setItem('playerVolume', String(volume)); } catch {}
  const bar = document.getElementById('playerVolume');
  if (bar) bar.value = volume;
  const review = document.getElementById('reviewVolume');
  if (review) review.value = volume;
  if (typeof updateVolumeIcon === 'function') updateVolumeIcon(volume);
}

function songSheetTogglePlayback() {
  const song = SONG_SHEET.song;
  if (!song?.audio_file_present) return;
  if (playerSongId !== song.id) {
    playAudio(song.id, song.title, song.assigned_artist || 'Unassigned', song);
    return;
  }
  togglePlayPause();
}

function songSheetSkip(seconds) {
  const song = SONG_SHEET.song;
  if (!song || playerSongId !== song.id || !isFinite(audioEl.duration)) return;
  audioEl.currentTime = Math.max(0, Math.min(audioEl.duration, audioEl.currentTime + seconds));
  updateSongSheetPlayback();
}

function toggleSongSheetFineSeek() {
  if (SONG_SHEET.fineWindow) SONG_SHEET.fineWindow = null;
  else recenterSongSheetFineSeek();
  updateSongSheetPlayback();
}

function recenterSongSheetFineSeek() {
  if (playerSongId !== SONG_SHEET.song?.id || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
  const center = Math.round(audioEl.currentTime * 10) / 10;
  SONG_SHEET.fineWindow = {
    songId: playerSongId,
    min: Math.max(0, center - FINE_SEEK_HALF_WINDOW_SECONDS),
    max: Math.min(audioEl.duration, center + FINE_SEEK_HALF_WINDOW_SECONDS),
  };
  updateSongSheetPlayback();
}

function songSheetNudge(tenths) {
  if (playerSongId !== SONG_SHEET.song?.id || !Number.isFinite(audioEl.duration)) return;
  audioEl.currentTime = Math.max(0, Math.min(audioEl.duration, (Math.round(audioEl.currentTime * 10) + tenths) / 10));
  updateSongSheetPlayback();
}

function beginSongSheetSeek(event) {
  const song = SONG_SHEET.song;
  if (event.button !== 0 || !song || playerSongId !== song.id || !isFinite(audioEl.duration) || audioEl.duration <= 0) return;
  const input = event.currentTarget;
  SONG_SHEET.precisionSeek = {
    input,
    songId: song.id,
    resume: !audioEl.paused,
    pointerId: event.pointerId,
  };
  audioEl.pause();
  input.setPointerCapture(event.pointerId);
}

function endSongSheetSeek(event) {
  const state = SONG_SHEET.precisionSeek;
  if (!state || (event && state.pointerId !== event.pointerId)) return;
  SONG_SHEET.precisionSeek = null;
  if (state.input.hasPointerCapture(state.pointerId)) state.input.releasePointerCapture(state.pointerId);
  updateSongSheetPlayback();
  if (state.resume && playerSongId === state.songId && audioEl.paused) togglePlayPause();
}

function songSheetSeek(value, input) {
  const song = SONG_SHEET.song;
  if (!song || playerSongId !== song.id || !isFinite(audioEl.duration)) return;
  if (input?.hasAttribute('data-song-sheet-fine-progress')) {
    const window = SONG_SHEET.fineWindow;
    if (!window || window.songId !== song.id) return;
    const target = window.min + (Number(value) / 100) * (window.max - window.min);
    audioEl.currentTime = Math.max(window.min, Math.min(window.max, Math.round(target * 10) / 10));
  } else audioEl.currentTime = (Number(value) / 100) * audioEl.duration;
  updateSongSheetPlayback();
}

function updateSongSheetPlayback() {
  const root = document.getElementById('songSheet');
  const song = SONG_SHEET.song;
  if (!root || !song) return;
  const isCurrentSong = playerSongId === song.id;
  const duration = isCurrentSong && isFinite(audioEl.duration) ? audioEl.duration : 0;
  const currentTime = isCurrentSong ? audioEl.currentTime : 0;
  const isPlaying = isCurrentSong && !audioEl.paused;
  const progress = root.querySelector('[data-song-sheet-progress]');
  const playButton = root.querySelector('.i-ss-play');
  const fineWindow = SONG_SHEET.fineWindow?.songId === song.id && duration ? SONG_SHEET.fineWindow : null;
  root.classList.toggle('is-song-sheet-playing', isPlaying);
  const currentLabel = root.querySelector('[data-song-sheet-current]');
  const durationLabel = root.querySelector('[data-song-sheet-duration]');
  if (currentLabel) currentLabel.textContent = formatTime(currentTime);
  if (durationLabel) durationLabel.textContent = formatTime(duration);
  if (progress) {
    progress.disabled = !duration;
    if (SONG_SHEET.precisionSeek?.input !== progress) progress.value = duration ? (currentTime / duration) * 100 : 0;
  }
  const finePanel = root.querySelector('[data-song-sheet-fine-panel]');
  const fineToggle = root.querySelector('[data-song-sheet-fine-toggle]');
  if (fineToggle) { fineToggle.disabled = !duration; fineToggle.setAttribute('aria-expanded', String(Boolean(fineWindow))); }
  if (finePanel) finePanel.hidden = !fineWindow;
  if (fineWindow) {
    root.querySelector('[data-song-sheet-fine-start]').textContent = formatTime(fineWindow.min);
    root.querySelector('[data-song-sheet-fine-end]').textContent = formatTime(fineWindow.max);
    root.querySelector('[data-song-sheet-fine-time]').textContent = formatTime(currentTime);
    const fineProgress = root.querySelector('[data-song-sheet-fine-progress]');
    if (SONG_SHEET.precisionSeek?.input !== fineProgress) fineProgress.value = Math.max(0, Math.min(100, (currentTime - fineWindow.min) / (fineWindow.max - fineWindow.min) * 100));
  }
  root.querySelectorAll('.i-ss-skip').forEach(button => { button.disabled = !duration; });
  if (playButton) {
    playButton.innerHTML = isPlaying ? SVG_PAUSE_ICON : SVG_PLAY;
    playButton.setAttribute('aria-label', isPlaying ? 'Pause this song' : 'Play this song');
  }
}

function openSongSheet(id) {
  const song = (R.baseSongs || []).find(item => item.id === id);
  if (!song) return;
  songSheetCloseClip(false);
  if (!document.getElementById('songSheet')) SONG_SHEET.returnFocus = document.activeElement;
  closeReleaseRowMenus();
  SONG_SHEET.song = song;
  SONG_SHEET.fineWindow = null;
  SONG_SHEET.lyricsMode = 'dk';
  SONG_SHEET.lyricsDraft = null;
  SONG_SHEET.clips = null; SONG_SHEET.clipsError = ''; SONG_SHEET.clipsOpen = false; SONG_SHEET.clipsLoading = false;
  SONG_SHEET.clipsRequest = (SONG_SHEET.clipsRequest || 0) + 1;
  renderSongSheet();
  document.querySelector('#songSheet .i-copy')?.focus({ preventScroll: true });
}

function closeSongSheet() {
  if (SONG_SHEET.lyricsSaving) return false;
  if (SONG_SHEET.lyricsDraft !== null && SONG_SHEET.lyricsDraft !== (SONG_SHEET.song?.lyrics || '') && !confirm('Discard your unsaved lyric changes?')) return false;
  endSongSheetSeek();
  songSheetCloseClip(false);
  const songId = SONG_SHEET.song?.id;
  document.getElementById('songSheet')?.remove();
  document.removeEventListener('keydown', songSheetKeydown, true);
  SONG_SHEET.song = null;
  SONG_SHEET.clipsRequest = (SONG_SHEET.clipsRequest || 0) + 1;
  SONG_SHEET.precisionSeek = null;
  SONG_SHEET.fineWindow = null;
  SONG_SHEET.lyricsDraft = null;
  const returnFocus = SONG_SHEET.returnFocus?.isConnected ? SONG_SHEET.returnFocus
    : document.querySelector(`#releaseWorkspace .release-minimal-row[data-release-song="${songId}"]`) || document.querySelector(`#releaseWorkspace .release-month-song[data-release-song="${songId}"]`)
      || document.querySelector(`#releasePanel [data-song-surface-id="${songId}"] .title`) || document.getElementById('releaseModeBtn');
  returnFocus?.focus({ preventScroll: true });
  SONG_SHEET.returnFocus = null;
  return true;
}

function songSheetKeydown(event) {
  if (event.key === 'Escape' && document.getElementById('songSheet') && !document.getElementById('scheduleSheet')) {
    event.stopPropagation();
    if (document.querySelector('#songSheetClipPlayer.expanded')) songSheetExpandClip();
    else if (document.getElementById('songSheetClipPlayer')) songSheetCloseClip();
    else closeSongSheet();
  }
}

function songSheetClipsToggle(details) {
  if (!details.isConnected) return;
  SONG_SHEET.clipsOpen = details.open;
  if (details.open && SONG_SHEET.clips === null && !SONG_SHEET.clipsLoading) songSheetLoadClips();
  if (!details.open) {
    document.getElementById('songSheetClipVideo')?.pause();
    if (document.querySelector('#songSheetClipPlayer.expanded')) songSheetExpandClip();
  }
}
function songSheetPlayClip(clipId, videoId = null) {
  const clip = SONG_SHEET.clips?.find(c=>c.id===clipId); if (!clip) return;
  const video = clip.videos?.find(v=>v.id===videoId);
  const file = video ? (video.exists ? {name:video.filename,mtime:video.mtime,size:video.size} : null) :
    (clip.files || []).find(f=>f.kind==='video');
  if (!file) return;
  const key = `${clipId}:${videoId ?? 'clip'}`;
  const existing = document.getElementById('songSheetClipPlayer');
  if (existing?.dataset.key === key) {
    existing.querySelector('video').play().catch(()=>{}); return;
  }
  const trigger = document.activeElement;
  songSheetCloseClip(false);
  SONG_SHEET.clipTrigger = trigger;
  audioEl.pause();
  const player = document.createElement('section');
  player.id = 'songSheetClipPlayer'; player.className = 'i-ss-clip-player'; player.dataset.key = key;
  player.setAttribute('aria-label','Clip playback');
  player.innerHTML = `<header><strong>${esc(video?.name || clip.name)}</strong><button type="button" class="i-btn-ghost" id="songSheetClipExpand" aria-expanded="false" onclick="songSheetExpandClip()">Expand video</button><button type="button" class="i-btn-ghost" aria-label="Close clip player" onclick="songSheetCloseClip()">×</button></header><video id="songSheetClipVideo" controls playsinline autoplay preload="metadata" ${video?.exists?`poster="/api/clips/${clipId}/videos/${videoId}/thumbnail?v=${encodeURIComponent(video.mtime || video.size || '')}"`:''} src="/api/clips/${clipId}/video/${encodeURIComponent(file.name)}?v=${encodeURIComponent(file.mtime || file.size || '')}"></video><p role="status" hidden></p>`;
  document.getElementById('songSheetClipPlayerHost').appendChild(player);
  const media = player.querySelector('video');
  SONG_SHEET.clipSongPlay = () => media.pause();
  audioEl.addEventListener('play', SONG_SHEET.clipSongPlay);
  media.volume = audioEl.volume;
  media.addEventListener('error',()=>{const status=player.querySelector('p');status.hidden=false;status.textContent='This clip could not be played. Try an MP4 (H.264) video.';});
  media.play().catch(()=>{});
  player.scrollIntoView({block:'nearest'});
  player.querySelector('button').focus({preventScroll:true});
}
function songSheetExpandClip() {
  const player = document.getElementById('songSheetClipPlayer'); if (!player) return;
  const expanded = player.classList.toggle('expanded');
  const button = document.getElementById('songSheetClipExpand');
  button.textContent = expanded ? 'Back to details' : 'Expand video';
  button.setAttribute('aria-expanded',String(expanded));
  button.focus({preventScroll:true});
}
function songSheetCloseClip(restoreFocus = true) {
  const player = document.getElementById('songSheetClipPlayer');
  player?.querySelector('video')?.pause(); player?.remove();
  if (SONG_SHEET.clipSongPlay) audioEl.removeEventListener('play',SONG_SHEET.clipSongPlay);
  SONG_SHEET.clipSongPlay = null;
  if (restoreFocus && SONG_SHEET.clipTrigger?.isConnected) SONG_SHEET.clipTrigger.focus({preventScroll:true});
  SONG_SHEET.clipTrigger = null;
}

async function songSheetLoadClips() {
  const songId = SONG_SHEET.song?.id; if (songId == null) return;
  const token = SONG_SHEET.clipsRequest = (SONG_SHEET.clipsRequest || 0) + 1;
  SONG_SHEET.clipsLoading = true;
  try {
    const data = await api(`/api/clips?song_id=${songId}`);
    if (token !== SONG_SHEET.clipsRequest || SONG_SHEET.song?.id !== songId) return;
    SONG_SHEET.clips = (data.clips || []).filter(clip => clip.song_id === songId);
    SONG_SHEET.clipsError = '';
  } catch(error) {
    if (token !== SONG_SHEET.clipsRequest || SONG_SHEET.song?.id !== songId) return;
    SONG_SHEET.clipsError = error.message || 'Could not load clips.';
  }
  SONG_SHEET.clipsLoading = false;
  const section = document.getElementById('songSheetClips');
  if (section) section.innerHTML = songSheetClipsHtml();
}
function songSheetVideoReleased(video) {
  return Object.values(video.posts || {}).some(post => {
    const when = post.posted_at || post.scheduled_at;
    return post.state === 'posted' && (!when || when <= clipsNow());
  });
}
function songSheetClipsHtml() {
  const heading = '<div class="i-ss-head"><h3>Clips for this song</h3></div>';
  if (SONG_SHEET.clipsError) return heading + `<p role="status">${esc(SONG_SHEET.clipsError)}</p><button type="button" class="i-btn-ghost" onclick="songSheetLoadClips()">Retry clips</button>`;
  if (SONG_SHEET.clips === null) return heading + '<p role="status">Loading clips…</p>';
  const entries = [], sounds = [];
  for (const clip of SONG_SHEET.clips || []) {
    if (clip.videos?.length) for (const video of clip.videos) entries.push({clip,video});
    else {
      const file = (clip.files || []).find(file=>file.kind==='video');
      if (clip.video && file) entries.push({clip,video:{id:null,name:clip.name,exists:true,duration:clip.length,posts:clip.posts || {}}});
      else sounds.push(clip);
    }
  }
  const card = ({clip,video}) => `<button type="button" class="i-ss-clip-card" onclick="songSheetPlayClip(${clip.id},${video.id ?? 'null'})" ${video.exists?'':'disabled'} title="${esc(video.name)}${video.exists?'':' · File missing'}"><span class="i-ss-clip-thumb">${video.id != null && video.exists ? `<img loading="lazy" src="/api/clips/${clip.id}/videos/${video.id}/thumbnail?v=${encodeURIComponent(video.mtime || video.size || '')}" alt="" onerror="this.hidden=true">`:''}<span aria-hidden="true">${video.exists?'▶':'File missing'}</span><small>${esc(studioTime(video.duration || clip.length))}</small></span><strong>${esc(video.name)}</strong></button>`;
  const group = (released,label) => {
    const videos = entries.filter(entry=>songSheetVideoReleased(entry.video)===released);
    return `<section class="i-ss-clip-group" data-clips-state="${released?'released':'unreleased'}"><h4>${label} <span>${videos.length}</span></h4>${videos.length?`<div class="i-ss-clip-grid">${videos.map(card).join('')}</div>`:`<p>No ${label.toLowerCase()} video clips.</p>`}</section>`;
  };
  return heading + `<p class="i-ss-clip-total">${entries.length} video clip${entries.length===1?'':'s'} · ${SONG_SHEET.clips.length} sound clip${SONG_SHEET.clips.length===1?'':'s'}</p>` + group(false,'Unreleased') + group(true,'Released') +
    (sounds.length?`<section class="i-ss-clip-group"><h4>Sound clips without video <span>${sounds.length}</span></h4><div class="i-ss-sound-clips">${sounds.map(clip=>`<span>${esc(clip.name)} · ${esc(studioTime(clip.length))}</span>`).join('')}</div></section>`:'');
}

function songSheetStatus(song) {
  if (!song.release_date) return { cls: 'planned', label: 'Planned', when: 'No date yet' };
  const n = daysFromToday(song.release_date);
  const when = `${formatDropDate(song.release_date)} · ${n === 0 ? 'today' : relativeDays(song.release_date)}`;
  if (releaseStatus(song.release_date, song.is_uploaded) === 'Unscheduled') return { cls: 'planned', label: 'Planned', when };
  return song.state === 'out' ? { cls: 'out', label: 'Out', when } : { cls: 'scheduled', label: 'Scheduled', when };
}

function songSheetChangeDate() {
  const id = SONG_SHEET.song?.id;
  if (!closeSongSheet()) return;
  if (id != null) openScheduleSheet({ songId: id });
}

async function songSheetRemove() {
  const id = SONG_SHEET.song?.id;
  if (id == null) return;
  if (SONG_SHEET.lyricsDraft !== null || SONG_SHEET.lyricsSaving) { showAppToast('Save or cancel your lyric edits first.'); return; }
  if (await removeFromReleaseTracker(id)) closeSongSheet();
}

function songSheetLyricsMode(mode) {
  SONG_SHEET.lyricsMode = mode;
  renderSongSheet();
}

function songSheetEditLyrics() {
  SONG_SHEET.lyricsDraft = SONG_SHEET.song?.lyrics || '';
  renderSongSheet();
  document.getElementById('songSheetLyricsEditor')?.focus({ preventScroll: true });
}

function songSheetCleanLyrics() {
  if (SONG_SHEET.lyricsSaving) return;
  SONG_SHEET.lyricsDraft = distroKidLyrics(SONG_SHEET.lyricsDraft);
  renderSongSheet();
}

function songSheetCancelLyrics() {
  if (SONG_SHEET.lyricsSaving) return;
  SONG_SHEET.lyricsDraft = null;
  renderSongSheet();
}

async function songSheetSaveLyrics() {
  const song = SONG_SHEET.song;
  if (!song || SONG_SHEET.lyricsDraft === null || SONG_SHEET.lyricsSaving) return;
  const lyrics = SONG_SHEET.lyricsDraft;
  SONG_SHEET.lyricsSaving = true;
  renderSongSheet();
  try {
    const saved = await patchSong(song.id, { lyrics });
    for (const list of [R.baseSongs, R.songs, S.songs, Q.songs, Object.values(R.board?.ready || {}).flat()]) {
      for (const item of list || []) if (item.id === song.id) Object.assign(item, saved);
    }
    Object.assign(song, saved);
    SONG_SHEET.lyricsDraft = null;
    renderReleaseBoard();
    showAppToast('Lyrics saved');
  } catch (error) {
    showAppToast('Could not save lyrics: ' + error.message);
  } finally {
    SONG_SHEET.lyricsSaving = false;
    renderSongSheet();
  }
}

function renderSongSheet() {
  endSongSheetSeek();
  const song = SONG_SHEET.song;
  if (!song) return;
  const clipPlayer = document.getElementById('songSheetClipPlayer');
  const resumeClip = clipPlayer && !clipPlayer.querySelector('video').paused;
  let root = document.getElementById('songSheet');
  const scrollTop = root?.querySelector('.i-sheet')?.scrollTop || 0;
  if (!root) {
    root = document.createElement('div');
    root.className = 'i-sheet-backdrop';
    root.id = 'songSheet';
    root.addEventListener('mousedown', event => { if (event.target === root) closeSongSheet(); });
    document.body.appendChild(root);
    document.addEventListener('keydown', songSheetKeydown, true);
  }
  const status = songSheetStatus(song);
  const style = cleanStyle(song.style_description);
  const raw = stripKnownContamination(song.lyrics || '');
  const lyrics = SONG_SHEET.lyricsMode === 'dk' ? toDistroKidsLyrics(raw) : raw;
  const version = song.version && song.version !== 'Unknown' ? song.version : '';
  const copyBtn = (field, label, sub, enabled) => `<button class="i-copy" type="button" ${enabled ? '' : 'disabled'} onclick="copySongField(${song.id}, '${field}', event)">
      ${SVG_COPY}<span><span class="lbl">${label}</span><span class="sub">${sub}</span></span>
    </button>`;

  root.innerHTML = `<section class="i-sheet i-song-sheet" role="dialog" aria-modal="true" aria-labelledby="songSheetTitle">
      <button class="i-icon-btn i-ss-close" type="button" aria-label="Close" onclick="closeSongSheet()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
      </button>
      <div class="i-ss-top" style="--dot:${artistDot(song.assigned_artist)}">
        ${coverThumbMarkup(song, 'hero')}
        <div class="body">
          <div class="artist"><span class="i-dot glow"></span>${esc(song.assigned_artist || 'Unassigned')}
            <span class="i-lock-chip" title="${esc(RELEASE_ARTIST_LOCK_TEXT)}">${SVG_LOCK} Locked</span></div>
          <h2 id="songSheetTitle">${esc(song.title)}</h2>
          <div class="i-ss-status"><span class="i-state ${status.cls}">${status.label}</span>
            <span>${esc(status.when)}</span>${version ? `<span>${esc(version)}</span>` : ''}${song.explicit ? '<span class="i-chip-explicit">EXPLICIT</span>' : ''}</div>
          <div class="actions">
            ${releasePlayButton(song, true)}
            <button class="i-btn-ghost" type="button" onclick="editReleaseSongInfo(${song.id})">Edit song info</button>
            <button class="i-btn-ghost" type="button" onclick="songSheetChangeDate()">${song.release_date ? 'Change date' : 'Schedule'}</button>
            ${song.audio_file_present ? `<button class="i-btn-ghost" type="button" onclick="openFileLocation(${song.id})">Open file location</button>` : ''}
            ${song.audio_file_present ? `<button class="i-btn-ghost" type="button" onclick="if(closeSongSheet()) openStudio(${song.id})">Open in Studio</button>` : ''}
          </div>
        </div>
      </div>
      ${song.audio_file_present ? songSheetPlaybackControls(song) : ''}
      <details id="songSheetClipsDropdown" class="i-ss-song-clips" ${SONG_SHEET.clipsOpen?'open':''} ontoggle="songSheetClipsToggle(this)"><summary>Clips for this song</summary><div id="songSheetClipPlayerHost"></div><section id="songSheetClips" class="i-ss-panel" aria-label="Clips for this song">${songSheetClipsHtml()}</section></details>
      <div class="i-copy-row">
        ${copyBtn('title', 'Copy title', esc(song.title), true)}
        ${copyBtn('style', 'Copy style', style ? 'Style description' : 'None saved', Boolean(style))}
        ${copyBtn('lyrics', 'Copy lyrics', raw ? 'DistroKid-ready' : 'None saved', Boolean(raw))}
      </div>
      <div class="i-ss-cols">
        <section class="i-ss-panel">
          <div class="i-ss-head">
            <h3>Lyrics</h3>
            <div class="i-ss-lyrics-actions">
            ${SONG_SHEET.lyricsDraft === null ? `<button class="i-btn-ghost" type="button" onclick="songSheetEditLyrics()">Edit lyrics</button>` : ''}
            ${raw && SONG_SHEET.lyricsDraft === null ? `<div class="i-seg" role="group" aria-label="Lyrics view">
              <button type="button" aria-pressed="${SONG_SHEET.lyricsMode === 'dk'}" onclick="songSheetLyricsMode('dk')">DistroKid</button>
              <button type="button" aria-pressed="${SONG_SHEET.lyricsMode === 'original'}" onclick="songSheetLyricsMode('original')">Original</button>
            </div>` : ''}
            </div>
          </div>
          ${SONG_SHEET.lyricsDraft !== null ? `
            <p class="i-ss-editor-note">Edit the saved lyrics. Cleanup removes section labels and sound directions; review before saving.</p>
            <textarea id="songSheetLyricsEditor" class="i-ss-lyrics-editor" aria-label="Edit song lyrics" ${SONG_SHEET.lyricsSaving ? 'disabled' : ''} oninput="SONG_SHEET.lyricsDraft = this.value">${esc(SONG_SHEET.lyricsDraft)}</textarea>
            <div class="i-ss-editor-actions">
              <button class="i-btn-ghost" type="button" onclick="songSheetCleanLyrics()" ${SONG_SHEET.lyricsSaving ? 'disabled' : ''}>Remove sound directions</button>
              <button class="i-btn-ghost" type="button" onclick="songSheetCancelLyrics()" ${SONG_SHEET.lyricsSaving ? 'disabled' : ''}>Cancel</button>
              <button class="i-btn-hot" type="button" onclick="songSheetSaveLyrics()" ${SONG_SHEET.lyricsSaving ? 'disabled' : ''}>${SONG_SHEET.lyricsSaving ? 'Saving…' : 'Save lyrics'}</button>
            </div>` : raw ? `<pre class="i-ss-lyrics">${highlightExplicit(lyrics)}</pre>` : '<p class="i-ss-empty">No lyrics saved for this song.</p>'}
        </section>
        <section class="i-ss-panel">
          <div class="i-ss-head"><h3>Style</h3></div>
          ${style ? `<p class="i-ss-style">${esc(style)}</p>` : '<p class="i-ss-empty">No style description saved.</p>'}
        </section>
      </div>
      <div class="i-sheet-foot">
        <div class="left"><button class="i-btn-ghost i-btn-danger" type="button" onclick="songSheetRemove()">Remove from tracker</button></div>
        <div class="right"><button class="i-btn-hot" type="button" onclick="closeSongSheet()">Done</button></div>
      </div>
    </section>`;
  const sheet = root.querySelector('.i-sheet');
  if (clipPlayer) document.getElementById('songSheetClipPlayerHost').appendChild(clipPlayer);
  if (resumeClip) clipPlayer.querySelector('video').play().catch(()=>{});
  if (sheet) sheet.scrollTop = scrollTop;
  updateSongSheetPlayback();
}

// Release details open from the title button, leaving tile backgrounds free for ordering.
