/* ─────────────────────────────────────────────────────
   Phone sync: favorites from the Local Music app on the
   phone become Fire in Iris; Iris Fire songs become phone favorites.
   Plug the phone in (USB debugging on) and it syncs on its
   own; the phone button in the Release Tracker syncs on demand.
───────────────────────────────────────────────────── */
const PHONE = { state: 'none', busy: false, syncedSerial: null, timer: 0, last: null, result: null,
  inventory: null, trashCount: 0, trash: [], copy: null, open: false };

function phoneSyncSummaryLines(result = PHONE.result || PHONE.last?.details) {
  if (!result) return [];
  const lines = [];
  const count = (value, label) => { if (value) lines.push(`${value} ${label}`); };
  count(result.added?.length, 'favorites added to Fire');
  count(result.favorites_updated?.length, 'existing songs marked favorite');
  count(result.phone_favorites_added, 'Iris Fire songs marked favorite on phone');
  count(result.favorite_sync_errors?.length, 'phone favorite updates waiting — see details');
  if (result.library_refreshed) lines.push('Phone library refreshed automatically');
  const volumePending = Number(result.volume_check_pending || 0);
  if (result.volume_check_status === 'queued') lines.push(`${volumePending} new or changed songs queued for volume matching`);
  if (result.volume_check_status === 'waiting_for_charging') lines.push(`${volumePending} songs will be checked for volume matching when the phone is charging`);
  if (result.volume_check_status === 'up_to_date') lines.push('Volume measurements are up to date');
  if (result.volume_check_status === 'disabled') lines.push('Automatic volume checks are off because Match volumes is off on the phone');
  if (result.volume_check_status === 'failed') lines.push('Automatic volume check could not start — sync again to retry');
  count(result.library_refresh_errors?.length, 'phone library refresh failed — sync again to retry');
  if (result.library_refresh_supported === false) lines.push('Update the phone app to refresh its library automatically');
  if (result.phone_favorites_supported === false) lines.push('Phone app update needed to sync Iris Fire favorites');
  if (!result.added?.length && !result.favorites_updated?.length) lines.push('No new favorites');
  lines.push(result.trash ? `${result.trash} phone trash decisions waiting for you` : 'No phone trash decisions waiting');
  count(result.check?.length, 'ambiguous matches held for your choice');
  count(result.unmatched?.length, 'phone favorites not found in Iris');
  count(result.skipped?.length, 'favorites skipped — see details');
  count(result.archived_removed?.length, 'archived files removed from phone');
  count(result.archive_remove_errors?.length, 'archived files could not be removed');
  count(result.titles_updated?.length, 'song titles updated on phone');
  count(result.title_update_errors?.length, 'title updates waiting — see details');
  count(result.songs_updated, 'songs updated with desktop titles and lyrics');
  count(result.song_update_errors?.length, 'song changes waiting — see details');
  count(result.inventory?.changed_ids?.length, 'changed audio files ready to update');
  count(result.dates_updated, 'song dates synced from desktop');
  count(result.date_sync_errors?.length, 'date matches waiting — see details');
  count(result.inventory?.missing, 'songs still need copying to phone');
  count(result.inventory?.waiting_rescan, 'copied songs waiting for a phone rescan');
  return lines;
}

function phoneSyncNotice(title, lines = [], attention = false) {
  let notice = document.getElementById('phoneSyncNotice');
  if (!notice) {
    notice = document.createElement('section');
    notice.id = 'phoneSyncNotice'; notice.className = 'i-phone-sync-notice';
    notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite');
    document.body.appendChild(notice);
  }
  notice.hidden = false;
  notice.classList.toggle('attention', attention);
  notice.innerHTML = `<div class="phone-sync-notice-head"><strong>${esc(title)}</strong><button type="button" aria-label="Dismiss phone sync result" onclick="document.getElementById('phoneSyncNotice').hidden=true">×</button></div>
    ${lines.map(line => `<p>${esc(line)}</p>`).join('')}
    <button type="button" class="i-btn-ghost" onclick="event.stopPropagation();phoneShowSyncDetails()">View phone details</button>`;
}

function phoneShowSyncDetails() {
  const notice = document.getElementById('phoneSyncNotice');
  if (notice) notice.hidden = true;
  if (!PHONE.open) togglePhonePanel();
  else renderPhonePanel();
}

function phoneSyncResultMarkup() {
  const result = PHONE.result || PHONE.last?.details;
  if (!result) return '';
  const details = [
    ...(result.check || []).map(item => `Ambiguous: ${item.phone_name}. Candidates: ${(item.candidates || []).map(song => `${song.title} (${song.file || `song #${song.id}`})`).join(' / ')}`),
    ...(result.unmatched || []).map(name => `Not found: ${name}`),
    ...(result.skipped || []).map(song => `Skipped: ${song.title} — ${song.reason}`),
    ...(result.archive_remove_errors || []).map(song => `Removal failed: ${song.title} — ${song.error}`),
    ...(result.title_update_errors || []).map(song => `Title update: ${song.title} — ${song.error}`),
    ...(result.song_update_errors || []).map(song => `Song update: ${song.title} — ${song.error}`),
    ...(result.date_sync_errors || []).map(song => `Date sync: ${song.title} — ${song.error}`),
    ...(result.favorite_sync_errors || []).map(song => `Phone favorites: ${song.title} — ${song.error}`),
    ...(result.library_refresh_errors || []).map(song => `Phone library: ${song.error}`),
  ];
  return `<div class="sec phone-sync-result"><div class="k">Last sync result</div>
    ${phoneSyncSummaryLines(result).map(line => `<p class="m">${esc(line)}</p>`).join('')}
    ${details.length ? `<details open><summary>Needs attention · ${details.length}</summary>${details.map(line => `<p class="m">${esc(line)}</p>`).join('')}</details>` : ''}</div>`;
}

function phoneButtonUpdate() {
  const btn = document.getElementById('phoneSyncBtn');
  if (!btn) return;
  btn.dataset.state = PHONE.busy ? 'busy' : PHONE.state;
  const tips = {
    ready: 'Phone connected. Open sync results and decisions.',
    unauthorized: 'Phone connected but locked out. Unlock it and tap Allow on the USB debugging prompt.',
    none: 'Plug your phone in (USB debugging on) to sync favorites.',
    no_adb: 'adb was not found on this PC, so phone sync is unavailable.',
    error: 'Phone check failed.',
    busy: 'Syncing phone favorites, trash and library…',
  };
  let tip = tips[PHONE.busy ? 'busy' : PHONE.state] || tips.none;
  if (PHONE.last?.at) tip += `\nLast sync: ${new Date(PHONE.last.at).toLocaleString()} · ${PHONE.last.added} added`;
  btn.title = tip;
  btn.setAttribute('aria-label', tip);
  const badge = document.getElementById('phoneBadge');
  if (badge) { badge.hidden = !PHONE.trashCount; badge.textContent = PHONE.trashCount; }
}

async function phonePoll() {
  try {
    const status = await api('/api/phone_sync/status');
    const was = PHONE.state;
    PHONE.state = status.state;
    PHONE.last = status.last || PHONE.last;
    PHONE.inventory = status.inventory;
    PHONE.trashCount = status.trash_count || 0;
    const wasCopying = PHONE.copy?.running;
    PHONE.copy = status.copy;
    if (wasCopying && !PHONE.copy?.running) phoneCopyFinished();
    if (status.state === 'ready' && was !== 'ready' && PHONE.syncedSerial !== status.serial) {
      PHONE.syncedSerial = status.serial;   // once per plug-in
      runPhoneSync(false);
    }
    if (status.state !== 'ready') PHONE.syncedSerial = null;
    if (status.state === 'unauthorized' && was !== 'unauthorized') phoneSyncNotice('Phone needs permission', ['Unlock it and tap Allow for USB debugging.'], true);
  } catch (_) {
    PHONE.state = 'error';
  }
  phoneButtonUpdate();
  clearTimeout(PHONE.timer);
  if (PHONE.open) renderPhonePanel();
  PHONE.timer = setTimeout(phonePoll, PHONE.copy?.running ? 2000 : PHONE.state === 'no_adb' ? 60000 : 8000);
}

async function runPhoneSync(manual) {
  if (PHONE.busy) return;
  if (manual && PHONE.state !== 'ready') {
    phoneButtonUpdate();
    showAppToast(document.getElementById('phoneSyncBtn')?.title.split('\n')[0] || 'Phone not connected');
    return;
  }
  PHONE.busy = true;
  phoneButtonUpdate();
  phoneSyncNotice('Phone connected — syncing…', ['Checking favorites, phone trash, song changes and library dates.']);
  try {
    const result = await api('/api/phone_sync', { method: 'POST', body: '{}' });
    PHONE.result = result;
    PHONE.last = result.last;
    PHONE.inventory = result.inventory;
    PHONE.trashCount = result.trash || 0;
    const attention = result.trash || result.check?.length || result.unmatched?.length || result.archive_remove_errors?.length || result.title_update_errors?.length || result.song_update_errors?.length || result.date_sync_errors?.length || result.favorite_sync_errors?.length || result.library_refresh_errors?.length || result.volume_check_status === 'failed' || result.phone_favorites_supported === false;
    phoneSyncNotice('Phone sync complete', phoneSyncSummaryLines(result), !!attention);
    if (PHONE.open) renderPhonePanel();
    const added = result.added.length;
    const archivedRemoved = result.archived_removed?.length || 0;
    const archiveRemoveErrors = result.archive_remove_errors?.length || 0;
    const extras = [
      result.trash ? `${result.trash} trashed waiting for you` : '',
      result.inventory?.missing ? `${result.inventory.missing} songs missing on phone` : '',
      archivedRemoved ? `${archivedRemoved} archived song${archivedRemoved === 1 ? '' : 's'} removed from phone` : '',
      archiveRemoveErrors ? `${archiveRemoveErrors} archived file${archiveRemoveErrors === 1 ? '' : 's'} could not be removed` : '',
    ].filter(Boolean).join(' · ');
    showAppToast((added
      ? `Phone synced: ${added} favorite${added === 1 ? '' : 's'} added to Fire`
      : `Phone synced: no new favorites`) + (extras ? ` · ${extras}` : ''));
    if (PHONE.open) loadPhoneTrash();
    if (typeof loadReleases === 'function') {
      try {
      await loadReleases();
      if (added && typeof setReleaseTimelineView === 'function') {
        setReleaseTimelineView('Unscheduled');
        renderReleaseBoard();
      }
      } catch (_) { showAppToast('Phone synced. Refresh Releases to see its changes.'); }
    }
    if (result.inventory?.changed_ids?.length && !PHONE.copy?.running) {
      try {
        PHONE.copy = await api('/api/phone/copy', {method:'POST', body:JSON.stringify({changed_only:true})});
        phoneSyncNotice('Updating changed audio on phone', [
          `${PHONE.copy.total} changed song${PHONE.copy.total === 1 ? '' : 's'} will be replaced. Keep the phone connected.`,
        ]);
      } catch (error) {
        phoneSyncNotice('Song info synced; audio updates are waiting', [error.message, 'Open phone details to retry.'], true);
      }
    }
  } catch (error) {
    showAppToast('Phone sync failed: ' + error.message);
    phoneSyncNotice('Phone sync failed', [error.message, 'Open phone details to try again.'], true);
  } finally {
    PHONE.busy = false;
    phoneButtonUpdate();
    if (PHONE.open) renderPhonePanel();
  }
}

// Planned tab note: what the last sync did, including songs it couldn't match.
function phoneSyncNoteMarkup() {
  const r = PHONE.result;
  if (!r || (!r.added.length && !r.unmatched.length && !r.skipped.length && !(r.check || []).length &&
      !(r.archived_removed || []).length && !(r.archive_remove_errors || []).length)) return '';
  const list = (items, fmt) => items.slice(0, 12).map(fmt).join(', ') + (items.length > 12 ? `, +${items.length - 12} more` : '');
  return `<section class="i-phone-note" aria-label="Last phone sync">
      <div class="h"><b>From your phone</b><button type="button" class="x" aria-label="Dismiss" onclick="PHONE.result=null;renderReleaseBoard()">×</button></div>
      ${r.added.length ? `<p><span class="ok">${r.added.length} added as Fire:</span> ${esc(list(r.added, s => s.title))}</p>` : ''}
      ${r.skipped.length ? `<p><span class="meh">${r.skipped.length} skipped:</span> ${esc(list(r.skipped, s => `${s.title} (${s.reason})`))}</p>` : ''}
      ${(r.check || []).length ? `<p><span class="meh">${r.check.length} ambiguous favorite${r.check.length === 1 ? '' : 's'} held for your choice:</span> ${esc(list(r.check, c => `${c.phone_name} (${(c.candidates || []).map(x => `${x.title} — ${x.file || `song #${x.id}`}`).join(' / ')})`))}. Nothing was added for these until the takes are distinguishable.</p>` : ''}
      ${(r.archived_removed || []).length ? `<p><span class="ok">${r.archived_removed.length} archived files removed from the phone:</span> ${esc(list(r.archived_removed, s => s.title))}</p>` : ''}
      ${(r.archive_remove_errors || []).length ? `<p><span class="bad">${r.archive_remove_errors.length} archived files were not removed:</span> ${esc(list(r.archive_remove_errors, e => `${e.title} (${e.error})`))}</p>` : ''}
      ${r.unmatched.length ? `<p><span class="bad">${r.unmatched.length} not found in Iris:</span> ${esc(list(r.unmatched, n => n))}</p>` : ''}
    </section>`;
}

/* ── Phone panel: sync, what's missing on the phone, trashed-on-phone list ── */
function togglePhonePanel(event) {
  event?.stopPropagation();
  PHONE.open = !PHONE.open;
  const panel = document.getElementById('phonePanel');
  document.getElementById('phoneSyncBtn')?.setAttribute('aria-expanded', String(PHONE.open));
  if (!panel) return;
  panel.hidden = !PHONE.open;
  if (PHONE.open) { renderPhonePanel(); loadPhoneTrash(); }
}
document.addEventListener('click', event => {
  if (!PHONE.open) return;
  const panel = document.getElementById('phonePanel');
  if (panel && !panel.contains(event.target) && !event.target.closest('#phoneSyncBtn')) togglePhonePanel();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && PHONE.open) togglePhonePanel(); });

async function loadPhoneTrash() {
  try {
    PHONE.trash = (await api('/api/phone/trash')).songs || [];
    PHONE.trashCount = PHONE.trash.length;
  } catch (_) { /* keep the last list */ }
  phoneButtonUpdate();
  if (PHONE.open) renderPhonePanel();
}

function phoneStateText() {
  return {
    ready: 'Connected', unauthorized: 'Tap Allow on the phone', none: 'Not plugged in',
    no_adb: 'adb not found on this PC', error: 'Check failed',
  }[PHONE.state] || 'Not plugged in';
}

function renderPhonePanel() {
  const el = document.getElementById('phonePanel');
  if (!el || el.hidden) return;
  const inv = PHONE.inventory;
  const copy = PHONE.copy;
  const ready = PHONE.state === 'ready';
  const last = PHONE.last?.at ? new Date(PHONE.last.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never';
  let library = '<p class="m">Sync once with the phone plugged in to see what is on it.</p>';
  if (copy?.running) {
    const pct = copy.total ? Math.round(copy.done / copy.total * 100) : 0;
    library = `<p class="m">Copying ${copy.done} of ${copy.total} as FLAC${copy.current ? ` · <span class="cur">${esc(copy.current)}</span>` : ''}</p>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <button type="button" class="i-btn-ghost sm" onclick="phoneCopyCancel()">Stop after this song</button>`;
  } else if (inv) {
    library = `<p class="m"><b>${inv.on_phone}</b> of ${inv.wanted} library + copyright songs on your phone.</p>
      ${inv.waiting_rescan ? `<p class="m warn">${inv.waiting_rescan} copied and waiting for the phone library to refresh. Tap Sync now to retry; older phone app versions need an update for automatic refresh.</p>` : ''}
      ${inv.missing ? `<button type="button" class="i-btn-hot sm" ${ready ? '' : 'disabled'} onclick="phoneCopyStart()">Copy ${inv.missing} to phone as FLAC</button>` : inv.waiting_rescan ? '<p class="m">No more files need copying. The library refresh is pending.</p>' : '<p class="ok">Everything is on the phone.</p>'}
      ${copy?.finished_at && copy.errors?.length ? `<p class="bad">${copy.errors.length} failed last time. Reason: ${esc(copy.errors[0].error)}</p>
        <p class="m dim">${esc(copy.errors.map(e => e.title).join(', '))}</p>` : ''}`;
  }
  const trash = PHONE.trash || [];
  const archivable = trash.filter(s => !s.tracked);
  const trashRows = trash.map(song => `
      <div class="row" style="--dot:${artistDot(song.assigned_artist)}">
        ${song.audio_file_present ? `<button class="i-play sm" type="button" aria-label="Play ${esc(song.title)}" onclick="phonePlay(${song.id})">${SVG_PLAY}</button>` : '<span></span>'}
        <div class="b"><button class="t" type="button" onclick="openSongSheet(${song.id})">${esc(song.title)}</button>
          <div class="a"><span class="i-dot"></span>${esc(song.assigned_artist || 'Unassigned')}${song.is_standout ? ' · Fire' : ''}${song.guessed ? ' · matched by title' : ''}</div></div>
        ${song.tracked ? '<span class="lock" title="In the Release Tracker. Remove it there first if you really want it gone.">In tracker</span>'
          : `<button type="button" class="i-btn-ghost sm danger" onclick="phoneTrashArchive([${song.id}])">Archive</button>`}
        <button type="button" class="i-btn-ghost sm" title="Keep it in Iris" onclick="phoneTrashKeep(${song.id})">Keep</button>
      </div>`).join('');
  el.innerHTML = `
    <div class="sec head"><div><div class="k">Phone</div><div class="s ${PHONE.state}">${esc(phoneStateText())}</div></div>
      <button type="button" class="i-btn-ghost sm" ${ready && !PHONE.busy ? '' : 'disabled'} onclick="runPhoneSync(true)">${PHONE.busy ? 'Syncing…' : 'Sync now'}</button></div>
    <p class="m dim">Last sync ${esc(last)}. Favorites go to Fire. Add releases manually.</p>
    ${phoneSyncResultMarkup()}
    <div class="sec"><div class="k">Library on phone</div>${library}</div>
    <div class="sec"><div class="k">Trashed on phone <span class="n">${trash.length}</span></div>
      ${trash.length ? `<p class="m dim">Nothing is archived until you say so. Restoring a song on the phone takes it off this list.</p>
        <div class="list">${trashRows}</div>
        ${archivable.length > 1 ? `<button type="button" class="i-btn-ghost sm danger" onclick="phoneTrashArchive(${JSON.stringify(archivable.map(s => s.id))})">Archive all ${archivable.length}</button>` : ''}`
        : '<p class="m dim">Nothing trashed on the phone.</p>'}
    </div>`;
}

function phonePlay(id) {
  const song = (PHONE.trash || []).find(s => s.id === id);
  if (song) playAudio(song.id, song.title, song.assigned_artist, song);
}

async function phoneTrashArchive(ids) {
  if (!ids.length) return;
  if (ids.length > 1 && !window.confirm(`Archive ${ids.length} songs you trashed on the phone? Their WAVs move to Archive/Music. You can restore them from the Library's Archived tab.`)) return;
  try {
    const result = await archiveSongs(ids, 'Trashed on phone');
    showAppToast(`Archived ${result.archived} song${result.archived === 1 ? '' : 's'}`);
  } catch (error) {
    showAppToast('Archive failed: ' + error.message);
  }
  await loadPhoneTrash();
}

async function phoneTrashKeep(id) {
  try { await api(`/api/phone/trash/${id}/keep`, { method: 'POST', body: '{}' }); } catch (error) { showAppToast(error.message); }
  await loadPhoneTrash();
}

async function phoneCopyStart() {
  try {
    PHONE.copy = await api('/api/phone/copy', { method: 'POST', body: '{}' });
    showAppToast(`Copying ${PHONE.copy.total} songs to your phone. Keep it plugged in.`);
  } catch (error) {
    showAppToast('Copy failed: ' + error.message);
  }
  renderPhonePanel();
  clearTimeout(PHONE.timer);
  PHONE.timer = setTimeout(phonePoll, 1500);
}

async function phoneCopyCancel() {
  try { PHONE.copy = await api('/api/phone/copy', { method: 'DELETE' }); } catch (_) { /* ignore */ }
  renderPhonePanel();
}

function phoneCopyFinished() {
  const c = PHONE.copy || {};
  const ok = (c.done || 0) - (c.errors?.length || 0);
  const volume = c.volume_check_status === 'queued' ? ` ${c.volume_check_pending} songs queued for volume matching.` : c.volume_check_status === 'waiting_for_charging' ? ' Volume checks will start when the phone is charging.' : c.volume_check_status === 'failed' ? ' Volume checks could not start; sync again to retry.' : '';
  const ending = c.library_refreshed ? 'Phone library refreshed automatically.' + volume : c.library_refresh_errors?.length ? 'Phone library refresh failed; Sync now to retry.' : 'Update the phone app for automatic library refresh.';
  showAppToast(`Copied ${ok} song${ok === 1 ? '' : 's'} to your phone${c.errors?.length ? `, ${c.errors.length} failed` : ''}. ${ending}`);
  if (!c.library_refreshed) runPhoneSync(false);
}

setTimeout(phonePoll, 2500);
setTimeout(loadPhoneTrash, 3000);
