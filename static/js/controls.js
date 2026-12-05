/* ─────────────────────────────────────────────────────
   Controls / events
───────────────────────────────────────────────────── */
let searchTimer;
const LIBRARY_SEARCH_HISTORY_KEY = 'songDesk.librarySearchHistory';
const MAX_LIBRARY_SEARCH_HISTORY = 30;
let librarySearchHistory = [];
let librarySearchHistoryIndex = -1;
const searchInput = document.getElementById('searchInput');
const searchClearBtn = document.getElementById('searchClearBtn');
const headerSearchInput = document.getElementById('headerSearchInput');
const headerSearchClearBtn = document.getElementById('headerSearchClearBtn');
const librarySearchInputs = [searchInput, headerSearchInput].filter(Boolean);
const librarySearchClearButtons = [searchClearBtn, headerSearchClearBtn].filter(Boolean);

try {
  const savedSearchHistory = JSON.parse(localStorage.getItem(LIBRARY_SEARCH_HISTORY_KEY) || '[]');
  if (Array.isArray(savedSearchHistory)) {
    librarySearchHistory = savedSearchHistory.filter(term => typeof term === 'string' && term.trim()).slice(-MAX_LIBRARY_SEARCH_HISTORY);
  }
} catch (error) {
  console.warn('Could not restore library search history:', error);
}

function syncSearchClearButton() {
  const hasSearch = Boolean(S.search.trim());
  librarySearchClearButtons.forEach(btn => btn.classList.toggle('visible', hasSearch));
}

function syncLibrarySearchInputs(sourceInput = null) {
  librarySearchInputs.forEach(input => {
    if (input !== sourceInput && input.value !== S.search) {
      input.value = S.search;
    }
  });
  syncSearchClearButton();
}

function runLibrarySearch(value, sourceInput = null) {
  clearTimeout(searchTimer);
  S.search = value.trim();
  syncLibrarySearchInputs(sourceInput);
  searchTimer = setTimeout(() => {
    recordLibrarySearch(S.search);
    loadSongs(1, false);
  }, 280);
}

function recordLibrarySearch(value) {
  const term = String(value || '').trim();
  if (!term) {
    librarySearchHistoryIndex = librarySearchHistory.length;
    return;
  }
  librarySearchHistory = librarySearchHistory.filter(existing => existing !== term);
  librarySearchHistory.push(term);
  if (librarySearchHistory.length > MAX_LIBRARY_SEARCH_HISTORY) {
    librarySearchHistory = librarySearchHistory.slice(-MAX_LIBRARY_SEARCH_HISTORY);
  }
  librarySearchHistoryIndex = librarySearchHistory.length - 1;
  try {
    localStorage.setItem(LIBRARY_SEARCH_HISTORY_KEY, JSON.stringify(librarySearchHistory));
  } catch (error) {
    console.warn('Could not save library search history:', error);
  }
}

function applyLibrarySearchHistory(index) {
  clearTimeout(searchTimer);
  librarySearchHistoryIndex = Math.max(-1, Math.min(index, librarySearchHistory.length));
  S.search = librarySearchHistoryIndex >= 0 && librarySearchHistoryIndex < librarySearchHistory.length
    ? librarySearchHistory[librarySearchHistoryIndex]
    : '';
  syncLibrarySearchInputs();
  loadSongs(1, false);
  persistWorkspace();
}

function cycleLibrarySearch(direction) {
  if (!librarySearchHistory.length && !S.search) return;
  let currentIndex = librarySearchHistoryIndex;
  const currentTerm = String(S.search || '').trim();
  if (currentIndex < 0 || currentIndex >= librarySearchHistory.length || librarySearchHistory[currentIndex] !== currentTerm) {
    currentIndex = currentTerm ? librarySearchHistory.indexOf(currentTerm) : librarySearchHistory.length;
    if (currentIndex < 0) currentIndex = librarySearchHistory.length;
  }
  const nextIndex = direction < 0
    ? Math.max(0, currentIndex - 1)
    : Math.min(librarySearchHistory.length, currentIndex + 1);
  if (nextIndex !== currentIndex || currentTerm !== (nextIndex < librarySearchHistory.length ? librarySearchHistory[nextIndex] : '')) {
    applyLibrarySearchHistory(nextIndex);
  }
}

function librarySearchModeActive() {
  const appRoot = document.getElementById('appRoot');
  return !document.body.classList.contains('review-open')
    && !appRoot?.classList.contains('release-mode')
    && !document.body.classList.contains('health-mode');
}

function handleLibraryMouseNavigation(event) {
  if (![3, 4].includes(event.button)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.type === 'mousedown' && typeof irisNavigateHistory === 'function') {
    irisNavigateHistory(event.button === 3 ? -1 : 1);
  }
}

window.addEventListener('mousedown', handleLibraryMouseNavigation, true);
window.addEventListener('mouseup', handleLibraryMouseNavigation, true);
window.addEventListener('auxclick', handleLibraryMouseNavigation, true);

librarySearchInputs.forEach(input => {
  input.addEventListener('input', e => runLibrarySearch(e.target.value, e.target));
});

librarySearchClearButtons.forEach(btn => btn.addEventListener('click', () => {
  clearTimeout(searchTimer);
  S.search = '';
  syncLibrarySearchInputs();
  (btn === headerSearchClearBtn ? headerSearchInput : searchInput).focus();
  loadSongs(1, false);
}));
syncLibrarySearchInputs();

const ARTIST_FILTER_LABELS = {
  'Stillwater Pace': 'SP', 'Amias Voss': 'AV', 'Protest V': 'PV',
  'Neutral': 'Neutral', 'Unassigned': 'Unassigned',
};

function syncLibraryMultiFilters() {
  document.querySelectorAll('[data-library-state]').forEach(input => {
    input.checked = S.states.includes(input.value);
  });
  document.querySelectorAll('[data-library-artist]').forEach(input => {
    input.checked = S.artists.includes(input.value);
  });
  document.querySelectorAll('[data-library-version]').forEach(input => {
    input.checked = S.versions.includes(input.value);
  });
  const stateLabel = document.getElementById('libraryStateFilterLabel');
  const artistLabel = document.getElementById('libraryArtistFilterLabel');
  const versionLabel = document.getElementById('libraryVersionFilterLabel');
  const stateMenu = document.getElementById('libraryStateFilter');
  const artistMenu = document.getElementById('libraryArtistFilter');
  const versionMenu = document.getElementById('libraryVersionFilter');
  const summary = (label, values) => values.length > 2 ? `${values.length} ${label.toLowerCase()}` : values.length ? `${label}: ${values.join(' + ')}` : label;
  const stateNames = {archived:'Archive', metadata:'Needs metadata', unreviewed:'Unreviewed', active:'Keep', hold:'Needs review'};
  const folderNames = {archive:'Archive files', review_queue:'Review Queue files', needs_review:'Needs Review files'};
  if (stateLabel) stateLabel.textContent = S.states.length ? summary('Status', S.states.map(value => stateNames[value])) : (folderNames[S.folder] || 'Status');
  if (artistLabel) artistLabel.textContent = summary('Artists', S.artists.map(artist => ARTIST_FILTER_LABELS[artist] || artist));
  if (versionLabel) versionLabel.textContent = summary('Versions', S.versions);
  document.getElementById('librarySort').value = S.sort;
  document.getElementById('favOnly').checked = S.favOnly;
  document.getElementById('favLabel').classList.toggle('on', S.favOnly);
  const moreMenu = document.querySelector('.library-options');
  const moreCount = [S.missingOnly, S.standoutOnly].filter(Boolean).length;
  moreMenu.querySelector('summary').textContent = moreCount ? `More (${moreCount})` : 'More';
  moreMenu.classList.toggle('has-selection', moreCount > 0);
  stateMenu?.classList.toggle('has-selection', S.states.length > 0);
  artistMenu?.classList.toggle('has-selection', S.artists.length > 0);
  versionMenu?.classList.toggle('has-selection', S.versions.length > 0);
}

function clearLibraryMultiFilters() {
  S.artists = [];
  S.states = [];
  S.versions = [];
  syncLibraryMultiFilters();
}

// Reuse existing controls and handlers in one Library toolbar.
const libraryToolbar = document.getElementById('libraryToolbar');
libraryToolbar.prepend(document.querySelector('.library-header-actions'));
libraryToolbar.insertBefore(document.getElementById('favLabel'), document.querySelector('.library-sort-label'));
const libraryOptions = document.querySelector('.library-options');
libraryOptions.classList.add('library-multi-filter');
libraryOptions.querySelector('summary').textContent = 'More';
const optionsMenu = document.createElement('div');
optionsMenu.className = 'library-multi-filter-menu';
while (libraryOptions.children.length > 1) optionsMenu.append(libraryOptions.children[1]);
libraryOptions.append(optionsMenu);
libraryToolbar.append(libraryOptions);
document.getElementById('librarySort').addEventListener('change', event => {
  S.sort = event.target.value;
  loadSongs(1, false);
});
document.getElementById('clearLibraryFilters').addEventListener('click', () => {
  Object.assign(S, {artists:[], versions:[], states:[], artist:'all', search:'', folder:'all_songs', archive:'active', review:'all', legacy:'', addedRecent:'', favOnly:false, missingOnly:false, metadataOnly:false, standoutOnly:false, keepOnly:false});
  for (const id of ['missingInfoOnly','standoutOnly']) document.getElementById(id).checked = false;
  for (const id of ['missingInfoLabel','standoutLabel']) document.getElementById(id).classList.remove('on');
  document.getElementById('reviewStatusFilter').value = 'all';
  syncLibrarySearchInputs();
  syncLibraryNavState();
  loadSongs(1, false);
});

document.querySelectorAll('[data-library-state]').forEach(input => input.addEventListener('change', () => {
  S.states = [...document.querySelectorAll('[data-library-state]:checked')].map(item => item.value);
  S.archive = 'active';
  S.review = 'all';
  S.metadataOnly = false;
  S.folder = S.states.length ? '' : 'all_songs';
  S.legacy = '';
  document.getElementById('reviewStatusFilter').value = 'all';
  syncLibraryMultiFilters();
  syncLibraryNavState();
  loadSongs(1, false);
}));

document.querySelectorAll('.library-multi-filter').forEach(menu => menu.addEventListener('toggle', () => {
  if (!menu.open) return;
  document.querySelectorAll('.library-multi-filter').forEach(other => {
    if (other !== menu) other.open = false;
  });
}));

document.addEventListener('click', event => {
  if (event.target.closest('.library-multi-filter')) return;
  document.querySelectorAll('.library-multi-filter[open]').forEach(menu => {
    menu.open = false;
  });
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  document.querySelectorAll('.library-multi-filter[open]').forEach(menu => {
    menu.open = false;
    menu.querySelector('summary').focus();
  });
});

document.querySelectorAll('[data-library-artist]').forEach(input => input.addEventListener('change', () => {
  S.artists = [...document.querySelectorAll('[data-library-artist]:checked')].map(item => item.value);
  S.artist = 'all';
  S.legacy = '';
  syncLibraryMultiFilters();
  syncLibraryNavState();
  loadSongs(1, false);
}));

document.querySelectorAll('[data-library-version]').forEach(input => input.addEventListener('change', () => {
  S.versions = [...document.querySelectorAll('[data-library-version]:checked')].map(item => item.value);
  S.legacy = '';
  syncLibraryMultiFilters();
  loadSongs(1, false);
}));

document.querySelectorAll('[data-clear-library-filter]').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.clearLibraryFilter === 'state') {
    S.states = [];
    S.folder = 'all_songs';
    S.legacy = '';
  } else if (button.dataset.clearLibraryFilter === 'artist') {
    S.artists = [];
  } else {
    S.versions = [];
  }
  syncLibraryMultiFilters();
  syncLibraryNavState();
  loadSongs(1, false);
}));

document.querySelectorAll('.artist-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (!btn.dataset.artist) return;
    if (btn.id === 'libraryModeBtn') {
      openLibraryWorkspace();
      return;
    }
    if (btn.id !== 'libraryModeBtn' && document.getElementById('appRoot').classList.contains('release-mode')) {
      document.getElementById('appRoot').classList.remove('release-mode');
      document.getElementById('releaseModeBtn').classList.remove('active');
    }
    if (btn.id === 'libraryModeBtn' && (document.body.classList.contains('review-open') || document.getElementById('appRoot').classList.contains('release-mode'))) {
      setMode('library');
      syncLibraryNavState();
      return;
    }
    closeLibraryHealth();
    closeReviewQueue();
    clearLibraryMultiFilters();
    S.archive = 'active';
    S.folder = 'all_songs';
    S.review = 'all';
    S.metadataOnly = false;
    S.standoutOnly = false;
    S.keepOnly = false;
    document.getElementById('reviewStatusFilter').value = 'all';
    document.getElementById('standoutOnly').checked = false;
    S.archiveSelectionMode = false;
    S.archiveSelection.clear();
    document.querySelectorAll('.artist-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    S.artist = btn.dataset.artist;
    S.legacy = btn.dataset.legacy === 'only' ? 'only' : '';
    if (S.artist !== 'all' && S.legacy !== 'only') {
      S.folder = '';
      S.archive = 'active';
      S.search = '';
      S.favOnly = S.missingOnly = S.trackerOnly = S.noLyrics = false;
      syncLibrarySearchInputs();
    }
    loadSongs(1, false);
  });
});

document.getElementById('archiveViewBtn')?.addEventListener('click', () => {
  if (document.getElementById('appRoot').classList.contains('release-mode')) {
    setMode('library');
  }
  closeLibraryHealth();
  closeReviewQueue();
  S.archive = 'archived';
  S.folder = 'archive';
  S.review = 'all';
  S.metadataOnly = false;
  S.standoutOnly = false;
  S.keepOnly = false;
  document.getElementById('reviewStatusFilter').value = 'all';
  document.getElementById('standoutOnly').checked = false;
  S.archiveSelectionMode = false;
  S.archiveSelection.clear();
  S.artist = 'all';
  S.legacy = '';
  document.querySelectorAll('.artist-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('archiveViewBtn')?.classList.add('active');
  loadSongs(1, false);
});

function syncLibraryReviewFilterState() {
  const active = S.archive === 'archived' ? 'archive'
    : S.standoutOnly ? 'top-tier'
    : S.keepOnly ? 'keep'
    : S.review === 'hold' ? 'needs-review'
    : '';
  document.querySelectorAll('[data-library-review-filter]').forEach(button => {
    button.classList.toggle('active', button.dataset.libraryReviewFilter === active);
  });
}

function setLibraryReviewFilter(filter) {
  if (document.getElementById('appRoot').classList.contains('release-mode')) setMode('library');
  closeLibraryHealth();
  closeReviewQueue();
  S.archiveSelectionMode = false;
  S.archiveSelection.clear();
  S.keepOnly = false;
  if (filter === 'archive') {
    S.archive = 'archived';
    S.folder = 'archive';
    S.review = 'all';
    S.standoutOnly = false;
    S.legacy = '';
    S.artist = 'all';
  } else {
    S.archive = 'active';
    S.folder = 'all_songs';
    S.legacy = 'no';
    if (filter === 'top-tier') {
      S.review = 'active';
      S.standoutOnly = true;
    } else if (filter === 'keep') {
      S.review = 'active';
      S.standoutOnly = false;
      S.keepOnly = true;
    } else if (filter === 'needs-review') {
      S.review = 'hold';
      S.standoutOnly = false;
    } else {
      S.review = 'all';
      S.standoutOnly = false;
    }
  }
  document.getElementById('reviewStatusFilter').value = S.review;
  document.getElementById('standoutOnly').checked = S.standoutOnly;
  document.getElementById('archiveViewBtn')?.classList.toggle('active', S.archive === 'archived');
  syncLibraryReviewFilterState();
  syncLibraryNavState();
  loadSongs(1, false);
}

document.querySelectorAll('[data-library-review-filter]').forEach(button => {
  button.addEventListener('click', () => setLibraryReviewFilter(button.dataset.libraryReviewFilter));
});

document.getElementById('reviewQueueBtn').addEventListener('click', () => openLibraryWorkspace());
document.getElementById('metadataReviewBtn')?.addEventListener('click', () => {
  closeLibraryHealth();
  closeReviewQueue();
  document.getElementById('appRoot').classList.remove('release-mode');
  document.getElementById('libraryPanel').style.display = 'flex';
  S.artist = 'all';
  S.search = '';
  S.archive = 'active';
  S.folder = 'all_songs';
  S.review = 'all';
  S.legacy = 'no';
  S.favOnly = false;
  S.missingOnly = false;
  S.metadataOnly = true;
  S.standoutOnly = false;
  S.keepOnly = false;
  document.getElementById('reviewStatusFilter').value = 'all';
  document.getElementById('standoutOnly').checked = false;
  document.getElementById('archiveViewBtn')?.classList.remove('active');
  syncLibrarySearchInputs();
  syncLibraryNavState();
  loadSongs(1, false);
});
function setReviewQueueScope(scope) {
  Q.scope = normalizeReviewScope(String(scope || 'unreviewed'));
  Q.browserSearch = '';
  Q.listSearch = '';
  const search = document.getElementById('reviewQueueBrowserSearch');
  if (search) search.value = '';
  syncReviewUndoAction();
  // Persist before the request finishes so reopening Iris returns to
  // the queue the listener deliberately selected.
  persistWorkspace();
  loadReviewQueue();
}
function openReviewStatsCategory(scope) {
  Q.scope = normalizeReviewScope(scope);
  Q.browserSearch = '';
  Q.listSearch = '';
  const artistSelect = document.getElementById('reviewQueueArtist');
  if (artistSelect) artistSelect.value = Q.artist || 'all';
  openReviewQueue();
}

document.querySelectorAll('.sort-pill').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sort-pill').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    S.sort = btn.dataset.sort;
    loadSongs(1, false);
  });
});

document.getElementById('favOnly').addEventListener('change', e => {
  S.favOnly = e.target.checked;
  document.getElementById('favLabel').classList.toggle('on', S.favOnly);
  loadSongs(1, false);
});

document.getElementById('missingInfoOnly').addEventListener('change', e => {
  S.missingOnly = e.target.checked;
  document.getElementById('missingInfoLabel').classList.toggle('on', S.missingOnly);
  loadSongs(1, false);
});


document.getElementById('reviewStatusFilter').addEventListener('change', e => {
  S.review = e.target.value;
  S.keepOnly = false;
  syncLibraryReviewFilterState();
  loadSongs(1, false);
});

document.getElementById('standoutOnly').addEventListener('change', e => {
  S.standoutOnly = e.target.checked;
  S.keepOnly = false;
  syncLibraryReviewFilterState();
  loadSongs(1, false);
});

document.getElementById('detailClose').addEventListener('click', closeDetail);
document.getElementById('addSongBtn').addEventListener('click', showAddForm);
document.getElementById('archiveSelectToggle').addEventListener('click', toggleArchiveSelectionMode);
document.getElementById('archiveBulkAction').addEventListener('click', submitArchiveSelection);

/* ─────────────────────────────────────────────────────
   Drag-to-resize detail panel
───────────────────────────────────────────────────── */
(function () {
  const handle     = document.getElementById('resizeHandle');
  const panel      = document.getElementById('detailPanel');
  const inner      = document.getElementById('detailInner');
  const DEFAULT_W  = 520;
  const MIN_W      = 300;
  const MAX_FRAC   = 0.72;  // max 72% of window width

  let dragging     = false;
  let startX       = 0;
  let startWidth   = DEFAULT_W;
  // Persist width across open/close
  let savedWidth   = DEFAULT_W;

  function applyWidth(w) {
    panel.style.width    = w + 'px';
    panel.style.minWidth = w + 'px';
    inner.style.width    = w + 'px';
    savedWidth = w;
  }

  handle.addEventListener('mousedown', e => {
    if (!document.getElementById('appRoot').classList.contains('detail-open')) return;
    dragging   = true;
    startX     = e.clientX;
    startWidth = panel.getBoundingClientRect().width || savedWidth;
    panel.classList.add('is-resizing');
    document.body.style.cursor     = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const delta    = startX - e.clientX;          // drag left → bigger
    const maxWidth = Math.floor(window.innerWidth * MAX_FRAC);
    const newW     = Math.min(Math.max(startWidth + delta, MIN_W), maxWidth);
    applyWidth(newW);
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove('is-resizing');
    document.body.style.cursor     = '';
    document.body.style.userSelect = '';
  });

  // Re-apply saved width whenever the panel opens
  const origOpenDetail = window.openDetail;
  window.openDetail = function () {
    origOpenDetail();
    // slight delay so the CSS class is applied first
    requestAnimationFrame(() => {
      if (savedWidth !== DEFAULT_W) applyWidth(savedWidth);
    });
  };

  // Double-click handle → reset to default width
  handle.addEventListener('dblclick', () => {
    savedWidth = DEFAULT_W;
    applyWidth(DEFAULT_W);
  });
})();

document.addEventListener('click', e => {
  if (!e.target.closest('.artist-badge-wrap')) {
    const dd = document.getElementById('artistDD');
    if (dd) dd.classList.remove('open');
  }
});

/* ─────────────────────────────────────────────────────
   Click-to-copy
───────────────────────────────────────────────────── */
let _copyCache = { title: '', style: '', lyrics: '' };

// Every lyrics copy in Iris goes out DistroKid-ready: no section labels or sound directions.
function distroKidLyrics(raw) {
  return toDistroKidsLyrics(stripKnownContamination(raw || ''));
}

function copyText(key, event) {
  const raw = _copyCache[key] || '';
  const text = key === 'lyrics' ? distroKidLyrics(raw) : raw;
  if (!text) return;
  copyToClipboard(text, event);
}

function formatSongInfo(song) {
  const title = (song?.title || '').trim();
  const style = cleanStyle(song?.style_description || song?.style || '').trim();
  const lyrics = distroKidLyrics(song?.lyrics).trim();
  return [
    `Title:\n${title || 'Untitled'}`,
    `Style:\n${style || 'No style saved.'}`,
    `Lyrics:\n${lyrics || 'No lyrics saved.'}`,
  ].join('\n\n');
}

function copySongInfo(event) {
  const source = document.body.classList.contains('review-open') ? Q.songs[0] : _copyCache;
  if (!source) return;
  copyToClipboard(formatSongInfo(source), event);
}

function copyToClipboard(text, event) {
  navigator.clipboard.writeText(text).then(() => {
    showCopyToast(event);
  }).catch(() => {
    // Fallback for browsers that block clipboard without HTTPS
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showCopyToast(event);
  });
}

function copyReviewField(field, event) {
  const song = Q.songs[0];
  if (!song) return;
  const text = field === 'lyrics' ? distroKidLyrics(song.lyrics) : cleanStyle(song.style_description);
  if (text) copyToClipboard(text, event);
}

function lyricsCopyButton(action, enabled) {
  return `<button type="button" class="i-lyrics-copy" aria-label="Copy lyrics" title="Copy lyrics" ${enabled ? '' : 'disabled'} onclick="event.stopPropagation();${action}(event)"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg></button>`;
}

function copyReviewLyrics(event) {
  copyReviewField('lyrics', event);
}

function showCopyToast(event) {
  const toast = document.createElement('div');
  toast.className = 'copy-toast';
  toast.textContent = 'Copied ✓';
  // Position near the click point
  toast.style.left = (event.clientX - 30) + 'px';
  toast.style.top  = (event.clientY - 36) + 'px';
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 1200);
}

function showAppToast(message) {
  document.querySelectorAll('.app-toast').forEach(toast => toast.remove());
  const toast = document.createElement('div');
  toast.className = 'app-toast';
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('leaving'), 1800);
  setTimeout(() => toast.remove(), 2200);
}
