/* Song-first clips page: opened from a release tile. Cards, plan chips, week strip. The existing detail drawer handles scheduling. */
function clipsSongPoster(clip) {
  const v = (clip.videos || []).find(x => x.exists);
  if (!v) return { poster: '', src: '' };
  const tag = encodeURIComponent(v.mtime || v.size || '');
  return {
    poster: `/api/clips/${clip.id}/videos/${v.id}/thumbnail?v=${tag}`,
    src: v.filename ? `/api/clips/${clip.id}/video/${encodeURIComponent(v.filename)}?v=${tag}` : ''
  };
}
function clipsSongCardHtml(clip, index) {
  const { poster, src } = clipsSongPoster(clip);
  const chips = Object.keys(CLIP_PLATFORMS).map(k => clipChip(clip, k)).join('');
  const attention = clipsNeedsAttention(clip) ? '<span class="cs-attn" title="This clip needs attention">!</span>' : '';
  const sel = CLIPS.id === clip.id ? ' selected' : '';
  return `<article class="cs-card${sel}${clip.priority ? ' cs-priority' : ''}" style="--i:${index}" tabindex="0" aria-label="${esc(clip.name)}" onclick="clipsSongCardClick(event,${clip.id})" onkeydown="if(event.key==='Enter'&&event.target===this)clipsOpenDetail(${clip.id})">
    <div class="cs-poster" ${src ? `data-src="${esc(src)}"` : ''} onmouseenter="clipsSongHover(this,true)" onmouseleave="clipsSongHover(this,false)" onclick="clipsSongPlay(event,this)">
      ${poster ? `<img src="${poster}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      <span class="cs-status ${esc(clip.status)}">${esc(CLIP_STATUS[clip.status] || clip.status)}</span>${attention}
      <span class="cs-star">${clipsStarHtml(clip)}</span>
      ${src ? '<span class="cs-play" aria-hidden="true">▶</span>' : '<span class="cs-novideo">No video yet</span>'}
      <span class="cs-dur">${studioTime(clip.length)}</span>
    </div>
    <div class="cs-body"><div class="cs-title"><b>${esc(clipsShortName(clip))}</b><small>${studioTime(clip.start)} to ${studioTime(clip.end)}</small></div>
      <div class="cs-chips clips-chips">${chips}</div>
      <button type="button" class="cs-copy" title="Copy the lyrics sung in this clip" onclick="clipsSongCopy(event,${clip.id},this)">Copy lyrics</button></div>
  </article>`;
}
function clipsSongCardClick(event, id) {
  if (event.target.closest('.clips-chip, .clips-star, button')) return;
  clipsOpenDetail(id);
}
function clipsSongHover(poster, on) {
  const src = poster.dataset.src; if (!src) return;
  let v = poster.querySelector('video');
  if (poster.dataset.playing) return;
  if (!on) { if (v) { v.pause(); v.remove(); } poster.classList.remove('cs-live'); return; }
  if (v) return;
  v = document.createElement('video');
  v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'metadata'; v.src = src;
  v.addEventListener('playing', () => poster.classList.add('cs-live'), { once: true });
  poster.prepend(v); v.play().catch(() => {});
}
function clipsSongWeekHtml(group) {
  const mine = new Set(group.clips.map(c => c.id));
  const days = new Map();
  for (const clip of CLIPS.clips) {
    const perDay = new Map();
    for (const key of Object.keys(CLIP_PLATFORMS)) {
      const post = clip.posts?.[key]; if (!post) continue;
      if (!(post.state === 'posted' || (post.state === 'scheduled' && post.scheduled_at))) continue;
      const day = clipsDay(post.scheduled_at || post.posted_at); if (!day) continue;
      if (!perDay.has(day)) perDay.set(day, []);
      perDay.get(day).push(CLIP_PLATFORMS[key].short);
    }
    for (const [day, keys] of perDay) { if (!days.has(day)) days.set(day, []); days.get(day).push({ clip, keys }); }
  }
  const out = [], start = new Date(); start.setHours(12, 0, 0, 0);
  for (let i = 0; i < 10; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const rel = d.getDay() === 2 || d.getDay() === 5;
    const items = (days.get(ymd) || []).map(({ clip, keys }) => `<div class="cs-item ${mine.has(clip.id) ? 'mine' : ''}" title="${esc(clip.title + ' · ' + clip.name)}">${mine.has(clip.id) ? esc(clipsShortName(clip)) : esc(clip.title)} <b>${keys.join(' ')}</b></div>`).join('');
    out.push(`<div class="cs-day ${rel ? 'rel' : ''} ${i === 0 ? 'today' : ''}"><span>${d.toLocaleDateString('en-US', { weekday: 'short' })}${i === 0 ? ' · Today' : ''}</span><b>${d.getDate()}</b>${items}</div>`);
  }
  return `<section class="cs-week" aria-label="Next ten days of posts"><div class="cs-week-head"><span>Next 10 days</span><small>Release days (Tue and Fri) are outlined. This song's clips are highlighted.</small></div><div class="cs-week-days">${out.join('')}</div></section>`;
}
function clipsSongFocusHtml(group) {
  const clips = [...group.clips].sort((a, b) => (b.priority ? 1 : 0) - (a.priority ? 1 : 0) || (a.start || 0) - (b.start || 0));
  const planned = clips.filter(c => Object.values(c.posts || {}).some(p => p.state === 'scheduled' && p.scheduled_at)).length;
  const posted = clips.filter(c => Object.values(c.posts || {}).some(p => p.state === 'posted')).length;
  const idle = clips.length - clips.filter(c => Object.values(c.posts || {}).some(p => p.state === 'posted' || (p.state === 'scheduled' && p.scheduled_at))).length;
  const song = { title: group.title };
  const animate = CLIPS.songAnimDone !== group.id; CLIPS.songAnimDone = group.id;
  const bits = [`<span style="color:${clipsArtistColor(group.artist)}">&#9679; ${esc(group.artist)}</span>`, group.version ? esc(group.version) : '', `${clips.length} clip${clips.length === 1 ? '' : 's'}`, planned ? `<span class="cs-planned">${planned} planned</span>` : '', posted ? `<span class="cs-posted">${posted} scheduled</span>` : '', idle ? `${idle} unplanned` : ''].filter(Boolean).join(' &nbsp;·&nbsp; ');
  return `<div class="cs-page">
    <header class="cs-head">
      <div class="cs-cover">${typeof coverStaticMarkup === 'function' ? coverStaticMarkup(song, 'large') : ''}</div>
      <div class="cs-headtext"><button type="button" class="cs-crumb" onclick="closeClips()">&larr; Back to Releases</button><h2>${esc(group.title)}</h2><p>${bits}</p></div>
      <div class="cs-headactions"><button class="i-btn-ghost" onclick="clipsSongBrowse()">All songs</button><button class="i-btn-ghost" onclick="clipsOpenInStudio(${clips[0].id})">Open in Studio</button><button class="i-btn-hot" onclick="clipsNewFromSong(${clips[0].id})">New clip</button></div>
    </header>
    <div class="cs-sub"><span>Clips</span><small>Hover a clip to preview it. Starred clips come first. Click one to plan its platforms.</small></div>
    <div class="cs-grid ${animate ? 'cs-anim' : ''}">${clips.map(clipsSongCardHtml).join('')}</div>
    ${clipsSongWeekHtml(group)}
  </div>`;
}
function clipsSongBrowse() { CLIPS.songFocus = false; clipsCloseDetail(); clipsRender(); }

function clipsSongStop(poster) {
  const v = poster.querySelector('video');
  if (v) { v.pause(); v.remove(); }
  delete poster.dataset.playing; poster.classList.remove('cs-live', 'cs-playing');
}
function clipsSongPlay(event, poster) {
  if (!poster.dataset.src) return;
  event.stopPropagation();
  if (event.target.closest('video[controls]') && poster.dataset.playing) return;   // let the native controls work
  document.querySelectorAll('.cs-poster.cs-playing').forEach(p => { if (p !== poster) clipsSongStop(p); });
  if (poster.dataset.playing) { clipsSongStop(poster); return; }
  let v = poster.querySelector('video');
  if (!v) { v = document.createElement('video'); v.playsInline = true; v.src = poster.dataset.src; poster.prepend(v); }
  v.muted = false; v.loop = false; v.controls = true; v.volume = 0.6; v.preload = 'auto';
  v.addEventListener('ended', () => clipsSongStop(poster), { once: true });
  poster.dataset.playing = '1'; poster.classList.add('cs-live', 'cs-playing');
  try { v.currentTime = 0; } catch (e) {}
  v.play().catch(() => clipsSongStop(poster));
}

async function clipsSongCopy(event, id, button) {
  event.stopPropagation();
  const label = button.textContent;
  try {
    const { text } = await api(`/api/clips/${id}/lyrics?format=text`);
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied ✓'; button.classList.add('done');
  } catch (error) {
    button.textContent = 'No timed lyrics'; button.classList.add('err');
    clipsMessage(error.message || 'Clipboard access failed.', true);
  }
  setTimeout(() => { button.textContent = label; button.classList.remove('done', 'err'); }, 1600);
}
