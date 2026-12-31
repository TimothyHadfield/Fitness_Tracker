// A workout deleted or corrected just before the app closes does not stay
// visible to friends or the public — 2026-12-31 (code review).
//   node tests/deleted-stays-gone.test.mjs
//
// The published copy is rebuilt 2.5 s after a change. Close the app inside that
// and nothing rebuilt it later: the check at the next start only asked whether a
// workout had been ADDED since.
import { cloud, open, load, relaunch, workout, ok, done, mem, NS, sleep } from './fake-cloud.mjs';

const settings = (extra) => [{ id: 'settings', displayName: 'Ann', gender: 'female', birthYear: 1990, sharedTiersCleared: true, ...extra }];
cloud.uid = 'ann';
cloud.data.ann = {
  settings: settings({ visibility: 'public' }),
  bodyWeight: [{ id: 'bw1', date: '2026-12-01', weight: 140, createdAt: '2026-12-01T08:00:00.000Z' }],
  sessions: Array.from({ length: 40 }, (_, i) => workout('s' + i, `2026-${i < 20 ? '11' : '12'}-${String(1 + (i % 20)).padStart(2, '0')}`)),
};
cloud.graph.ann = { connections: [{ uid: 'bob', name: 'Bob' }] };

const S = await open();
await S.auth.state();
await S.social.publish();
const pub = (audience = 'public') => cloud.shared.ann[audience].activity;
const shown = (id, audience) => pub(audience).some((a) => a.id === id);
// The app dies before the timer: the next start happens inside the 2.5 s.
const nextStart = async () => { await relaunch(S); return S.social.healStalePublish(); };

ok(pub().length === 40 && pub('friends').length === 40, `setup: 40 workouts are public and with friends (${pub().length})`);
let n = cloud.publishes;
ok(await nextStart() === false && cloud.publishes === n, 'nothing changed: the next start writes nothing');

await S.store.deleteSession('s39');
ok(shown('s39'), 'setup: deleted, and the app closes before the copy is rebuilt');
ok(await nextStart() === true, '🚨 the next start rebuilds what others see');
ok(!shown('s39') && !shown('s39', 'friends') && pub().length === 39, 'the deleted workout is gone for the public and for friends');
n = cloud.publishes;
ok(await nextStart() === false && cloud.publishes === n, 'and the start after that writes nothing');

const s = (await S.store.getSessions()).find((r) => r.id === 's38');
s.entries[0].sets[0].weight = 95;
await S.store.saveSession(s);
ok(await nextStart() === true, '🚨 a corrected workout is rebuilt too');
ok(pub().find((a) => a.id === 's38').entries[0].sets[0].weight === 95, 'and others see the corrected 95');

// Deleted by an older build: no note was left on the phone, only the leftover copy.
await S.store.deleteSession('s37');
mem.delete(NS + 'publishDue');
ok(await nextStart() === true && !shown('s37'), '🚨 a workout deleted before this update goes as well');

// Deleted while offline.
await relaunch(S, { down: true });
mem.set(NS + 'sessions', JSON.stringify([workout('s36', '2026-12-17')]));
await S.store.deleteSession('s36');
ok(await nextStart() === true && !shown('s36'), 'a workout deleted with no connection goes on the next start');

// A weigh-in: nothing on a workout shows it changed.
await S.store.saveSettings({ shareBodyWeight: true });
await S.social.publish();
const before = JSON.stringify(cloud.shared.ann.friends.bodyWeight || null);
await S.store.deleteBodyWeight('bw1');
ok(await nextStart() === true && JSON.stringify(cloud.shared.ann.friends.bodyWeight || null) !== before,
  '🚨 a deleted weigh-in goes from the shared copy');

// A publish that fails leaves the note for the next start.
await S.store.deleteBenchmark('nothing');
const real = cloud.graph.ann;
Object.defineProperty(cloud.graph, 'ann', { configurable: true, get() { throw new Error('dropped'); } });
ok(await S.social.publish().then(() => 'ok', () => 'failed') === 'failed', 'setup: this rebuild fails');
Object.defineProperty(cloud.graph, 'ann', { configurable: true, writable: true, enumerable: true, value: real });
n = cloud.publishes;
ok(await nextStart() === true && cloud.publishes > n, 'the next start does it again');

// Signing out right after deleting: this account may never open here again.
await S.store.deleteSession('s35');
await S.auth.signOut();
ok(!shown('s35') && !shown('s35', 'friends'), '🚨 deleted, then signed out at once: gone before the account leaves');
ok(!cloud.shared[cloud.uid] || !cloud.shared[cloud.uid].public || cloud.shared[cloud.uid].public.activity.length === 0,
  'and the next guest publishes none of it');

const { needsRepublish } = await load('social.js');
const at = '2026-12-31T10:00:00.000Z';
const old = { id: 'a', createdAt: '2026-12-01T10:00:00.000Z' };
ok(needsRepublish({ sessions: [{ ...old, updatedAt: '2026-12-31T10:00:01.000Z' }], publishedAt: at }), 'edited after the publish: rebuild');
ok(!needsRepublish({ sessions: [{ ...old, updatedAt: '2026-12-30T10:00:01.000Z' }], publishedAt: at, publishedIds: ['a'] }), 'edited before it: leave');
ok(needsRepublish({ sessions: [old], publishedAt: at, publishedIds: ['a', 'gone'] }), 'published but no longer in the account: rebuild');
ok(needsRepublish({ sessions: [{ ...old, private: true }], publishedAt: at, publishedIds: ['a'] }), 'published but private now: rebuild');
await sleep(0);
done();
