/* Lyric times stay in full-song coordinates. LRC is rebased only at export. */
function studioLrcTime(seconds) {
  const n = Math.round(Math.abs(seconds) * 100);
  return `${seconds < 0 ? '-' : ''}${String(Math.floor(n / 6000)).padStart(2, '0')}:${String(Math.floor(n % 6000 / 100)).padStart(2, '0')}.${String(n % 100).padStart(2, '0')}`;
}
function studioRenderLyrics() {
  const panel = document.getElementById('studioLyricsPanel');
  if (!panel) return;
  const clean = distroKidLyrics(STUDIO.song?.lyrics || '');
  const draft = STUDIO.lyrics.length ? STUDIO.lyrics.map(line => line.text).join('\n') : '';
  STUDIO.pick = { a: null, b: null };
  panel.innerHTML = `<div class="studio-lyric-heading"><div><h2>Lyrics & timing</h2><p>Align your clip, then listen and drag the lyric blocks into place.</p></div><button class="i-btn-ghost" onclick="studioSetTab('clip')">Adjust clip</button></div>
    <div class="studio-lyric-step-nav"><button class="i-btn-ghost" id="studioLyricSetupTab" onclick="studioLyricMode('setup')">Set up alignment</button><button class="i-btn-ghost" id="studioLyricEditTab" onclick="studioLyricMode('edit')">Fine-tune timeline</button></div>
    <section id="studioAlignmentSetup" class="studio-align-setup">
      <div class="studio-pick" id="studioLyricPicker"><div class="studio-pick-head"><div><strong>Pick the lines sung in this clip</strong><span>Click the first line, then the last line. Click again to start over.</span></div><button class="i-btn-ghost" type="button" onclick="studioPickAll()">Use all lyrics</button></div>
        <div class="studio-pick-list" id="studioPickList" role="listbox" aria-label="Song lyrics" aria-multiselectable="true">${studioPickerItems().map((item, i) => `<button type="button" role="option" aria-selected="false" class="studio-pick-line${item.gap ? ' gap' : ''}" data-pick="${i}" onclick="studioPickLine(${i}, event)"><span>${i + 1}</span>${esc(item.text)}</button>`).join('') || '<p class="studio-pick-empty">This song has no lyrics saved. Paste them under Full song lyrics.</p>'}</div></div>
      <aside class="studio-setup-side">
        <div class="studio-align-source"><strong>${esc(STUDIO.song.title)}</strong><span id="studioAlignClipInfo">${studioTime(STUDIO.start)}–${studioTime(STUDIO.end)} · ${studioTime(STUDIO.end - STUDIO.start)} clip</span></div>
        <div class="studio-align-options"><label>Model<select id="studioAlignModel"><option value="base">Base · recommended</option><option value="small">Small · more detail</option><option value="medium">Medium · slower</option><option value="tiny">Tiny · fastest</option></select></label><label>Language<select id="studioAlignLanguage"><option value="">Auto</option><option value="en">English</option><option value="es">Spanish</option><option value="fr">French</option><option value="de">German</option><option value="it">Italian</option><option value="pt">Portuguese</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option></select></label></div>
        <label class="studio-isolation-row" title="Removes instruments before alignment, using LRCGen's MDX-Net HQ3 model"><input id="studioAlignIsolation" type="checkbox" checked><span>Vocal isolation</span></label>
        <div class="studio-pick-foot"><span id="studioPickStatus" role="status" aria-live="polite">Nothing picked yet.</span><button class="i-btn-hot" type="button" id="studioPickUse" onclick="studioUsePick()" disabled>Use these lines</button></div>
        <div class="studio-align-actions"><button class="i-btn-ghost" id="studioTapSync" onclick="studioTapSync()">Tap sync</button><button class="i-btn-ghost" id="studioSunoTiming" type="button" title="Fill line times from the alignment Suno saved for this song" onclick="studioUseSunoTiming()">Use Suno timing</button><button class="i-btn-hot" id="studioAutoAlign" onclick="studioAutoAlign()">Align lyrics</button></div><p id="studioAlignmentStatus" role="status" aria-live="polite">Uses your local LRCGen installation. Listen and correct its timing afterward.</p>
        <textarea id="studioAlignText" aria-label="Lyrics to align" hidden spellcheck="false" oninput="studioUpdateDraft(this.value)">${esc(draft)}</textarea>
        <details class="studio-clean-source"><summary>Full song lyrics / import LRC</summary><label>Full song lyrics<textarea id="studioSourceLyrics" readonly spellcheck="false">${esc(clean)}</textarea></label><button class="i-btn-ghost" onclick="studioUseSelectedLyrics()">Use selected text</button><button class="i-btn-ghost" onclick="studioReplaceLyrics(document.getElementById('studioSourceLyrics').value)">Use all lyrics</button><label>Paste lyrics or LRC<textarea id="studioPasteLyrics" aria-label="Paste lyrics or LRC" placeholder="Paste lyrics or existing LRC"></textarea></label><label>Incoming LRC times<select id="studioImportBase"><option value="clip">Relative to this clip</option><option value="song">Relative to the full song</option></select></label><button class="i-btn-ghost" onclick="studioReplaceLyrics(document.getElementById('studioPasteLyrics').value,document.getElementById('studioImportBase').value)">Use pasted lyrics</button></details>
      </aside>
    </section>
    <section id="studioAlignmentEditor" hidden><div id="studioLyricTimeline"></div><div class="studio-timing-layout"><div class="studio-lyric-alignment"><h3>Lyrics & timestamps</h3><p id="studioLyricStatus" role="status" aria-live="polite"></p><div class="studio-stamp-bar" id="studioStampWrap" hidden><button class="i-btn-hot" id="studioStampBar" type="button" onclick="studioStampNext()">Set start of next line · T</button><span id="studioStampHint">Play the clip, then press this (or T) the moment each line begins.</span><button class="i-btn-ghost" type="button" onclick="studioTapDone()">Done</button></div><div id="studioLyricRows"></div><button class="i-btn-ghost" onclick="studioAddLyric()">+ Add line</button></div>
    <aside class="studio-timing-side"><div class="studio-lrc-output"><h3>Export lyrics</h3><textarea id="studioLrcPreview" aria-label="Timestamped lyrics preview" readonly spellcheck="false"></textarea><div class="studio-edge-tools"><button class="i-btn-hot" id="studioCopyLrc" onclick="studioCopyLrc()">Copy timestamped lyrics</button><button class="i-btn-ghost" id="studioDownloadLrc" onclick="studioDownloadLrc()">Download .lrc</button></div></div><details class="studio-manual-timing"><summary>Manual timing controls</summary><button class="i-btn-ghost" id="studioStampNext" onclick="studioStampNext()">Stamp next line · T</button><button class="i-btn-ghost" onclick="studioStartTiming()">Play from clip start</button><button class="i-btn-ghost" id="studioUndoLyrics" onclick="studioUndoLyrics()">Undo timing/edit</button><div class="studio-edge-tools"><button class="i-btn-ghost" onclick="studioNudgeLyric(STUDIO.lyricCursor,-.1)">Selected −0.1s</button><button class="i-btn-ghost" onclick="studioNudgeLyric(STUDIO.lyricCursor,.1)">Selected +0.1s</button></div><p id="studioNextLyric"></p></details></aside></div></section>`;
  STUDIO.alignmentDraft = draft;
  studioLyricMode(STUDIO.lyricMode || 'setup');
  studioRenderLyricRows();
}
function studioLyricMode(mode) {
  STUDIO.lyricMode = mode;
  document.getElementById('studioPanel')?.classList.toggle('studio-lyrics-setup', mode === 'setup');
  document.getElementById('studioAlignmentSetup').hidden = mode !== 'setup';
  document.getElementById('studioAlignmentEditor').hidden = mode !== 'edit';
  document.getElementById('studioLyricSetupTab').setAttribute('aria-pressed',String(mode === 'setup'));
  document.getElementById('studioLyricEditTab').setAttribute('aria-pressed',String(mode === 'edit'));
  if (mode === 'setup' && STUDIO.lyrics.length && !STUDIO.aligning) document.getElementById('studioAlignText').value=STUDIO.lyrics.map(line=>line.text).join('\n');
  studioRenderLyricTimeline();
}
function studioKeepSelectedPassage() {
  const input = document.getElementById('studioAlignText');
  if (input.selectionStart === input.selectionEnd) { studioMessage('Highlight the passage in the clip lyrics first.',true); return; }
  input.value = input.value.slice(input.selectionStart,input.selectionEnd);
  studioUpdateDraft(input.value);
}
function studioPickerItems() {
  const items = []; let gap = false;
  for (const raw of distroKidLyrics(STUDIO.song?.lyrics || '').split(/\r?\n/)) {
    const text = raw.trim();
    if (!text || /^\[[^\]]+\]$/.test(text)) { gap = items.length > 0; continue; }
    items.push({ text, gap }); gap = false;
  }
  return items;
}
function studioPickerLines() { return studioPickerItems().map(item => item.text); }
function studioPickRange() {
  const { a, b } = STUDIO.pick || {};
  if (a == null) return null;
  const end = b == null ? a : b;
  return [Math.min(a, end), Math.max(a, end)];
}
function studioPickRender() {
  const range = studioPickRange();
  document.querySelectorAll('#studioPickList .studio-pick-line').forEach(button => {
    const i = +button.dataset.pick, on = !!range && i >= range[0] && i <= range[1];
    button.classList.toggle('on', on); button.setAttribute('aria-selected', String(on));
  });
  const status = document.getElementById('studioPickStatus'), use = document.getElementById('studioPickUse');
  if (!status || !use) return;
  const half = STUDIO.pick.a != null && STUDIO.pick.b == null;
  use.disabled = !range;
  const used = !!range && STUDIO.pickUsed === `${range[0]}-${range[1]}` && !half;
  use.classList.toggle('used', used);
  use.textContent = used ? `✓ Lines ${range[0] + 1}–${range[1] + 1} in use` : 'Use these lines';
  status.textContent = !range ? 'Nothing picked yet.'
    : half ? `Line ${range[0] + 1} picked. Click the last line, or use just this one.`
    : `Lines ${range[0] + 1}–${range[1] + 1} · ${range[1] - range[0] + 1} line${range[1] === range[0] ? '' : 's'} picked.`;
}
function studioPickLine(i, event) {
  const pick = STUDIO.pick || (STUDIO.pick = { a: null, b: null });
  if (event?.shiftKey && pick.a != null) pick.b = i;
  else if (pick.a == null || pick.b != null) { pick.a = i; pick.b = null; }
  else pick.b = i;
  studioPickRender();
}
function studioUsePick() {
  const range = studioPickRange();
  if (!range) return;
  studioReplaceLyrics(studioPickerLines().slice(range[0], range[1] + 1).join('\n'));
  const count = range[1] - range[0] + 1;
  STUDIO.pickUsed = `${range[0]}-${range[1]}`;
  studioPickRender();
  studioAlignmentMessage(`✓ ${count} lyric line${count === 1 ? '' : 's'} locked in for this clip. Now Tap sync or Align lyrics.`);
  studioMessage(`${count} lyric line${count === 1 ? '' : 's'} chosen. Tap sync or Align lyrics now.`);
}
function studioPickAll() {
  studioReplaceLyrics(studioPickerLines().join('\n'));
  const count = STUDIO.lyrics.length;
  STUDIO.pick = { a: null, b: null }; STUDIO.pickUsed = null; studioPickRender();
  if (count) studioAlignmentMessage(`✓ All ${count} lyric lines locked in for this clip. Now Tap sync or Align lyrics.`);
}
function studioTapSync() {
  const text=document.getElementById('studioAlignText').value;
  if (!text.trim()) { studioAlignmentMessage('Pick the lyrics for this clip first.', true); return; }
  try { studioParseLyrics(text); } catch(error) { studioAlignmentMessage(error.message,true); return; }
  studioReplaceLyrics(text);
  STUDIO.tapping = true;
  studioLyricMode('edit'); studioStartTiming();
}
function studioTapDone() { STUDIO.tapping = false; studioRefreshLyricTimes(); }
function studioRememberLyrics() {
  STUDIO.lyricUndo.push({ lyrics: STUDIO.lyrics.map(line => ({ ...line })), cursor: STUDIO.lyricCursor });
  if (STUDIO.lyricUndo.length > 30) STUDIO.lyricUndo.shift();
}
function studioUndoLyrics() {
  const previous = STUDIO.lyricUndo.pop();
  if (!previous) return;
  STUDIO.lyrics = previous.lyrics; STUDIO.lyricCursor = previous.cursor;
  STUDIO.dirty = true; studioRenderLyricRows(); studioSync();
}
function studioParseLyrics(text, base = 'clip') {
  const lines = [];
  if (/^\s*\[offset:/mi.test(text)) throw new Error('This LRC has an offset tag. Apply that offset to its timestamps before importing.');
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const tags = [...line.matchAll(/\[(\d+):([0-5]\d(?:\.\d{1,3})?)\]/g)];
    if (tags.length && /^\[\d+:/.test(line)) {
      const words = line.replace(/^(?:\[\d+:[0-5]\d(?:\.\d{1,3})?\])+/, '').trim();
      if (!words) continue;
      for (const tag of tags) lines.push({ text: words, time: Math.round((+tag[1] * 60 + +tag[2] + (base === 'clip' ? STUDIO.start : 0)) * 100) / 100 });
    } else if (!/^\[[^\]]+\]$/.test(line)) lines.push({ text: line, time: null });
  }
  if (!lines.length) throw new Error('Choose some lyric text first. Blank lines and section headings are skipped.');
  if (lines.length > 1000 || lines.some(line => line.text.length > 2000)) throw new Error('Use up to 1,000 lines, under 2,000 characters each.');
  if (lines.some(line => line.time !== null && line.time > STUDIO.duration)) throw new Error('An imported timestamp is beyond the song. Check whether the LRC uses clip or full-song time.');
  return lines;
}
function studioReplaceLyrics(text, base = 'clip') {
  try {
    const lines = studioParseLyrics(text, base);
    studioRememberLyrics();
    STUDIO.lyrics = lines; STUDIO.lyricCursor = 0; STUDIO.dirty = true;
    const draft = document.getElementById('studioAlignText');
    if (draft) { draft.value = lines.map(line => line.text).join('\n'); STUDIO.alignmentDraft = draft.value; }
    if (lines.some(line => line.time !== null)) studioLyricMode('edit');
    studioRenderLyricRows(); studioSync(); studioMessage('Clip lyrics loaded. Play the section and stamp each line as it begins.');
  } catch (error) { studioMessage(error.message, true); }
}
function studioUseSelectedLyrics() {
  const source = document.getElementById('studioSourceLyrics');
  if (source.selectionStart === source.selectionEnd) { studioMessage('Highlight the lyrics for this clip in the full-song box first.', true); return; }
  studioReplaceLyrics(source.value.slice(source.selectionStart, source.selectionEnd));
}
function studioLyricIssues() {
  let previous = -Infinity;
  return STUDIO.lyrics.map(line => {
    if (!line.text.trim()) return 'Enter lyric text';
    if (line.time === null) return 'Untimed';
    const time = line.time;
    if (!Number.isFinite(time)) return 'Invalid time';
    const out = time < STUDIO.start - .00001 || time >= STUDIO.end - .00001;
    const order = time < previous;
    previous = time;
    return out ? 'Outside clip' : order ? 'Earlier than previous line' : line.end != null && (line.end <= time || line.end > STUDIO.end + .00001) ? 'End outside clip' : '';
  });
}
function studioLrcText() {
  if (!STUDIO.lyrics.length || studioLyricIssues().some(Boolean)) return '';
  return STUDIO.lyrics.map(line => `[${studioLrcTime(Math.max(0, line.time - STUDIO.start))}]${line.text.trim()}`).join('\n') + '\n';
}
function studioRenderLyricRows() {
  const rows = document.getElementById('studioLyricRows');
  if (!rows) return;
  rows.innerHTML = STUDIO.lyrics.length ? STUDIO.lyrics.map((line, i) => `<div class="studio-lyric-row" data-lyric-row="${i}"><button class="studio-line-number" aria-label="Choose line ${i + 1} to time next" onclick="STUDIO.lyricCursor=${i};studioRefreshLyricTimes()">${i + 1}</button><input class="studio-line-time" id="studioLyricTime-${i}" aria-label="Clip timestamp for line ${i + 1}" placeholder="Untimed" value="${line.time === null ? '' : studioLrcTime(line.time - STUDIO.start)}" onblur="studioTypeLyricTime(${i},this)"><input class="studio-line-text" aria-label="Lyric line ${i + 1}" value="${esc(line.text)}" onfocus="studioRememberLyrics()" oninput="STUDIO.lyrics[${i}].text=this.value;STUDIO.dirty=true;studioRefreshLyricTimes()" maxlength="2000"><div class="studio-line-actions"><button class="i-btn-ghost studio-line-set" title="Set this line\u2019s start to the current playhead" aria-label="Set start of line ${i + 1} to the current playhead" onclick="studioStampLine(${i})">Set start</button><button class="i-btn-ghost" aria-label="Seek to line ${i + 1}" onclick="studioSeekLyric(${i})">▶</button><button class="i-btn-ghost" aria-label="Remove lyric line ${i + 1}" onclick="studioRemoveLyric(${i})">×</button></div><small id="studioLyricIssue-${i}"></small></div>`).join('') : '<p class="studio-lyric-empty">Run alignment or use Tap sync to create your lyric timeline.</p>';
  studioRefreshLyricTimes();
}
function studioRefreshLyricTimes() {
  if (!document.getElementById('studioLrcPreview')) return;
  const clipInfo=document.getElementById('studioAlignClipInfo');
  if(clipInfo) clipInfo.textContent=`${studioTime(STUDIO.start)}–${studioTime(STUDIO.end)} · ${studioTime(STUDIO.end-STUDIO.start)} clip`;
  const issues = studioLyricIssues();
  STUDIO.lyrics.forEach((line, i) => {
    const field = document.getElementById(`studioLyricTime-${i}`);
    if (field && document.activeElement !== field) field.value = line.time === null ? '' : studioLrcTime(line.time - STUDIO.start);
    const note = document.getElementById(`studioLyricIssue-${i}`);
    if (note) note.textContent = issues[i];
  });
  const remaining = issues.filter(Boolean).length;
  document.getElementById('studioLyricStatus').textContent = !STUDIO.lyrics.length ? 'No clip lyrics selected yet.' : remaining ? `${STUDIO.lyrics.length - remaining} of ${STUDIO.lyrics.length} lines ready. Finish untimed lines or fix the marked times before exporting.` : `All ${STUDIO.lyrics.length} lines ready. Times below are relative to the clip’s start (${studioTime(STUDIO.start)} in the full song).`;
  const next = STUDIO.lyrics[STUDIO.lyricCursor];
  document.getElementById('studioNextLyric').textContent = next ? `Next to stamp: ${STUDIO.lyricCursor + 1} · ${next.text}` : STUDIO.lyrics.length ? 'All lines stamped. Choose a line number to retime it.' : 'Press T while listening to stamp the next line.';
  document.getElementById('studioStampNext').disabled = !next;
  const bar = document.getElementById('studioStampBar'), hint = document.getElementById('studioStampHint');
  const wrap = document.getElementById('studioStampWrap'); if (wrap) wrap.hidden = !STUDIO.tapping;
  if (bar) bar.disabled = !next;
  if (hint) hint.textContent = next ? `Line ${STUDIO.lyricCursor + 1}: ${next.text}` : STUDIO.lyrics.length ? 'All lines have a start. Use Set start on any line to retime it.' : 'Play the clip, then press this (or T) the moment each line begins.';
  document.getElementById('studioUndoLyrics').disabled = !STUDIO.lyricUndo.length;
  const lrc = studioLrcText();
  document.getElementById('studioLrcPreview').value = lrc || 'Complete the lyric timestamps to generate LRC.';
  document.getElementById('studioCopyLrc').disabled = !lrc;
  document.getElementById('studioDownloadLrc').disabled = !lrc;
  studioLyricPlayback();
  studioRenderLyricTimeline();
}
function studioStampLine(index) {
  const line = STUDIO.lyrics[index];
  if (!line) return;
  const time = Math.round(studioAudio.currentTime * 100) / 100;
  if (time < STUDIO.start || time >= STUDIO.end) { studioMessage('Move the playhead inside the clip before stamping a line.', true); return; }
  studioRememberLyrics(); line.time = time; delete line.end;
  STUDIO.lyricCursor = index + 1; STUDIO.dirty = true;
  studioRefreshLyricTimes(); studioSync();
}
function studioStampNext() { if (!STUDIO.tapping) return; studioStampLine(STUDIO.lyricCursor); }
function studioTypeLyricTime(index, input) {
  const line = STUDIO.lyrics[index];
  if (!line) return;
  const value = input.value.trim();
  const relative = value.startsWith('-') ? -studioParse(value.slice(1)) : studioParse(value);
  const time = value ? Math.round((STUDIO.start + relative) * 100) / 100 : null;
  if (time !== null && (!Number.isFinite(time) || time < 0 || time > STUDIO.duration)) {
    studioMessage('Enter a clip timestamp such as 0:03.20, within the full song.', true);
  } else if (time !== line.time) { studioRememberLyrics(); line.time = time; if (line.end != null && (time === null || line.end <= time)) delete line.end; STUDIO.dirty = true; }
  input.value = line.time === null ? '' : studioLrcTime(line.time - STUDIO.start);
  studioRefreshLyricTimes(); studioSync();
}
function studioNudgeLyric(index, amount) {
  const line = STUDIO.lyrics[index];
  if (!line) return;
  if (line.time === null) { studioMessage('Stamp this line first.', true); return; }
  studioRememberLyrics(); line.time = Math.max(0, Math.min(STUDIO.duration, Math.round((line.time + amount) * 100) / 100));
  STUDIO.dirty = true; studioRefreshLyricTimes(); studioSync();
}
function studioSeekLyric(index) {
  const line = STUDIO.lyrics[index];
  if (line.time === null) { studioMessage('Stamp this line first.', true); return; }
  STUDIO.selectionPlayback = false; studioRememberPreview(line.time);
  STUDIO.lyricCursor = index; studioRefreshLyricTimes(); studioSync();
}
function studioRemoveLyric(index) {
  studioRememberLyrics(); STUDIO.lyrics.splice(index, 1);
  STUDIO.lyricCursor = Math.min(STUDIO.lyricCursor, STUDIO.lyrics.length);
  STUDIO.dirty = true; studioRenderLyricRows(); studioSync();
}
function studioAddLyric() {
  studioRememberLyrics(); STUDIO.lyrics.push({ text: '', time: null });
  STUDIO.lyricCursor = STUDIO.lyrics.length - 1; STUDIO.dirty = true;
  studioRenderLyricRows(); studioSync();
}
function studioStartTiming() {
  STUDIO.lyricCursor = 0;
  document.getElementById('studioLoop').checked = false;
  studioRefreshLyricTimes(); studioPlaySelection();
}
function studioLyricPlayback() {
  if (STUDIO.tab !== 'lyrics') return;
  let active = -1;
  STUDIO.lyrics.forEach((line, i) => {
    if (line.time !== null && line.time >= STUDIO.start && line.time < STUDIO.end && line.time <= studioAudio.currentTime && studioAudio.currentTime < STUDIO.end) active = i;
  });
  document.querySelectorAll('[data-lyric-row]').forEach(row => {
    const index = +row.dataset.lyricRow;
    row.classList.toggle('studio-line-next', index === STUDIO.lyricCursor);
    row.classList.toggle('studio-line-playing', index === active);
  });
}
async function studioCopyLrc() {
  const lrc = studioLrcText();
  if (!lrc) return;
  try {
    await navigator.clipboard.writeText(lrc);
    studioMessage('Timestamped lyrics copied. Times begin at the start of your clip.');
  } catch (_) {
    const preview = document.getElementById('studioLrcPreview');
    preview.focus(); preview.select();
    studioMessage('The LRC is selected. Press Ctrl+C to copy it.');
  }
}
function studioDownloadLrc() {
  const lrc = studioLrcText();
  if (!lrc) return;
  const name = `${STUDIO.song.title} - ${studioClipName()}`.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const url = URL.createObjectURL(new Blob([lrc], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = `${name}.lrc`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  studioMessage('LRC download requested. It uses the same start point as your WAV clip.');
}

/* ── Suno line timing: pre-fills times from the alignment suno.com stored. Always check by ear. ── */
function studioSunoNorm(text) { return String(text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
function studioSunoScore(a, b) {
  const x = studioSunoNorm(a).split(' ').filter(Boolean), y = studioSunoNorm(b).split(' ').filter(Boolean);
  if (!x.length || !y.length) return 0;
  const pool = new Map(); y.forEach(w => pool.set(w, (pool.get(w) || 0) + 1));
  let hit = 0; x.forEach(w => { if (pool.get(w) > 0) { hit++; pool.set(w, pool.get(w) - 1); } });
  return 2 * hit / (x.length + y.length);
}
async function studioUseSunoTiming() {
  const button = document.getElementById('studioSunoTiming');
  const say = text => { if (typeof studioAlignmentMessage === 'function') studioAlignmentMessage(text); studioMessage(text); };
  let data;
  button.disabled = true;
  try { data = await api(`/api/studio/songs/${STUDIO.song.id}/suno-timing`); }
  catch (error) { say('No Suno timing is saved for this song. Use Tap sync or Align lyrics.'); button.disabled = false; return; }
  button.disabled = false;
  if (data.suno_duration && Math.abs(STUDIO.duration - data.suno_duration) > 3) {
    say(`This audio is ${studioTime(STUDIO.duration)} but the Suno take is ${studioTime(data.suno_duration)}, so it is probably a different take. Suno timing was not applied.`);
    return;
  }
  const suno = data.lines.filter(l => !/^\[.*\]$/.test(l.text.trim()));
  let mine = STUDIO.lyrics.map(l => ({ text: l.text, time: null }));
  const fromPick = mine.length > 0;
  if (!fromPick) mine = suno.filter(l => l.start >= STUDIO.start - 0.3 && l.start < STUDIO.end).map(l => ({ text: l.text, time: null }));
  if (!mine.length) { say('No lyric lines to time yet. Pick the lines sung in this clip first.'); return; }
  // sequential match, starting near the clip so a repeated chorus lands on the right pass
  let cursor = Math.max(0, suno.findIndex(l => l.end > STUDIO.start - 2));
  let matched = 0, est = 0;
  for (const line of mine) {
    let best = -1, bestScore = 0;
    for (let k = cursor; k < Math.min(suno.length, cursor + 14); k++) {
      const score = studioSunoScore(line.text, suno[k].text);
      if (score > bestScore + 0.001) { best = k; bestScore = score; }
      if (score >= 0.95) break;
    }
    if (best >= 0 && bestScore >= 0.6) {
      line.time = Math.round(suno[best].start * 100) / 100; matched++; if (suno[best].est) est++;
      cursor = best + 1;
    }
  }
  if (!matched) { say('Could not match these lines to the Suno lyrics. Use Tap sync or Align lyrics.'); return; }
  studioRememberLyrics();
  STUDIO.lyrics = mine; STUDIO.lyricCursor = 0; STUDIO.dirty = true;
  const draft = document.getElementById('studioAlignText');
  if (draft) { draft.value = mine.map(l => l.text).join('\n'); STUDIO.alignmentDraft = draft.value; }
  studioLyricMode('edit'); studioRenderLyricRows(); studioSync();
  const rest = mine.length - matched;
  studioMessage(`Suno timing applied to ${matched} of ${mine.length} lines${est ? ` (${est} estimated inside a packed block)` : ''}${rest ? `, ${rest} left untimed` : ''}. Play it and fix anything that is off.`);
}
