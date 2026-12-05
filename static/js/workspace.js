/* ─────────────────────────────────────────────────────
   Restore workspace (never autoplay)
───────────────────────────────────────────────────── */
function restoreLibraryFilters(saved = {}) {
  const validSorts = new Set(['title', 'title_desc', 'version', 'favorites', 'added_newest', 'added_oldest']);
  const validReview = new Set(['all', 'unreviewed', 'active', 'hold']);
  const validArtists = new Set(['Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral', 'Unassigned']);
  const validStates = new Set(['archived', 'metadata', 'unreviewed', 'active', 'hold']);
  const validVersions = new Set(['v3', 'v3.5', 'v4', 'v4.5', 'v4.5+', 'v5', 'v5.5', 'v6', 'v6 wild', 'unclassified', 'unknown']);
  S.artist = typeof saved.artist === 'string' ? saved.artist : 'all';
  S.artists = Array.isArray(saved.artists) ? saved.artists.filter(artist => validArtists.has(artist)) : [];
  S.versions = Array.isArray(saved.versions) ? saved.versions.filter(version => validVersions.has(version)) : [];
  S.states = Array.isArray(saved.states) ? saved.states.filter(state => validStates.has(state)) : [];
  S.search = typeof saved.search === 'string' ? saved.search : '';
  S.sort = validSorts.has(saved.sort) ? saved.sort : 'title';
  S.addedRecent = ['7', '30'].includes(saved.addedRecent) ? saved.addedRecent : '';
  S.favOnly = !!saved.favOnly;
  S.missingOnly = !!saved.missingOnly;
  S.metadataOnly = !!saved.metadataOnly;
  S.standoutOnly = !!saved.standoutOnly;
  S.keepOnly = !!saved.keepOnly;
  S.archive = saved.archive === 'archived' ? 'archived' : 'active';
  S.folder = ['all_songs', 'archive', 'copyright', 'review_queue', 'needs_review'].includes(saved.folder)
    ? saved.folder : (S.archive === 'archived' ? 'archive' : 'all_songs');
  S.review = validReview.has(saved.review) ? saved.review : 'all';
  S.legacy = '';
  if (validArtists.has(S.artist) && !S.artists.length) S.artists = [S.artist];
  S.artist = 'all';
  if (S.metadataOnly && !S.states.includes('metadata')) S.states.push('metadata');
  if (S.review !== 'all' && !S.states.includes(S.review)) S.states.push(S.review);
  if (S.states.length) { S.folder = ''; S.review = 'all'; S.metadataOnly = false; }
  S.archiveSelectionMode = false;
  S.archiveSelection.clear();
  syncLibrarySearchInputs();
  document.querySelectorAll('.sort-pill').forEach(button => button.classList.toggle('active', button.dataset.sort === S.sort));
  document.getElementById('favOnly').checked = S.favOnly;
  document.getElementById('favLabel').classList.toggle('on', S.favOnly);
  document.getElementById('missingInfoOnly').checked = S.missingOnly;
  document.getElementById('missingInfoLabel').classList.toggle('on', S.missingOnly);
  document.getElementById('standoutOnly').checked = S.standoutOnly;
  document.getElementById('reviewStatusFilter').value = S.review;
  syncLibraryMultiFilters();
  syncLibraryReviewFilterState();
}

function syncLibraryNavState() {
  if (typeof irisNavigationActive === 'function') {
    if (document.getElementById('clipsPanel')) return irisNavigationActive(CLIPS.view === 'videos' ? 'videosModeBtn' : 'clipsModeBtn');
    if (document.getElementById('studioPanel')) return irisNavigationActive('clipsModeBtn');
    if (document.body.classList.contains('review-open')) return irisNavigationActive('libraryModeBtn');
    if (document.getElementById('appRoot').classList.contains('release-mode')) return irisNavigationActive('releaseModeBtn');
  }
  document.querySelectorAll('.artist-btn').forEach(button => button.classList.remove('active'));
  if (typeof irisNavigationActive === 'function') irisNavigationActive('libraryModeBtn');
  document.getElementById('metadataReviewBtn')?.classList.remove('active');
  if (S.archive === 'archived') {
    document.getElementById('archiveViewBtn')?.classList.add('active');
    return;
  }
  if (S.metadataOnly) {
    document.getElementById('metadataReviewBtn')?.classList.add('active');
    return;
  }
  document.getElementById('archiveViewBtn')?.classList.remove('active');
  const matching = [...document.querySelectorAll('.artist-btn')].find(button =>
    button.dataset.artist === S.artist && (button.dataset.legacy === 'only' ? 'only' : '') === S.legacy
  );
  (matching || document.getElementById('libraryModeBtn')).classList.add('active');
}

function isEligibleForCurrentLibrary(song) {
  if (!song) return false;
  if (S.archive === 'archived') return !!song.is_archived;
  if (S.archive !== 'all' && (song.is_archived || !song.audio_file_present)) return false;
  if (S.folder === 'all_songs' && libraryIsCopyright(song)) return false;
  if (S.artist !== 'all' && song.assigned_artist !== S.artist) return false;
  if (S.review !== 'all' && (song.review_status || 'unreviewed') !== S.review) return false;
  if (S.standoutOnly && !song.is_standout) return false;
  if (S.keepOnly && song.is_standout) return false;
  if (S.favOnly && !song.is_favorite) return false;
  if (S.missingOnly && !song.missing_info) return false;
  if (S.legacy === 'no' && song.is_legacy) return false;
  if (S.legacy === 'only' && !song.is_legacy) return false;
  return !S.search || (song.title || '').toLowerCase().includes(S.search.toLowerCase());
}

async function restoreLibrarySelection(songId) {
  if (!Number.isInteger(songId)) return;
  try {
    const song = await loadDetail(songId);
    if (isEligibleForCurrentLibrary(song)) {
      await selectSong(songId);
      return;
    }
  } catch (_) {
    // Use the first eligible result below if the saved item was removed.
  }
  if (S.songs[0]) await selectSong(S.songs[0].id);
}

function restorePausedPlayer(song, savedTime) {
  if (!song?.audio_file_present) return false;
  playerSongId = song.id;
  audioEl.pause();
  configurePlayerLoudness(song);
  document.getElementById('playerTitle').textContent = song.title || 'Untitled';
  document.getElementById('playerArtist').textContent = song.assigned_artist || 'Unassigned';
  setPlayerAccent(song.assigned_artist || 'Unassigned');
  playerBar.classList.add('visible');
  document.body.classList.add('player-active');
  const restoreTime = () => {
    const time = Math.max(0, Number(savedTime) || 0);
    audioEl.currentTime = Math.min(time, Number.isFinite(audioEl.duration) ? audioEl.duration : time);
    refreshPlayButtonStates();
  };
  audioEl.addEventListener('loadedmetadata', restoreTime, { once: true });
  audioEl.addEventListener('error', () => {
    if (playerSongId === song.id) stopPlayer();
  }, { once: true });
  audioEl.src = '/api/audio/' + song.id;
  audioEl.load();
  refreshPlayButtonStates();
  return true;
}

// Show every release state on launch so upcoming songs remain visible.
async function openReleasesOnLaunch() {
  setReleaseTimelineView('All');
  await setMode('release');
}

// The Library opens on sorting when there is work to do; otherwise show the
// full library. The Release Tracker remains the app's launch view.
async function openLibraryWorkspace() {
  // Close the foreground workspace before opening a queue behind it. Studio's
  // close handler retains its unsaved-change prompt and may cancel navigation.
  if (document.getElementById('studioPanel')) {
    closeStudio();
    if (document.getElementById('studioPanel')) return;
  }
  if (document.getElementById('clipsPanel')) closeClips();
  if (document.body.classList.contains('review-open')) {
    if (typeof irisNavigationActive === 'function') irisNavigationActive('libraryModeBtn');
    return;
  }
  try {
    const result = await api('/api/review_queue?' + new URLSearchParams({ artist: 'all', scope: 'unreviewed', limit: '1' }));
    if (Number(result.total) > 0) {
      const preferredSongId = Q.scope === 'unreviewed' ? Q.songs[0]?.id : null;
      Q.scope = 'unreviewed';
      const scopeSelect = document.getElementById('reviewQueueScope');
      const artistSelect = document.getElementById('reviewQueueArtist');
      if (scopeSelect) scopeSelect.value = Q.scope;
      if (artistSelect) artistSelect.value = Q.artist;
      await openReviewQueue({ preferredSongId });
      return;
    }
  } catch (error) {
    console.warn('Could not check the review queue before opening the Library:', error);
  }
  await setMode('library');
}

async function restoreWorkspace() {
  const saved = readWorkspace();
  restoringWorkspace = true;
  try {
    if (!saved) {
      await loadStats();
      await openReleasesOnLaunch();
      return;
    }
    restoreLibraryFilters(saved.library || {});
    const reviewSaved = saved.review || {};
    Q.artist = typeof reviewSaved.artist === 'string' ? reviewSaved.artist : 'all';
    Q.scope = normalizeReviewScope(reviewSaved.scope);
    Q.view = reviewSaved.view === 'list' ? 'list' : 'lyrics';
    const reviewArtistSelect = document.getElementById('reviewQueueArtist');
    if (reviewArtistSelect) reviewArtistSelect.value = Q.artist;
    const scopeSelect = document.getElementById('reviewQueueScope');
    if (scopeSelect) scopeSelect.value = Q.scope;
    const releaseSaved = saved.release || {};
    Object.assign(R, {
      search: typeof releaseSaved.search === 'string' ? releaseSaved.search : '',
      artist: typeof releaseSaved.artist === 'string' ? releaseSaved.artist : 'all',
      status: typeof releaseSaved.status === 'string' ? releaseSaved.status : 'Scheduled',
      explicit: typeof releaseSaved.explicit === 'string' ? releaseSaved.explicit : 'All',
      sort: typeof releaseSaved.sort === 'string' ? releaseSaved.sort : 'releaseDate',
      direction: releaseSaved.direction === 'desc' ? 'desc' : 'asc',
      group: typeof releaseSaved.group === 'string' ? releaseSaved.group : 'none',
      quickFilter: typeof releaseSaved.quickFilter === 'string' ? releaseSaved.quickFilter : 'all',
      listScope:releaseSaved.listScope==='all'?'all':'month',
      listCollapsed:!!releaseSaved.listCollapsed,
      selectedReleaseId:Number.isInteger(releaseSaved.selectedReleaseId)?releaseSaved.selectedReleaseId:null,
      calMonth:dateFromYmd(releaseSaved.calendarMonth),
      plannedOrder: ['random','manual'].includes(releaseSaved.plannedOrder) ? releaseSaved.plannedOrder : 'az',
      plannedRandomIds: Array.isArray(releaseSaved.plannedRandomIds) ? releaseSaved.plannedRandomIds.filter(id => Number.isInteger(id) && id > 0) : [],
      plannedManualIds: Array.isArray(releaseSaved.plannedManualIds) ? releaseSaved.plannedManualIds.filter(id => Number.isInteger(id) && id > 0) : [],
    });
    document.getElementById('releaseSearch').value = R.search;
    await loadStats();
    await openReleasesOnLaunch();
  } catch (error) {
    console.error('Could not restore workspace:', error);
    await setMode('library');
  } finally {
    restoringWorkspace = false;
    persistWorkspace();
  }
}

window.addEventListener('beforeunload', persistWorkspace);
