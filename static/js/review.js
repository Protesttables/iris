async function loadReviewQueue({ autoplay = false, preferredSongId = null, revisitPreferred = false } = {}) {
  if (Q.loading) return;
  Q.loading = true;
  const target = document.getElementById('reviewQueueContent');
  if (target) target.innerHTML = '<div class="review-empty">Loading review queue…</div>';
  try {
    const scope = Q.scope || 'unreviewed';
    const query = { artist: Q.artist, scope };
    // A review set is loaded as one stable session so a song you just
    // re-decide cannot jump back to the front while you work through the set.
    // This also powers the Browse songs picker for every review scope.
    query.limit = '2000';
    const [data, undo] = await Promise.all([
      api('/api/review_queue?' + new URLSearchParams(query)),
      api('/api/review/undo'),
    ]);
    Q.songs = data.songs;
    Q.total = data.total;
    Q.queueTilePage = 0;
    Q.undo = undo;
    Q.outsideSetSongId = null;
    Q.revisitingSongId = null;
    let preferredIndex = Q.songs.findIndex(song => song.id === preferredSongId);
    // Undo must open its exact record even outside this filter or loaded page.
    if (preferredSongId != null && preferredIndex < 0) {
      const preferred = await loadDetail(preferredSongId);
      if (preferred?.audio_file_present && !preferred.audio_link_blocked) {
        Q.songs.unshift(preferred);
        Q.outsideSetSongId = preferred.id;
        Q.revisitingSongId = preferred.id;
        preferredIndex = 0;
      }
    }
    if (preferredIndex > 0) {
      Q.songs = Q.songs.slice(preferredIndex).concat(Q.songs.slice(0, preferredIndex));
    }
    if (revisitPreferred && preferredIndex >= 0) Q.revisitingSongId = preferredSongId;
    await rememberReviewDecision(undo).catch(console.error);
    renderReviewQueue();
    if (autoplay && Q.songs[0]) playReviewSong(Q.songs[0]);
    persistWorkspace();
    hideStartupScreen();
  } catch (e) {
    if (target) target.innerHTML = `<div class="review-empty"><h2>Could not load the queue</h2><div>${esc(e.message)}</div></div>`;
  } finally {
    Q.loading = false;
  }
}

function renderReviewQueueBrowser() {
  const list = document.getElementById('reviewQueueBrowserList');
  if (!list) return;
  const query = (Q.browserSearch || '').trim().toLowerCase();
  const songs = Q.songs.filter(song => !query || [song.title, song.assigned_artist, song.version]
    .some(value => String(value || '').toLowerCase().includes(query)));
  if (!songs.length) {
    list.innerHTML = `<div class="review-queue-browser-empty">No songs match this search.</div>`;
    return;
  }
  const currentId = Q.songs[0]?.id;
  list.innerHTML = songs.map(song => {
    const reviewLabel = song.metadata_issues?.length ? '⚠ Metadata attention'
      : song.is_archived ? 'Archived'
      : song.is_standout ? 'Fire'
      : song.review_status === 'active' ? 'Keep'
      : song.review_status === 'hold' ? 'Needs Another Review' : 'Unreviewed';
    return `<button class="review-queue-browser-item${song.id === currentId ? ' current' : ''}" type="button" onclick="selectReviewQueueSong(${song.id})">
      <span class="review-queue-browser-title">${esc(song.title)}${song.is_standout ? ' 🔥' : ''}${song.is_favorite ? ' ★' : ''}</span>
      <span class="review-queue-browser-meta">${esc(song.assigned_artist || 'Neutral')} · ${esc(song.version || 'Unknown')} · ${reviewLabel}${song.explicit ? ' · EXPLICIT' : ''}</span>
    </button>`;
  }).join('');
}

function toggleReviewQueueBrowser(force) {
  const browser = document.getElementById('reviewQueueBrowser');
  const toggle = document.getElementById('reviewQueueBrowserToggle');
  if (!browser || !toggle) return;
  const open = typeof force === 'boolean' ? force : !browser.classList.contains('open');
  browser.classList.toggle('open', open);
  browser.hidden = !open;
  toggle.classList.toggle('active', open);
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    renderReviewQueueBrowser();
    fitReviewQueueBrowser();
    document.getElementById('reviewQueueBrowserSearch')?.focus();
  }
}

function fitReviewQueueBrowser() {
  const browser = document.getElementById('reviewQueueBrowser');
  const reviewMain = browser?.closest('.review-card-main');
  if (!browser || !reviewMain || !browser.classList.contains('open')) return;
  const top = browser.getBoundingClientRect().top;
  const bottom = Math.min(reviewMain.getBoundingClientRect().bottom, window.innerHeight - 12);
  // The decision bar occupies the row below reviewMain. Constraining this
  // popover to the main column keeps its lower rows reachable and lets only
  // the result list scroll.
  browser.style.height = `${Math.max(150, Math.floor(bottom - top - 10))}px`;
}

window.addEventListener('resize', () => requestAnimationFrame(() => {
  fitReviewQueueBrowser();
  fitReviewSongCard();
}));

function filterReviewQueueBrowser(value) {
  Q.browserSearch = value;
  renderReviewQueueBrowser();
}

function selectReviewQueueSong(songId) {
  if (Q.loading || reviewArchivePending || reviewDecisionPending || reviewArtistPending) return;
  if (Q.outsideSetSongId != null && songId !== Q.outsideSetSongId) {
    Q.songs = Q.songs.filter(song => song.id !== Q.outsideSetSongId);
    Q.outsideSetSongId = null;
  }
  const index = Q.songs.findIndex(song => song.id === songId);
  if (index < 0) return;
  if (playerSongId !== null) stopPlayer();
  if (index > 0) Q.songs = Q.songs.slice(index).concat(Q.songs.slice(0, index));
  Q.revisitingSongId = null;
  Q.queueTilePage = 0;
  Q.view = 'lyrics';
  toggleReviewQueueBrowser(false);
  renderReviewQueue();
  persistWorkspace();
}

function setReviewQueueView(view) {
  Q.view = view === 'list' ? 'list' : 'lyrics';
  Q.listSearch = '';
  toggleReviewQueueBrowser(false);
  renderReviewQueue();
  persistWorkspace();
}

function filterReviewQueueList(value) {
  Q.listSearch = value;
  renderReviewQueue();
}

function reviewMoreValue(value, fallback = '—') {
  return value ? esc(value) : fallback;
}

function formatIrisRecordedDate(value) {
  if (!value) return 'Unknown';
  const date = new Date(String(value).replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime()) ? esc(value) : esc(date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }));
}

/* ── Review screen (Iris) ───────────────────────────────────────────── */
const SVG_PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"></path></svg>';
const SVG_PAUSE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2"></rect><rect x="14" y="4.5" width="4" height="15" rx="1.2"></rect></svg>';
const SVG_COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h9"></path></svg>';

function reviewStatsMarkup() {
  const artist = Q.artist || 'all';
  const stats = artist === 'all' ? latestReviewStats : latestReviewStats.review_stats_by_artist?.[artist] || {};
  const today = stats.reviewed_today || {};
  const allTime = stats.reviewed_all_time || {};
  const artistLabel = { 'Stillwater Pace': 'SP', 'Protest V': 'PV', 'Amias Voss': 'AV', Neutral: 'Neutral' }[artist];
  const n = value => Number(value || 0);
  const rows = [
    { key: 'top_tier', label: 'Fire', all: n(allTime.top_tier), day: n(today.top_tier), cls: 'fire', ids: ['reviewAllTimeTopTier', 'reviewTodayTopTier'] },
    { key: 'keeps', label: 'Keep', all: n(allTime.keep), day: n(today.keep), cls: 'keep', ids: ['reviewAllTimeKeep', 'reviewTodayKeep'] },
    { key: 'needs_review', label: 'Needs review', all: n(allTime.maybe), day: n(today.maybe), cls: 'hold', ids: ['reviewAllTimeMaybe', 'reviewTodayMaybe'] },
    { key: 'archived', label: 'Archive', all: n(allTime.archive), day: n(today.archive), cls: 'archive', ids: ['reviewAllTimeArchive', 'reviewTodayArchive'] },
  ];
  const total = Math.max(1, rows.reduce((sum, row) => sum + row.all, 0));
  return `<section class="i-rv-card" id="reviewStatsCard" aria-label="Review totals for ${esc(artist === 'all' ? 'all artists' : artist)}">
      <div class="i-rv-card-head"><h3>All time${artistLabel ? ` · ${esc(artistLabel)}` : ''}</h3><span>Today: <b id="reviewTodayTotal">${n(today.total).toLocaleString()}</b> sorted</span></div>
      ${rows.map(row => `<button class="i-rv-stat ${row.cls}" type="button" onclick="openReviewStatsCategory('${row.key}')" title="Open every ${esc(row.label)} song">
        <span class="top"><span>${esc(row.label)}</span><span><b id="${row.ids[0]}">${row.all.toLocaleString()}</b>${row.day ? ` <small>+<span id="${row.ids[1]}">${row.day}</span> today</small>` : `<span id="${row.ids[1]}" hidden>0</span>`}</span></span>
        <span class="bar"><span style="width:${Math.max(2, Math.round(row.all / total * 100))}%"></span></span>
      </button>`).join('')}
      <span id="reviewAllTimeTotal" hidden>${n(allTime.total)}</span>
    </section>`;
}

function refreshReviewStats() {
  const card = document.getElementById('reviewStatsCard');
  if (card) card.outerHTML = reviewStatsMarkup();
  const progress = document.getElementById('reviewProgressBar');
  if (progress) progress.outerHTML = reviewProgressMarkup();
}

function reviewProgressMarkup() {
  const rp = latestReviewStats.review_progress || {};
  const sorted = Number(rp.reviewed || 0);
  const total = Math.max(1, Number(rp.total || 0));
  const isQueue = ['unreviewed', 'metadata'].includes(Q.scope);
  const left = isQueue ? Number(Q.total || 0) : Number(rp.remaining || 0);
  const pct = Math.min(100, Math.round(sorted / total * 1000) / 10);
  return `<div class="i-rv-progress" id="reviewProgressBar">
      <span class="lbl">Review · ${sorted.toLocaleString()} sorted</span>
      <span class="track" role="progressbar" aria-label="Review progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${sorted}"><span style="width:${pct}%"></span></span>
      <span class="left">${isQueue ? `${left.toLocaleString()} to go` : `${Number(Q.total || 0).toLocaleString()} in this set`}</span>
    </div>`;
}

const REVIEW_SCOPE_DETAILS = {
  unreviewed: { label: 'unreviewed queue song', suffix: 'remaining' },
  metadata: { label: 'queue song needing metadata', suffix: 'in this review set' },
  needs_review: { label: 'playable song needing another review', suffix: 'in this review set' },
  keeps: { label: 'playable keep', suffix: 'in this review set' },
  top_tier: { label: 'playable Fire song', suffix: 'in this review set' },
  archived: { label: 'playable archived song', suffix: 'in this review set' },
};

function reviewScopeDetail(scope = Q.scope) {
  return REVIEW_SCOPE_DETAILS[scope] || REVIEW_SCOPE_DETAILS.unreviewed;
}

function normalizeReviewScope(scope) {
  return ACTIVE_REVIEW_SCOPES.has(scope) ? scope : 'unreviewed';
}

function setReviewQueueArtist(artist) {
  Q.artist = artist;
  Q.browserSearch = '';
  Q.listSearch = '';
  loadReviewQueue();
}

// Review set tabs + artist chips + Lyrics/List switch.
function reviewLayoutMarkup() {
  return `<div class="i-seg" role="group" aria-label="Review layout">
    <button type="button" aria-pressed="${Q.view !== 'list'}" onclick="setReviewQueueView('lyrics')">Lyrics</button>
    <button type="button" aria-pressed="${Q.view === 'list'}" onclick="setReviewQueueView('list')">List</button>
  </div>`;
}

function reviewQueueNavigatorMarkup({ includeLayout = true } = {}) {
  const s = latestReviewStats || {};
  const scopes = [
    ['unreviewed', 'Queue', null],
    ['metadata', 'Missing info', null],
    ['needs_review', 'Needs review', s.hold],
    ['keeps', 'Keep', s.active_catalog],
    ['top_tier', 'Fire', s.standouts],
    ['archived', 'Archive', s.archived],
  ];
  const artists = [['all', 'All'], ['Stillwater Pace', 'SP'], ['Protest V', 'PV'], ['Amias Voss', 'AV'], ['Neutral', 'Neutral']];
  return `<div class="i-rv-nav">
      <details class="i-rv-more-sets"${Q.scope === 'unreviewed' ? '' : ' open'}><summary>Review sets</summary><div class="i-rv-scopes" role="tablist" aria-label="Review set">
        ${scopes.map(([key, label, stat]) => [key, label, Q.scope === key ? Q.total : stat]).map(([key, label, count]) => `<button type="button" role="tab" aria-selected="${Q.scope === key}" class="${Q.scope === key ? 'on' : ''}" onclick="setReviewQueueScope('${key}')">${esc(label)}${count != null ? ` <small>${Number(count || 0).toLocaleString()}</small>` : ''}</button>`).join('')}
      </div></details>
      <div class="i-rv-artists" role="group" aria-label="Filter by artist">
        ${artists.map(([value, label]) => `<button type="button" aria-pressed="${(Q.artist || 'all') === value}" class="${(Q.artist || 'all') === value ? 'on' : ''}" style="--dot:${value === 'all' ? '#F2F0FA' : reviewArtistDot(value)}" onclick="setReviewQueueArtist('${esc(value)}')">${value === 'all' ? '' : '<span class="i-dot"></span>'}${esc(label)}</button>`).join('')}
      </div>
      ${includeLayout ? reviewLayoutMarkup() : ''}
    </div>`;
}

function reviewStatusLabel(song) {
  return song.is_archived ? 'Archived' : song.is_standout ? 'Fire' : song.review_status === 'active' ? 'Keep' : song.review_status === 'hold' ? 'Needs review' : 'Unreviewed';
}

function renderReviewQueueList(target) {
  const query = (Q.listSearch || '').trim().toLowerCase();
  const songs = Q.songs.filter(song => !query || [song.title, song.assigned_artist]
    .some(value => String(value || '').toLowerCase().includes(query)));
  target.innerHTML = `<section class="i-rv-listmode" aria-label="Review list">
      <header class="i-rv-head">
        <div><div class="i-eyebrow">Review</div><h1 class="i-title">Browse this set</h1></div>
        <label class="i-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
          <span class="i-sr">Search this set</span><input type="search" value="${esc(Q.listSearch)}" placeholder="Search title or artist" oninput="filterReviewQueueList(this.value)" /></label>
      </header>
      ${reviewProgressMarkup()}
      ${reviewQueueNavigatorMarkup()}
      <div class="i-rv-rows" role="list">
        ${songs.length ? songs.map(song => {
          const playing = playerSongId === song.id && !audioEl.paused;
          return `<div class="i-rv-row" role="listitem" data-song-surface-id="${song.id}" style="--dot:${reviewArtistDot(song.assigned_artist)}">
            <button class="i-play${playing ? ' playing' : ''}" type="button" data-review-list-play="${song.id}" aria-label="${playing ? 'Pause' : 'Play'} ${esc(song.title)}" onclick="playReviewListSong(${song.id})">${playing ? SVG_PAUSE_ICON : SVG_PLAY_ICON}</button>
            ${coverStaticMarkup(song, 'small', true)}
            <button class="i-rv-row-main" type="button" onclick="selectReviewQueueSong(${song.id})">
              <span class="t">${esc(song.title)}${song.metadata_issues?.length ? ' <span class="i-rv-warn" title="Metadata needs attention">!</span>' : ''}</span>
              <span class="m"><span class="i-dot"></span>${esc(song.assigned_artist || 'Neutral')} · ${esc(song.version || 'Unknown')}</span>
              ${reviewUndoneDecisionMarkup(song)}
            </button>
            <span class="i-rv-status s-${reviewStatusLabel(song).toLowerCase().replace(/\s+/g, '-')}">${esc(reviewStatusLabel(song))}</span>
          </div>`;
        }).join('') : '<div class="i-empty"><p>No songs match this search.</p></div>'}
      </div>
      <div class="i-rv-count">${songs.length.toLocaleString()} of ${Number(Q.total || 0).toLocaleString()}</div>
    </section>`;
  refreshPlayButtonStates();
}

function playReviewListSong(songId) {
  const song = Q.songs.find(item => item.id === songId);
  if (!song) return;
  if (playerSongId === song.id) togglePlayPause();
  else playReviewSong(song);
  renderReviewQueue();
}

function reviewActionMarkup(song) {
  if (Q.revisitingSongId === song.id && song.is_archived) {
    return `<button class="review-action-btn i-rv-act keep" type="button" onclick="restoreReviewCurrent()">Restore song</button>`;
  }
  if (Q.scope === 'needs_review') {
    return `<button class="review-action-btn i-rv-act keep" type="button" onclick="reviewCurrent('active')">Keep</button>
      ${standoutButton(song, 'review')}
      <button class="review-action-btn i-rv-act archive" type="button" onclick="archiveReviewCurrent()">Trash</button>
      <button class="review-action-btn i-rv-act skip" type="button" onclick="skipNeedsReviewCurrent()">Skip</button>`;
  }
  if (Q.revisitingSongId !== song.id && !['unreviewed', 'clean', 'metadata'].includes(Q.scope)) {
    return `<button class="review-action-btn i-rv-act requeue" type="button" title="Clear this decision and put the song first in the Queue" onclick="requeueReviewCurrent()">Return to Queue</button>`;
  }
  return `<button class="review-action-btn i-rv-act archive" type="button" onclick="archiveReviewCurrent()">Trash</button>
    <button class="review-action-btn i-rv-act hold" type="button" onclick="reviewCurrent('hold')">Revisit</button>
    <button class="review-action-btn i-rv-act keep" type="button" onclick="reviewCurrent('active')">Keep</button>
    ${standoutButton(song, 'review')}`;
}

async function rememberReviewDecision(undo) {
  if (!undo?.available || !undo.primary_song_id) return;
  if (Q.recentDecisionActionId === undo.action_id) return;
  const song = await loadDetail(undo.primary_song_id);
  if (!song?.audio_file_present || song.audio_link_blocked) return;
  Q.recentDecisions = [...(Q.recentDecisions || []).filter(item => item.id !== song.id), song].slice(-200);
  Q.recentDecisionActionId = undo.action_id;
}

async function revisitReviewSong(songId) {
  if (Q.loading || reviewArchivePending || reviewDecisionPending || reviewArtistPending) return;
  Q.loading = true;
  try {
    const song = await loadDetail(songId);
    if (!song?.audio_file_present || song.audio_link_blocked) {
      showAppToast('This record no longer has a playable audio link. Refresh the review queue.');
      return;
    }
    if (playerSongId !== null) stopPlayer();
    // Navigation preserves decisions and keeps the pending queue behind it.
    if (Q.outsideSetSongId != null) Q.songs = Q.songs.filter(item => item.id !== Q.outsideSetSongId);
    const index = Q.songs.findIndex(item => item.id === song.id);
    Q.outsideSetSongId = index < 0 ? song.id : null;
    Q.songs = [song, ...Q.songs.filter(item => item.id !== song.id)];
    Q.revisitingSongId = song.id;
    Q.view = 'lyrics';
    renderReviewQueue();
    persistWorkspace();
  } catch (error) {
    showAppToast(error.message);
  } finally {
    Q.loading = false;
  }
}

function reviewNearbyMarkup() {
  const current = Q.songs[0];
  const recent = (Q.recentDecisions || []).filter(song => song.id !== current?.id);
  const recentIds = new Set(recent.map(song => song.id));
  const upcoming = Q.songs.slice(1).filter(song => !recentIds.has(song.id));
  const row = (song, active = false) => `<button type="button" class="i-rv-nearby-song${active ? ' current' : ''}" style="--dot:${reviewArtistDot(reviewArtistKey(song.assigned_artist))}" data-nearby-song-id="${song.id}" ${active ? 'aria-current="true" disabled' : `onclick="revisitReviewSong(${song.id})"`}>
    <strong>${esc(song.title || 'Untitled')}</strong><small>${esc(song.assigned_artist || 'Neutral')} · ${esc(active ? 'Current song' : reviewStatusLabel(song))}</small></button>`;
  return `<nav class="i-rv-nearby" aria-label="Nearby review songs"><h3>Recent decisions</h3>
    <div class="i-rv-nearby-scroll" tabindex="0" role="region" aria-label="Scroll recent and upcoming songs" data-current-song-id="${current?.id ?? ''}">
      <div class="i-rv-nearby-recent">${recent.length ? recent.map(song => row(song)).join('') : '<p>Your decisions will appear here.</p>'}</div>
      ${current ? row(current, true) : ''}<h3>Up next</h3>
      ${upcoming.map(song => row(song)).join('') || '<p>No upcoming songs.</p>'}
    </div></nav>`;
}

function positionReviewNearby(previous) {
  const scroll = document.querySelector('#reviewQueueContent .i-rv-nearby-scroll');
  if (!scroll) return;
  if (previous && previous.songId === scroll.dataset.currentSongId) {
    scroll.scrollTop = previous.top;
    return;
  }
  const current = scroll.querySelector('.current');
  const recent = scroll.querySelectorAll('.i-rv-nearby-recent .i-rv-nearby-song');
  // Leave three recent decisions above the current song and use the rest for Up next.
  const firstVisible = recent[Math.max(0, recent.length - 3)] || current;
  if (firstVisible) scroll.scrollTop = firstVisible.offsetTop;
}

function fitReviewSongCard() {
  const card = document.querySelector('#reviewQueueContent .i-rv-workspace > .i-rv');
  if (!card) return;
  const workspace = card.closest('.i-rv-workspace');
  card.style.removeProperty('--review-card-height');
  if (window.innerWidth <= 1000) {
    workspace.style.removeProperty('--review-card-height');
    return;
  }
  const panel = document.getElementById('reviewPanel');
  const top = card.getBoundingClientRect().top + (panel?.scrollTop || 0);
  workspace.style.setProperty('--review-card-height', `${Math.max(500, window.innerHeight - top)}px`);
}

function reviewQueueTilesMarkup() {
  const pageSize = 4;
  const total = Math.max(0, Q.songs.length - 1);
  const pages = Math.ceil(total / pageSize);
  if (!total) return '';
  Q.queueTilePage = Math.max(0, Math.min(Q.queueTilePage || 0, pages - 1));
  const start = Q.queueTilePage * pageSize;
  const next = Q.songs.slice(1 + start, 1 + start + pageSize);
  const first = start + 2;
  const last = start + next.length + 1;
  return `<section class="i-rv-up-next" aria-label="Coming up"><div class="i-rv-up-head"><span>UP NEXT</span><div class="i-rv-up-controls"><small>${first}–${last} of ${total.toLocaleString()} upcoming</small><button type="button" onclick="setReviewQueueTilePage(-1)" aria-label="Previous page of songs" ${Q.queueTilePage === 0 ? 'disabled' : ''}>‹</button><button type="button" onclick="setReviewQueueTilePage(1)" aria-label="Next page of songs" ${Q.queueTilePage >= pages - 1 ? 'disabled' : ''}>›</button></div></div>
    <div class="i-rv-up-grid">${next.map(item => `<button class="i-rv-up-tile" style="--dot:${reviewArtistDot(reviewArtistKey(item.assigned_artist))}" type="button" onclick="selectReviewQueueSong(${item.id})" aria-label="Review next: ${esc(item.title)}">
      ${coverStaticMarkup(item, 'review-up-next')}<span class="i-rv-up-copy"><strong>${esc(item.title || 'Untitled')}</strong><small>${esc(reviewArtistKey(item.assigned_artist))} · ${esc(item.version || 'Unknown')}</small></span>
    </button>`).join('')}</div></section>`;
}

function setReviewQueueTilePage(delta) {
  const pageSize = 4;
  const pages = Math.ceil(Math.max(0, Q.songs.length - 1) / pageSize);
  Q.queueTilePage = Math.max(0, Math.min(Math.max(0, pages - 1), (Q.queueTilePage || 0) + delta));
  renderReviewQueue();
}

function toggleReviewHelp(event) {
  event?.stopPropagation();
  const popup = document.getElementById('reviewHelpPopup');
  const button = document.getElementById('reviewHelpButton');
  if (!popup || !button) return;
  const open = popup.hidden;
  popup.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}

document.addEventListener('click', event => {
  const popup = document.getElementById('reviewHelpPopup');
  if (!popup || popup.hidden || event.target.closest('#reviewHelpPopup, #reviewHelpButton')) return;
  popup.hidden = true;
  document.getElementById('reviewHelpButton')?.setAttribute('aria-expanded', 'false');
});

function reviewWaveBars() {
  return Array.from({ length: 120 }, (_, i) => `<i style="--wave-h:${12 + Math.round(40 * Math.abs(Math.sin(i / 7)) * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7))))}px;--wave-delay:-${(i % 9) * 90}ms"></i>`).join('');
}

// Read the same cleaned lyrics used by the DistroKid copy action.
function reviewLyricsMarkup(raw) {
  const text = distroKidLyrics(raw || '');
  if (!text.trim()) return '<p class="i-ss-empty">No lyrics saved.</p>';
  return text.split('\n').map(line => line.trim() ? `<div class="ln">${esc(line)}</div>` : '<div class="gap"></div>').join('');
}

// Review owns its softer PV marks; the shared artist palette stays with other workspaces.
function reviewArtistDot(artist) {
  return artist === 'Protest V' ? 'var(--review-pv-artist)' : artistDot(artist);
}

// The listening room follows the saved artist, never a filter or an unconfirmed suggestion.
function applyReviewTheme(song) {
  document.body.dataset.reviewTheme = ({
    'Stillwater Pace': 'sp', 'Protest V': 'pv', 'Amias Voss': 'av',
  })[song?.assigned_artist] || 'neutral';
}

function renderReviewQueue() {
  const target = document.getElementById('reviewQueueContent');
  if (!target) return;
  const oldScroll = target.querySelector('.i-rv-nearby-scroll');
  const nearbyPosition = oldScroll ? { songId: oldScroll.dataset.currentSongId, top: oldScroll.scrollTop } : null;
  const reviewScope = reviewScopeDetail();
  applyReviewTheme(Q.songs[0]);
  const styleOpen = target.querySelector('.i-rv-style-panel')?.open || false;
  if (Q.view === 'list') {
    renderReviewQueueList(target, reviewScope);
    return;
  }
  const song = Q.songs[0];
  if (!song) {
    target.innerHTML = `<div class="i-rv-wrap">${reviewProgressMarkup()}${reviewQueueNavigatorMarkup()}${reviewStatsMarkup()}
      <div class="i-empty"><h2>Nothing left here</h2><p>There are no ${esc(reviewScope.label)}s in this set.</p>
      <button class="i-btn-ghost" type="button" onclick="setReviewQueueScope('needs_review')">Open Needs review</button>${reviewUndoMarkup()}</div>${reviewNearbyMarkup()}</div>`;
    positionReviewNearby(nearbyPosition);
    return;
  }
  if (reviewArtistRenderedSongId !== song.id) {
    reviewArtistRenderedSongId = song.id;
    reviewArtistConfirmedSongId = null;
    reviewArtistStagedArtist = null;
  }
  const style = cleanStyle(song.style_description);
  const needsReviewFocus = Q.scope === 'needs_review';
  const account = cleanSourceAccount(song.source_account);
  const reviewArtist = REVIEW_ASSIGNABLE_ARTISTS.includes(reviewArtistStagedArtist)
    ? reviewArtistStagedArtist
    : needsReviewFocus && REVIEW_ASSIGNABLE_ARTISTS.includes(song.assigned_artist)
    ? song.assigned_artist
    : REVIEW_ASSIGNABLE_ARTISTS.includes(song.suggested_artist)
      ? song.suggested_artist
      : reviewArtistKey(song.assigned_artist);
  const neutralLabel = reviewArtist === 'Neutral' && song.assigned_artist && song.assigned_artist !== 'Neutral'
    ? `Neutral · other (${song.assigned_artist})`
    : 'Neutral';
  const meta = [song.version && song.version !== 'Unknown' ? song.version : '', account].filter(Boolean).join(' · ');
  const copyBtn = (field, label, enabled) => `<button class="i-copy i-copy-sm" type="button" ${enabled ? '' : 'disabled'} onclick="copySongField(${song.id}, '${field}', event)">${SVG_COPY_ICON}<span><span class="lbl">${label}</span></span></button>`;
  const copyIcon = (field, label, enabled, cls) => `<button class="i-lyrics-copy ${cls}" type="button" aria-label="${label}" title="${label}" ${enabled ? '' : 'disabled'} onclick="copySongField(${song.id}, '${field}', event)">${SVG_COPY_ICON}</button>`;

  target.innerHTML = `
    <div class="i-rv-page">
    <div class="i-rv-workspace">
      <aside class="i-rv-left" aria-label="Review navigation">
      <header class="i-rv-page-heading"><div><p class="i-eyebrow">LIBRARY</p><h1>Review queue</h1><p>Listen and sort your songs.</p></div><div class="i-review-help-wrap"><button id="reviewHelpButton" class="i-review-help-button" type="button" aria-label="Review help" aria-expanded="false" onclick="toggleReviewHelp(event)">?</button><div id="reviewHelpPopup" class="i-review-help-popup" hidden><strong>REVIEW SHORTCUTS</strong><span><kbd>A</kbd> Trash <i>recoverable</i></span><span><kbd>H</kbd> Revisit <i>later</i></span><span><kbd>K</kbd> Keep <i>library</i></span><span><kbd>T</kbd> Fire <i>standout</i></span></div></div></header>
        <div class="i-rv-primary-tabs" role="tablist" aria-label="Library view"><button type="button" role="tab" aria-selected="${Q.scope === 'unreviewed'}" class="${Q.scope === 'unreviewed' ? 'on' : ''}" onclick="setReviewQueueScope('unreviewed')">Review Queue <span>${Number(Q.scope === 'unreviewed' ? Q.total : (latestReviewStats.review_queue_total ?? latestReviewStats.folder_counts?.review_queue ?? 0)).toLocaleString()}</span></button><button type="button" role="tab" aria-selected="false" onclick="setMode('library')">All songs <span>${Number(latestReviewStats.folder_counts?.all_songs ?? latestReviewStats.folder_counts?.library ?? 0).toLocaleString()}</span></button></div>
        ${reviewNearbyMarkup()}
      </aside>
    <article class="i-rv${needsReviewFocus ? ' needs-review-focus' : ''}" data-song-surface-id="${song.id}" style="--dot:${reviewArtistDot(reviewArtistKey(song.assigned_artist))}">
      <div class="i-rv-main">
        <div class="i-rv-header">
        <section class="i-rv-song" aria-label="Current song">
          <div class="i-rv-card-layout">${reviewLayoutMarkup()}</div>
          ${coverThumbMarkup(song, 'review')}
          <div class="body">
            <div class="artist"><span class="i-dot glow"></span>${esc(reviewArtistKey(song.assigned_artist))}${meta ? ` · ${esc(meta)}` : ''}${song.explicit ? ' <span class="i-chip-explicit">EXPLICIT</span>' : ''}</div>
            <div class="i-rv-title-row"><h1>${esc(song.title)}</h1>${copyIcon('title', 'Copy title', Boolean(song.title), 'i-rv-title-copy')}</div>
            <div class="i-rv-saved-decision artist">${song.is_archived || song.is_standout || ['active', 'hold'].includes(song.review_status) ? `Saved decision: ${esc(reviewStatusLabel(song))}` : 'No review decision saved'}${song.reviewed_at ? ` · Reviewed: ${formatIrisRecordedDate(song.reviewed_at)}` : ''}</div>
            ${reviewUndoneDecisionMarkup(song)}
            ${artistLockedForRelease(song) ? `<div class="i-rv-artist"><span class="i-lock-chip" title="${esc(RELEASE_ARTIST_LOCK_TEXT)}">${SVG_LOCK} ${esc(song.assigned_artist)} · in the Release Tracker</span>${reviewUndoMarkup('review-undo-header')}</div>`
              : `<div class="i-rv-artist">
              <span>Artist</span>
              <input type="hidden" id="reviewArtistAssignment" value="${esc(reviewArtist)}" />
              <div class="review-artist-choices" role="group" aria-label="Assign artist">
                ${REVIEW_ASSIGNABLE_ARTISTS.map(artist => `<button type="button" class="review-artist-choice" data-artist="${esc(artist)}" aria-label="${esc(artist === 'Neutral' ? neutralLabel : artist)}" title="${esc(artist)}" aria-pressed="${artist === reviewArtist}" style="--artist-color:${reviewArtistDot(artist)}" onclick="stageReviewArtist(this.dataset.artist)">${({ 'Stillwater Pace': 'SP', 'Amias Voss': 'AV', 'Protest V': 'PV', Neutral: 'N' })[artist]}</button>`).join('')}
              </div>
              <label class="review-artist-confirm"><input id="reviewArtistConfirm" type="checkbox" onchange="if(this.checked){confirmReviewArtist()}else{reviewArtistConfirmedSongId=null;stageReviewArtist(document.getElementById('reviewArtistAssignment').value)}" /> Confirm artist</label>
              <button class="i-text-btn" id="reviewArtistCancel" type="button" onclick="cancelReviewArtist()" hidden>Cancel</button>
              ${reviewUndoMarkup('review-undo-header')}
              ${song.suggested_artist ? `<span class="i-rv-suggest" title="Picked by the sorter from style and lyrics. Nothing is saved until you confirm.">Suggested · ${esc(song.suggestion_confidence)} confidence</span>` : ''}
            </div>`}
          </div>
        </section>
      <aside class="i-rv-side" aria-label="Review totals and context">
        <div class="i-rv-queue-line"><h2>${Number(Q.total || 0).toLocaleString()} ${Q.total === 1 ? 'song' : 'songs'}${Q.scope === 'unreviewed' ? ' to review' : ' in this set'}</h2>${reviewQueueNavigatorMarkup({ includeLayout: false })}</div>
        ${reviewStatsMarkup()}
        ${needsReviewFocus ? `<section class="i-rv-card i-rv-hold-context">
          <div class="i-rv-card-head"><h3>Needs review</h3></div>
          <p>Keep, Fire, Trash, or Skip. Skipping leaves the song here.</p>
          <div class="i-rv-hold-dates"><span>First seen in Iris: ${formatIrisRecordedDate(song.first_seen_at)}</span><span>Needs review since: ${formatIrisRecordedDate(song.needs_review_since_at)}</span></div>
        </section>
        <details class="i-rv-card i-rv-more i-rv-hold-more">
          <summary>More details</summary>
          <div class="i-rv-hold-more-content">
            <div class="i-rv-card-head"><h3>Style</h3></div>
            <p class="i-rv-style">${style ? esc(style) : '<span class="i-ss-empty">No style saved.</span>'}</p>
            <div class="i-rv-copies">${copyBtn('title', 'Title', true)}${copyBtn('style', 'Style', Boolean(style))}${copyBtn('lyrics', 'Lyrics', Boolean(song.lyrics))}</div>
            <div class="i-rv-tools">
              <button class="i-btn-ghost" type="button" onclick="editReviewMetadata(${song.id})">Edit metadata</button>
              ${song.audio_file_present ? `<button class="i-btn-ghost" type="button" onclick="openFileLocation(${song.id})">Open in folder</button>` : ''}
              <button type="button" class="i-btn-ghost artifact-flag-btn${song.release_artifacts ? ' on' : ''}" data-artifact-id="${song.id}" aria-pressed="${!!song.release_artifacts}" onclick="event.stopPropagation();toggleReleaseArtifacts(${song.id},this)">${song.release_artifacts ? 'Artifacts flagged' : 'Flag artifacts'}</button>
              <button class="i-btn-ghost" type="button" onclick="requeueReviewCurrent()">Send back to Queue</button>
            </div>
            <dl>
              <div><dt>Audio file</dt><dd>${reviewMoreValue(song.audio_file_name)}</dd></div>
              <div><dt>Account</dt><dd>${reviewMoreValue(account)}</dd></div>
              <div><dt>Model</dt><dd>${reviewMoreValue(song.version)}</dd></div>
              <div><dt>Suno ID</dt><dd>${reviewMoreValue(song.suno_id)}</dd></div>
              <div><dt>Release Tracker</dt><dd>${song.release_tracking_enabled ? 'Tracked' : 'Not tracked'}</dd></div>
            </dl>
          </div>
        </details>` : ''}
      </aside>
        </div>
        ${song.metadata_issues?.length ? `<div class="i-note">Metadata needs attention: ${esc(song.metadata_issues.join(' · '))}. You can still sort this song.</div>` : ''}
        <section class="i-rv-player" data-song-id="${song.id}" aria-label="Player">
          <button class="i-rv-playbtn" id="reviewPlayerPlay" type="button" onclick="playReviewCurrent()" aria-label="Play or pause">${SVG_PLAY_ICON}</button>
          <span class="i-rv-time" id="reviewPlayerCurrentTime">0:00</span>
          <div class="review-wave-wrap i-rv-wave" id="reviewWaveWrap" onpointermove="previewReviewSeek(event)" onpointerleave="clearReviewSeekPreview()">
            <div class="review-wave" id="reviewWave" aria-hidden="true">${reviewWaveBars()}</div>
            <div class="i-wave-played" aria-hidden="true">${reviewWaveBars()}</div>
            <span class="review-seek-preview" id="reviewSeekPreview" aria-hidden="true"></span>
            <input class="review-player-progress" id="reviewPlayerProgress" type="range" min="0" max="100" value="0" step="0.1" onpointerdown="beginReviewSeek(event)" onpointerup="endReviewSeek()" onpointercancel="endReviewSeek()" oninput="reviewSeek(this.value)" onclick="reviewSeekFromPointer(event)" aria-label="Playback position" />
          </div>
          <span class="i-rv-time dim" id="reviewPlayerDuration">0:00</span>
          <button class="i-rv-vol" id="reviewVolumeToggle" type="button" onclick="toggleMute()" aria-label="Mute or unmute">◖))</button>
          <input class="review-volume" id="reviewVolume" type="range" min="0" max="1" value="0.5" step="0.02" oninput="reviewSetVolume(this.value)" aria-label="Volume" />
          <button class="player-leveler" data-leveler-toggle type="button" onclick="togglePlayerLeveler()" aria-pressed="${playerLevelerEnabled}">Leveler: ${playerLevelerEnabled ? 'On' : 'Off'}</button>
        </section>
        <div class="i-rv-body-grid">
          <section class="i-rv-lyrics" aria-labelledby="reviewLyricsHeading"><h3 id="reviewLyricsHeading">LYRICS</h3><div class="i-lyrics-copy-surface">${lyricsCopyButton('copyReviewLyrics', Boolean(distroKidLyrics(song.lyrics || '').trim()))}<div class="i-rv-lyrics-content" role="region" aria-labelledby="reviewLyricsHeading" tabindex="0" onwheel="return scrollReviewLyrics(event, this)">${reviewLyricsMarkup(song.lyrics)}</div></div></section>
        </div>
        <details class="i-rv-style-panel"${styleOpen ? ' open' : ''}>
          <summary><span id="reviewStyleHeading">STYLE</span><span class="i-rv-style-excerpt">${esc(style || 'No style saved.')}</span><span class="i-rv-style-chevron" aria-hidden="true">⌄</span>${copyIcon('style', 'Copy style', Boolean(style), 'i-rv-style-copy')}</summary>
          <div class="i-rv-style-content" role="region" aria-labelledby="reviewStyleHeading" tabindex="0"><p>${style ? esc(style) : '<span class="i-ss-empty">No style saved.</span>'}</p></div>
        </details>
        <div class="i-rv-actions review-action-row${needsReviewFocus ? ' i-rv-hold-actions' : ''}" role="group" aria-label="Sort this song">${reviewActionMarkup(song)}</div>
      </div>
    </article>

    </div></div>`;
  fitReviewSongCard();
  positionReviewNearby(nearbyPosition);
  syncReviewUndoAction();
  syncReviewPlayer();
  stageReviewArtist(reviewArtist);
  refreshPlayButtonStates();
}

function playReviewSong(song) {
  if (song && song.audio_file_present) playAudio(song.id, song.title, reviewArtistKey(song.assigned_artist));
}

function playReviewCurrent() {
  const song = Q.songs[0];
  if (!song) return;
  if (playerSongId === song.id) {
    togglePlayPause();
  } else {
    playReviewSong(song);
  }
}

function stageReviewArtist(artist) {
  const song = Q.songs[0];
  const confirmButton = document.getElementById('reviewArtistConfirm');
  if (!song || !confirmButton) return;
  const select = document.getElementById('reviewArtistAssignment');
  if (REVIEW_ASSIGNABLE_ARTISTS.includes(artist)) reviewArtistStagedArtist = artist;
  if (select && REVIEW_ASSIGNABLE_ARTISTS.includes(artist) && select.value !== artist) {
    select.value = artist;
    reviewArtistConfirmedSongId = null;
  }
  const changed = reviewArtistAssignmentChanged();
  document.querySelectorAll('.review-artist-choice').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.artist === select?.value));
    button.disabled = reviewArtistPending;
  });
  confirmButton.disabled = reviewArtistPending;
  confirmButton.checked = !changed && reviewArtistConfirmedSongId === song.id;
  confirmButton.setAttribute('aria-label', `Confirm ${select?.value || 'artist'}`);
  document.getElementById('reviewArtistCancel').hidden = !changed;
  document.querySelectorAll('.review-action-btn.keep, .review-action-btn.hold, #reviewQueueContent .standout-toggle')
    .forEach(button => { button.disabled = reviewArtistPending; });
  document.querySelectorAll('#reviewQueueContent .standout-toggle').forEach(button => {
    const isOn = button.getAttribute('aria-pressed') === 'true';
    const label = isOn ? 'Remove Fire marker (stays Keep)' : 'Keep and mark as Fire';
    button.setAttribute('title', label);
    button.setAttribute('aria-label', label);
  });
}

function cancelReviewArtist() {
  if (reviewArtistPending) return;
  const song = Q.songs[0];
  if (!song) return;
  document.getElementById('reviewArtistAssignment').value = REVIEW_ASSIGNABLE_ARTISTS.includes(song.assigned_artist) ? song.assigned_artist : 'Neutral';
  stageReviewArtist(song.assigned_artist);
}

function reviewArtistAssignmentChanged() {
  const select = document.getElementById('reviewArtistAssignment');
  const saved = Q.songs[0]?.assigned_artist;
  const displayed = REVIEW_ASSIGNABLE_ARTISTS.includes(saved) ? saved : 'Neutral';
  return Boolean(select && select.value !== displayed);
}

let reviewArtistPending = false;
let reviewArtistConfirmedSongId = null;
let reviewArtistRenderedSongId = null;
let reviewArtistStagedArtist = null;
let reviewSeekInteracting = false;

function standoutButton(song, placement = '') {
  const placementClass = placement ? ` standout-toggle-${placement}` : '';
  const reviewLabel = placement === 'review'
    ? 'FIRE'
    : '🔥';
  const label = song.is_standout ? 'Remove Fire marker (stays Keep)'
    : song.is_archived ? 'Restore before marking as Fire'
    : 'Keep and mark as Fire';
  const disabled = song.is_archived && !song.is_standout;
  return `<button type="button" class="standout-toggle${placementClass}${song.is_standout ? ' on' : ''}" data-standout-id="${song.id}" aria-pressed="${!!song.is_standout}" aria-label="${label}" title="${label}" ${disabled ? 'disabled' : ''} onkeydown="event.stopPropagation()" onclick="event.stopPropagation();toggleStandout(${song.id},this)">${reviewLabel}</button>`;
}

const standoutPending = new Set();
async function toggleStandout(id, button) {
  if (standoutPending.has(id)) return;
  const inReview = document.body.classList.contains('review-open') && Q.songs[0]?.id === id;
  if (inReview && (reviewArtistPending || reviewArchivePending || reviewDecisionPending)) return;
  standoutPending.add(id);
  const value = button.getAttribute('aria-pressed') === 'true' ? 0 : 1;
  if (inReview) reviewArchivePending = true;
  try {
    const updated = await patchSong(id, { is_standout: value });
    for (const songs of [S.songs, Q.songs, R.songs]) {
      songs.filter(song => song.id === id).forEach(song => { Object.assign(song, updated); });
    }
    document.querySelectorAll(`[data-standout-id="${id}"]`).forEach(el => {
      el.classList.toggle('on', !!value);
      el.setAttribute('aria-pressed', String(!!value));
      el.title = value ? 'Remove Fire marker (stays Keep)' : 'Keep and mark as Fire';
    });
    if (inReview && (value || Q.scope === 'top_tier')) await advanceReviewQueue({ autoplay: true });
    await refreshReviewUndo();
    await loadStats().catch(console.error);
    if (inReview) renderReviewQueue();
    if (!inReview) {
      renderList();
      if (S.selectedId === id) renderDetail(updated);
    }
  } catch (e) { alert(e.message); }
  finally {
    standoutPending.delete(id);
    if (inReview) reviewArchivePending = false;
  }
}

const artifactFlagPending = new Set();
async function toggleReleaseArtifacts(id, button) {
  if (artifactFlagPending.has(id)) return;
  artifactFlagPending.add(id);
  const value = button.getAttribute('aria-pressed') === 'true' ? 0 : 1;
  try {
    const updated = await patchSong(id, { release_artifacts: value });
    for (const songs of [S.songs, Q.songs, R.songs]) {
      songs.filter(song => song.id === id).forEach(song => { Object.assign(song, updated); });
    }
    document.querySelectorAll(`[data-artifact-id="${id}"]`).forEach(el => {
      el.classList.toggle('on', !!value);
      el.setAttribute('aria-pressed', String(!!value));
      el.textContent = value ? '⚠ Artifacts flagged — not release-ready' : '⚑ Mark artifacts / not release-ready';
    });
    if (S.selectedId === id) renderDetail(updated);
    await loadStats().catch(console.error);
  } catch (err) {
    alert(err.message || 'Could not update the artifact flag.');
  } finally {
    artifactFlagPending.delete(id);
  }
}

function sharedAudioRecordMarkup(record, currentId) {
  const current = record.id === currentId;
  const artist = reviewArtistLabel(record.assigned_artist || 'Neutral');
  const account = cleanSourceAccount(record.source_account) || 'Unknown account';
  const version = record.version || 'Unknown version';
  const style = cleanStyle(record.style_description) || 'No style saved.';
  const lyrics = record.lyrics ? formatLyrics(record.lyrics) : '<span style="color:#718287">No lyrics saved.</span>';
  return `<section class="shared-audio-review-record${current ? ' current' : ''}">
    <div class="shared-audio-review-record-label">${current ? 'Current review record' : 'Linked record'}</div>
    <h3>${esc(record.title || 'Untitled')}</h3>
    <div class="shared-audio-review-meta">${esc(artist)} · ${esc(version)} · ${esc(account)}</div>
    <div class="shared-audio-review-file">${esc(record.audio_file_name || 'Managed audio filename unavailable')}</div>
    <div class="shared-audio-review-actions">
      <button type="button" data-shared-play="${record.id}">▶ Play</button>
      <button type="button" data-shared-open="${record.id}">📁 Open file</button>
    </div>
    <div class="shared-audio-review-field"><label>Style</label><div class="shared-audio-review-style">${esc(style)}</div></div>
    <div class="shared-audio-review-field"><label>Lyrics</label><div class="shared-audio-review-lyrics" onwheel="return scrollReviewLyrics(event, this)">${lyrics}</div></div>
  </section>`;
}

async function reviewSharedAudioBeforeArtistChange(song, linkedRows, artist) {
  const recordIds = [song.id, ...(linkedRows || []).map(row => row.id)]
    .filter((id, index, all) => Number.isInteger(id) && all.indexOf(id) === index);
  const records = await Promise.all(recordIds.map(id => api('/api/songs/' + id)));
  return new Promise(resolve => {
    const modal = document.createElement('div');
    modal.className = 'release-modal-backdrop shared-audio-review-backdrop';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Review records linked to one audio file');
    modal.innerHTML = `<div class="shared-audio-review-modal">
      <div class="shared-audio-review-head">
        <div class="shared-audio-review-kicker">Shared audio review</div>
        <h2>One WAV, ${records.length} song records</h2>
        <p>Compare the metadata and lyrics below. Both records point to the same X: audio file, so it can only have one artist prefix.</p>
      </div>
      <div class="shared-audio-review-records">${records.map(record => sharedAudioRecordMarkup(record, song.id)).join('')}</div>
      <div class="shared-audio-review-foot">
        <button class="shared-audio-review-cancel" type="button" data-shared-cancel>Keep separate</button>
        <button class="shared-audio-review-confirm" type="button" data-shared-confirm>Same song · assign both to ${esc(artist)}</button>
      </div>
    </div>`;
    const close = choice => {
      document.removeEventListener('keydown', onKeyDown);
      modal.remove();
      resolve(choice);
    };
    const onKeyDown = event => { if (event.key === 'Escape') close(''); };
    modal.addEventListener('click', event => { if (event.target === modal) close(''); });
    modal.querySelector('[data-shared-cancel]').addEventListener('click', () => close(''));
    modal.querySelector('[data-shared-confirm]').addEventListener('click', () => close('assign_all'));
    modal.querySelectorAll('[data-shared-play]').forEach(button => button.addEventListener('click', () => {
      const record = records.find(item => item.id === Number(button.dataset.sharedPlay));
      if (record?.audio_file_present) playAudio(record.id, record.title, reviewArtistKey(record.assigned_artist));
    }));
    modal.querySelectorAll('[data-shared-open]').forEach(button => button.addEventListener('click', () => {
      openFileLocation(Number(button.dataset.sharedOpen));
    }));
    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(modal);
    modal.querySelector('[data-shared-confirm]').focus();
  });
}

async function confirmReviewArtist() {
  const song = Q.songs[0];
  const select = document.getElementById('reviewArtistAssignment');
  const artist = select ? select.value : '';
  if (!song || reviewArtistPending || reviewArchivePending || !REVIEW_ASSIGNABLE_ARTISTS.includes(artist)) return;
  if (song.assigned_artist === artist) {
    reviewArtistConfirmedSongId = song.id;
    stageReviewArtist(artist);
    return;
  }
  reviewArtistPending = true;
  const controls = document.querySelectorAll('#reviewQueueContent button, #reviewArtistAssignment, #reviewArtistConfirm, #reviewQueueArtist');
  controls.forEach(control => { control.disabled = true; });
  const playback = playerSongId === song.id
    ? { time: audioEl.currentTime, playing: !audioEl.paused } : null;
  if (playback) {
    // pause() alone leaves the HTTP stream and Windows file handle open.
    audioEl.pause();
    audioEl.removeAttribute('src');
    audioEl.load();
  }
  try {
    const previousAudioPath = song.audio_file_path;
    let result;
    try {
      result = await assignReviewArtist(song.id, artist);
    } catch (error) {
      if (error.status !== 409 || error.data?.resolution_required !== 'assign_all') throw error;
      const resolution = await reviewSharedAudioBeforeArtistChange(song, error.data.shared_songs, artist);
      if (resolution !== 'assign_all') {
        // “Keep separate” means the requested artist was not applied. Clear
        // that staged change so this same review record is immediately usable.
        select.value = REVIEW_ASSIGNABLE_ARTISTS.includes(song.assigned_artist)
          ? song.assigned_artist
          : 'Neutral';
        return;
      }
      // The review modal can play the shared WAV. Release that stream before
      // renaming the file on Windows.
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
      result = await assignReviewArtist(song.id, artist, resolution);
    }
    song.assigned_artist = result.song.assigned_artist;
    song.audio_file_path = result.song.audio_file_path;
    song.audio_file_name = result.song.audio_file_name;
    reviewArtistConfirmedSongId = song.id;
    if (result.shared_records_updated > 1) {
      Q.songs.forEach(linkedSong => {
        if (linkedSong.audio_file_path !== previousAudioPath) return;
        linkedSong.assigned_artist = artist;
        linkedSong.audio_file_path = result.song.audio_file_path;
        linkedSong.audio_file_name = result.song.audio_file_name;
      });
    }
    // The saved assignment and managed-library filename are shared by Library and Release Tracker.
    if (playerSongId === song.id) setPlayerAccent(reviewArtistKey(song.assigned_artist));
    renderReviewQueue();
    // Refresh navigation independently; do not reset the reviewed song.
    loadStats().catch(console.error);
    loadSongs(1, false).catch(console.error);
  } catch (e) {
    alert(e.message);
    // Keep the staged choice visible after a failed rename. The finally block
    // restores the artist controls without applying an unsaved choice.
  } finally {
    if (playback && playerSongId === song.id) {
      const resume = () => {
        if (playerSongId !== song.id) return;
        audioEl.currentTime = Math.min(playback.time, Number.isFinite(audioEl.duration) ? audioEl.duration : playback.time);
        if (playback.playing) audioEl.play().catch(() => {});
        syncReviewPlayer();
      };
      const cleanup = () => {
        audioEl.removeEventListener('loadedmetadata', loaded);
        audioEl.removeEventListener('error', cleanup);
        clearTimeout(timer);
      };
      const loaded = () => { cleanup(); resume(); };
      const timer = setTimeout(cleanup, 10000);
      audioEl.addEventListener('loadedmetadata', loaded);
      audioEl.addEventListener('error', cleanup);
      audioEl.src = '/api/audio/' + song.id;
      audioEl.load();
      document.getElementById('playerArtist').textContent = song.assigned_artist;
    }
    controls.forEach(control => { control.disabled = false; });
    reviewArtistPending = false;
    stageReviewArtist(document.getElementById('reviewArtistAssignment')?.value);
  }
}

function reviewSeek(value) {
  const song = Q.songs[0];
  if (song && playerSongId === song.id && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
    const ratio = Math.max(0, Math.min(1, Number(value) / 100));
    audioEl.currentTime = ratio * audioEl.duration;
  }
}

function beginReviewSeek(event) {
  reviewSeekInteracting = true;
  event.currentTarget.setPointerCapture?.(event.pointerId);
}

function endReviewSeek() {
  reviewSeekInteracting = false;
  syncReviewPlayer();
}

function reviewSeekFromPointer(event) {
  if (!Number.isFinite(event.clientX)) return;
  const input = event.currentTarget;
  const rect = input.getBoundingClientRect();
  if (!rect.width) return;
  reviewSeek(((event.clientX - rect.left) / rect.width) * 100);
}

function previewReviewSeek(event) {
  const song = Q.songs[0];
  const waveWrap = document.getElementById('reviewWaveWrap');
  const current = document.getElementById('reviewPlayerCurrentTime');
  const preview = document.getElementById('reviewSeekPreview');
  if (!song || !waveWrap || !current || !preview || playerSongId !== song.id || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
  const rect = waveWrap.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  const previewTime = formatTime(ratio * audioEl.duration);
  current.textContent = previewTime;
  preview.textContent = previewTime;
  waveWrap.style.setProperty('--review-preview', `${ratio * 100}%`);
  waveWrap.classList.add('is-previewing');
}

function clearReviewSeekPreview() {
  const waveWrap = document.getElementById('reviewWaveWrap');
  if (!waveWrap?.classList.contains('is-previewing')) return;
  waveWrap.classList.remove('is-previewing');
  waveWrap.style.removeProperty('--review-preview');
  const preview = document.getElementById('reviewSeekPreview');
  if (preview) preview.textContent = '';
  syncReviewPlayer();
}

function reviewSetVolume(value) {
  const volume = Math.max(0, Math.min(1, Number(value)));
  audioEl.volume = volume;
  localStorage.setItem('playerVolume', String(volume));
  const playerVolume = document.getElementById('playerVolume');
  if (playerVolume) playerVolume.value = volume;
  updateVolumeIcon(audioEl.volume);
  syncReviewPlayer();
}

function syncReviewPlayer() {
  const song = Q.songs[0];
  const play = document.getElementById('reviewPlayerPlay');
  const current = document.getElementById('reviewPlayerCurrentTime');
  const duration = document.getElementById('reviewPlayerDuration');
  const progress = document.getElementById('reviewPlayerProgress');
  const wave = document.getElementById('reviewWave');
  const waveWrap = document.getElementById('reviewWaveWrap');
  const volume = document.getElementById('reviewVolume');
  const volumeToggle = document.getElementById('reviewVolumeToggle');
  if (!song || !play || !current || !duration || !progress) return;
  const isCurrent = playerSongId === song.id;
  const isPlaying = isCurrent && !audioEl.paused;
  play.innerHTML = isPlaying ? SVG_PAUSE_ICON : SVG_PLAY_ICON;
  play.classList.toggle('playing', isPlaying);
  current.textContent = isCurrent ? formatTime(audioEl.currentTime) : '0:00';
  duration.textContent = isCurrent ? formatTime(audioEl.duration) : '0:00';
  const progressValue = isCurrent && audioEl.duration ? (audioEl.currentTime / audioEl.duration) * 100 : 0;
  if (!reviewSeekInteracting) progress.value = progressValue;
  if (wave) wave.classList.toggle('is-playing', isPlaying);
  if (waveWrap) waveWrap.style.setProperty('--review-progress', `${progressValue}%`);
  if (volume) volume.value = audioEl.volume;
  if (volumeToggle) volumeToggle.textContent = audioEl.volume === 0 ? '◖×' : '◖))';
}

async function advanceReviewQueue({ autoplay = false } = {}) {
  if (Q.outsideSetSongId === Q.songs[0]?.id) {
    const next = Q.songs[1];
    await loadReviewQueue({ autoplay, preferredSongId: next?.id });
    return;
  }
  Q.revisitingSongId = null;
  if (['needs_review', 'keeps', 'top_tier'].includes(Q.scope)) {
    const next = Q.songs[1];
    await loadReviewQueue({ autoplay, preferredSongId: next?.id });
    return;
  }
  const decided = Q.songs.shift();
  if (Q.scope === 'unreviewed') {
    Q.total = Math.max(0, Q.total - 1);
  } else if (decided) {
    // Keep the reviewed-session snapshot intact, but move this song aside so
    // the next decision always opens a different song.
    Q.songs.push(decided);
  }
  if (Q.songs.length) {
    renderReviewQueue();
    if (autoplay) playReviewSong(Q.songs[0]);
    persistWorkspace();
  } else {
    await loadReviewQueue({ autoplay });
  }
}

let reviewArchivePending = false;
let reviewDecisionPending = false;

function skipNeedsReviewCurrent() {
  if (Q.scope !== 'needs_review' || Q.loading || reviewArchivePending || reviewDecisionPending || reviewArtistPending) return;
  if (Q.songs.length < 2) {
    showAppToast('No other Needs Review songs in this set.');
    return;
  }
  Q.songs.push(Q.songs.shift());
  renderReviewQueue();
  playReviewSong(Q.songs[0]);
  persistWorkspace();
}

async function reviewCurrent(status) {
  if (reviewArchivePending || reviewDecisionPending || reviewArtistPending) return;
  const song = Q.songs[0];
  if (!song) return;
  reviewDecisionPending = true;
  try {
    await setReviewStatus(song.id, status);
    await loadStats();
    await advanceReviewQueue({ autoplay: true });
    await refreshReviewUndo();
    renderReviewQueue();
  } catch (e) {
    alert(e.message);
  } finally {
    reviewDecisionPending = false;
  }
}

async function requeueReviewCurrent() {
  const song = Q.songs[0];
  if (!song || Q.scope === 'unreviewed' || reviewArchivePending || reviewDecisionPending || reviewArtistPending || Q.loading) return;
  reviewDecisionPending = true;
  const buttons = document.querySelectorAll('#reviewQueueContent .review-action-btn, #reviewQueueContent .standout-toggle');
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (playerSongId === song.id) {
      stopPlayer();
      await new Promise(resolve => setTimeout(resolve, 260));
    }
    const next = Q.songs[1];
    await api(`/api/songs/${song.id}/requeue`, { method: 'POST' });
    await loadReviewQueue({ autoplay: document.body.classList.contains('review-open'), preferredSongId: next?.id });
    await Promise.all([loadStats(), refreshReviewUndo()]);
  } catch (e) {
    alert(e.message);
  } finally {
    reviewDecisionPending = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function archiveReviewCurrent() {
  const song = Q.songs[0];
  if (!song || reviewArchivePending || reviewDecisionPending || reviewArtistPending || Q.loading) return;
  reviewArchivePending = true;
  const buttons = document.querySelectorAll('#reviewQueueContent .review-action-btn, #reviewQueueContent .standout-toggle');
  buttons.forEach(button => { button.disabled = true; });
  try {
    // Drop the WebView audio stream before Windows moves the WAV and lyric
    // sidecar. A short release window prevents the just-played song locking
    // its own archive operation.
    if (playerSongId === song.id) {
      stopPlayer();
      await new Promise(resolve => setTimeout(resolve, 260));
    }
    const result = await archiveSongs([song.id], 'Not for active catalog');
    const archivedIds = new Set([song.id, ...(result.song_ids || [])]);
    const next = Q.songs.find(candidate => !archivedIds.has(candidate.id));
    // Rebuild from the committed archive state, including any duplicate rows
    // that pointed to the same recording; preserve the next queued song.
    await loadReviewQueue({
      autoplay: document.body.classList.contains('review-open'),
      preferredSongId: next?.id,
    });
    // A sidebar refresh must not prevent a successfully archived song advancing.
    await loadStats().catch(error => console.error('Archive counts refresh failed', error));
  } catch (e) {
    alert(e.message);
  } finally {
    reviewArchivePending = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function restoreReviewCurrent() {
  const song = Q.songs[0];
  if (!song || !song.is_archived || reviewArchivePending || reviewDecisionPending || reviewArtistPending || Q.loading) return;
  reviewArchivePending = true;
  const buttons = document.querySelectorAll('#reviewQueueContent .review-action-btn, #reviewQueueContent .standout-toggle');
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (playerSongId === song.id) {
      stopPlayer();
      await new Promise(resolve => setTimeout(resolve, 260));
    }
    const revisiting = Q.revisitingSongId === song.id;
    const next = Q.songs[1];
    await restoreSongs([song.id]);
    await loadReviewQueue({ autoplay: !revisiting && document.body.classList.contains('review-open'), preferredSongId: revisiting ? song.id : next?.id });
    if (revisiting) {
      Q.revisitingSongId = song.id;
      Q.recentDecisions = (Q.recentDecisions || []).map(item => item.id === song.id ? Q.songs[0] : item);
      renderReviewQueue();
    }
    await loadStats().catch(error => console.error('Restore counts refresh failed', error));
  } catch (e) {
    alert(e.message);
  } finally {
    reviewArchivePending = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function openReviewQueue({ preferredSongId = null } = {}) {
  closeLibraryHealth();
  closeDetail();
  document.body.classList.add('review-open');
  document.getElementById('appRoot').classList.remove('release-mode');
  document.getElementById('libraryModeBtn').classList.remove('active');
  document.getElementById('releaseModeBtn').classList.remove('active');
  document.getElementById('libraryPanel').style.display = 'none';
  document.getElementById('reviewPanel').style.display = 'flex';
  document.querySelectorAll('.artist-btn').forEach(button => button.classList.remove('active'));
  document.getElementById('reviewQueueBtn').classList.add('active');
  if (typeof irisNavigationActive === 'function') irisNavigationActive('libraryModeBtn');
  await loadReviewQueue({ preferredSongId, revisitPreferred: preferredSongId != null });
  persistWorkspace();
}

function openLibrarySongInReview(id) {
  const song = S.songs.find(item => item.id === id);
  if (!song || !song.audio_file_present) return;
  Q.artist = 'all';
  Q.browserSearch = '';
  Q.listSearch = '';
  Q.view = 'lyrics';
  if (song.is_archived) Q.scope = 'archived';
  else if (song.is_standout) Q.scope = 'top_tier';
  else if (song.review_status === 'active') Q.scope = 'keeps';
  else if (song.review_status === 'hold') Q.scope = 'needs_review';
  else if (song.missing_info) Q.scope = 'metadata';
  else Q.scope = 'unreviewed';
  openReviewQueue({ preferredSongId: id });
}

function closeReviewQueue() {
  toggleReviewQueueBrowser(false);
  document.body.classList.remove('review-open');
  document.getElementById('reviewPanel').style.display = 'none';
  document.getElementById('libraryPanel').style.display = 'flex';
  document.getElementById('reviewQueueBtn').classList.remove('active');
  document.getElementById('libraryModeBtn').classList.add('active');
}
