/* ─────────────────────────────────────────────────────
   Audio Player
───────────────────────────────────────────────────── */
const audioEl      = document.getElementById('audioEl');
const playerBar    = document.getElementById('playerBar');
let playerSongId   = null;
let playerAudioContext = null;
let playerMediaSource = null;
let playerGainNode = null;
let playerAnalyser = null;
let playerLoudnessSong = null;
let playerLevelerEnabled = localStorage.getItem('iris.player.leveler') !== 'off';

function togglePlayerLeveler() {
  playerLevelerEnabled = !playerLevelerEnabled;
  localStorage.setItem('iris.player.leveler', playerLevelerEnabled ? 'on' : 'off');
  configurePlayerLoudness(playerLoudnessSong, true);
}

function formatTime(secs) {
  if (!isFinite(secs) || secs < 0) return '0:00';
  const totalTenths = Math.floor((secs * 10) + 1e-6);
  const m = Math.floor(totalTenths / 600);
  const s = Math.floor((totalTenths % 600) / 10);
  const tenth = totalTenths % 10;
  return m + ':' + String(s).padStart(2, '0') + '.' + tenth;
}

function setPlayerAccent(artist) {
  const accent = (ARTIST_CONFIG[artist] || ARTIST_CONFIG['Unassigned']).accent;
  playerBar.style.setProperty('--player-accent', accent);
  document.getElementById('playerAccentStrip').style.background = accent;
}

function knownSongById(songId) {
  for (const collection of [Q.songs, S.songs, R.songs]) {
    const song = collection?.find(item => item.id === songId);
    if (song) return song;
  }
  return null;
}

function ensurePlayerLoudnessGraph() {
  if (playerGainNode) return true;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return false;
  try {
    playerAudioContext = new Context();
    playerMediaSource = playerAudioContext.createMediaElementSource(audioEl);
    playerGainNode = playerAudioContext.createGain();
    playerAnalyser = playerAudioContext.createAnalyser();
    playerAnalyser.fftSize = 128;
    playerAnalyser.smoothingTimeConstant = 0.82;
    playerMediaSource.connect(playerGainNode).connect(playerAnalyser).connect(playerAudioContext.destination);
    return true;
  } catch (error) {
    console.warn('Player loudness matching is unavailable:', error);
    playerAudioContext = null;
    playerMediaSource = null;
    playerGainNode = null;
    playerAnalyser = null;
    return false;
  }
}

function configurePlayerLoudness(song, activate = false) {
  playerLoudnessSong = song || null;
  const scanned = Boolean(song?.loudness_scanned_at);
  const rawGain = Number(song?.playback_gain_db);
  const gainDb = playerLevelerEnabled && scanned && Number.isFinite(rawGain) ? Math.max(-20, Math.min(20, rawGain)) : 0;
  document.querySelectorAll('[data-leveler-toggle]').forEach(button => {
    button.textContent = `Leveler: ${playerLevelerEnabled ? 'On' : 'Off'}`;
    button.setAttribute('aria-pressed', String(playerLevelerEnabled));
    button.title = 'Match song loudness during playback only. Original audio and DistroKid uploads are unchanged.';
  });
  const indicator = document.getElementById('playerLoudness');
  if (indicator) {
    indicator.hidden = false;
    indicator.textContent = !playerLevelerEnabled ? ' · Original level' : scanned ? ` · Level matched ${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)} dB` : ' · Leveler awaiting measurement';
    indicator.title = scanned ? 'Playback-only loudness adjustment. The WAV is unchanged.' : '';
  }
  if (!activate || !ensurePlayerLoudnessGraph()) return;
  const now = playerAudioContext.currentTime;
  playerGainNode.gain.cancelScheduledValues(now);
  playerGainNode.gain.setValueAtTime(10 ** (gainDb / 20), now);
  playerAudioContext.resume().catch(() => {});
}

function playAudio(songId, title, artist, song = null) {
  const libraryPanel = document.getElementById('libraryPanel');
  const appRoot = document.getElementById('appRoot');
  if (libraryPanel?.getClientRects().length && !appRoot.classList.contains('release-mode')
      && !document.body.classList.contains('review-open') && S.songs.some(item => item.id === songId)
      && (S.selectedId !== songId || !appRoot.classList.contains('detail-open'))) {
    selectSong(songId).catch(console.error);
  }
  const alreadyPlaying = playerSongId === songId && !audioEl.paused;
  if (alreadyPlaying) { togglePlayPause(); return; }

  playerSongId = songId;
  configurePlayerLoudness(song || knownSongById(songId), true);
  if (!(song || knownSongById(songId))?.loudness_scanned_at) {
    loadDetail(songId).then(fresh => {
      if (playerSongId !== songId || !fresh?.loudness_scanned_at) return;
      for (const songs of [S.songs, Q.songs, R.songs]) songs?.filter(item => item.id === songId).forEach(item => Object.assign(item, fresh));
      configurePlayerLoudness(fresh, true);
    }).catch(error => console.warn('Could not refresh playback loudness:', error));
  }
  audioEl.src  = '/api/audio/' + songId;
  audioEl.play().catch(() => {});

  document.getElementById('playerTitle').textContent  = title;
  document.getElementById('playerArtist').textContent = artist;
  setPlayerAccent(artist);
  playerBar.classList.add('visible');
  document.body.classList.add('player-active');
  document.getElementById('playerCurrentTime').textContent = '0:00';
  document.getElementById('playerDuration').textContent    = '0:00';
  document.getElementById('playerProgress').value          = 0;
  syncReviewPlayer();
  updateSongSheetPlayback?.();
  persistWorkspace();
}

function cardPlay(btn) {
  const id     = +btn.dataset.id;
  const title  = btn.dataset.title;
  const artist = btn.dataset.artist;
  playAudio(id, title, artist);
}

function detailPlay(btn) {
  const id     = +btn.dataset.id;
  const title  = btn.dataset.title;
  const artist = btn.dataset.artist;
  playAudio(id, title, artist);
}

function releasePlay(btn) {
  const id     = +btn.dataset.id;
  const title  = btn.dataset.title;
  const artist = btn.dataset.artist;
  playAudio(id, title, artist);
}

function libraryPlayableSongs() {
  return (S.songs || []).filter(song => song && song.audio_file_present);
}

function playRandomLibrarySong() {
  const songs = libraryPlayableSongs();
  if (!songs.length) return;
  const alternatives = songs.filter(song => song.id !== playerSongId);
  const song = (alternatives.length ? alternatives : songs)[Math.floor(Math.random() * (alternatives.length || songs.length))];
  playAudio(song.id, song.title, song.assigned_artist || 'Unassigned', song);
}

function playNextLibrarySong() {
  const songs = libraryPlayableSongs();
  if (!songs.length) return;
  const currentIndex = songs.findIndex(song => song.id === playerSongId);
  const song = songs[(currentIndex + 1 + songs.length) % songs.length];
  if (song) playAudio(song.id, song.title, song.assigned_artist || 'Unassigned', song);
}

function togglePlayPause() {
  if (audioEl.paused) {
    configurePlayerLoudness(playerLoudnessSong || knownSongById(playerSongId), true);
    audioEl.play().catch(() => {});
  } else {
    audioEl.pause();
  }
}

function stopPlayer() {
  audioEl.pause();
  audioEl.removeAttribute('src');
  audioEl.load();
  playerSongId = null;
  playerBar.classList.remove('visible');
  document.body.classList.remove('player-active');
  refreshPlayButtonStates();
  syncReviewPlayer();
  persistWorkspace();
}

async function releasePlayerForFileMutation(songIds) {
  const ids = Array.isArray(songIds) ? songIds : [songIds];
  if (playerSongId === null) return;
  const playing = knownSongById(playerSongId);
  const pathKey = song => (song?.audio_file_path || '').replace(/\\/g, '/').toLowerCase();
  const sharedFile = pathKey(playing) && ids.some(id => pathKey(knownSongById(id)) === pathKey(playing));
  if (!ids.includes(playerSongId) && !sharedFile) return;
  // Reset src, then allow the WebView's cancelled request to release its stream.
  await new Promise(resolve => {
    let timer;
    const released = () => { clearTimeout(timer); audioEl.removeEventListener('emptied', released); resolve(); };
    audioEl.addEventListener('emptied', released, { once: true });
    timer = setTimeout(released, 300);
    stopPlayer();
  });
}

function openFileLocation(songId) {
  fetch('/api/songs/' + songId + '/open_location', { method: 'POST' })
    .catch(() => {});
}

function openCurrentFolder() {
  if (playerSongId != null) openFileLocation(playerSongId);
}

function refreshPlayButtonStates() {
  const playing = !audioEl.paused;
  // Iris buttons carry SVG icons; legacy ones still use text glyphs.
  const setIcon = (btn, active) => {
    if (btn.classList.contains('i-play')) btn.innerHTML = active ? SVG_PAUSE_ICON : SVG_PLAY_ICON;
    else btn.textContent = active ? '⏸' : '▶';
    btn.classList.toggle('playing', active);
  };
  document.querySelectorAll('.card-play-btn, .lib-play, .release-play-btn').forEach(btn => setIcon(btn, +btn.dataset.id === playerSongId && playing));
  document.querySelectorAll('[data-review-list-play]').forEach(btn => setIcon(btn, +btn.dataset.reviewListPlay === playerSongId && playing));
  document.getElementById('playerPlayPause').innerHTML = playing ? SVG_PAUSE_ICON : SVG_PLAY_ICON;
  // Now-playing card indicator
  document.querySelectorAll('.i-lib-row').forEach(card => {
    const isThis = +card.dataset.id === playerSongId;
    card.classList.toggle('now-playing', isThis && playerSongId != null);
    card.classList.toggle('paused', isThis && !playing);
  });
  document.querySelectorAll('[data-song-surface-id]').forEach(surface => {
    const isThis = +surface.dataset.songSurfaceId === playerSongId;
    surface.classList.toggle('now-playing-surface', isThis && playerSongId != null);
    surface.classList.toggle('now-playing-paused', isThis && !playing);
  });
  syncReviewPlayer();
}

audioEl.addEventListener('play', () => { document.body.classList.add('is-audio-playing'); refreshPlayButtonStates(); updateSongSheetPlayback?.(); persistWorkspace(); });
audioEl.addEventListener('pause', () => { document.body.classList.remove('is-audio-playing'); refreshPlayButtonStates(); updateSongSheetPlayback?.(); persistWorkspace(); });
audioEl.addEventListener('ended', () => {
  document.body.classList.remove('is-audio-playing');
  document.getElementById('playerProgress').value = 0;
  refreshPlayButtonStates();
  // Review Queue is deliberate: a song ending never moves to another song.
  // Library browsing retains its existing continuous-play behavior.
  if (!document.body.classList.contains('review-open') && playerSongId != null && S.songs && S.songs.length > 1) {
    const idx = S.songs.findIndex(s => s.id === playerSongId);
    if (idx !== -1 && idx < S.songs.length - 1) {
      const next = S.songs[idx + 1];
      if (next.audio_file_present) {
        playAudio(next.id, next.title, next.assigned_artist || 'Unassigned');
      }
    }
  }
});

audioEl.addEventListener('timeupdate', () => {
  const dur = audioEl.duration;
  const cur = audioEl.currentTime;
  document.getElementById('playerCurrentTime').textContent = formatTime(cur);
  if (dur) document.getElementById('playerProgress').value = (cur / dur) * 100;
  syncReviewPlayer();
  updateSongSheetPlayback?.();
  if (Date.now() - lastWorkspaceProgressSave > 2500) {
    lastWorkspaceProgressSave = Date.now();
    persistWorkspace();
  }
});

audioEl.addEventListener('loadedmetadata', () => {
  document.getElementById('playerDuration').textContent = formatTime(audioEl.duration);
  syncReviewPlayer();
  updateSongSheetPlayback?.();
});

document.getElementById('playerProgress').addEventListener('input', function () {
  if (audioEl.duration) audioEl.currentTime = (this.value / 100) * audioEl.duration;
});

/* ── Volume ── */
function updateVolumeIcon(v) {
  const icon = document.getElementById('playerVolumeIcon');
  if (icon) icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"></path>${v === 0 ? '<path d="M17 9l5 6M22 9l-5 6"></path>' : v < 0.5 ? '<path d="M16.5 9.5a3.5 3.5 0 0 1 0 5"></path>' : '<path d="M16.5 9.5a3.5 3.5 0 0 1 0 5"></path><path d="M19 7a7 7 0 0 1 0 10"></path>'}</svg>`;
}

let muteMemory = 0.5;
function toggleMute() {
  if (audioEl.volume > 0) {
    muteMemory = audioEl.volume;
    audioEl.volume = 0;
    document.getElementById('playerVolume').value = 0;
  } else {
    audioEl.volume = muteMemory;
    document.getElementById('playerVolume').value = muteMemory;
  }
  localStorage.setItem('playerVolume', String(audioEl.volume));
  updateVolumeIcon(audioEl.volume);
  syncReviewPlayer();
}

(function initVolume() {
  const saved = parseFloat(localStorage.getItem('playerVolume') ?? '0.5');
  audioEl.volume = saved;
  document.getElementById('playerVolume').value = saved;
  updateVolumeIcon(saved);
})();

document.getElementById('playerVolume').addEventListener('input', function () {
  audioEl.volume = +this.value;
  localStorage.setItem('playerVolume', this.value);
  updateVolumeIcon(+this.value);
  syncReviewPlayer();
});
