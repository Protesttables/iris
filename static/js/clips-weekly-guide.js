/* Posting habits are independent of per-platform scheduling records. */
const CLIPS_GUIDE = { week:'', open:true, storage:'iris.clipWeeklyGuide.v1' };
const CLIPS_GUIDE_PLAN = [
  ['Monday','Protest V','Philosophy / perspective'],
  ['Tuesday','Stillwater Pace','AI perspective'],
  ['Wednesday','Protest V','Open question'],
  ['Thursday','Stillwater Pace','Philosophy / perspective'],
  ['Friday','Protest V · Release spotlight','AI perspective'],
  ['Saturday','Optional weekly highlight','Optional light post'],
  ['Sunday','Rest or a light clip','Optional light post'],
];
function clipsGuideDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function clipsGuideToday() {
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const part=type=>parts.find(p=>p.type===type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
function clipsGuideMonday(day) {
  const date=new Date(day+'T12:00:00');
  date.setDate(date.getDate()-(date.getDay()+6)%7);
  return clipsGuideDay(date);
}
function clipsGuideRead() {
  const value=JSON.parse(localStorage.getItem(CLIPS_GUIDE.storage)||'{}');
  return value && typeof value==='object' && !Array.isArray(value)?value:{};
}
function clipsGuideCheck(input,day,kind) {
  const status=document.getElementById('clipsGuideStatus');
  try {
    const checks=clipsGuideRead();
    checks[day]={...checks[day],[kind]:input.checked};
    localStorage.setItem(CLIPS_GUIDE.storage,JSON.stringify(checks));
    status.textContent='Saved on this device';
  } catch(error) {
    input.checked=!input.checked;
    status.textContent='Couldn’t save this check. Please try again.';
  }
}
function clipsGuideMove(step) {
  const date=new Date(CLIPS_GUIDE.week+'T12:00:00');date.setDate(date.getDate()+step*7);
  CLIPS_GUIDE.week=step===0?clipsGuideMonday(clipsGuideToday()):clipsGuideDay(date);
  document.getElementById('clipsWeeklyGuide').outerHTML=clipsWeeklyGuideHtml();
  document.querySelector(`#clipsWeeklyGuide [data-guide-nav="${step}"]`)?.focus();
  requestAnimationFrame(clipsFitCalendar);
}
function clipsWeeklyGuideHtml() {
  CLIPS_GUIDE.week ||= clipsGuideMonday(clipsGuideToday());
  let checks={},error='';try{checks=clipsGuideRead();}catch(e){error='Saved checks are unavailable.';}
  const today=clipsGuideToday();
  const date=new Date(CLIPS_GUIDE.week+'T12:00:00');
  const label=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
  const first=label.format(date);date.setDate(date.getDate()+6);const last=label.format(date);
  const rows=CLIPS_GUIDE_PLAN.map(([day,clip,text],index)=>{
    const date=new Date(CLIPS_GUIDE.week+'T12:00:00');date.setDate(date.getDate()+index);
    const key=clipsGuideDay(date),optional=index>=5;
    return `<div class="clips-guide-day ${key===today?'today':''}"><strong>${day.slice(0,3)} <time datetime="${key}">${date.getMonth()+1}/${date.getDate()}</time></strong>${[['clip',clip],['text',text]].map(([kind,prompt])=>`<label title="${esc(prompt)}"><input type="checkbox" aria-label="${day} ${kind} posted, ${key}" ${checks[key]?.[kind]===true?'checked':''} onchange="clipsGuideCheck(this,'${key}','${kind}')"><span><b>${kind==='clip'?'Clip':'Text'}${optional?' · optional':''}</b><small>${esc(prompt)}</small></span></label>`).join('')}</div>`;
  }).join('');
  return `<details id="clipsWeeklyGuide" class="clips-weekly-guide" ${CLIPS_GUIDE.open?'open':''} ontoggle="CLIPS_GUIDE.open=this.open;requestAnimationFrame(clipsFitCalendar)"><summary>Weekly posting guide <span>Clips + text posts</span></summary><div class="clips-guide-toolbar"><span>${first} – ${last}</span><nav aria-label="Posting guide week"><button type="button" class="i-btn-ghost" data-guide-nav="-1" aria-label="Previous posting week" onclick="clipsGuideMove(-1)">‹</button><button type="button" class="i-btn-ghost" data-guide-nav="0" onclick="clipsGuideMove(0)">This week</button><button type="button" class="i-btn-ghost" data-guide-nav="1" aria-label="Next posting week" onclick="clipsGuideMove(1)">›</button></nav></div><div class="clips-guide-grid">${rows}</div><p class="clips-guide-windows">Clips 11 AM–1 PM ET · Text 6–9 PM ET · Weekends optional · Checks saved on this device</p><p id="clipsGuideStatus" role="status">${error}</p></details>`;
}
