/* ─────────────────────────────────────────────────
   Startup report: what the launch scan found on X:
   (new songs, lyrics attached, details filled, missing files)
───────────────────────────────────────────────── */

function startupReportNames(songs, total) {
  const names = (songs || []).slice(0, 4).map(song => `<span class="sr-song">${esc(song.title)}</span>`);
  const more = total - names.length;
  return names.join(', ') + (more > 0 ? ` <span class="sr-more">+${more} more</span>` : '');
}

function startupReportLines(r) {
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const lines = [];
  if (r.new_audio_count) lines.push(['new', `<b>${plural(r.new_audio_count, 'new song')}</b> in Review: ${startupReportNames(r.new_audio_songs, r.new_audio_count)}`]);
  if (r.new_info_count) lines.push(['new', `<b>${plural(r.new_info_count, 'new info file')}</b> with no audio yet: ${startupReportNames(r.new_info_songs, r.new_info_count)}`]);
  if (r.lyrics_attached) lines.push(['fill', `<b>${plural(r.lyrics_attached, 'song')}</b> got lyrics or style from files on X:`]);
  if (r.details_filled) lines.push(['fill', `<b>${plural(r.details_filled, 'song')}</b> had blank details filled from info files${r.artists_from_title ? ` (${r.artists_from_title} got their artist from the title)` : ''}`]);
  if (r.relinked) lines.push(['fill', `<b>${plural(r.relinked, 'moved audio file')}</b> re-linked`]);
  if (r.missing) lines.push(['warn', `<b>${plural(r.missing, 'audio file')}</b> went missing from X:`]);
  (r.errors || []).forEach(error => lines.push(['warn', esc(error)]));
  return lines;
}

function showStartupReport(r) {
  const lines = startupReportLines(r);
  if (!lines.length) return;
  document.getElementById('startupReport')?.remove();
  const card = document.createElement('aside');
  card.className = 'startup-report';
  card.id = 'startupReport';
  card.setAttribute('role', 'status');
  const when = r.finished_at ? new Date(r.finished_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  card.innerHTML = `
    <div class="sr-head"><span class="sr-title">Library scan</span><span class="sr-time">${esc(when)}</span></div>
    <ul class="sr-lines">${lines.map(([kind, html]) => `<li class="sr-${kind}">${html}</li>`).join('')}</ul>
    <div class="sr-actions"><button type="button" class="sr-dismiss">Got it</button></div>`;
  card.querySelector('.sr-dismiss').addEventListener('click', () => {
    card.remove();
    fetch('/api/startup_report/seen', { method: 'POST' }).catch(() => {});
  });
  document.body.appendChild(card);
}

async function pollStartupReport(attempt = 0) {
  let report;
  try { report = await api('/api/startup_report'); } catch { return; }
  if (report.status === 'running' && attempt < 200) {
    setTimeout(() => pollStartupReport(attempt + 1), 3000);
    return;
  }
  if (report.status !== 'done' || report.seen) return;
  if (attempt > 0) loadStats().catch(() => {});  // scan finished after the page loaded: refresh counts
  showStartupReport(report);
}
