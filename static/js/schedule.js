/* ─────────────────────────────────────────────────────
   Schedule sheet: required Fridays, optional Tuesdays.
   Fill an artist's Friday slot before suggesting that week's Tuesday.
───────────────────────────────────────────────────── */
const SCH = { song: null, mode: 'new', artist: '', date: '', month: null, query: '', results: null, saving: false, presetDate: '', returnFocus: null };
let schSearchTimer = null;

const SCH_ARTIST_SHORT = { 'Stillwater Pace': 'SP', 'Protest V': 'PV', 'Amias Voss': 'AV', 'Neutral': 'Neutral' };

function schSlots() { return R.board?.slots || {}; }
function schSlotArtists() { return RELEASE_SLOT_ORDER.filter(artist => Number(schSlots()[artist] || 0) > 0); }

// Tracked songs on a date, not counting the song being edited.
function schTaken(ymd) {
  return (R.baseSongs || []).filter(song => song.release_date === ymd && song.id !== SCH.song?.id);
}

function schFirstFriday() {
  return R.board?.runway?.first_friday || ymdFromDate(new Date());
}

function schNextOpenDate(artist) {
  const need = Math.max(1, Number(schSlots()[artist] || 0));
  const start = dateFromYmd(schFirstFriday());
  for (let i = 0; i < 104; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i * 7);
    const ymd = ymdFromDate(d);
    // Friday is the commitment; Tuesday is extra capacity once Friday is covered.
    if (schTaken(ymd).filter(song => song.assigned_artist === artist).length < need) return ymd;
    const tuesday = ymdFromDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3));
    if (tuesday > releaseToday() && schTaken(tuesday).filter(song => song.assigned_artist === artist).length < need) return tuesday;
  }
  return '';
}

function schSetMonth(ymd) {
  const d = dateFromYmd(ymd) || dateFromYmd(schFirstFriday()) || new Date();
  SCH.month = new Date(d.getFullYear(), d.getMonth(), 1);
}

async function openScheduleSheet({ songId = null, date = '' } = {}) {
  if (!document.getElementById('scheduleSheet')) SCH.returnFocus = document.activeElement;
  if (!R.board) await loadReleases();
  let song = null, mode = 'new';
  if (songId != null) {
    song = R.baseSongs.find(item => item.id === songId) || null;
    if (song) mode = 'edit';
    else {
      try { song = await loadDetail(songId); } catch (_) { song = null; }
      if (song && song.release_tracking_enabled) {
        await loadReleases();
        song = R.baseSongs.find(item => item.id === songId) || song;
        mode = R.baseSongs.some(item => item.id === songId) ? 'edit' : 'new';
      }
    }
  }
  Object.assign(SCH, { song, mode, artist: song?.assigned_artist || '', query: '', results: null, saving: false, presetDate: date || '' });
  SCH.date = date || (mode === 'edit' ? (song.release_date || '') : (song ? schNextOpenDate(song.assigned_artist) : ''));
  schSetMonth(SCH.date);
  renderScheduleSheet();
  const first = document.querySelector('#scheduleSheet #schSearch') || document.querySelector('#scheduleSheet .i-btn-hot');
  if (first) first.focus({ preventScroll: true });
}

function closeScheduleSheet() {
  const songId = SCH.song?.id;
  document.getElementById('scheduleSheet')?.remove();
  document.removeEventListener('keydown', schKeydown, true);
  SCH.song = null;
  const trigger = SCH.returnFocus?.isConnected ? SCH.returnFocus
    : document.querySelector(`#releaseWorkspace .release-minimal-row[data-release-song="${songId}"]`) || document.querySelector(`#releaseWorkspace .release-month-song[data-release-song="${songId}"]`)
      || document.querySelector(`#releaseMiniCal [data-date="${R.calSelected}"]`)
      || document.querySelector(`#releasePanel [data-song-surface-id="${songId}"] .title`)
      || document.getElementById('releaseAddBtn');
  trigger?.focus({ preventScroll: true });
  SCH.returnFocus = null;
}

function schKeydown(event) {
  if (event.key === 'Escape' && document.getElementById('scheduleSheet')) {
    event.stopPropagation();
    closeScheduleSheet();
  }
}

function schSongBlock() {
  const song = SCH.song;
  if (!song) return schPickMarkup();
  const artists = [...REVIEW_ASSIGNABLE_ARTISTS];
  if (!artists.includes(song.assigned_artist)) artists.unshift(song.assigned_artist || 'Unassigned');
  const meta = [song.version && song.version !== 'Unknown' ? song.version : '', song.is_standout ? 'Fire' : ''].filter(Boolean).join(' · ');
  return `<div class="i-sheet-song" style="--dot:${artistDot(SCH.artist)}">
      ${coverThumbMarkup(song, 'sheet')}
      <div class="body">
        <div class="artist"><span class="i-dot glow"></span>${esc(SCH.artist || 'Unassigned')}${meta ? ` · ${esc(meta)}` : ''}</div>
        <div class="title">${esc(song.title)}</div>
      </div>
      ${SCH.mode === 'edit' && artistLockedForRelease({ ...song, release_tracking_enabled: 1 })
        ? `<span class="i-lock-chip" title="${esc(RELEASE_ARTIST_LOCK_TEXT)}">${SVG_LOCK} Artist locked</span>`
        : `<label class="i-sr" for="schArtist">Artist</label>
      <select id="schArtist" onchange="schChangeArtist(this.value)">
        ${artists.map(a => `<option value="${esc(a)}"${a === SCH.artist ? ' selected' : ''}>${esc(a)}</option>`).join('')}
      </select>`}
      ${SCH.mode === 'new' ? '<button class="i-btn-ghost" type="button" onclick="schChangeSong()">Change song</button>' : ''}
    </div>`;
}

function schPickItem(song) {
  const meta = [song.assigned_artist || 'Unassigned', song.version && song.version !== 'Unknown' ? song.version : '', song.is_standout ? 'Fire' : '', song.audio_file_present === 0 ? 'no audio' : '']
    .filter(Boolean).join(' · ');
  return `<button class="i-pick-item" type="button" onclick="schSelectSong(${song.id})" style="--dot:${artistDot(song.assigned_artist)}">
      ${coverStaticMarkup(song, 'small')}
      <span class="body"><span class="t">${esc(song.title)}</span><span class="m"><span class="i-dot"></span>${esc(meta)}</span></span>
    </button>`;
}

function schReadyPicks() {
  const ready = R.board?.ready || {};
  return schSlotArtists().flatMap(artist => (ready[artist] || []).slice(0, 4).map(song => ({ ...song, is_standout: 1, audio_file_present: 1 })));
}

function schPickMarkup() {
  const list = SCH.results == null
    ? schReadyPicks()
    : SCH.results;
  const label = SCH.results == null ? 'Ready to release' : (list.length ? 'Matching songs not in the tracker' : 'No untracked songs match that search');
  return `<div class="i-pick">
      <label class="i-search" style="width:100%">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
        <span class="i-sr">Search your library</span>
        <input id="schSearch" type="search" placeholder="Search your library for a song" autocomplete="off" spellcheck="false" value="${esc(SCH.query)}" oninput="schSearch(this.value)" />
      </label>
      <div class="i-pick-label">${esc(label)}</div>
      <div class="i-pick-list">${list.map(schPickItem).join('')}</div>
    </div>`;
}

function schSearch(value) {
  SCH.query = value;
  clearTimeout(schSearchTimer);
  schSearchTimer = setTimeout(async () => {
    const q = SCH.query.trim();
    if (!q) { SCH.results = null; schRenderPick(); return; }
    try {
      const data = await api('/api/release_candidates?' + new URLSearchParams({ search: q, artist: 'all' }));
      if (SCH.query.trim() === q) { SCH.results = data.songs || []; schRenderPick(); }
    } catch (error) {
      SCH.results = []; schRenderPick();
    }
  }, 200);
}

// Re-render only the results so the search box keeps focus and caret.
function schRenderPick() {
  const holder = document.querySelector('#scheduleSheet .i-pick');
  if (!holder) return;
  const fresh = document.createElement('div');
  fresh.innerHTML = schPickMarkup();
  holder.querySelector('.i-pick-label').replaceWith(fresh.querySelector('.i-pick-label'));
  holder.querySelector('.i-pick-list').replaceWith(fresh.querySelector('.i-pick-list'));
}

function schSelectSong(id) {
  const pool = [...(SCH.results || []), ...schReadyPicks()];
  const song = pool.find(item => item.id === id);
  if (!song) return;
  SCH.song = { ...song };
  SCH.artist = song.assigned_artist || 'Unassigned';
  SCH.date = SCH.presetDate || schNextOpenDate(SCH.artist);
  schSetMonth(SCH.date);
  renderScheduleSheet();
}

function schChangeSong() {
  SCH.song = null; SCH.artist = ''; SCH.query = ''; SCH.results = null;
  renderScheduleSheet();
  document.getElementById('schSearch')?.focus();
}

function schChangeArtist(artist) {
  const wasSuggested = SCH.date && SCH.date === schNextOpenDate(SCH.artist);
  SCH.artist = artist;
  if (SCH.mode === 'new' && wasSuggested && !SCH.presetDate) {
    SCH.date = schNextOpenDate(artist);
    schSetMonth(SCH.date);
  }
  renderScheduleSheet();
}

function schPickDate(ymd) {
  const fromCalendar = document.activeElement?.classList.contains('i-scal-day');
  SCH.date = ymd; renderScheduleSheet();
  if (fromCalendar) document.querySelector(`#scheduleSheet [data-date="${ymd}"]`)?.focus({ preventScroll: true });
}
function schMonth(delta) {
  SCH.month = new Date(SCH.month.getFullYear(), SCH.month.getMonth() + delta, 1); renderScheduleSheet();
  document.querySelector(`#scheduleSheet [aria-label="${delta < 0 ? 'Previous' : 'Next'} month"]`)?.focus({ preventScroll: true });
}

// Editing a song that already has a date: show where it is now, not the next open slot.
function schCurrentMarkup() {
  const current = SCH.song.release_date;
  const state = releaseStatus(current, SCH.song?.is_uploaded);
  const label = state === 'Released' ? 'Out' : 'Scheduled';
  const n = daysFromToday(current);
  const when = n === 0 ? 'Out today' : relativeDays(current).replace(/^./, c => c.toUpperCase());
  return `<button class="i-suggest${SCH.date === current ? ' on' : ''}" type="button" onclick="schPickDate('${current}');schSetMonth('${current}');renderScheduleSheet()">
      <span><span class="k">${label} · current date</span><span class="d">${esc(formatDropDate(current))}</span></span>
      <span class="x">${esc(SCH.date === current ? when : 'Click to keep this date')}</span>
    </button>`;
}

function schSuggestMarkup() {
  if (SCH.mode === 'edit' && SCH.song?.release_date) return schCurrentMarkup();
  const next = schNextOpenDate(SCH.artist);
  if (!next) return '';
  const hasSlot = Number(schSlots()[SCH.artist] || 0) > 0;
  const optional = dateFromYmd(next)?.getDay() === 2;
  const others = schSlotArtists().filter(a => a !== SCH.artist).map(a => {
    const open = !schTaken(next).some(song => song.assigned_artist === a);
    return `${a}'s slot ${open ? 'is open' : 'is taken'}`;
  });
  return `<button class="i-suggest${SCH.date === next ? ' on' : ''}" type="button" onclick="schPickDate('${next}');schSetMonth('${next}');renderScheduleSheet()">
      <span><span class="k">${optional ? 'Optional Tuesday' : hasSlot ? 'Required Friday' : 'Friday'}${hasSlot ? ` · ${esc(SCH.artist)}` : ''}</span><span class="d">${esc(formatDropDate(next))}</span></span>
      <span class="x">${esc(others.join(' · ') || relativeDays(next))}</span>
    </button>`;
}

function schCalendarMarkup() {
  const month = SCH.month;
  const y = month.getFullYear(), m = month.getMonth();
  const first = new Date(y, m, 1).getDay();
  const len = new Date(y, m + 1, 0).getDate();
  const today = releaseToday();
  const slotArtists = schSlotArtists();
  let cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w, i) => `<div class="wd${i === 5 ? ' fri' : i === 2 ? ' tue' : ''}" aria-hidden="true">${w}</div>`).join('');
  for (let i = 0; i < first; i++) cells += '<span class="i-scal-day blank" aria-hidden="true"></span>';
  for (let day = 1; day <= len; day++) {
    const d = new Date(y, m, day);
    const ymd = ymdFromDate(d);
    const fri = d.getDay() === 5;
    const tue = d.getDay() === 2;
    const taken = schTaken(ymd);
    let slots = '';
    let aria = formatDropDate(ymd);
    if (fri || tue) {
      aria += fri ? ', required Friday' : ', optional Tuesday';
      const lines = slotArtists.map(artist => {
        const song = taken.find(s => s.assigned_artist === artist);
        const mine = !song && ymd === SCH.date && artist === SCH.artist;
        aria += `, ${artist} ${song ? 'taken by ' + song.title : mine ? 'this song' : 'open'}`;
        return `<span class="${song ? '' : 'open'}" style="--slot:${artistDot(artist)}">${song ? '✓ ' + esc(song.title) : mine ? '★ ' + esc(SCH.song.title) : esc(SCH_ARTIST_SHORT[artist] || artist) + ' open'}</span>`;
      });
      const extra = taken.filter(s => !slotArtists.includes(s.assigned_artist));
      extra.forEach(s => lines.push(`<span style="--slot:${artistDot(s.assigned_artist)}">✓ ${esc(s.title)}</span>`));
      slots = `<span class="i-slots">${lines.join('')}</span>`;
    } else if (taken.length) {
      slots = `<span class="i-slots">${taken.map(s => `<span style="--slot:${artistDot(s.assigned_artist)}">●</span>`).join('')}</span>`;
      aria += `, ${taken.length} release${taken.length === 1 ? '' : 's'}`;
    }
    const cls = ['i-scal-day', fri ? 'fri' : tue ? 'tue' : '', ymd < today ? 'past' : '', ymd === today ? 'today' : '', ymd === SCH.date ? 'sel' : ''].filter(Boolean).join(' ');
    cells += `<button class="${cls}" type="button" data-date="${ymd}" aria-label="${esc(aria)}" aria-pressed="${ymd === SCH.date}" onclick="schPickDate('${ymd}')"><span>${day}</span>${slots}</button>`;
  }
  return `<div>
      <div class="i-scal-head">
        <div class="m">${esc(month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))}</div>
        <div class="nav">
          <button type="button" aria-label="Previous month" onclick="schMonth(-1)">‹</button>
          <button type="button" aria-label="Next month" onclick="schMonth(1)">›</button>
        </div>
      </div>
      <div class="i-scal-scroll" role="region" tabindex="0" aria-label="Release dates; scroll horizontally in narrow windows"><div class="i-scal">${cells}</div></div>
      <div class="i-scal-foot">
        ${slotArtists.map(a => `<span><span class="i-dot" style="--dot:${artistDot(a)}"></span>${esc(SCH_ARTIST_SHORT[a] || a)} slot</span>`).join('')}
        <span>Friday required · Tuesday optional. Other dates still work.</span>
      </div>
    </div>`;
}

function schNoteText() {
  if (!SCH.song || !SCH.date) return '';
  const d = dateFromYmd(SCH.date);
  const notes = [];
  if (d?.getDay() === 2) {
    notes.push('Optional Tuesday release. Friday slots remain the weekly priority.');
    const friday = ymdFromDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 3));
    const need = Math.max(1, Number(schSlots()[SCH.artist] || 0));
    if (schTaken(friday).filter(song => song.assigned_artist === SCH.artist).length < need) {
      notes.push(`${SCH.artist}'s Friday slot on ${formatDropDate(friday)} still needs a song.`);
    }
  } else if (d && d.getDay() !== 5) notes.push(`That's a ${d.toLocaleDateString('en-US', { weekday: 'long' })}. Regular release days are Friday and optional Tuesday, but this works if you mean it.`);
  const same = schTaken(SCH.date).filter(song => song.assigned_artist === SCH.artist);
  if (same.length && Number(schSlots()[SCH.artist] || 0) > 0) {
    notes.push(`${SCH.artist} already has ${same.map(s => s.title).join(' and ')} on ${formatDropDate(SCH.date)}. Two ${SCH_ARTIST_SHORT[SCH.artist] || SCH.artist} songs that day?`);
  }
  if (SCH.date < releaseToday() && SCH.date !== SCH.song.release_date) notes.push(SCH.song.is_uploaded ? 'That date has already passed, so this goes straight to Out.' : 'That date has already passed. This stays in Planned until marked uploaded to DistroKid.');
  return notes.join(' ');
}

function schPrimaryLabel() {
  if (!SCH.song) return 'Pick a song';
  if (!SCH.date) return 'Pick a date';
  const unchanged = SCH.mode === 'edit' && SCH.date === (SCH.song.release_date || '') && SCH.artist === SCH.song.assigned_artist;
  return unchanged ? 'Done' : `${Number(SCH.song.is_uploaded) === 1 ? 'Schedule' : 'Plan'} for ${formatDropDate(SCH.date)}`;
}

function renderScheduleSheet() {
  let root = document.getElementById('scheduleSheet');
  const scrollTop = root?.querySelector('.i-sheet')?.scrollTop || 0;
  if (!root) {
    root = document.createElement('div');
    root.className = 'i-sheet-backdrop';
    root.id = 'scheduleSheet';
    root.addEventListener('mousedown', event => { if (event.target === root) closeScheduleSheet(); });
    document.body.appendChild(root);
    document.addEventListener('keydown', schKeydown, true);
  }
  const song = SCH.song;
  const note = schNoteText();
  const edit = SCH.mode === 'edit';
  root.innerHTML = `<section class="i-sheet" role="dialog" aria-modal="true" aria-labelledby="schTitle">
      <div class="i-sheet-head">
        <div>
          <h2 id="schTitle">${edit ? 'Edit release' : 'Schedule a release'}</h2>
          <p class="i-sheet-sub">Choose your release date. Songs stay in Planned until marked uploaded to DistroKid.</p>
        </div>
        <button class="i-icon-btn" type="button" aria-label="Close" onclick="closeScheduleSheet()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
        </button>
      </div>
      ${schSongBlock()}
      ${song ? schSuggestMarkup() : ''}
      ${note ? `<div class="i-note" role="status">${esc(note)}</div>` : ''}
      ${song ? schCalendarMarkup() : ''}
      <div class="i-sheet-foot">
        <div class="left">
          ${song && !edit ? '<button class="i-btn-ghost" type="button" onclick="saveSchedule(\'\')">Save to Planned (no date)</button>' : ''}
          ${song && edit && song.release_date ? '<button class="i-btn-ghost" type="button" onclick="saveSchedule(\'\')">Move to Planned</button>' : ''}
          ${song && edit ? `<button class="i-btn-ghost i-btn-danger" type="button" onclick="schRemove()">Remove from tracker</button>` : ''}
        </div>
        <div class="right">
          <button class="i-text-btn" type="button" onclick="closeScheduleSheet()">Cancel</button>
          <button class="i-btn-hot" type="button" ${song && SCH.date && !SCH.saving ? '' : 'disabled'} onclick="saveSchedule(SCH.date)">${esc(schPrimaryLabel())}</button>
        </div>
      </div>
    </section>`;
  const sheet = root.querySelector('.i-sheet');
  if (sheet) sheet.scrollTop = scrollTop;
}

async function schRemove() {
  if (!SCH.song) return;
  if (await removeFromReleaseTracker(SCH.song.id)) closeScheduleSheet();
}

async function saveSchedule(dateValue) {
  const song = SCH.song;
  if (!song || SCH.saving) return;
  const unchanged = SCH.mode === 'edit' && (dateValue || '') === (song.release_date || '') && SCH.artist === song.assigned_artist;
  if (unchanged) { closeScheduleSheet(); return; }
  SCH.saving = true;
  renderScheduleSheet();
  try {
    if (SCH.artist && SCH.artist !== song.assigned_artist) {
      if (!RENAMABLE_ARTISTS.has(SCH.artist)) throw new Error('This artist does not have a managed-library rename rule yet.');
      const assignment = await assignArtistWithRename(song.id, SCH.artist);
      if (!assignment) { SCH.saving = false; renderScheduleSheet(); return; }
    }
    if (SCH.mode === 'new') await trackSongRelease(song.id);
    await api(`/api/songs/${song.id}/release`, { method: 'PATCH', body: JSON.stringify({ release_date: dateValue || '' }) });
  } catch (error) {
    SCH.saving = false;
    renderScheduleSheet();
    showAppToast('Could not save: ' + error.message);
    return;
  }
  closeScheduleSheet();
  await finishReleaseSave(song, dateValue);
}

async function finishReleaseSave(song, dateValue) {
  const title = song.title;
  const id = song.id;
  R.selectedReleaseId=id;
  const releaseMonth=dateFromYmd(dateValue);
  if(releaseMonth)R.calMonth=new Date(releaseMonth.getFullYear(),releaseMonth.getMonth(),1);
  else if(typeof RELEASE_WORKSPACE!=='undefined')RELEASE_WORKSPACE.openGroups.add('undated');
  const librarySong = S.songs.find(s => s.id === id);
  if (librarySong) {
    Object.assign(librarySong, { release_tracking_enabled: 1, release_date: dateValue || null });
    const fresh = await loadDetail(id).catch(error => { console.warn('Could not refresh scheduled song details:', error); return null; });
    if (fresh) Object.assign(librarySong, fresh);
    renderList();
    if (S.selectedId === id) {
      const inner = document.getElementById('detailInner');
      const scrollTop = inner.scrollTop;
      renderDetail(librarySong);
      fitLibraryLyrics();
      inner.scrollTop = scrollTop;
    }
  }
  await loadReleases();
  if (document.getElementById('appRoot').classList.contains('release-mode')) {
    const status = releaseStatus(dateValue, song.is_uploaded);
    if (status !== R.status && R.status!=='All') setReleaseTimelineView(status);
    if (status === 'Released') R.showAllOut = true;
    renderReleaseBoard();
    const target = document.getElementById(`drop-${dateValue || 'planned'}`);
    if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); target.classList.add('flash'); setTimeout(() => target.classList.remove('flash'), 1600); }
  }
  showAppToast(dateValue ? `${title} ${Number(song.is_uploaded) === 1 ? 'scheduled' : 'planned'} for ${formatDropDate(dateValue)}` : `${title} saved to Planned`);
  if (document.getElementById('appRoot').classList.contains('release-mode')) {
    const compact=typeof releaseWorkspaceFocus==='function'?releaseWorkspaceFocus(id):null;
    if(!compact)(document.querySelector(`#releasePanel [data-song-surface-id="${id}"] .title`) || document.getElementById('releaseAddBtn'))?.focus({ preventScroll: true });
  }
  loadStats().catch(() => {});
}
