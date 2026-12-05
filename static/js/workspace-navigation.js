/* One live masthead, including its existing listeners/counts, follows the active
   workspace. A marker restores it to the app grid when an overlay closes. */
const IRIS_NAV = { marker:null, host:null, active:[] };
document.getElementById('irisHomeBtn')?.addEventListener('click', () => setMode('release'));
document.querySelector('.sidebar.i-masthead')?.addEventListener('click', event => {
  if (!IRIS_NAV.host) return;
  const button = event.target.closest('.workspace-btn');
  if (!['libraryModeBtn','releaseModeBtn'].includes(button?.id)) return;
  event.preventDefault(); event.stopPropagation();
  if (button.id === 'libraryModeBtn') openLibraryWorkspace();
  else setMode('release');
}, true);
function irisNavigationActive(id) {
  if (id === 'studioModeBtn') id = 'clipsModeBtn';
  document.querySelectorAll('.i-masthead .workspace-btn').forEach(button => {
    const on = button.id === id;
    button.classList.toggle('active', on);
    if (on) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
}
function irisMountNavigation(panel, id) {
  if(typeof releaseWorkspaceCloseMenu==='function')releaseWorkspaceCloseMenu();
  const masthead = document.querySelector('.sidebar.i-masthead');
  if (!masthead) return;
  if (IRIS_NAV.host) irisRestoreNavigation(IRIS_NAV.host);
  IRIS_NAV.marker = document.createComment('Iris masthead home');
  masthead.before(IRIS_NAV.marker);
  IRIS_NAV.active = [...masthead.querySelectorAll('.workspace-btn.active')].map(b => b.id);
  IRIS_NAV.host = panel;
  panel.classList.add('iris-shared-navigation');
  panel.prepend(masthead);
  irisNavigationActive(id);
}
function irisRestoreNavigation(panel) {
  if (IRIS_NAV.host !== panel) return;
  const masthead = panel.querySelector('.sidebar.i-masthead');
  if (masthead && IRIS_NAV.marker?.isConnected) IRIS_NAV.marker.replaceWith(masthead);
  document.querySelectorAll('.i-masthead .workspace-btn').forEach(b => {
    const on = IRIS_NAV.active.includes(b.id);
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
  });
  IRIS_NAV.marker = null; IRIS_NAV.host = null; IRIS_NAV.active = [];
}
