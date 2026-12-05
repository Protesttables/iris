/* ─────────────────────────────────────────────────────
   Release Tracker: state, mode switching, date helpers
───────────────────────────────────────────────────── */
const RELEASE_ARTISTS = ['Stillwater Pace', 'Amias Voss', 'Protest V', 'Neutral', 'Unassigned'];
const RELEASE_SLOT_ORDER = ['Stillwater Pace', 'Protest V', 'Amias Voss', 'Neutral'];
const R = {
  search: '',
  artist: 'all',          // kept for saved-workspace compatibility
  status: 'All',          // tab: All | Released (Out) | Scheduled | Unscheduled (Planned)
  explicit: 'All',
  sort: 'releaseDate',
  direction: 'desc',
  group: 'none',
  quickFilter: 'all',
  board: null,            // /api/releases/board payload
  baseSongs: [],          // every tracked song
  songs: [],              // tracked songs in the current tab (after search)
  calMonth: null,         // Date: first day of the rail calendar's month
  calSelected: null,      // date picked in the rail; independent of release dates
  listScope: 'month',
  listCollapsed: false,
  selectedReleaseId:null,
  showAllOut: false,
  plannedOrder: 'az',
  plannedRandomIds: [],
  plannedManualIds: [],
  readyOpen: {},          // artist -> show the full Ready to release list
};

function setMode(mode) {
  if(typeof releaseWorkspaceCloseMenu==='function')releaseWorkspaceCloseMenu();
  if (document.getElementById('studioPanel')) { closeStudio(); if (document.getElementById('studioPanel')) return; }
  if (document.getElementById('clipsPanel')) closeClips();
  const isRelease = mode === 'release';
  closeLibraryHealth();
  closeReviewQueue();
  if (isRelease) {
    document.getElementById('libraryPanel').style.display = '';
  }
  document.getElementById('appRoot').classList.toggle('release-mode', isRelease);
  document.getElementById('libraryModeBtn').classList.toggle('active', !isRelease);
  document.getElementById('releaseModeBtn').classList.toggle('active', isRelease);
  if (typeof irisNavigationActive === 'function') irisNavigationActive(isRelease ? 'releaseModeBtn' : 'libraryModeBtn');
  closeDetail();
  if (isRelease) {
    return loadReleases();
  } else {
    Object.assign(S, { search: '', versions: [], addedRecent: '', favOnly: false, missingOnly: false, trackerOnly: false, noLyrics: false });
    syncLibrarySearchInputs();
    return setLibraryTab('fire');
  }
}

function setReleaseTimelineView(status) {
  R.status = ['All', 'Released', 'Scheduled', 'Unscheduled'].includes(status) ? status : 'All';
  R.direction = R.status === 'Scheduled' ? 'asc' : 'desc';
  document.querySelectorAll('#releaseTabs .release-tab').forEach(button => {
    const on = button.dataset.status === R.status;
    button.classList.toggle('active', on);
    button.setAttribute('aria-selected', String(on));
  });
}

function releaseToday() {
  return R.board?.today || localTodayString();
}

function releaseStatus(releaseDate, uploaded = 0) {
  if (!releaseDate || Number(uploaded) !== 1) return 'Unscheduled';
  return releaseDate <= releaseToday() ? 'Released' : 'Scheduled';
}

function localTodayString() {
  const today = new Date();
  return [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, '0'),
    String(today.getDate()).padStart(2, '0'),
  ].join('-');
}

function dateFromYmd(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const parts = value.split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function ymdFromDate(value) {
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, '0'),
    String(value.getDate()).padStart(2, '0'),
  ].join('-');
}

function formatReleaseDate(value) {
  const d = dateFromYmd(value);
  if (!d) return 'No date';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(d);
}

// "Fri, Oct 2"
function formatDropDate(value) {
  const d = dateFromYmd(value);
  if (!d) return 'No date';
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(d);
}

function daysFromToday(value) {
  const d = dateFromYmd(value), t = dateFromYmd(releaseToday());
  if (!d || !t) return null;
  return Math.round((d - t) / 86400000);
}

function relativeDays(value) {
  const n = daysFromToday(value);
  if (n == null) return '';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

function isFriday(value) {
  const d = dateFromYmd(value);
  return Boolean(d && d.getDay() === 5);
}

function openReleaseCalendar() {
  if (document.getElementById('releaseCalendarPopup')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'releaseCalendarPopup';
  dialog.className = 'release-calendar-popup';
  dialog.setAttribute('aria-labelledby', 'releaseCalendarTitle');
  const month = R.calMonth || dateFromYmd(releaseToday()) || new Date();
  dialog.dataset.month = ymdFromDate(new Date(month.getFullYear(),month.getMonth(),1));
  dialog.innerHTML = `<header><div><h2 id="releaseCalendarTitle">Release calendar</h2><p>Song releases · all release states</p></div><button type="button" class="i-btn-ghost" aria-label="Close release calendar" onclick="closeReleaseCalendar()">×</button></header>
    <nav aria-label="Release calendar months"><button type="button" class="i-btn-ghost" aria-label="Previous month" onclick="moveReleaseCalendar(-1)">‹</button><h3 id="releaseCalendarMonth" aria-live="polite"></h3><button type="button" class="i-btn-ghost" aria-label="Next month" onclick="moveReleaseCalendar(1)">›</button><button type="button" class="i-btn-ghost" onclick="moveReleaseCalendar(0)">Today</button></nav>
    <div class="release-calendar-scroll"><div id="releaseCalendarGrid" class="release-calendar-grid" aria-labelledby="releaseCalendarMonth"></div></div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener('click', event => { if (event.target === dialog) closeReleaseCalendar(); });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeReleaseCalendar(); });
  renderReleaseCalendar();
  dialog.showModal();
}
function closeReleaseCalendar() {
  const dialog = document.getElementById('releaseCalendarPopup');
  if (!dialog) return;
  dialog.close(); dialog.remove();
  document.getElementById('releaseCalendarBtn')?.focus({preventScroll:true});
}
function moveReleaseCalendar(offset) {
  const dialog = document.getElementById('releaseCalendarPopup'); if (!dialog) return;
  const date = dateFromYmd(offset === 0 ? releaseToday() : dialog.dataset.month);
  dialog.dataset.month = ymdFromDate(new Date(date.getFullYear(), date.getMonth() + offset, 1));
  renderReleaseCalendar();
}
function renderReleaseCalendar() {
  const dialog = document.getElementById('releaseCalendarPopup'); if (!dialog) return;
  const month = dateFromYmd(dialog.dataset.month), year = month.getFullYear(), m = month.getMonth();
  const byDay = new Map();
  for (const song of releaseActiveSongs()) {
    if (!song.release_date) continue;
    if (!byDay.has(song.release_date)) byDay.set(song.release_date, []);
    byDay.get(song.release_date).push(song);
  }
  document.getElementById('releaseCalendarMonth').textContent = month.toLocaleDateString('en-US',{month:'long',year:'numeric'});
  let html = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=>`<div class="release-calendar-weekday">${day}</div>`).join('');
  for (let i=0; i<42; i++) {
    const date = new Date(year,m,1-month.getDay()+i), day = ymdFromDate(date);
    const songs = (byDay.get(day) || []).slice().sort((a,b)=>releaseArtistOrder(a)-releaseArtistOrder(b) || (a.title || '').localeCompare(b.title || ''));
    html += `<section class="release-calendar-day ${date.getMonth()!==m?'other':''} ${day===releaseToday()?'today':''} ${date.getDay()===5?'friday':''}" data-date="${day}" aria-label="${esc(formatReleaseDate(day))}"><time datetime="${day}">${date.getDate()}</time>${songs.map(song=>`<div class="release-calendar-song" style="--artist:${artistDot(song.assigned_artist)}"><span>${esc(SCH_ARTIST_SHORT[song.assigned_artist] || song.assigned_artist || 'U')}</span><strong>${esc(song.title)}</strong></div>`).join('')}</section>`;
  }
  document.getElementById('releaseCalendarGrid').innerHTML = html;
}
