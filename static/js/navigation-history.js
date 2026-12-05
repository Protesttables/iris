/* Browser history stores navigation only. Going back never repeats a save. */
const IRIS_HISTORY = { ready:false, depth:0, applying:false, index:0, last:null, max:0, correcting:false, pending:null };

function irisNavigationSnapshot() {
  const base = {
    mode: document.getElementById('appRoot').classList.contains('release-mode') ? 'release' : 'library',
    release: { status:R.status, search:R.search, artist:R.artist,
      listScope:R.listScope, listCollapsed:R.listCollapsed,
      selectedReleaseId:R.selectedReleaseId,
      calendarMonth:R.calMonth?ymdFromDate(R.calMonth):null },
    library: Object.fromEntries(['artist','artists','versions','states','search','sort','addedRecent','favOnly',
      'missingOnly','metadataOnly','standoutOnly','keepOnly','archive','folder','review','legacy']
      .map(key => [key, S[key]])),
  };
  let page = { mode:base.mode };
  if (document.body.classList.contains('review-open')) {
    page = { mode:'review', artist:Q.artist, scope:Q.scope, view:Q.view, songId:Q.songs[0]?.id || null };
  } else if (base.mode === 'library') {
    page = { mode:'library', songId:S.selectedId, editing:!!document.getElementById('ef-title') };
  }
  if (document.getElementById('clipsPanel')) {
    page = { mode:'clips', view:CLIPS.view, search:CLIPS.search, artist:CLIPS.artist,
      songId:CLIPS.songId, id:CLIPS.id, videoId:CLIPS.videoId, day:CLIPS.sel?.day || null,
      month:CLIPS.month?.toISOString() || null };
  }
  if (document.getElementById('studioPanel')) {
    page = { mode:'studio', songId:STUDIO.song?.id || null, projectId:STUDIO.id, tab:STUDIO.tab };
  }
  if (document.body.classList.contains('health-mode')) page = {mode:'health'};
  return JSON.parse(JSON.stringify({
    base, page,
    songId:document.getElementById('songSheet') ? SONG_SHEET.song?.id : null,
    schedule:document.getElementById('scheduleSheet') ? { songId:SCH.song?.id || null, date:SCH.presetDate } : null,
  }));
}

function irisRecordNavigation() {
  if (restoringWorkspace || IRIS_HISTORY.depth || IRIS_HISTORY.applying) return;
  const route = irisNavigationSnapshot(), key = JSON.stringify(route);
  if (key === IRIS_HISTORY.last) return;
  if (!IRIS_HISTORY.ready) {
    history.replaceState({ irisRoute:route, irisIndex:0 }, '');
    IRIS_HISTORY.ready = true;
  } else {
    history.pushState({ irisRoute:route, irisIndex:++IRIS_HISTORY.index }, '');
    IRIS_HISTORY.max = IRIS_HISTORY.index;
  }
  IRIS_HISTORY.last = key;
}

function irisNavigateHistory(direction) {
  if (!IRIS_HISTORY.ready || IRIS_HISTORY.applying || IRIS_HISTORY.correcting || IRIS_HISTORY.depth) return;
  irisRecordNavigation();
  if (IRIS_HISTORY.index + direction < 0 || IRIS_HISTORY.index + direction > IRIS_HISTORY.max) return;
  history.go(direction);
}

function irisMetadataHasChanges() {
  return [...document.querySelectorAll('#detailInner input, #detailInner textarea, #detailInner select')].some(field => {
    if (field.tagName === 'SELECT') return field.value !== [...field.options].find(option => option.defaultSelected)?.value;
    return field.value !== field.defaultValue;
  });
}

async function irisRestoreNavigationRoute(route) {
  if (SCH.saving || SONG_SHEET.lyricsSaving) return false;
  if (document.getElementById('ef-title') && irisMetadataHasChanges()
      && !confirm('Leave without saving your song info changes?')) return false;
  if (document.getElementById('songSheet') && !closeSongSheet()) return false;
  if (document.getElementById('studioPanel')) {
    closeStudio();
    if (document.getElementById('studioPanel')) return false;
  }
  if (document.getElementById('clipsPanel')) closeClips();
  if (document.getElementById('scheduleSheet')) closeScheduleSheet();
  const {base, page} = route;
  setReleaseTimelineView(base.release.status);
  R.search = base.release.search;
  R.artist=base.release.artist || 'all';
  R.listScope=base.release.listScope==='all'?'all':'month';
  R.listCollapsed=!!base.release.listCollapsed;
  R.selectedReleaseId=base.release.selectedReleaseId || null;
  R.calMonth=dateFromYmd(base.release.calendarMonth);
  document.getElementById('releaseSearch').value = R.search;
  await setMode(base.mode);
  if (base.mode === 'library') {
    restoreLibraryFilters(base.library);
    await loadSongs(1, false);
  }
  if (page.mode === 'library' && page.songId != null) {
    await selectSong(page.songId);
    if (page.editing) await enterEditMode(page.songId);
  }
  if (page.mode === 'review') {
    Object.assign(Q, {artist:page.artist, scope:page.scope, view:page.view});
    document.getElementById('reviewQueueArtist').value = Q.artist;
    document.getElementById('reviewQueueScope').value = Q.scope;
    await openReviewQueue({preferredSongId:page.songId});
  }
  if (page.mode === 'health') await openLibraryHealth();
  if (page.mode === 'clips') {
    await openClips();
    Object.assign(CLIPS, {view:page.view, search:page.search, artist:page.artist, songId:page.songId,
      month:page.month ? new Date(page.month) : null});
    clipsRender();
    if (page.id != null && clipById(page.id)) clipsOpenDetail(page.id, page.videoId, page.day);
  }
  if (page.mode === 'studio') {
    const project = page.projectId == null ? null : (await api('/api/studio/projects')).projects.find(item => item.id === page.projectId);
    await openStudio(page.songId, project);
    if (STUDIO.song && page.tab) studioSetTab(page.tab);
  }
  if (route.songId != null) await openSongSheet(route.songId);
  if (route.schedule) await openScheduleSheet(route.schedule);
  persistWorkspace();
  return true;
}

window.addEventListener('popstate', async event => {
  if (IRIS_HISTORY.correcting) { IRIS_HISTORY.correcting = false; return; }
  const state = event.state;
  if (!state?.irisRoute || !Number.isInteger(state.irisIndex)) return;
  IRIS_HISTORY.pending = state;
  if (IRIS_HISTORY.applying) return;
  IRIS_HISTORY.applying = true;
  try {
    while (IRIS_HISTORY.pending) {
      const next = IRIS_HISTORY.pending;
      IRIS_HISTORY.pending = null;
      let restored = false;
      try {
        restored = await irisRestoreNavigationRoute(next.irisRoute);
      } catch (error) {
        showAppToast('Could not open that screen: ' + error.message);
      }
      // A second native Back/Forward request can arrive during a fetch.
      if (IRIS_HISTORY.pending) continue;
      if (restored) {
        IRIS_HISTORY.index = next.irisIndex;
        IRIS_HISTORY.last = JSON.stringify(irisNavigationSnapshot());
        history.replaceState({irisRoute:irisNavigationSnapshot(), irisIndex:IRIS_HISTORY.index}, '');
      } else if (IRIS_HISTORY.index !== next.irisIndex) {
        IRIS_HISTORY.correcting = true;
        history.go(IRIS_HISTORY.index - next.irisIndex);
      }
    }
  } finally {
    IRIS_HISTORY.applying = false;
  }
});

window.addEventListener('keydown', event => {
  // Planned tiles already use Alt + arrows for keyboard reordering.
  if (event.altKey && event.target.matches('[onkeydown*="releaseTileOrderKeydown"]')) return;
  const direction = event.key === 'BrowserBack' || (event.altKey && event.key === 'ArrowLeft') ? -1
    : event.key === 'BrowserForward' || (event.altKey && event.key === 'ArrowRight') ? 1 : 0;
  if (!direction) return;
  event.preventDefault();
  event.stopPropagation();
  irisNavigateHistory(direction);
}, true);

// Coalesce nested navigation calls into one visit, including asynchronous loads.
for (const name of ['restoreWorkspace','setMode','openLibraryWorkspace','setLibraryTab','loadSongs',
  'selectSong','closeDetail','enterEditMode','editReleaseSongInfo','openSongSheet','closeSongSheet',
  'openScheduleSheet','closeScheduleSheet','setReleaseTimelineView','openReviewQueue','closeReviewQueue',
  'selectReviewQueueSong','setReviewQueueView','setReviewQueueArtist','revisitReviewSong',
  'openLibraryHealth','closeLibraryHealth','openClips','closeClips','clipsSetView','clipsSelectSong',
  'clipsOpenDetail','clipsCloseDetail','openStudio','closeStudio',
  'releaseWorkspaceArtist','releaseWorkspaceScope','releaseWorkspaceMonth','releaseWorkspaceToggle','releaseWorkspaceSelect']) {
  const original = window[name];
  window[name] = function (...args) {
    if (!IRIS_HISTORY.depth && IRIS_HISTORY.ready) irisRecordNavigation();
    IRIS_HISTORY.depth++;
    const finish = () => { IRIS_HISTORY.depth--; irisRecordNavigation(); };
    try {
      const result = original.apply(this, args);
      if (result?.then) return result.then(value => { finish(); return value; }, error => { finish(); throw error; });
      finish();
      return result;
    } catch (error) {
      finish();
      throw error;
    }
  };
}
