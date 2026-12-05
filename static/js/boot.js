/* ─────────────────────────────────────────────────────
   Boot
───────────────────────────────────────────────────── */
setupReleaseControls();
document.getElementById('libraryHealthBtn').addEventListener('click', () => openLibraryHealth());
restoreWorkspace();
pollStartupReport();
