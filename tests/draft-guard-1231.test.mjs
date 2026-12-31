// An old copy of a workout never writes over a newer one, and a workout thrown
// away stays thrown away (2026-12-31).
//
//   node tests/draft-guard-1231.test.mjs      (needs jsdom, like render.test.mjs)
//
// One saved draft, written by every open runner. The same workout open in two
// tabs: a tap in the first one deleted the set finished in the second. And an
// answer that came back after Discard wrote the whole workout back.
//
// `FT_JS=<folder>/` runs the same checks against another copy of js/.
import { JSDOM } from 'jsdom';
import { pathToFileURL } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  url: 'http://localhost/#/home',
  pretendToBeVisual: true,
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.history = window.history;
globalThis.Node = window.Node;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
for (const [prop, value] of [['clientWidth', 420], ['clientHeight', 320]]) {
  Object.defineProperty(window.HTMLElement.prototype, prop, { get: () => value, configurable: true });
}
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
const DRAFT = 'ftrack:v1:draftSession';
const mem = new Map();
let full = false;            // the phone's storage has no room for the draft
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { if (full && k === DRAFT) throw new Error('QuotaExceededError'); mem.set(k, String(v)); },
  removeItem: (k) => mem.delete(k),
};
const sess = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (sess.has(k) ? sess.get(k) : null),
  setItem: (k, v) => sess.set(k, String(v)),
  removeItem: (k) => sess.delete(k),
};

const BASE = process.env.FT_JS ? pathToFileURL(process.env.FT_JS).href : new URL('../js/', import.meta.url).href;
const { BUILT_IN_EXERCISES } = await import(BASE + 'exercises.js');
const { store } = await import(BASE + 'store.js');
const { SessionView } = await import(BASE + 'views-session.js');
const D = await import(BASE + 'session-draft.js');

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); c ? pass++ : fail++; };
const byName = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(40);
const app = () => document.getElementById('app');
const draft = () => JSON.parse(mem.get(DRAFT) || 'null');
const buttons = (root, words) => [...root.querySelectorAll('button')].filter((b) => words.test(b.textContent.trim()));
const topSheet = () => [...document.querySelectorAll('.sheet')].pop();
const killSheets = () => document.querySelectorAll('.sheet-backdrop').forEach((n) => n.remove());
const done = (d = draft()) => ((d && d.entries) || []).flatMap((e) => e.sets.filter((s) => s.done).map((s) => s.weight)).join();
const finishSet = async (weight) => {
  const box = app().querySelector('.set-open .step-value');
  box.value = String(weight);
  box.dispatchEvent(new window.Event('blur', { bubbles: false }));
  await settle();
  app().querySelector('.set-open').closest('.set-item').querySelector('.set-done-btn').click();
  await settle();
};
const show = async (node) => { app().replaceChildren(node); await settle(); };
// The router's part: draw the session route again when it is asked to.
let routed = 0;
let routing = false;
window.addEventListener('hashchange', async () => {
  if (!routing) return;
  routed++;
  const m = /^#\/session\/(.+)$/.exec(window.location.hash);
  if (m) await show(await SessionView(decodeURIComponent(m[1])));
  else app().replaceChildren();
});
const reset = async () => {
  await settle(); routing = false; killSheets(); D.clearDraft(); app().replaceChildren();
  await settle(); routed = 0;
};
const addSet = () => buttons(app(), /set$/i).find((b) => /add|\+/i.test(b.textContent + (b.getAttribute('aria-label') || '')));

const w = await store.saveWorkout({ name: 'Row day', exercises: [{ exerciseId: byName('Pendlay Row').id, sets: 3, notes: '' }] });
const open = async () => { window.location.hash = '#/session/' + w.id; await settle(); return SessionView(w.id); };

console.log('--- the same workout open in two tabs');
{
  const tab1 = await open(); await show(tab1); await finishSet(95);
  const tab2 = await SessionView(w.id); await show(tab2); await finishSet(100);
  ok(done() === '95,100', `tab 2 finished the second set (${done()})`);
  await show(tab1); routing = true;
  const more = addSet();
  ok(Boolean(more), 'tab 1 has an add-set button');
  if (more) more.click();
  await settle(); await settle();
  ok(done() === '95,100', `a tap in tab 1 does not delete it (${done()})`);
  const before = routed;
  ok(before === 1, `tab 1 draws the workout again, once (${before})`);
  await finishSet(105);
  ok(done() === '95,100,105', `and carries on from there (${done()})`);
}
await reset();

console.log('--- coming back to the first tab');
{
  const tab1 = await open(); await show(tab1); await finishSet(95);
  const tab2 = await SessionView(w.id); await show(tab2); await finishSet(100);
  await show(tab1); routing = true;
  document.dispatchEvent(new window.Event('visibilitychange'));
  await settle(); await settle();
  await finishSet(105);
  ok(done() === '95,100,105', `it shows the newest sets before anything is tapped (${done()})`);
  document.dispatchEvent(new window.Event('visibilitychange'));
  await settle();
  ok(routed === 1, `and an ordinary look away and back redraws nothing (${routed})`);
}
await reset();

console.log('--- saving from the tab that is behind');
{
  const n = (await store.getSessions()).length;
  const tab1 = await open(); await show(tab1); await finishSet(95);
  const tab2 = await SessionView(w.id); await show(tab2); await finishSet(100);
  await show(tab1); routing = true;
  const finish = buttons(app(), /^Finish/)[0];
  if (finish) finish.click();
  await settle();
  const saveIt = buttons(document, /^Save workout$/)[0];
  if (saveIt) saveIt.click();
  await sleep(300);
  const rows = (await store.getSessions()).slice();
  const kept = done() === '95,100' || rows.some((s) => s.entries.flatMap((e) => e.sets).some((x) => x.weight === 100));
  ok(kept, `the other tab's set is not lost (${done()}, ${rows.length - n} saved)`);
}
await reset();

console.log('--- a workout thrown away stays away');
{
  await show(await open()); await finishSet(95);
  const real = store.getSessions.bind(store);
  store.getSessions = async () => { await sleep(300); return real(); };
  buttons(app(), /^Swap$/)[0].click(); await sleep(400);
  buttons(topSheet(), /Row/)[0].click(); await sleep(20);
  D.clearDraft(); window.location.hash = '#/home'; app().replaceChildren();
  ok(draft() === null, 'Discard: nothing is open');
  await sleep(1200);
  ok(draft() === null, 'the slow answer does not bring it back');
  store.getSessions = real;
}
await reset();

console.log('--- the rules, one at a time');
const T = '2026-12-31T17:00:00.000Z';
const row = (n) => ({ exerciseId: 'x', exerciseName: 'Row', fields: ['weight', 'reps'], sets: Array.from({ length: n }, (_, i) => ({ weight: 95 + i, reps: 5, done: true })) });
const wk = (n, at = T) => ({ workoutId: 'w1', workoutName: 'Row day', date: '2026-12-31', startedOn: '2026-12-31', startedAt: at, index: 0, entries: [row(n)], others: [] });
{
  const a = wk(1); ok(D.saveDraft(a) === true, 'a new workout is written');
  a.entries = [row(2)]; ok(D.saveDraft(a) === true && done() === '95,96', 'and written again');
  const b = D.loadDraft();
  a.entries = [row(1)]; ok(D.saveDraft(a) === true, 'a screen that only read it stops nobody');
  b.entries = [row(3)]; ok(D.saveDraft(b) === false && done() === '95', 'the copy read before that is refused');
  D.clearDraft();
  D.saveDraft(a); ok(draft() === null, 'after Discard a late save writes nothing');
  const c = wk(2, '2026-12-31T18:00:00.000Z'); D.saveDraft(c);
  D.saveDraft(a); ok(draft().startedAt === c.startedAt && done() === '95,96', 'and never lands on the next workout');
  D.clearDraft();
  D.saveDraft(a); ok(draft() === null, 'nor comes back once that one is gone too');
}
await reset();
{
  // The update arrives in the middle of a workout: the draft on the phone was
  // written by the old code and carries no count.
  mem.set(DRAFT, JSON.stringify({ ...wk(2), lastAt: Date.now() }));
  const d = D.loadDraft();
  d.entries = [row(3)];
  ok(D.saveDraft(d) === true && done() === '95,96,97', 'a workout begun before the update carries on');
  // An old tab still running the old code writes without counting.
  mem.set(DRAFT, JSON.stringify({ ...wk(4) }));
  ok(D.saveDraft(d) === true, 'and an old tab cannot lock this one out');
}
await reset();
{
  const a = wk(1, '2026-12-31T20:00:00.000Z'); D.saveDraft(a);
  mem.delete(DRAFT);    // the browser dropped it; nobody discarded it
  a.entries = [row(2)]; ok(D.saveDraft(a) === true && done() === '95,96', 'a draft the browser lost is written again');
}
await reset();
{
  full = true;
  const a = wk(1, '2026-12-31T21:00:00.000Z'); ok(D.saveDraft(a) === false, 'no room: the first write fails');
  await sleep(300);
  full = false; a.entries = [row(2)];
  ok(D.saveDraft(a) === true && done() === '95,96', 'once there is room it is written');
  await reset();
  full = true;
  const b = wk(1, '2026-12-31T19:00:00.000Z'); D.saveDraft(b);
  D.clearDraft(); full = false; D.saveDraft(b);
  ok(draft() === null, 'a workout that never reached the phone can be discarded too');
}
await reset();

console.log('--- a workout in progress when the update arrives, on screen');
{
  mem.clear();
  const w2 = await store.saveWorkout({ name: 'Row day', exercises: [{ exerciseId: byName('Pendlay Row').id, sets: 3, notes: '' }] });
  window.location.hash = '#/session/' + w2.id;
  await show(await SessionView(w2.id)); await finishSet(95);
  const old = draft(); delete old.rev; mem.set(DRAFT, JSON.stringify(old));
  await show(await SessionView(w2.id)); await finishSet(100);
  ok(done() === '95,100', `every set is there and the next one saves (${done()})`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
