// Imported workouts stay private (2026-12-29, Tim). They go through the store's
// real import and the real friends-feed builder. Seen failing on the old code.
//
// Run:  node tests/private-import-1229.test.mjs

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const sess = new Map([['ftrack:v1:demo', '1']]);
globalThis.sessionStorage = {
  getItem: (k) => (sess.has(k) ? sess.get(k) : null),
  setItem: (k, v) => sess.set(k, String(v)),
  removeItem: (k) => sess.delete(k),
};

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fails++; };

const { store } = await import('../js/store.js');
const { buildProjection, FRIENDS, PUBLIC, MAX_ACTIVITY } = await import('../js/social.js');

const day = (n) => new Date(Date.UTC(2026, 11, 28) - n * 86400000).toISOString().slice(0, 10);
const run = (id, n, name) => ({
  id, date: day(n), workoutName: name,
  entries: [{ exerciseId: 'ex-running', exerciseName: 'Running', sets: [{ distance: 3.1, time: 1500 }] }],
});
const feed = async (audience) => buildProjection({ audience, viewers: ['a'], sessions: await store.getSessions() });
const names = (doc) => doc.activity.map((a) => a.workoutName || a.name || JSON.stringify(a));
const has = (doc, name) => JSON.stringify(doc.activity).includes(name);

// Hand-logged, and an older import that friends can already see (no flag on it).
await store.saveSession(run('mine-1', 1, 'Logged by hand'));
await store.saveSession(run('imp-old', 2, 'Shared before today'));
const before = await feed(FRIENDS);
ok(has(before, 'Logged by hand') && has(before, 'Shared before today'),
  `control: both are in the friends feed first (${names(before).slice(0, 3).join(' / ')})`);

// 200 runs from a file, all newer than anything hand-logged, plus the old one again.
const batch = Array.from({ length: 200 }, (_, i) => run(`imp-${i}`, 0, 'Strava run'));
const r = await store.importRows('sessions', [...batch, run('imp-old', 2, 'Shared before today')]);
ok(r.added === 200 && r.replaced === 1, `the file went in: ${r.added} new, ${r.replaced} already there`);

for (const audience of [FRIENDS, PUBLIC]) {
  const doc = await feed(audience);
  ok(!has(doc, 'Strava run'), `${audience}: none of the imported runs are published`);
  ok(has(doc, 'Logged by hand'), `${audience}: the hand-logged one still is, past 200 newer imports (cap ${MAX_ACTIVITY})`);
  ok(has(doc, 'Shared before today'), `${audience}: one already shared stays shared when its file is read again`);
  ok(!/"private"/.test(JSON.stringify(doc)), `${audience}: and the flag itself does not travel`);
}

// Still the lifter's own: in their list, and private after they edit it.
const mine = (await store.getSessions()).find((s) => s.id === 'imp-7');
ok(Boolean(mine) && mine.entries[0].sets[0].distance === 3.1, 'the owner still has every imported workout');
await store.saveSession({ ...mine, workoutName: 'Renamed import' });
ok(!has(await feed(FRIENDS), 'Renamed import'), 'editing an imported workout does not publish it');

// Weigh-ins are not workouts and carry no flag.
await store.importRows('bodyWeight', [{ id: 'bw-x', date: '2020-01-01', weight: 180 }]);
const w = (await store.getBodyWeights()).find((x) => x.date === '2020-01-01');
ok(w && !('private' in w), 'an imported weigh-in is stored exactly as before');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
