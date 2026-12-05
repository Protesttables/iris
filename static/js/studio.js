/* Studio has its own transport: opening it pauses the Library player. */
const STUDIO = { song: null, projects: [], id: null, start: 0, end: 0,
  duration: 0, peaks: [], fingerprint: '', dirty: false, request: 0,
  windows: {}, drag: null, selectionPlayback: false, frame: null, previewPoint: 0, previewEdge: null, loopStart: null,
  selectionStage: 'start', tab: 'clip', lyrics: [], lyricCursor: 0, lyricUndo: [], lyricMode: 'setup', lyricZoom: 1, lyricDrag: null };
const studioAudio = new Audio();
studioAudio.preload = 'metadata';

function studioTime(value) {
  const n = Math.round(Math.max(0, value) * 10);
  return `${Math.floor(n / 600)}:${String(Math.floor(n % 600 / 10)).padStart(2, '0')}.${n % 10}`;
}
function studioParse(value) {
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) return +text;
  const match = text.match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  return match ? +match[1] * 60 + +match[2] : NaN;
}
function studioMessage(text, error = false) {
  const el = document.getElementById('studioMessage');
  if (el) { el.textContent = text; el.classList.toggle('error', error); }
}
function studioConfirmDiscard() {
  return !STUDIO.dirty || confirm('Leave without saving your Studio changes?');
}
function studioDefaultClipName(song) {
  return `${song?.title?.trim() || 'Untitled'} — ${song?.assigned_artist?.trim() || 'Unassigned'}`;
}
// Clips name themselves: song, artist and the cut points, so two clips of one song never look alike.
function studioClipName() {
  const mark = seconds => { const whole = Math.floor(Math.max(0, seconds)); return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`; };
  return `${studioDefaultClipName(STUDIO.song)} ${mark(STUDIO.start)}-${mark(STUDIO.end)}`.slice(0, 120);
}
async function openStudio(songId = null, project = null) {
  if (!studioConfirmDiscard()) return;
  if (!document.getElementById('studioPanel')) STUDIO.cameFromClips = !!document.getElementById('clipsPanel');
  if (document.getElementById('clipsPanel')) closeClips();
  studioCancelAlignment();
  if (typeof studioBrowserStop === 'function') studioBrowserStop();
  audioEl.pause();
  studioAudio.pause();
  if (!document.getElementById('studioPanel')) {
    const panel = document.createElement('section');
    panel.id = 'studioPanel'; panel.className = 'i-studio';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Iris Studio');
    panel.innerHTML = `<header class="studio-header"><div class="studio-title"><span class="studio-kicker">IRIS / STUDIO</span><h1 id="studioTitle">Studio</h1><span class="studio-meta" id="studioMeta"></span></div><div class="studio-header-actions"><button class="i-btn-ghost" onclick="openClips()">Clip calendar</button><button class="i-btn-ghost" id="studioProjectsToggle" aria-expanded="false" aria-controls="studioProjectDrawer" onclick="studioToggleProjects()">Saved clips <span id="studioProjectCount">0</span></button><button class="i-btn-ghost" onclick="closeStudio()">Back to Iris</button></div></header>
      <div class="studio-layout"><aside class="studio-projects" id="studioProjectDrawer" aria-label="Saved clips" hidden><div class="studio-drawer-heading"><h2>Saved clips</h2><button class="i-text-btn" onclick="studioToggleProjects(false);document.getElementById('studioProjectsToggle').focus()">Close drawer</button></div><p>Download saved audio clips or copy their timestamped lyrics.</p><div id="studioProjects"></div></aside>
      <main class="studio-work"><div id="studioMessage" role="status" aria-live="polite"></div><div id="studioEditor"></div></main></div>`;
    document.body.appendChild(panel);
    STUDIO.returnFocus = document.activeElement;
    if (typeof irisMountNavigation === 'function') irisMountNavigation(panel, 'clipsModeBtn');
    STUDIO.inert = [...document.body.children].filter(el => el !== panel && el.tagName !== 'SCRIPT' && el.id !== 'irisMascot').map(el => [el, el.inert]);
    STUDIO.inert.forEach(([el]) => { el.inert = true; });
    panel.querySelector('button').focus();
  }
  const token = ++STUDIO.request;
  STUDIO.dirty = false;
  try {
    const result = await api('/api/studio/projects');
    if (token !== STUDIO.request) return;
    STUDIO.projects = result.projects; studioProjects();
    if (songId == null) {
      STUDIO.song = null;
      document.getElementById('studioTitle').textContent = 'Studio';
      studioToggleProjects(true);
      document.getElementById('studioEditor').innerHTML = '<div class="studio-empty"><h2>Your clip workbench</h2><p>Choose “Open in Studio” on a song in Library or the Release Tracker to create a clip.</p><p>Use Saved clips to download saved audio or copy its timestamped lyrics.</p></div>';
      studioMessage('');
      return;
    }
    STUDIO.song = null;
    document.getElementById('studioTitle').textContent = 'Studio';
    studioToggleProjects(false);
    studioAudio.removeAttribute('src'); studioAudio.load();
    document.getElementById('studioEditor').innerHTML = '';
    studioMessage('Reading audio and building its waveform…');
    const info = await api(`/api/studio/songs/${songId}`);
    if (token !== STUDIO.request) return;
    if (project && project.fingerprint !== info.fingerprint) {
      throw new Error('The source audio changed since this clip was saved. Open the song as a new clip and check its boundaries.');
    }
    Object.assign(STUDIO, { song: info.song, duration: info.duration, peaks: info.peaks,
      fingerprint: info.fingerprint, id: project?.id ?? null, folder: project?.folder ?? '', start: project?.start ?? 0,
      end: project?.end ?? info.duration, windows: {}, selectionPlayback: false,
      previewPoint: project?.selection_stage === 'end' ? project.end : (project?.start ?? 0),
      previewEdge: project?.selection_stage === 'end' ? 'end' : null, loopStart: null,
      selectionStage: project?.selection_stage ?? (project ? 'locked' : 'start'), tab: 'clip',
      lyrics: (project?.lyrics || []).flatMap(line => distroKidLyrics(line.text).split('\n').filter(text=>text.trim()).map(text=>({...line,text}))), lyricCursor: 0, lyricUndo: [],
      lyricMode: project?.lyrics?.some(line => line.time != null) ? 'edit' : 'setup', lyricZoom: 1, lyricDrag: null });
    studioAudio.volume = audioEl.volume;
    studioAudio.playbackRate = 1;
    studioAudio.src = `/api/audio/${songId}`;
    document.getElementById('studioTitle').textContent = info.song.title;
    studioEditor(project?.name || studioDefaultClipName(info.song));
    studioMessage('Click the timeline to choose a boundary, then lock it in. Lyrics & timing is the next tab.');
    if (project) {
      const tab = STUDIO.lyrics.length ? 'lyrics' : 'clip';
      studioSetTab(tab);
      document.getElementById(`studioTab-${tab}`).focus();
    }
  } catch (error) { if (token === STUDIO.request) studioMessage(error.message, true); }
}
function closeStudio() {
  if (!studioConfirmDiscard()) return;
  ++STUDIO.request;
  STUDIO.dirty = false;
  if (typeof studioBrowserStop === 'function') studioBrowserStop();
  studioAudio.pause();
  studioCancelAlignment();
  studioFinishLyricDrag(false);
  studioEndDrag(false);
  STUDIO.song = null;
  if (typeof irisRestoreNavigation === 'function') irisRestoreNavigation(document.getElementById('studioPanel'));
  document.getElementById('studioPanel')?.remove();
  STUDIO.inert?.forEach(([el, value]) => { el.inert = value; });
  if (STUDIO.returnFocus?.isConnected) STUDIO.returnFocus.focus();
  else document.getElementById('releaseClipsBtn')?.focus();
}
function studioProjects() {
  if (typeof releaseSyncClipCounts === 'function') releaseSyncClipCounts(STUDIO.projects);
  document.getElementById('studioProjectCount').textContent = STUDIO.projects.length;
  if (typeof studioBrowserRender === 'function') { studioBrowserStop(); studioBrowserRender(); }
}
function studioSavedLrcText(project) {
  const lines = project?.lyrics || [];
  if (!lines.length || lines.some((line,i) => !line.text?.trim() || !Number.isFinite(line.time) || line.time < project.start || line.time >= project.end || (i > 0 && line.time < lines[i-1].time))) return '';
  return `${project.title}\n${project.artist || 'Unassigned'}\n\n` + lines.map(line => `[${studioLrcTime(line.time-project.start)}]${line.text.trim()}`).join('\n') + '\n';
}
async function studioCopySavedLyrics(id) {
  const text = studioSavedLrcText(STUDIO.projects.find(project => project.id === id));
  if (!text) { studioMessage('This saved clip has no complete timestamped lyrics.', true); return; }
  try { await navigator.clipboard.writeText(text); studioMessage('Song title, artist, and timestamped lyrics copied.'); }
  catch (_) { studioMessage('Clipboard access failed. Please try copying again.', true); }
}
function studioDownloadSaved(id, button) {
  const project = STUDIO.projects.find(project => project.id === id);
  if (project) return studioDownload(project, button);
}
function studioToggleProjects(open) {
  const drawer = document.getElementById('studioProjectDrawer');
  if (!drawer) return;
  const expanded = open ?? drawer.hidden;
  drawer.hidden = !expanded;
  STUDIO.browserOpen = expanded;
  document.getElementById('studioTitle').textContent = expanded ? 'Studio' : (STUDIO.song?.title || 'Studio');
  document.getElementById('studioPanel').classList.toggle('studio-browsing', expanded);
  if (expanded) {
    studioAudio.pause();
    if (typeof studioBrowserRender === 'function') {
      if (STUDIO.song && !STUDIO_BROWSER.search && !STUDIO_BROWSER.artist) {
        STUDIO_BROWSER.songId = STUDIO.song.id;
        STUDIO_BROWSER.clipId = STUDIO.id;
      }
      studioBrowserRender();
    }
  } else if (typeof studioBrowserStop === 'function') studioBrowserStop();
  document.getElementById('studioProjectsToggle').setAttribute('aria-expanded',String(expanded));
  requestAnimationFrame(() => { studioDraw(); studioRenderLyricTimeline(); });
}
function studioLyricStanzas(text) {
  const clean = String(text || '').replace(/\r/g, '').trim();
  if (!clean) return '<div class="stz">No lyrics available for this song.</div>';
  return clean.split(/\n\s*\n+/).map(block => `<div class="stz">${block.split('\n').map(line => `<div>${esc(line)}</div>`).join('')}</div>`).join('');
}
function studioReopen(id) {
  const project = STUDIO.projects.find(p => p.id === id);
  if (project) openStudio(project.song_id, project);
}
function studioEditor(name) {
  const s = STUDIO.song;
  document.getElementById('studioEditor').innerHTML = `<div class="studio-song"><span class="studio-kicker">${esc(s.assigned_artist || 'Unassigned')} / ${esc(s.version || '')}</span><span>${studioTime(STUDIO.duration)} · Original audio</span></div>
    <nav class="studio-tabs" aria-label="Studio steps"><button id="studioTab-clip" class="i-btn-ghost" aria-pressed="true" onclick="studioSetTab('clip')">1 · Clip selection</button><button id="studioTab-lyrics" class="i-btn-ghost" aria-pressed="false" onclick="studioSetTab('lyrics')">2 · Lyrics & timing</button></nav>
    <div class="studio-selection-flow" id="studioSelectionFlow"><button class="i-btn-ghost" id="studioStage-start" onclick="studioSetStage('start')"></button><span>→</span><button class="i-btn-ghost" id="studioStage-end" onclick="studioSetStage('end')"></button><button class="i-btn-hot" id="studioLockBoundary" onclick="studioLockBoundary()"></button><span id="studioSelectionHint"></span></div>
    <div class="studio-wave-wrap" id="studioClipWave"><canvas id="studioWave" aria-label="Song waveform. Click to choose a boundary. Right-click to play from that spot." role="img"></canvas><span id="studioWaveSelection"></span><span id="studioOvershootZone" hidden></span><div id="studioUsedZones" aria-hidden="true"></div><i id="studioPreviewMarker" aria-hidden="true"></i><i id="studioPlayhead"></i><output id="studioPlayheadTime" aria-hidden="true">0:00.0</output></div>
    <div class="studio-scale"><span>0:00.0</span><span>${studioTime(STUDIO.duration)}</span></div>
    <div class="studio-transport"><button class="i-btn-hot" id="studioPlay" onclick="studioTogglePlay()">Play / pause</button><button class="i-btn-ghost" id="studioPlaySection" onclick="studioPlaySelection()">Play section</button><label><input id="studioLoop" type="checkbox" onchange="STUDIO.selectionPlayback=true"> Loop section</label><output id="studioClock">0:00.0</output><label>Volume <input aria-label="Studio volume" type="range" min="0" max="1" step=".02" value="${studioAudio.volume}" oninput="studioAudio.volume=+this.value"></label></div>
    <p class="studio-preview-hint" id="studioPreviewHint"></p>
    <label class="studio-used-toggle" id="studioUsedToggle" hidden><input type="checkbox" id="studioUsedShow" onchange="studioShowUsed(this.checked)"> Show old clips on timeline <select id="studioUsedDay" aria-label="Show clips from day" onchange="studioShowDay(this.value)" hidden></select></label>
    <p class="studio-used-note" id="studioUsedNote" hidden></p>
    <div class="studio-end-preview" id="studioEndPreview" hidden><label>Lead-in <input id="studioLeadIn" type="number" min="0" max="30" step=".5" value="${STUDIO_PREVIEW.leadIn}" onchange="studioPreviewSetting('leadIn',this.value)">s</label><label><input id="studioPlayPast" type="checkbox" ${STUDIO_PREVIEW.playPast ? 'checked' : ''} onchange="studioPreviewSetting('playPast',this.checked)"> Play past end</label><label>Overshoot <input id="studioOvershoot" type="number" min="0" max="30" step=".5" value="${STUDIO_PREVIEW.overshoot}" onchange="studioPreviewSetting('overshoot',this.value)">s</label></div>
    <label class="studio-seek-label"><span id="studioSeekLabel">Song position</span><input id="studioSeek" type="range" min="0" max="${STUDIO.duration}" step=".1" value="0" aria-label="Song position"></label>
    <div class="studio-edges" id="studioEdges">${['start','end'].map(edge => `<section class="studio-edge" id="studioEdge-${edge}"><div class="studio-edge-heading"><h3>${edge === 'start' ? 'Clip starts' : 'Clip ends'}</h3><button class="i-btn-ghost" id="studioLock-${edge}" onclick="studioLockBoundary('${edge}')">Lock ${edge}</button></div><div class="studio-edge-controls"><input id="studioTime-${edge}" aria-label="${edge} time, minutes colon seconds" value="${studioTime(STUDIO[edge])}" onchange="studioTyped('${edge}',this)"><div class="studio-nudge-grid"><button class="i-btn-ghost" onclick="studioNudge('${edge}',-.5)">−0.5s</button><button class="i-btn-ghost" onclick="studioNudge('${edge}',-.1)">−0.1s</button><button class="i-btn-ghost" onclick="studioNudge('${edge}',.1)">+0.1s</button><button class="i-btn-ghost" onclick="studioNudge('${edge}',.5)">+0.5s</button></div><button class="i-btn-ghost" id="studioFineBtn-${edge}" aria-expanded="false" onclick="studioFine('${edge}')">Fine adjust</button></div><input id="studioRange-${edge}" type="range" min="0" max="${STUDIO.duration}" step=".1" value="${STUDIO[edge]}" aria-label="Clip ${edge}"><div class="studio-fine" id="studioFine-${edge}" hidden><div class="studio-scale"><span id="studioLow-${edge}"></span><button class="i-text-btn" onclick="studioRecenter('${edge}')">Recenter</button><span id="studioHigh-${edge}"></span></div><input id="studioFineRange-${edge}" type="range" step=".1" aria-label="Fine clip ${edge}"><small>Fixed 10-second window · pauses while dragging</small></div></section>`).join('')}<button class="i-btn-hot studio-edges-align" id="studioEdgesAlign" type="button" onclick="studioSetTab('lyrics')" hidden>Align lyrics →</button></div>
    <aside id="studioClipLyrics" class="studio-clip-lyrics" aria-labelledby="studioClipLyricsTitle"><div class="studio-clip-lyrics-heading"><h3 id="studioClipLyricsTitle">Song lyrics</h3><span>DistroKid · sound directions removed</span></div><div class="studio-clip-lyrics-text" tabindex="0"><div class="studio-clip-lyrics-cols">${studioLyricStanzas(distroKidLyrics(s.lyrics || ''))}</div></div></aside>
    <section id="studioLyricsPanel" class="studio-lyrics-panel" hidden></section>
    <footer class="studio-export"><strong id="studioLength"></strong><button class="i-btn-hot" id="studioToLibrary" onclick="studioSaveToLibrary(this)">Save to library</button></footer>
    <p class="studio-footnote" id="studioLibraryLine"></p>
    <p class="studio-footnote">Saved projects remember your clip and lyric timing. LRC timestamps begin at the clip’s start.</p>`;
  document.getElementById('studioWave').addEventListener('click', e => {
    const rect = e.currentTarget.getBoundingClientRect();
    studioTimelineSeek((e.clientX - rect.left) / rect.width * STUDIO.duration);
  });
  document.getElementById('studioWave').addEventListener('contextmenu', e => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    studioPlayFrom((e.clientX - rect.left) / rect.width * STUDIO.duration);
  });
  for (const edge of ['start', 'end']) {
    const field = document.getElementById(`studioTime-${edge}`);
    field.addEventListener('blur', () => studioTyped(edge, field));
    field.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); studioTyped(edge, field); } });
    studioWireRange(document.getElementById(`studioRange-${edge}`), edge);
    studioWireRange(document.getElementById(`studioFineRange-${edge}`), edge);
  }
  studioWireRange(document.getElementById('studioSeek'), null);
  const clipWorkspace = document.createElement('div');
  clipWorkspace.id = 'studioClipWorkspace';
  clipWorkspace.className = 'studio-clip-workspace';
  const clipEdges = document.getElementById('studioEdges');
  clipEdges.before(clipWorkspace);
  clipWorkspace.append(document.getElementById('studioClipLyrics'), clipEdges);
  const waveWrap = document.getElementById('studioClipWave');
  waveWrap.append(document.getElementById('studioUsedToggle'), document.getElementById('studioUsedNote'));
  const exportBar = document.querySelector('#studioEditor .studio-export');
  exportBar.insertBefore(document.getElementById('studioLibraryLine'), document.getElementById('studioToLibrary'));
  const meta = document.getElementById('studioMeta');
  if (meta) meta.textContent = `${s.assigned_artist || 'Unassigned'} · ${s.version || ''} · ${studioTime(STUDIO.duration)} · Original audio`;
  STUDIO.waveObserver?.disconnect();
  if (window.ResizeObserver) { STUDIO.waveObserver = new ResizeObserver(() => studioDraw()); STUDIO.waveObserver.observe(waveWrap); }
  studioRenderLyrics(); studioSelectionControls(); studioDraw(); studioSync(); studioLibraryLine();
}
function studioSetTab(tab) {
  STUDIO.tab = tab;
  document.getElementById('studioEdges').hidden = tab !== 'clip';
  document.getElementById('studioSelectionFlow').hidden = tab !== 'clip';
  document.getElementById('studioLyricsPanel').hidden = tab !== 'lyrics';
  document.getElementById('studioClipLyrics').hidden = tab !== 'clip';
  document.getElementById('studioClipWorkspace').hidden = tab !== 'clip';
  document.getElementById('studioPanel').classList.toggle('studio-aligning', tab === 'lyrics');
  studioMessage(tab === 'lyrics' ? 'Choose clip lyrics, align them, then fine-tune on the timeline.' : 'Click the timeline to choose a boundary, then lock it in.');
  for (const name of ['clip', 'lyrics']) document.getElementById(`studioTab-${name}`).setAttribute('aria-pressed', String(tab === name));
  if (tab === 'lyrics' && (STUDIO.previewPoint < STUDIO.start || STUDIO.previewPoint >= STUDIO.end)) studioRememberPreview(STUDIO.start);
  studioDraw(); studioRenderLyricTimeline(); studioSync();
}
function studioSetStage(stage, previewEdge = stage) {
  STUDIO.selectionStage = stage;
  STUDIO.dirty = true;
  STUDIO.selectionPlayback = false;
  if (previewEdge === 'start' || previewEdge === 'end') studioRememberPreview(STUDIO[previewEdge], previewEdge);
  studioSelectionControls(); studioSync();
}
function studioLockBoundary(edge) {
  if (edge && edge !== STUDIO.selectionStage) {
    if (edge === 'start' || STUDIO.selectionStage === 'locked') studioSetStage(edge);
    return;
  }
  if (STUDIO.selectionStage === 'locked') { studioSetTab('lyrics'); return; }
  // Activate end selection without replacing the chosen start replay point.
  if (STUDIO.selectionStage === 'start') studioSetStage('end', 'start');
  else studioSetStage('locked');
}
function studioSelectionControls() {
  const stage = STUDIO.selectionStage;
  document.getElementById('studioStage-start').textContent = `1 · Start ${studioTime(STUDIO.start)}${stage !== 'start' ? ' · Locked' : ''}`;
  document.getElementById('studioStage-end').textContent = `2 · End ${studioTime(STUDIO.end)}${stage === 'locked' ? ' · Locked' : ''}`;
  document.getElementById('studioStage-end').disabled = stage === 'start';
  document.getElementById('studioLockBoundary').textContent = stage === 'start' ? 'Lock start →' : stage === 'end' ? 'Lock end ✓' : 'Align lyrics →';
  document.getElementById('studioSelectionHint').textContent = stage === 'locked' ? 'Clip locked. Timeline clicks now seek. Click a boundary above to edit it.' : `Timeline clicks set the ${stage}. Lock it when it sounds right.`;
  const alignBtn = document.getElementById('studioEdgesAlign');
  if (alignBtn) alignBtn.hidden = stage !== 'locked';
  for (const edge of ['start','end']) {
    const section = document.getElementById(`studioEdge-${edge}`);
    section?.classList.toggle('studio-edge-active', edge === stage);
    section?.querySelectorAll('input,button').forEach(el => { el.disabled = edge === 'end' && stage === 'start'; });
    const lock = document.getElementById(`studioLock-${edge}`);
    if (lock) {
      const locked = edge === 'start' ? stage !== 'start' : stage === 'locked';
      lock.textContent = locked ? `✓ ${edge === 'start' ? 'Start' : 'End'} set · Edit` : `Lock ${edge}`;
      lock.disabled = edge === 'end' && stage === 'start';
      lock.classList.toggle('studio-lock-ready', edge === stage);
    }
  }
}
// The position bar only moves where playback starts; it never touches the start/end markers.
// Right-click on the waveform: play from that spot, ignoring the clip's end. Start/end markers stay put.
async function studioPlayFrom(time) {
  time = Math.max(0, Math.min(STUDIO.duration, time));
  STUDIO.selectionPlayback = false; STUDIO.stopAt = null;
  studioRememberPreview(time);
  STUDIO.loopStart = time;
  try { await studioAudio.play(); } catch (error) { studioMessage(error.message, true); }
  studioSync();
}
function studioPlaybackSeek(value) {
  STUDIO.selectionPlayback = false;
  studioRememberPreview(value);
  studioSync();
}
function studioTimelineSeek(value) {
  value = Math.max(0, Math.min(STUDIO.duration, value));
  STUDIO.selectionPlayback = false;
  if (STUDIO.tab === 'clip' && STUDIO.selectionStage !== 'locked') {
    studioSetEdge(STUDIO.selectionStage, value, true);
    if (STUDIO.selectionStage === 'end') {
      studioAudio.currentTime = studioPreviewPosition();
      STUDIO.loopStart = studioAudio.currentTime;
      STUDIO.selectionPlayback = true;
    }
  }
  else studioRememberPreview(value);
  studioSync();
}
function studioSetEdge(edge, value, seek = false) {
  value = Math.round(value * 10) / 10;
  if (!Number.isFinite(value)) { studioMessage('Use m:ss.t, for example 1:05.6.', true); studioSync(); return; }
  const minimum = edge === 'start' ? 0 : STUDIO.start + .1;
  const maximum = edge === 'start' ? (STUDIO.selectionStage === 'start' ? STUDIO.duration : STUDIO.end) - .1 : STUDIO.duration;
  if (minimum > maximum) return;
  STUDIO[edge] = Math.max(minimum, Math.min(maximum, value));
  if (STUDIO.selectionStage === 'locked') STUDIO.selectionStage = 'end';
  if (edge === 'start' && STUDIO.start >= STUDIO.end) STUDIO.end = STUDIO.duration;
  const window = STUDIO.windows[edge];
  if (window && (STUDIO[edge] < window[0] || STUDIO[edge] > window[1])) {
    delete STUDIO.windows[edge];
    document.getElementById(`studioFine-${edge}`).hidden = true;
    document.getElementById(`studioFineBtn-${edge}`).setAttribute('aria-expanded', 'false');
  }
  STUDIO.dirty = true;
  studioRememberPreview(STUDIO[edge], edge);
  studioSelectionControls();
  studioRefreshLyricTimes();
  studioSync();
}
function studioTyped(edge, input) {
  const value = studioParse(input.value);
  if (value !== STUDIO[edge]) studioSetEdge(edge, value);
  input.value = studioTime(STUDIO[edge]);
}
function studioNudge(edge, amount) { studioSetEdge(edge, STUDIO[edge] + amount, true); }
function studioFine(edge) {
  const area = document.getElementById(`studioFine-${edge}`);
  area.hidden = !area.hidden;
  document.getElementById(`studioFineBtn-${edge}`).setAttribute('aria-expanded', String(!area.hidden));
  if (!area.hidden) studioRecenter(edge);
}
function studioRecenter(edge) {
  const width = Math.min(10, STUDIO.duration);
  const low = Math.floor(Math.max(0, Math.min(STUDIO.duration - width, STUDIO[edge] - width / 2)) * 10) / 10;
  STUDIO.windows[edge] = [low, low + width];
  const range = document.getElementById(`studioFineRange-${edge}`);
  range.min = low; range.max = low + width; range.value = STUDIO[edge];
  document.getElementById(`studioLow-${edge}`).textContent = studioTime(low);
  document.getElementById(`studioHigh-${edge}`).textContent = studioTime(low + width);
}
function studioWireRange(range, edge) {
  range.addEventListener('pointerdown', e => {
    STUDIO.drag = { range, edge, playing: !studioAudio.paused };
    studioAudio.pause();
    try { range.setPointerCapture(e.pointerId); } catch (_) {}
  });
  range.addEventListener('input', () => {
    if (edge) studioSetEdge(edge, +range.value, true);
    else studioPlaybackSeek(+range.value);
  });
  range.addEventListener('pointerup', () => studioEndDrag(true));
  range.addEventListener('pointercancel', () => studioEndDrag(true));
  range.addEventListener('lostpointercapture', () => studioEndDrag(true));
}
function studioEndDrag(resume) {
  const drag = STUDIO.drag;
  STUDIO.drag = null;
  if (drag?.playing && resume && document.getElementById('studioPanel')) {
    studioPlayPreview();
  }
  studioSync();
}
async function studioTogglePlay() {
  if (!studioAudio.paused) { studioAudio.pause(); STUDIO.resumeBox = STUDIO.tab === 'lyrics'; return; }
  // After pausing on the lyrics step, Play replays the lyric box the playhead is in.
  if (STUDIO.resumeBox && STUDIO.tab === 'lyrics') {
    const now = studioAudio.currentTime;
    const index = STUDIO.lyrics.findIndex((line, i) => line.time != null && now >= line.time && now < (studioLineEnd(i) ?? line.time));
    if (index >= 0) { studioRememberPreview(STUDIO.lyrics[index].time); }
  }
  STUDIO.resumeBox = false;
  await studioPlayPreview();
}
function studioRememberPreview(value, edge = null) {
  STUDIO.resumeBox = false;
  STUDIO.previewPoint = Math.max(0, Math.min(STUDIO.duration, value));
  STUDIO.previewEdge = edge;
  studioAudio.currentTime = STUDIO.previewPoint;
}
const STUDIO_PREVIEW = (() => {
  const d = { leadIn: 3, overshoot: 3, playPast: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem('irisEndPreview') || '{}') }; } catch (_) { return d; }
})();
function studioPreviewSetting(key, value) {
  STUDIO_PREVIEW[key] = key === 'playPast' ? !!value : Math.max(0, Math.min(30, +value || 0));
  try { localStorage.setItem('irisEndPreview', JSON.stringify(STUDIO_PREVIEW)); } catch (_) {}
  studioSync();
}
function studioUsedClips() {
  return (STUDIO.projects || []).filter(p => STUDIO.song && p.song_id === STUDIO.song.id && p.id !== STUDIO.id && p.end > p.start);
}
function studioUsedVisible() { try { return localStorage.getItem('irisStudioShowUsed') !== '0'; } catch (_) { return true; } }
function studioShowUsed(on) { try { localStorage.setItem('irisStudioShowUsed', on ? '1' : '0'); } catch (_) {} studioRenderUsed(); }
const STUDIO_DAY_COLORS = ['#ffc248', '#ff6b9d', '#9be15d', '#ff7a4d', '#f2f2f7', '#e8a0ff'];
function studioClipDay(p) {
  const raw = p.created_at || p.updated_at || '';
  const d = new Date(String(raw).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return 'unknown';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function studioDayLabel(day) {
  if (day === 'unknown') return 'Unknown day';
  const d = new Date(day + 'T12:00:00');
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
async function studioTogglePriority(event, id) {
  event?.stopPropagation(); event?.preventDefault();
  const p = (STUDIO.projects || []).find(x => x.id === id);
  if (!p) return;
  const next = !p.priority;
  try {
    await api(`/api/clips/${id}`, { method: 'PATCH', body: JSON.stringify({ priority: next }) });
    p.priority = next ? 1 : 0;
    studioRenderUsed();
  } catch (error) { console.error(error); }
}
function studioShowDay(day) { STUDIO.usedDay = day; studioRenderUsed(); }
function studioRenderUsed() {
  const zones = document.getElementById('studioUsedZones'), note = document.getElementById('studioUsedNote');
  if (!zones || !note) return;
  const used = studioUsedClips();
  const days = [...new Set(used.map(studioClipDay))].sort();
  const color = day => STUDIO_DAY_COLORS[days.indexOf(day) % STUDIO_DAY_COLORS.length];
  if (STUDIO.usedDay && !days.includes(STUDIO.usedDay)) STUDIO.usedDay = '';
  const shown = STUDIO.usedDay ? used.filter(p => studioClipDay(p) === STUDIO.usedDay) : used;
  const sel = document.getElementById('studioUsedDay');
  if (sel) {
    const opts = `<option value="">All days</option>` + days.slice().reverse().map(d => `<option value="${d}">${esc(studioDayLabel(d))} (${used.filter(p => studioClipDay(p) === d).length})</option>`).join('');
    if (sel._opts !== opts) { sel._opts = opts; sel.innerHTML = opts; }
    sel.value = STUDIO.usedDay || '';
    sel.hidden = !days.length;
  }
  const sig = shown.map(p => `${p.id}:${p.start}:${p.end}:${p.priority ? 1 : 0}`).join('|') + `|${STUDIO.duration}|${days.join(',')}`;
  if (zones._sig !== sig) {
    zones._sig = sig;
    zones.innerHTML = shown.map(p => `<span class="studio-used-zone${p.priority ? ' studio-used-priority' : ''}" style="--zc:${color(studioClipDay(p))};left:${p.start / STUDIO.duration * 100}%;width:${(p.end - p.start) / STUDIO.duration * 100}%" title="${esc(studioDayLabel(studioClipDay(p)))}"><b><button type="button" class="studio-used-star${p.priority ? ' on' : ''}" title="${p.priority ? 'Priority. Click to remove' : 'Mark as priority'}" aria-pressed="${p.priority ? 'true' : 'false'}" onpointerdown="event.stopPropagation()" onmousedown="event.stopPropagation()" onclick="studioTogglePriority(event,${p.id})">${p.priority ? '\u2605' : '\u2606'}</button>c${String(p.id).padStart(4, '0')}</b></span>`).join('');
  }
  const showUsed = studioUsedVisible();
  zones.hidden = !showUsed;
  const tog = document.getElementById('studioUsedToggle'), box = document.getElementById('studioUsedShow');
  if (tog) tog.hidden = !used.length;
  let legend = document.getElementById('studioUsedLegend');
  if (!legend && tog) { legend = document.createElement('span'); legend.id = 'studioUsedLegend'; tog.append(legend); }
  if (legend) legend.innerHTML = days.length > 1 ? days.map(d => `<i style="background:${color(d)}"></i>${esc(studioDayLabel(d))}`).join('') : '';
  if (box) box.checked = showUsed;
  note.hidden = !used.length;
  const hit = used.filter(p => STUDIO.start < p.end && STUDIO.end > p.start);
  const list = used.map(p => `c${String(p.id).padStart(4, '0')} ${studioTime(p.start)}–${studioTime(p.end)}`).join(' · ');
  note.classList.toggle('studio-used-overlap', hit.length > 0);
  note.textContent = !used.length ? '' : hit.length
    ? `Overlaps ${hit.map(p => `c${String(p.id).padStart(4, '0')}`).join(', ')}`
    : `Already clipped from this song (striped on the timeline): ${list}`;
  note.title = hit.length ? hit.map(p => `c${String(p.id).padStart(4, '0')} ${studioTime(p.start)}–${studioTime(p.end)}`).join(' · ') : list;
}
function studioStopPoint() { return STUDIO.stopAt != null ? STUDIO.stopAt : STUDIO.end; }
function studioPreviewPosition() {
  if (STUDIO.tab === 'clip' && STUDIO.previewEdge === 'end') return Math.max(STUDIO.start, STUDIO.previewPoint - STUDIO_PREVIEW.leadIn);
  return STUDIO.tab === 'lyrics' ? Math.max(STUDIO.start, Math.min(STUDIO.end - .001, STUDIO.previewPoint)) : STUDIO.previewPoint;
}
async function studioPlayPreview() {
  STUDIO.selectionPlayback = STUDIO.tab === 'lyrics' || STUDIO.previewEdge === 'end' || !!document.getElementById('studioLoop')?.checked;
  const endPreview = STUDIO.tab === 'clip' && STUDIO.previewEdge === 'end';
  STUDIO.stopAt = endPreview && STUDIO_PREVIEW.playPast ? Math.min(STUDIO.duration, STUDIO.previewPoint + STUDIO_PREVIEW.overshoot) : null;
  studioAudio.currentTime = studioPreviewPosition();
  if (STUDIO.selectionPlayback && !endPreview && (studioAudio.currentTime < STUDIO.start || studioAudio.currentTime >= studioStopPoint())) studioAudio.currentTime = STUDIO.start;
  STUDIO.loopStart = studioAudio.currentTime;
  try { await studioAudio.play(); } catch (error) { studioMessage(error.message, true); }
}
async function studioPlaySelection() {
  STUDIO.selectionPlayback = true; STUDIO.stopAt = null;
  studioAudio.currentTime = STUDIO.start;
  STUDIO.loopStart = STUDIO.start;
  try { await studioAudio.play(); } catch (error) { studioMessage(error.message, true); }
}
function studioLoopPosition() {
  const point = STUDIO.loopStart;
  if (STUDIO.stopAt != null && point != null) return point;
  return point != null && point >= STUDIO.start && point < STUDIO.end ? point : STUDIO.start;
}
function studioSync() {
  if (!STUDIO.song || !document.getElementById('studioSeek')) return;
  const clock = document.getElementById('studioClock');
  const clipOnly = STUDIO.tab === 'lyrics';
  const seek = document.getElementById('studioSeek');
  document.getElementById('studioPlaySection').hidden = clipOnly;
  document.getElementById('studioSeekLabel').textContent = clipOnly ? 'Clip position' : 'Song position';
  seek.min = clipOnly ? STUDIO.start : 0; seek.max = clipOnly ? STUDIO.end : STUDIO.duration;
  const clipNow = Math.max(0, Math.min(STUDIO.end - STUDIO.start, studioAudio.currentTime - STUDIO.start));
  clock.textContent = clipOnly ? `${studioTime(clipNow)} / ${studioTime(STUDIO.end - STUDIO.start)}` : studioTime(studioAudio.currentTime);
  document.getElementById('studioPlay').textContent = studioAudio.paused ? 'Play' : 'Pause';
  if (STUDIO.drag?.range?.id !== 'studioSeek') seek.value = studioAudio.currentTime;
  document.getElementById('studioLength').textContent = `${studioTime(STUDIO.end - STUDIO.start)} selected${STUDIO.dirty ? ' · Unsaved' : ''}`;
  for (const edge of ['start', 'end']) {
    const field = document.getElementById(`studioTime-${edge}`);
    if (document.activeElement !== field) field.value = studioTime(STUDIO[edge]);
    for (const prefix of ['studioRange-', 'studioFineRange-']) {
      const range = document.getElementById(prefix + edge);
      if (range !== STUDIO.drag?.range) range.value = STUDIO[edge];
    }
  }
  studioRenderUsed();
  const endPrev = STUDIO.tab === 'clip' && STUDIO.previewEdge === 'end';
  document.getElementById('studioEndPreview').hidden = !endPrev;
  const zone = document.getElementById('studioOvershootZone');
  zone.hidden = !(endPrev && STUDIO_PREVIEW.playPast);
  if (!zone.hidden) { const z = Math.min(STUDIO.duration, STUDIO.previewPoint + STUDIO_PREVIEW.overshoot); zone.style.left = `${STUDIO.previewPoint / STUDIO.duration * 100}%`; zone.style.width = `${Math.max(0, z - STUDIO.previewPoint) / STUDIO.duration * 100}%`; }
  const mark = document.getElementById('studioWaveSelection');
  mark.style.left = `${STUDIO.start / STUDIO.duration * 100}%`;
  mark.style.width = `${(STUDIO.end - STUDIO.start) / STUDIO.duration * 100}%`;
  document.getElementById('studioPlayhead').style.left = `${studioAudio.currentTime / STUDIO.duration * 100}%`;
  const label = document.getElementById('studioPlayheadTime');
  label.textContent = studioTime(studioAudio.currentTime);
  label.style.left = `clamp(38px, ${studioAudio.currentTime / STUDIO.duration * 100}%, calc(100% - 38px))`;
  document.getElementById('studioPreviewMarker').style.left = `${STUDIO.previewPoint / STUDIO.duration * 100}%`;
  document.getElementById('studioPreviewHint').textContent = STUDIO.previewEdge === 'end' && STUDIO.tab === 'clip'
    ? `Play previews ${studioTime(studioPreviewPosition())} → ${studioTime(STUDIO_PREVIEW.playPast ? Math.min(STUDIO.duration, STUDIO.previewPoint + STUDIO_PREVIEW.overshoot) : STUDIO.previewPoint)}${STUDIO_PREVIEW.playPast ? ' (runs past the end)' : ''}. The selected end stays fixed.`
    : `Play always restarts at ${studioTime(studioPreviewPosition())}. Click or adjust the timeline to change it.`;
  studioLyricPlayback();
  studioLyricTimelineSync();
}
function studioTick() {
  STUDIO.frame = null;
  if (!document.getElementById('studioPanel')) { studioAudio.pause(); return; }
  if (STUDIO.selectionPlayback && !STUDIO.drag && studioAudio.currentTime >= studioStopPoint()) {
    if (document.getElementById('studioLoop')?.checked) studioAudio.currentTime = studioLoopPosition();
    else { studioAudio.pause(); studioAudio.currentTime = studioStopPoint(); }
  }
  studioSync();
  if (!studioAudio.paused) STUDIO.frame = requestAnimationFrame(studioTick);
}
studioAudio.addEventListener('play', () => { if (!STUDIO.frame) studioTick(); });
studioAudio.addEventListener('pause', studioSync);
studioAudio.addEventListener('timeupdate', () => {
  if (STUDIO.selectionPlayback && !STUDIO.drag && studioAudio.currentTime >= studioStopPoint() && !studioAudio.paused) {
    if (document.getElementById('studioLoop')?.checked) studioAudio.currentTime = studioLoopPosition();
    else { studioAudio.pause(); studioAudio.currentTime = studioStopPoint(); }
  }
  studioSync();
});
studioAudio.addEventListener('ended', () => {
  if (STUDIO.selectionPlayback && document.getElementById('studioLoop')?.checked) {
    studioAudio.currentTime = studioLoopPosition(); studioAudio.play().catch(() => {});
  }
});
studioAudio.addEventListener('error', () => studioMessage('The audio could not be played. Check that the source file is available.', true));
function studioDraw() {
  const canvas = document.getElementById('studioWave');
  if (!canvas || !STUDIO.peaks.length) return;
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.strokeStyle = '#58d4e5'; ctx.lineWidth = 1;
  const peak = Math.max(.05, ...STUDIO.peaks);
  for (let x = 0; x < rect.width; x += 2) {
    const value = STUDIO.peaks[Math.min(STUDIO.peaks.length - 1, Math.floor(x / rect.width * STUDIO.peaks.length))];
    const height = Math.max(1, value / peak * rect.height * .43);
    ctx.beginPath(); ctx.moveTo(x, rect.height / 2 - height); ctx.lineTo(x, rect.height / 2 + height); ctx.stroke();
  }
}
window.addEventListener('resize', () => { studioDraw(); studioRenderLyricTimeline(); });
function studioPayload() {
  return { song_id: STUDIO.song.id, fingerprint: STUDIO.fingerprint,
    name: studioClipName(), start: STUDIO.start, end: STUDIO.end,
    selection_stage: STUDIO.selectionStage, lyrics: STUDIO.lyrics.map(line => ({ ...line })) };
}
async function studioSave(asNew = false, toLibrary = false) {
  if (STUDIO.saving) return;
  STUDIO.saving = true;
  const token = STUDIO.request;
  const payload = studioPayload();
  const snapshot = JSON.stringify(payload);
  if (!asNew && STUDIO.id != null) payload.id = STUDIO.id;
  try {
    const saved = await api('/api/studio/projects', { method: 'POST', body: JSON.stringify(payload) });
    if (token !== STUDIO.request) return;
    STUDIO.id = saved.id;
    // Do not mark newer edits as saved if they changed during the request.
    STUDIO.dirty = JSON.stringify(studioPayload()) !== snapshot;
    STUDIO.projects = (await api('/api/studio/projects')).projects;
    if (token !== STUDIO.request) return;
    studioProjects(); studioSync(); studioMessage('Project saved.');
    STUDIO.folder = STUDIO.projects.find(p => p.id === saved.id)?.folder || '';
    // A clip already in the library is re-filed on every save, so its audio and lyric files never go stale.
    if (toLibrary || (STUDIO.folder && !asNew)) await studioSyncLibrary(saved.id, token);
    else studioLibraryLine();
  } catch (error) { if (token === STUDIO.request) studioMessage(error.message, true); }
  finally { STUDIO.saving = false; }
}
async function studioSyncLibrary(id, token = STUDIO.request) {
  studioMessage('Writing the clip folder: audio, lyrics, and details…');
  const result = await api(`/api/clips/${id}/sync`, { method: 'POST' });
  if (token !== STUDIO.request) return;
  STUDIO.folder = result.clip.folder;
  STUDIO.projects = (await api('/api/studio/projects')).projects;
  if (token !== STUDIO.request) return;
  STUDIO.libraryOk = true;
  studioProjects(); studioLibraryLine();
  studioMessage(result.lyrics_written ? 'Saved to the clips library with timestamped lyrics.' : 'Saved to the clips library. No lyric files yet: every lyric line needs a timestamp.');
}
async function studioSaveToLibrary(button) {
  if (STUDIO.saving) return;
  button.disabled = true;
  STUDIO.libraryOk = false;
  const savedId = () => STUDIO.id;
  try { await studioSave(false, true); } finally { if (button.isConnected) button.disabled = false; }
  // Saved: go back to wherever Studio was opened from.
  if (!STUDIO.libraryOk || savedId() == null) return;
  const id = savedId(), fromClips = STUDIO.cameFromClips;
  closeStudio();
  if (document.getElementById('studioPanel')) return;   // user chose to keep editing
  if (fromClips) openClips(id);
}
function studioLibraryLine() {
  const line = document.getElementById('studioLibraryLine');
  if (!line) return;
  line.innerHTML = STUDIO.folder
    ? `In the clips library: <code>${esc(STUDIO.folder)}</code> <button class="i-text-btn" onclick="studioReveal(STUDIO.id)">Show in folder</button> <button class="i-text-btn" onclick="openClips(${STUDIO.id})">Open in Clip calendar</button>`
    : 'Not in the clips library yet. “Save to library” files the audio and timestamped lyrics together in one folder.';
}
function studioRevealSaved(id) { return studioReveal(id); }
async function studioReveal(id) {
  try { await api(`/api/clips/${id}/reveal`, { method: 'POST' }); studioMessage('Opened in Explorer.'); }
  catch (error) { studioMessage(error.message, true); }
}
async function studioDownload(payload = studioPayload(), button = document.getElementById('studioDownload')) {
  const token = STUDIO.request;
  button.disabled = true; studioMessage('Rendering your selected WAV clip…');
  try {
    const response = await fetch('/api/studio/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error((await response.json()).error || 'Export failed.');
    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const utf = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const plain = disposition.match(/filename="([^"]+)"|filename=([^;]+)/i);
    const name = utf ? decodeURIComponent(utf[1]) : (plain?.[1] || plain?.[2] || 'Iris clip.wav');
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    if (token === STUDIO.request) studioMessage('WAV clip rendered; download requested. Your original is untouched.');
  } catch (error) { if (token === STUDIO.request) studioMessage(error.message, true); }
  finally { if (button.isConnected) button.disabled = false; }
}
document.addEventListener('keydown', e => {
  if (!document.getElementById('studioPanel')) return;
  e.stopImmediatePropagation();
  if (e.key === 'Escape') { e.preventDefault();
    if (!document.getElementById('studioProjectDrawer')?.hidden) { studioToggleProjects(false); document.getElementById('studioProjectsToggle').focus(); }
    else closeStudio();
    return;
  }
  if (STUDIO.browserOpen && e.code === 'Space' && !['INPUT','SELECT','TEXTAREA','BUTTON'].includes(e.target.tagName)) {
    e.preventDefault(); if (!e.repeat && typeof studioBrowserPlay === 'function') studioBrowserPlay(); return;
  }
  if (e.key === 'Enter' && /^studioTime-(start|end)$/.test(e.target.id)) {
    e.preventDefault(); studioTyped(e.target.id.endsWith('start') ? 'start' : 'end', e.target); return;
  }
  if (e.key === 'Enter' && /^studioLyricTime-\d+$/.test(e.target.id)) {
    e.preventDefault(); studioTypeLyricTime(+e.target.id.split('-')[1], e.target); return;
  }
  if (e.key === 'Tab') {
    const items = [...document.querySelectorAll('#studioPanel button,#studioPanel input,#studioPanel textarea,#studioPanel select')].filter(el => !el.disabled && el.offsetParent !== null);
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    return;
  }
  const nonText = e.target.tagName === 'INPUT' && ['checkbox','radio','range','button'].includes(e.target.type);
  if (['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName) && !(nonText && e.code === 'Space')) return;
  if (STUDIO.tab === 'lyrics' && STUDIO.lyricMode === 'edit' && STUDIO.tapping && e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); studioStampNext(); return; }
  if (STUDIO.tab === 'lyrics' && STUDIO.tapping && e.code === 'KeyT' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat) { e.preventDefault(); studioStampNext(); return; }
  // Space belongs to transport even when a tool button still has focus.
  // Cancel native button activation; Enter remains available to activate it.
  if (e.code === 'Space' && !STUDIO.browserOpen && STUDIO.song && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    if (!e.repeat) studioTogglePlay();
  }
}, true);
window.addEventListener('keyup', e => {
  // Checkboxes toggle on Space keyup; keep Space for transport only.
  if (e.code === 'Space' && STUDIO.song && document.getElementById('studioPanel') && e.target.tagName === 'INPUT' && ['checkbox','radio'].includes(e.target.type)) e.preventDefault();
}, true);
window.addEventListener('beforeunload', e => {
  if (document.getElementById('studioPanel') && STUDIO.dirty) { e.preventDefault(); e.returnValue = ''; }
});
