/* ─────────────────────────────────────────────────────
   Keyboard Shortcuts
───────────────────────────────────────────────────── */
document.addEventListener('keydown', (e) => {
  // Skip if focus is inside a text input
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const reviewOpen = document.getElementById('reviewPanel').style.display === 'flex';
  if (reviewOpen) {
    const key = e.key.toLowerCase();
    if (Q.scope === 'needs_review') {
      if (key === 'k') { e.preventDefault(); if (!e.repeat) reviewCurrent('active'); return; }
      if (key === 't') { e.preventDefault(); if (!e.repeat) document.querySelector('.i-rv-hold-actions .standout-toggle')?.click(); return; }
      if (key === 'a') { e.preventDefault(); if (!e.repeat) archiveReviewCurrent(); return; }
      if (key === 's') { e.preventDefault(); if (!e.repeat) skipNeedsReviewCurrent(); return; }
      if (key === 'r') { e.preventDefault(); if (!e.repeat) requeueReviewCurrent(); return; }
      return;
    }
    if (!['unreviewed', 'clean', 'metadata'].includes(Q.scope)) {
      if (key === 'r') { e.preventDefault(); requeueReviewCurrent(); return; }
      return;
    }
    if (key === 'k') { e.preventDefault(); reviewCurrent('active'); return; }
    if (key === 'h') { e.preventDefault(); reviewCurrent('hold'); return; }
    if (key === 'a') { e.preventDefault(); if (!e.repeat) archiveReviewCurrent(); return; }
    if (key === 't') { e.preventDefault(); if (!e.repeat) document.querySelector('.review-action-row .standout-toggle')?.click(); return; }
  }
  // Skip if player isn't open
  if (!playerBar.classList.contains('visible')) return;

  if (e.code === 'Space') {
    e.preventDefault();
    togglePlayPause();
  } else if (e.code === 'ArrowLeft') {
    e.preventDefault();
    audioEl.currentTime = Math.max(0, audioEl.currentTime - 10);
  } else if (e.code === 'ArrowRight') {
    e.preventDefault();
    audioEl.currentTime = Math.min(audioEl.duration || 0, audioEl.currentTime + 10);
  } else if (e.key === 'm' || e.key === 'M') {
    toggleMute();
  }
});
