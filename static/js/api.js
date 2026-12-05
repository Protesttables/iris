/* ─────────────────────────────────────────────────────
   API
───────────────────────────────────────────────────── */
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await res.json();
  if (!res.ok) {
    console.error('API error', res.status, path, data);
    const error = new Error((data && data.error) || 'API error ' + res.status);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

const H = { data: null, loading: false, scan: null, scanning: false };

function libraryScanMarkup() {
  const r = H.scan;
  const done = r && r.status === 'done';
  const when = r?.finished_at ? new Date(r.finished_at) : null;
  const took = r?.started_at && r?.finished_at ? Math.max(1, Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 1000)) : null;
  const whenText = H.scanning ? 'Checking every file on X:… about half a minute'
    : !r || r.status === 'none' ? 'No scan recorded yet. One runs every time Iris opens.'
    : r.status === 'running' ? 'The launch scan is still running.'
    : `Last scan ${when ? when.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}${took ? ` · took ${took}s` : ''}`;
  const found = done && (r.new_audio_count || r.new_info_count || r.lyrics_attached || r.details_filled || r.relinked || r.missing);
  const pill = H.scanning ? ['scanning', 'Scanning'] : found ? ['found', 'New finds'] : (r?.errors || []).length ? ['warn', 'Errors'] : ['clear', 'Nothing new'];
  const tile = (value, label, hint, tone) => {
    const n = Number(value || 0);
    return `<div class="i-scan-tile ${n ? tone : 'zero'}"><div class="n">${n.toLocaleString()}</div><div class="l">${label}</div><div class="h">${hint}</div></div>`;
  };
  const names = list => (list || []).slice(0, 6);
  const newSongs = done ? names(r.new_audio_songs) : [];
  const attached = done ? names(r.lyrics_attached_songs) : [];
  return `<section class="i-scan-card" aria-label="Last scan">
      <div class="i-scan-card-head">
        <span class="i-scan-pill ${pill[0]}">${pill[1]}</span>
        <span class="when">${esc(whenText)}</span>
        <span class="grow"></span>
        ${r?.files_scanned ? `<span class="files">${(r.files_scanned.audio || 0).toLocaleString()} audio · ${(r.files_scanned.info || 0).toLocaleString()} lyric and info files checked</span>` : ''}
      </div>
      ${H.scanning ? '<div class="i-scan-progress" aria-hidden="true"><span></span></div>' : ''}
      ${done ? `<div class="i-scan-tiles">
        ${tile(r.new_audio_count, 'New songs', 'Audio added to X:', 'green')}
        ${tile(r.new_info_count, 'New lyric files', 'Info with no audio yet', 'green')}
        ${tile(r.lyrics_attached, 'Lyrics attached', 'Filled blank lyrics', 'cyan')}
        ${tile(r.details_filled, 'Details filled', 'Style, version, link', 'cyan')}
        ${tile(r.relinked, 'Relinked', 'Moved files found again', 'cyan')}
        ${tile(r.missing, 'Went missing', 'Linked audio not on X:', 'amber')}
      </div>` : ''}
      ${(r?.errors || []).map(error => `<div class="i-note">${esc(error)}</div>`).join('')}
    </section>
    ${newSongs.length || attached.length ? `<section class="i-scan-finds">
      ${newSongs.length ? `<div class="i-scan-find green">
        <div class="hd"><span>${Number(r.new_audio_count).toLocaleString()} new song${r.new_audio_count === 1 ? '' : 's'}</span><button class="i-text-btn" type="button" onclick="openReviewQueue()">Review them →</button></div>
        ${newSongs.map(song => `<div class="it" style="--dot:${artistDot(song.artist)}"><span class="i-dot"></span><span class="t">${esc(song.title)}</span><span class="a">${esc(song.artist || 'Unassigned')}</span><span class="new">NEW</span></div>`).join('')}
        ${r.new_audio_count > newSongs.length ? `<div class="more">+${(r.new_audio_count - newSongs.length).toLocaleString()} more</div>` : ''}
      </div>` : ''}
      ${attached.length ? `<div class="i-scan-find cyan">
        <div class="hd"><span>Lyrics attached to ${Number(r.lyrics_attached).toLocaleString()} song${r.lyrics_attached === 1 ? '' : 's'}</span></div>
        ${attached.map(song => `<div class="it"><span class="t">${esc(song.title || song)}</span></div>`).join('')}
        <div class="more">Only blank lyrics get filled. Lyrics you already have are never overwritten.</div>
      </div>` : ''}
    </section>` : ''}`;
}

async function runLibraryScanNow() {
  if (H.scanning) return;
  H.scanning = true;
  renderLibraryHealth();
  try {
    H.scan = await api('/api/library_scan', { method: 'POST' });
    fetch('/api/startup_report/seen', { method: 'POST' }).catch(() => {});
    document.getElementById('startupReport')?.remove();
    loadStats().catch(() => {});
  } catch (error) {
    showAppToast('Scan failed: ' + error.message);
  } finally {
    H.scanning = false;
  }
  await loadLibraryHealth(true);
}

const HEALTH_LABELS = {
  missing_audio: ['Missing audio', 'A song points at a file that is not on X:'],
  missing_lyrics: ['Songs without lyric files', 'The audio is there but no lyric file sits beside it'],
  prefix_mismatch: ['Artist / filename mismatch', 'The file prefix (SP, PV, AV, N) disagrees with the artist'],
  missing_metadata: ['Missing details', 'No style, version or Suno link saved'],
  shared_audio: ['Two songs, one file', 'Two records point at the same audio file'],
  unlinked_audio: ['Audio with no song', 'A file on X: that Iris has no record for'],
  archived_media_missing: ['Archived songs missing media', 'An archived song whose file is gone'],
};

function toggleHealthCategory(key) {
  H.open = H.open || {};
  H.open[key] = !H.open[key];
  renderLibraryHealth();
}

function renderLibraryHealth() {
  const el = document.getElementById('healthContent');
  const data = H.data;
  const r = H.scan;
  const found = r && r.status === 'done' && (r.new_audio_count || r.new_info_count || r.lyrics_attached || r.missing);
  const headline = H.scanning ? 'Scanning X:…' : found
    ? (r.new_audio_count ? `${r.new_audio_count.toLocaleString()} new song${r.new_audio_count === 1 ? '' : 's'} found` : 'New finds')
    : 'All caught up';
  const head = `<header class="i-scan-head">
      <div>
        <div class="i-eyebrow">Library Scan</div>
        <h1 class="i-title">${esc(headline)}</h1>
        <p class="i-scan-sub">Iris checks your X: library every time it opens. New songs, new lyric files and anything that went missing show up here.</p>
      </div>
      <div class="i-scan-actions">
        <button class="i-scan-go" type="button" onclick="runLibraryScanNow()" ${H.scanning ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"></path><path d="M21 3v6h-6"></path></svg>${H.scanning ? 'Scanning…' : 'Scan now'}</button>
      </div>
    </header>`;
  if (!data) {
    el.innerHTML = head + libraryScanMarkup() + '<div class="i-scan-loading">Running the library checks…</div>';
    return;
  }
  H.open = H.open || {};
  const ambiguous = Number(r?.ambiguous_skipped || 0);
  const cards = data.categories.map(category => {
    const [label, hint] = HEALTH_LABELS[category.key] || [category.label, ''];
    const tone = category.count === 0 ? 'ok' : category.informational ? 'info' : 'warn';
    const open = Boolean(H.open[category.key]) && category.count > 0;
    const items = open ? category.items.map(issue => `<div class="i-check-item">
        <div class="tx"><span class="t">${esc(issue.title)}</span><span class="d">${esc(issue.artist || 'No artist')} · ${esc(issue.detail)}</span>${issue.path ? `<span class="p" title="${esc(issue.path)}">${esc(issue.path)}</span>` : ''}</div>
        ${issue.song_id ? `<button class="i-btn-ghost" type="button" onclick="openFileLocation(${issue.song_id})">Open file</button>` : ''}
      </div>`).join('') + (category.truncated ? '<div class="i-check-more">Showing the first 120.</div>' : '') : '';
    return `<div class="i-check ${tone}${open ? ' open' : ''}">
        <button type="button" class="i-check-head" aria-expanded="${open}" ${category.count ? `onclick="toggleHealthCategory('${category.key}')"` : 'disabled'}>
          <span class="ic" aria-hidden="true">${tone === 'ok' ? '✓' : tone === 'warn' ? '!' : 'i'}</span>
          <span class="tx"><span class="l">${esc(label)}</span><span class="h">${esc(hint)}</span></span>
          <span class="c">${category.count ? category.count.toLocaleString() : 'All clear'}</span>
        </button>
        ${open ? `<div class="i-check-items">${items}</div>` : ''}
      </div>`;
  }).join('') + (ambiguous ? `<div class="i-check info">
        <div class="i-check-head static">
          <span class="ic" aria-hidden="true">i</span>
          <span class="tx"><span class="l">Lyric files left alone</span><span class="h">They matched more than one song, so Iris did not guess</span></span>
          <span class="c">${ambiguous.toLocaleString()}</span>
        </div>
      </div>` : '');
  el.innerHTML = `${head}
    ${libraryScanMarkup()}
    <section class="i-checks" aria-label="Library checks">
      <div class="i-checks-head"><h2>Library checks</h2><span>Read-only. Nothing here changes a file or a decision. Checked ${esc(data.generated_at)}.</span></div>
      <div class="i-checks-grid">${cards}</div>
    </section>`;
}

async function loadLibraryHealth(force = false) {
  if (H.loading && !force) return;
  H.loading = true;
  renderLibraryHealth();
  try {
    H.scan = await api('/api/startup_report').catch(() => H.scan);
    H.data = await api('/api/library_health');
  } catch (error) {
    H.data = null;
    document.getElementById('healthContent').innerHTML = libraryScanMarkup() + `<div class="loading-msg">Could not run the library checks: ${esc(error.message)}</div>`;
  } finally {
    H.loading = false;
    if (H.data) renderLibraryHealth();
  }
}

async function openLibraryHealth() {
  closeDetail();
  closeReviewQueue();
  document.getElementById('appRoot').classList.remove('release-mode');
  document.body.classList.add('health-mode');
  document.body.classList.remove('review-open');
  document.querySelectorAll('.artist-btn, .workspace-btn').forEach(button => button.classList.remove('active'));
  document.getElementById('libraryHealthBtn').classList.add('active');
  await loadLibraryHealth();
  persistWorkspace();
}

function closeLibraryHealth() {
  document.body.classList.remove('health-mode');
  document.getElementById('libraryHealthBtn')?.classList.remove('active');
}

let _loadAbort = null;

async function loadSongs(page = 1, append = false) {
  syncLibraryMultiFilters();
  // For scroll appends: skip if already loading
  if (S.loading && append) return;

  // For fresh loads (search, filter, artist change): cancel any in-flight request
  if (!append) {
    if (_loadAbort) _loadAbort.abort();
    _loadAbort = new AbortController();
  }

  const signal = _loadAbort ? _loadAbort.signal : null;
  S.loading = true;

  try {
    const p = new URLSearchParams({
      artist: S.artist, artists: S.artists.join(','), versions: S.versions.join(','), states: S.states.join(','), search: S.search, sort: S.sort, added_recent: S.addedRecent,
      favorites: S.favOnly ? '1' : '0',
      missing_info: S.missingOnly ? '1' : '0',
      metadata_review: S.metadataOnly ? '1' : '0',
      standouts: S.standoutOnly ? '1' : S.keepOnly ? 'exclude' : '0',
      // When searching by title, ignore the legacy filter so results span all eras
      legacy: S.search ? '' : S.legacy,
      page,
      archive: S.archive === 'archived' ? 'only' : S.archive === 'all' ? 'all' : 'active',
      folder: S.folder,
      review: S.review,
      tracker: S.trackerOnly ? '1' : '0',
      no_lyrics: S.noLyrics ? '1' : '0',
    });
    const res = await fetch(`/api/songs?${p}`, signal ? { signal } : {});
    const data = await res.json();
    S.total = data.total;
    S.page  = page;
    S.songs = append ? [...S.songs, ...data.songs] : data.songs;
    if (!append) S.archiveSelection.clear();
    renderList();
    document.getElementById('resultCount').textContent = S.search
      ? `${data.total.toLocaleString()} result${data.total !== 1 ? 's' : ''}`
      : `${data.total.toLocaleString()} song${data.total !== 1 ? 's' : ''}`;
    persistWorkspace();
  } catch (e) {
    if (e.name !== 'AbortError') console.error('loadSongs failed:', e);
  } finally {
    S.loading = false;
    if (!signal?.aborted) observeSentinel();
    if (!append) hideStartupScreen();
  }
}

async function loadStats() {
  const data = await api('/api/stats');
  latestReviewStats = data;
  const allSongsTotal = data.folder_counts?.all_songs ?? data.folder_counts?.library ?? 0;
  const releaseTrackedCount = data.release_tracked || 0;
  document.getElementById('totalLabel').textContent =
    `${allSongsTotal.toLocaleString()} library songs · ${releaseTrackedCount} in Release Tracker`;
  const missingInfoEl = document.getElementById('cnt-missing-info');
  if (missingInfoEl) missingInfoEl.textContent = data.missing_info ? data.missing_info.toLocaleString() : '—';
  const archivedEl = document.getElementById('cnt-archived');
  if (archivedEl) archivedEl.textContent = data.archived ? data.archived.toLocaleString() : '0';
  const unreviewedEl = document.getElementById('cnt-unreviewed');
  if (unreviewedEl) unreviewedEl.textContent = Number(data.review_queue_total ?? data.folder_counts?.review_queue ?? data.unreviewed ?? 0).toLocaleString();
  const metadataReviewEl = document.getElementById('cnt-metadata-review');
  if (metadataReviewEl) metadataReviewEl.textContent = data.metadata_needs_review ? data.metadata_needs_review.toLocaleString() : '0';
  const activeCatalogEl = document.getElementById('cnt-active-catalog');
  if (activeCatalogEl) activeCatalogEl.textContent = data.active_catalog ? data.active_catalog.toLocaleString() : '0';
  const holdEl = document.getElementById('cnt-hold');
  if (holdEl) holdEl.textContent = data.hold ? data.hold.toLocaleString() : '0';
  const today = data.reviewed_today || {};
  const todayValues = [
    ['reviewTodayTotal', today.total], ['reviewTodayKeep', today.keep],
    ['reviewTodayMaybe', today.maybe], ['reviewTodayArchive', today.archive], ['reviewTodayTopTier', today.top_tier],
  ];
  todayValues.forEach(([id, value]) => {
    const el = document.getElementById(id);
    if (el) el.textContent = Number(value || 0).toLocaleString();
  });
  const allTime = data.reviewed_all_time || {};
  const allTimeValues = [
    ['reviewAllTimeTotal', allTime.total], ['reviewAllTimeKeep', allTime.keep],
    ['reviewAllTimeMaybe', allTime.maybe], ['reviewAllTimeArchive', allTime.archive], ['reviewAllTimeTopTier', allTime.top_tier],
  ];
  allTimeValues.forEach(([id, value]) => {
    const el = document.getElementById(id);
    if (el) el.textContent = Number(value || 0).toLocaleString();
  });
  if (typeof refreshReviewStats === 'function') refreshReviewStats();
  const allEl = document.getElementById('cnt-all');
  if (allEl) allEl.textContent = allSongsTotal.toLocaleString();
  for (const row of data.all_by_artist || []) {
    const countEl = document.getElementById(ARTIST_CONFIG[row.assigned_artist]?.cntId);
    if (countEl) countEl.textContent = row.count.toLocaleString();
  }
}

async function loadDetail(id) { return api(`/api/songs/${id}`); }
async function patchSong(id, body) {
  if ('is_standout' in body) await releasePlayerForFileMutation(id);
  return api(`/api/songs/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
}
async function removeSong(id) { return api(`/api/songs/${id}`, { method: 'DELETE' }); }
async function archiveSongs(songIds, reason) {
  await releasePlayerForFileMutation(songIds);
  return api('/api/songs/archive', { method: 'POST', body: JSON.stringify({ song_ids: songIds, reason }) });
}
async function restoreSongs(songIds) {
  await releasePlayerForFileMutation(songIds);
  return api('/api/songs/restore', { method: 'POST', body: JSON.stringify({ song_ids: songIds }) });
}
async function setReviewStatus(id, reviewStatus) {
  await releasePlayerForFileMutation(id);
  return api(`/api/songs/${id}/review`, { method: 'POST', body: JSON.stringify({ review_status: reviewStatus }) });
}
async function refreshReviewUndo() {
  Q.undo = await api('/api/review/undo');
  await rememberReviewDecision(Q.undo).catch(console.error);
  return Q.undo;
}

function reviewUndoMarkup(placement = '') {
  const compact = placement === 'review-undo-header';
  if (!['unreviewed', 'clean', 'metadata'].includes(Q.scope || 'unreviewed')) {
    return `<button class="review-undo-btn ${placement}" type="button" onclick="returnToReviewQueue()" title="Return to the default review queue"><span>←</span>Return to review queue</button>`;
  }
  if (!Q.undo?.available) return '';
  return `<button class="review-undo-btn ${placement}" type="button" onclick="undoLastReviewDecision()" title="Undo ${esc(Q.undo.label)}: ${esc(Q.undo.title)}"><span>←</span>Undo last decision${compact ? '' : ` <small>Undo ${esc(Q.undo.label)}</small>`}</button>`;
}

function reviewUndoneDecisionMarkup(song) {
  const previous = Q.undoneDecision;
  if (!previous || previous.songId !== song.id || previous.nextActionId !== (Q.undo?.action_id ?? null)) return '';
  return `<span class="i-review-undone-decision" role="status">Previous decision: <strong>${esc(previous.label)}</strong> <span>· undone</span></span>`;
}

function returnToReviewQueue() {
  if (playerSongId !== null) stopPlayer();
  Q.scope = 'unreviewed';
  Q.artist = 'all';
  Q.browserSearch = '';
  Q.listSearch = '';
  const artistSelect = document.getElementById('reviewQueueArtist');
  if (artistSelect) artistSelect.value = 'all';
  openReviewQueue();
}

function syncReviewUndoAction() {
  const button = document.querySelector('.review-undo-btn');
  if (!button) return;
  const scope = document.getElementById('reviewQueueScope')?.value || Q.scope || 'unreviewed';
  if (!['unreviewed', 'clean', 'metadata'].includes(scope)) {
    button.onclick = returnToReviewQueue;
    button.title = 'Return to the default review queue';
    button.innerHTML = '<span>←</span>Return to review queue';
  } else if (Q.undo?.available) {
    button.onclick = undoLastReviewDecision;
    button.title = `Undo ${Q.undo.label}: ${Q.undo.title}`;
    button.innerHTML = `<span>←</span>Undo last decision`;
  }
}

async function undoLastReviewDecision() {
  // Artist confirmation belongs to the song currently on screen. It must not
  // block returning to the previous decision, which replaces that screen.
  if (!Q.undo?.available || reviewArchivePending || reviewDecisionPending || reviewArtistPending) return;
  reviewArchivePending = true;
  const previous = Q.undo;
  try {
    await releasePlayerForFileMutation(previous.song_ids || [previous.primary_song_id]);
    const result = await api('/api/review/undo', {
      method: 'POST', body: JSON.stringify({ action_id: Q.undo.action_id }),
    });
    // Undo returns to a reviewable song silently; it never resumes playback.
    if (playerSongId !== null) stopPlayer();
    Q.undo = result.next;
    const labels = { keep: 'Keep', maybe: 'Revisit', standout_on: 'Fire', standout_off: 'Removed Fire', archive: 'Trash' };
    Q.undoneDecision = {
      songId: result.primary_song_id,
      label: labels[previous.action] || result.label || previous.label || 'Review decision',
      nextActionId: result.next?.action_id ?? null,
    };
    Q.view = 'lyrics';
    // A previous filter/artist may exclude the restored song. The queue loader
    // resolves the exact ID when necessary instead of showing an unrelated song.
    await loadReviewQueue({ autoplay: false, preferredSongId: result.primary_song_id });
    if (Q.recentDecisions) {
      const restored = Q.songs.find(song => song.id === result.primary_song_id);
      Q.recentDecisions = Q.recentDecisions.filter(song => song.id !== result.primary_song_id);
      if (restored && (restored.is_archived || restored.is_standout || ['active', 'hold'].includes(restored.review_status))) {
        Q.recentDecisions.push(restored);
      }
    }
    renderReviewQueue();
    await Promise.all([loadStats(), loadSongs(1, false)]);
  } catch (e) {
    alert(e.message);
    refreshReviewUndo().then(() => renderReviewQueue()).catch(console.error);
  } finally {
    reviewArchivePending = false;
  }
}
async function assignReviewArtist(id, artist, sharedAudioResolution = '') {
  return api(`/api/songs/${id}/review_artist`, {
    method: 'POST',
    body: JSON.stringify({ assigned_artist: artist, shared_audio_resolution: sharedAudioResolution }),
  });
}
// Once a song is in the Release Tracker (planned, scheduled or out) its artist is set.
const RELEASE_ARTIST_LOCK_TEXT = 'This song is in the Release Tracker, so its artist is locked. Remove it from the tracker first if the artist really needs to change.';
function artistLockedForRelease(song) {
  const current = (song?.assigned_artist || '').trim();
  return Boolean(song?.release_tracking_enabled) && current !== '' && current !== 'Unassigned';
}
async function assignArtistWithRename(id, artist) {
  const song = await loadDetail(id);
  if (!song || song.assigned_artist === artist) return { song };
  if (artistLockedForRelease(song)) throw new Error(RELEASE_ARTIST_LOCK_TEXT);
  const previousAudioPath = song.audio_file_path;
  await releasePlayerForFileMutation(id);
  try {
    return await assignReviewArtist(id, artist);
  } catch (error) {
    if (error.status !== 409 || error.data?.resolution_required !== 'assign_all') throw error;
    const resolution = await reviewSharedAudioBeforeArtistChange(song, error.data.shared_songs, artist);
    if (resolution !== 'assign_all') return null;
    await releasePlayerForFileMutation(id);
    const result = await assignReviewArtist(id, artist, resolution);
    result.previous_audio_path = previousAudioPath;
    return result;
  }
}
async function trackSongRelease(id) { return api(`/api/songs/${id}/release/track`, { method: 'POST' }); }
async function untrackSongRelease(id) { return api(`/api/songs/${id}/release`, { method: 'DELETE' }); }
async function loadSunoCandidates(id) { return api(`/api/songs/${id}/suno_candidates`); }
async function applySunoCandidate(id, candidateId) {
  return api(`/api/songs/${id}/suno_candidates/${candidateId}/apply`, {
    method: 'POST',
    body: JSON.stringify({ delete_others: true })
  });
}
async function removeSunoCandidate(candidateId) {
  return api(`/api/suno_candidates/${candidateId}`, { method: 'DELETE' });
}

function updateArchiveSelectionUI() {
  const count = S.archiveSelection.size;
  const bar = document.getElementById('archiveBulkBar');
  const toggle = document.getElementById('archiveSelectToggle');
  const action = document.getElementById('archiveBulkAction');
  const reason = document.getElementById('archiveReason');
  if (!bar || !toggle || !action || !reason) return;
  bar.classList.toggle('visible', S.archiveSelectionMode);
  toggle.classList.toggle('active', S.archiveSelectionMode);
  toggle.textContent = S.archiveSelectionMode ? 'Done' : 'Select';
  document.getElementById('archiveSelectionCount').textContent = `${count} selected`;
  const restoring = S.archive === 'archived';
  reason.style.display = restoring ? 'none' : '';
  action.classList.toggle('restore', restoring);
  action.textContent = restoring ? 'Restore selected' : 'Archive selected';
  action.disabled = count === 0;
}

function toggleArchiveSelection(songId, checked) {
  if (checked) S.archiveSelection.add(songId);
  else S.archiveSelection.delete(songId);
  renderList();
}

function toggleArchiveSelectionMode() {
  S.archiveSelectionMode = !S.archiveSelectionMode;
  S.archiveSelection.clear();
  renderList();
}

async function submitArchiveSelection() {
  const songIds = [...S.archiveSelection];
  if (!songIds.length) return;
  const restoring = S.archive === 'archived';
  const verb = restoring ? 'restore' : 'archive';
  if (!confirm(`${verb[0].toUpperCase() + verb.slice(1)} ${songIds.length} selected song${songIds.length === 1 ? '' : 's'}?`)) return;
  try {
    if (restoring) await restoreSongs(songIds);
    else await archiveSongs(songIds, document.getElementById('archiveReason').value);
    S.archiveSelection.clear();
    await loadStats();
    await loadSongs(1, false);
  } catch (e) {
    alert(e.message);
  }
}

async function archiveFromDetail(songId) {
  if (!confirm('Archive this song? It will stay recoverable in the Archive view.')) return;
  try {
    await archiveSongs([songId], 'Not for active catalog');
    closeDetail();
    await loadStats();
    await loadSongs(1, false);
  } catch (e) {
    alert(e.message);
  }
}

async function restoreFromDetail(songId) {
  if (!confirm('Restore this song to the active library?')) return;
  try {
    await restoreSongs([songId]);
    closeDetail();
    await loadStats();
    await loadSongs(1, false);
  } catch (e) {
    alert(e.message);
  }
}
