/* ─────────────────────────────────────────────────────
   Config
───────────────────────────────────────────────────── */
const ARTIST_CONFIG = {
  'Stillwater Pace': { dot: 'dot-sp', bg: 'bg-sp', pill: 'pill-sp', cntId: 'cnt-sp', accent: '#5bc4f5' },
  'Amias Voss':       { dot: 'dot-av', bg: 'bg-av', pill: 'pill-av', cntId: 'cnt-av', accent: '#b898f8' },
  'Protest V':       { dot: 'dot-pv', bg: 'bg-pv', pill: 'pill-pv', cntId: 'cnt-pv', accent: '#f5607a' },
  'Neutral':         { dot: 'dot-nt', bg: 'bg-nt', pill: 'pill-nt', cntId: 'cnt-nt', accent: '#e8a945' },
  'Unassigned':      { dot: 'dot-un', bg: 'bg-un', pill: 'pill-un', cntId: 'cnt-un', accent: '#686870' },
};
const ALL_ARTISTS = ['Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral', 'Unassigned'];
const REVIEW_CORE_ARTISTS = new Set(['Stillwater Pace', 'Amias Voss', 'Protest V']);
const REVIEW_ASSIGNABLE_ARTISTS = ['Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral'];
const RENAMABLE_ARTISTS = new Set(REVIEW_ASSIGNABLE_ARTISTS);
const STARTUP_MIN_MS = 500;
const startupStartedAt = performance.now();
let startupHidden = false;

function ac(name) { return ARTIST_CONFIG[name] || ARTIST_CONFIG['Unassigned']; }

function reviewArtistKey(name) {
  return REVIEW_CORE_ARTISTS.has(name) ? name : 'Neutral';
}

function reviewArtistLabel(name) {
  if (REVIEW_CORE_ARTISTS.has(name) || name === 'Neutral') return name || 'Neutral';
  return name && name !== 'Unassigned' ? `Neutral · other (${name})` : 'Neutral · other';
}

function hideStartupScreen() {
  if (startupHidden) return;
  startupHidden = true;
  try { fetch('/api/app/boot-mark', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: `data ready, ${Math.round(performance.now())}ms after page load` }) }).catch(() => {}); } catch (error) { /* timing only */ }
  const elapsed = performance.now() - startupStartedAt;
  const delay = Math.max(0, STARTUP_MIN_MS - elapsed);
  setTimeout(() => {
    const screen = document.getElementById('startupScreen');
    if (!screen) return;
    screen.classList.add('is-hidden');
    setTimeout(() => screen.remove(), 760);
  }, delay);
}

// The lyric reader owns mouse-wheel gestures. This handles both modern
// deltaY events and the wheelDelta value emitted by some Windows webviews.
function scrollReviewLyrics(event, lyrics) {
  if (!lyrics || event.ctrlKey) return true;
  const maxScroll = lyrics.scrollHeight - lyrics.clientHeight;
  if (maxScroll <= 0) return false;
  const rawDelta = event.deltaY || -(event.wheelDelta || 0);
  const unit = event.deltaMode === 1 ? 18
    : event.deltaMode === 2 ? lyrics.clientHeight
    : 1;
  lyrics.scrollTop = Math.max(0, Math.min(maxScroll, lyrics.scrollTop + rawDelta * unit));
  event.preventDefault();
  event.stopPropagation();
  return false;
}

function missingFields(song) {
  const fields = [];
  if (!song.title || !song.title.trim()) fields.push('title');
  if (!cleanStyle(song.style_description)) fields.push('style');
  if (!song.lyrics || !song.lyrics.trim()) fields.push('lyrics');
  if (!song.version || !song.version.trim() || song.version === 'Unknown') fields.push('version');
  if (!knownSourceAccount(song.source_account)) fields.push('account made on');
  if (!song.assigned_artist || song.assigned_artist === 'Unassigned' || !ALL_ARTISTS.includes(song.assigned_artist)) fields.push('artist assignment');
  return fields;
}

function verClass(v) {
  const version = String(v || '').trim().toLowerCase();
  if (version.startsWith('v6')) return version.includes('wild') ? 'ver-v6-wild' : 'ver-v6';
  if (version.startsWith('v5.5')) return 'ver-v55';
  if (version.startsWith('v5')) return 'ver-v5';
  if (version.startsWith('v4.5')) return 'ver-trans';
  return 'ver-risk';
}

function versionRiskLabel(v) {
  const verClassName = verClass(v);
  return {
    'ver-risk': 'Older model — inspect for artifacts',
    'ver-trans': 'Transition-era model',
    'ver-v5': 'Earlier current-generation model',
    'ver-v55': 'Recent model',
    'ver-v6': 'Current model',
    'ver-v6-wild': 'Current experimental variant',
  }[verClassName];
}

/* ─────────────────────────────────────────────────────
   State
───────────────────────────────────────────────────── */
const S = {
  artist:      'all',
  artists:     [],
  versions:    [],
  search:      '',
  sort:        'title',
  addedRecent: '',
  favOnly:     false,
  missingOnly: false,
  metadataOnly: false,
  standoutOnly: false,
  keepOnly: false,
  archive:     'active',
  folder:      'all_songs',
  review:      'all',
  states:      [],
  trackerOnly: false,
  noLyrics:    false,
  archiveSelectionMode: false,
  archiveSelection: new Set(),
  legacy:      '',
  page:        1,
  total:       0,
  songs:       [],
  selectedId:  null,
  loading:     false,
};

const Q = {
  artist: 'all',
  scope: 'unreviewed',
  view: 'lyrics',
  browserSearch: '',
  listSearch: '',
  queueTilePage: 0,
  songs: [],
  total: 0,
  loading: false,
  undo: null,
};
const ACTIVE_REVIEW_SCOPES = new Set(['unreviewed', 'metadata', 'needs_review', 'keeps', 'top_tier', 'archived']);
let latestReviewStats = {};

const WORKSPACE_STORAGE_KEY = 'suno-song-desk-workspace-v1';
let restoringWorkspace = false;
let lastWorkspaceProgressSave = 0;

function readWorkspace() {
  try {
    const saved = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY) || 'null');
    return saved && saved.version === 1 ? saved : null;
  } catch (_) {
    return null;
  }
}

function persistWorkspace() {
  if (restoringWorkspace) return;
  try {
    const mode = document.body.classList.contains('review-open') ? 'review'
      : document.getElementById('appRoot').classList.contains('release-mode') ? 'release' : 'library';
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({
      version: 1,
      mode,
      library: {
        artist: S.artist, artists: S.artists, versions: S.versions, states: S.states, search: S.search, sort: S.sort, addedRecent: S.addedRecent, favOnly: S.favOnly,
        missingOnly: S.missingOnly, metadataOnly: S.metadataOnly, standoutOnly: S.standoutOnly, keepOnly: S.keepOnly,
        archive: S.archive, folder: S.folder, review: S.review, legacy: S.legacy,
      },
      review: { artist: Q.artist, scope: Q.scope, view: Q.view, songId: Q.songs[0]?.id || null },
      release: {
        search: R.search, artist: R.artist, status: R.status, explicit: R.explicit,
        sort: R.sort, direction: R.direction, group: R.group, quickFilter: R.quickFilter,
        plannedOrder: R.plannedOrder, plannedRandomIds: R.plannedRandomIds,
        plannedManualIds: R.plannedManualIds,
        listScope:R.listScope, listCollapsed:R.listCollapsed,
        selectedReleaseId:R.selectedReleaseId,
        calendarMonth:R.calMonth?ymdFromDate(R.calMonth):null,
      },
      selectedSongId: S.selectedId,
      player: playerSongId == null ? null : {
        songId: playerSongId,
        time: Number.isFinite(audioEl.currentTime) ? Math.max(0, audioEl.currentTime) : 0,
      },
    }));
  } catch (_) {
    // Storage is an optional convenience; Iris remains fully usable without it.
  }
}
