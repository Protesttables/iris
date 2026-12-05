/* ─────────────────────────────────────────────────────
   The Iris mascot: floats over the app, dances to whatever
   is playing (driven by the player's analyser), fidgets and
   wanders when it's quiet, eventually dozes off. Drag it
   anywhere (it walks home after a few seconds). Click it to poke it,
   and don't click it ten times fast.

   Layers (outside in): .m-face (turns left/right) > .m-act
   (one-shot moves via data-act) > .m-float (idle/dance loop)
   > .m-groove (beat pump) > .m-head > .m-look.

   Public handle, window.IrisMascot:
     react('event', payload)     one door for every reaction (see REACTIONS)
     register('event', def)      add or replace a reaction
     settings({ energy, voice }) energy: off | chill | normal | hype
     demo()                      plays every reaction and move
     mood()                      energy / boredom / affection and mood name
     music()                     bpm, tempo tier, dance, artist
     peek()                      walk to a window edge and peek in
     act, say, walkTo, roam, walkHome, setPose, meltdown   the original moves
   Right-click him (or press Ctrl+Alt+M) for settings, mood and "Reset his memory".

   Sections below, in order: moves and poses, drag and poke, beat loop, the reaction
   registry (Phase 0), voice and app hooks (1), mood and memory (2), music (3),
   motion detail and new poses (4), UI-aware antics (5). Change log:
   MASCOT_CHANGELOG.md. He watches the app's own API calls (a wrapper around
   window.fetch), so no other script needs to know he exists.
───────────────────────────────────────────────────── */
(function irisMascot() {
  const el = document.getElementById('irisMascot');
  if (!el) return;
  const sayEl = el.querySelector('.m-say');
  const POS_KEY = 'iris.mascot.position';
  const SLEEP_AFTER_MS = 3 * 60 * 1000;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ── settings: energy + voice, remembered between launches ──
     idle  = multiplier on the pause between idle moves (bigger = calmer)
     lines = how many reaction lines he may speak per minute */
  const SETTINGS_KEY = 'iris.mascot.settings';
  const ENERGY_LEVELS = ['off', 'chill', 'normal', 'hype'];
  const ENERGY_TUNING = {
    off: { idle: 1, lines: 0 },
    chill: { idle: 2.2, lines: 3 },
    normal: { idle: 1, lines: 6 },
    hype: { idle: 0.55, lines: 10 },
  };
  const settings = { energy: 'normal', voice: true };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (ENERGY_LEVELS.includes(saved.energy)) settings.energy = saved.energy;
    if (typeof saved.voice === 'boolean') settings.voice = saved.voice;
  } catch (_) { /* storage blocked: defaults are fine */ }
  const tuning = () => ENERGY_TUNING[settings.energy];

  const DANCES =['sway', 'bounce', 'shuffle', 'headbang', 'rock', 'floor'];
  // Full-body pose frames (static/iris/mascot/poses/<name>.webp). Natively,
  // 'point' and 'step' face left; '-name' in a sequence means mirrored.
  const POSES = ['chill', 'guns', 'step', 'crouch', 'pointup', 'point', 'leanguns', 'crossed', 'kick', 'lunge', 'horns', 'listen',
    'walk1', 'walk2', 'walk3', 'walk4'];   // side-view walk cycle, faces right natively
  const ROUTINES = {
    sway: { step: 2, seq: [null, 'guns', null, 'leanguns'] },
    bounce: { step: 1, seq: ['pointup', 'point', 'pointup', 'guns'] },
    shuffle: { step: 1, seq: ['step', '-step', 'step', '-step'] },
    headbang: { step: 2, seq: ['listen', null, 'listen', 'crossed'] },
    rock: { step: 2, seq: ['horns', 'kick', 'horns', 'lunge'] },
    floor: { step: 2, seq: ['crouch', 'lunge', '-lunge', 'crouch'] },
  };
  // poses that go with one-shot moves: [delay ms, pose]
  const ACT_POSES = {
    hype: [[0, 'crouch'], [170, 'kick']],
    startled: [[0, 'kick']],
    cheer: [[0, 'horns']],
    angry: [[0, 'crossed']],
    tap: [[0, 'crossed']],
    tech: [[0, 'listen']],
    huh: [[0, 'listen']],
    squish: [[0, 'crouch']],
    spin: [[0, 'pointup']],
    flare: [[0, 'horns']],
    backflip: [[0, 'crouch'], [170, 'kick'], [820, 'crouch']],
    land: [[0, 'crouch']],
    chill: [[0, 'chill']],
    pointat: [[0, 'point']],
    glitch: [[0, 'guns'], [180, null], [330, 'crossed'], [480, null]],
  };
  let NOTE_COLORS = ['#FF7A1A', '#FF3D9A', '#F0B446', '#38C8F0', '#ffffff'];

  let pos = null;          // home spot { x, y }, top-left in px
  let walkX = 0;           // how far it has wandered from home
  let drag = null;         // active pointer drag
  let beat = 0, energy = 0, prevTarget = 0;
  let lastActivity = Date.now();
  let lookTarget = 0, look = 0;
  let actName = '', actTimer = 0;
  let sayTimer = 0;
  let nextIdleAt = Date.now() + 4000;
  let nextDanceAt = 0, lastDropAt = 0, lastNoteAt = 0;
  let wasPlaying = false, pausedAt = 0;
  let pokes = [], lastPokeAt = 0, lastHoverAct = 0;
  let rapid = [], meltdown = false, lastMeltAt = 0, meltTimers = [], crashEl = null, fxEl = null;
  let yawned = false;
  let onsets = [], lastOnset = 0, beatLen = 0.51;
  let rawAvg = 0.1, rawPeak = 0.2;
  let poseNow = null, poseTimers = [], danceIdx = 0, nextPoseAt = 0;

  /* pose frames, built here so the template stays small */
  const posesEl = document.createElement('div');
  posesEl.className = 'm-poses';
  const poseBase = (el.querySelector('.m-body')?.getAttribute('src') || '').replace(/body\.webp.*$/, 'poses/');
  const poseImgs = {};
  POSES.forEach(name => {
    const img = new Image();
    img.className = 'm-pose';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = `${poseBase}${name}.webp`;
    poseImgs[name] = img;
    posesEl.appendChild(img);
  });
  el.querySelector('.m-groove')?.appendChild(posesEl);

  function setPose(name, flip = false, snap = true) {
    if (name && name.startsWith('-')) { name = name.slice(1); flip = !flip; }
    if (name && !poseImgs[name]) name = null;
    const key = name ? `${name}${flip ? '-' : ''}` : null;
    if (key === poseNow) return;
    const prevName = poseNow ? poseNow.replace(/-$/, '') : null, prevFlip = Boolean(poseNow && poseNow.endsWith('-'));
    poseNow = key;
    const fadeFrom = name && prevName && prevName !== name && prevFlip === flip && !reduced
      && !/^walk/.test(name) && !/^walk/.test(prevName) ? poseImgs[prevName] : null;
    Object.values(poseImgs).forEach(img => { img.classList.remove('on'); if (img !== fadeFrom) img.classList.remove('out'); });
    if (fadeFrom) {
      fadeFrom.classList.add('out');
      setTimeout(() => fadeFrom.classList.remove('out'), 140);
    }
    el.classList.toggle('has-pose', Boolean(name));
    posesEl.classList.toggle('flip', Boolean(name) && flip);
    if (!name) return;
    const img = poseImgs[name];
    img.classList.add('on');
    img.classList.remove('snap');
    if (!snap) return;
    void img.offsetWidth;
    img.classList.add('snap');
  }
  function clearPoseTimers() { poseTimers.forEach(clearTimeout); poseTimers = []; clearInterval(walkCycle); }
  let walkCycle = 0;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const pick = list => list[Math.floor(Math.random() * list.length)];
  const size = () => ({ w: el.offsetWidth || 132, h: el.offsetHeight || 176 });
  const asleep = () => el.classList.contains('is-asleep');

  /* ── position ─────────────────────────────────────── */
  function defaultPos() {
    const { w, h } = size();
    // Tall sidebar: its empty floor. Masthead: viewport fallback with room for poses.
    const side = document.querySelector('.sidebar');
    const sideBounds = side?.getBoundingClientRect();
    const sw = sideBounds?.width || 0;
    if (sideBounds?.height > window.innerHeight / 2 && sw >= w + 16) return { x: Math.round((sw - w) / 2), y: window.innerHeight - h - 96 };
    const edgeRoom = side?.classList.contains('i-masthead') ? 60 : 28;
    return { x: window.innerWidth - w - edgeRoom, y: window.innerHeight - h - 112 };
  }
  function place(p) {
    const { w, h } = size();
    pos = { x: clamp(p.x, 4, window.innerWidth - w - 4), y: clamp(p.y, 4, window.innerHeight - h - 4) };
    el.style.transition = '';
    walkX = 0;
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
  }
  // He always lives at his home spot (bottom of the sidebar). Drag him away
  // and he walks back on his own a few seconds after you let go.
  const RETURN_HOME_MS = 4000;
  let returnAt = 0;
  function restore() {
    try { localStorage.removeItem(POS_KEY); } catch (_) {}   // old "remember where I dropped him" spot
    place(defaultPos());
  }
  function walkHome() {
    const home = defaultPos();
    const { w, h } = size();
    const tx = clamp(home.x, 4, window.innerWidth - w - 4), ty = clamp(home.y, 4, window.innerHeight - h - 4);
    const fx = pos.x + walkX, fy = pos.y;
    const dx = tx - fx, dy = ty - fy;
    const dist = Math.hypot(dx, dy);
    if (dist < 8) { place(home); return false; }
    const ms = Math.round(clamp(dist / 110 * 1000, 600, 6000));
    const flip = dx < 0;   // walk frames face right natively
    el.style.transition = `left ${ms}ms linear, top ${ms}ms linear`;
    el.style.left = `${tx}px`;
    el.style.top = `${ty}px`;
    act('walk', ms, { pose: 'walk1', flip });
    let frame = 1;
    walkCycle = setInterval(() => {
      if (actName !== 'walk') { clearInterval(walkCycle); return; }
      frame = frame % 4 + 1;
      setPose(`walk${frame}`, flip, false);
    }, 190);
    setTimeout(() => { if (!drag) place(home); }, ms + 40);
    return true;
  }
  function setFace(dir) { el.style.setProperty('--face', dir < 0 ? -1 : 1); }

  /* ── one-shot moves ───────────────────────────────── */
  function act(name, ms, opts = {}) {
    if (reduced) return false;
    if (meltdown && !opts.force) return false;   // mid-meltdown: nothing else gets a say
    if (opts.soft && actName) return false;
    clearTimeout(actTimer);
    el.removeAttribute('data-act');
    void el.offsetWidth;   // restart the animation even if it's the same move
    el.dataset.act = name;
    actName = name;
    clearPoseTimers();
    const timeline = opts.pose !== undefined ? [[0, opts.pose]] : (ACT_POSES[name] || [[0, null]]);
    timeline.forEach(([delay, pose]) => {
      if (!delay) setPose(pose, opts.flip);
      else poseTimers.push(setTimeout(() => { if (actName === name) setPose(pose, opts.flip); }, delay));
    });
    actTimer = setTimeout(() => {
      if (el.dataset.act === name) el.removeAttribute('data-act');
      actName = '';
      clearPoseTimers();
      setPose(null);
      nextPoseAt = 0;
      nextIdleAt = Date.now() + rand(5000, 11000) * idleScale();
    }, ms);
    return true;
  }
  /* speech bubble: short interjections ("!", "?") replace whatever is showing;
     real sentences queue behind it, type out, size to fit, and flip away from screen edges */
  let bubbleQueue = [], bubbleBusy = false, typeTimer = 0, bubbleGap = 0;
  function showBubble(text, ms) {
    bubbleBusy = true;
    clearTimeout(sayTimer); clearInterval(typeTimer); clearTimeout(bubbleGap);
    const r = el.getBoundingClientRect();
    sayEl.classList.toggle('left', r.right + 270 > window.innerWidth);
    sayEl.classList.toggle('below', r.top < 120);
    sayEl.classList.toggle('long', text.length > 16);
    sayEl.style.translate = '';
    sayEl.innerHTML = '<span class="ms-typed"></span><span class="ms-rest"></span>';
    const typed = sayEl.firstChild, rest = sayEl.lastChild;
    typed.textContent = ''; rest.textContent = text;
    sayEl.classList.remove('on');
    void sayEl.offsetWidth;
    sayEl.classList.add('on');
    // keep the whole bubble inside the window (narrow screens, mascot near an edge)
    const left = r.left + sayEl.offsetLeft, right = left + sayEl.offsetWidth;
    const shift = left < 6 ? 6 - left : right > window.innerWidth - 6 ? window.innerWidth - 6 - right : 0;
    if (shift) sayEl.style.translate = `${Math.round(shift)}px 0`;
    let n = 0;
    const step = () => {
      n = Math.min(text.length, n + 2);
      typed.textContent = text.slice(0, n); rest.textContent = text.slice(n);
      if (n >= text.length) clearInterval(typeTimer);
    };
    if (reduced || text.length < 8) { typed.textContent = text; rest.textContent = ''; }
    else typeTimer = setInterval(step, 24);
    const hold = text.length > 16 ? Math.max(ms, 1700 + text.length * 48) : ms;
    sayTimer = setTimeout(() => {
      sayEl.classList.remove('on');
      bubbleGap = setTimeout(() => {
        bubbleBusy = false;
        const nextUp = bubbleQueue.shift();
        if (nextUp) showBubble(nextUp[0], nextUp[1]);
      }, 380);
    }, hold);
  }
  function say(text, ms = 1300, force = false) {
    if (!sayEl || !settings.voice || !text) return;
    if (text.length > 16 && bubbleBusy && !force) {
      if (bubbleQueue.length < 2) bubbleQueue.push([text, ms]);
      return;
    }
    bubbleQueue = [];
    showBubble(text, ms);
  }
  function note(big) {
    if (reduced) return;
    const n = document.createElement('span');
    n.className = 'm-note';
    n.textContent = pick(['♪', '♫', '♪', '♬']);
    n.style.setProperty('--nx', `${rand(10, 78)}%`);
    n.style.setProperty('--dx', `${rand(-34, 34)}px`);
    n.style.setProperty('--nc', pick(NOTE_COLORS));
    if (big) n.style.fontSize = '20px';
    el.appendChild(n);
    setTimeout(() => n.remove(), 1700);
  }

  function walkTo(offset, free, speed = 80) {
    const { w } = size();
    const target = free ? pos.x + offset : clamp(pos.x + offset, 4, window.innerWidth - w - 4);
    const dx = target - (pos.x + walkX);
    if (Math.abs(dx) < 8) return false;
    const ms = Math.round(Math.abs(dx) / speed * 1000);
    const flip = dx < 0;   // walk frames face right natively
    el.style.transition = `left ${ms}ms linear`;
    el.style.left = `${target}px`;
    walkX = target - pos.x;
    act('walk', ms, { pose: 'walk1', flip });
    let frame = 1;
    walkCycle = setInterval(() => {
      if (actName !== 'walk') { clearInterval(walkCycle); return; }
      frame = frame % 4 + 1;
      setPose(`walk${frame}`, flip, false);
    }, 190);
    setTimeout(() => { el.style.transition = ''; }, ms + 30);
    return true;
  }
  function lookAround() {
    act('look', 2600);
    setTimeout(() => { if (actName === 'look') setFace(-1); }, 900);
    setTimeout(() => setFace(1), 1900);
  }

  // Wander a real distance along his row, turning back at the screen edge.
  function roam() {
    const { w } = size();
    const here = pos.x + walkX;
    const roomLeft = here - 4, roomRight = window.innerWidth - w - 4 - here;
    let dir = pick([-1, 1]);
    if ((dir < 0 ? roomLeft : roomRight) < 90) dir = -dir;
    const room = dir < 0 ? roomLeft : roomRight;
    const dist = Math.min(room, rand(140, 420));
    if (dist < 40) return walkTo(0);
    return walkTo(walkX + dir * dist);
  }

  const IDLE_MOVES = [
    [3, () => act('hop', 900)],
    [3, lookAround],
    [2, () => act('stretch', 1700)],
    [2, () => act('nod', 900)],
    [2, () => { act('tech', 1500); say('♪', 1100); }],
    [2, () => act('flare', 1700)],
    [1, () => act('glitch', 650)],
    [2, () => act('tap', 2000)],
    [7, roam],
    [3, () => (poseImgs.sit && Math.random() < 0.5) ? act('sit', rand(5000, 9000)) : act('chill', rand(5000, 9000))],
    [1, () => peekEdge()],
    [2, pointAtCursor],
    [2, () => act('showoff', 1700, { pose: pick(['guns', 'leanguns', 'lunge', 'pointup', 'crouch']), flip: Math.random() < 0.5 })],
  ];
  function pointAtCursor() {
    act('pointat', 1500, { flip: lookTarget > 0 });   // 'point' faces left natively
    say(pick(['yo', 'you.', 'sup']), 1200);
  }
  function idleMove() {
    // the further he's wandered, the more likely he heads home
    if (walkX && Math.random() < Math.min(0.7, 0.2 + Math.abs(walkX) / 900)) { walkTo(0); return; }
    if (focusMode()) { pick([() => act('look', 2000), () => act('chill', rand(3000, 5000))])(); return; }   // no wandering while you work
    if (Math.random() < 0.2 && pageTouch()) return;
    const moves = MOOD_MOVES[moodName()];
    if (moves && Math.random() < 0.4) { pick(moves)(); return; }
    const total = IDLE_MOVES.reduce((sum, m) => sum + m[0], 0);
    let r = Math.random() * total;
    for (const [weight, run] of IDLE_MOVES) { if ((r -= weight) <= 0) { run(); return; } }
  }

  /* ── wake / poke ──────────────────────────────────── */
  function wake() {
    lastActivity = Date.now();
    yawned = false;
    if (asleep()) {
      el.classList.remove('is-asleep');
      act('startled', 900, poseImgs.flinch ? { pose: 'flinch' } : {});
      if (!react('wake')) say('!', 900);
    }
  }

  function poke() {
    const now = Date.now();
    const quick = now - lastPokeAt < 340;
    lastPokeAt = now;
    if (meltdown) return;
    countPoke();
    if (asleep()) { wake(); return; }
    wake();
    // ten clicks in under 2.6 s and he overheats; steam builds from the sixth
    rapid = rapid.filter(t => now - t < 2600);
    rapid.push(now);
    if (rapid.length >= RAPID_NEEDED && !reduced && now - lastMeltAt > meltCooldown()) { noteMeltdown(); startMeltdown(); return; }
    if (rapid.length >= 6) puff();
    pokes = pokes.filter(t => now - t < 3200);
    pokes.push(now);
    if (pokes.length >= 4) {
      pokes = [];
      if (!react('poke-spam')) { act('angry', 1500); say(pick(['!!', '>:(', 'quit it']), 1500); }
      return;
    }
    if (quick) { act('backflip', 1050); return; }
    if (moodName() === 'grumpy' && Math.random() < 0.6 && react('poke-grumpy')) return;
    const move = pick(['spin', 'spin', 'giggle', 'squish', 'hype']);
    act(move, { spin: 950, giggle: 750, squish: 650, hype: 950 }[move]);
    if (move === 'giggle') say(pick(['hehe', 'ha!']), 900);
  }

  /* ── meltdown: click him ten times fast ──────────────
     He overheats, the whole app glitches, a fake crash screen
     shows up, then he reboots and says he was kidding. Pure
     show: touches no data, auto-recovers, click/Esc skips it. */
  const RAPID_NEEDED = 10, MELT_COOLDOWN_MS = 25000;
  function puff() {
    if (reduced) return;
    const s = document.createElement('span');
    s.className = 'm-smoke';
    s.style.setProperty('--sx', `${rand(26, 60)}%`);
    s.style.setProperty('--sdx', `${rand(-40, 40)}px`);
    el.appendChild(s);
    setTimeout(() => s.remove(), 1800);
  }
  function meltLater(ms, fn) { meltTimers.push(setTimeout(fn, ms)); }
  function startMeltdown() {
    meltdown = true;
    lastMeltAt = Date.now();
    returnAt = 0; pokes = []; rapid = [];
    if (walkX || el.style.transition) { const r = el.getBoundingClientRect(); place({ x: r.left, y: r.top }); }
    el.classList.add('is-melting');
    setFace(1);
    act('overheat', 1500, { force: true });
    say('ow ow ow', 1300);
    for (let i = 0; i < 14; i++) meltLater(i * 100, puff);

    // 1.5 s: the screen starts to glitch
    meltLater(1500, () => {
      document.body.classList.add('m-glitching');
      fxEl = document.createElement('div');
      fxEl.className = 'm-glitchfx';
      fxEl.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 7; i++) {
        const band = document.createElement('i');
        band.style.setProperty('--t', `${rand(0, 94).toFixed(1)}%`);
        band.style.setProperty('--h', `${rand(2, 9).toFixed(1)}%`);
        band.style.animationDelay = `${(-rand(0, 0.3)).toFixed(2)}s`;
        fxEl.appendChild(band);
      }
      document.body.appendChild(fxEl);
      act('glitch', 600, { force: true });
      say('#@%!', 1100);
    });
    meltLater(2100, () => act('glitch', 600, { force: true }));

    // 2.7 s: fake crash screen, mascot powered down
    meltLater(2700, () => {
      document.body.classList.remove('m-glitching');
      fxEl?.remove(); fxEl = null;
      crashEl = document.createElement('div');
      crashEl.className = 'm-crash';
      crashEl.setAttribute('aria-hidden', 'true');
      crashEl.innerHTML = '<div class="m-crash-box">' +
        '<h2>IRIS HAS STOPPED WORKING</h2>' +
        '<p class="m-crash-code">mascot.exe &nbsp;::&nbsp; heat 100% &nbsp;::&nbsp; 0xH0RN5</p>' +
        '<div class="m-crash-lines">' +
        '<span style="--i:0"><em>cooling horns</em><u></u><b class="bad">failed</b></span>' +
        '<span style="--i:1"><em>release tracker</em><u></u><b>fine</b></span>' +
        '<span style="--i:2"><em>your reviews</em><u></u><b>fine</b></span>' +
        '<span style="--i:3"><em>his dignity</em><u></u><b class="bad">not found</b></span>' +
        '</div>' +
        '<div class="m-crash-boot"><span>rebooting</span><div class="m-crash-bar"><i></i></div></div>' +
        '<p class="m-crash-skip">double-click to skip</p>' +
        '</div>' +
        '<p class="m-crash-hint">double-click to skip</p>';
      crashEl.addEventListener('dblclick', endMeltdown);
      document.body.appendChild(crashEl);
      clearTimeout(actTimer); el.removeAttribute('data-act');
      actName = 'meltdown';
      clearPoseTimers();
      setPose('crouch');
      el.classList.add('is-dead');
      for (let i = 0; i < 9; i++) meltLater(2700 + 150 + i * 450, puff);
    });

    // 5.0 s: the restart stalls and fails
    meltLater(5000, () => {
      if (!crashEl) return;
      crashEl.classList.add('failed');
      const label = crashEl.querySelector('.m-crash-boot span');
      if (label) label.textContent = 'reboot failed';
      const skip = crashEl.querySelector('.m-crash-skip');
      if (skip) skip.textContent = 'shutting down...';
      say('...', 900);
    });
    // 6.1 s: screen powers off, and stays off for a few seconds
    meltLater(6100, () => {
      if (!crashEl) return;
      crashEl.classList.add('off');
    });
    // 9.3 s: finally comes back (12.5 s failsafe so he can never get stuck)
    meltLater(9300, endMeltdown);
    meltLater(12500, endMeltdown);
  }
  function endMeltdown() {
    if (!meltdown) return;
    meltTimers.forEach(clearTimeout); meltTimers = [];
    document.body.classList.remove('m-glitching');
    fxEl?.remove(); fxEl = null;
    if (crashEl) {
      const gone = crashEl; crashEl = null;
      gone.classList.add('out');
      setTimeout(() => gone.remove(), 300);
    }
    el.classList.remove('is-dead', 'is-melting');
    clearTimeout(actTimer); el.removeAttribute('data-act'); actName = '';
    clearPoseTimers(); setPose(null);
    meltdown = false;
    lastActivity = Date.now();
    act('startled', 650);
    say('kidding', 1900);
    setTimeout(() => { if (!drag && !meltdown) act('backflip', 1050, { soft: true }); }, 1100);
  }
  // Window capture runs before screen-specific shortcut/focus handlers.
  window.addEventListener('keydown', event => {
    if (meltdown && event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation(); endMeltdown(); return;
    }
    if (event.target.closest?.('#irisMascot') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat) poke();
    }
  }, true);

  /* ── drag + click ─────────────────────────────────── */
  el.addEventListener('pointerdown', event => {
    if (event.button !== 0 || meltdown) return;
    stopFlight();
    el.setPointerCapture(event.pointerId);
    if (walkX || el.style.transition) {
      const r = el.getBoundingClientRect();
      place({ x: r.left, y: r.top });
    }
    returnAt = 0;
    drag = { id: event.pointerId, sx: event.clientX, sy: event.clientY, ox: pos.x, oy: pos.y, moved: false, lx: event.clientX, dir: 0, shakes: 0 };
    if (!asleep()) lastActivity = Date.now();
    armPet();
  });
  el.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.sx, dy = event.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) > 5) {
      drag.moved = true; clearTimeout(petTimer);
      if (asleep()) wake();
      el.classList.add('is-held');
      clearTimeout(actTimer); el.removeAttribute('data-act'); actName = '';
      clearPoseTimers();
      setPose(poseImgs.held ? 'held' : 'kick');
    }
    if (!drag.moved) return;
    place({ x: drag.ox + dx, y: drag.oy + dy });
    (drag.samples || (drag.samples = [])).push({ t: performance.now(), x: event.clientX, y: event.clientY });
    if (drag.samples.length > 10) drag.samples.shift();
    // count hard back-and-forth shakes for the dizzy reaction
    const step = event.clientX - drag.lx;
    if (Math.abs(step) > 14) {
      const dir = Math.sign(step);
      if (drag.dir && dir !== drag.dir) drag.shakes++;
      drag.dir = dir;
      drag.lx = event.clientX;
    }
  });
  const endDrag = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const { moved, shakes, petted, samples } = drag;
    drag = null; clearTimeout(petTimer);
    el.classList.remove('is-held');
    if (!moved) { if (!petted) poke(); return; }
    const toss = reduced || event.type === 'pointercancel' ? null : throwVelocity(samples);
    if (toss) { startFlight(toss.vx, toss.vy); return; }
    setPose(null);
    returnAt = Date.now() + RETURN_HOME_MS;
    if (shakes >= 4) { act('dizzy', 2200); say('@_@', 1600); }
    else act('land', 380);
  };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('pointerenter', () => {
    if (drag || asleep() || playing() || Date.now() - lastHoverAct < 9000) return;
    if (act('perk', 520, { soft: true })) lastHoverAct = Date.now();
  });
  window.addEventListener('resize', () => { returnAt = 0; stopFlight(); place(defaultPos()); });

  /* glance toward the cursor while idle */
  document.addEventListener('pointermove', event => {
    if (!pos) return;
    const cx = pos.x + walkX + size().w / 2;
    lookTarget = clamp((event.clientX - cx) / 500, -1, 1);
    if (Math.abs(event.clientX - cx) < 200 && Math.abs(event.clientY - (pos.y + size().h / 2)) < 200) wake();
  }, { passive: true });

  /* react to the rest of the app */
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!node.classList || asleep()) continue;
        if (node.classList.contains('copy-toast')) { react('copy'); }
        else if (node.classList.contains('app-toast')) {
          const text = (node.textContent || '').toLowerCase();
          react(/fail|error|couldn|can't|cannot|not found|missing|locked/.test(text) ? 'toast-error' : 'toast-success', { text });
        }
      }
    }
  }).observe(document.body, { childList: true });

  /* ── beat + behaviour loop ────────────────────────── */
  function playing() {
    return typeof audioEl !== 'undefined' && audioEl && !audioEl.paused && !audioEl.ended;
  }
  function trackTempo(target, now) {
    // onset = energy jumping up out of a lull; median gap ≈ beat length
    if (target > 0.6 && prevTarget < 0.35 && now - lastOnset > 250) {
      if (lastOnset) {
        let gap = (now - lastOnset) / 1000;
        while (gap > 0.8) gap /= 2;
        while (gap < 0.38) gap *= 2;
        onsets.push(gap);
        if (onsets.length > 10) onsets.shift();
        if (onsets.length >= 5) {
          const median = [...onsets].sort((a, b) => a - b)[Math.floor(onsets.length / 2)];
          if (Math.abs(median - beatLen) / beatLen > 0.08) {
            beatLen = median;
            el.style.setProperty('--bl', `${beatLen.toFixed(3)}s`);
          }
        }
      }
      lastOnset = now;
    }
  }
  let lastFrameAt = 0, lastBeatStr = '', lastLookStr = '';
  function tick(nowStamp) {
    requestAnimationFrame(tick);
    if (settings.energy === 'off' || document.hidden) return;   // hidden: no work at all
    const now = Date.now();
    // standing around: ~20 fps is plenty, and nothing to redraw
    if (now - lastFrameAt < 48 && !playing() && !actName && !drag && !meltdown && beat < 0.002) return;
    lastFrameAt = now;
    const isPlaying = playing();
    let target = 0;
    if (isPlaying) {
      lastActivity = now;
      if (typeof playerAnalyser !== 'undefined' && playerAnalyser) {
        const bins = new Uint8Array(playerAnalyser.frequencyBinCount);
        playerAnalyser.getByteFrequencyData(bins);
        // bass energy, normalised against the song's own recent level so quiet
        // and loud masters both read as clean pulses
        const raw = (bins[0] * 1.2 + bins[1] + bins[2] + bins[3]) / 4.2 / 255;
        rawAvg += (raw - rawAvg) * 0.02;
        rawPeak = Math.max(raw, rawPeak * 0.997, rawAvg + 0.04);
        target = clamp((raw - rawAvg) / (rawPeak - rawAvg), 0, 1);
        trackTempo(target, now);
        sectionTick(raw, now);
      } else {
        // no analyser yet: groove at ~118 bpm
        target = Math.pow(Math.max(0, Math.sin(nowStamp / 1000 * Math.PI * 118 / 60)), 4);
      }
    }
    beat += (target - beat) * (target > beat ? 0.55 : 0.12);
    energy += (target - energy) * 0.008;
    look += ((isPlaying ? 0 : lookTarget) - look) * 0.06;
    const beatStr = beat.toFixed(3), lookStr = `${(look * 7).toFixed(2)}deg`;
    if (beatStr !== lastBeatStr) { lastBeatStr = beatStr; el.style.setProperty('--beat', beatStr); }
    if (lookStr !== lastLookStr) { lastLookStr = lookStr; el.style.setProperty('--look', lookStr); }

    if (meltdown) { prevTarget = target; return; }

    // play / pause reactions
    if (isPlaying !== wasPlaying) {
      if (isPlaying) {
        if (asleep()) wake();
        if (walkX || el.style.transition) {
          const r = el.getBoundingClientRect();
          place({ x: r.left, y: r.top });
          returnAt = Date.now() + RETURN_HOME_MS;
        }
        if (!pausedAt || now - pausedAt > 1500) { act('hype', 950); note(true); }
        nextDanceAt = now + 1200;
      } else if (!drag) {
        pausedAt = now;
        const ended = typeof audioEl !== 'undefined' && audioEl && audioEl.ended;
        if (ended) act('cheer', 1000); else { act('huh', 1300); say('?', 1100); }
      }
      wasPlaying = isPlaying;
    }
    el.classList.toggle('is-dancing', isPlaying);

    if (isPlaying) {
      if (now > nextDanceAt) {
        startDance(chooseDance());
      }
      if (!actName && !drag && !reduced && now >= nextPoseAt) {
        const routine = ROUTINES[el.dataset.dance] || ROUTINES.sway;
        danceIdx = (danceIdx + 1) % routine.seq.length;
        setPose(routine.seq[danceIdx]);
        nextPoseAt = now + beatLen * 1000 * routine.step;
      }
      // the drop: a big hit after a quiet stretch
      if (target > 0.85 && energy < 0.32 && now - lastDropAt > 15000 && !drag) {
        lastDropAt = now;
        act(pick(['spin', 'hype', 'backflip']), 1000, { soft: true });
        note(true); note(false);
      }
      if (beat > 0.72 && now - lastNoteAt > 900 && Math.random() < 0.5) { lastNoteAt = now; note(false); }
    } else if (!drag && !asleep() && !flight) {
      const quiet = now - lastActivity;
      if (quiet > SLEEP_AFTER_MS) {
        el.classList.add('is-asleep');
        clearTimeout(actTimer); el.removeAttribute('data-act'); actName = '';
        clearPoseTimers(); setPose(poseImgs.sleepcurl ? 'sleepcurl' : null);
      } else if (!yawned && quiet > SLEEP_AFTER_MS - 15000 && !actName) {
        yawned = true;
        if (walkX) walkTo(0);
        else if (!react('pre-sleep')) { act('yawn', 2200); say('~', 1600); }
      } else if (!actName && now > nextIdleAt) {
        idleMove();
        if (!actName) nextIdleAt = now + rand(5000, 11000) * idleScale();
      }
    }
    // dropped somewhere else: once any move he's doing finishes, head home
    if (returnAt && now >= returnAt && !drag && !flight && !actName) { returnAt = 0; walkHome(); }
    prevTarget = target;
  }

  /* ── reactions: the one door the rest of the app uses ─────────────
     IrisMascot.react('clip-complete', { n: 3 })
     A reaction is { act, ms, pose, flip, soft, lines, lineMs, cooldown, priority, fx, run }.
       act/ms/pose/flip  the one-shot move (same as act())
       soft              true = skip if he's already mid-move
       lines             strings, or functions(payload) returning a string or null
       cooldown          ms before this same event can fire again
       priority          0 ambient (skipped while he sleeps or is busy)
                         1 normal (skipped while he sleeps)
                         2 important (wakes him and interrupts)
       fx                'note' throws a big music note
       run               optional function(payload) for anything custom
     Speech is budgeted per minute (see ENERGY_TUNING), never repeats the same
     line twice in a row, and is silent when Speech bubbles is switched off. */
  const REACTIONS = {};
  const reactState = {};      // per event: when it last fired, which line it used
  let speechTimes = [];       // recent reaction lines, for the per-minute budget
  let demoing = false, demoTimer = 0;

  function register(name, def = {}) {
    REACTIONS[name] = { act: null, ms: 1000, soft: false, cooldown: 0, priority: 1, lineMs: 2600, ...def };
    return REACTIONS[name];
  }
  function sayLine(text, ms, priority = 1) {
    if (!settings.voice || settings.energy === 'off') return false;
    const now = Date.now();
    speechTimes = speechTimes.filter(t => now - t < 60000);
    if (!demoing && priority < 2 && speechTimes.length >= tuning().lines) return false;
    speechTimes.push(now);
    say(text, ms, priority >= 2);
    return true;
  }
  function chooseLine(def, state, payload) {
    // shuffled deck per event: every line gets used before any line repeats, never the same twice in a row
    const options = (def.lines || [])
      .map((line, i) => [i, typeof line === 'function' ? line(payload) : line])
      .filter(([, text]) => text);
    if (!options.length) return '';
    state.deck = (state.deck || []).filter(i => options.some(o => o[0] === i));
    if (!state.deck.length) {
      state.deck = options.map(o => o[0]).sort(() => Math.random() - 0.5);
      if (state.deck.length > 1 && state.deck[state.deck.length - 1] === state.last) state.deck.reverse();
    }
    state.last = state.deck.pop();
    return options.find(o => o[0] === state.last)[1];
  }
  function react(name, payload = {}) {
    const def = REACTIONS[name];
    if (!def || settings.energy === 'off' || meltdown) return false;
    if (!payload.demo && !demoing && MOOD_EFFECTS[name]) for (const k in MOOD_EFFECTS[name]) bump(k, MOOD_EFFECTS[name][k]);
    if (drag && name !== 'pet') return false;
    if (!demoing && def.priority < 2 && focusMode() && !FOCUS_OK.test(name)) return false;   // quiet mode
    const now = Date.now();
    const state = reactState[name] || (reactState[name] = { at: 0, line: '' });
    if (!demoing && now - state.at < def.cooldown) return false;
    if (asleep()) {
      if (def.priority < 2) return false;
      wake();
    } else if (actName && def.priority < 1) {
      return false;
    }
    state.at = now;
    if (def.act) {
      const opts = { soft: def.soft };
      if (def.pose !== undefined) opts.pose = def.pose;
      if (def.flip !== undefined) opts.flip = def.flip;
      act(resolveAct(name, def.act), def.ms, opts);
      if (['cheer', 'hype', 'perk', 'showoff'].includes(def.act)) flashExpr('bright', 1800);
      else if (['huh', 'angry'].includes(def.act)) flashExpr('sharp', 1500);
    }
    const text = def.chance && Math.random() > def.chance && !demoing ? '' : chooseLine(def, state, payload);
    if (text) sayLine(text, def.lineMs, def.priority);
    if (def.fx === 'note') note(true);
    if (typeof def.run === 'function') def.run(payload);
    return true;
  }

  // what the app already did on its own, now registered so it can be tuned in one place
  register('copy', { act: 'nod', ms: 900, soft: true, priority: 0 });
  register('toast-success', { act: 'cheer', ms: 1000, soft: true, priority: 0 });

  /* ══ Phase 1: he knows what you're doing ═════════════════════════
     Personality: deadpan studio roommate, quietly invested in the releases.
     Dry, aims at stalling and tinkering, never at the music. Praise is rare.
     No em dashes, no guilt trips. Lines live in the registrations below. */

  // live numbers he can quote; refreshed from the app's own read-only endpoints
  const ctx = { queue: null, unreviewed: null, reviewedToday: 0, total: null, overdue: 0, session: { reviewed: 0, posted: 0, loops: 0 } };
  let statsAt = 0;
  const nativeFetch = window.fetch.bind(window);
  async function refreshStats(force) {
    if (!force && Date.now() - statsAt < 20000) return;
    statsAt = Date.now();
    try {
      const s = await (await nativeFetch('/api/stats')).json();
      ctx.queue = s.folder_counts && s.folder_counts.review_queue;
      ctx.unreviewed = s.unreviewed;
      ctx.reviewedToday = s.reviewed_today ? s.reviewed_today.total : 0;
      ctx.total = s.total;
    } catch (_) { /* numbers are optional */ }
    try { ctx.overdue = (await (await nativeFetch('/api/clips/attention')).json()).overdue || 0; } catch (_) { /* optional */ }
  }
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // once per local day, per key
  function dailyOnce(key) {
    const k = `iris.mascot.day.${key}`, today = new Date().toDateString();
    try { if (localStorage.getItem(k) === today) return false; localStorage.setItem(k, today); } catch (_) { /* fine */ }
    return true;
  }

  /* — clips — */
  register('clip-posted', { act: 'cheer', ms: 1000, soft: true, priority: 1, cooldown: 4000, lines: [
    'Posted. One more thing off the list.', 'Out in the world. No take-backs.',
    p => ctx.session.posted > 2 ? `That's ${ctx.session.posted} posted this session. Productive, suspiciously.` : null,
    'Posted. Now stop refreshing it.'] });
  register('clip-all-platforms', { act: 'hype', ms: 1000, priority: 2, cooldown: 4000, fx: 'note', lineMs: 3600, lines: [
    'All four platforms. Nobody can say you didn\'t try.', 'Four for four. I\'m almost impressed.',
    'Every platform covered. Go outside for a minute.'] });
  register('clip-ready', { act: 'nod', ms: 900, soft: true, priority: 0, cooldown: 3000, chance: 0.5, lines: [
    'Marked ready. Ready is a state of mind, but fine.', 'Ready. Now it needs to actually go somewhere.'] });
  register('clip-overdue', { act: 'huh', ms: 1300, priority: 1, cooldown: 3600000, lineMs: 4200, lines: [
    p => { const n = p.n || ctx.overdue; return n ? `${plural(n, 'clip')} overdue. They are not going to post themselves.` : null; },
    p => { const n = p.n || ctx.overdue; return n ? `${plural(n, 'clip')} past due. I'm not saying anything. I'm just standing here.` : null; }] });

  /* — review queue and library — */
  register('review-keep', { act: 'nod', ms: 800, soft: true, priority: 0, cooldown: 1500, run: () => { ctx.session.reviewed++; } });
  register('review-maybe', { act: 'tap', ms: 800, soft: true, priority: 0, cooldown: 1500, run: () => { ctx.session.reviewed++; } });
  register('review-archive', { act: 'squish', ms: 650, soft: true, priority: 0, cooldown: 1500, run: () => { ctx.session.reviewed++; } });
  register('review-streak', { act: 'cheer', ms: 1000, priority: 1, cooldown: 30000, lineMs: 3600, lines: [
    p => `${p.n} songs reviewed. That's actual work, not browsing.`,
    p => `${p.n} down. The queue noticed.`,
    p => `${p.n} decisions made. Most people stop at three.`] });
  register('queue-empty', { act: 'backflip', ms: 1050, priority: 2, cooldown: 60000, fx: 'note', lineMs: 4200, lines: [
    'Queue is empty. I did not think I would see this.', 'Nothing left to review. Enjoy it, it won\'t last.'] });
  register('queue-big', { act: 'huh', ms: 1300, priority: 1, cooldown: 60000, lineMs: 4200, lines: [
    p => { const n = p.n || ctx.queue; return n ? `${n} in the Review Queue. Reviewing is allowed, you know.` : null; },
    p => { const n = p.n || ctx.queue; return n ? `${n} waiting in the queue. They can hear you ignoring them.` : null; }] });
  register('undo', { act: 'look', ms: 900, soft: true, priority: 1, cooldown: 4000, chance: 0.6, lines: [
    'Changed your mind. Fine.', 'Undo. The decision lasted about four seconds.'] });
  register('song-deleted', { act: 'startled', ms: 750, priority: 1, cooldown: 4000, lines: [
    'Gone. I hope that was on purpose.', 'Permanently deleted. No pressure.'] });
  register('scan-done', { act: 'cheer', ms: 1000, priority: 1, cooldown: 8000, lineMs: 3400, lines: [
    'Scan finished. Everything is where it should be, for once.', 'Library scan done. Nothing exploded.'] });
  register('import-done', { act: 'cheer', ms: 1000, priority: 1, cooldown: 8000, fx: 'note', lineMs: 3600, lines: [
    p => p.n ? `${plural(p.n, 'song')} imported. The library grows.` : 'Import done. The library grows.',
    p => p.n ? `${plural(p.n, 'new song')} in. Now somebody has to review them.` : 'Import done. Now somebody has to review them.'] });
  register('release-tracked', { act: 'perk', ms: 900, soft: true, priority: 0, cooldown: 4000, chance: 0.5, lines: [
    'On the release board. It\'s official now.', 'Tracked for release. No backing out.'] });
  register('release-export', { act: 'hype', ms: 950, priority: 1, cooldown: 8000, lineMs: 3400, lines: [
    'Release package exported. Go ship something.', 'Export done. The hard part is next, which is pressing the button.'] });
  register('phone-sync', { act: 'nod', ms: 900, soft: true, priority: 0, cooldown: 8000, chance: 0.6, lines: [
    'Phone synced. Now it follows you around too.'] });

  /* — studio — */
  register('studio-aligned', { act: 'cheer', ms: 1000, priority: 1, cooldown: 8000, fx: 'note', lineMs: 3800, lines: [
    'Every line has a time on it. That is more than most people finish.',
    'Timestamps done. The robot did the boring part.'] });
  register('studio-export', { act: 'hype', ms: 950, priority: 1, cooldown: 8000, lineMs: 3400, lines: [
    'Exported. One more file that exists now.', 'Studio export finished. Look at you, shipping.'] });
  register('studio-new', { act: 'perk', ms: 900, soft: true, priority: 0, cooldown: 8000, chance: 0.6, lines: [
    'New Studio project. Bold of you to start another one.', 'Fresh project. Fresh chance to tinker for two hours.'] });

  /* — errors, pokes, sleep — */
  register('toast-error', { act: 'huh', ms: 1400, priority: 1, cooldown: 2500, lineMs: 2600, lines: [
    '?', 'Okay, that one wasn\'t me. Probably.', 'Something broke. I have not touched anything.', 'That did not work.'] });
  register('poke-spam', { act: 'angry', ms: 1500, priority: 2, cooldown: 6000, lineMs: 2600, lines: [
    'quit it', '>:(', 'Do that again and I\'m filing a complaint.', 'I have feelings. Mostly annoyance.', 'Hands off the mascot.'] });
  register('pre-sleep', { act: 'yawn', ms: 2200, priority: 1, cooldown: 0, lineMs: 3200, lines: [
    '~', 'Wake me when something happens.', 'Resting my eyes. Not sleeping.', 'Nothing to do. Nice.'] });
  register('wake', { priority: 2, cooldown: 0, lineMs: 2400, lines: [
    '!', 'I was not sleeping.', 'Who. What. Okay.', 'Oh. You\'re back.',
    () => ctx.session.reviewed >= 5 ? `${ctx.session.reviewed} reviewed so far. I was keeping count.` : null,
    () => ctx.session.posted >= 2 ? `${ctx.session.posted} clips posted today. Don't stop now, or do, I'm a mascot.` : null] });

  /* — time of day — */
  register('greet-first', { act: 'perk', ms: 900, priority: 2, cooldown: 0, lineMs: 4400, lines: [
    p => p.days >= 3 ? `It's been ${p.days} days. The clips did not post themselves.` : null,
    p => p.days >= 3 ? `${p.days} days away. I kept the lights on.` : null,
    p => !(p.days >= 3) ? 'You\'re back. The clips did not post themselves while you were gone.' : null,
    p => !(p.days >= 3) ? 'Good, you\'re here. I was running out of things to stare at.' : null] });
  register('late-night', { act: 'yawn', ms: 2000, priority: 1, cooldown: 0, lineMs: 4600, lines: [
    'It\'s past 1 a.m. Whatever you\'re polishing was probably fine two hours ago.',
    'Late. The song will still be there after you sleep.',
    'This is the hour where good ideas and bad decisions look identical.'] });
  register('long-quiet', { act: 'chill', ms: 3000, priority: 0, cooldown: 0, lineMs: 3600, lines: [
    'Still here. Not like I have anywhere to be.', 'Quiet in here. I\'m choosing to enjoy it.'] });

  /* — music — */
  register('track-loop', { act: 'giggle', ms: 750, priority: 1, cooldown: 60000, lineMs: 3800, lines: [
    p => `That's ${p.n} times through. It's good. We get it.`,
    p => `Round ${p.n} of the same song. Either it's a hit or you're stalling.`] });
  register('track-start', { priority: 0, cooldown: 120000, chance: 0.2, lineMs: 3000, lines: [
    p => p.title ? `${p.title}. Good one.` : null,
    p => p.title ? `Oh, ${p.title}. Okay.` : null] });

  /* ── app hooks: watch the app's own API calls, so no other file changes ── */
  function route(method, path, sent, got) {
    const clip = got && (got.clip || (got.id && got.posts ? got : null));
    let m;
    if (method === 'POST' && (m = path.match(/^\/api\/songs\/\d+\/review$/))) {
      react(sent.review_status === 'hold' ? 'review-maybe' : 'review-keep');
      afterReview();
    } else if (method === 'POST' && /^\/api\/songs\/(\d+\/)?archive$/.test(path)) { react('review-archive'); afterReview(); }
    else if (method === 'POST' && path === '/api/review/undo') { react('undo'); refreshStats(); if (++ctx.session.undos === 3) react('bit-undo-run', { n: 3 }); }
    else if (method === 'DELETE' && /^\/api\/songs\/\d+$/.test(path)) react('song-deleted');
    else if (method === 'POST' && path === '/api/library_scan') { react('scan-done'); refreshStats(true); }
    else if (method === 'POST' && path === '/api/songs/bulk_import') { react('import-done', { n: got && got.imported }); refreshStats(true); }
    else if (method === 'POST' && path === '/api/releases/export') react('release-export');
    else if (method === 'POST' && path === '/api/phone_sync') react('phone-sync');
    else if (/^\/api\/songs\/\d+\/release(\/track)?$/.test(path) && method !== 'DELETE') react('release-tracked');
    else if (method === 'PUT' && /^\/api\/clips\/\d+\/posts\/\w+$/.test(path) && sent.state === 'posted') {
      ctx.session.posted++;
      const posts = clip && clip.posts ? Object.values(clip.posts) : [];
      const done = posts.filter(x => x && x.state === 'posted').length;
      if (posts.length >= 4 && done >= 4) react('clip-all-platforms'); else react('clip-posted');
      refreshStats(true);
    } else if (method === 'PATCH' && /^\/api\/clips\/\d+$/.test(path) && sent.ready === true) react('clip-ready');
    else if (method === 'POST' && path === '/api/studio/alignment') react('studio-aligned');
    else if (method === 'POST' && path === '/api/studio/export') react('studio-export');
    else if (method === 'POST' && path === '/api/studio/projects') react('studio-new');
  }
  function afterReview() {
    const n = ctx.session.reviewed;
    if (n && n % 15 === 0) react('review-streak', { n });
    refreshStats(true).then(() => {
      if (ctx.unreviewed === 0 && ctx.queue === 0 && n > 0) react('queue-empty');
    });
  }
  window.fetch = function (input, init) {
    const promise = nativeFetch(input, init);
    try {
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'OPTIONS') {
        const path = String(typeof input === 'string' ? input : input.url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
        let sent = {};
        try { sent = JSON.parse((init && init.body) || '{}') || {}; } catch (_) { /* not JSON */ }
        if (path.startsWith('/api/')) {
          watchJob(path, promise);
          promise.then(res => {
            if (!res.ok) return null;
            return res.clone().json().catch(() => null).then(got => { try { route(method, path, sent, got); } catch (_) { /* never break the app */ } });
          }).catch(() => {});
        }
      }
    } catch (_) { /* never break the app */ }
    return promise;
  };

  /* ── player + clock hooks ── */
  if (typeof audioEl !== 'undefined' && audioEl) {
    let lastSrc = '', loops = 0;
    audioEl.addEventListener('play', () => {
      if (audioEl.src !== lastSrc) {
        lastSrc = audioEl.src; loops = 0;
        const title = (document.getElementById('playerTitle') || {}).textContent || '';
        react('track-start', { title: title.trim() === '—' ? '' : title.trim(), artist: (currentSong() || {}).assigned_artist || '' });
      }
    });
    audioEl.addEventListener('ended', () => {
      if (audioEl.src === lastSrc) { loops++; if (loops >= 3) react('track-loop', { n: loops + 1 }); }
    });
  }
  function daysSinceLaunch() {
    try {
      const prev = Number(localStorage.getItem('iris.mascot.lastSeen') || 0);
      localStorage.setItem('iris.mascot.lastSeen', String(Date.now()));
      return prev ? Math.floor((Date.now() - prev) / 86400000) : 0;
    } catch (_) { return 0; }
  }
  setTimeout(async () => {
    await refreshStats(true);
    const hour = new Date().getHours();
    const days = daysSinceLaunch();
    if (dailyOnce('greet')) react('greet-first', { days });
    else if (hour >= 1 && hour < 5 && dailyOnce('late')) react('late-night');
    setTimeout(() => {
      if (ctx.overdue > 0 && dailyOnce('overdue')) react('clip-overdue', { n: ctx.overdue });
      else if (ctx.queue >= 100 && dailyOnce('queue')) react('queue-big', { n: ctx.queue });
    }, 22000);
  }, 3500);
  setInterval(() => {
    if (document.hidden) return;
    const hour = new Date().getHours(), now = Date.now();
    if (hour >= 1 && hour < 5 && dailyOnce('late')) react('late-night');
    else if (now - lastActivity > 4 * 60000 && !asleep() && dailyOnce('quiet-' + Math.floor(now / 3600000))) react('long-quiet');
  }, 60000);

  /* ══ Phase 2: mood and memory ════════════════════════════════════
     Three slow numbers (energy, boredom, affection), saved between launches.
     They drift with what you do, decay with time away, and bias what he does
     when nobody is looking. Pets raise affection, spam and meltdowns lower it. */
  const MOOD_KEY = 'iris.mascot.mood';
  const mood = { energy: 60, boredom: 25, affection: 40, at: Date.now(), meltdowns: 0, meltDay: '' };
  try {
    const saved = JSON.parse(localStorage.getItem(MOOD_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const k of ['energy', 'boredom', 'affection', 'meltdowns']) if (Number.isFinite(saved[k])) mood[k] = saved[k];
      if (typeof saved.meltDay === 'string') mood.meltDay = saved.meltDay;
      const hours = Math.max(0, (Date.now() - (saved.at || Date.now())) / 3600000);
      mood.energy += (60 - mood.energy) * Math.min(1, hours / 8);          // rests back toward normal
      mood.boredom += (35 - mood.boredom) * Math.min(1, hours / 12);
      mood.affection = Math.max(15, mood.affection - hours * 0.35);        // forgets you slowly
    }
  } catch (_) { /* fresh start */ }
  let moodDirty = true;
  const bump = (key, delta) => { mood[key] = clamp(mood[key] + delta, 0, 100); moodDirty = true; };
  function saveMood() {
    if (!moodDirty) return;
    moodDirty = false; mood.at = Date.now();
    try { localStorage.setItem(MOOD_KEY, JSON.stringify(mood)); } catch (_) { /* fine */ }
  }
  function moodName() {
    if (mood.affection < 18) return 'grumpy';
    if (mood.energy < 28) return 'sleepy';
    if (mood.boredom > 70) return 'restless';
    if (mood.energy > 72 && mood.boredom < 40 && ctx.session.reviewed + ctx.session.posted >= 3) return 'smug';
    return 'content';
  }
  const MOOD_IDLE = { restless: 0.6, sleepy: 1.9, grumpy: 1.3, smug: 0.9, content: 1 };
  function idleScale() { return tuning().idle * (MOOD_IDLE[moodName()] || 1) * (focusMode() ? 3 : 1) * (releaseState.today.length || releaseState.tomorrow.length ? 0.8 : 1); }

  // what each event does to him (applied even when the reaction itself is on cooldown)
  const MOOD_EFFECTS = {
    'clip-posted': { energy: 4, boredom: -8 }, 'clip-all-platforms': { energy: 8, affection: 3, boredom: -10 },
    'clip-ready': { energy: 2 }, 'review-keep': { energy: 0.8, boredom: -2 }, 'review-maybe': { boredom: -2 },
    'review-archive': { boredom: -2 }, 'review-streak': { energy: 5, affection: 1 }, 'queue-empty': { energy: 10, affection: 4 },
    'toast-error': { energy: -3 }, 'song-deleted': { boredom: -3, energy: -1 }, 'scan-done': { energy: 2, boredom: -4 },
    'import-done': { energy: 3, boredom: -6 }, 'studio-aligned': { energy: 6, boredom: -8, affection: 1 },
    'studio-export': { energy: 4, boredom: -6 }, 'studio-new': { boredom: -5 }, 'release-export': { energy: 5, boredom: -6 },
    'poke-spam': { affection: -3, energy: 2 }, 'pet': { affection: 5, boredom: -8, energy: 1 },
    'track-loop': { energy: -1 }, 'poke-grumpy': { affection: -1 },
  };

  register('pet', { act: 'chill', ms: 2300, priority: 2, cooldown: 2500, lineMs: 3000, lines: [
    () => mood.affection > 65 ? 'Okay, that\'s nice. Don\'t tell anyone.' : null,
    () => mood.affection > 65 ? 'Fine. You can stay.' : null,
    () => mood.affection < 30 ? 'I\'m tolerating this.' : null,
    () => mood.affection < 30 ? 'This changes nothing. Continue.' : null,
    'Hm.', 'That\'s acceptable.', 'Okay. Okay. That\'s enough. Keep going.'] });
  register('poke-grumpy', { act: 'huh', ms: 1300, priority: 1, cooldown: 4000, lineMs: 2600, lines: [
    'Not now.', 'I\'m not in the mood.', 'Ask me later. Or never.', 'Go away. Gently.'] });
  register('meltdown-grudge', { priority: 1, cooldown: 0, lineMs: 3600, lines: [
    'We\'re not going to talk about that.', 'I was fine. You were the problem.', 'Okay. I\'m back. Don\'t do it again.'] });
  register('mood-restless', { act: 'tap', ms: 900, priority: 0, cooldown: 0, lineMs: 4200, lines: [
    'I\'m bored. Do something. Anything. Review a song.', 'Nothing is happening. I\'m inventing hobbies.'] });
  register('mood-sleepy', { act: 'yawn', ms: 2000, priority: 0, cooldown: 0, lineMs: 3800, lines: [
    'Running low. I have the energy of a Monday.', 'I could use a break. So could you, honestly.'] });
  register('mood-grumpy', { act: 'huh', ms: 1300, priority: 0, cooldown: 0, lineMs: 3600, lines: [
    'I\'m not upset. I\'m just not talking.', 'I\'m in a mood. It\'ll pass.'] });
  register('mood-smug', { act: 'showoff', ms: 1700, priority: 0, cooldown: 0, lineMs: 4000, lines: [
    p => `${ctx.session.reviewed + ctx.session.posted} things done. I'm not gloating. A little gloating.`,
    'Productive session. I\'m only noting it.'] });

  // moods change what he does when nobody asks
  const MOOD_MOVES = {
    restless: [() => act('tap', 1100), pointAtCursor, () => act('glitch', 700), roam, () => peekEdge() || act('look', 900)],
    sleepy: [() => act('yawn', 2200), () => (poseImgs.sit ? act('sit', rand(5000, 8000)) : act('chill', rand(4000, 7000))), () => act('stretch', 1300)],
    grumpy: [() => act('huh', 1300), () => act('look', 900), () => act('chill', rand(3000, 6000))],
    smug: [() => act('showoff', 1700, { pose: pick(['guns', 'leanguns', 'pointup']), flip: Math.random() < 0.5 }), () => act('chill', rand(3000, 6000))],
  };
  let lastMoodName = moodName(), lastMoodLineAt = 0;
  function moodTick() {
    const now = Date.now(), idle = now - lastActivity;
    if (document.hidden) return;
    if (idle > 90000) { bump('boredom', 3); bump('energy', -1); } else bump('boredom', -2);
    if (playing()) { bump('energy', 1.5); bump('boredom', -3); }
    const hour = new Date().getHours();
    if (hour >= 1 && hour < 5) bump('energy', -2);
    showMood();
    const name = moodName();
    if (name !== lastMoodName) {
      lastMoodName = name;
      if (name !== 'content' && now - lastMoodLineAt > 20 * 60000) { lastMoodLineAt = now; react('mood-' + name); }
    }
    saveMood();
  }
  setInterval(moodTick, 30000);
  window.addEventListener('pagehide', saveMood);

  // meltdowns get a longer cooldown the more he has had today
  function meltCooldown() {
    const today = new Date().toDateString();
    if (mood.meltDay !== today) { mood.meltDay = today; mood.meltdowns = 0; }
    return MELT_COOLDOWN_MS * (1 + mood.meltdowns * 1.5);
  }
  function noteMeltdown() {
    meltCooldown();
    mood.meltdowns++; bump('affection', -10); bump('energy', -5);
    setTimeout(() => react('meltdown-grudge'), 5200);
  }

  // hold still on him for a moment to pet him
  let petTimer = 0;
  function armPet() {
    clearTimeout(petTimer);
    petTimer = setTimeout(() => {
      if (drag && !drag.moved && !asleep() && !meltdown) { drag.petted = true; react('pet'); }
    }, 850);
  }

  /* ══ Phase 3: he listens to what's actually playing ══════════════
     Artist-aware dance styles, tempo tiers, drop/breakdown detection from the
     analyser, note colors from the song's generated cover, and a lyric peek
     while you time lyrics in Studio. (The headphones are already in every
     pose frame, so there is no separate prop.) */
  const ARTIST_DANCE = {
    'Stillwater Pace': { sway: 4, floor: 3, shuffle: 2, bounce: 1, rock: 0.3, headbang: 0.3, phrase: [16, 16, 32] },
    'Protest V': { headbang: 4, rock: 4, bounce: 1.5, shuffle: 1, floor: 0.7, sway: 0.2, phrase: [8, 8, 16] },
  };
  const TEMPO_DANCE = {
    slow: { sway: 2, floor: 1.5, shuffle: 0.8, bounce: 0.5, headbang: 0.6, rock: 0.6 },
    mid: {},
    fast: { bounce: 2, shuffle: 1.5, headbang: 1.5, rock: 1.5, sway: 0.4, floor: 0.6 },
  };
  const DEFAULT_NOTES = NOTE_COLORS.slice();
  function currentSong() {
    try { return typeof knownSongById === 'function' && typeof playerSongId !== 'undefined' ? knownSongById(playerSongId) : null; }
    catch (_) { return null; }
  }
  const currentBpm = () => Math.round(60 / beatLen);
  const tempoTier = () => { const b = currentBpm(); return b < 92 ? 'slow' : b > 128 ? 'fast' : 'mid'; };
  function chooseDance(boost) {
    const song = currentSong();
    const prof = ARTIST_DANCE[song && song.assigned_artist] || {};
    const tier = TEMPO_DANCE[tempoTier()];
    const options = DANCES.filter(d => d !== el.dataset.dance)
      .map(d => [d, (prof[d] ?? 1) * (tier[d] ?? 1) * ((boost && boost[d]) || 1)]);
    let r = Math.random() * options.reduce((sum, o) => sum + o[1], 0);
    for (const [dance, w] of options) { if ((r -= w) <= 0) return dance; }
    return options[0][0];
  }
  function dancePhraseBeats() {
    const song = currentSong();
    return pick((ARTIST_DANCE[song && song.assigned_artist] || {}).phrase || [8, 16, 16]);
  }
  function startDance(dance, beats) {
    el.dataset.dance = dance;
    nextDanceAt = Date.now() + beatLen * 1000 * (beats || dancePhraseBeats());
    danceIdx = -1; nextPoseAt = 0;
  }

  // cover palette: same pick the generated cover uses, so notes match the artwork
  function applyPalette(song) {
    if (!song || typeof COVER_PALETTES === 'undefined' || typeof coverSeed !== 'function') {
      NOTE_COLORS = DEFAULT_NOTES.slice();
      ['--mc-a', '--mc-b'].forEach(v => el.style.removeProperty(v));
      return;
    }
    const p = COVER_PALETTES[song.assigned_artist] || COVER_PALETTES.Unassigned;
    const h = coverSeed(song.title);
    const a = p[h % 3], b = p[(h >>> 3) % 3], c = COVER_SPARKS[(h >>> 6) % 5];
    NOTE_COLORS = [a, b, c, '#ffffff', p[(h >>> 5) % 3]];
    el.style.setProperty('--mc-a', a);
    el.style.setProperty('--mc-b', b);
  }

  // sections: short-term loudness against the last few seconds
  let secShort = 0, secLong = 0, secLast = 0, secLow = 0, trackStart = Date.now();
  let sectionTick = function (raw, now) {
    secShort += (raw - secShort) * 0.06;
    secLong += (raw - secLong) * 0.004;
    if (now - trackStart < 9000 || now - secLast < 14000) return;
    if (secLong > 0.05 && secShort > secLong * 1.5 && secShort > 0.18) { secLast = now; secLow = 0; react('music-drop'); }
    else if (secShort < secLong * 0.5) {
      if (!secLow) secLow = now;
      else if (now - secLow > 2200) { secLast = now; secLow = 0; react('music-break'); }
    } else secLow = 0;
  };
  register('music-drop', { act: 'hype', ms: 950, priority: 0, cooldown: 12000, chance: 0.25, fx: 'note', lineMs: 2200,
    lines: ['There it is.', 'Oh, okay.', 'That drop though.'],
    run: () => { bump('energy', 2); startDance(chooseDance({ headbang: 3, rock: 3, bounce: 2 }), 8); note(true); } });
  register('music-break', { act: 'nod', ms: 900, soft: true, priority: 0, cooldown: 12000, chance: 0.15, lineMs: 2200,
    lines: ['Breathe.', 'Quiet part. Enjoy it.'],
    run: () => startDance(chooseDance({ sway: 4, floor: 3 }), 8) });
  register('track-start', { priority: 0, cooldown: 120000, chance: 0.25, lineMs: 3000, lines: [
    p => p.artist === 'Stillwater Pace' ? 'Stillwater. Smooth.' : null,
    p => p.artist === 'Stillwater Pace' ? 'Ah, the calm one.' : null,
    p => p.artist === 'Protest V' ? 'Protest V. Brace yourself.' : null,
    p => p.artist === 'Protest V' ? 'Okay, now we\'re getting loud.' : null,
    p => p.title ? `${p.title}. Good one.` : null] });

  if (typeof audioEl !== 'undefined' && audioEl) {
    let paletteSrc = null;
    audioEl.addEventListener('play', () => {
      if (audioEl.src === paletteSrc) return;
      paletteSrc = audioEl.src;
      onsets = []; lastOnset = 0; secShort = secLong = 0; secLow = 0; trackStart = Date.now();
      nextDanceAt = Date.now() + 900;
      const refresh = () => { const song = currentSong(); applyPalette(song); return song; };
      refresh();
      setTimeout(refresh, 800);   // the player can set the song id a beat after play
    });
  }

  // lyric peek: while you time lyrics in Studio, he reads the line that's playing
  let peekTime = -1;
  setInterval(() => {
    if (document.hidden) return;
    if (typeof studioAudio === 'undefined' || typeof STUDIO === 'undefined' || !studioAudio || studioAudio.paused
      || !settings.voice || settings.energy === 'off' || settings.energy === 'chill' || asleep() || meltdown) { peekTime = -1; return; }
    const t = studioAudio.currentTime;
    let best = null;
    for (const line of STUDIO.lyrics || []) {
      if (line && typeof line.time === 'number' && line.time <= t && (!best || line.time > best.time)) best = line;
    }
    if (!best || t - best.time > 8 || best.time === peekTime) return;
    peekTime = best.time;
    const text = (best.text || '').trim();
    if (text) { say('♪ ' + text.slice(0, 70), 2600, true); if (poseImgs.reading) act('reading', 2400, { soft: true }); }
  }, 350);

  /* ══ Phase 4: motion detail (the parts that need no new art) ═════
     - new pose frames load if the files exist, otherwise he keeps using what he has
     - pose changes cross-fade instead of cutting
     - mood and reactions change his eyes
     - reactions use the new poses (wave, thumbs up, shrug...) the moment the art exists */
  const NEW_POSES = ['wave', 'thumbsup', 'shrug', 'facepalm', 'sit', 'sleepcurl', 'run', 'carrybox', 'flinch', 'typing', 'reading', 'drumming', 'peek', 'held'];
  NEW_POSES.forEach(name => {
    const img = new Image();
    img.className = 'm-pose';
    img.alt = ''; img.draggable = false; img.decoding = 'async';
    img.onload = () => { poseImgs[name] = img; posesEl.appendChild(img); };
    img.src = `${poseBase}${name}.webp`;
  });
  Object.assign(ACT_POSES, {
    wave: [[0, 'wave']], thumbsup: [[0, 'thumbsup']], shrug: [[0, 'shrug']], facepalm: [[0, 'facepalm']],
    sit: [[0, 'sit']], flinch: [[0, 'flinch']], typing: [[0, 'typing']], reading: [[0, 'reading']],
    drumming: [[0, 'drumming']], carrybox: [[0, 'carrybox']], peek: [[0, 'peek']],
  });
  // event -> the new pose that fits it best (used only when that frame exists)
  const ACT_UPGRADES = {
    'greet-first': 'wave', 'clip-posted': 'thumbsup', 'clip-all-platforms': 'thumbsup', 'queue-empty': 'thumbsup',
    'review-streak': 'thumbsup', 'studio-aligned': 'thumbsup', 'scan-done': 'thumbsup', 'toast-error': 'shrug', 'undo': 'shrug',
    'song-deleted': 'facepalm', 'queue-big': 'facepalm', 'long-quiet': 'sit', 'import-done': 'carrybox', 'release-export': 'thumbsup',
  };
  const resolveAct = (event, fallback) => { const up = ACT_UPGRADES[event]; return up && poseImgs[up] ? up : fallback; };

  // eyes: his idle face shows his mood; good news makes them brighter for a moment
  let exprTimer = 0;
  function flashExpr(name, ms) {
    el.dataset.expr = name;
    clearTimeout(exprTimer);
    exprTimer = setTimeout(() => { delete el.dataset.expr; }, ms);
  }
  function showMood() { el.dataset.mood = moodName(); }

  /* ══ Phase 5: he notices the app around him ══════════════════════
     - peeks in from the left or right screen edge now and then
     - sits down on quiet stretches
     - types along when you've been typing for a bit, and looks at the field
     - waits out long jobs (scan, import, export, alignment) and says so */
  let lastPeekAt = 0, peekTimers = [];
  function peekEdge() {
    const now = Date.now();
    if (!poseImgs.peek || reduced || focusMode() || playing() || drag || asleep() || meltdown || actName || now - lastPeekAt < 150000) return false;
    lastPeekAt = now;
    const fromLeft = Math.random() < 0.35;
    // the peek frame is cropped flush on one side; put that side exactly on the window edge
    const target = fromLeft ? 57.4 : window.innerWidth - 171.9;
    const walkMs = Math.round(Math.abs(target - (pos.x + walkX)) / 150 * 1000);
    if (!walkTo(target - pos.x, true, 150)) return false;
    peekTimers.forEach(clearTimeout); peekTimers = [];
    peekTimers.push(setTimeout(() => {
      if (drag || meltdown || asleep()) return;
      act('peek', 3800, { pose: 'peek', flip: fromLeft });
      react('peek-edge');
      peekTimers.push(setTimeout(() => { if (!drag && !meltdown) walkHome(); }, 3900));
    }, walkMs + 120));
    return true;
  }
  register('peek-edge', { priority: 1, cooldown: 0, chance: 0.6, lineMs: 2800, lines: [
    'Just checking nobody\'s here.', 'Don\'t mind me.', 'I live here. Allegedly.', 'Hi. Pretend I wasn\'t here.'] });

  // typing along
  let keyTimes = [], lastTypeAct = 0;
  document.addEventListener('input', event => {
    const t = event.target;
    const field = t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && ['text', 'search', 'url', 'email', ''].includes(t.type));
    if (!field || meltdown) return;
    const now = Date.now();
    keyTimes = keyTimes.filter(x => now - x < 3000);
    keyTimes.push(now);
    if (keyTimes.length < 8 || now - lastTypeAct < 30000 || actName || drag || asleep() || playing() || !poseImgs.typing) return;
    lastTypeAct = now;
    const r = t.getBoundingClientRect(), m = el.getBoundingClientRect();
    lookTarget = clamp((r.left + r.width / 2 - (m.left + m.width / 2)) / 500, -1, 1);
    act('typing', 3200, { soft: true });
    react('typing-along');
  }, true);
  register('typing-along', { priority: 0, cooldown: 0, chance: 0.4, lineMs: 2600, lines: [
    'Writing a novel?', 'I\'ll just type over here too.', 'Typing sounds productive.'] });

  // long jobs
  const LONG_JOBS = /^\/api\/(library_scan|songs\/bulk_import|releases\/export|studio\/(export|alignment)|phone_sync|rescan_audio)$/;
  ACT_UPGRADES['job-start-import'] = 'carrybox';
  ACT_UPGRADES['job-longer'] = 'sit';
  register('job-start-import', { act: 'tech', ms: 3000, priority: 0, cooldown: 15000 });
  register('job-long', { act: 'tap', ms: 1800, priority: 1, cooldown: 20000, lineMs: 3600, lines: [
    'This is taking a while. I\'m not saying it\'s slow.', 'Still working. I\'m good at waiting.',
    'Progress bars are just suggestions anyway.'] });
  register('job-longer', { act: 'chill', ms: 6000, priority: 1, cooldown: 20000, lineMs: 3800, lines: [
    'Okay, this is a long one. I\'m sitting down.', 'Still going. I\'ll stay right here.'] });
  function watchJob(path, promise) {
    if (!LONG_JOBS.test(path)) return;
    if (/bulk_import|library_scan/.test(path)) react('job-start-import');
    const t1 = setTimeout(() => react('job-long'), 5000), t2 = setTimeout(() => react('job-longer'), 25000);
    const done = () => { clearTimeout(t1); clearTimeout(t2); };
    promise.then(done, done);
  }

  /* ══ Phase 7: personality depth ══════════════════════════════════
     A much bigger line bank, running bits that remember across days
     (streaks, the queue rivalry, play counts, poke tally...), and the last
     three poses wired in: drumming, run, flinch. */
  const hr = () => new Date().getHours();
  function addLines(name, lines) {
    const def = REACTIONS[name];
    if (def) def.lines = (def.lines || []).concat(lines);
  }

  /* ── memory for the running bits ── */
  const BITS_KEY = 'iris.mascot.bits';
  const bits = { names: {}, launches: 0, streak: 0, best: 0, lastDay: '', brokenFrom: 0, streakSaid: 0, pokes: 0, lateDays: [], queueHist: [], plays: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(BITS_KEY) || 'null');
    if (saved && typeof saved === 'object') Object.keys(bits).forEach(k => { if (k in saved && typeof saved[k] === typeof bits[k]) bits[k] = saved[k]; });
  } catch (_) { /* fresh */ }
  const saveBits = () => { try { localStorage.setItem(BITS_KEY, JSON.stringify(bits)); } catch (_) { /* fine */ } };
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  {
    const today = dayKey(), y = new Date(); y.setDate(y.getDate() - 1);
    if (bits.lastDay !== today) {
      bits.launches++;
      if (bits.lastDay === dayKey(y)) bits.streak++;
      else { bits.brokenFrom = bits.streak >= 3 ? bits.streak : 0; bits.streak = 1; bits.streakSaid = 0; }
      bits.best = Math.max(bits.best, bits.streak);
      bits.lastDay = today;
      saveBits();
    }
  }

  /* ── more lines for what already exists ── */
  addLines('clip-posted', [
    'Posted. The algorithm is now somebody else\'s problem.', 'Another one out. Try not to check the views for ten minutes.',
    'Posted. That was the easy part. Now you wait.', 'Done. I\'d clap, but I have a policy.',
    () => ctx.session.posted === 1 ? 'First post of the session. The rest are downhill.' : null,
    () => hr() >= 1 && hr() < 5 ? 'Posting at this hour. Bold. Or tired. Probably both.' : null]);
  addLines('clip-all-platforms', [
    'Four platforms. Even X, which nobody enjoys.', 'All four. That counts as a full day\'s work, officially.',
    'Every platform covered. Now pretend you won\'t check the comments.']);
  addLines('clip-ready', ['Ready. That was the easy lie.', 'Marked ready. I\'ll believe it when it\'s posted.', 'Ready is a promise. Posted is a result.']);
  addLines('clip-overdue', ['Overdue clips are just clips waiting for you to feel brave.', 'You scheduled it. Past you is disappointed.']);
  addLines('review-streak', [
    p => `${p.n} reviewed. Whoever said taste is hard never had a queue.`, p => `${p.n} songs. Decision fatigue hasn't gotten you yet.`,
    p => `${p.n} down. That's a real session.`]);
  addLines('queue-empty', ['Zero. I\'m going to sit here and enjoy it.', 'Empty queue. Somebody go make more songs.']);
  addLines('queue-big', [
    p => { const n = p.n || ctx.queue; return n ? `${n} songs waiting. At ten a day that's a plan, not a pile.` : null; },
    p => { const n = p.n || ctx.queue; return n ? `${n}. I did the math. Don't ask me to share it.` : null; },
    'The queue isn\'t going to review itself. I\'ve checked.']);
  addLines('undo', ['Undo. Second thoughts are free.', 'Reversed. A little doubt is healthy.']);
  addLines('song-deleted', ['Gone for good. Moment of silence. Okay, done.', 'Deleted. I hope that wasn\'t the good one.', 'That one is not coming back.']);
  addLines('scan-done', ['Scan complete. The files are exactly where they said they were.', 'Library checked. No surprises. I\'m suspicious.']);
  addLines('import-done', ['Imported. Now it\'s your problem.', 'In the library. Somebody should name these properly.']);
  addLines('release-export', ['Export done. Now it\'s a real thing, not a folder.', 'Packaged. Don\'t open it and tweak it again.']);
  addLines('studio-aligned', ['Aligned. The robot did in a minute what takes you an hour.', 'Lyrics have timestamps. Check them anyway.', 'Auto-aligned. Trust, but scrub through it.']);
  addLines('studio-export', ['Exported. Please don\'t re-export it for one tiny change.', 'Clip rendered. It\'s out of my hands.']);
  addLines('studio-new', ['New project. I respect the optimism.', 'Another Studio project. Bold.']);
  addLines('toast-error', ['That error is very confident for what it\'s telling us.', 'Error. I checked. My hands are clean.', 'Failed. The computer\'s fault. Probably.']);
  addLines('pre-sleep', ['Going quiet. Wake me for a good song.', 'Powering down to save my dignity.']);
  addLines('wake', ['Don\'t sneak up on me.', 'Ah. Right. Work.']);
  addLines('greet-first', [
    () => hr() < 11 ? 'Morning. Try to make one decision before noon.' : null,
    () => hr() >= 17 ? 'Evening shift. Good. Let\'s make it count.' : null,
    'Back again. Good. Let\'s review something.']);
  addLines('late-night', ['Midnight oil is expensive. Sleep is free.', 'Whatever you\'re avoiding will still be there at noon.', 'The 2 a.m. fix is tomorrow\'s bug.']);
  addLines('long-quiet', ['I counted the pixels. All of them.', 'Anyone there? Just me, then.', 'Take your time. I\'m decorative.']);
  addLines('track-loop', [p => `${p.n} times. Either it's perfect or you're procrastinating.`, 'Same song again. I\'m not complaining, I\'m taking notes.']);
  addLines('track-start', [
    p => p.artist === 'Stillwater Pace' ? 'Smooth. Settle in.' : null,
    p => p.artist === 'Protest V' ? 'Alright. Volume is about to matter.' : null]);
  addLines('poke-spam', ['I\'m putting this on your permanent record.', 'Poke me again and I\'ll start charging.', 'Stop. I\'m trying to look dignified.']);
  addLines('pet', ['Don\'t get used to it.', 'I\'ll allow this.', 'Hmph. Okay.']);
  addLines('mood-restless', ['Do something. I\'ll watch. I\'m great at watching.', 'If boredom were a task, I\'d have finished it by now.']);
  addLines('mood-sleepy', ['Low battery. Treat me gently.', 'My eyes are doing that thing again.']);
  addLines('mood-grumpy', ['I\'m fine. This is my fine voice.']);
  addLines('mood-smug', ['I\'m just saying, we\'re doing well. For a duo.']);
  addLines('job-long', ['Still on it. The progress bar is lying.']);
  addLines('job-longer', ['Fine. I\'m getting comfortable.']);
  addLines('peek-edge', ['Wrong window. Never mind.', 'Scouting.']);
  addLines('typing-along', ['Type faster, I\'m bored.', 'Is it lyrics? It\'s always lyrics.']);

  /* ── running bits ── */
  register('bit-streak', { act: 'cheer', ms: 1000, priority: 1, cooldown: 0, lineMs: 4200, lines: [
    p => `${p.n} days in a row. I'm not saying I'm proud.`, p => `Day ${p.n}. Consistency is boring, which is why it works.`,
    p => `${p.n} straight days. The streak has noticed you.`] });
  register('bit-streak-broken', { act: 'huh', ms: 1300, priority: 1, cooldown: 0, lineMs: 4200, lines: [
    p => `The streak ended at ${p.n}. We don't talk about it.`, p => `${p.n} days, and then nothing. It's fine. Start a new one.`] });
  register('bit-queue-down', { act: 'perk', ms: 900, priority: 1, cooldown: 0, lineMs: 4200, lines: [
    p => `Queue's down ${p.n} since last time. The rivalry continues.`, p => `${p.n} fewer in the queue. Round one to you.`] });
  register('bit-queue-up', { act: 'huh', ms: 1300, priority: 1, cooldown: 0, lineMs: 4200, lines: [
    p => `Queue's up ${p.n}. It's winning.`, p => `${p.n} more songs in the queue than last time. It doesn't even try.`] });
  register('bit-top-song', { priority: 1, cooldown: 0, lineMs: 4600, lines: [
    p => `Most played: ${p.title}, ${p.n} times. I'm not judging. I'm counting.`,
    p => `${p.title}. ${p.n} plays. Somebody has a favorite.`] });
  register('bit-play-count', { priority: 0, cooldown: 600000, lineMs: 3800, lines: [
    p => `${p.title}. Play number ${p.n}. I'm keeping a tally.`, p => `${p.n} plays of ${p.title}. I'm not judging. A little.`,
    p => `${p.title} again. That's ${p.n}. Impressive commitment.`] });
  register('bit-poke-milestone', { act: 'giggle', ms: 750, priority: 2, cooldown: 0, lineMs: 4000, lines: [
    p => `That's poke number ${p.n}. I've been keeping a list.`, p => `${p.n} pokes. At this point we're basically friends.`] });
  register('bit-late-week', { act: 'yawn', ms: 2000, priority: 1, cooldown: 0, lineMs: 4400, lines: [
    p => `${p.n} late nights this week. Sleep isn't a character flaw.`, p => `That's ${p.n} nights past 1 a.m. this week. I'm writing it down.`] });
  register('bit-undo-run', { act: 'look', ms: 900, priority: 1, cooldown: 120000, lineMs: 4000, lines: [
    p => `${p.n} undos. Are we reviewing or negotiating?`, p => `${p.n} decisions reversed. Take a breath.`] });

  // hooks that feed the bits
  const lateRun = REACTIONS['late-night'];
  lateRun.run = () => {
    const today = dayKey();
    if (!bits.lateDays.includes(today)) bits.lateDays.push(today);
    bits.lateDays = bits.lateDays.slice(-14);
    saveBits();
  };
  function songTitle() {
    const song = currentSong();
    const text = (song && song.title) || ((document.getElementById('playerTitle') || {}).textContent || '').trim();
    return text && text !== '—' ? text : '';
  }
  // counted per song id (so same-title songs stay separate); falls back to the title if no id is known
  function songKey(title) {
    try { if (typeof playerSongId !== 'undefined' && playerSongId != null) return `id:${playerSongId}`; } catch (_) { /* fall through */ }
    return `t:${title}`;
  }
  const keyTitle = key => bits.names[key] || key.replace(/^(id|t):/, '');
  function topSong() {
    let best = null;
    for (const [key, n] of Object.entries(bits.plays)) if (!best || n > best.n) best = { title: keyTitle(key), n };
    return best;
  }
  if (typeof audioEl !== 'undefined' && audioEl) {
    let counted = false;
    audioEl.addEventListener('play', () => { if (audioEl.currentTime < 2) counted = false; });
    audioEl.addEventListener('ended', () => { counted = false; });
    audioEl.addEventListener('timeupdate', () => {
      if (counted || audioEl.currentTime < 30) return;
      counted = true;
      const title = songTitle();
      if (!title) return;
      const key = songKey(title);
      bits.plays[key] = (bits.plays[key] || 0) + 1;
      bits.names[key] = title;
      const keys = Object.keys(bits.plays);
      if (keys.length > 160) keys.sort((a, b) => bits.plays[b] - bits.plays[a]).slice(120).forEach(k => { delete bits.plays[k]; delete bits.names[k]; });
      saveBits();
      const n = bits.plays[key];
      if (n >= 5 && n % 5 === 0) react('bit-play-count', { title, n });
    });
  }

  // one bit per day, a little after the greeting
  setTimeout(async () => {
    await refreshStats(false);
    if (ctx.queue != null) {
      const today = dayKey();
      if (!bits.queueHist.length || bits.queueHist[bits.queueHist.length - 1].d !== today) {
        bits.queueHist.push({ d: today, q: ctx.queue });
        bits.queueHist = bits.queueHist.slice(-14);
        saveBits();
      }
    }
    if (!dailyOnce('bit')) return;
    const prev = bits.queueHist.length > 1 ? bits.queueHist[bits.queueHist.length - 2].q : null;
    const delta = prev != null && ctx.queue != null ? ctx.queue - prev : 0;
    const top = topSong();
    const lateWeek = bits.lateDays.filter(d => (Date.now() - new Date(d + 'T12:00:00').getTime()) < 7 * 86400000).length;
    if ([3, 7, 14, 30].includes(bits.streak) && bits.streakSaid !== bits.streak) { bits.streakSaid = bits.streak; saveBits(); react('bit-streak', { n: bits.streak }); }
    else if (bits.brokenFrom) { const n = bits.brokenFrom; bits.brokenFrom = 0; saveBits(); react('bit-streak-broken', { n }); }
    else if (delta <= -3) react('bit-queue-down', { n: -delta });
    else if (delta >= 3) react('bit-queue-up', { n: delta });
    else if (top && top.n >= 6) react('bit-top-song', top);
    else if (lateWeek >= 3) react('bit-late-week', { n: lateWeek });
  }, 15000);

  // pokes and undos
  function countPoke() {
    bits.pokes++; saveBits();
    if ([50, 100, 250, 500, 1000].includes(bits.pokes)) react('bit-poke-milestone', { n: bits.pokes });
  }
  ctx.session.undos = 0;

  /* ── poses that had art but no trigger ── */
  ACT_UPGRADES['music-drop'] = 'drumming';
  register('loud-jolt', { act: 'startled', ms: 900, pose: 'flinch', priority: 1, cooldown: 30000, chance: 0.6, lineMs: 2800, lines: [
    'Warn me before the loud part.', 'Ow. My ears. Technically I have none.', 'Okay, that was a lot.'] });
  let joltAt = 0;
  const sectionTickBase = sectionTick;
  sectionTick = function (raw, now) {
    if (secLong < 0.04 && raw > 0.55 && now - trackStart > 1200 && now - joltAt > 30000) { joltAt = now; react('loud-jolt'); }
    sectionTickBase(raw, now);
  };
  const drumLoader = setInterval(() => {   // rock gets a drum solo once the frame has loaded
    if (poseImgs.drumming) { ROUTINES.rock.seq = ['horns', 'drumming', 'horns', 'lunge']; clearInterval(drumLoader); }
  }, 800);
  setTimeout(() => clearInterval(drumLoader), 20000);

  // coming back after a while away: he runs in from the edge
  register('welcome-back', { priority: 2, cooldown: 60000, lineMs: 3600, lines: [
    'Oh. You\'re alive.', 'Where did you go? Don\'t answer.', 'I held down the fort. Barely.',
    p => p.min >= 20 ? `${Math.round(p.min)} minutes gone. I counted.` : null] });
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!hiddenAt) return;
    const min = (Date.now() - hiddenAt) / 60000; hiddenAt = 0;
    lastActivity = Date.now();
    if (min < 8 || settings.energy === 'off' || reduced || playing() || drag || meltdown) return;
    if (asleep()) wake();
    if (poseImgs.run) runIn();
    react('welcome-back', { min });
  });
  function runIn() {
    const home = defaultPos();
    el.style.transition = 'none';
    pos = { x: home.x, y: home.y }; walkX = 0;
    el.style.top = `${home.y}px`;
    el.style.left = `${window.innerWidth + 20}px`;
    void el.offsetWidth;
    act('run', 1300, { pose: 'run', flip: true });
    el.style.transition = 'left 1150ms cubic-bezier(.2,.7,.3,1)';
    el.style.left = `${home.x}px`;
    setTimeout(() => { el.style.transition = ''; }, 1250);
  }

  /* ══ Phase 8: don't interrupt, and mark the days that matter ══════
     - quiet mode: in Studio or the Clip Calendar he stays out of the way
     - release day, the day before, and an empty runway
     (play counts are now keyed by song id, see Phase 7) */
  const focusPanel = () => document.getElementById('studioPanel') || document.getElementById('clipsPanel');
  const FOCUS_OK = /^(studio-|clip-|job-|toast-error|pet$|poke|wake$|loud-jolt|release-)/;
  const focusMode = () => Boolean(focusPanel());

  const releaseState = { today: [], tomorrow: [], runway: null };
  register('release-today', { act: 'hype', ms: 1000, priority: 2, cooldown: 0, fx: 'note', lineMs: 4600, lines: [
    p => p.n === 1 && p.title ? `${p.title} comes out today. Act normal.` : null,
    p => p.n > 1 ? `${p.n} drops today. No pressure. Some pressure.` : null,
    'Release day. Act normal.', 'Today\'s the day. Don\'t touch anything.'] });
  register('release-tomorrow', { act: 'perk', ms: 900, priority: 1, cooldown: 0, lineMs: 4600, lines: [
    p => p.n === 1 && p.title ? `${p.title} drops tomorrow. Last chance to tweak it, and I'm begging you not to.` : null,
    'Tomorrow is release day. I\'m calm. Everything is fine.',
    p => p.n > 1 ? `${p.n} releases tomorrow. Hydrate.` : null] });
  register('release-runway', { act: 'huh', ms: 1300, priority: 1, cooldown: 0, lineMs: 4600, lines: [
    'Nothing is scheduled for next Friday. The calendar is a blank page.', 'The runway is empty. Future you has no plans.',
    'No releases lined up. I can wait. I\'m very patient.'] });
  MOOD_EFFECTS['release-today'] = { energy: 10, boredom: -10, affection: 2 };
  MOOD_EFFECTS['release-tomorrow'] = { energy: 4 };
  ACT_UPGRADES['release-today'] = 'thumbsup';
  setTimeout(async () => {
    try {
      const board = await (await nativeFetch('/api/releases/board')).json();
      const t = new Date(), tomorrow = new Date(); tomorrow.setDate(t.getDate() + 1);
      const todayKey = dayKey(t), tomorrowKey = dayKey(tomorrow);
      const songs = board.songs || [];
      releaseState.today = songs.filter(s => s.release_date === todayKey);
      releaseState.tomorrow = songs.filter(s => s.release_date === tomorrowKey);
      releaseState.runway = board.runway ? board.runway.fridays : null;
      if (releaseState.today.length && dailyOnce('release-today')) {
        react('release-today', { n: releaseState.today.length, title: releaseState.today[0].title });
      } else if (releaseState.tomorrow.length && dailyOnce('release-tomorrow')) {
        react('release-tomorrow', { n: releaseState.tomorrow.length, title: releaseState.tomorrow[0].title });
      } else if (releaseState.runway === 0 && (board.counts || {}).scheduled === 0 && hr() >= 8 && dailyOnce('release-runway')) {
        react('release-runway');
      }
    } catch (_) { /* release data is optional */ }
  }, 10000);

  /* ══ Phase 9: throw him ══════════════════════════════════════════
     Let go while moving and he keeps going: gravity, wall and floor bounces,
     sliding friction. How far he flies depends on how fast you were moving
     when you let go. The player bar counts as a ledge he can land on. */
  let flight = null, throwTimes = [], lastThumpAt = 0;
  const THROW_MIN_SPEED = 380, THROW_MAX_SPEED = 3600;
  register('thrown', { priority: 1, cooldown: 6000, chance: 0.45, lineMs: 2400, lines: [
    'I did not consent to this physics.', 'Oh come on.', 'Wheee. Never mind.', 'Put me down. Or throw me. Whatever.'] });
  register('thrown-hard', { priority: 1, cooldown: 7000, chance: 0.6, lineMs: 2200, lines: [
    'Ow.', 'I\'m fine. I\'m fine.', 'Hard floor. Noted.', 'That\'s going on your record.'] });
  register('thrown-spam', { priority: 2, cooldown: 30000, lineMs: 3000, lines: [
    'Okay, I\'m not a ball.', 'Three more and I start charging.', 'I\'m a mascot, not a stress toy.'] });
  MOOD_EFFECTS['thrown'] = { boredom: -6, energy: 1, affection: -0.4 };

  function throwVelocity(samples) {
    if (!samples || samples.length < 2) return null;
    const last = samples[samples.length - 1];
    let first = samples[0];
    for (const s of samples) { if (last.t - s.t <= 110) { first = s; break; } }
    const dt = (last.t - first.t) / 1000;
    if (dt < 0.02) return null;
    let vx = (last.x - first.x) / dt, vy = (last.y - first.y) / dt;
    const speed = Math.hypot(vx, vy);
    if (speed < THROW_MIN_SPEED) return null;
    if (speed > THROW_MAX_SPEED) { vx *= THROW_MAX_SPEED / speed; vy *= THROW_MAX_SPEED / speed; }
    return { vx, vy };
  }
  function floorY() {
    const { h } = size();
    let floor = window.innerHeight - h - 4;
    const bar = document.getElementById('playerBar');
    if (bar) {
      const r = bar.getBoundingClientRect(), cs = getComputedStyle(bar);
      const ledge = r.top - h + 8;
      if (r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && r.top > 0 && r.top < window.innerHeight && pos.y <= ledge + 2) floor = Math.min(floor, ledge);
    }
    return floor;
  }
  function startFlight(vx, vy) {
    stopFlight();
    clearTimeout(actTimer); el.removeAttribute('data-act'); actName = ''; clearPoseTimers();
    returnAt = 0; walkX = 0; el.style.transition = '';
    const now = Date.now();
    throwTimes = throwTimes.filter(t => now - t < 60000); throwTimes.push(now);
    flight = { x: pos.x, y: pos.y, vx, vy, last: performance.now(), rot: 0, spin: clamp(vx / 5, -600, 600), onFloor: false, pose: '', born: now };
    el.classList.remove('is-held'); el.classList.add('is-thrown');
    el.style.transformOrigin = '50% 100%';
    setFlightPose('air');
    if (throwTimes.length >= 5) react('thrown-spam'); else react('thrown', { speed: Math.hypot(vx, vy) });
    flight.raf = requestAnimationFrame(stepFlight);
  }
  function setFlightPose(kind) {
    if (!flight || flight.pose === kind) return;
    flight.pose = kind;
    setPose(kind === 'air' ? (poseImgs.held ? 'held' : 'kick') : 'crouch', false, kind === 'air');
  }
  function thump(vy) {
    if (vy < 420) return;
    el.animate([{ scale: '1.1 0.88' }, { scale: '1 1' }], { duration: 220, easing: 'ease-out' });
    if (vy > 700 && Date.now() - lastThumpAt > 2500) { lastThumpAt = Date.now(); react('thrown-hard'); }
  }
  function stepFlight(stamp) {
    const f = flight;
    if (!f) return;
    const { w } = size();
    const dt = Math.min(0.034, Math.max(0.001, (stamp - f.last) / 1000)); f.last = stamp;
    const left = 4, right = window.innerWidth - w - 4, top = 4, floor = floorY();
    f.vy += 2400 * dt;
    f.vx -= f.vx * Math.min(1, (f.onFloor ? 5.5 : 0.1) * dt);
    f.x += f.vx * dt; f.y += f.vy * dt;
    if (f.x < left) { f.x = left; f.vx = Math.abs(f.vx) * 0.6; f.spin = -f.spin * 0.6; thump(Math.abs(f.vx) * 0.8); }
    else if (f.x > right) { f.x = right; f.vx = -Math.abs(f.vx) * 0.6; f.spin = -f.spin * 0.6; thump(Math.abs(f.vx) * 0.8); }
    if (f.y < top) { f.y = top; f.vy = Math.abs(f.vy) * 0.5; }
    if (f.y >= floor) {
      f.y = floor;
      if (f.vy > 160) { thump(f.vy); f.vy = -f.vy * 0.55; f.vx *= 0.85; f.spin = f.vx / 6; f.onFloor = false; }
      else { f.vy = 0; f.onFloor = true; }
    } else f.onFloor = false;
    if (f.onFloor) {
      f.spin *= Math.max(0, 1 - 7 * dt);
      f.rot += (Math.round(f.rot / 360) * 360 - f.rot) * Math.min(1, dt * 12);
    } else f.rot += f.spin * dt;
    setFlightPose(f.onFloor && Math.abs(f.vx) > 30 ? 'slide' : 'air');
    pos = { x: f.x, y: f.y };
    el.style.left = `${f.x}px`; el.style.top = `${f.y}px`;
    el.style.rotate = `${f.rot.toFixed(1)}deg`;
    if ((f.onFloor && Math.abs(f.vx) < 18) || Date.now() - f.born > 7000) { finishFlight(); return; }
    f.raf = requestAnimationFrame(stepFlight);
  }
  function stopFlight() {
    if (!flight) return;
    cancelAnimationFrame(flight.raf);
    flight = null;
    el.classList.remove('is-thrown');
    el.style.rotate = ''; el.style.transformOrigin = '';
  }
  function finishFlight() {
    stopFlight();
    setPose(null);
    returnAt = Date.now() + RETURN_HOME_MS;
    if (throwTimes.length >= 3) { act('dizzy', 2200); say('@_@', 1600); } else act('land', 500);
  }

  /* ── demo: plays every registered reaction, then every raw move ── */
  const DEMO_ACTS = ['hop', 'nod', 'stretch', 'tech', 'flare', 'glitch', 'tap', 'chill', 'showoff', 'spin', 'squish',
    'giggle', 'hype', 'startled', 'cheer', 'huh', 'perk', 'look', 'yawn', 'backflip', 'dizzy', 'land',
    'wave', 'thumbsup', 'shrug', 'facepalm', 'sit', 'flinch', 'typing', 'reading', 'drumming', 'carrybox'];
  function demo(stepMs = 1700) {
    if (demoing || settings.energy === 'off') return false;
    if (asleep()) wake();
    demoing = true;
    const steps = [
      ...Object.keys(REACTIONS).map(name => () => {
        delete reactState[name];
        react(name, { demo: true, n: 3, text: name });
        if (!(REACTIONS[name].lines || []).length) say(name, stepMs - 200);
      }),
      ...DEMO_ACTS.map(name => () => { act(name, Math.min(1200, stepMs - 100), { force: true }); say(name, stepMs - 200); }),
    ];
    let i = 0;
    const next = () => {
      if (i >= steps.length || settings.energy === 'off') { demoing = false; return; }
      steps[i++]();
      demoTimer = setTimeout(next, stepMs);
    };
    next();
    return true;
  }

  /* ── settings API + menu (right-click him, or Ctrl+Alt+M) ── */
  function setSettings(patch = {}) {
    if (ENERGY_LEVELS.includes(patch.energy)) settings.energy = patch.energy;
    if (typeof patch.voice === 'boolean') settings.voice = patch.voice;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) { /* fine */ }
    applySettings();
    return { ...settings };
  }
  const menu = document.createElement('div');
  menu.className = 'm-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Mascot settings');
  menu.innerHTML = `
    <div class="mm-title">Mascot</div>
    <div class="mm-row" role="group" aria-label="Energy">
      ${ENERGY_LEVELS.map(level => `<button type="button" data-energy="${level}">${level[0].toUpperCase()}${level.slice(1)}</button>`).join('')}
    </div>
    <label class="mm-check"><input type="checkbox" data-voice /> Speech bubbles</label>
    <div class="mm-mood" data-mood></div>
    <button type="button" class="mm-demo" data-demo>Play every reaction</button>
    <button type="button" data-reset>Reset his memory</button>
    <div class="mm-hint">Right-click him or press Ctrl+Alt+M</div>`;
  document.body.appendChild(menu);
  function refreshMenu() {
    menu.querySelectorAll('[data-energy]').forEach(btn => {
      const on = btn.dataset.energy === settings.energy;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    menu.querySelector('[data-voice]').checked = settings.voice;
    menu.querySelector('[data-mood]').textContent = `Mood: ${moodName()}  ·  affection ${Math.round(mood.affection)}`;
  }
  function resetMemory() {
    Object.assign(mood, { energy: 60, boredom: 25, affection: 40, at: Date.now(), meltdowns: 0, meltDay: '' });
    Object.assign(ctx.session, { reviewed: 0, posted: 0, loops: 0 });
    try {
      localStorage.removeItem(MOOD_KEY); localStorage.removeItem('iris.mascot.lastSeen');
      Object.keys(localStorage).filter(k => k.startsWith('iris.mascot.day.')).forEach(k => localStorage.removeItem(k));
    } catch (_) { /* fine */ }
    moodDirty = true; saveMood();
  }
  function applySettings() {
    el.hidden = settings.energy === 'off';
    el.dataset.energy = settings.energy;
    if (settings.energy !== 'off') nextIdleAt = Date.now() + 3000;
    refreshMenu();
  }
  function closeMenu() {
    const hadFocus = menu.contains(document.activeElement);
    menu.hidden = true;
    if (hadFocus) el.focus({ preventScroll: true });
  }
  function openMenu() {
    refreshMenu();
    menu.hidden = false;
    const mw = menu.offsetWidth || 224, mh = menu.offsetHeight || 190;
    let x = window.innerWidth - mw - 16, y = window.innerHeight - mh - 16;
    if (!el.hidden) {
      const r = el.getBoundingClientRect();
      x = r.right + 8 + mw > window.innerWidth - 8 ? r.left - mw - 8 : r.right + 8;
      y = r.top;
    }
    menu.style.left = `${clamp(x, 8, window.innerWidth - mw - 8)}px`;
    menu.style.top = `${clamp(y, 8, window.innerHeight - mh - 8)}px`;
    (menu.querySelector('[data-energy].on') || menu.querySelector('button'))?.focus();
  }
  menu.addEventListener('click', event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.dataset.energy) setSettings({ energy: btn.dataset.energy });
    else if (btn.dataset.demo !== undefined) { closeMenu(); demo(); }
    else if (btn.dataset.reset !== undefined) { resetMemory(); refreshMenu(); say('Who are you again?', 2200); }
  });
  menu.querySelector('[data-voice]').addEventListener('change', event => setSettings({ voice: event.target.checked }));
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !menu.contains(event.target)) closeMenu();
  }, true);
  el.addEventListener('contextmenu', event => { event.preventDefault(); menu.hidden ? openMenu() : closeMenu(); });
  window.addEventListener('keydown', event => {
    if (event.ctrlKey && event.altKey && event.code === 'KeyM') {
      event.preventDefault(); event.stopImmediatePropagation();
      menu.hidden ? openMenu() : closeMenu();
    } else if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault(); event.stopImmediatePropagation(); closeMenu();
    }
  }, true);

  /* ══ Phase 10: he pokes at the page (never changes it) ═══════════
     - everything he does lives in a fixed overlay (#mascotFx); app elements are
       only measured, never touched, clicked, focused or re-classed
     - whitelisted targets only, Normal/Hype energy, idle, not in Studio / Clip
       Calendar, not while typing, playing music, or with a dialog open
     - effects: ring glow, knock-knock double pulse, sparkles, a tiny sticker */
  const TOUCH_TARGETS = [
    '#songList .i-lib-row', '.i-rv-card', '#libraryModeBtn', '#reviewQueueBtn',
    '#libraryHealthBtn', '#playerBar', '.workspace-btn', '#cnt-all',
  ];
  const fxLayer = (() => {
    let layer = document.getElementById('mascotFx');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'mascotFx';
      layer.setAttribute('aria-hidden', 'true');
      document.body.appendChild(layer);
    }
    return layer;
  })();
  const typingNow = () => {
    const a = document.activeElement;
    return Boolean(a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable));
  };
  const canTouch = () => !(settings.energy === 'off' || settings.energy === 'chill' || reduced || document.hidden
    || focusMode() || asleep() || drag || flight || meltdown || demoing || playing() || typingNow()
    || document.querySelector('dialog[open], [role="dialog"]:not([hidden])'));
  const touchRect = node => {
    if (!node || !node.isConnected) return null;
    const r = node.getBoundingClientRect();
    if (r.width < 24 || r.height < 14 || r.bottom < 40 || r.top > window.innerHeight - 40
        || r.right < 0 || r.left > window.innerWidth) return null;
    return r;
  };
  function fxAdd(cls, rect, node, ms, text) {
    const d = document.createElement('div');
    d.className = cls;
    d.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;border-radius:${getComputedStyle(node).borderRadius}`;
    if (text) d.textContent = text;
    fxLayer.appendChild(d);
    setTimeout(() => d.remove(), ms);
    return d;
  }
  function touchEffect(node, kind) {
    const r = touchRect(node);
    if (!r) return;
    if (kind === 'knock') { fxAdd('m-fx-ring knock', r, node, 1500); return; }
    if (kind === 'sparkle') {
      fxAdd('m-fx-ring', r, node, 1400);
      for (let i = 0; i < 6; i++) {
        const s = fxAdd('m-fx-spark', { left: r.left + Math.random() * r.width, top: r.top + Math.random() * r.height, width: 0, height: 0 }, node, 1700, pick(['✦', '✧', '·']));
        s.style.animationDelay = `${i * 90}ms`;
      }
      return;
    }
    if (kind === 'sticker') {
      fxAdd('m-fx-ring', r, node, 1400);
      const s = fxAdd('m-fx-sticker', { left: r.right - 14, top: r.top - 10, width: 0, height: 0 }, node, 3200, pick(['★', '♪', '☠', '✓', '?']));
      s.style.setProperty('--rot', `${rand(-18, 18)}deg`);
      return;
    }
    fxAdd('m-fx-ring', r, node, 1400);
  }
  register('page-touch', { act: 'giggle', ms: 750, priority: 0, cooldown: 0, lineMs: 2600, lines: [
    'Nothing broke. You\'re welcome.', 'Just looking. Touching, technically.', 'This one. Don\'t ask.',
    'Inspected. Approved.', 'I do what I want.', 'Quality control.', 'Hm. Fine.', 'Noted.',
  ] });
  let touchBusy = false, lastTouchAt = 0;
  function pageTouch() {
    const now = Date.now();
    if (touchBusy || now - lastTouchAt < 40000 || !canTouch()) return false;
    const pool = [];
    for (const sel of TOUCH_TARGETS) document.querySelectorAll(sel).forEach(n => { if (touchRect(n)) pool.push(n); });
    if (!pool.length) return false;
    const node = pick(pool);
    const r = touchRect(node);
    if (!r) return false;
    touchBusy = true; lastTouchAt = now;
    const { w } = size();
    const offset = clamp(r.left + r.width / 2 - w / 2, 4, window.innerWidth - w - 4) - pos.x;
    const wait = Math.round(Math.abs(pos.x + offset - (pos.x + walkX)) / 80 * 1000);
    const moved = walkTo(offset);
    setTimeout(() => {
      touchBusy = false;
      if (!canTouch()) return;
      touchEffect(node, pick(['glow', 'glow', 'knock', 'sparkle', 'sticker']));
      react('page-touch');
    }, Math.min(5000, Math.max(300, moved ? wait + 250 : 300)));
    return true;
  }
  // when you hover something he cares about for a moment, he glances at it
  let hoverTimer = 0, lastGlanceAt = 0;
  document.addEventListener('mouseover', event => {
    clearTimeout(hoverTimer);
    if (!event.target.closest || !event.target.closest('#playerTitle, .i-rv-card, .i-lib-row')) return;
    hoverTimer = setTimeout(() => {
      if (Date.now() - lastGlanceAt < 30000 || Math.random() > 0.3 || !canTouch() || actName) return;
      lastGlanceAt = Date.now();
      act('look', 1600);
    }, 1800);
  }, true);

  // small handle for other scripts (and testing): IrisMascot.act('cheer', 1000)
  window.IrisMascot = {
    act, say, walkTo, roam, walkHome, setPose, meltdown: startMeltdown,
    react, register, demo, settings: setSettings, peek: peekEdge, touch: pageTouch,
    mood: () => ({ ...mood, name: moodName() }),
    music: () => ({ bpm: currentBpm(), tier: tempoTier(), dance: el.dataset.dance || '', artist: (currentSong() || {}).assigned_artist || '' }),
    reactions: () => Object.keys(REACTIONS),
  };

  restore();
  setFace(1);
  el.style.setProperty('--bl', `${beatLen}s`);
  applySettings();
  showMood();
  requestAnimationFrame(tick);
})();
