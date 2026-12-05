/* ─────────────────────────────────────────────────────
   Release Tracker board: Out / Scheduled / Planned,
   Friday drops, runway, Ready to release, rail.
───────────────────────────────────────────────────── */
const SVG_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"></path></svg>';
const SVG_MORE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="19" cy="12" r="2"></circle></svg>';
const SVG_LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>';
const RELEASE_TAB_STATE = { All: 'all', Released: 'out', Scheduled: 'scheduled', Unscheduled: 'planned' };

async function loadReleases() {
  const data = await api('/api/releases/board');
  R.board = data;
  R.baseSongs = data.songs || [];
  if (!R.calMonth) {
    const t = dateFromYmd(data.today) || new Date();
    R.calMonth = new Date(t.getFullYear(), t.getMonth(), 1);
  }
  const avToggle = document.getElementById('releaseAvSlot');
  if (avToggle) avToggle.checked = Number(data.slots?.['Amias Voss'] || 0) > 0;
  renderReleaseBoard();
  persistWorkspace();
  hideStartupScreen();
}

// Studio's complete project list uses the same counting rule as the board API.
// Refresh cached songs too, so badges, totals and the no-clips filter agree.
function releaseSyncClipCounts(projects) {
  if (!R.board) return;
  const counts = new Map();
  for (const project of projects) {
    const id = Number(project.song_id);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const song of R.baseSongs || []) song.clip_count = counts.get(Number(song.id)) || 0;
  renderReleaseBoard();
}

// Amias Voss isn't being distributed yet: while its weekly slot is off, its
// tracked songs sit in their own On hold card instead of the drops, runway,
// calendar and upload warnings. Turning the AV slot on brings them back.
const RELEASE_HELD_ARTIST = 'Amias Voss';
function releaseIsHeld(song) {
  return song.assigned_artist === RELEASE_HELD_ARTIST && !(Number(R.board?.slots?.[RELEASE_HELD_ARTIST] || 0) > 0);
}
function releaseActiveSongs() { return (R.baseSongs || []).filter(song => !releaseIsHeld(song)); }
function releaseHeldSongs() { return (R.baseSongs || []).filter(releaseIsHeld); }

function releaseMatchesSearch(song) {
  if(R.artist!=='all' && (song.assigned_artist || 'Unassigned')!==R.artist)return false;
  const q = (R.search || '').toLowerCase();
  if (!q) return true;
  return (song.title || '').toLowerCase().includes(q) || (song.assigned_artist || '').toLowerCase().includes(q);
}

function releaseArtistOrder(song) {
  const i = RELEASE_SLOT_ORDER.indexOf(song.assigned_artist);
  return i === -1 ? 99 : i;
}

// Group tracked songs in one state by release date.
function releaseDrops(state) {
  const songs = releaseActiveSongs().filter(song => song.state === state && releaseMatchesSearch(song));
  const byDate = new Map();
  for (const song of songs) {
    const key = song.release_date || '';
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(song);
  }
  const keys = [...byDate.keys()].sort();
  if (state === 'out') keys.reverse();
  return keys.map(key => ({
    date: key,
    songs: byDate.get(key).sort((a, b) => releaseArtistOrder(a) - releaseArtistOrder(b) || (a.title || '').localeCompare(b.title || '')),
  }));
}

function renderReleaseBoard() {
  if (!R.board) return;
  const state = RELEASE_TAB_STATE[R.status] || 'out';
  R.songs = releaseActiveSongs().filter(song => (state==='all' || song.state === state) && releaseMatchesSearch(song));

  const counts = { out: 0, scheduled: 0, planned: 0 };
  releaseActiveSongs().filter(releaseMatchesSearch).forEach(song => { counts[song.state] = (counts[song.state] || 0) + 1; });
  document.getElementById('releaseCountOut').textContent = counts.out;
  document.getElementById('releaseCountScheduled').textContent = counts.scheduled;
  document.getElementById('releaseCountPlanned').textContent = counts.planned;
  const allCount=document.getElementById('releaseCountAll');
  if(allCount)allCount.textContent=counts.out+counts.scheduled+counts.planned;
  const navCount = document.getElementById('cnt-releases');
  if (navCount) navCount.textContent = String(R.baseSongs.length);

  renderReleaseRunway();
  const board = document.getElementById('releaseBoard');
  board.innerHTML = state==='all' ? '<p class="i-note">Choose Out, Scheduled, or Planned above to use detailed release tools.</p>' : state === 'out' ? releaseOutMarkup()
    : state === 'scheduled' ? releaseScheduledMarkup()
    : releasePlannedMarkup();
  renderReleaseNextDrop();
  renderReleaseUpNext();
  renderReleaseMiniCal();
  renderReleaseCalendar();
  renderReleaseHeld();
  releaseWatchOutScroll();
  if(typeof renderReleaseWorkspace==='function')renderReleaseWorkspace();
  const clipTotal = document.getElementById('releaseClipTotal');
  if (clipTotal) {
    const total = (R.baseSongs || []).reduce((sum, song) => sum + (song.clip_count || 0), 0);
    clipTotal.textContent = total; clipTotal.hidden = !total;
  }
}

// Little rail card for Amias Voss songs that are tracked but not being distributed yet.
function renderReleaseHeld() {
  const el = document.getElementById('releaseHeld');
  if (!el) return;
  const held = releaseHeldSongs().filter(releaseMatchesSearch)
    .sort((a, b) => (a.release_date || '9999').localeCompare(b.release_date || '9999') || (a.title || '').localeCompare(b.title || ''));
  el.hidden = !held.length;
  if (!held.length) { el.innerHTML = ''; return; }
  const shown = R.heldOpen ? held : held.slice(0, 6);
  el.style.setProperty('--dot', artistDot(RELEASE_HELD_ARTIST));
  el.innerHTML = `<div class="i-held-head">
      <div class="who"><span class="i-dot glow"></span>${esc(RELEASE_HELD_ARTIST)}</div>
      <span class="i-held-count">${held.length}</span>
    </div>
    <div class="i-held-note">On hold · not distributing yet.</div>
    <div class="i-held-list">${shown.map(song => `
      <div class="i-held-row" data-song-surface-id="${song.id}">
        ${coverThumbMarkup(song, 'small')}
        <button class="t" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>
        <span class="d">${song.release_date ? esc(releaseShortDate(song.release_date)) : 'no date'}</span>
        ${releasePlayButton(song)}
      </div>`).join('')}</div>
    ${held.length > 6 ? `<button class="i-shelf-more" type="button" onclick="R.heldOpen=!R.heldOpen;renderReleaseHeld()">${R.heldOpen ? 'Show fewer' : `See all ${held.length}`}</button>` : ''}`;
}

// Older code paths (covers, lyrics) call this name.
function renderReleaseRows() { renderReleaseBoard(); }

// Artists with a weekly slot (SP and PV now; AV when its slot is on).
function releaseSlotArtists() {
  const slots = R.board?.slots || {};
  return RELEASE_SLOT_ORDER.filter(artist => Number(slots[artist] || 0) > 0);
}

// Upcoming Fridays: who has a song there and which slot artists are missing.
function releaseFridayFill() {
  const today = releaseToday();
  const byDate = new Map();
  releaseActiveSongs().forEach(song => {
    if (song.state !== 'scheduled' || !song.release_date || song.release_date <= today || !isFriday(song.release_date)) return;
    if (!byDate.has(song.release_date)) byDate.set(song.release_date, new Set());
    byDate.get(song.release_date).add(song.assigned_artist);
  });
  const slotArtists = releaseSlotArtists();
  return [...byDate.keys()].sort().map(date => {
    const have = byDate.get(date);
    return { date, have: slotArtists.filter(a => have.has(a)), missing: slotArtists.filter(a => !have.has(a)) };
  });
}

// Fridays that have something scheduled but not every slot artist.
function releaseSlotGaps() {
  return releaseFridayFill().filter(f => f.missing.length && f.have.length);
}

function releaseShortDate(ymd) { return formatDropDate(ymd).replace(/^\w+, /, ''); }

function renderReleaseRunway() {
  const el = document.getElementById('releaseRunway');
  const rw = R.board.runway || {};
  const n = Number(rw.fridays || 0);
  const fill = new Map(releaseFridayFill().map(f => [f.date, f]));
  const gaps = releaseSlotGaps();
  const first = dateFromYmd(rw.first_friday);
  const lastScheduled = [...fill.keys()].pop();
  const weeksOut = lastScheduled && first ? Math.round((dateFromYmd(lastScheduled) - first) / 604800000) + 1 : 0;
  const segs = Math.max(6, Math.min(10, Math.max(n + 2, weeksOut)));
  const color = n >= 3 ? 'var(--i-good)' : n === 2 ? 'var(--i-gold)' : '#FF5A7A';
  el.style.setProperty('--runway', color);
  el.classList.toggle('warn', gaps.length > 0);
  const seg = i => {
    if (i < n) return 'on';
    if (!first) return '';
    const f = fill.get(ymdFromDate(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i * 7)));
    return f && f.missing.length && f.have.length ? 'half' : f && !f.missing.length ? 'on' : '';
  };
  const text = n
    ? `Scheduled through <b>${esc(releaseShortDate(rw.through))}</b> · ${n} week${n === 1 ? '' : 's'} covered`
    : `Next date to fill: <b>${esc(releaseShortDate(rw.first_friday))}</b>`;
  const short = a => SCH_ARTIST_SHORT[a] || a;
  const gapText = gaps.length === 1
    ? `${releaseShortDate(gaps[0].date)}: needs ${gaps[0].missing.map(short).join(' + ')}`
    : `${gaps.length} dates need songs`;
  const gapTitle = gaps.map(g => `${formatDropDate(g.date)}: ${g.have.map(short).join(' + ')} scheduled, no ${g.missing.map(short).join(' or ')}`).join('\n');
  el.innerHTML = `<div class="i-runway-bar" role="meter" aria-label="Weeks with complete release schedules" aria-valuemin="0" aria-valuemax="${segs}" aria-valuenow="${n}">${Array.from({ length: segs }, (_, i) => `<span class="${seg(i)}"></span>`).join('')}</div>
    <div class="i-runway-text">${text}</div>
    ${gaps.length ? `<button class="i-runway-warn" type="button" title="${esc(gapTitle)}" onclick="openScheduleSheet({ date: '${gaps[0].date}' })">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"></path><path d="M12 10v5M12 18h.01"></path></svg>${esc(gapText)}</button>` : ''}`;
}

function releaseMeta(song, { includeVersion = true, showEmptyClipCount = true, showUploadStatus = true } = {}) {
  const bits = [];
  if (includeVersion && song.version && song.version !== 'Unknown') bits.push(esc(song.version));
  let html = bits.join(' · ');
  if (song.audio_file_present) {
    const n = Number(song.clip_count || 0);
    if (n || showEmptyClipCount) html += `${html ? ' · ' : ''}<span class="i-clipcount${n ? ' has' : ''}"${n ? ` role="button" tabindex="0" title="See all clips for this song" onclick="event.stopPropagation();openClipsForSong(${song.id})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();openClipsForSong(${song.id});}"` : ''}>${n ? `${n} clip${n === 1 ? '' : 's'}` : 'no clips'}</span>`;
  }
  if (Number(song.explicit) === 1) html += `${html ? ' ' : ''}<span class="i-release-explicit" role="img" aria-label="Explicit content" title="Explicit content">E</span>`;
  if (showUploadStatus && (song.release_tracking_enabled || song.state)) {
    const uploaded = Number(song.is_uploaded) === 1;
    html += uploaded
      ? `${html ? ' ' : ''}<span class="i-distrokid-status done compact" role="img" aria-label="Uploaded to DistroKid" title="Uploaded to DistroKid">U</span>`
      : `<span class="i-distrokid-status needed">Needs DistroKid upload</span>`;
    if (!uploaded) html += `<button class="i-distrokid-upload" type="button" onclick="event.stopPropagation();setDistroKidUploaded(${song.id}, 1)">Mark uploaded to DistroKid</button>`;
  }
  return html || (includeVersion || showEmptyClipCount ? 'Clean' : '');
}

function releaseMenuMarkup(song) {
  return `<div class="i-menu-wrap release-row-actions">
      <button class="i-more" id="releaseRowMore-${song.id}" type="button" aria-label="More actions for ${esc(song.title)}" aria-expanded="false" aria-controls="releaseRowMenu-${song.id}" onclick="toggleReleaseRowMenu(${song.id}, event)">${SVG_MORE}</button>
      <div class="i-menu" id="releaseRowMenu-${song.id}" data-release-row-menu="releaseRowMore-${song.id}" hidden>
        <button type="button" onclick="closeReleaseRowMenus();openSongSheet(${song.id})">Song info</button>
        <button type="button" onclick="editReleaseSongInfo(${song.id})">Edit song info</button>
        <button type="button" onclick="closeReleaseRowMenus();openReleaseEditor(${song.id})">${song.release_date ? 'Change date' : 'Schedule'}</button>
        ${R.status === 'Unscheduled' && song.state === 'planned' ? `<button type="button" onclick="closeReleaseRowMenus();releaseSaveForLater(${song.id},${Number(song.release_saved_for_later) === 1 ? 0 : 1},this)">${Number(song.release_saved_for_later) === 1 ? 'Return to main list' : 'Save for later'}</button>` : ''}
        <button type="button" onclick="closeReleaseRowMenus();setDistroKidUploaded(${song.id}, ${Number(song.is_uploaded) === 1 ? 0 : 1})">${Number(song.is_uploaded) === 1 ? 'Mark DistroKid upload needed' : 'Mark uploaded to DistroKid'}</button>
        <button type="button" onclick="closeReleaseRowMenus();copySongField(${song.id}, 'title', event)">Copy title</button>
        ${song.style_description ? `<button type="button" onclick="closeReleaseRowMenus();copySongField(${song.id}, 'style', event)">Copy style</button>` : ''}
        ${song.lyrics ? `<button type="button" onclick="closeReleaseRowMenus();copySongField(${song.id}, 'lyrics', event)">Copy lyrics (DistroKid)</button>` : ''}
        ${song.audio_file_present ? `<button type="button" onclick="closeReleaseRowMenus();openFileLocation(${song.id})">Open file location</button>` : ''}
        ${song.audio_file_present ? `<button type="button" onclick="closeReleaseRowMenus();openStudio(${song.id})">Make a clip</button>` : ''}
        <hr />
        <button class="danger" type="button" onclick="closeReleaseRowMenus();removeFromReleaseTracker(${song.id})">Remove from tracker</button>
      </div>
    </div>`;
}

async function editReleaseSongInfo(id) {
  if (document.getElementById('songSheet') && !closeSongSheet()) return;
  closeReleaseRowMenus();
  try {
    await editReviewMetadata(id);
    const title = document.getElementById('ef-title');
    title?.focus();
    title?.select();
  } catch (error) {
    showAppToast('Could not open song info: ' + error.message);
  }
}

function releasePlayButton(song, solid = false) {
  if (!song.audio_file_present) return '';
  const playing = typeof playerSongId !== 'undefined' && playerSongId === song.id && typeof audioEl !== 'undefined' && !audioEl.paused;
  return `<button class="i-play release-play-btn${solid ? ' solid' : ''}${playing ? ' playing' : ''}" data-id="${song.id}" data-title="${esc(song.title)}" data-artist="${esc(song.assigned_artist)}" type="button" aria-label="Play ${esc(song.title)}" onclick="event.stopPropagation();releasePlay(this)">${SVG_PLAY}</button>`;
}

const SVG_STUDIO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 6v12M12 3v18M16 8v8M20 11v2"/></svg>';
function releaseStudioButton(song) {
  if (!song.audio_file_present) return '';
  return `<button class="i-play release-studio-btn" type="button" title="Open in Studio" aria-label="Open ${esc(song.title)} in Studio" onclick="event.stopPropagation();openStudio(${song.id})">${SVG_STUDIO}</button>`;
}

async function setDistroKidUploaded(id, uploaded, control = null) {
  if (control) control.disabled = true;
  try {
    const song = R.baseSongs.find(song => song.id === id) || await loadDetail(id);
    if (uploaded && !song.release_date) {
      releaseOpenUploadDate(song, control);
      return;
    }
    const updated = await patchSong(id, { is_uploaded: uploaded });
    const librarySong = S.songs.find(song => song.id === id);
    if (librarySong) Object.assign(librarySong, updated);
    await loadReleases();
    showAppToast(uploaded ? 'Marked uploaded to DistroKid' : 'Marked as needing DistroKid upload');
  } catch (error) {
    showAppToast('Could not update DistroKid status: ' + error.message);
  } finally {
    if (control?.isConnected) control.disabled = false;
  }
}

function releaseUploadDateKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    releaseCloseUploadDate();
  }
}

function releaseCloseUploadDate() {
  const root = document.getElementById('releaseUploadDate');
  if (!root || root.dataset.busy === '1') return;
  const returnFocus = root.returnFocus;
  root.remove();
  document.removeEventListener('keydown', releaseUploadDateKeydown, true);
  (returnFocus?.isConnected ? returnFocus : document.querySelector('#releaseTabs .active'))?.focus({preventScroll:true});
}

function releaseOpenUploadDate(song, control) {
  if (document.getElementById('releaseUploadDate')) return;
  const root = document.createElement('div');
  root.id = 'releaseUploadDate';
  root.className = 'i-sheet-backdrop';
  root.returnFocus = control || document.activeElement;
  root.innerHTML = `<form class="release-upload-date-card" role="dialog" aria-modal="true" aria-labelledby="releaseUploadDateTitle">
    <h2 id="releaseUploadDateTitle">What release date did you choose in DistroKid?</h2>
    <p class="release-upload-song-title" style="--dot:${artistDot(song.assigned_artist)}">${esc(song.title)}</p><p>This records your DistroKid date in Iris.</p>
    <label for="releaseUploadDateInput">Release date</label><input id="releaseUploadDateInput" type="date" required>
    <p class="release-upload-date-error" role="alert"></p>
    <div class="release-upload-date-actions"><button type="button" class="i-btn-ghost" onclick="releaseCloseUploadDate()">Cancel</button><button type="submit" class="i-btn-hot">Save date &amp; mark uploaded</button></div>
  </form>`;
  root.addEventListener('click', event => { if (event.target === root) releaseCloseUploadDate(); });
  root.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (root.dataset.busy === '1') return;
    const release_date = root.querySelector('input').value;
    if (!release_date) return;
    root.dataset.busy = '1';
    root.querySelectorAll('button,input').forEach(el => { el.disabled = true; });
    const errorNode = root.querySelector('[role="alert"]');
    errorNode.textContent = '';
    try {
      const updated = await api(`/api/songs/${song.id}/distrokid-upload`, {method:'POST',body:JSON.stringify({release_date})});
      const librarySong = S.songs.find(item => item.id === song.id);
      if (librarySong) Object.assign(librarySong, updated);
      await loadReleases();
      root.dataset.busy = '0';
      releaseCloseUploadDate();
      showAppToast('Release date saved and marked uploaded to DistroKid');
    } catch (error) {
      errorNode.textContent = error.message;
    } finally {
      root.dataset.busy = '0';
      root.querySelectorAll('button,input').forEach(el => { el.disabled = false; });
    }
  });
  document.body.appendChild(root);
  document.addEventListener('keydown', releaseUploadDateKeydown, true);
  root.querySelector('input').focus();
}

const SVG_T = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 6h14M12 6v13"/></svg>';
const SVG_LINES = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 11h16M4 16h10"/></svg>';
const RELEASES_SVG_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>';

function releaseScheduledInner(song) {
  const hasTitle = !!song.title?.trim();
  const hasLyrics = !!distroKidLyrics(song.lyrics);
  const n = Number(song.clip_count || 0);
  const explicit = Number(song.explicit) === 1 ? '<span class="i-release-explicit" role="img" aria-label="Explicit content" title="Explicit content">E</span>' : '';
  const clips = n ? `<button class="rel-clippill" type="button" title="Open ${n} clip${n === 1 ? '' : 's'} in Clip Viewer" onclick="event.stopPropagation();openClipsForSong(${song.id})">${n} clip${n === 1 ? '' : 's'}</button>` : '';
  return `${coverThumbMarkup(song, 'tile')}
    <div class="rel-sch-main">
      <div class="rel-sch-top"><button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>${releaseMenuMarkup(song)}</div>
      <div class="rel-sch-sub">
        <div class="rel-sub"><span class="i-dot" title="${esc(song.assigned_artist || 'Unassigned')}"></span>${explicit}${releaseUploadToggle(song, true)}${clips}</div>
        <div class="rel-tools" role="group" aria-label="Upload actions for ${esc(song.title)}">
          <button type="button" class="rel-tool t-title" title="Copy title" ${hasTitle ? '' : 'disabled'} onclick="event.stopPropagation();copySongField(${song.id},'title',event)">${SVG_T}</button>
          <button type="button" class="rel-tool t-lyrics" title="${hasLyrics ? 'Copy lyrics (DistroKid format)' : 'No lyrics saved'}" ${hasLyrics ? '' : 'disabled'} onclick="event.stopPropagation();copySongField(${song.id},'lyrics',event)">${SVG_LINES}</button>
          <button type="button" class="rel-tool t-all" title="Copy all: artist, title and lyrics" ${hasTitle && hasLyrics ? '' : 'disabled'} onclick="event.stopPropagation();copySongField(${song.id},'uploadInfo',event)">${RELEASES_SVG_COPY}</button>
          ${releaseAudioDragButton(song, true)}
        </div>
      </div>
    </div>`;
}

function releasePlannedInner(song) {
  const explicit = Number(song.explicit) === 1 ? '<span class="i-release-explicit" role="img" aria-label="Explicit content" title="Explicit content">E</span>' : '';
  return `${coverThumbMarkup(song, 'tile')}
    <div class="rel-text"><button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>
      <div class="rel-sub"><span class="i-dot" title="${esc(song.assigned_artist || 'Unassigned')}"></span>${explicit}${song.release_date ? esc(formatDropDate(song.release_date)) : ''}</div></div>
    ${releasePlayButton(song)}
    <button class="rel-sched" type="button" onclick="event.stopPropagation();openScheduleSheet({ songId: ${song.id} })">Schedule</button>
    ${releaseMenuMarkup(song)}`;
}

function releaseTileMarkup(song, date, groupDrag = false) {
  const scheduled = ['Scheduled', 'Unscheduled'].includes(R.status) && ['scheduled', 'planned'].includes(song.state);
  const reorderable = R.status === 'Unscheduled' && song.state === 'planned' && Number(song.release_saved_for_later) !== 1;
  const compactSched = R.status === 'Scheduled' && song.state === 'scheduled';
  const compactPlanned = R.status === 'Unscheduled' && song.state === 'planned';
  const compactInner = compactSched ? releaseScheduledInner(song) : compactPlanned ? releasePlannedInner(song) : '';
  return `<article class="i-tile${compactSched || compactPlanned ? ' rel-compact' : ''}${scheduled ? ' release-scheduled-tile' : ''}${reorderable && !groupDrag ? ' release-reorderable' : ''}" data-song-surface-id="${song.id}" ${reorderable ? 'tabindex="0" onkeydown="releaseTileOrderKeydown(event)"' : ''} ${reorderable && !groupDrag ? 'onpointerdown="releaseBeginTileReorder(event)"' : ''} ${reorderable && date && !groupDrag ? `data-release-slot="${song.id}"` : ''} ${reorderable ? `title="${date ? 'Drag the tile background to move this song to another Planned date.' : 'Drag the tile background to reorder.'} Alt + arrow keys also move the tile."` : ''} aria-label="${esc(song.title)}, ${esc(date ? formatDropDate(date) : 'planned')}" style="--dot:${artistDot(song.assigned_artist)}">
      ${compactInner || `<div class="release-tile-head">
        ${releaseMenuMarkup(song)}
      </div>
      ${scheduled ? `<div class="release-title-row"><button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>${releaseUploadToggle(song)}</div>` : `<button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>`}
      ${scheduled ? `<div class="meta">${releaseMeta(song, { includeVersion: false, showEmptyClipCount: false, showUploadStatus: false })}</div>
      <div class="release-upload-toolbar" role="group" aria-label="Upload actions for ${esc(song.title)}">
        <button type="button" class="release-copy" title="Copy song title" ${song.title?.trim() ? '' : 'disabled'} onclick="event.stopPropagation();copySongField(${song.id},'title',event)"><span class="lbl">Copy title</span></button>
        <button type="button" class="release-copy" title="${distroKidLyrics(song.lyrics) ? 'Copy lyrics formatted for DistroKid' : 'No lyrics saved for this song'}" ${distroKidLyrics(song.lyrics) ? '' : 'disabled'} onclick="event.stopPropagation();copySongField(${song.id},'lyrics',event)"><span class="lbl">Copy lyrics</span></button>
        <button type="button" class="release-copy release-copy-all" title="Copy artist abbreviation, song title and lyrics, separated by blank lines" ${song.title?.trim() && distroKidLyrics(song.lyrics) ? '' : 'disabled'} onclick="event.stopPropagation();copySongField(${song.id},'uploadInfo',event)"><span class="lbl">Copy all</span></button>
        ${releaseAudioDragButton(song)}
      </div>` : `<div class="meta">${releaseMeta(song, { includeVersion: false, showEmptyClipCount: false })}</div>`}
      ${R.status === 'Unscheduled' && song.state === 'planned' ? `<div class="release-planned-actions">${releasePlayButton(song)}<button class="release-save-later" type="button" onclick="event.stopPropagation();releaseSaveForLater(${song.id},${Number(song.release_saved_for_later) === 1 ? 0 : 1},this)">${Number(song.release_saved_for_later) === 1 ? 'Return to main list' : 'Save for later'}</button></div>` : ''}`}
    </article>`;
}

async function releaseSaveForLater(id, saved, button) {
  if (button) button.disabled = true;
  try {
    const updated = await patchSong(id, { release_saved_for_later: saved });
    const librarySong = S.songs.find(song => song.id === id);
    if (librarySong) Object.assign(librarySong, updated);
    await loadReleases();
    showAppToast(saved ? 'Moved to Saved for later' : 'Returned to the main Planned list');
  } catch (error) {
    showAppToast('Could not update Saved for later: ' + error.message);
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

function releaseUploadToggle(song, compact = false) {
  const uploaded = Number(song.is_uploaded) === 1;
  if (compact) return `<button type="button" class="release-upload-toggle rel-u ${uploaded ? 'done' : 'needed'}" aria-label="${esc(song.title)} uploaded to DistroKid" aria-pressed="${uploaded}" title="${uploaded ? 'Uploaded to DistroKid. Click to mark as not uploaded' : 'Needs DistroKid upload. Click to mark uploaded'}" onclick="event.stopPropagation();setDistroKidUploaded(${song.id},${uploaded ? 0 : 1},this)">U</button>`;
  return `<button type="button" class="release-upload-toggle" aria-label="${esc(song.title)} uploaded to DistroKid" aria-pressed="${uploaded}" title="${uploaded ? 'Mark as not uploaded to DistroKid' : 'Mark uploaded to DistroKid'}" onclick="event.stopPropagation();setDistroKidUploaded(${song.id},${uploaded ? 0 : 1},this)"><small>DistroKid</small><span>${uploaded ? '✓ Uploaded' : 'Mark uploaded'}</span></button>`;
}

function releaseAudioDragButton(song, compact = false) {
  if (!['Scheduled', 'Unscheduled'].includes(R.status) || !['scheduled', 'planned'].includes(song.state)) return '';
  const ready = song.audio_file_present && typeof window.pywebview?.api?.drag_audio === 'function';
  const tip = !song.audio_file_present ? 'No audio file linked to this song' : ready ? 'Hold and drag audio onto the DistroKid upload area' : 'Restart Iris in its desktop window to drag audio';
  return `<button class="release-drag-audio${compact ? ' rel-tool t-audio' : ''}" type="button" draggable="false" data-song-id="${song.id}" aria-label="Drag audio for ${esc(song.title)} to DistroKid" title="${tip}" ${ready ? '' : 'disabled'} onpointerdown="releaseDragAudioPointer(event,${song.id})" onclick="event.stopPropagation();showAppToast('Hold and drag the audio button onto the DistroKid upload area.')">${compact ? '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg>' : '<span aria-hidden="true">⠿</span> Drag audio'}</button>`;
}

window.addEventListener('pywebviewready', () => {
  if (R.board) renderReleaseBoard();
});

function releaseDragAudioPointer(event, id) {
  if (event.button !== 0 || event.currentTarget.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget, x = event.clientX, y = event.clientY;
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', cleanup);
    window.removeEventListener('pointercancel', cleanup);
    window.removeEventListener('blur', cleanup);
  };
  const move = async e => {
    if (!(e.buttons & 1)) { cleanup(); return; }
    if (Math.hypot(e.clientX - x, e.clientY - y) < 5) return;
    cleanup();
    handle.classList.add('dragging');
    try {
      const result = await window.pywebview.api.drag_audio(id);
      if (!result.ok) showAppToast(result.error || 'Could not drag this audio file.');
    } catch (error) {
      showAppToast('Could not drag this audio file: ' + error.message);
    } finally {
      handle.classList.remove('dragging');
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', cleanup);
  window.addEventListener('pointercancel', cleanup);
  window.addEventListener('blur', cleanup);
}

function releaseDropMarkup(drop) {
  const d = dateFromYmd(drop.date);
  const label = d ? formatDropDate(drop.date) : 'No date yet';
  const when = d ? (daysFromToday(drop.date) === 0 ? 'TODAY' : relativeDays(drop.date).toUpperCase()) : 'PLANNED';
  const weekday = d?.getDay();
  const offDay = d && ![2, 5].includes(weekday);
  const undatedPlanned = !d && R.status === 'Unscheduled';
  const groupDrag = d && R.status === 'Unscheduled' && drop.songs.length === 1;
  const plannedDay = R.status === 'Unscheduled' && {2: 'tuesday', 5: 'friday'}[weekday];
  return `<section data-day-tone="${d ? releaseDayTone(drop.date) : ''}" class="i-release-group${offDay ? ' is-off-day' : ''}${undatedPlanned ? ' i-planned-undated' : ''}${groupDrag ? ' release-reorderable' : ''}" ${plannedDay ? `data-planned-day="${plannedDay}"` : ''} ${groupDrag ? `data-release-slot="${drop.songs[0].id}" onpointerdown="releaseBeginTileReorder(event)"` : ''} id="drop-${drop.date || 'planned'}" aria-label="${esc(label)} releases">
      <header class="i-release-group-head">
        <div class="i-release-group-date"><span class="i-release-group-dow">${d ? esc(d.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase()) : 'PLANNED'}</span><h2>${d ? esc(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) : 'No date yet'}${undatedPlanned ? ` <span class="release-planned-count" aria-label="${drop.songs.length} songs without a release date">${drop.songs.length}</span>` : ''}</h2><span class="i-release-group-year">${d ? d.getFullYear() : undatedPlanned ? `${R.plannedOrder === 'manual' ? 'Manual order · ' : ''}Drag tiles to arrange` : 'Assign a release date'}</span></div>
        ${undatedPlanned ? `<div class="release-planned-sort" role="group" aria-label="No date yet tile order"><button id="releasePlannedRandomize" type="button" aria-pressed="${R.plannedOrder === 'random'}" ${drop.songs.length < 2 || R.autoDating ? 'disabled' : ''} onclick="releaseSetPlannedOrder('random')">Randomize</button><button id="releasePlannedAZ" type="button" aria-pressed="${R.plannedOrder === 'az'}" ${R.autoDating ? 'disabled' : ''} onclick="releaseSetPlannedOrder('az')">A–Z</button><button id="releasePlannedAutoDate" class="release-auto-date" type="button" title="Assign dates to the visible tiles in their current order, using the next free Tuesday or Friday for each artist" ${R.autoDating ? 'disabled' : ''} onclick="releaseAutoDatePlanned()">${R.autoDating ? 'Assigning dates…' : 'Auto-date Tue/Fri'}</button></div>` : `<span class="i-release-group-when">${esc(when)}</span>`}
      </header>
      <div class="i-drop-songs">${drop.songs.map(song => undatedPlanned ? `<div class="i-release-group i-planned-card">${releaseTileMarkup(song, drop.date)}</div>` : releaseTileMarkup(song, drop.date, groupDrag)).join('')}</div>
    </section>`;
}

function releaseHeroMarkup(drop) {
  const n = daysFromToday(drop.date);
  const note = n === 0 ? 'Out today' : relativeDays(drop.date).replace(/^./, c => c.toUpperCase());
  return `<section class="i-hero" id="drop-${drop.date}" aria-label="Latest drop">
      <div class="i-hero-head">
        <div class="left"><span class="i-kicker">Latest drop</span><span class="i-hero-date">${esc(formatDropDate(drop.date))}</span></div>
        <span class="i-hero-note">${esc(note)}</span>
      </div>
      <div class="i-hero-songs">${drop.songs.map(song => `
        <article class="i-hero-tile" data-song-surface-id="${song.id}" aria-label="${esc(song.title)}" style="--dot:${artistDot(song.assigned_artist)}">
          ${coverThumbMarkup(song, 'hero')}
          <div class="body">
            <div class="artist"><span class="i-dot glow"></span>${esc(song.assigned_artist || 'Unassigned')}</div>
            <button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>
            <div class="meta">${releaseMeta(song)}</div>
            <div class="actions">
              ${releasePlayButton(song, true)}
              ${releaseMenuMarkup(song)}
            </div>
          </div>
        </article>`).join('')}
      </div>
    </section>`;
}

function releaseEmptyMarkup(title, text, button = '') {
  return `<div class="i-empty"><h2>${esc(title)}</h2><p>${esc(text)}</p>${button}</div>`;
}

// ── Out board: release week strip + compact month-grouped tiles ─────────────
const SVG_CLIPS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M10 9.5l4.5 2.5-4.5 2.5z" fill="currentColor"></path></svg>';
const RELEASE_STATE_LABEL = { out: 'Out', scheduled: 'Scheduled', planned: 'Planned' };

function releaseWeekRange() {
  const t = dateFromYmd(releaseToday()) || new Date();
  const mon = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 6) % 7));
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  return { mon, sun, from: ymdFromDate(mon), to: ymdFromDate(sun) };
}

function releaseDayTone(ymd) {
  const d = dateFromYmd(ymd);
  return d ? ({ 2: 'tue', 5: 'fri' }[d.getDay()] || 'off') : 'off';
}

function releaseSongSort(a, b) {
  return releaseArtistOrder(a) - releaseArtistOrder(b) || (a.title || '').localeCompare(b.title || '');
}

function releaseCompactActions(song, withMenu = true) {
  const n = Number(song.clip_count || 0);
  const studio = song.audio_file_present
    ? `<button class="rel-ibtn" type="button" title="Open in Studio" aria-label="Open ${esc(song.title)} in Studio" onclick="event.stopPropagation();openStudio(${song.id})">${SVG_STUDIO}</button>` : '';
  const clips = n
    ? `<button class="rel-ibtn" type="button" title="${n} clip${n === 1 ? '' : 's'}: open in Clip Viewer" aria-label="Open ${n} clips for ${esc(song.title)}" onclick="event.stopPropagation();openClipsForSong(${song.id})">${SVG_CLIPS}<sup>${n}</sup></button>` : '';
  return `<div class="rel-actions">${studio}${clips}${withMenu ? releaseMenuMarkup(song) : ''}</div>`;
}

function releaseBadges(song) {
  const e = Number(song.explicit) === 1 ? '<span class="i-release-explicit" role="img" aria-label="Explicit content" title="Explicit content">E</span>' : '';
  return e;
}

function releaseWeekCard(song) {
  const artist = song.assigned_artist || 'Unassigned';
  const n = Number(song.clip_count || 0);
  const studio = song.audio_file_present
    ? `<button class="rel-sbtn s-studio" type="button" title="Open in Studio" aria-label="Open ${esc(song.title)} in Studio" onclick="event.stopPropagation();openStudio(${song.id})">${SVG_STUDIO}</button>` : '';
  const clips = n
    ? `<button class="rel-sbtn s-clips" type="button" title="${n} clip${n === 1 ? '' : 's'}: open in Clip Viewer" aria-label="Open ${n} clips for ${esc(song.title)}" onclick="event.stopPropagation();openClipsForSong(${song.id})">${SVG_CLIPS}<b>${n}</b></button>` : '';
  return `<article class="rel-wk-card" data-song-surface-id="${song.id}" aria-label="${esc(song.title)}" style="--dot:${artistDot(song.assigned_artist)}">
      <div class="rel-wk-top">
        <div class="rel-wk-cover">${coverThumbMarkup(song, 'week')}<span class="rel-pill ${esc(song.state)}">${esc(RELEASE_STATE_LABEL[song.state] || song.state)}</span></div>
        <div class="rel-wk-side">${studio}${clips}${releaseMenuMarkup(song)}</div>
      </div>
      <div class="rel-wk-foot">
        <div class="rel-wk-info">
          <div class="rel-wk-titlerow"><button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>${releaseBadges(song)}</div>
          <div class="rel-sub" title="${esc(artist)}"><span class="i-dot"></span><span class="rel-artist">${esc(artist)}</span></div>
        </div>
      </div>
    </article>`;
}

function releaseWeekMarkup(songs, range) {
  const today = releaseToday();
  const byDate = new Map();
  for (const song of songs) {
    if (!byDate.has(song.release_date)) byDate.set(song.release_date, []);
    byDate.get(song.release_date).push(song);
  }
  const days = [...byDate.keys()].sort().map(ymd => {
    const d = dateFromYmd(ymd);
    const tone = releaseDayTone(ymd);
    const isToday = ymd === today;
    return `<div class="rel-wk-day ${tone}">
        <div class="rel-wk-dayhead"><span class="dow">${esc(d.toLocaleDateString('en-US', { weekday: 'short' }))}</span><b>${d.getDate()}</b>${isToday ? '<span class="rel-today">Today</span>' : ''}${tone === 'off' ? '<span class="rel-offday">Off day</span>' : ''}</div>
        <div class="rel-wk-cards">${byDate.get(ymd).sort(releaseSongSort).map(releaseWeekCard).join('')}</div>
      </div>`;
  }).join('');
  const span = `${range.mon.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} to ${range.sun.getMonth() === range.mon.getMonth() ? range.sun.getDate() : range.sun.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  return `<section class="rel-week" aria-label="Release week">
      <header class="rel-sec-head"><h2>Release week</h2><span>${esc(span)} · ${songs.length} song${songs.length === 1 ? '' : 's'}</span></header>
      ${days ? `<div class="rel-wk-days">${days}</div>` : '<p class="rel-wk-empty">Nothing dated this week.</p>'}
    </section>`;
}

function releaseOutTile(song) {
  const d = dateFromYmd(song.release_date);
  const tone = releaseDayTone(song.release_date);
  const when = d ? `${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} (${relativeDays(song.release_date)})` : '';
  return `<article class="rel-tile" data-song-surface-id="${song.id}" aria-label="${esc(song.title)}" style="--dot:${artistDot(song.assigned_artist)}">
      <div class="rel-date ${tone}" title="${esc(when)}"><span>${d ? esc(d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()) : ''}</span><b>${d ? d.getDate() : ''}</b></div>
      ${coverThumbMarkup(song, 'tile')}
      <div class="rel-text"><button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>
        <div class="rel-sub" title="${esc(song.assigned_artist || 'Unassigned')}"><span class="i-dot"></span>${releaseBadges(song)}</div></div>
      ${releaseCompactActions(song)}
    </article>`;
}

function releaseSetArtist(name) {
  R.relArtist = name && name !== R.relArtist ? name : 'all';
  renderReleaseBoard();
}

function releaseOutMarkup() {
  const range = releaseWeekRange();
  const all = releaseActiveSongs().filter(releaseMatchesSearch);
  const week = R.search ? [] : all.filter(song => song.release_date && song.release_date >= range.from && song.release_date <= range.to);
  const weekIds = new Set(week.map(song => song.id));
  const out = all.filter(song => song.state === 'out' && !weekIds.has(song.id));
  const artists = [...new Set(out.map(song => song.assigned_artist || 'Unassigned'))].sort((a, b) => releaseArtistOrder({ assigned_artist: a }) - releaseArtistOrder({ assigned_artist: b }));
  if (R.relArtist && R.relArtist !== 'all' && !artists.includes(R.relArtist)) R.relArtist = 'all';
  const shown = out.filter(song => !R.relArtist || R.relArtist === 'all' || (song.assigned_artist || 'Unassigned') === R.relArtist)
    .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || '') || releaseSongSort(a, b));
  if (!shown.length && !week.length) {
    return R.search ? releaseEmptyMarkup('No matches', 'Nothing that is out matches that search.')
      : releaseEmptyMarkup('Nothing out yet', 'Releases show up here once their date arrives.');
  }
  let lastMonth = '', tiles = '';
  for (const song of shown) {
    const d = dateFromYmd(song.release_date);
    const month = d ? d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : 'No date';
    if (month !== lastMonth) { tiles += `<h3 class="rel-month">${esc(month)}</h3>`; lastMonth = month; }
    tiles += releaseOutTile(song);
  }
  const chips = ['all', ...artists].map(a => `<button type="button" class="rel-chip" aria-pressed="${(R.relArtist || 'all') === a}" data-artist="${esc(a)}" onclick="releaseSetArtist(this.dataset.artist)">${a === 'all' ? 'All' : esc(a)}</button>`).join('');
  return (R.search ? '' : releaseWeekMarkup(week, range)) + `<section class="rel-out" aria-label="Out">
      <header class="rel-sec-head"><h2>Out</h2><span>${shown.length} song${shown.length === 1 ? '' : 's'}</span><div class="rel-chips">${artists.length > 1 ? chips : ''}</div></header>
      <div class="rel-out-grid">${tiles || '<p class="rel-wk-empty">Nothing here yet.</p>'}</div>
    </section>`;
}

function renderReleaseUpNext() {
  const el = document.getElementById('releaseUpNext');
  if (!el) return;
  const today = releaseToday();
  const items = releaseActiveSongs()
    .filter(song => song.release_date && song.release_date >= today && song.state !== 'out')
    .sort((a, b) => a.release_date.localeCompare(b.release_date) || releaseSongSort(a, b))
    .slice(0, 12);
  el.hidden = R.status !== 'Released' || !items.length;
  el.innerHTML = `<div class="i-kicker">Up next</div>` + items.map(song => `
    <div class="rel-up-row" style="--dot:${artistDot(song.assigned_artist)}">
      ${coverThumbMarkup(song, 'tile')}
      <div class="rel-text"><button class="title" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button><div class="rel-sub">${esc(formatDropDate(song.release_date))}</div></div>
      <span class="rel-pill ${esc(song.state)}">${esc(RELEASE_STATE_LABEL[song.state] || song.state)}</span>
    </div>`).join('');
}

const RELEASE_OUT_BATCH = 8;
let releaseOutObserver = null;
function releaseLoadMoreOut(all = false) {
  const sentinel = document.getElementById('releaseOutSentinel');
  if (!sentinel) return;
  const rest = releaseDrops('out').slice(1);
  const from = R.outCount || RELEASE_OUT_BATCH;
  const to = from + RELEASE_OUT_BATCH;
  sentinel.insertAdjacentHTML('beforebegin', rest.slice(from, to).map(releaseDropMarkup).join(''));
  R.outCount = to;
  if (to >= rest.length) { releaseOutObserver?.disconnect(); sentinel.remove(); }
  else {
    const btn = sentinel.querySelector('button');
    if (btn) btn.textContent = `Show ${Math.min(rest.length - to, RELEASE_OUT_BATCH)} more (${rest.length - to} left)`;
  }
}
function releaseWatchOutScroll() {
  releaseOutObserver?.disconnect();
  const sentinel = document.getElementById('releaseOutSentinel');
  if (!sentinel || typeof IntersectionObserver === 'undefined') return;
  releaseOutObserver = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) releaseLoadMoreOut();
  }, { rootMargin: '400px 0px' });
  releaseOutObserver.observe(sentinel);
}

function releaseScheduledMarkup() {
  const drops = releaseDrops('scheduled');
  if (!drops.length) {
    return R.search ? releaseEmptyMarkup('No matches', 'Nothing scheduled matches that search.')
      : releaseEmptyMarkup('Nothing scheduled', 'Songs appear here after they are uploaded to DistroKid with a future release date.',
        `<button class="i-btn-hot" type="button" onclick="openScheduleSheet({ date: R.board.runway.first_friday })">+ Schedule ${esc(formatDropDate(R.board.runway.first_friday))}</button>`);
  }
  return `<div class="i-release-groups">${drops.map(releaseDropMarkup).join('')}</div>`;
}

function releaseOrderUndatedSongs(songs) {
  const ranks = new Map((R.plannedOrder === 'manual' ? R.plannedManualIds || [] : R.plannedRandomIds || []).map((id, index) => [id,index]));
  return [...songs].sort((a,b) => {
    if (R.plannedOrder === 'random' || R.plannedOrder === 'manual') {
      const difference = (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity);
      if (difference) return difference;
    }
    return (a.title || '').localeCompare(b.title || '', undefined, {sensitivity:'base'}) || a.id-b.id;
  });
}

function releaseCommitTileOrder(grid) {
  const visible = [...grid.querySelectorAll('[data-song-surface-id]')].map(el => Number(el.dataset.songSurfaceId));
  const visibleSet = new Set(visible);
  const all = releaseOrderUndatedSongs(releaseActiveSongs().filter(song => song.state === 'planned' && !song.release_date && Number(song.release_saved_for_later) !== 1));
  let index = 0;
  R.plannedManualIds = all.map(song => visibleSet.has(song.id) ? visible[index++] : song.id);
  R.plannedOrder = 'manual';
  persistWorkspace();
  renderReleaseBoard();
}

function releaseDatedSlots() {
  return [...document.querySelectorAll('#releasePlannedMain [data-release-slot]')];
}

async function releaseMoveDatedSlot(item, target) {
  if (R.reorderingDates || !target || item === target) return;
  const slots = releaseDatedSlots();
  const from = slots.indexOf(item), to = slots.indexOf(target);
  if (from < 0 || to < 0) return;
  const songs = new Map(R.baseSongs.map(song => [song.id, song]));
  const order = slots.slice(Math.min(from, to), Math.max(from, to) + 1).map(slot => {
    const song = songs.get(Number(slot.dataset.releaseSlot));
    return {id: song.id, release_date: song.release_date};
  });
  if (order[0].release_date === order.at(-1).release_date) return;
  if (from < to) order.push(order.shift());
  else order.unshift(order.pop());

  R.reorderingDates = true;
  try {
    const {assignments} = await api('/api/releases/reorder-planned', {method:'POST',body:JSON.stringify(order)});
    for (const assignment of assignments) {
      for (const list of [R.baseSongs, S.songs]) {
        const song = list.find(song => song.id === assignment.id);
        if (song) song.release_date = assignment.release_date;
      }
    }
    renderReleaseBoard();
    document.querySelector(`#releasePlannedMain [data-song-surface-id="${item.dataset.releaseSlot}"]`)?.focus({preventScroll:true});
    showAppToast('Planned release order saved.');
  } catch (error) {
    showAppToast('Could not reorder Planned releases: ' + error.message);
  } finally {
    R.reorderingDates = false;
  }
}

function releaseTileOrderKeydown(event) {
  if (event.target !== event.currentTarget || !event.altKey || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key) || R.autoDating || R.reorderingDates) return;
  event.preventDefault();
  const tile = event.currentTarget;
  const delta = ['ArrowUp','ArrowLeft'].includes(event.key) ? -1 : 1;
  const dated = tile.closest('[data-release-slot]');
  if (dated) {
    const slots = releaseDatedSlots();
    let index = slots.indexOf(dated) + delta;
    while (slots[index] && slots[index].closest('section') === dated.closest('section')) index += delta;
    releaseMoveDatedSlot(dated, slots[index]);
    return;
  }
  const item = tile.closest('.i-planned-card'), grid = item?.parentElement;
  if (!grid) return;
  const items = [...grid.children], index = items.indexOf(item);
  const target = items[index + delta];
  if (!target) return;
  const id = tile.dataset.songSurfaceId;
  grid.insertBefore(item, delta > 0 ? target.nextSibling : target);
  releaseCommitTileOrder(grid);
  document.querySelector(`#drop-planned [data-song-surface-id="${id}"]`)?.focus({preventScroll:true});
}

function releaseBeginTileReorder(event) {
  if (event.button !== 0 || !event.isPrimary || R.autoDating || R.reorderingDates || event.target.closest('button,a,input,select,textarea,[role="button"],.i-menu,[contenteditable]')) return;
  const tile = event.currentTarget, dated = tile.matches('[data-release-slot]');
  const item = dated ? tile : tile.closest('.i-planned-card');
  const grid = dated ? tile.closest('#releasePlannedMain') : item?.parentElement;
  if (!grid || (dated ? releaseDatedSlots().length : grid.children.length) < 2) return;
  const original = [...grid.children], id = tile.dataset.songSurfaceId;
  let active = false, ghost = null, frame = null, dropSlot = null, x = event.clientX, y = event.clientY;
  let scroller = grid.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
  scroller ||= document.scrollingElement;
  const place = () => {
    if (!grid.isConnected) return;
    ghost.style.left = `${Math.min(innerWidth-180,Math.max(8,x+14))}px`;
    ghost.style.top = `${Math.min(innerHeight-50,Math.max(8,y+14))}px`;
    const hit = document.elementFromPoint(x,y);
    if (dated) {
      const slot = hit?.closest('#releasePlannedMain [data-release-slot]');
      dropSlot?.classList.remove('release-order-target');
      dropSlot = slot && slot !== item ? slot : null;
      dropSlot?.classList.add('release-order-target');
      return;
    }
    const target = hit?.closest('#drop-planned .i-planned-card');
    if (!target || target === item || target.parentElement !== grid) return;
    const rect = target.getBoundingClientRect();
    const multi = getComputedStyle(grid).gridTemplateColumns.split(' ').length > 1;
    const after = multi ? x > rect.left+rect.width/2 : y > rect.top+rect.height/2;
    grid.insertBefore(item, after ? target.nextSibling : target);
  };
  const scroll = () => {
    if (!active || !grid.isConnected) { finish(null,true); return; }
    const rect = scroller === document.scrollingElement ? {top:0,bottom:innerHeight} : scroller.getBoundingClientRect();
    const top = Math.max(0,rect.top), bottom = Math.min(innerHeight,rect.bottom);
    const delta = y < top+55 ? -14 : y > bottom-55 ? 14 : 0;
    if (delta) { scroller.scrollTop += delta; place(); }
    frame = requestAnimationFrame(scroll);
  };
  const move = e => {
    if (e.pointerId !== event.pointerId) return;
    if (!grid.isConnected) { finish(e,true); return; }
    if (!(e.buttons & 1)) { finish(e,true); return; }
    x=e.clientX; y=e.clientY;
    if (!active) {
      if (Math.hypot(x-event.clientX,y-event.clientY)<6) return;
      active=true;
      tile.setPointerCapture(event.pointerId);
      tile.classList.add('release-tile-dragging');
      ghost=document.createElement('div');ghost.className='release-order-ghost';
      const title = tile.querySelector('.title');
      ghost.textContent=title.textContent;
      ghost.style.color=getComputedStyle(title).color;
      document.body.appendChild(ghost);
      document.body.classList.add('release-order-dragging');
      frame=requestAnimationFrame(scroll);
    }
    e.preventDefault();
    place();
  };
  const finish = (e,cancel=false) => {
    if (e?.pointerId != null && e.pointerId !== event.pointerId) return;
    window.removeEventListener('pointermove',move);
    window.removeEventListener('pointerup',up);
    window.removeEventListener('pointercancel',cancelDrag);
    window.removeEventListener('blur',cancelDrag);
    window.removeEventListener('keydown',key,true);
    if (frame != null) cancelAnimationFrame(frame);
    if (tile.hasPointerCapture(event.pointerId)) tile.releasePointerCapture(event.pointerId);
    ghost?.remove();
    dropSlot?.classList.remove('release-order-target');
    tile.classList.remove('release-tile-dragging');
    document.body.classList.remove('release-order-dragging');
    if (!active || !grid.isConnected) return;
    active=false;
    if (dated) {
      if (!cancel) releaseMoveDatedSlot(item, dropSlot);
      return;
    }
    if (cancel) { original.forEach(node => grid.appendChild(node)); return; }
    if (original.every((node,index)=>grid.children[index]===node)) return;
    releaseCommitTileOrder(grid);
    document.querySelector(`#drop-planned [data-song-surface-id="${id}"]`)?.focus({preventScroll:true});
  };
  const up = e => finish(e);
  const cancelDrag = e => finish(e,true);
  const key = e => { if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); finish(null,true); } };
  window.addEventListener('pointermove',move,{passive:false});
  window.addEventListener('pointerup',up);
  window.addEventListener('pointercancel',cancelDrag);
  window.addEventListener('blur',cancelDrag);
  window.addEventListener('keydown',key,true);
}

function releaseChooseAutoDateStart(today) {
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.id = 'releaseAutoDateStart';root.className = 'i-sheet-backdrop';
    const returnFocus = document.activeElement;
    root.innerHTML = `<section class="release-upload-date-card" role="dialog" aria-modal="true" aria-labelledby="releaseAutoDateStartTitle"><h2 id="releaseAutoDateStartTitle">Start with today?</h2><p>Today is ${esc(formatDropDate(today))}. Use today's slot, or start with the next available Tuesday or Friday after today.</p><p>Dates already taken for the same artist will still be skipped.</p><div class="release-upload-date-actions"><button type="button" class="i-btn-ghost" data-start="cancel">Cancel</button><button type="button" class="i-btn-ghost" data-start="next">Next available day</button><button type="button" class="i-btn-hot" data-start="today">Start today</button></div></section>`;
    const finish = choice => {
      document.removeEventListener('keydown',key,true);
      root.remove();
      if (returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
      resolve(choice);
    };
    const key = event => { if (event.key === 'Escape') { event.preventDefault();event.stopPropagation();finish(null); } };
    root.addEventListener('click',event => {
      const choice = event.target.closest('[data-start]')?.dataset.start;
      if (choice) finish(choice === 'cancel' ? null : choice === 'today');
      else if (event.target === root) finish(null);
    });
    document.body.appendChild(root);
    document.addEventListener('keydown',key,true);
    root.querySelector('[data-start="today"]').focus();
  });
}

async function releaseAutoDatePlanned() {
  if (R.autoDating || R.autoDateChoosing || R.reorderingDates) return;
  const song_ids = [...document.querySelectorAll('#drop-planned [data-song-surface-id]')].map(el => Number(el.dataset.songSurfaceId));
  if (!song_ids.length) return;
  let start_today = false;
  const today = localTodayString();
  if ([2,5].includes(dateFromYmd(today).getDay())) {
    R.autoDateChoosing = true;
    try { start_today = await releaseChooseAutoDateStart(today); }
    finally { R.autoDateChoosing = false; }
    if (start_today === null) return;
  }
  R.autoDating = true;
  renderReleaseBoard();
  try {
    const result = await api('/api/releases/auto-date', {method:'POST',body:JSON.stringify({song_ids,start_today})});
    for (const assignment of result.assignments) {
      const librarySong = S.songs.find(song => song.id === assignment.id);
      if (librarySong) librarySong.release_date = assignment.release_date;
    }
    await loadReleases();
    showAppToast(`Assigned Tuesday/Friday dates to ${result.count} song${result.count === 1 ? '' : 's'}. Upload status unchanged.`);
  } catch (error) {
    showAppToast('Could not assign dates: ' + error.message);
  } finally {
    R.autoDating = false;
    renderReleaseBoard();
  }
}

function releaseSetPlannedOrder(order) {
  if (order === 'random') {
    const songs = releaseActiveSongs().filter(song => song.state === 'planned' && !song.release_date && Number(song.release_saved_for_later) !== 1);
    const previous = releaseOrderUndatedSongs(songs).map(song => song.id);
    const ids = [...previous];
    for (let i=ids.length-1;i>0;i--) {
      const j = Math.floor(Math.random()*(i+1));
      [ids[i],ids[j]]=[ids[j],ids[i]];
    }
    if (ids.length>1 && ids.every((id,index)=>id===previous[index])) ids.push(ids.shift());
    R.plannedRandomIds = ids;
  }
  R.plannedOrder = order === 'random' ? 'random' : 'az';
  renderReleaseBoard();
  persistWorkspace();
  document.getElementById(order === 'random' ? 'releasePlannedRandomize' : 'releasePlannedAZ')?.focus({preventScroll:true});
}

function releasePlannedMarkup() {
  const songs = releaseActiveSongs().filter(song => song.state === 'planned' && releaseMatchesSearch(song));
  const later = songs.filter(song => Number(song.release_saved_for_later) === 1);
  const planned = releaseDrops('planned').map(drop => {
    const main = drop.songs.filter(song => Number(song.release_saved_for_later) !== 1);
    return {...drop, songs: drop.date ? main : releaseOrderUndatedSongs(main)};
  }).filter(drop => drop.songs.length);
  let html = typeof phoneSyncNoteMarkup === 'function' ? phoneSyncNoteMarkup() : '';
  if (planned.length) html += `<div class="i-release-groups" id="releasePlannedMain">${planned.map(releaseDropMarkup).join('')}</div>`;
  else if (later.length) html += '';
  else if (R.search) html += releaseEmptyMarkup('No matches', 'Nothing planned matches that search.');
  else html += releaseEmptyMarkup('Nothing planned', 'Fire songs stay in Fire until you add them to Releases.',
    '<button class="i-btn-ghost" type="button" onclick="setLibraryTab(\'fire\')">Browse Fire songs</button>');
  if (later.length) html += `<section class="release-later-section" id="releaseSavedForLater" aria-label="Saved for later"><header><h2>${planned.length ? 'Saved for later' : 'Up next to schedule'} <span>${later.length}</span></h2>${planned.length ? '<p>Still in Planned. Return a song to the main list from its ⋯ menu.</p>' : ''}</header><div class="i-release-groups">${later.sort((a,b) => releaseArtistOrder(a)-releaseArtistOrder(b) || (a.title || '').localeCompare(b.title || '')).map(song => `<div class="i-release-group i-planned-card">${song.release_date ? `<div class="release-later-date">Planned date · ${esc(formatDropDate(song.release_date))}</div>` : ''}${releaseTileMarkup(song,song.release_date)}</div>`).join('')}</div></section>`;
  return html;
}

function releaseReadyMarkup(hasPlanned) {
  const ready = R.board.ready || {};
  const slots = R.board.slots || {};
  const nextOpen = R.board.next_open || {};
  const q = (R.search || '').toLowerCase();
  const artists = RELEASE_SLOT_ORDER.filter(artist => Number(slots[artist] || 0) > 0);
  const cols = artists.map(artist => {
    const all = (ready[artist] || []).filter(song => !q || (song.title || '').toLowerCase().includes(q));
    const open = R.readyOpen[artist];
    const songs = open ? all : all.slice(0, 5);
    const rows = songs.map(song => `
        <div class="i-shelf-row" style="--dot:${artistDot(artist)}">
          ${coverThumbMarkup(song, 'small')}
          <div class="body"><div class="t">${esc(song.title)}</div><div class="m">${esc([song.version, 'Fire'].filter(Boolean).join(' · '))}</div></div>
          <button class="i-btn-ghost" type="button" onclick="openScheduleSheet({ songId: ${song.id} })">Schedule</button>
        </div>`).join('');
    const more = all.length > 5
      ? `<button class="i-shelf-more" type="button" onclick="toggleReadyList(${RELEASE_SLOT_ORDER.indexOf(artist)})">${open ? 'Show fewer' : `See all ${all.length}`}</button>` : '';
    return `<div class="i-shelf-col">
        <div class="i-shelf-col-head">
          <div class="who"><span class="i-dot glow" style="--dot:${artistDot(artist)}"></span>${esc(artist)}</div>
          <div class="info">${(ready[artist] || []).length} Fire · next slot <b>${esc(formatDropDate(nextOpen[artist]))}</b></div>
        </div>
        ${rows || '<div class="i-shelf-row"><div class="body"><div class="m">No Fire songs waiting.</div></div></div>'}
        ${more}
      </div>`;
  }).join('');
  const waiting = RELEASE_SLOT_ORDER.filter(artist => !(Number(slots[artist] || 0) > 0) && (ready[artist] || []).length && artist !== 'Neutral');
  const notes = waiting.map(artist => `<div class="i-shelf-note"><span class="i-dot" style="--dot:${artistDot(artist)}"></span>
      <span><b>${esc(artist)}</b> has ${(ready[artist] || []).length} Fire songs waiting. Turn on its weekly slot in the ••• menu when it joins the mix.</span></div>`).join('');
  return `<section class="i-shelf" aria-label="Ready to release">
      <div class="i-shelf-head">
        <h2>Ready to release</h2>
        <p>Fire songs that aren't in the tracker yet.${hasPlanned ? '' : ' Nothing is planned without a date right now.'}</p>
      </div>
      <div class="i-shelf-cols">${cols}</div>
      ${notes}
    </section>`;
}

function toggleReadyList(index) {
  const artist = RELEASE_SLOT_ORDER[index];
  R.readyOpen[artist] = !R.readyOpen[artist];
  renderReleaseBoard();
}

function renderReleaseNextDrop() {
  const el = document.getElementById('releaseNextDrop');
  const next = releaseDropsFrom(releaseActiveSongs().filter(song => song.state === 'scheduled'))[0] || null;
  if (!next) {
    const ff = R.board.runway?.first_friday;
    el.innerHTML = `<div class="i-kicker">Next release</div>
      <div class="i-next-date">Nothing scheduled</div>
      <div class="i-next-when">Next opening: ${esc(releaseShortDate(ff))}</div>
      <button class="i-btn-ghost" type="button" onclick="openScheduleSheet({ date: '${ff}' })">Schedule a release</button>`;
    return;
  }
  el.innerHTML = `<div class="i-kicker">Next release</div>
    <div class="i-next-date">${esc(formatDropDate(next.date))}</div>
    <div class="i-next-when">${esc(relativeDays(next.date))}</div>
    <div class="i-next-list">${next.songs.map(song => `<div style="--dot:${artistDot(song.assigned_artist)}"><span class="i-dot"></span>${esc(song.title)}</div>`).join('')}</div>`;
}

function releaseDropsFrom(songs) {
  const byDate = new Map();
  songs.forEach(song => { const k = song.release_date || ''; if (!byDate.has(k)) byDate.set(k, []); byDate.get(k).push(song); });
  return [...byDate.keys()].sort().map(date => ({ date, songs: byDate.get(date) }));
}

function renderReleaseMiniCal() {
  const el = document.getElementById('releaseMiniCal');
  const month = R.calMonth;
  const year = month.getFullYear(), m = month.getMonth();
  const first = new Date(year, m, 1).getDay();
  const len = new Date(year, m + 1, 0).getDate();
  const today = releaseToday();
  const byDay = {};
  releaseActiveSongs().forEach(song => {
    const d = dateFromYmd(song.release_date);
    if (d && d.getFullYear() === year && d.getMonth() === m) (byDay[d.getDate()] = byDay[d.getDate()] || []).push(song);
  });
  const gapDates = new Map(releaseSlotGaps().map(g => [g.date, g]));
  let cells = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w, i) => `<div class="wd${i === 5 ? ' fri' : i === 2 ? ' tue' : ''}" aria-hidden="true">${w}</div>`).join('');
  for (let i = 0; i < first; i++) cells += '<span class="i-cal-day blank" aria-hidden="true"></span>';
  for (let day = 1; day <= len; day++) {
    const ymd = ymdFromDate(new Date(year, m, day));
    const fri = new Date(year, m, day).getDay() === 5;
    const tue = new Date(year, m, day).getDay() === 2;
    const songs = (byDay[day] || []).slice().sort((a, b) => releaseArtistOrder(a) - releaseArtistOrder(b));
    const gap = gapDates.get(ymd);
    const out = songs.some(s => s.state === 'out');
    // ring split evenly between the songs releasing that day, in artist colors
    const ring = songs.length ? `conic-gradient(${songs.map((s, i) => `${artistDot(s.assigned_artist)} ${(i / songs.length * 100).toFixed(2)}% ${((i + 1) / songs.length * 100).toFixed(2)}%`).join(', ')})` : '';
    const dots = songs.map(s => `<i style="--c:${artistDot(s.assigned_artist)}"></i>`).join('')
      + (gap ? gap.missing.map(a => `<i class="empty" style="--c:${artistDot(a)}"></i>`).join('') : '');
    const cls = ['i-cal-day', fri ? 'fri' : tue ? 'tue' : '', songs.length ? 'has' : '', out ? 'out' : songs.length ? 'sched' : '', gap ? 'gap' : '', ymd === today ? 'today' : '', ymd === R.calSelected ? 'selected' : ''].filter(Boolean).join(' ');
    const who = songs.map(s => `${s.title} (${SCH_ARTIST_SHORT[s.assigned_artist] || s.assigned_artist}, ${s.state})`).join(', ');
    const label = `${formatDropDate(ymd)}${songs.length ? `, ${songs.length} releases: ${who}` : ''}${gap ? `, awaiting uploaded ${gap.missing.join(' or ')} release` : ''}`;
    const inner = `<span class="n">${day}</span>${dots ? `<span class="dots" aria-hidden="true">${dots}</span>` : ''}`;
    const clickable = songs.length || ((fri || tue) && ymd > today);
    cells += clickable
      ? `<button class="${cls}" type="button" data-date="${ymd}" aria-pressed="${ymd === R.calSelected}" title="${esc(label)}" aria-label="${esc(label)}" style="${ring ? `--ring:${ring}` : ''}" onclick="releaseCalendarPick('${ymd}')">${inner}</button>`
      : `<span class="${cls}" data-date="${ymd}" aria-label="${esc(label)}">${inner}</span>`;
  }
  const legendArtists = [...new Set([...releaseSlotArtists(), ...releaseActiveSongs().filter(s => s.release_date).map(s => s.assigned_artist)])]
    .sort((a, b) => releaseArtistOrder({ assigned_artist: a }) - releaseArtistOrder({ assigned_artist: b }));
  el.innerHTML = `<div class="i-cal-head">
      <div class="i-card-title">${esc(month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))}</div>
      <div class="i-cal-nav">
        <button type="button" aria-label="Previous month" onclick="R.calMonth=new Date(${year},${m - 1},1);renderReleaseMiniCal()">‹</button>
        <button type="button" aria-label="Next month" onclick="R.calMonth=new Date(${year},${m + 1},1);renderReleaseMiniCal()">›</button>
      </div>
    </div>
    <div class="i-cal-legend">${legendArtists.map(a => `<span><span class="dot" style="--c:${artistDot(a)}"></span>${esc(SCH_ARTIST_SHORT[a] || a)}</span>`).join('')}<span class="note">Filled = released</span></div>
    <div class="i-cal-grid">${cells}</div>
    <p class="i-cal-note"><b>Friday</b> required · <b>Tuesday</b> optional.</p>`;
}

function releaseCalendarPick(ymd) {
  R.calSelected = ymd;
  renderReleaseMiniCal();
  const onDay = releaseActiveSongs().filter(item => item.release_date === ymd);
  const song = onDay.find(item => item.state === RELEASE_TAB_STATE[R.status]) || onDay[0];
  if (!song) {
    openScheduleSheet({ date: ymd });
    return;
  }
  const status = { out: 'Released', scheduled: 'Scheduled', planned: 'Unscheduled' }[song.state];
  if (status !== R.status || R.search) {
    R.search = '';
    document.getElementById('releaseSearch').value = '';
    setReleaseTimelineView(status);
  }
  if (status === 'Released') R.showAllOut = true;
  renderReleaseBoard();
  document.querySelector(`#releaseMiniCal [data-date="${ymd}"]`)?.focus({ preventScroll: true });
  const target = document.getElementById(`drop-${ymd}`);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1600);
  }
}

function closeReleaseRowMenus() {
  document.querySelectorAll('[data-release-row-menu]').forEach(menu => {
    menu.hidden = true;
    const toggle = document.getElementById(menu.dataset.releaseRowMenu);
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  });
}

function toggleReleaseRowMenu(id, event) {
  event.stopPropagation();
  const toggle = document.getElementById(`releaseRowMore-${id}`);
  const menu = document.getElementById(`releaseRowMenu-${id}`);
  if (!toggle || !menu) return;
  const willOpen = menu.hidden;
  closeReleaseRowMenus();
  menu.hidden = !willOpen;
  toggle.setAttribute('aria-expanded', String(willOpen));
  if (willOpen) {
    menu.style.top = 'calc(100% + 6px)';
    menu.style.bottom = 'auto';
    const rect = menu.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 8) {
      menu.style.top = 'auto';
      menu.style.bottom = 'calc(100% + 6px)';
    }
  }
}

// Kept under the old name: Library's "Edit release plan", lyrics modal, tiles.
function openReleaseEditor(id) {
  return openScheduleSheet({ songId: id });
}

function openReleasePicker() {
  return openScheduleSheet({});
}

async function removeFromReleaseTracker(id) {
  const song = R.baseSongs.find(s => s.id === id);
  const title = song?.title || 'this song';
  if (!confirm(`Remove "${title}" from the Release Tracker? The song stays in your library.`)) return false;
  await untrackSongRelease(id);
  const librarySong = S.songs.find(s => s.id === id);
  if (librarySong) librarySong.release_tracking_enabled = 0;
  await loadReleases();
  loadStats().catch(() => {});
  showAppToast(`Removed ${title} from the tracker`);
  return true;
}

function setupReleaseControls() {
  document.getElementById('releaseModeBtn').addEventListener('click', () => setMode('release'));
  document.getElementById('releaseAddBtn').addEventListener('click', () => openScheduleSheet({}));
  const toolsButton = document.getElementById('releaseToolsBtn');
  const toolsMenu = document.getElementById('releaseToolsMenu');
  const closeReleaseTools = () => {
    toolsMenu.hidden = true;
    toolsButton.setAttribute('aria-expanded', 'false');
  };
  toolsButton.addEventListener('click', event => {
    event.stopPropagation();
    toolsMenu.hidden = !toolsMenu.hidden;
    toolsButton.setAttribute('aria-expanded', String(!toolsMenu.hidden));
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.release-tools')) closeReleaseTools();
    if (!event.target.closest('.release-row-actions')) closeReleaseRowMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    closeReleaseTools();
    closeReleaseRowMenus();
  });
  document.getElementById('releaseRefreshBtn').addEventListener('click', () => {
    closeReleaseTools();
    loadReleases();
  });
  document.getElementById('releaseExportBtn').addEventListener('click', async () => {
    closeReleaseTools();
    try {
      const result = await api('/api/releases/export', { method: 'POST' });
      showAppToast(`Exported ${result.count} releases to ${result.folder}`);
    } catch (error) {
      showAppToast('Export failed: ' + error.message);
    }
  });
  document.getElementById('releaseAvSlot').addEventListener('change', async event => {
    try {
      await api('/api/releases/slots', { method: 'PUT', body: JSON.stringify({ 'Amias Voss': event.target.checked ? 1 : 0 }) });
      showAppToast(event.target.checked ? 'Amias Voss now has a weekly Friday slot' : 'Amias Voss weekly slot turned off');
      await loadReleases();
    } catch (error) {
      event.target.checked = !event.target.checked;
      showAppToast('Could not change the slot: ' + error.message);
    }
  });
  let releaseSearchTimer;
  document.getElementById('releaseSearch').addEventListener('input', e => {
    clearTimeout(releaseSearchTimer);
    releaseSearchTimer = setTimeout(() => { R.search = e.target.value.trim(); renderReleaseBoard(); persistWorkspace(); }, 160);
  });
  document.querySelectorAll('#releaseTabs .release-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      setReleaseTimelineView(btn.dataset.status);
      renderReleaseBoard();
      document.getElementById('releasePanel').scrollTop = 0;
      persistWorkspace();
    });
  });
}
