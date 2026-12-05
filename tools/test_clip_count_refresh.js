/* Release count refresh regression: isolated JS, no user data or files changed. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const elements = new Map();
const context = vm.createContext({ console,
  R: { board: null, baseSongs: [], noClips: false, search: '', status: 'Released' },
  Audio: class { addEventListener() {} },
  document: { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { textContent: '', innerHTML: '', classList: {toggle() {}} });
    return elements.get(id);
  }, addEventListener() {} },
  window: { addEventListener() {} }, esc: value => String(value)
});
const run = code => vm.runInContext(code, context);
for (const name of ['releases.js', 'studio.js']) {
  run(fs.readFileSync(path.join(__dirname, '../static/js', name), 'utf8'));
}
run(`var renders = 0; renderReleaseBoard = () => { renders++; };
  releaseSyncClipCounts([{song_id:1}]);`);
assert.equal(run('renders'), 0, 'Safe when the release board has not loaded');
run(`R.baseSongs = [{id:1,clip_count:0,title:'First'}, {id:2,clip_count:9,title:'Second'}];
  R.board = {songs:R.baseSongs}; R.noClips = true;
  STUDIO.projects = [{id:10,song_id:1,title:'First',name:'Clip',start:0,end:4,lyrics:[]}];
  studioProjects();`);
assert.equal(run('R.baseSongs[0].clip_count'), 1, 'Studio project refresh updates the song immediately');
assert.equal(run('R.board.songs[0].clip_count'), 1, 'Board cache agrees');
assert.equal(run('R.baseSongs[1].clip_count'), 0, 'Absent clips reset stale counts');
assert.equal(run('releaseMatchesSearch(R.baseSongs[0])'), false, 'New clip removes song from no-clips filter');
assert.equal(run('R.noClips'), true, 'Filter is preserved');
assert.equal(run('R.status'), 'Released', 'Tracker tab is preserved');
assert.equal(run('renders'), 1, 'Tracker rerenders immediately');
run('STUDIO.projects.push({id:11,song_id:1,title:"First",name:"Second clip",start:4,end:8,lyrics:[]}); studioProjects(); studioProjects();');
assert.equal(run('R.baseSongs[0].clip_count'), 2, 'New clip increments; repeated refresh/save never double-counts');
assert.equal(run('R.baseSongs.reduce((n,s)=>n+s.clip_count,0)'), 2, 'Total agrees with song badges');
console.log('PASS: Studio refresh updates release counts, total and no-clips filtering without changing tracker state');
(async () => {
  run(`studioSync = () => {}; studioLibraryLine = () => {};
    Object.assign(STUDIO, {song:{id:1,title:'First'}, id:null, request:1,
      fingerprint:'test', start:0, end:4, lyrics:[], saving:false, dirty:true});`);
  context.api = async (url, options) => {
    assert.equal(url, '/api/studio/projects');
    if (options?.method === 'POST') return {id:12};
    return {projects:[10,11,12].map(id => ({id,song_id:1,title:'First',name:'Clip',start:0,end:4,lyrics:[]}))};
  };
  await run('studioSave()');
  assert.equal(run('R.baseSongs[0].clip_count'), 3, 'Actual save refreshes the release count before returning');
  context.api = async () => { throw new Error('Simulated save failure'); };
  await run('studioSave(true)');
  assert.equal(run('R.baseSongs[0].clip_count'), 3, 'Failed save never increments counts');
  console.log('PASS: successful save updates counts before returning; failed save leaves them unchanged');
})().catch(error => { console.error(error); process.exitCode = 1; });
