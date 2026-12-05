/* A sound clip owns its audio/lyrics; each video owns its posting records. */
function clipsPostingSources(clip) {
  return clip.videos?.length ? clip.videos : [{id:null,name:clip.name,posts:clip.posts || {}}];
}
function clipsEditingVideo(clip) { return clip?.videos?.find(v=>v.id===CLIPS.videoId) || null; }
function clipsEditingPosts(clip) { return clipsEditingVideo(clip)?.posts || clip.posts || {}; }
function clipsPostUrl(id,key) { return CLIPS.videoId==null ? `/api/clips/${id}/posts/${key}` : `/api/clips/${id}/videos/${CLIPS.videoId}/posts/${key}`; }
function clipsVideoForPost(clip,key) {
  const post=clip.posts[key];
  return clip.videos?.find(v=>v.posts[key]?.state===post?.state && v.posts[key]?.scheduled_at===post?.scheduled_at && v.posts[key]?.posted_at===post?.posted_at)?.id ?? null;
}
function clipsVideoSummary(clip) {
  const versions=clip.videos || [],posted=versions.filter(v=>v.status==='posted').length;
  return versions.length ? `${versions.length} video${versions.length===1?'':'s'}${posted?` · ${posted} scheduled`:''}` : clip.video?'Attached':'Missing';
}
function clipsChooseVideo(clip,id=null) {
  if(!clip?.videos?.length) {CLIPS.videoId=null;return;}
  const candidate=clip.videos.find(v=>v.id===id) || clip.videos.find(v=>v.preferred) || clip.videos[0];
  CLIPS.videoId=candidate.id;
}
function clipsSelectVideo(id) {
  const clip=clipById(CLIPS.id);if(!clip?.videos?.some(v=>v.id===id)) return;
  if(CLIPS.view==='videos' && !clipsViewerRevealVideo(clip.id,id)) {
    clipsMessage('Clear the current filters to show that video.');return;
  }
  clipsAutoFlush();
  if(CLIPS.view==='videos')clipsViewerStopPlayback();
  CLIPS.videoId=id;CLIPS.drafts={};clipsRenderDetail();
  if (CLIPS.view === 'videos') clipsRender(true);
}
function clipsVideosHtml(clip) {
  const versions=clip.videos || [], selected=clipsEditingVideo(clip);
  return `<details class="clips-video-versions" ${CLIPS_UI.versions?'open':''} ontoggle="if(this.isConnected)CLIPS_UI.versions=this.open"><summary class="clips-video-heading"><h3>Video versions <span>${versions.length}</span></h3></summary><div class="clips-video-actions"><input type="file" id="clipsVideoInput" accept=".mp4,.mov,.mkv,.webm,.m4v,video/*" hidden onchange="clipsUploadVideo(${clip.id},this)"><button class="i-btn-ghost" onclick="document.getElementById('clipsVideoInput').click()" ${clip.in_library?'':'disabled title="Save the sound clip to the library first"'}>+ Add video version</button></div>
    <div class="clips-video-list">${versions.length?versions.map(v=>`<button type="button" data-video-id="${v.id}" class="clips-video-version ${v.id===CLIPS.videoId?'selected':''}" aria-pressed="${v.id===CLIPS.videoId}" onclick="clipsSelectVideo(${v.id})"><span class="clips-video-thumb">${v.exists?`<img loading="lazy" src="/api/clips/${clip.id}/videos/${v.id}/thumbnail?v=${encodeURIComponent(v.mtime || v.size)}" alt="" onerror="this.hidden=true">`:''}<i aria-hidden="true">▶</i></span><span class="clips-video-version-text"><strong>${esc(v.name)}</strong><small>${v.duration?studioTime(v.duration):'Duration unavailable'}${v.preferred?' · Preferred':''}${v.exists?'':' · File missing'}</small></span><span class="clips-video-state ${v.status}">${v.status==='scheduled'?'Planned':v.status==='posted'?'Scheduled':'Not planned'}</span></button>`).join(''):'<p class="clips-note">Add different edits or visuals here. They share this sound clip’s audio and timed lyrics.</p>'}</div>
    ${selected?`<details class="clips-video-more" ${CLIPS_UI.edit?'open':''} ontoggle="CLIPS_UI.edit=this.open"><summary>Edit this version</summary><div class="clips-video-edit">${clipsAutoNameHtml(clip,selected)}<button class="i-btn-ghost" id="clipsPreferred" onclick="clipsPreferVideo(${clip.id},${selected.id})" ${selected.preferred?'disabled':''}>${selected.preferred?'Preferred video':'Make preferred'}</button><span class="clips-auto-indicators">${clipsAutoStatusHtml(clipsAutoEntry('preferred','',clip.id,selected.id))}</span><input type="file" id="clipsVideoReplaceInput" accept=".mp4,.mov,.mkv,.webm,.m4v,video/*" hidden onchange="clipsReplaceVideo(${clip.id},${selected.id},this)"><button class="i-btn-ghost" onclick="document.getElementById('clipsVideoReplaceInput').click()">Replace this version</button></div></details>`:''}</details>`;
}
async function clipsRenameVideo(id,videoId) {
  const name=document.getElementById('clipsVideoName').value.trim();
  try {const result=await api(`/api/clips/${id}/videos/${videoId}`,{method:'PATCH',body:JSON.stringify({name})});clipsReplace(result.clip);clipsRender();clipsMessage('Video name saved.');}
  catch(error){clipsMessage(error.message,true);}
}
function clipsPreferVideo(id,videoId) {
  const entry=clipsAutoEntry('preferred','',id,videoId);entry.payload.preferred=true;clipsAutoQueue(entry,0);
}
async function clipsSendVideo(id,input,videoId=null) {
  const file=input.files?.[0];if(!file) return;
  if(videoId!=null && !confirm('Replace only this video version? Other versions and their posting records will stay in place.')) {input.value='';return;}
  const body=new FormData();body.append('file',file);
  clipsMessage(videoId==null?'Adding video version…':'Replacing selected video version…');
  try {
    const response=await fetch(videoId==null?`/api/clips/${id}/videos`:`/api/clips/${id}/videos/${videoId}/file`,{method:'POST',body});
    const data=await response.json();if(!response.ok)throw Error(data.error || 'Could not save the video.');
    const oldIds=new Set(clipById(id)?.videos?.map(v=>v.id) || []);
    clipsReplace(data.clip);
    if(CLIPS.id===id) {
      CLIPS.videoId=videoId ?? data.clip.videos.find(v=>!oldIds.has(v.id))?.id ?? data.clip.preferred_video_id;
      CLIPS.drafts={};
    }
    clipsRender();clipsMessage(videoId==null?'Video version added.':'Selected video version replaced.');
  } catch(error){clipsMessage(error.message,true);}
  finally{input.value='';}
}
function clipsReplaceVideo(id,videoId,input) {return clipsSendVideo(id,input,videoId);}
async function clipsRefresh(button) {
  if(button?.disabled)return;
  if(button)button.disabled=true;
  try {
    clipsAutoFlush();await clipsAutoWait();
    const ok=await clipsLoad();if(ok)clipsMessage('Refreshed clips and video versions.');
  } finally{if(button?.isConnected)button.disabled=false;}
}
