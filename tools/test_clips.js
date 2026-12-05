/* Tracker logic tests: filtering, release ordering, attention flags. No browser or user files. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const context = vm.createContext({ console, document: { getElementById: () => null, addEventListener() {} }, esc: v => String(v), studioTime: v => String(v) });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js/clips.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js/clips-video-versions.js'), 'utf8'), context);
const run = code => vm.runInContext(code, context);
const clip = (id, name, status, posts = {}, extra = {}) => ({ id, name, title: 'Song', artist: 'A', code: `c000${id}`, status, posts, files: [], in_library: true, folder_exists: true, audio: true, stale: false, overdue: false, ...extra });
context.fixture = [
  clip(1, 'Alpha', 'scheduled', { youtube: { state: 'scheduled', scheduled_at: '2026-10-09T18:30' }, tiktok: { state: 'scheduled', scheduled_at: '2026-10-09T12:00' } }),
  clip(2, 'Beta', 'posted', { x: { state: 'posted', posted_at: '2026-10-06T09:05' } }),
  clip(3, 'Gamma', 'cut', {}, { stale: true }),
  clip(4, 'Delta', 'ready', {}, { files: [{ name: 'random.mp4', matches: false }] }),
];
run('CLIPS.clips = fixture');
run("CLIPS.sort = 'position'"); // default is now 'recent'; these checks use song position
assert.equal(run("clipsNextRelease(fixture[0])"), '2026-10-09T12:00', 'earliest scheduled time wins');
assert.equal(run("clipsNextRelease(fixture[1])"), '', 'posted clips have no upcoming release');
assert.deepEqual(JSON.parse(run("JSON.stringify(clipsVisible().map(c => c.name))")), ['Alpha', 'Beta', 'Gamma', 'Delta']);
run("CLIPS.platform = 'notposted:x'");
assert.deepEqual(JSON.parse(run("JSON.stringify(clipsVisible().map(c => c.name))")), ['Alpha', 'Gamma', 'Delta']);
run("CLIPS.platform = 'posted:x'");
assert.deepEqual(JSON.parse(run("JSON.stringify(clipsVisible().map(c => c.name))")), ['Beta']);
run("CLIPS.platform = 'all'; CLIPS.status = 'attention'");
assert.deepEqual(JSON.parse(run("JSON.stringify(clipsVisible().map(c => c.name))")), ['Gamma', 'Delta'], 'stale files and mismatched names need attention');
run("CLIPS.status = 'all'; CLIPS.sort = 'next'");
assert.equal(run("clipsVisible()[0].name"), 'Alpha', 'next-release sort puts the soonest drop first');
run("CLIPS.sort = 'name'; CLIPS.search = 'gam'");
assert.deepEqual(JSON.parse(run("JSON.stringify(clipsVisible().map(c => c.name))")), ['Gamma']);
assert.equal(run("clipsDay('2026-10-09T18:30')"), '2026-10-09');
assert.equal(run("clipsParse('2026-10-09T18:30').getHours()"), 18);
assert.equal(run("clipsParse('tomorrow')"), null);
console.log('PASS: tracker filters, release ordering, attention flags, and date handling');

// Newest first: parsed UTC timestamps (exported_at or updated_at, whichever is later), then id desc
context.recentFixture = [
  clip(11, 'Old', 'cut', {}, { updated_at: '2026-10-06 20:31:46', exported_at: '2026-10-06 20:31:46' }),
  clip(19, 'New', 'cut', {}, { updated_at: '2026-10-09 21:10:58', exported_at: '2026-10-09 21:10:58' }),
  clip(18, 'Mid', 'cut', {}, { updated_at: '2026-10-09 15:59:28', exported_at: '2026-10-09 15:59:29' }),
  clip(17, 'Tie', 'cut', {}, { updated_at: '2026-10-09 15:59:29', exported_at: '' }),
];
run("CLIPS.clips = recentFixture; CLIPS.sort = 'recent'; CLIPS.search = ''; CLIPS.status = 'all'; CLIPS.platform = 'all'; CLIPS.artist = 'all'");
assert.deepEqual(JSON.parse(run("JSON.stringify(clipsVisible().map(c => c.id))")), [19, 18, 17, 11], 'recent sort: newest first, ties by id desc');
assert.equal(run("clipsStamp('2026-10-09 21:10:58')"), Date.UTC(2026, 9, 9, 21, 10, 58), 'SQLite timestamps parse as UTC');
assert.notEqual(run("clipsAdded(recentFixture[1])"), '—', 'Added shows a date');
assert.equal(run("clipsAdded({})"), '—', 'Added falls back to a dash');
console.log('PASS: recent sort and Added column helpers');
