const _EXPLICIT_WORDS_JS = [
  // f-word family
  'fuck','fuckin','fucking','fucker','fucked',
  'motherfuck','motherfucker','motherfucking','f**k',
  // s-word
  'shit','shittin','shitting','bullshit',
  // b-word
  'bitch','bitches','bitchin',
  // n-word
  'nigga','niggas','nigger','niggers',
  // sexual / body
  'asshole','assholes',
  'pussy','pussies',
  'dick','dicks',
  'cock','cocks',
  'cunt','cunts',
  'whore','whores',
  'slut','sluts',
  'cum','jizz',
  'tits','titties',
  'horny',
  'hoe','hoes',
];
const _EXPLICIT_RE_JS = new RegExp(
  '\\b(' + _EXPLICIT_WORDS_JS.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b',
  'gi'
);

function highlightExplicit(text) {
  const escaped = text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  return escaped.replace(_EXPLICIT_RE_JS, '<span class="lm-explicit">$1</span>');
}

// Defensive net: a past import bug glued "Cover Art URL:" + a raw Suno API
// JSON dump onto the end of some lyrics fields (fixed at the source in
// sync_song_metadata.py and cleaned up in the DB, but this guards the UI
// in case any stale export ever reintroduces it). Never legitimate lyric
// content, so it's stripped in both the original and DistroKids views.
const DK_CONTAMINATION_RE = /\n(?:Cover Art URL:|--- Raw API Response)[\s\S]*$/i;
function stripKnownContamination(text) {
  if (!text) return text;
  return text.replace(DK_CONTAMINATION_RE, '').trimEnd();
}

/* ─────────────────────────────────────────────────────
   DistroKids lyric formatting
   Rules (per DistroKids lyric input):
     - no vocalist name
     - no extra text (intro/chorus/social links/etc)
     - repeated sections written out in full (not "Chorus 2x")
     - each line starts with a capital letter
     - no punctuation at end of a line
     - no blank lines except between verses/chorus
     - explicit words left uncensored
───────────────────────────────────────────────────── */
// Bare (non-bracketed) section labels to strip. Deliberately excludes
// single ambiguous words like "drop"/"build"/"break"/"end"/"solo" that could
// plausibly be real one-word lyric/ad-lib lines when they appear unbracketed —
// those are still stripped when bracketed, since bracket-wrapped lines are
// dropped unconditionally regardless of their content.
const DK_SECTION_WORD_RE =
  '(?:instrumental intro|instrumental break|cold open chorus|final chorus|final hook|' +
  'guitar solo|drum break|pre[- ]?chorus\\s*\\d*|post[- ]?chorus\\s*\\d*|pre[- ]?hook\\s*\\d*|' +
  'breakdown|intro|verse\\s*\\d*|chorus\\s*\\d*|hook\\s*\\d*|bridge\\s*\\d*|' +
  'outro|refrain|instrumental)';
// "Hook (reprise)", "Outro (fade)" count as labels too.
const DK_SECTION_LINE_RE = new RegExp(`^${DK_SECTION_WORD_RE}\\s*(?:\\([^)]*\\))?\\s*:?$`, 'i');
const DK_SECTION_REPEAT_RE = new RegExp(`^${DK_SECTION_WORD_RE}\\s*[x×]?\\s*\\d+\\s*[x×]?\\s*:?$`, 'i');

const DK_DIRECTION_WORDS_RE = new RegExp(
  '\\b(spoken|whispered?|whisper|rapped|rap|sung|belt(?:ed)?|shout(?:ed)?|chant(?:ed|ing)?|' +
  'hummed|vocal|vocals|voice|delivery|synths?|bassline|sub|percussion|drums?|guitars?|piano|' +
  'strings?|horns?|808|drone|instruments?|bass|snare|kick|claps?|clapping|rhythm|reverb|delay|' +
  'pad|pads|riff|tempo|bpm|key|build(?:s|ing)?|drop|fade(?:s|d|ing)?|solo|break|acoustic|' +
  'electric|distorted|staccato|legato|harmony|harmonies|echo(?:es|ed)?|male|female|crowd|group|' +
  'beat\\s+(?:cuts?|change[sd]?|drops?|switch(?:es)?|stops?|returns?|kicks?\\s+in|out))\\b',
  'i'
);

// Bare production cues that sometimes land in lyrics without brackets.
const DK_BARE_CUE_RE = /^(?:beat\s+(?:cuts?|change[sd]?|switch(?:es)?|drops?|stops?)(?:\s+out)?|instrumental(?:\s+break)?)$/i;
// "(backing: came back on)" -> the sung part, minus the label
const DK_VOCAL_LABEL_RE = /^(?:backing(?:\s+vocals?)?|bgv?s?|ad-?libs?|choir|harmony|echo)\s*:\s*(.+)$/i;
// "(instrumental: heavy reese growls, ...)" -> production note, any length
const DK_LABELLED_CUE_RE = /^(?:instrumental|beat|break|drop|interlude|sfx|fx|production|music|sound)\b[^:]{0,30}:/i;

function dkLineIsDirectionOnly(content) {
  const words = content.trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 8 && DK_DIRECTION_WORDS_RE.test(content);
}

function toDistroKidsLyrics(raw) {
  if (!raw) return '';
  // A [direction] that starts a line is dropped even when it wraps across lines
  // (some Suno exports split long [Arc 4: ...] tags over several lines).
  const unwrapped = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/(^|\n)[ \t]*\[[^\[\]\n]*\n[^\[\]]*\][ \t]*\n?/g, '$1');
  const rawLines = unwrapped.split('\n');
  const out = [];

  for (const rawLine of rawLines) {
    let t = rawLine.trim();
    if (!t) { out.push(''); continue; }

    // Markdown leftovers: a line wrapped in single asterisks is a stage
    // direction (*trumpet swells*); otherwise **bold**/*emphasis* keep the words.
    if (/^\*(?!\*)[^*]+\*$/.test(t)) continue;
    if (t.includes('*')) { t = t.replace(/\*+/g, '').replace(/\s{2,}/g, ' ').trim(); if (!t) continue; }
    // {whisper}-style cues, same as brackets
    if (t.includes('{')) { t = t.replace(/\{[^}]*\}/g, ' ').replace(/\s{2,}/g, ' ').trim(); if (!t) continue; }
    // Dividers and stray symbols (────, ---, a lone ")") are never lyrics
    if (!/[\p{L}\p{N}]/u.test(t)) continue;

    // Whole-line bracket: section/style/performance labels -> drop.
    // If text trails the bracket on the same line, keep that trailing text.
    // Square brackets are never sung, so every [tag] on a line goes, wherever it sits.
    if (t.includes('[')) {
      t = t.replace(/\[[^\]]*\]/g, ' ').replace(/\s{2,}/g, ' ').trim();
      if (!t) continue;
    }

    // Whole-line parenthetical: distinguish production directions ("(guitar solo)")
    // from actually-sung ad-libs/backing vocals ("(aye)", "(oh oh)") which stay as lyrics.
    const parenMatch = t.match(/^\(([^)]*)\)$/);
    if (parenMatch) {
      let inner = parenMatch[1].trim();
      const labelled = inner.match(DK_VOCAL_LABEL_RE);
      if (labelled) inner = labelled[1].trim();
      else if (!inner || DK_LABELLED_CUE_RE.test(inner) || dkLineIsDirectionOnly(inner)) continue;
      t = inner;
    }

    // A delivery cue leading a sung line: "(whisper) keep your hands clean"
    const leadCue = t.match(/^\(([^)]*)\)\s+(\S.*)$/);
    if (leadCue && dkLineIsDirectionOnly(leadCue[1])) t = leadCue[2].trim();

    if (DK_BARE_CUE_RE.test(t.replace(/[:.]\s*$/, ''))) continue;

    // A quoted spoken line keeps its words, not the quote marks
    // (only when the whole line is one quote, so "a?" "b?" dialogue stays intact)
    const quoted = t.match(/^["“]([^"“”]+)["”]$/);
    if (quoted) t = quoted[1].trim();

    // Close an ad-lib paren that a line break cut off: "that (that, that"
    const opens = (t.match(/\(/g) || []).length, closes = (t.match(/\)/g) || []).length;
    if (opens > closes) t += ')'.repeat(opens - closes);

    // Standalone section labels not wrapped in brackets (e.g. "Chorus:", "Verse 2")
    const bare = t.replace(/[:.]\s*$/, '');
    if (DK_SECTION_LINE_RE.test(bare) || DK_SECTION_REPEAT_RE.test(bare)) continue;

    out.push(t);
  }

  // Collapse consecutive blank lines to a single blank line; trim outer blanks
  const collapsed = [];
  let lastBlank = false;
  for (const l of out) {
    const blank = !l.trim();
    if (blank && lastBlank) continue;
    collapsed.push(l);
    lastBlank = blank;
  }
  while (collapsed.length && !collapsed[0].trim()) collapsed.shift();
  while (collapsed.length && !collapsed[collapsed.length - 1].trim()) collapsed.pop();

  // Capitalize first letter of each line, strip trailing punctuation
  return collapsed
    .map((l) => {
      if (!l.trim()) return '';
      let s = l.trim().replace(/[.,!?;:…\-–—]+$/, '').trimEnd();
      return s.charAt(0).toUpperCase() + s.slice(1);
    })
    .join('\n');
}

function copyReleaseInfo(id, event) {
  const song = [...(R.baseSongs || []), ...(R.songs || [])].find(item => item.id === id);
  if (!song) return;
  copyToClipboard(formatSongInfo(song), event);
}

function formatUploadInfo(song) {
  const artist = { 'Stillwater Pace': 'SP', 'Protest V': 'PV', 'Amias Voss': 'AV', 'Neutral': 'N' }[song.assigned_artist] || song.assigned_artist || 'Unassigned';
  return `${artist}\n\n${(song.title || '').trim()}\n\n${distroKidLyrics(song.lyrics).trim()}`;
}

// Individual fields and the compact release upload summary.
function copySongField(id, field, event) {
  const song = [...(R.baseSongs || []), ...(R.songs || []), ...(Q.songs || []), ...(S.songs || [])].find(item => item.id === id) || (SONG_SHEET.song?.id === id ? SONG_SHEET.song : null);
  if (!song) return;
  const text = field === 'title' ? (song.title || '').trim()
    : field === 'uploadInfo' ? formatUploadInfo(song)
    : field === 'style' ? cleanStyle(song.style_description)
    : distroKidLyrics(song.lyrics);
  if (!text) { showAppToast(`No ${field} saved for this song`); return; }
  copyToClipboard(text, event);
  const button = event?.currentTarget;
  if (button && button.classList) {
    button.classList.add('copied');
    const label = button.querySelector('.lbl');
    const before = label ? label.textContent : '';
    if (label) label.textContent = 'Copied';
    setTimeout(() => { button.classList.remove('copied'); if (label) label.textContent = before; }, 1400);
  }
}

function copyDistroKidLyrics(id, event) {
  const song = [...(R.baseSongs || []), ...(R.songs || [])].find(item => item.id === id);
  if (!song || !song.lyrics) return;
  copyToClipboard(toDistroKidsLyrics(stripKnownContamination(song.lyrics)), event);
}
