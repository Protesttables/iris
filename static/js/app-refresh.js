/* Refresh button: reloads the page, or restarts Iris when its Python files changed since launch. */
(function () {
  const btn = document.getElementById('appRefreshBtn');
  if (!btn) return;
  let busy = false;
  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    btn.classList.add('spinning');
    let changed = false;
    try {
      const res = await fetch('/api/app/status', { cache: 'no-store' });
      if (res.ok) changed = !!(await res.json()).python_changed;
    } catch (error) { /* older server without the endpoint: just reload */ }
    if (changed && window.confirm('Backend files changed since Iris started. Restart Iris now?\n\nUnsaved work in Studio will be lost.')) {
      try {
        await fetch('/api/app/restart', { method: 'POST' });
        if (typeof showAppToast === 'function') showAppToast('Restarting Iris…');
        return;
      } catch (error) { /* fall through to a plain reload */ }
    }
    location.reload();
  });
})();
