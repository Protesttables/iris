/* ─────────────────────────────────────────────────────
   Library (Iris): status tabs, artist chips, quick toggles.
   Drives the same S state and /api/songs as before.
───────────────────────────────────────────────────── */
const LIB_TABS = [
  ['all', 'All'], ['fire', 'Fire'], ['keep', 'Keep'], ['hold', 'Revisit'], ['unreviewed', 'Unreviewed'], ['archived', 'Trash'],
];
const LIB_ARTISTS = [['Stillwater Pace', 'SP'], ['Protest V', 'PV'], ['Amias Voss', 'AV'], ['Neutral', 'Neutral'], ['Unassigned', 'Unassigned']];
const LIB_VERSIONS = ['v6', 'v5.5', 'v5', 'v4.5+', 'v4.5', 'v4', 'v3.5', 'v3', 'unclassified', 'unknown'];

function libraryTab() {
  if (S.folder === 'copyright') return 'copyright';
  if (S.archive === 'archived' || S.folder === 'archive') return 'archived';
  if (S.folder === 'review_queue') return 'unreviewed';
  if (S.folder === 'needs_review') return 'hold';
  if (S.standoutOnly) return 'fire';
  if (S.keepOnly) return 'keep';
  return 'all';
}

function libraryArtistSet() {
  if (S.artists.length) return S.artists;
  return S.artist && S.artist !== 'all' ? [S.artist] : [];
}

function renderLibraryFilters() {
  const el = document.getElementById('libraryFilters');
  if (!el) return;
  const searching = Boolean(S.search);
  const tab = searching ? '' : libraryTab();
  const artists = libraryArtistSet();
  const version = S.versions.length === 1 ? S.versions[0] : '';
  el.innerHTML = `
    <div class="i-lib-tabline">
      <div class="i-lib-tabs" role="tablist" aria-label="Status">
        ${LIB_TABS.map(([key, label]) => `<button type="button" role="tab" aria-selected="${tab === key}" class="${tab === key ? 'on' : ''}" onclick="setLibraryTab('${key}')">${esc(label)}${tab === key && S.total != null ? ` <small>${Number(S.total || 0).toLocaleString()}</small>` : ''}</button>`).join('')}
      </div>
      <button type="button" class="i-lib-copyright-link${tab === 'copyright' ? ' on' : ''}" aria-pressed="${tab === 'copyright'}" onclick="setLibraryTab('copyright')" title="Songs with a rights problem, kept out of everything else">${SVG_LOCK} Copyright${latestReviewStats?.folder_counts?.copyright ? ` · ${latestReviewStats.folder_counts.copyright}` : ''}</button>
    </div>
    ${searching ? `<div class="i-lib-searchnote">Searching this view. <button type="button" class="i-text-btn" onclick="clearLibrarySearch()">Clear search</button></div>` : ''}
    ${tab === 'copyright' ? `<div class="i-note i-lib-copyright-note">Kept out of your library, Review and the Release Tracker. The files live in X:\\…\\Copyright Music, and are excluded from scans.</div>` : ''}
    <div class="i-lib-row2">
      ${LIB_ARTISTS.map(([artist, label]) => {
        const on = artists.includes(artist);
        return `<button type="button" class="i-chip${on ? ' on' : ''}" aria-pressed="${on}" style="--dot:${artistDot(artist)}" onclick="toggleLibraryArtist('${artist}')"><span class="i-dot"></span>${esc(label)}</button>`;
      }).join('')}
      <span class="i-lib-sep" aria-hidden="true"></span>
      <button type="button" class="i-chip i-chip-flag${S.trackerOnly ? ' on' : ''}" aria-pressed="${!!S.trackerOnly}" onclick="toggleLibraryFlag('trackerOnly')">Release Tracker</button>
      <button type="button" class="i-chip i-chip-flag${S.noLyrics ? ' on' : ''}" aria-pressed="${!!S.noLyrics}" onclick="toggleLibraryFlag('noLyrics')">No lyrics</button>
      <span class="i-lib-grow"></span>
      <label class="i-lib-select-field">Version
        <select onchange="setLibraryVersion(this.value)">
          <option value="">Any</option>
          ${LIB_VERSIONS.map(v => `<option value="${v}"${v === version ? ' selected' : ''}>${v === 'unknown' ? 'Unknown' : v === 'unclassified' ? 'Unclassified' : v}</option>`).join('')}
        </select>
      </label>
      <label class="i-lib-select-field">Added
        <select onchange="setLibraryAddedRecent(this.value)">
          <option value=""${!S.addedRecent ? ' selected' : ''}>Any time</option>
          <option value="7"${S.addedRecent === '7' ? ' selected' : ''}>Last 7 days</option>
          <option value="30"${S.addedRecent === '30' ? ' selected' : ''}>Last 30 days</option>
        </select>
      </label>
      <label class="i-lib-select-field">Sort
        <select onchange="setLibrarySort(this.value)">
          <option value="title"${S.sort === 'title' ? ' selected' : ''}>Title A–Z</option>
          <option value="title_desc"${S.sort === 'title_desc' ? ' selected' : ''}>Title Z–A</option>
          <option value="version"${S.sort === 'version' ? ' selected' : ''}>Version</option>
          <option value="added_newest"${S.sort === 'added_newest' ? ' selected' : ''}>Recently added</option>
          <option value="added_oldest"${S.sort === 'added_oldest' ? ' selected' : ''}>Oldest added</option>
        </select>
      </label>
    </div>`;
}

function clearLibrarySearch() {
  const input = document.getElementById('headerSearchInput');
  if (input) input.value = '';
  runLibrarySearch('', input);
}

const LIB_LOCATIONS = {
  review_queue: 'File folder: Review Queue', needs_review: 'File folder: Needs Review', archive: 'in Trash',
  copyright: 'in Copyright Music', no_audio: 'no audio file', other: 'outside the main library',
};

function libraryEnsureMode() {
  if (document.getElementById('appRoot').classList.contains('release-mode')) setMode('library');
  closeLibraryHealth();
  closeReviewQueue();
}

function setLibraryTab(key) {
  libraryEnsureMode();
  S.archiveSelectionMode = false;
  S.archiveSelection.clear();
  Object.assign(S, { states: [], review: 'all', legacy: '', standoutOnly: false, keepOnly: false, metadataOnly: false, archive: 'active', folder: 'all_songs' });
  if (key === 'fire') S.standoutOnly = true;
  else if (key === 'keep') { S.keepOnly = true; S.review = 'active'; }
  else if (key === 'hold') S.folder = 'needs_review';
  else if (key === 'unreviewed') S.folder = 'review_queue';
  else if (key === 'archived') { S.archive = 'archived'; S.folder = 'archive'; }
  else if (key === 'copyright') { S.archive = 'all'; S.folder = 'copyright'; }
  syncLibraryNavState?.();
  return loadSongs(1, false);
}

function toggleLibraryArtist(artist) {
  const set = new Set(libraryArtistSet());
  if (set.has(artist)) set.delete(artist); else set.add(artist);
  S.artists = [...set];
  S.artist = 'all';
  S.legacy = S.archive === 'archived' ? '' : S.legacy;
  document.querySelectorAll('.sidebar .artist-btn:not(.workspace-btn)').forEach(b => b.classList.remove('active'));
  loadSongs(1, false);
}

function toggleLibraryFlag(flag) {
  S[flag] = !S[flag];
  loadSongs(1, false);
}

function setLibraryVersion(value) {
  S.versions = value ? [value] : [];
  S.legacy = '';
  loadSongs(1, false);
}

function setLibrarySort(value) {
  S.sort = value;
  const legacy = document.getElementById('librarySort');
  if (legacy) legacy.value = value;
  loadSongs(1, false);
}

function setLibraryAddedRecent(value) {
  S.addedRecent = ['7', '30'].includes(value) ? value : '';
  loadSongs(1, false);
}

/* ── Song rows ─────────────────────────────────────── */
function libraryIsCopyright(song) {
  const path = String(song?.audio_file_path || '').replace(/\\/g, '/').toLowerCase();
  return path.includes('/copyright music/') || (libraryTab() === 'copyright' && !song?.audio_file_path);
}
function libraryStatus(song) {
  if (libraryIsCopyright(song)) return ['Copyright', 'copyright'];
  if (song.is_archived) return ['Trash', 'archived'];
  if (song.is_standout) return ['Fire', 'fire'];
  const r = song.review_status || 'unreviewed';
  return r === 'active' ? ['Keep', 'keep'] : r === 'hold' ? ['Revisit', 'needs-review'] : ['Unreviewed', 'unreviewed'];
}

function libraryTrackerBadge(song) {
  if (!song.release_tracking_enabled) return '';
  const date = song.release_date;
  if (!date || Number(song.is_uploaded) !== 1) return `<span class="i-lib-trk planned">Planned${date ? ' · ' + esc(formatDropDate(date)) : ''}</span>`;
  return date <= localTodayString()
    ? `<span class="i-lib-trk out">Out ${esc(formatDropDate(date).replace(/^\w+, /, ''))}</span>`
    : `<span class="i-lib-trk sched">${esc(formatDropDate(date))}</span>`;
}

function libraryRowMarkup(s) {
  const [status, cls] = libraryStatus(s);
  const sel = s.id === S.selectedId;
  const picked = S.archiveSelection.has(s.id);
  const version = s.version && s.version !== 'Unknown' ? s.version : '';
  return `<div class="i-lib-row${sel ? ' active' : ''}${picked ? ' picked' : ''}" data-id="${s.id}" data-song-surface-id="${s.id}" tabindex="0" aria-label="${esc(s.title)}" style="--dot:${artistDot(s.assigned_artist)}">
      ${S.archiveSelectionMode ? `<input class="archive-select-box" type="checkbox" ${picked ? 'checked' : ''} aria-label="Select ${esc(s.title)}" onclick="event.stopPropagation();toggleArchiveSelection(${s.id},this.checked)" />` : ''}
      ${coverStaticMarkup(s, 'small', true)}
      <div class="body">
        <span class="t">${esc(s.title)}</span>
        <span class="m"><span class="i-dot"></span>${esc(s.assigned_artist || 'Unassigned')}${version ? ` · ${esc(version)}` : ''}${s.explicit ? ' <span class="i-chip-explicit">EXPLICIT</span>' : ''}${LIB_LOCATIONS[s.location] ? ` <span class="i-lib-where">${esc(LIB_LOCATIONS[s.location])}</span>` : ''}</span>
        ${['added_newest','added_oldest'].includes(S.sort) ? `<span class="i-lib-added">Added: ${s.first_seen_at ? formatIrisRecordedDate(s.first_seen_at) : 'Date unavailable'}</span>` : ''}
      </div>
      <span class="i-lib-status ${cls}">${status}</span>
      <span class="i-lib-trk-slot">${libraryTrackerBadge(s)}</span>
      ${s.audio_file_present || s.location === 'copyright' ? `<button class="i-play lib-play" data-id="${s.id}" data-title="${esc(s.title)}" data-artist="${esc(s.assigned_artist)}" type="button" aria-label="Play ${esc(s.title)}" onclick="event.stopPropagation();cardPlay(this)">${SVG_PLAY}</button>` : '<span class="i-lib-playgap" aria-hidden="true"></span>'}
    </div>`;
}

/* ── Detail panel ──────────────────────────────────── */
function libraryDetailEmpty() {
  return `<div class="i-lib-empty"><div class="i-mark" aria-hidden="true"><span></span></div><p>Pick a song to see its lyrics, style and actions.</p></div>`;
}
