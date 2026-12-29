// 2026-12-01 audit: logged sets that could be lost, doubled or altered.
// Every group was seen FAILING on 2bc88f9 before its fix.
//
//   node tests/audit-1201.test.mjs            (needs jsdom)
//   JS_DIR=<another js folder> ...            runs it against other code
import { JSDOM } from 'jsdom';
import { pathToFileURL } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  url: 'http://localhost/#/home', pretendToBeVisual: true,
});
const { window } = dom;
for (const k of ['document', 'location', 'history', 'Node']) globalThis[k] = window[k];
globalThis.window = window;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
for (const [prop, value] of [['clientWidth', 420], ['clientHeight', 320]]) {
  Object.defineProperty(window.HTMLElement.prototype, prop, { get: () => value, configurable: true });
}
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
const storage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
};
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();

const BASE = process.env.JS_DIR ? pathToFileURL(process.env.JS_DIR + '/').href : new URL('../js/', import.meta.url).href;
const ui = await import(BASE + 'ui.js');
const { BUILT_IN_EXERCISES } = await import(BASE + 'exercises.js');
const { store, todayISO } = await import(BASE + 'store.js');
const D = await import(BASE + 'session-draft.js');
const { SessionView, ActivityLogView } = await import(BASE + 'views-session.js');
const { EditSessionView } = await import(BASE + 'views-edit-session.js');
const { RecordChooserView } = await import(BASE + 'views-workouts.js');

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); c ? pass++ : fail++; };
const group = async (name, fn) => {
  try { await fn(); } catch (e) { ok(false, `${name} threw: ${e.message}`); }
  // Close what the group left open.
  document.querySelectorAll('.sheet-backdrop, .sheet').forEach((n) => n.remove());
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const app = document.getElementById('app');
const mount = (node) => { app.replaceChildren(node); return node; };
const btn = (root, re) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()));

const lift = BUILT_IN_EXERCISES.find((e) => e.fields.join() === 'weight,reps');
const sys = await store.saveSystem({ name: 'Audit' });
const push = await store.saveWorkout({ name: 'Push', systemId: sys.id, exercises: [{ exerciseId: lift.id, sets: 3 }] });
const legs = await store.saveWorkout({ name: 'Legs', systemId: sys.id, exercises: [{ exerciseId: lift.id, sets: 3 }] });
// A draft exactly as the runner writes it, with two sets then logged in it.
await SessionView(push.id);
const REAL = D.loadDraft();
D.clearDraft();
const draftOf = (over = {}) => JSON.parse(JSON.stringify({
  ...REAL, startedAt: new Date(Date.now() - 600000).toISOString(),
  entries: REAL.entries.map((e) => ({ ...e, sets: e.sets.map((s, i) => (i < 2
    ? { weight: 185, reps: 5 - i, done: true, touched: true } : { weight: 185, reps: 5 })) })),
  ...over,
}));
const day = (n) => { const d = new Date(Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const old = (over = {}) => draftOf({ date: day(2), startedOn: day(2), startedAt: new Date(Date.now() - 2 * 86400000).toISOString(), ...over });

await group('A', async () => {
  D.saveDraft(draftOf({ workoutId: 'w_deleted', workoutName: 'Old push' }));
  const n = mount(await SessionView('w_deleted'));
  ok(!/no longer exists/.test(n.textContent) && n.querySelector('.set-list'),
    'A. an open workout whose template was deleted still opens');
  ok(D.loadDraft() && D.loadDraft().entries[0].sets[0].weight === 185, 'A. ... with its sets');
  D.clearDraft();
  ok(/no longer exists/.test((await SessionView('w_deleted')).textContent), 'A. with no draft, it still says so');
});

await group('B', async () => {
  // Last worked on 50 minutes after it started, two days ago.
  const realNow = Date.now;
  const asWas = old();
  const { seen, ...never } = REAL.entries[0];
  asWas.entries.push({ ...never, exerciseId: BUILT_IN_EXERCISES.find((e) => e !== lift && e.fields.join() === 'weight,reps').id, sets: [{ weight: 50, reps: 5 }] });
  Date.now = () => Date.parse(asWas.startedAt) + 50 * 60000;
  D.saveDraft(asWas);
  Date.now = realNow;
  let n = mount(await SessionView(legs.id));
  ok(D.loadDraft() && D.loadDraft().workoutId === push.id, 'B. opening another workout keeps the unsaved one');
  ok(/Push was never saved/.test(n.textContent) && /\d sets?\b/.test(n.textContent), 'B. ... and says which');
  // 🔄 2026-12-29: 2 finished, 1 left at last time's numbers, 1 exercise never
  // opened. Until the question is answered both places say "2 of 4 sets done";
  // the answer decides what Save stores, and wins over "not opened — left out".
  const said = (t) => (t.match(/\d+ of \d+ sets? done/) || [])[0];
  const onScreen = said(n.textContent);
  const ask = () => [...document.querySelectorAll('.sheet')].find((s) => /not finished/.test(s.textContent));
  const answer = async (what) => {
    for (let i = 0; ask() && i < 3; i++) {
      const b = [...ask().querySelectorAll('button')].filter((x) => x.textContent.trim() === what && x.getAttribute('aria-pressed') === 'false')[0];
      if (!b) break;
      b.click(); await wait(60);
    }
  };
  n = mount(await SessionView(push.id));
  ok(/was never saved/.test(n.textContent), 'B. opening the same workout asks too');
  mount(await RecordChooserView());
  ok(/Not saved/.test(app.textContent), 'B. Record lists it');
  const onRow = said(app.querySelector('.section-label + .list .row-sub').textContent);
  n = mount(await SessionView(legs.id));
  btn(n, /^Save Push/).click();
  n = mount(await SessionView(push.id));
  ok(/Save workout/.test(n.textContent), 'B. Save opens the save screen');
  const before = (await store.getSessions()).length;
  await wait(120);
  ok(ask() && /2 sets not finished/.test(ask().textContent), 'B. it asks about the 2 nobody finished, on this way in too');
  btn(n, /^Save workout/).click();
  await wait(60);
  ok((await store.getSessions()).length === before && D.loadDraft(), 'B. Save writes nothing before the answer');
  document.querySelectorAll('.sheet-backdrop').forEach((s, i) => { if (i) s.remove(); });
  await answer('Leave out');
  btn(app, /^Save workout/).click();
  await wait(150);
  const rows = await store.getSessions();
  const row = rows.find((s) => s.workoutName === 'Push');
  ok(rows.length === before + 1 && row && row.date === day(2), 'B. it saves on the day it was done');
  ok(row && row.entries[0].sets[0].weight === 185 && row.entries[0].sets[1].reps === 4, 'B. with its sets');
  ok(row && Math.round((Date.parse(row.finishedAt) - Date.parse(row.startedAt)) / 60000) === 50, 'B. duration (50 min) ends when it was last worked on');
  const stored = row ? row.entries.reduce((k, e) => k + e.sets.length, 0) : -1;
  ok(stored === 2, `B. "Leave out" stores the 2 finished (${stored})`);
  ok(onRow === '2 of 4 sets done', `B. the Record row says how far it got (${onRow})`);
  ok(onScreen === onRow, `B. so does the "never saved" screen (${onScreen})`);
  ok(!D.loadDraft(), 'B. and the draft is gone');
  // A joint workout, with "You" sitting out, "Keep" chosen before, and each answer.
  for (const [name, over, what, want] of [
    ['joint, left out', { guestNames: ['Rae'], personMeta: { Rae: {} } }, 'Leave out', 4],
    ['joint, counted', { guestNames: ['Rae'], personMeta: { Rae: {} } }, 'Count them', 8],
    ['joint, you sitting out', { guestNames: ['Rae'], personMeta: { Rae: {} }, ownerOut: true }, 'Leave out', 2],
    ['kept, then left out', { leaveOutUnopened: false }, 'Leave out', 2],
    ['counted, unopened too', {}, 'Count them', 4],
  ]) {
    const d = { ...JSON.parse(JSON.stringify(asWas)), ...over };
    if (over.guestNames) d.others = [{ name: 'Rae', index: 0, entries: JSON.parse(JSON.stringify(asWas.entries)) }];
    D.saveDraft(d);
    btn(mount(await SessionView(legs.id)), /^Save Push/).click();
    mount(await SessionView(push.id));
    await wait(120);
    await answer(what);
    const shown = app.querySelectorAll('.save-stat-value');
    const ids = new Set((await store.getSessions()).map((s) => s.id));
    const guestIds = new Set((await store.getGuestSessions()).map((s) => s.id));
    btn(app, /^Save workout/).click();
    await wait(200);
    const all = [...(await store.getSessions()).filter((s) => !ids.has(s.id)),
      ...(await store.getGuestSessions()).filter((s) => !guestIds.has(s.id))];
    const kept = all.reduce((k, s) => k + s.entries.reduce((m, e) => m + e.sets.length, 0), 0);
    ok(kept === want && [...shown].some((x) => x.textContent === String(kept)),
      `B. ${name}: the screen says what is stored (${kept})`);
    D.clearDraft();
  }
  ok(D.staleDraft && (D.saveDraft(old()), D.loadDraft().lastAt > 0), 'B. every save stamps lastAt');
  D.saveDraft(old({ entries: REAL.entries }));
  n = mount(await SessionView(legs.id));
  ok(!/never saved/.test(n.textContent), 'B. one only opened, nothing worked on, still clears without asking');
  D.clearDraft();
});

await group('C', async () => {
  ok(typeof ui.oneAtATime === 'function', 'C. oneAtATime exists');
  const real = store.saveSession;
  let calls = 0;
  store.saveSession = async (s) => { calls++; await wait(80); return { ...s, id: 'x' }; };
  const n = mount(await ActivityLogView('Running'));
  const box = n.querySelector('.steppers input');
  box.value = '20';
  for (const t of ['input', 'change', 'blur']) box.dispatchEvent(new window.Event(t));
  const b = btn(n, /^Save activity/);
  b.click(); b.click(); b.click();
  await wait(200);
  store.saveSession = real;
  ok(calls === 1, `C. three taps on an activity's Save write one row (${calls})`);
});

await group('D', async () => {
  const s = await store.saveSession({
    date: todayISO(), workoutName: 'Group', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    entries: [{ exerciseId: 'ex_of_a_friend', sets: [{ time: 60 }, { time: 45 }] },
      { exerciseId: lift.id, sets: [{ weight: 100, reps: 5 }] }],
  });
  const n = mount(await EditSessionView(s.id));
  btn(n, /^Save/).click();
  await wait(100);
  const back = (await store.getSessions()).find((r) => r.id === s.id);
  const e = back.entries.find((x) => x.exerciseId === 'ex_of_a_friend');
  ok(e && e.sets.length === 2 && e.sets[0].time === 60, 'D. saving a record keeps a timed exercise this account does not have');
});

await group('E', async () => {
  D.saveDraft(draftOf());
  const real = store.saveSession;
  store.saveSession = async (s) => { await wait(150); return real.call(store, s); };
  location.hash = `#/session/${push.id}`;
  await wait(50);
  // "Save Push first" on another workout's screen opens Push's save screen.
  btn(mount(await SessionView(legs.id)), /^Save Push/).click();
  mount(await SessionView(push.id));
  location.hash = `#/session/${push.id}`;
  await wait(120);
  btn(document.querySelector('.sheet'), /^Count them/).click();
  const root = app;
  btn(root, /^Save workout/).click();
  await wait(10);
  ok(btn(root, /^Discard workout/).disabled === true, 'E. Discard is off while the save is going out');
  location.hash = '#/home';
  const elsewhere = document.createElement('div');
  elsewhere.id = 'elsewhere';
  elsewhere.className = 'screen';
  app.replaceChildren(elsewhere);
  await wait(400);
  store.saveSession = real;
  ok(Boolean(document.getElementById('elsewhere')), 'E. a save landing after you left does not draw over the new screen');
  ok(!D.loadDraft(), 'E. ... and the draft is cleared');
});

await group('F', async () => {
  const s = (await store.getSessions()).find((r) => r.workoutName === 'Group');
  const n = mount(await EditSessionView(s.id));
  const box = n.querySelector('input[type=date]');
  box.value = '2031-01-01';
  box.dispatchEvent(new window.Event('change'));
  btn(n, /^Save/).click();
  await wait(500);
  ok((await store.getSessions()).find((r) => r.id === s.id).date <= todayISO(), 'F. a typed future date is not saved');
});

await group('G', async () => {
  const s = await store.saveSession({
    date: todayISO(), workoutName: 'Twice', isBenchmark: true, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    entries: [{ exerciseId: lift.id, sets: [{ weight: 225, reps: 5 }] }, { exerciseId: lift.id, sets: [{ weight: 135, reps: 5 }] }],
  });
  const rows = (await store.getBenchmarks()).filter((b) => b.sourceSessionId === s.id);
  ok(rows.length === 1, `G. one exercise twice in a session is one benchmark (${rows.length})`);
});

await group('H', async () => {
  const unhandled = [];
  process.on('unhandledRejection', (e) => unhandled.push(e));
  ui.confirmSheet({ title: 'T', message: 'm', confirmLabel: 'DeleteIt', onConfirm: async () => { throw new Error('Could not save. Your browser storage may be full.'); } });
  btn(document.body, /^DeleteIt/).click();
  await wait(80);
  ok(!unhandled.length && document.querySelector('.toast'), 'H. a delete that fails says so');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
