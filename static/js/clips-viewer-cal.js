/* Clip viewer calendar: highlights the selected clip's release day and lets you assign clips to days. */
const CLIPS_CAL = { sel:null, month:null, dragging:null, pending:null };
/* Release tiers: 0 out this week, 1 upcoming (with urgency), 2 already out, 3 no date */
const _clipsRelMemo = new Map();
function clipsReleaseInfo(date) {
  const k = `${date}|${CLIPS.viewerDay || ''}|${clipsDay(clipsNow())}`;
  let v = _clipsRelMemo.get(k);
  if (!v) { if (_clipsRelMemo.size > 400) _clipsRelMemo.clear(); v = clipsReleaseInfoRaw(date); _clipsRelMemo.set(k, v); }
  return v;
}
function clipsReleaseInfoRaw(date) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { tier: 3 };
  const today = clipsDay(clipsNow());
  if (date > today) {
    const days = Math.round((new Date(date + 'T12:00') - new Date(today + 'T12:00')) / 864e5);
    return { tier: 1, days, level: days <= 3 ? 'urgent' : days <= 7 ? 'soon' : days <= 14 ? 'later' : '' };
  }
  if (clipsInViewerWeek(date)) return { tier: 0 };
  const age = Math.round((new Date(today + 'T12:00') - new Date(date + 'T12:00')) / 864e5);
  return { tier: 2, age, old: age <= 14 ? 1 : age <= 30 ? 2 : 0 };
}
function clipsReleaseCls(date, kind) {
  const i = clipsReleaseInfo(date), cg = kind === 'cg';
  if (i.tier === 0) return cg ? 'cg-week' : 'wk';
  if (i.tier === 1 && i.level) return `${cg ? 'cg-up' : 'up'} up-${i.level}`;
  if (i.tier === 2 && i.old) return `${cg ? 'cg-old' : 'old'} old-${i.old}`;
  return '';
}
function clipsReleaseTag(date) {
  const i = clipsReleaseInfo(date);
  if (i.tier === 0) return 'Out this week';
  if (i.tier === 1 && i.level) return i.days === 1 ? 'Out tomorrow' : `Out in ${i.days} days`;
  return '';
}
let _clipsWeekMemo = { k: '', v: null };
function clipsViewerWeek() {
  const k = `${CLIPS.viewerDay || ''}|${clipsDay(clipsNow())}`;
  if (_clipsWeekMemo.k !== k) _clipsWeekMemo = { k, v: clipsViewerWeekRaw() };
  return _clipsWeekMemo.v;
}
function clipsViewerWeekRaw() {
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(CLIPS.viewerDay || '') ? CLIPS.viewerDay : clipsDay(clipsNow());
  const a = new Date(anchor + 'T12:00'), pad = n => String(n).padStart(2, '0'), days = [];
  for (let i = 0; i < 7; i++) { const d = new Date(a.getFullYear(), a.getMonth(), a.getDate() - a.getDay() + i, 12); days.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`); }
  return { days, anchor };
}
function clipsInViewerWeek(day) { return !!day && clipsViewerWeek().days.includes(String(day).slice(0, 10)); }
function clipsGoViewerDay(event, day) {
  event?.stopPropagation();
  CLIPS.viewerDay = day; CLIPS_CAL.month = day.slice(0, 7); CLIPS_CAL.pending = null;
  clipsSetView('videos');
}
const CLIPS_CAL_DEFAULT = ['youtube','tiktok','x'];
function clipsCalMonthOf(day) { return String(day || clipsNow()).slice(0,7); }
function clipsCalSelectedEntry() {
  const s = CLIPS_CAL.sel; if (!s) return null;
  const clip = clipById(s.clipId); if (!clip) return null;
  const video = clip.videos?.find(v => v.id === s.videoId) || null;
  return { clip, video };
}
function clipsCalDaysFor(test) {
  const days = new Set();
  for (const { clip, video } of clipsGalleryEntries()) {
    if (!test(clip, video)) continue;
    for (const key of Object.keys(CLIP_PLATFORMS)) {
      const p = video.posts?.[key];
      if (p && (p.state === 'posted' || p.state === 'scheduled') && (p.scheduled_at || p.posted_at)) days.add(clipsDay(p.scheduled_at || p.posted_at));
    }
  }
  return days;
}
function clipsCalFirstMonth(days) { const first = [...days].sort()[0]; return first ? first.slice(0, 7) : null; }
function clipsCalFocusSong(songId) {
  if (CLIPS_CAL.sel && clipById(CLIPS_CAL.sel.clipId)?.song_id !== songId) CLIPS_CAL.sel = null;
  CLIPS_CAL.pending = null;
  const m = clipsCalFirstMonth(clipsCalDaysFor(c => c.song_id === songId));
  const rel = clipsGalleryEntries().find(e => e.clip.song_id === songId)?.clip.song_release_date;
  CLIPS_CAL.month = m || (rel && /^\d{4}-\d{2}-\d{2}$/.test(rel) ? rel.slice(0, 7) : CLIPS_CAL.month);
}
function clipsCalEvents() {
  const map = new Map();
  for (const { clip, video } of clipsGalleryEntries()) {
    for (const key of Object.keys(CLIP_PLATFORMS)) {
      const p = video.posts?.[key];
      if (!p || (p.state !== 'posted' && p.state !== 'scheduled')) continue;
      const when = p.scheduled_at || p.posted_at; if (!when) continue;
      const day = clipsDay(when);
      const entryKey = `${clip.id}:${video.id ?? 'clip'}`;
      if (!map.has(day)) map.set(day, new Map());
      map.get(day).set(entryKey, { clip, video });
    }
  }
  return map;
}
function clipsCalHtml() {
  const sel = clipsCalSelectedEntry();
  const releaseDay = sel?.clip.song_release_date && /^\d{4}-\d{2}-\d{2}$/.test(sel.clip.song_release_date) ? sel.clip.song_release_date : '';
  const songId = sel ? sel.clip.song_id : (CLIPS.galleryGrouped ? CLIPS.viewerSongId : null);
  const songDays = songId != null ? clipsCalDaysFor(c => c.song_id === songId) : new Set();
  const selDays = sel ? clipsCalDaysFor((c, v) => c.id === sel.clip.id && (v.id ?? null) === (sel.video?.id ?? null)) : new Set();
  const month = CLIPS_CAL.month || clipsCalFirstMonth(selDays) || clipsCalMonthOf(releaseDay);
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1), count = new Date(y, m, 0).getDate(), lead = first.getDay();
  const events = clipsCalEvents(), today = clipsDay(clipsNow());
  const pad = n => String(n).padStart(2, '0');
  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cvc-day blank"></div>';
  for (let d = 1; d <= count; d++) {
    const day = `${y}-${pad(m)}-${pad(d)}`, list = [...(events.get(day)?.values() || [])];
    const pills = list.slice(0, 3).map(({ clip, video }) => `<span class="cvc-pill" style="--artist:${clipsArtistColor(clip.artist || 'Unassigned')}" title="${esc(clip.title)} · ${esc(video.name)}"><span class="cvc-t">${esc(clip.title)}</span><em class="cvc-x" role="button" aria-label="Remove ${esc(clip.title)} from this day" title="Remove from this day" onclick="event.stopPropagation();clipsCalRemove(${clip.id},${video.id ?? 'null'},'${day}')">&times;</em></span>`).join('') + (list.length > 3 ? `<span class="cvc-more">+${list.length - 3} more</span>` : '');
    const wk = clipsViewerWeek(), cls = ['cvc-day', wk.days.includes(day) ? 'wk' : '', wk.anchor === day && CLIPS.viewerDay ? 'chosen' : '', day === releaseDay ? 'release' : '', CLIPS_CAL.pending?.day === day ? 'pending' : '', selDays.has(day) ? 'sched' : '', songDays.has(day) ? 'songsched' : '', day === today ? 'today' : '', sel ? 'pick' : ''].filter(Boolean).join(' ');
    cells += `<button type="button" class="${cls}" data-day="${day}" onclick="clipsCalDay('${day}')" ondragover="event.preventDefault();this.classList.add('over')" ondragleave="this.classList.remove('over')" ondrop="clipsCalDrop(event,'${day}')"><b>${d}</b>${day === releaseDay ? '<i class="cvc-rel">RELEASE</i>' : ''}${selDays.has(day) ? '<i class="cvc-sch">SCHEDULED</i>' : ''}${pills}</button>`;
  }
  const label = first.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const pend = CLIPS_CAL.pending, pc = pend && clipById(pend.clipId);
  const bar = pc
    ? `<div class="cvc-sel confirm"><span>Schedule <b>${esc(pc.title)}</b> on <b>${esc(new Date(pend.day + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</b>? YouTube, TikTok and X.</span><span class="cvc-btns"><button type="button" class="i-btn-hot" onclick="clipsCalConfirm()">Schedule</button><button type="button" class="i-btn-ghost" onclick="clipsCalCancel()">Cancel</button></span></div>`
    : sel
    ? `<div class="cvc-sel"><b>${esc(sel.clip.title)}</b><span>${esc(sel.video?.name || '')}</span><small>${releaseDay ? 'Releases ' + esc(new Date(releaseDay + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })) : 'No release date'}</small></div>`
    : '<div class="cvc-sel idle">Click a clip to see its release day. Click a day, or drag a clip onto it, to schedule YouTube, TikTok and X.</div>';
  return `<aside id="clipsViewerCal" class="cvc" aria-label="Posting calendar"><div class="cvc-head"><h3>${esc(label)}</h3><small class="cvc-week">Week of ${esc(new Date(clipsViewerWeek().days[0] + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric' }))}</small><span><button type="button" class="i-btn-ghost" aria-label="Previous month" onclick="clipsCalMove(-1)">&#8249;</button><button type="button" class="i-btn-ghost" aria-label="Next month" onclick="clipsCalMove(1)">&#8250;</button></span></div>${bar}<div class="cvc-dow">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => `<i>${d}</i>`).join('')}</div><div class="cvc-grid">${cells}</div></aside>`;
}
function clipsCalRefresh() {
  const node = document.getElementById('clipsViewerCal'); if (node) node.outerHTML = clipsCalHtml();
  document.querySelectorAll('.cg-card[data-gallery-key]').forEach(c => c.classList.toggle('cal-sel', !!CLIPS_CAL.sel && c.dataset.galleryKey === `${CLIPS_CAL.sel.clipId}:${CLIPS_CAL.sel.videoId ?? 'clip'}`));
}
function clipsCalMove(step) {
  const sel = clipsCalSelectedEntry();
  const [y, m] = (CLIPS_CAL.month || clipsCalMonthOf(sel?.clip.song_release_date)).split('-').map(Number);
  const d = new Date(y, m - 1 + step, 1);
  CLIPS_CAL.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  clipsCalRefresh();
}
function clipsCalSelect(clipId, videoId) {
  if (CLIPS_CAL.sel?.clipId !== clipId || (CLIPS_CAL.sel?.videoId ?? null) !== (videoId ?? null)) CLIPS_CAL.pending = null;
  CLIPS_CAL.sel = { clipId, videoId };
  const rel = clipById(clipId)?.song_release_date;
  const own = clipsCalFirstMonth(clipsCalDaysFor((c, v) => c.id === clipId && (v.id ?? null) === (videoId ?? null)));
  CLIPS_CAL.month = own || (rel && /^\d{4}-\d{2}-\d{2}$/.test(rel) ? clipsCalMonthOf(rel) : (CLIPS_CAL.month || clipsCalMonthOf()));
  clipsCalRefresh();
}
function clipsCalDay(day) {
  if (!CLIPS_CAL.sel) return;
  CLIPS_CAL.pending = { ...CLIPS_CAL.sel, day };
  clipsCalRefresh();
}
function clipsCalConfirm() {
  const p = CLIPS_CAL.pending; CLIPS_CAL.pending = null;
  if (p) clipsCalAssign(p.clipId, p.videoId, p.day);
  clipsCalRefresh();
}
function clipsCalCancel() { CLIPS_CAL.pending = null; clipsCalRefresh(); }
function clipsCalDrop(event, day) {
  event.preventDefault(); event.currentTarget.classList.remove('over');
  const s = CLIPS_CAL.dragging || CLIPS_CAL.sel; CLIPS_CAL.dragging = null;
  if (s) { CLIPS_CAL.pending = { clipId: s.clipId, videoId: s.videoId, day }; clipsCalRefresh(); }
}
function clipsCalAssign(clipId, videoId, day) {
  const clip = clipById(clipId); if (!clip) return;
  const time = (CLIPS_AUTO.lastDate || '').slice(11) || '19:00';
  for (const key of CLIPS_CAL_DEFAULT) {
    const entry = clipsAutoEntry('post', key, clipId, videoId); if (!entry) continue;
    entry.payload.state = 'posted';
    if (!entry.payload.posted_at) entry.payload.posted_at = clipsNow();
    entry.payload.scheduled_at = `${day}T${(entry.payload.scheduled_at || '').slice(11) || time}`;
    clipsAutoQueue(entry, 0);
  }
  CLIPS_AUTO.lastDate = `${day}T${time}`;
}
document.addEventListener('click', e => {
  const card = e.target.closest?.('.cg-card[data-clip]');
  if (card && !e.target.closest('.cg-used,.cg-star')) clipsCalSelect(+card.dataset.clip, card.dataset.video === 'null' ? null : +card.dataset.video);
}, true);
document.addEventListener('dragstart', e => {
  const card = e.target.closest?.('.cg-card[data-clip]'); if (!card) return;
  CLIPS_CAL.dragging = { clipId: +card.dataset.clip, videoId: card.dataset.video === 'null' ? null : +card.dataset.video };
  clipsCalSelect(CLIPS_CAL.dragging.clipId, CLIPS_CAL.dragging.videoId);
  try { e.dataTransfer.setData('text/plain', card.dataset.clip); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
});

function clipsCalRemove(clipId, videoId, day) {
  const clip = clipById(clipId); if (!clip) return;
  for (const key of Object.keys(CLIP_PLATFORMS)) {
    const entry = clipsAutoEntry('post', key, clipId, videoId); if (!entry) continue;
    const p = entry.payload;
    if ((p.state !== 'posted' && p.state !== 'scheduled') || clipsDay(p.scheduled_at || p.posted_at) !== day) continue;
    p.state = 'none'; p.scheduled_at = '';
    clipsAutoQueue(entry, 0);
  }
}

document.addEventListener('keydown', e => { if (e.key === 'Escape' && CLIPS_CAL.pending) clipsCalCancel(); });

/* Upcoming scheduled songs that have no clips yet */
function clipsNeedsClipsList() {
  if (CLIPS.gallerySongId != null || CLIPS.priorityOnly || CLIPS.galleryStatus !== 'all' || CLIPS.platform !== 'all') return [];
  const q = CLIPS.search.trim().toLowerCase();
  return (CLIPS.needsClips || []).filter(n => (CLIPS.artist === 'all' || n.artist === CLIPS.artist) && (!q || `${n.title} ${n.artist} ${n.version}`.toLowerCase().includes(q)));
}
function clipsNeedsWhen(n) {
  const i = clipsReleaseInfo(n.release_date);
  const d = new Date(n.release_date + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return { d, days: i.tier === 1 ? i.days : null, level: i.level || '' };
}
function clipsNeedsSongHtml(n, on) {
  const w = clipsNeedsWhen(n);
  return `<button type="button" class="clips-viewer-song needs ${on ? 'on' : ''} ${w.level ? 'up up-' + w.level : ''}" style="--artist:${clipsArtistColor(n.artist)}" aria-pressed="${on}" onclick="clipsViewerPick('need:${n.song_id}')"><span><h3>${esc(n.title)}</h3><small>${esc(n.artist)} · ${esc(n.version || 'Unspecified recording')}</small><small class="clips-viewer-release">Release · ${esc(w.d)}${w.days != null ? ' · in ' + w.days + ' day' + (w.days === 1 ? '' : 's') : ''}</small></span><span class="cvn-badge">NO CLIPS YET</span></button>`;
}
function clipsNeedsPanelHtml(n) {
  const w = clipsNeedsWhen(n);
  return `<div class="cvn-panel" style="--artist:${clipsArtistColor(n.artist)}"><div class="cvn-flag">NEEDS CLIPS</div><h2>${esc(n.title)}</h2><p class="cvn-meta">${esc(n.artist)} · ${esc(n.version || 'Unspecified recording')}</p><p class="cvn-when">Releases <b>${esc(w.d)}</b>${w.days != null ? ` · <b>${w.days} day${w.days === 1 ? '' : 's'} away</b>` : ''}</p><p class="cvn-note">There are no clips for this song yet, so nothing can be scheduled for it. Cut a few in Studio and they will show up here.</p><button type="button" class="i-btn-hot" onclick="clipsNeedsStudio(${n.song_id})">Make clips in Studio</button></div>`;
}
function clipsNeedsStudio(songId) { try { closeClips(); } catch (_) {} openStudio(songId); }
function clipsNeedsJump() {
  const first = clipsNeedsClipsList()[0]; if (!first) return;
  CLIPS.viewerSongId = 'need:' + first.song_id; clipsCalFocusSong(null); clipsRender();
  document.querySelector('.clips-viewer-song.needs')?.scrollIntoView({ block: 'nearest' });
}
