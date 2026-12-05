/* ─────────────────────────────────────────────────────
   Utilities
───────────────────────────────────────────────────── */
function esc(s) {
  if (s == null) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function cleanStyle(s) {
  if (!s) return '';
  const t = s.trim();
  return /^\[style\]$/i.test(t) ? '' : t;
}

function cleanSourceAccount(s) {
  if (!s) return '';
  const t = s.trim();
  if (!t) return '';
  if (/_all_liked\.txt$/i.test(t)) return t.replace(/_all_liked\.txt$/i, '');
  if (/^(audio_library_sync|manual)$/i.test(t)) return '';
  if (/\.(wav|mp3|flac|m4a|aac|ogg|opus|wma|aiff|aif)$/i.test(t)) return '';
  return t;
}

function knownSourceAccount(s) {
  return !!cleanSourceAccount(s);
}
