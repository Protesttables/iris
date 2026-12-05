/* ─────────────────────────────────────────────────────
   Render: song list
───────────────────────────────────────────────────── */
function renderList() {
  const el = document.getElementById('songList');
  if (typeof renderLibraryFilters === 'function') renderLibraryFilters();
  if (!S.songs.length) {
    el.innerHTML = `<div class="i-empty i-lib-none"><h2>No songs here</h2><p>${S.search ? 'Nothing matches that search.' : 'Try another tab or clear a filter.'}</p></div><div id="scrollSentinel"></div>`;
    observeSentinel();
    updateArchiveSelectionUI();
    return;
  }
  el.innerHTML = S.songs.map(libraryRowMarkup).join('') + '<div id="scrollSentinel"></div>';
  el.querySelectorAll('.i-lib-row').forEach(row => {
    row.addEventListener('click', () => selectSong(+row.dataset.id));
    row.addEventListener('keydown', event => {
      if (event.target !== row || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      selectSong(+row.dataset.id);
    });
  });
  observeSentinel();
  updateArchiveSelectionUI();
  refreshPlayButtonStates();
}

/* ─────────────────────────────────────────────────────
   Infinite scroll
───────────────────────────────────────────────────── */
let scrollObserver = null;

function observeSentinel() {
  if (scrollObserver) scrollObserver.disconnect();
  const sentinel = document.getElementById('scrollSentinel');
  if (!sentinel) return;
  // The Library scrolls as a whole in narrow windows; the list scrolls inside
  // it on desktop. A shared ancestor observes both without eagerly paging.
  const listEl = document.getElementById('libraryPanel');
  scrollObserver = new IntersectionObserver(entries => {
    if (entries[0].isIntersecting && S.songs.length < S.total && !S.loading) {
      loadSongs(S.page + 1, true);
    }
  }, { root: listEl, rootMargin: '200px' });
  scrollObserver.observe(sentinel);
}

/* ─────────────────────────────────────────────────────
   Render: detail panel
───────────────────────────────────────────────────── */
function openDetail() {
  document.getElementById('appRoot').classList.add('detail-open');
}

function closeDetail() {
  const selectedId = S.selectedId;
  document.getElementById('appRoot').classList.remove('detail-open');
  S.selectedId = null;
  document.querySelectorAll('.i-lib-row').forEach(c => c.classList.remove('active'));
  const inner = document.getElementById('detailInner');
  delete inner.dataset.songSurfaceId;
  inner.style.removeProperty('--detail-accent');
  inner.innerHTML = libraryDetailEmpty();
  document.querySelector(`.i-lib-row[data-id="${selectedId}"]`)?.focus({ preventScroll: true });
}

function renderDetail(song) {
  const inner = document.getElementById('detailInner');
  const style = cleanStyle(song.style_description);
  const src   = cleanSourceAccount(song.source_account);
  const missing = missingFields(song);
  inner.dataset.songSurfaceId = song.id;
  inner.style.setProperty('--detail-accent', artistDot(song.assigned_artist));

  // Cache raw text for click-to-copy
  _copyCache = { title: song.title, style: style, lyrics: song.lyrics || '' };

  const locked = artistLockedForRelease(song);
  const inPlanned = song.release_tracking_enabled && releaseStatus(song.release_date, song.is_uploaded) === 'Unscheduled';
  const copyright = libraryIsCopyright(song);
  const playable = song.audio_file_present || (copyright && song.audio_file_path);
  const version = song.version && song.version !== 'Unknown' ? song.version : 'Unknown version';
  const tracker = !song.release_tracking_enabled ? 'Not in Release Tracker'
    : !song.release_date || Number(song.is_uploaded) !== 1 ? `Planned release${song.release_date ? ' · ' + formatDropDate(song.release_date) : ''}`
    : song.release_date <= localTodayString() ? `Out ${formatDropDate(song.release_date)}` : `Scheduled ${formatDropDate(song.release_date)}`;
  const [statusLabel] = libraryStatus(song);
  const decision = song.is_standout ? 'fire' : song.review_status === 'active' ? 'active' : song.review_status === 'hold' ? 'hold' : '';
  const copyBtn = (field, label, enabled) => `<button class="i-copy i-copy-sm" type="button" ${enabled ? '' : 'disabled'} onclick="copySongField(${song.id}, '${field}', event)">${SVG_COPY_ICON}<span><span class="lbl">${label}</span></span></button>`;
  const raw = stripKnownContamination(song.lyrics || '');

  inner.innerHTML = `
    <div class="i-lib-detail" style="--dot:${artistDot(song.assigned_artist)}">
      <div class="i-lib-d-top">
        ${coverThumbMarkup(song, 'sheet')}
        <div class="body">
          <div class="artist">
            ${locked ? `<span class="i-dot glow"></span>${esc(song.assigned_artist)} <span class="i-lock-chip" title="${esc(RELEASE_ARTIST_LOCK_TEXT)}">${SVG_LOCK} Locked</span>`
              : `<div class="artist-badge-wrap i-menu-wrap">
                  <button type="button" class="i-lib-artist-btn" onclick="event.stopPropagation();toggleDD()" aria-haspopup="true"><span class="i-dot glow"></span>${esc(song.assigned_artist || 'Unassigned')} <span aria-hidden="true">▾</span></button>
                  <div class="artist-dropdown i-menu" id="artistDD">
                    ${ALL_ARTISTS.map(a => `<button type="button" ${a === song.assigned_artist ? 'disabled' : `onclick="reassign(event,${song.id},'${esc(a)}')"`} style="--dot:${artistDot(a)}"><span class="i-dot"></span>${esc(a)}${a === song.assigned_artist ? ' · current' : ''}</button>`).join('')}
                  </div>
                </div>`}
          </div>
          <h2 class="i-lib-d-title">${esc(song.title)}</h2>
          <div class="i-lib-d-meta">${esc(version)} · ${esc(tracker)}${song.explicit ? ' · <span class="i-chip-explicit">EXPLICIT</span>' : ''}</div>
          <div class="i-lib-d-meta">Added: ${formatIrisRecordedDate(song.first_seen_at)}${song.review_status === 'hold' ? ` · Revisit since: ${formatIrisRecordedDate(song.needs_review_since_at)}` : ''}</div>
          <div class="i-lib-d-meta i-lib-saved-decision">${decision || song.is_archived ? `Saved decision: ${esc(statusLabel)}` : 'No review decision saved'}${song.reviewed_at ? ` · Reviewed: ${formatIrisRecordedDate(song.reviewed_at)}` : ''}</div>
        </div>
      </div>

      ${copyright ? '<div class="i-note">Copyright issue. Excluded from All Songs, Review and Releases.</div>'
        : song.is_archived ? `<div class="i-note">In Trash${song.archive_reason ? `: ${esc(song.archive_reason)}` : ''}.</div>` : ''}

      <div class="i-lib-copies">${copyBtn('title', 'Title', true)}${copyBtn('style', 'Style', Boolean(style))}${copyBtn('lyrics', 'Lyrics', Boolean(raw))}</div>

      <div class="i-lib-d-actions">
        <button class="i-btn-ghost" type="button" onclick="enterEditMode(${song.id})">Edit metadata</button>
        ${song.is_archived || copyright ? '' : song.release_artifacts
          ? '<button class="i-btn-ghost" type="button" disabled title="Remove the artifact flag before adding this song to the Release Tracker">Blocked by artifacts</button>'
          : `<button class="${inPlanned ? 'i-btn-ghost' : 'i-btn-hot i-btn-sm'} release-plan-btn" type="button" title="${inPlanned ? 'Remove from Planned; keep the song in your library' : !song.release_tracking_enabled ? 'Add directly to Planned in the Release Tracker' : 'Change release date'}" onclick="${inPlanned ? `removeSongFromPlanned(${song.id},this)` : `sendToReleaseTracker(${song.id}, ${song.release_tracking_enabled ? 1 : 0}, this)`}">${inPlanned ? 'Remove from Planned' : song.release_tracking_enabled ? 'Change release date' : 'Send to Release Tracker'}</button>`}
        ${playable ? `<button class="i-play solid" data-id="${song.id}" data-title="${esc(song.title)}" data-artist="${esc(song.assigned_artist)}" type="button" aria-label="Play ${esc(song.title)}" onclick="detailPlay(this)">${SVG_PLAY}</button>` : ''}
        ${song.audio_file_present && !copyright ? `<button class="i-btn-ghost" type="button" onclick="openLibrarySongInReview(${song.id})">Open in Review</button>` : ''}
        ${playable ? `<button class="i-btn-ghost" type="button" onclick="openFileLocation(${song.id})">Show in folder</button>` : ''}
        ${playable ? `<button class="i-btn-ghost" type="button" onclick="openStudio(${song.id})">Open in Studio</button>` : ''}
        <div class="detail-options-wrap i-menu-wrap">
          <button class="i-icon-btn i-icon-sm" type="button" onclick="toggleDetailOptions(event)" aria-label="More song options">${SVG_MORE}</button>
          <div class="detail-options-menu i-menu" id="detailOptionsMenu" onclick="event.stopPropagation()">
            ${inPlanned ? `<button type="button" onclick="toggleDetailOptions(event);openReleaseEditor(${song.id})">${song.release_date ? 'Change release date' : 'Schedule release'}</button>` : ''}
            <button type="button" onclick="enterEditMode(${song.id})">Edit song</button>
            <button type="button" class="artifact-flag-btn" data-artifact-id="${song.id}" aria-pressed="${!!song.release_artifacts}" onclick="toggleReleaseArtifacts(${song.id},this)">${song.release_artifacts ? 'Clear artifacts flag' : 'Flag audio artifacts'}</button>
            <hr />
            <button type="button" class="danger" onclick="handleDelete(${song.id})">Remove from library</button>
          </div>
        </div>
      </div>
      ${song.release_artifacts ? '<div class="i-note">Audio artifacts flagged. Clear the flag before release.</div>' : ''}

      <section class="i-lib-panel i-lib-lyrics-panel" aria-label="Lyrics">
        <div class="i-ss-head"><h3>Lyrics</h3>
          ${raw ? `<div class="i-seg" role="group" aria-label="Lyrics view">
            <button type="button" aria-pressed="${LIB_DETAIL.lyricsMode === 'dk'}" onclick="LIB_DETAIL.lyricsMode='dk';renderDetailLyrics()">DistroKid</button>
            <button type="button" aria-pressed="${LIB_DETAIL.lyricsMode === 'original'}" onclick="LIB_DETAIL.lyricsMode='original';renderDetailLyrics()">Original</button>
          </div>` : ''}
        </div>
        <div class="i-lyrics-copy-surface">${lyricsCopyButton('copyLibraryLyrics', Boolean(raw))}<pre class="i-ss-lyrics" id="lyricsEl"></pre></div>
        ${raw ? '' : '<p class="i-ss-empty">No lyrics saved.</p>'}
      </section>

      <section class="i-lib-panel" aria-label="Style">
        <div class="i-ss-head"><h3>Style</h3></div>
        ${style ? `<p class="i-ss-style">${esc(style)}</p>` : '<p class="i-ss-empty">No style saved.</p>'}
      </section>

      <details class="i-lib-panel i-lib-more">
        <summary>File &amp; source</summary>
        <dl>
          ${src ? `<div><dt>Account</dt><dd>${esc(src)}</dd></div>` : ''}
          <div><dt>Status</dt><dd>${esc(statusLabel)}</dd></div>
          ${missing.length ? `<div><dt>Missing</dt><dd>${esc(missing.join(', '))}</dd></div>` : ''}
          ${song.audio_file_path ? `<div><dt>File</dt><dd class="path">${esc(song.audio_file_path)}</dd></div>` : song.audio_file_name ? `<div><dt>File</dt><dd>${esc(song.audio_file_name)}</dd></div>` : ''}
          ${song.audio_file_last_seen ? `<div><dt>Last seen</dt><dd>${esc(song.audio_file_last_seen)}</dd></div>` : ''}
          ${song.suno_url ? `<div><dt>Suno</dt><dd><a href="${esc(song.suno_url)}" target="_blank" rel="noreferrer">Open on Suno</a></dd></div>` : ''}
          ${song.reason ? `<div><dt>Why this artist</dt><dd>${esc(song.reason)}</dd></div>` : ''}
        </dl>
        <div class="section" id="sunoCandidateSection" style="display:none">
          <div class="section-label">Suno match candidates</div>
          <div class="section-text" id="sunoCandidateList"></div>
        </div>
        <hr class="divider" id="sunoCandidateDivider" style="display:none" />
      </details>
    </div>`;
  renderDetailLyrics();
  renderSunoCandidates(song.id);
  refreshPlayButtonStates();
}

const LIB_DETAIL = { lyricsMode: 'dk' };
function fitLibraryLyrics({ reveal = false } = {}) {
  const inner = document.getElementById('detailInner');
  const panel = inner?.querySelector('.i-lib-lyrics-panel');
  const lyrics = panel?.querySelector('#lyricsEl');
  if (!inner?.clientHeight || !panel || !lyrics) return;
  const overhead = lyrics.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  const bottomPadding = parseFloat(getComputedStyle(panel).paddingBottom) || 0;
  inner.style.setProperty('--library-lyrics-max-height', `${Math.max(64, inner.clientHeight - overhead - bottomPadding - 24)}px`);
  if (reveal) {
    lyrics.scrollTop = 0;
    inner.scrollTop += panel.getBoundingClientRect().top - inner.getBoundingClientRect().top - 12;
  }
}
window.addEventListener('resize', () => requestAnimationFrame(() => fitLibraryLyrics()));

function copyLibraryLyrics(event) {
  const raw = stripKnownContamination(_copyCache.lyrics || '');
  const text = LIB_DETAIL.lyricsMode === 'dk' ? toDistroKidsLyrics(raw) : raw;
  if (text.trim()) copyToClipboard(text, event);
}

function renderDetailLyrics() {
  const el = document.getElementById('lyricsEl');
  if (!el) return;
  const raw = stripKnownContamination(_copyCache.lyrics || '');
  el.hidden = !raw;
  el.innerHTML = highlightExplicit(LIB_DETAIL.lyricsMode === 'dk' ? toDistroKidsLyrics(raw) : raw);
  el.closest('.i-lib-panel')?.querySelectorAll('.i-seg button').forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0) === (LIB_DETAIL.lyricsMode === 'dk'))));
}

async function renderSunoCandidates(songId) {
  const section = document.getElementById('sunoCandidateSection');
  const divider = document.getElementById('sunoCandidateDivider');
  const list = document.getElementById('sunoCandidateList');
  if (!section || !list) return;

  let candidates = [];
  try { candidates = await loadSunoCandidates(songId); }
  catch (e) { console.error('candidate load failed', e); return; }

  if (!candidates.length) {
    section.style.display = 'none';
    if (divider) divider.style.display = 'none';
    list.innerHTML = '';
    return;
  }

  section.style.display = '';
  if (divider) divider.style.display = '';
  list.innerHTML = candidates.map(c => {
    const style = c.style_description ? esc(c.style_description.slice(0, 220)) : 'No style found';
    const dur = c.duration ? `${Number(c.duration).toFixed(2)}s` : 'duration unknown';
    return `<div class="candidate-card">
      <div class="candidate-title">${esc(c.suno_title || c.suno_id)}${c.is_selected ? ' Â· selected' : ''}</div>
      <div class="candidate-meta">
        ${c.suno_url ? `<a href="${esc(c.suno_url)}" target="_blank" rel="noreferrer">${esc(c.suno_url)}</a><br>` : ''}
        ${esc(c.suno_id)} Â· ${esc(dur)} Â· ${esc(c.confidence || 'candidate')}<br>
        ${esc(c.match_reason || '')}
      </div>
      <div class="candidate-style">${style}</div>
      <div class="candidate-actions">
        <button class="candidate-btn" onclick="useSunoCandidate(${songId},${c.id})">Use this version</button>
        <button class="candidate-btn candidate-danger" onclick="deleteSunoCandidate(${songId},${c.id})">Delete candidate</button>
      </div>
    </div>`;
  }).join('');
  refreshPlayButtonStates();
}

function formatLyrics(raw) {
  return raw.split('\n').map(line => {
    const t = line.trim();
    if (/^\[.+\]$/.test(t)) return `<div class="lyric-header">${esc(t.slice(1,-1))}</div>`;
    if (t === '') return `<div class="lyric-gap"></div>`;
    return `<div class="lyric-line">${esc(t)}</div>`;
  }).join('');
}
