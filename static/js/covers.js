/* ─────────────────────────────────────────────────
   Song artwork: every song gets generated art seeded from its title
   and artist, with a play button on top. (Cover uploads were removed.)
───────────────────────────────────────────────── */

// Songs without real art get an abstract image seeded from title + artist:
// always the same for the same song, in that artist's color family.
const COVER_PALETTES = {
  'Stillwater Pace': ['#22D3EE', '#3B82F6', '#7C5CFF'],
  'Protest V': ['#FF3D9A', '#FF7A1A', '#E11D48'],
  'Amias Voss': ['#B48CFF', '#FF3D9A', '#22D3EE'],
  'Neutral': ['#F0B446', '#FF7A1A', '#7C5CFF'],
  'Unassigned': ['#8A8798', '#5B5870', '#7C5CFF'],
};
const COVER_SPARKS = ['#FF7A1A', '#FF3D9A', '#7C5CFF', '#22D3EE', '#F0B446'];
const ARTIST_DOTS = { 'Stillwater Pace': '#38BDF8', 'Protest V': '#FF4D8D', 'Amias Voss': '#B48CFF', 'Neutral': '#F0B446', 'Unassigned': '#8A8798' };

function artistDot(artist) { return ARTIST_DOTS[artist] || ARTIST_DOTS.Unassigned; }

function coverSeed(text) {
  let h = 7;
  for (const ch of String(text || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

function generatedCoverBackground(song) {
  const p = COVER_PALETTES[song?.assigned_artist] || COVER_PALETTES.Unassigned;
  const h = coverSeed(song?.title);
  const a = p[h % 3], b = p[(h >>> 3) % 3], c = COVER_SPARKS[(h >>> 6) % 5];
  const x = 18 + (h % 64), y = 14 + ((h >>> 4) % 70), ang = (h >>> 9) % 360;
  return `radial-gradient(circle at ${x}% ${y}%, ${a} 0%, transparent 52%), `
    + `radial-gradient(circle at ${100 - x}% ${100 - y}%, ${c} 0%, transparent 46%), `
    + `conic-gradient(from ${ang}deg at 58% 42%, #0B0A14, ${b}, #0B0A14 52%, ${a}, #0B0A14)`;
}

function coverGlowColor(song) {
  return artistDot(song?.assigned_artist) + '40';
}

function coverStaticMarkup(song, size = 'small', playable = false) {
  if (playable) return coverPlayMarkup(song, size);
  return `<span class="cover-thumb cover-${size}" aria-hidden="true" style="--cover-glow:${coverGlowColor(song)}"><span class="cover-gen" style="background:${generatedCoverBackground(song)}"></span></span>`;
}

function coverThumbMarkup(song, size = 'row') {
  return `<span class="cover-control">${coverPlayMarkup(song,size)}</span>`;
}
function coverPlayMarkup(song, size) {
  const missing = song.audio_file_present === 0 && !String(song.audio_file_path || '').toLowerCase().includes('copyright music');
  return `<button type="button" class="cover-thumb cover-${size}" title="${missing ? 'No audio available' : 'Play / pause song'}" aria-label="Play artwork: ${esc(song.title)}" ${missing ? 'disabled' : ''}
      data-id="${song.id}" data-title="${esc(song.title)}" data-artist="${esc(song.assigned_artist || 'Unassigned')}"
      style="--cover-glow:${coverGlowColor(song)}" onclick="event.stopPropagation();cardPlay(this)">
      <span class="cover-gen" aria-hidden="true" style="background:${generatedCoverBackground(song)}"></span>
      <span class="cover-hint" aria-hidden="true">▶ Play</span>
    </button>`;
}
