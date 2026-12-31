// What is logged reaches the account it was logged in, and no other — 2026-12-31
// (code review).   node tests/right-account.test.mjs
//
// 1. Offline workouts carry the id of the account that was signed in. That id
//    was written down only when the app STARTED with a connection, so after a
//    sign-in the next offline workout was labelled with the guest before it,
//    and stayed on the phone for good — along with every later one.
// 2. A save that was under way while the account changed read one account and
//    wrote into the other.
// 3. Labels written by older builds can be wrong. Those are carried only when
//    no other account has connected since; the rest stay on the phone.
import { cloud, open, relaunch, workout, ok, done, mem, NS, sleep } from './fake-cloud.mjs';

const FLAG = NS + 'strandedWrites', LAST = NS + 'lastCloudUid';
const S = await open();
const reset = (uid, data = {}) => {
  for (const k of [...mem.keys()]) if (!/lastCloudRollBackup|adoptedIntoCloud/.test(k)) mem.delete(k);
  cloud.data = structuredClone(data); cloud.shared = {}; cloud.graph = {}; cloud.uid = uid; cloud.delay = 0;
  cloud.guests = new Set(['guest']); cloud.refuseWrites = false;
};
const flags = () => [...mem.keys()].filter((k) => k.startsWith(FLAG));
const onPhone = (c = 'sessions') => JSON.parse(mem.get(NS + c) || '[]').map((r) => r.id).sort().join();
const log = (id, date = '2026-12-31', w) => S.store.saveSession(workout(id, date, w));
const offline = () => relaunch(S, { down: true });
const online = () => relaunch(S);
const signIn = async (u) => { await S.auth.signInEmail(u, 'pw'); S.clearReadCache(); };

/* ---------- 1. guest, sign in, offline workout ---------- */
{
  reset('guest', { ann: { sessions: [workout('a1', '2026-12-01')] } });
  await online();
  await signIn('ann');
  await offline(); await log('gym1');
  await online();
  ok(cloud.ids('ann') === 'a1,gym1', `🚨 the workout logged with no connection is in her account (${cloud.ids('ann')})`);
  await offline(); await log('gym2', '2027-01-02');
  await online(); await online();
  ok(cloud.ids('ann') === 'a1,gym1,gym2', `🚨 and the next one too, each once (${cloud.ids('ann')})`);
  ok(!cloud.ids('guest') && !flags().length && !onPhone(), 'none went to the guest, and nothing is left waiting on the phone');
}

/* ---------- 2. two real accounts on one phone ---------- */
{
  reset('ann', { ann: { sessions: [workout('a1', '2026-12-01')] }, bob: { sessions: [workout('b1', '2026-12-02')] } });
  await online();
  await offline(); await log('annGym');
  await online();
  await S.auth.signOut(); await signIn('bob');
  await offline(); await log('bobGym'); await S.store.logBodyWeight(190, '2026-12-31');
  await online();
  ok(cloud.ids('bob') === 'b1,bobGym' && cloud.box('bob').bodyWeight.length === 1, `🚨 Bob's go to Bob (${cloud.ids('bob')})`);
  await S.auth.signOut(); await signIn('ann'); await online();
  ok(cloud.ids('ann') === 'a1,annGym' && !(cloud.box('ann').bodyWeight || []).length, `🚨 and none of his to Ann (${cloud.ids('ann')})`);
  ok(!flags().length, 'nothing left waiting');
}

/* ---------- 3. both have offline work waiting at once ---------- */
{
  reset('ann', { ann: {}, bob: { settings: [{ id: 'settings', units: 'lbs' }] } });
  await online();
  await offline(); await log('annGym'); await S.store.saveSettings({ units: 'kg' });
  // Her account is dropped by the server (password changed elsewhere), Bob signs in.
  cloud.down = false; cloud.uid = 'guest'; await online();
  ok(!cloud.ids('guest'), 'the guest in between gets none of hers');
  await signIn('bob');
  await offline(); await log('bobGym'); await S.store.saveSettings({ theme: 'light' });
  await online();
  ok(cloud.ids('bob') === 'bobGym', `Bob gets his (${cloud.ids('bob')})`);
  ok(cloud.box('bob').settings[0].units === 'lbs' && cloud.box('bob').settings[0].theme === 'light', 'and his own setting, not hers');
  ok(onPhone().includes('annGym') && flags().length === 1, 'hers waits on the phone');
  await S.auth.signOut(); await signIn('ann'); await online();
  ok(cloud.ids('ann') === 'annGym', `🚨 and reaches her when she is back (${cloud.ids('ann')})`);
  ok(cloud.box('ann').settings[0].units === 'kg' && !flags().length, 'with the setting she changed, and nothing is left');
}

/* ---------- 4. a guest's own offline work, then an account made from it ---------- */
{
  reset('guest', {});
  await online();
  await offline(); await log('g1');
  await online();
  ok(cloud.ids('guest') === 'g1', 'a guest’s offline workout is in the guest account');
  await S.auth.signUpEmail('guest', 'pw');
  await offline(); await log('g2'); await online();
  ok(cloud.ids('guest') === 'g1,g2' && !flags().length, 'and signing up keeps the same account, so the next one joins it');
}

/* ---------- 5. a NEW account on a phone where somebody else's work waits ---------- */
{
  reset('ann', {});
  await online();
  await offline(); await log('annGym');
  cloud.down = false; cloud.uid = 'guest'; await online();
  await S.auth.signUpEmail('guest', 'pw');
  ok(!cloud.ids('guest'), `🚨 a new account is not given Ann's workout (${cloud.ids('guest') || 'none'})`);
  await S.auth.signOut(); await signIn('ann'); await online();
  ok(cloud.ids('ann') === 'annGym', 'Ann still gets it');
}

/* ---------- 6. labels from before this update ---------- */
const old = (uid, id = 'old1') => {
  mem.set(NS + 'sessions', JSON.stringify([workout(id, '2026-12-28')]));
  mem.set(FLAG, JSON.stringify({ at: '2026-12-28T18:00:00.000Z', uid, ids: { sessions: [id] } }));
};
{
  reset('ann', { ann: { sessions: [workout('a1', '2026-12-01')] } });
  old('ann'); mem.set(LAST, 'ann');
  await online(); await online();
  ok(cloud.ids('ann') === 'a1,old1' && !flags().length && !onPhone(), `an ordinary waiting workout goes up as before (${cloud.ids('ann')})`);

  // Labelled with the guest; Ann has connected since. Nothing on the phone can
  // prove whose it is, so it stays exactly where it is.
  reset('ann', { ann: { sessions: [workout('a1', '2026-12-01')] } });
  old('guest'); mem.set(LAST, 'ann');
  await online(); await online();
  ok(cloud.ids('ann') === 'a1' && onPhone() === 'old1' && flags().length === 1, 'an unsure one is given to nobody and stays on the phone');
  await offline(); await log('new1'); await online();
  ok(cloud.ids('ann') === 'a1,new1', `🚨 but it no longer holds back the ones after it (${cloud.ids('ann')})`);
  ok(onPhone() === 'old1' && flags().length === 1, 'and it is still on the phone');

  // Labelled Ann, written by Bob (he signed in after her): never handed to her.
  reset('bob', { ann: {}, bob: {} });
  old('ann', 'bobs'); mem.set(LAST, 'ann');
  await online();
  await S.auth.signOut(); await signIn('ann'); await online();
  ok(!cloud.ids('ann') && !cloud.ids('bob') && onPhone() === 'bobs', '🚨 a wrong old label never sends Bob’s workout to Ann');

  // She corrects it herself: now it is known to be hers.
  await offline(); await S.store.saveSession({ ...workout('bobs', '2026-12-28', 185) }); await online();
  ok(cloud.ids('ann') === 'bobs' && !onPhone(), 'saved again by the person signed in, it goes to them');
}

/* ---------- 7. the connection drops during the carry ---------- */
{
  reset('ann', { ann: {} });
  await online(); await offline(); await log('w1');
  cloud.refuseWrites = true; await online();
  ok(!cloud.ids('ann') && onPhone() === 'w1' && flags().length === 1, 'a failed carry keeps the workout on the phone');
  cloud.refuseWrites = false; await online();
  ok(cloud.ids('ann') === 'w1' && !flags().length, 'and the next start finishes it');
}

/* ---------- 8. the account changes while a save is under way ---------- */
const two = {
  ann: { settings: [{ id: 'settings', displayName: 'Ann', gender: 'female', units: 'kg' }], bodyWeight: [{ id: 'w1', date: '2026-12-01', weight: 140 }], sessions: [workout('a1', '2026-12-01')], systems: [{ id: 'sys', name: 'Hers' }], workouts: [] },
  bob: { settings: [{ id: 'settings', displayName: 'Bob', gender: 'male', units: 'lbs' }], sessions: [workout('b1', '2026-12-02')] },
};
const result = (p) => p.then(() => 'saved', (e) => e.message);
const during = async (save) => {
  reset('ann', two); await online();
  const bob = JSON.stringify(cloud.data.bob);
  cloud.delay = 60;
  const p = result(save());
  await sleep(20); cloud.become('bob'); S.clearReadCache();
  const said = await p; cloud.delay = 0;
  return { said, same: JSON.stringify(cloud.data.bob) === bob };
};
for (const [what, save] of [
  ['a setting', () => S.store.saveSettings({ restTarget: 90 })],
  ['a weigh-in', () => S.store.logBodyWeight(141, '2026-12-31')],
  ['a workout', () => log('late')],
  ['a workout with a rep max in it', () => S.store.saveSession(workout('late2', '2026-12-31', 135, { isBenchmark: true }))],
  ['deleting a program', () => S.store.deleteSystem('sys')],
]) {
  const r = await during(save);
  ok(r.same, `🚨 ${what}: Bob's account is untouched`);
  ok(/Account changed/.test(r.said), `${what}: and the person is told (${r.said})`);
}
{
  // The write had already gone out for Ann; only her answer comes back late.
  reset('ann', two); await online(); await S.store.getBodyWeights();
  cloud.delay = 60;
  const p = result(S.store.logBodyWeight(142, '2026-12-30'));
  await sleep(90); cloud.become('bob'); S.clearReadCache(); await p; cloud.delay = 0;
  ok((await S.store.getBodyWeights()).length === 0, "🚨 Bob's screen does not show Ann's weigh-ins");
  ok(cloud.box('ann').bodyWeight.length === 2, 'and Ann has hers');
}
{
  // Signing out waits for the save instead.
  reset('ann', two); await online();
  cloud.delay = 40;
  const p = result(log('last'));
  await S.auth.signOut(); cloud.delay = 0;
  ok(await p === 'saved' && cloud.ids('ann') === 'a1,last', `🚨 a workout saved just before signing out is saved (${cloud.ids('ann')})`);
  ok(!cloud.ids(cloud.uid), 'and the guest after it holds nothing');
}
{
  // Control: no change of account, several saves at once.
  reset('ann', two); await online(); cloud.delay = 10;
  const all = await Promise.all([log('x1'), log('x2'), S.store.logBodyWeight(143, '2026-12-29'), S.store.saveSettings({ restTarget: 60 })].map(result));
  cloud.delay = 0;
  ok(all.every((r) => r === 'saved') && cloud.ids('ann') === 'a1,x1,x2' && cloud.box('ann').settings[0].restTarget === 60, 'with no change of account every save lands');
}
done();
