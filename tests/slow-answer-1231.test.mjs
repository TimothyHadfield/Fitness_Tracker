// A slow answer never lands on whoever happens to be on screen (2026-12-31).
//
//   node tests/slow-answer-1231.test.mjs      (needs jsdom, like render.test.mjs)
//
// Swapping or adding an exercise in a group workout reads a friend's shared
// history from the network first. Tapping another person while it loaded wrote
// the new exercise over THAT person's list: their finished sets were gone, and
// the person who asked for the swap never got it.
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
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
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
const { store, social } = await import(BASE + 'store.js');
const { SessionView } = await import(BASE + 'views-session.js');

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); c ? pass++ : fail++; };
const byName = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(30);
const app = () => document.getElementById('app');
const DRAFT = 'ftrack:v1:draftSession';
const draft = () => JSON.parse(localStorage.getItem(DRAFT) || '{}');
const buttons = (root, words) => [...root.querySelectorAll('button')].filter((b) => words.test(b.textContent.trim()));
const topSheet = () => [...document.querySelectorAll('.sheet')].pop();
const killSheets = () => document.querySelectorAll('.sheet-backdrop').forEach((n) => n.remove());
const who = () => {
  const c = [...app().querySelectorAll('.person-chip')].find((b) => b.getAttribute('aria-pressed') === 'true');
  return c ? c.textContent.trim() : null;
};
const tap = async (name) => {
  if (who() !== name) [...app().querySelectorAll('.person-chip')].find((b) => b.textContent.trim() === name).click();
  await settle();
};
async function mount(viewPromise) {
  app().replaceChildren(await viewPromise);
  await settle(); await settle();
}
async function addGuest(name) {
  app().querySelector('.person-add').click();
  await settle(); await settle();
  buttons(topSheet(), /Someone new/)[0].click();
  await settle();
  topSheet().querySelector('input').value = name;
  buttons(topSheet(), /^Add$/)[0].click();
  await settle(); await settle();
  killSheets();
}
const finishOpen = async (weight) => {
  const box = app().querySelector('.set-open .step-value');
  box.value = String(weight);
  box.dispatchEvent(new window.Event('blur', { bubbles: false }));
  await settle();
  app().querySelector('.set-open').closest('.set-item').querySelector('.set-done-btn').click();
  await settle();
};
const entriesOf = (name) => {
  const d = draft();
  if ((d.forName ?? null) === name) return d.entries;
  return ((d.others || []).find((o) => (o.name ?? null) === name) || {}).entries || [];
};
const said = (name) => entriesOf(name).map((e) => `${e.exerciseName} [${e.sets
  .map((s) => `${s.weight ?? '-'}x${s.reps ?? '-'}${s.done ? '*' : ''}`).join(' ')}]`).join(' + ');
const names = (name) => entriesOf(name).map((e) => e.exerciseName).join(' + ');
const has = (name, ex, weight) => entriesOf(name).some((e) => e.exerciseName === ex
  && e.sets.some((s) => s.done && s.weight === weight));

/* Rae has an account: her history is the shape `social.friend()` hands back
 * from her published copy, over a connection as slow as `delay`. */
let delay = 0;
const HER = {
  activity: [{
    id: 's-rae-1', date: '2026-12-22', name: 'Pull', startedAt: '2026-12-22T17:05:00.000Z',
    entries: [
      { exerciseId: byName('Pendlay Row').id, name: 'Pendlay Row', sets: [{ weight: 90, reps: 10 }, { weight: 90, reps: 9 }] },
      { exerciseId: byName('Chest-Supported Dumbbell Row').id, name: 'Chest-Supported Dumbbell Row', sets: [{ weight: 30, reps: 12 }] },
    ],
  }],
  benchmarks: [],
};
social.friend = async () => { await sleep(delay); return { doc: structuredClone(HER) }; };

const LOAD = 350;            // the slow read
const LANDED = LOAD * 3;     // long enough for every read of one change

async function start(exercises) {
  killSheets();
  localStorage.removeItem(DRAFT);
  delay = 0;
  const w = await store.saveWorkout({
    name: 'Pull day', exercises: exercises.map((n) => ({ exerciseId: byName(n).id, sets: 2, notes: '' })),
  });
  await mount(SessionView(w.id));
  await addGuest('Rae');
  const d = draft();
  d.personMeta = { Rae: { uid: 'rae-uid' } };
  localStorage.setItem(DRAFT, JSON.stringify(d));
  await mount(SessionView(w.id));
}
async function pickSwap(words) {
  buttons(app(), /^Swap$/)[0].click();
  await sleep(120);
  const row = [...topSheet().querySelectorAll('button.row')].find((b) => !words || words.test(b.textContent));
  const got = row.querySelector('.row-title').textContent.trim();
  row.click();
  await settle();
  return got;
}
const undoBtn = () => buttons(document.body, /^Undo$/).pop();

/* ============ 1. the control: nobody taps anything ============ */
{
  await start(['Pendlay Row']);
  await tap('Rae');
  await finishOpen(95);
  await tap('You');
  delay = LOAD;
  const to = await pickSwap();
  await sleep(LANDED);
  ok(names(null) === to, `nobody switches: You are on the new lift (${said(null)})`);
  ok(has('Rae', 'Pendlay Row', 95) && names('Rae') === `Pendlay Row + ${to}`,
     `and Rae keeps her set and gets the new lift after it (${said('Rae')})`);
}

/* ============ 2. the finding: Rae is tapped while the swap loads ============ */
{
  await start(['Pendlay Row']);
  await tap('Rae');
  await finishOpen(95);
  await tap('You');
  delay = LOAD;
  const to = await pickSwap();
  await tap('Rae');
  ok(who() === 'Rae', 'setup: Rae is on screen while the swap loads');
  await sleep(LANDED);
  ok(has('Rae', 'Pendlay Row', 95), `🚨 Rae's finished 95 is still there (${said('Rae')})`);
  ok(names('Rae') === `Pendlay Row + ${to}`, 'her new lift comes once, after it');
  ok(names(null) === to, `🚨 and the swap landed on You (${said(null)})`);
  ok(who() === 'Rae', 'the screen stays on Rae');

  undoBtn().click();
  await settle();
  ok(names(null) === 'Pendlay Row' && names('Rae') === 'Pendlay Row' && has('Rae', 'Pendlay Row', 95),
     `Undo from her screen puts both back, her set kept (${said(null)} | ${said('Rae')})`);
}

/* ============ 3. the same, when You had a finished set too (the split) ============ */
{
  await start(['Pendlay Row', 'Barbell Curl']);
  await tap('You');
  await finishOpen(155);
  await tap('You');
  delay = LOAD;
  const to = await pickSwap();
  await tap('Rae');
  await sleep(LANDED);
  ok(has(null, 'Pendlay Row', 155) && names(null) === `Pendlay Row + ${to} + Barbell Curl`,
     `🚨 split: your 155 stays and the new lift follows it (${said(null)})`);
  ok(names('Rae') === `${to} + Barbell Curl`, `Rae had done nothing, so hers is replaced (${said('Rae')})`);
  await tap('You');
  ok((app().querySelector('.session-ex-name') || {}).textContent.trim() === to, 'back on You, the new lift is the one open');
}

/* ============ 4. the exercises are reordered while it loads ============ */
{
  await start(['Pendlay Row', 'Barbell Curl', 'Lat Pulldown']);
  await tap('You');
  delay = LOAD;
  const to = await pickSwap();
  const strip = buttons(app(), /Exercises/)[0] || app().querySelector('[aria-label*="xercises"]');
  strip.click();
  await settle();
  const grip = topSheet().querySelectorAll('.reorder-row')[0].querySelector('button');
  grip.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await settle();
  ok(names(null) === 'Barbell Curl + Pendlay Row + Lat Pulldown', `setup: moved down one (${names(null)})`);
  await sleep(LANDED);
  ok(names(null) === `Barbell Curl + ${to} + Lat Pulldown`, `🚨 the lift you picked is the one swapped (${names(null)})`);
  ok(names('Rae') === `Barbell Curl + ${to} + Lat Pulldown`, `for Rae too (${names('Rae')})`);
}

/* ============ 5. the exercise is removed while it loads ============ */
{
  await start(['Pendlay Row', 'Barbell Curl']);
  await tap('You');
  delay = LOAD;
  await pickSwap();
  buttons(app(), /^Remove$/)[0].click();
  await settle();
  ok(names(null) === 'Barbell Curl', 'setup: removed for You');
  await sleep(LANDED);
  ok(names(null) === 'Barbell Curl' && names('Rae') === 'Barbell Curl',
     `🚨 the late swap changes nothing else (${names(null)} | ${names('Rae')})`);
}

/* ============ 6. a second pick before the first has landed: the last one wins ============ */
{
  await start(['Pendlay Row']);
  await tap('You');
  delay = LOAD;
  const first = await pickSwap();
  const second = await pickSwap(new RegExp(`^(?!.*${first}).*`));
  ok(first !== second, `setup: ${first}, then ${second}`);
  await sleep(LANDED * 2);
  ok(names(null) === second && names('Rae') === second, `the last pick is the one kept (${names(null)} | ${names('Rae')})`);
}

/* ============ 7. sets finished while it loads are kept ============ */
{
  await start(['Pendlay Row']);
  await tap('You');
  delay = LOAD;
  const to = await pickSwap();
  await finishOpen(150);
  await sleep(LANDED);
  ok(has(null, 'Pendlay Row', 150) && names(null) === `Pendlay Row + ${to}`, `your 150 is kept (${said(null)})`);
  ok((entriesOf(null)[1] || { sets: [] }).sets.length === 1, 'and the new lift has only the sets still left');
}

/* ============ 8. Add an exercise, then tap Rae while it loads ============ */
{
  await start(['Pendlay Row']);
  await tap('Rae');
  await finishOpen(95);
  await tap('You');
  delay = LOAD;
  const strip = buttons(app(), /Exercises/)[0] || app().querySelector('[aria-label*="xercises"]');
  strip.click();
  await settle();
  buttons(topSheet(), /Add an exercise/)[0].click();
  await sleep(120);
  const search = topSheet().querySelector('input[type="search"]');
  search.value = 'Lat Pulldown';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle();
  [...topSheet().querySelectorAll('button')].find((b) => /^Lat Pulldown/.test(b.textContent.trim())).click();
  killSheets();
  await tap('Rae');
  await sleep(LANDED);
  ok(names(null) === 'Pendlay Row + Lat Pulldown', `🚨 You get the added lift (${names(null)})`);
  ok(names('Rae') === 'Pendlay Row + Lat Pulldown', `🚨 and Rae gets it once (${names('Rae')})`);
  ok(has('Rae', 'Pendlay Row', 95), 'her set is untouched');
}

/* ============ 9. Equipment today, with a tap on Rae in the middle ============ */
{
  await start(['Pendlay Row', 'Barbell Curl']);
  await tap('Rae');
  await finishOpen(95);
  await tap('You');
  delay = LOAD;
  const strip = buttons(app(), /Exercises/)[0] || app().querySelector('[aria-label*="xercises"]');
  strip.click();
  await settle();
  buttons(topSheet(), /^Dumbbells$/)[0].click();
  await settle();
  killSheets();
  await tap('Rae');
  await sleep(LANDED * 2);
  const mine = entriesOf(null).map((e) => byName(e.exerciseName));
  ok(mine.length === 2 && mine.every((e) => e.equipment === 'Dumbbell'), `🚨 both of yours are dumbbell lifts now (${names(null)})`);
  ok(has('Rae', 'Pendlay Row', 95), `🚨 Rae's 95 is still there (${said('Rae')})`);
  ok(new Set(entriesOf('Rae').map((e) => e.exerciseId)).size === entriesOf('Rae').length, 'and no lift is in her list twice');
}

/* ============ 10. the same friend tapped twice while they load ============ */
{
  killSheets();
  localStorage.removeItem(DRAFT);
  delay = 0;
  const w = await store.saveWorkout({ name: 'Solo pull', exercises: [{ exerciseId: byName('Pendlay Row').id, sets: 2, notes: '' }] });
  await mount(SessionView(w.id));
  social.state = async () => ({ available: true, connections: [{ uid: 'rae-uid', name: 'Rae' }] });
  delay = LOAD;
  for (let i = 0; i < 2; i++) {
    app().querySelector('.person-add').click();
    await settle(); await settle();
    buttons(topSheet(), /^Rae/)[0].click();
    killSheets();
  }
  await sleep(LANDED);
  const d = draft();
  ok(d.guestNames.filter((n) => n === 'Rae').length === 1, `🚨 Rae is in the workout once (${d.guestNames.join(', ')})`);
  ok([d.forName, ...d.others.map((o) => o.name)].filter((n) => n === 'Rae').length === 1, 'with one list of sets');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
