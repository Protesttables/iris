/* ─────────────────────────────────────────────────────
   Actions
───────────────────────────────────────────────────── */
async function selectSong(id) {
  S.selectedId = id;
  persistWorkspace();
  document.querySelectorAll('.i-lib-row').forEach(c =>
    c.classList.toggle('active', +c.dataset.id === id));
  openDetail();
  const inner = document.getElementById('detailInner');
  inner.innerHTML = `<div class="detail-scroll-content"><div class="detail-empty"><div>Loading…</div></div></div>`;
  const song = await loadDetail(id);
  if (S.selectedId !== id) return;
  renderDetail(song);
  requestAnimationFrame(() => {
    if (S.selectedId === id) fitLibraryLyrics({ reveal: true });
  });
}

async function sendToReleaseTracker(id, tracked = 0, button = null) {
  if (tracked) return openScheduleSheet({ songId: id });
  return sendToPlanned(id, button);
}

const plannedSavePending = new Set();
async function removeSongFromPlanned(id, button = null) {
  if (plannedSavePending.has(id)) return;
  plannedSavePending.add(id);
  if (button) button.disabled = true;
  let removed = false;
  try {
    const song = await loadDetail(id);
    if (!song.release_tracking_enabled || releaseStatus(song.release_date, song.is_uploaded) !== 'Unscheduled') {
      showAppToast('This song is no longer in Planned. Refresh its details.');
      return;
    }
    await untrackSongRelease(id);
    removed = true;
    const fresh = await loadDetail(id);
    const librarySong = S.songs.find(item => item.id === id);
    if (librarySong) Object.assign(librarySong, fresh);
    renderList();
    if (S.selectedId === id) {
      renderDetail(fresh);
      fitLibraryLyrics();
    }
    await loadReleases();
    loadStats().catch(() => {});
    showAppToast('Removed from Planned. The song stays in your library.');
  } catch (error) {
    showAppToast(removed ? 'Removed from Planned. Refresh Iris to see the update.' : 'Could not remove from Planned: ' + error.message);
  } finally {
    plannedSavePending.delete(id);
    if (button?.isConnected) button.disabled = false;
  }
}

async function sendToPlanned(id, button = null) {
  if (plannedSavePending.has(id)) return;
  plannedSavePending.add(id);
  if (button) button.disabled = true;
  let saved = false;
  try {
    const song = await loadDetail(id);
    if (song.release_tracking_enabled) {
      showAppToast(song.release_date ? 'This song is already scheduled. Use Change release date to move it to Planned.' : 'This song is already in Planned.');
      return;
    }
    await releasePlayerForFileMutation(id);
    await api(`/api/songs/${id}/release`, { method: 'PATCH', body: JSON.stringify({ release_date: '' }) });
    saved = true;
    await finishReleaseSave(song, '');
  } catch (error) {
    showAppToast(saved ? 'Saved to Planned. Refresh Iris to see the update.' : 'Could not send to Planned: ' + error.message);
  } finally {
    plannedSavePending.delete(id);
    if (button?.isConnected) button.disabled = false;
  }
}

async function toggleFav(e, id) {
  e.stopPropagation();
  const song = S.songs.find(s => s.id === id);
  if (!song) return;
  const newVal = song.is_favorite ? 0 : 1;
  song.is_favorite = newVal;
  await patchSong(id, { is_favorite: newVal });
  renderList();
  if (S.selectedId === id) {
    const btn = document.querySelector('.detail-star');
    if (btn) {
      btn.className = `detail-star${newVal ? ' on' : ''}`;
      btn.textContent = newVal ? '★' : '☆';
      btn.setAttribute('onclick', `toggleFavDetail(${id},${newVal})`);
    }
  }
  loadStats();
}

async function toggleFavDetail(id, cur) {
  const newVal = cur ? 0 : 1;
  await patchSong(id, { is_favorite: newVal });
  const song = S.songs.find(s => s.id === id);
  if (song) song.is_favorite = newVal;
  renderList();
  const updated = await loadDetail(id);
  renderDetail(updated);
  loadStats();
}

function toggleDD() {
  const dd = document.getElementById('artistDD');
  if (dd) dd.classList.toggle('open');
}

function toggleDetailOptions(event) {
  event.stopPropagation();
  const menu = document.getElementById('detailOptionsMenu');
  if (menu) menu.classList.toggle('open');
}

document.addEventListener('click', () => {
  const menu = document.getElementById('detailOptionsMenu');
  if (menu) menu.classList.remove('open');
});

async function reassign(e, id, artist) {
  e.stopPropagation();
  const dd = document.getElementById('artistDD');
  if (dd) dd.classList.remove('open');
  if (!RENAMABLE_ARTISTS.has(artist)) {
    alert('This artist does not have an active managed-library rename rule yet.');
    return;
  }
  const current = await loadDetail(id);
  if (!current || current.assigned_artist === artist) return;
  if (!confirm(`Assign “${current.title}” to ${artist}?\n\nThis will rename the linked managed-library audio file and any exact matching lyric sidecar.`)) return;
  try {
    const result = await assignArtistWithRename(id, artist);
    if (!result) return;
    const song = S.songs.find(s => s.id === id);
    if (song) Object.assign(song, result.song);
    renderList();
    renderDetail(result.song);
    loadStats();
  } catch (error) {
    alert(error.message);
  }
}

async function useSunoCandidate(songId, candidateId) {
  if (!confirm('Use this Suno version for this song and remove the other candidates?')) return;
  const updated = await applySunoCandidate(songId, candidateId);
  const song = S.songs.find(s => s.id === songId);
  if (song) {
    Object.assign(song, {
      title: updated.title,
      version: updated.version,
      style_description: updated.style_description,
      suno_candidate_count: updated.suno_candidate_count,
      missing_info: updated.missing_info,
    });
  }
  renderList();
  renderDetail(updated);
  loadStats();
}

async function deleteSunoCandidate(songId, candidateId) {
  if (!confirm('Delete this candidate from the review list?')) return;
  await removeSunoCandidate(candidateId);
  await renderSunoCandidates(songId);
}

async function handleDelete(id) {
  if (!confirm('Remove this song from the library?')) return;
  await removeSong(id);
  S.songs = S.songs.filter(s => s.id !== id);
  closeDetail();
  renderList();
  loadStats();
}

/* ─────────────────────────────────────────────────────
   Edit existing song
───────────────────────────────────────────────────── */
async function enterEditMode(id) {
  const song  = await loadDetail(id);
  const inner = document.getElementById('detailInner');
  const cfg   = ac(song.assigned_artist);
  inner.style.setProperty('--detail-accent', cfg.accent);

  inner.innerHTML = `<div class="detail-scroll-content">
    <h2 class="i-lib-d-title">Edit metadata</h2>
    <p class="i-note">Changes save to Iris. Title changes are queued for your next phone copy.</p>
    <div class="form-field">
      <label class="field-label" for="ef-title">Title</label>
      <input id="ef-title" class="field-input title-input" value="${esc(song.title)}" />
    </div>
    <div class="form-field">
      <label class="field-label">Artist</label>
      <select id="ef-artist" class="field-select">
        ${ALL_ARTISTS.map(a => `<option value="${a}"${a===song.assigned_artist?' selected':''}>${a}</option>`).join('')}
      </select>
    </div>
    <div class="form-field">
      <label class="field-label">Version</label>
      <input id="ef-version" class="field-input" value="${esc(song.version && song.version!=='Unknown' ? song.version : '')}" placeholder="e.g. v5" />
    </div>
    <div class="form-field">
      <label class="field-label">Account Made On</label>
      <input id="ef-source-account" class="field-input" value="${esc(cleanSourceAccount(song.source_account)||'')}" placeholder="e.g. protest_account" />
    </div>
    <div class="form-field">
      <label class="field-label">Style Description</label>
      <textarea id="ef-style" class="field-input" rows="4">${esc(cleanStyle(song.style_description))}</textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Suno URL</label>
      <input id="ef-suno-url" class="field-input" value="${esc(song.suno_url||'')}" />
    </div>
    <div class="form-field">
      <label class="field-label">Suno ID</label>
      <input id="ef-suno-id" class="field-input" value="${esc(song.suno_id||'')}" />
    </div>
    <div class="form-field">
      <label class="field-label">Suno Source Files</label>
      <textarea id="ef-suno-files" class="field-input" rows="2">${esc(song.suno_source_files||'')}</textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Suno Display Tags</label>
      <textarea id="ef-suno-tags" class="field-input" rows="2">${esc(song.suno_display_tags||'')}</textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Suno Import Batch</label>
      <input id="ef-suno-batch" class="field-input" value="${esc(song.suno_import_batch||'')}" />
    </div>
    <div class="form-field">
      <label class="field-label">Lyrics</label>
      <textarea id="ef-lyrics" class="field-input" rows="16" style="font-size:13px;line-height:1.7">${esc(song.lyrics||'')}</textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Assignment Note</label>
      <textarea id="ef-reason" class="field-input" rows="3">${esc(song.reason||'')}</textarea>
    </div>
    <div class="form-actions">
      <button class="btn-save" onclick="saveEdit(${id})">Save changes</button>
      <button class="btn-cancel" onclick="selectSong(${id})">Cancel</button>
    </div>
  </div>`;
}

async function saveEdit(id) {
  const current = await loadDetail(id);
  const assignedArtist = document.getElementById('ef-artist').value;
  const updates = {
    title:             document.getElementById('ef-title').value.trim(),
    assigned_artist:   assignedArtist,
    version:           document.getElementById('ef-version').value.trim() || 'Unknown',
    source_account:    document.getElementById('ef-source-account').value.trim(),
    style_description: document.getElementById('ef-style').value.trim(),
    suno_url:          document.getElementById('ef-suno-url').value.trim(),
    suno_id:           document.getElementById('ef-suno-id').value.trim(),
    suno_source_files: document.getElementById('ef-suno-files').value.trim(),
    suno_display_tags: document.getElementById('ef-suno-tags').value.trim(),
    suno_import_batch: document.getElementById('ef-suno-batch').value.trim(),
    lyrics:            document.getElementById('ef-lyrics').value.trim(),
    reason:            document.getElementById('ef-reason').value.trim(),
  };
  if (!updates.title) { alert('Title is required.'); return; }
  if (current && current.assigned_artist !== assignedArtist) {
    if (!RENAMABLE_ARTISTS.has(assignedArtist)) {
      alert('This artist does not have a managed-library rename rule yet.');
      return;
    }
    const assignment = await assignArtistWithRename(id, assignedArtist);
    if (!assignment) return;
    delete updates.assigned_artist;
  } else {
    delete updates.assigned_artist;
  }
  try {
    await patchSong(id, updates);
  } catch (error) {
    showAppToast('Metadata could not be saved: ' + error.message);
    return;
  }
  const song = S.songs.find(s => s.id === id);
  if (song) Object.assign(song, { title: updates.title, assigned_artist: assignedArtist, version: updates.version, source_account: updates.source_account, style_description: updates.style_description });
  renderList();
  loadStats();
  selectSong(id);
  showAppToast('Metadata saved in Iris. Sync your phone to check for updated copies.');
}

async function editReviewMetadata(id) {
  await setMode('library');
  await selectSong(id);
  await enterEditMode(id);
}

/* ─────────────────────────────────────────────────────
   Add new song
───────────────────────────────────────────────────── */
function showAddForm() {
  S.selectedId = null;
  document.querySelectorAll('.i-lib-row').forEach(c => c.classList.remove('active'));
  const preArtist = (S.artist !== 'all' && S.legacy !== 'only') ? S.artist : 'Unassigned';
  openDetail();
  const inner = document.getElementById('detailInner');
  inner.style.setProperty('--detail-accent', '#2a2a2a');
  inner.innerHTML = `<div class="detail-scroll-content">
    <div class="detail-title">New song</div>
    <div class="form-field">
      <label class="field-label">Title</label>
      <input id="nf-title" class="field-input title-input" placeholder="Song title" />
    </div>
    <div class="form-field">
      <label class="field-label">Artist</label>
      <select id="nf-artist" class="field-select">
        ${ALL_ARTISTS.map(a => `<option value="${a}"${a===preArtist?' selected':''}>${a}</option>`).join('')}
      </select>
    </div>
    <div class="form-field">
      <label class="field-label">Version</label>
      <input id="nf-version" class="field-input" placeholder="e.g. v5" />
    </div>
    <div class="form-field">
      <label class="field-label">Account Made On</label>
      <input id="nf-source-account" class="field-input" placeholder="e.g. protest_account" />
    </div>
    <div class="form-field">
      <label class="field-label">Style Description</label>
      <textarea id="nf-style" class="field-input" rows="4" placeholder="Genre, instruments, mood…"></textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Suno URL</label>
      <input id="nf-suno-url" class="field-input" placeholder="https://suno.com/song/..." />
    </div>
    <div class="form-field">
      <label class="field-label">Suno ID</label>
      <input id="nf-suno-id" class="field-input" />
    </div>
    <div class="form-field">
      <label class="field-label">Suno Source Files</label>
      <textarea id="nf-suno-files" class="field-input" rows="2"></textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Suno Display Tags</label>
      <textarea id="nf-suno-tags" class="field-input" rows="2"></textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Suno Import Batch</label>
      <input id="nf-suno-batch" class="field-input" />
    </div>
    <div class="form-field">
      <label class="field-label">Lyrics</label>
      <textarea id="nf-lyrics" class="field-input" rows="16" style="font-size:13px;line-height:1.7" placeholder="Paste lyrics here…"></textarea>
    </div>
    <div class="form-field">
      <label class="field-label">Assignment Note</label>
      <textarea id="nf-reason" class="field-input" rows="3" placeholder="Why this artist? (optional)"></textarea>
    </div>
    <div class="form-actions">
      <button class="btn-save" onclick="submitNewSong()">Add song</button>
      <button class="btn-cancel" onclick="closeDetail()">Cancel</button>
    </div>
  </div>`;
  document.getElementById('nf-title').focus();
}

async function submitNewSong() {
  const body = {
    title:             document.getElementById('nf-title').value.trim(),
    assigned_artist:   document.getElementById('nf-artist').value,
    version:           document.getElementById('nf-version').value.trim() || 'Unknown',
    source_account:    document.getElementById('nf-source-account').value.trim(),
    style_description: document.getElementById('nf-style').value.trim(),
    suno_url:          document.getElementById('nf-suno-url').value.trim(),
    suno_id:           document.getElementById('nf-suno-id').value.trim(),
    suno_source_files: document.getElementById('nf-suno-files').value.trim(),
    suno_display_tags: document.getElementById('nf-suno-tags').value.trim(),
    suno_import_batch: document.getElementById('nf-suno-batch').value.trim(),
    lyrics:            document.getElementById('nf-lyrics').value.trim(),
    reason:            document.getElementById('nf-reason').value.trim(),
  };
  if (!body.title) { alert('Title is required.'); return; }
  const created = await api('/api/songs', { method: 'POST', body: JSON.stringify(body) });
  await loadStats();
  await loadSongs(1, false);
  selectSong(created.id);
}
