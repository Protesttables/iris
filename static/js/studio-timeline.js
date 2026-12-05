/* Clip-relative editing; saved coordinates always remain relative to the song. */
function studioCancelAlignment() {
  STUDIO.alignmentToken = (STUDIO.alignmentToken || 0) + 1;
  clearTimeout(STUDIO.alignmentTimer);
  STUDIO.aligning = false;
}
function studioAlignmentMessage(text, error = false) {
  const output = document.getElementById('studioAlignmentStatus');
  if (output) { output.textContent = text; output.classList.toggle('error',error); output.classList.toggle('ok',text.startsWith('✓')); }
}
async function studioAutoAlign() {
  if (STUDIO.aligning) return;
  STUDIO.tapping = false;
  if (!document.getElementById('studioAlignText').value.trim()) { studioAlignmentMessage('Pick the lyrics for this clip first.', true); return; }
  let lines;
  try { lines = studioParseLyrics(distroKidLyrics(document.getElementById('studioAlignText').value)); }
  catch (error) { studioAlignmentMessage(error.message,true); return; }
  studioAudio.pause();
  const token = (STUDIO.alignmentToken || 0) + 1;
  STUDIO.alignmentToken = token; STUDIO.aligning = true;
  const snapshot = [STUDIO.song.id,STUDIO.fingerprint,STUDIO.start,STUDIO.end];
  STUDIO.alignmentSubmittedText = document.getElementById('studioAlignText').value.trim();
  const button = document.getElementById('studioAutoAlign');
  button.disabled = true;
  document.getElementById('studioTapSync').disabled = true;
  studioAlignmentMessage('Preparing the selected clip…');
  try {
    const started = await api('/api/studio/alignment',{method:'POST',body:JSON.stringify({
      ...studioPayload(), text:lines.map(line=>line.text).join('\n'),
      model:document.getElementById('studioAlignModel').value,
      language:document.getElementById('studioAlignLanguage').value,
      vocal_isolation:document.getElementById('studioAlignIsolation').checked })});
    const poll = async () => {
      if (token !== STUDIO.alignmentToken) return;
      try {
        const job = await api(`/api/studio/alignment/${started.job_id}`);
        if (token !== STUDIO.alignmentToken) return;
        if (job.status === 'error') throw new Error(job.error || 'Alignment failed.');
        studioAlignmentMessage(job.message);
        if (job.status === 'done') {
          if (JSON.stringify(snapshot) !== JSON.stringify([STUDIO.song.id,STUDIO.fingerprint,STUDIO.start,STUDIO.end]))
            throw new Error('The clip changed while alignment was running. Align the new selection again.');
          if (document.getElementById('studioAlignText').value.trim() !== STUDIO.alignmentSubmittedText)
            throw new Error('Lyrics changed while alignment was running. Align the edited lyrics again.');
          studioRememberLyrics();
          STUDIO.lyrics = job.result.map(line=>({...line})); STUDIO.lyricCursor = 0; STUDIO.dirty = true;
          studioRenderLyricRows(); studioLyricMode('edit'); studioSync();
          studioMessage('Alignment ready. Listen, then drag the lyric blocks or their edges to correct the timing.');
          finish(); return;
        }
        STUDIO.alignmentTimer = setTimeout(poll,1000);
      } catch (error) { studioAlignmentMessage(error.message,true); finish(); }
    };
    await poll();
  } catch (error) { if (token === STUDIO.alignmentToken) { studioAlignmentMessage(error.message,true); finish(); } }
  function finish() {
    STUDIO.aligning = false;
    if (button.isConnected) button.disabled = false;
    const tap = document.getElementById('studioTapSync'); if (tap) tap.disabled = false;
  }
}
function studioUpdateDraft(value) {
  STUDIO.alignmentDraft = value;
  const texts = distroKidLyrics(value).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if (texts.join('\n') === STUDIO.lyrics.map(line=>line.text).join('\n')) return;
  STUDIO.lyrics = texts.map((text,i)=>STUDIO.lyrics[i]?.text === text ? {...STUDIO.lyrics[i]} : {text,time:null});
  STUDIO.dirty = true;
  studioRenderLyricRows(); studioSync();
}
function studioLineEnd(index) {
  const line = STUDIO.lyrics[index];
  if (!line || line.time == null) return null;
  const next = STUDIO.lyrics.slice(index+1).find(item=>item.time != null && item.time > line.time);
  return Math.min(line.end ?? STUDIO.end,STUDIO.end,next?.time ?? STUDIO.end);
}
function studioTimelineWidth() {
  const viewport = document.getElementById('studioTimelineScroll');
  return Math.max(400,viewport?.clientWidth || 700) * (STUDIO.lyricZoom || 1);
}
function studioRenderLyricTimeline() {
  const host = document.getElementById('studioLyricTimeline');
  if (!host || STUDIO.lyricMode !== 'edit' || STUDIO.tab !== 'lyrics' || STUDIO.lyricDrag) return;
  if (!document.getElementById('studioTimelineScroll')) {
    host.innerHTML = `<div class="studio-timeline-toolbar"><button class="i-btn-ghost" aria-label="Play or pause clip" id="studioTimelinePlay" onclick="studioTogglePlay()">Play</button><button class="i-btn-ghost" onclick="studioPlaySelection()">From start</button><output id="studioTimelineClock"></output><label class="studio-timeline-volume" title="Volume">♪<input type="range" min="0" max="1" step=".02" value="${studioAudio.volume}" aria-label="Clip playback volume" oninput="studioAudio.volume=+this.value"></label><label>Speed<select aria-label="Timing playback speed" onchange="studioAudio.playbackRate=+this.value"><option value="1">1×</option><option value=".75">0.75×</option><option value=".5">0.5×</option></select></label><label>Zoom<input id="studioTimelineZoom" type="range" min="1" max="12" step=".5" value="${STUDIO.lyricZoom || 1}" aria-label="Lyric timeline zoom" oninput="studioTimelineZoom(+this.value)"></label><button class="i-btn-ghost" onclick="studioUndoLyrics()">Undo</button><button class="i-btn-ghost" onclick="studioLyricMode('setup')">Retry alignment</button></div><div id="studioTimelineScroll" class="studio-timeline-scroll"><div id="studioTimelineContent" class="studio-timeline-content"><div id="studioTimelineRuler" class="studio-timeline-ruler"></div><canvas id="studioLyricWave" role="img" aria-label="Clip waveform. Click to seek."></canvas><div id="studioLyricTrack" class="studio-lyric-track" aria-label="Draggable lyric blocks"></div><i id="studioTimelinePlayhead"></i><output id="studioTimelinePlayheadTime" aria-hidden="true"></output></div></div><p class="studio-timeline-help">Click waveform to seek · Drag a lyric block to move it · Drag its edges to trim · Double-click to edit text · Zoom for precise timing</p>`;
    const wave = document.getElementById('studioLyricWave');
    wave.addEventListener('click', e=> {
      const rect = wave.getBoundingClientRect();
      studioRememberPreview(STUDIO.start + Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*(STUDIO.end-STUDIO.start));
      STUDIO.selectionPlayback = true; studioSync();
    });
    document.getElementById('studioTimelineScroll').addEventListener('wheel',e=> {
      if (!e.ctrlKey) return;
      e.preventDefault(); studioTimelineZoom(Math.max(1,Math.min(12,(STUDIO.lyricZoom || 1)+(e.deltaY < 0 ? .5 : -.5))));
    },{passive:false});
  }
  const content = document.getElementById('studioTimelineContent'), width = studioTimelineWidth(), length = STUDIO.end-STUDIO.start;
  content.style.width = `${width}px`;
  const ruler = document.getElementById('studioTimelineRuler');
  const step = [0.1,0.2,0.5,1,2,5,10,20,30,60,120,300].find(n=>n*width/length >= 70) || 600;
  let marks = '';
  for (let time=0;time<=length;time+=step) marks += `<span style="left:${time/length*100}%">${studioLrcTime(time)}</span>`;
  ruler.innerHTML = marks;
  const canvas = document.getElementById('studioLyricWave'), dpr = Math.min(devicePixelRatio || 1,2);
  canvas.width = Math.round(width*dpr); canvas.height = 88*dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr,dpr); ctx.strokeStyle='#67d9e4'; ctx.lineWidth=1;
  const max = Math.max(.05,...STUDIO.peaks);
  for (let x=0;x<width;x+=2) {
    const time = STUDIO.start+x/width*length;
    const peak = STUDIO.peaks[Math.min(STUDIO.peaks.length-1,Math.floor(time/STUDIO.duration*STUDIO.peaks.length))] || 0;
    const height = Math.max(1,peak/max*38);
    ctx.beginPath(); ctx.moveTo(x,44-height); ctx.lineTo(x,44+height); ctx.stroke();
  }
  const track = document.getElementById('studioLyricTrack');
  track.innerHTML = STUDIO.lyrics.map((line,i)=>line.time == null ? '' : `<div class="studio-lyric-block" data-lyric-block="${i}" role="group" aria-label="Lyric ${i+1}: ${esc(line.text)}" tabindex="0"><button class="studio-block-handle studio-block-start" data-edge="start" aria-label="Drag start of lyric ${i+1}" title="Drag start"></button><span>${esc(line.text)}</span><button class="studio-block-handle studio-block-end" data-edge="end" aria-label="Drag end of lyric ${i+1}" title="Drag end"></button></div>`).join('') || '<span class="studio-track-empty">Align the lyrics or use Tap sync to add timed blocks.</span>';
  track.querySelectorAll('[data-lyric-block]').forEach(block=> {
    block.addEventListener('pointerdown',e=>studioBeginLyricDrag(e,block));
    block.addEventListener('pointermove',studioMoveLyricDrag);
    block.addEventListener('pointerup',()=>studioFinishLyricDrag());
    block.addEventListener('pointercancel',()=>studioFinishLyricDrag(false,true));
    block.addEventListener('lostpointercapture',()=>studioFinishLyricDrag());
    block.addEventListener('dblclick',()=>document.querySelector(`[aria-label="Lyric line ${+block.dataset.lyricBlock+1}"]`)?.focus());
  });
  studioPositionLyricBlocks(); studioLyricTimelineSync();
}
function studioTimelineZoom(value) {
  const view = document.getElementById('studioTimelineScroll');
  const ratio = view ? (view.scrollLeft+view.clientWidth/2)/studioTimelineWidth() : 0;
  STUDIO.lyricZoom = value;
  const slider = document.getElementById('studioTimelineZoom'); if(slider) slider.value = value;
  studioRenderLyricTimeline();
  if (view) view.scrollLeft = Math.max(0,ratio*studioTimelineWidth()-view.clientWidth/2);
}
function studioPositionLyricBlocks() {
  const length = STUDIO.end-STUDIO.start;
  document.querySelectorAll('[data-lyric-block]').forEach(block=> {
    const i = +block.dataset.lyricBlock, line=STUDIO.lyrics[i];
    const start = Math.max(STUDIO.start,line.time), end = Math.min(STUDIO.end,studioLineEnd(i));
    block.style.left = `${(start-STUDIO.start)/length*100}%`;
    block.style.width = `${Math.max(.001,end-start)/length*100}%`;
    block.classList.toggle('studio-block-selected',i === STUDIO.lyricCursor);
    block.title = `${line.text}\n${studioLrcTime(line.time-STUDIO.start)}–${studioLrcTime(studioLineEnd(i)-STUDIO.start)}`;
  });
}
function studioLyricDragBounds(index) {
  let previousIndex = -1;
  for (let i=index-1;i>=0;i--) if (STUDIO.lyrics[i].time != null) { previousIndex=i; break; }
  const next = STUDIO.lyrics.slice(index+1).find(line=>line.time != null);
  // Stop at the end of the box before, so moving left never shortens it.
  const own = STUDIO.lyrics[index]?.time ?? STUDIO.start;
  const prev = previousIndex >= 0 ? STUDIO.lyrics[previousIndex] : null;
  // A box with no set end runs up to the next box, so there is nothing to protect there.
  const floor = !prev ? STUDIO.start : prev.end == null ? prev.time : Math.min(own, studioLineEnd(previousIndex) ?? prev.time);
  return [Math.max(STUDIO.start,floor),Math.min(STUDIO.end,next?.time ?? STUDIO.end)];
}
function studioBeginLyricDrag(event,block) {
  if (event.button !== 0 || STUDIO.lyricDrag) return;
  event.preventDefault();
  const index=+block.dataset.lyricBlock, line=STUDIO.lyrics[index];
  let [low,high]=studioLyricDragBounds(index);
  const edge=event.target.dataset.edge || 'move';
  const snapshots=STUDIO.lyrics.map(item=>({...item}));
  const following=STUDIO.lyrics.map((item,i)=>({index:i,time:item.time,end:studioLineEnd(i)})).filter(item=>item.index>index && item.time != null);
  if((edge === 'end' || edge === 'move') && following.length) {
    const tailEnd=Math.max(...following.map(item=>item.end));
    high=Math.min(STUDIO.end,following[0].time+Math.max(0,STUDIO.end-tailEnd));
  }
  if (line.time == null || high-low < .02) return;
  studioRememberLyrics();
  STUDIO.lyricDrag = {index,element:block,pointer:event.pointerId,x:event.clientX,
    width:document.getElementById('studioTimelineContent').getBoundingClientRect().width,
    start:line.time,end:studioLineEnd(index),edge,
    low,high,playing:!studioAudio.paused,snapshot:{...line},snapshots,following, changed:false};
  STUDIO.lyricCursor=index;
  studioAudio.pause(); block.setPointerCapture(event.pointerId); block.classList.add('studio-block-dragging');
  studioPositionLyricBlocks();
}
function studioDraggedLine(drag,clientX) {
  const delta=(clientX-drag.x)/drag.width*(STUDIO.end-STUDIO.start);
  let start=drag.start,end=drag.end;
  if(drag.edge === 'start') start=Math.max(drag.low,Math.min(Math.min(end-.02,drag.high-.02),start+delta));
  else if(drag.edge === 'end') end=Math.max(start+.02,Math.min(drag.high,end+delta));
  else {
    const span=end-start;
    // Moving the body preserves duration and pushes later boxes along, up to the clip end.
    start=Math.max(drag.low,Math.min(Math.max(drag.low,drag.high-span),start+delta));
    end=start+span;
  }
  start=Math.round(start*1000)/1000; end=Math.round(end*1000)/1000;
  return {time:start,end};
}
function studioMoveLyricDrag(event) {
  const drag=STUDIO.lyricDrag;
  if(!drag || drag.pointer !== event.pointerId) return;
  const line=STUDIO.lyrics[drag.index], moved=studioDraggedLine(drag,event.clientX);
  if(Math.abs(event.clientX-drag.x)<2 && !drag.changed) return;
  Object.assign(line,moved); drag.changed=true; STUDIO.dirty=true;
  if((drag.edge === 'end' || drag.edge === 'move') && drag.following.length) {
    const shift=Math.max(0,moved.end-drag.following[0].time);
    for(const item of drag.following) {
      const original=drag.snapshots[item.index];
      STUDIO.lyrics[item.index]={...original};
      if(shift>0) Object.assign(STUDIO.lyrics[item.index],{
        time:Math.round((item.time+shift)*1000)/1000,
        end:Math.round((item.end+shift)*1000)/1000
      });
    }
  }
  // Editing lyric timing does not seek audio or replace its replay point.
  studioPositionLyricBlocks(); studioRefreshLyricTimes(); studioSync();
}
// Seconds of lead-in when a lyric box's end is dragged. Short on purpose: boxes are only a few seconds long.
const STUDIO_LYRIC_END_LEAD = 1.5;
function studioFinishLyricDrag(resume=true,cancel=false) {
  const drag=STUDIO.lyricDrag; if(!drag) return;
  STUDIO.lyricDrag=null;
  drag.element.classList.remove('studio-block-dragging');
  if(cancel) STUDIO.lyrics=drag.snapshots.map(line=>({...line}));
  // Clicking, moving or trimming a block selects it as the playback start.
  const trimmedEnd = resume && !cancel && drag.edge === 'end' && drag.changed;
  if(resume && !cancel) {
    const line = STUDIO.lyrics[drag.index];
    // Extending or trimming a box's end replays the moments just before that end.
    const point = trimmedEnd && line.end != null ? Math.max(line.time, line.end - STUDIO_LYRIC_END_LEAD) : line.time;
    studioRememberPreview(point);
    STUDIO.loopStart=studioAudio.currentTime;
  }
  if(!drag.changed || cancel) STUDIO.lyricUndo.pop();
  if(drag.element.hasPointerCapture(drag.pointer)) drag.element.releasePointerCapture(drag.pointer);
  studioRefreshLyricTimes(); studioSync();
  if(resume && (drag.playing || trimmedEnd) && document.getElementById('studioPanel')) {
    STUDIO.selectionPlayback=true;
    studioAudio.play().catch(error=>studioMessage(error.message,true));
  }
}
function studioLyricTimelineSync() {
  const clock=document.getElementById('studioTimelineClock'); if(!clock) return;
  const relative=Math.max(0,Math.min(STUDIO.end-STUDIO.start,studioAudio.currentTime-STUDIO.start));
  clock.textContent=`${studioLrcTime(relative)} / ${studioLrcTime(STUDIO.end-STUDIO.start)}`;
  document.getElementById('studioTimelinePlay').textContent=studioAudio.paused?'Play':'Pause';
  const left=relative/(STUDIO.end-STUDIO.start)*100;
  document.getElementById('studioTimelinePlayhead').style.left=`${left}%`;
  const tag=document.getElementById('studioTimelinePlayheadTime'); tag.textContent=studioLrcTime(relative);
  tag.style.left=`clamp(38px, ${left}%, calc(100% - 38px))`;
  document.querySelectorAll('[data-lyric-block]').forEach(block=> {
    const i=+block.dataset.lyricBlock,line=STUDIO.lyrics[i];
    block.classList.toggle('studio-block-playing',studioAudio.currentTime>=line.time && studioAudio.currentTime<studioLineEnd(i));
  });
}
