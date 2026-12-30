// 2026-12-30: what somebody using the app for the first time ran into.
// Every numbered group was seen FAILING on 3993db1 before its fix.
//
//   node tests/newuser-1230.test.mjs            (needs jsdom)
//   ROOT_DIR=<another checkout> ...             runs it against other code
//   ONLY=2,3 ...                                runs some groups
import { JSDOM } from 'jsdom';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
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
const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;

const ROOT = process.env.ROOT_DIR ? pathToFileURL(process.env.ROOT_DIR + '/').href : new URL('../', import.meta.url).href;
const BASE = ROOT + 'js/';
const { BUILT_IN_EXERCISES } = await import(BASE + 'exercises.js');
const { store } = await import(BASE + 'store.js');
const D = await import(BASE + 'session-draft.js');
const ui = await import(BASE + 'ui.js');
const { SessionView } = await import(BASE + 'views-session.js');
const { ProfileView } = await import(BASE + 'views-profile.js');
const { openOnboarding } = await import(BASE + 'onboarding.js');

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); c ? pass++ : fail++; };
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const app = document.getElementById('app');
const clear = () => {
  document.querySelectorAll('.sheet-backdrop, .sheet, .toast, .ob-overlay').forEach((n) => n.remove());
  app.replaceChildren();
  D.clearDraft();
};
const group = async (name, fn) => {
  if (only && !only.includes(name)) return;
  clear();
  try { await fn(); } catch (e) { ok(false, `${name} threw: ${e.stack.split('\n').slice(0, 3).join(' ')}`); }
  clear();
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (n = 2) => { for (let i = 0; i < n; i++) { await wait(25); skew += 450; } };
const btn = (root, re) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()) && !b.closest('[hidden]'));
const press = async (b, n) => { if (!b) throw new Error('no such button'); b.click(); await settle(n); };
const draft = () => D.loadDraft();
const sheetText = () => [...document.querySelectorAll('.sheet')].map((s) => s.textContent).join(' ');
const toastText = () => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' ');
const fire = (box, type) => box.dispatchEvent(new window.Event(type, { bubbles: true }));
const id = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n).id;
const ex = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n);

/* ---------- 1. "A new version is ready" only when a file really changed ---------- */
await group('1', async () => {
  const ORIGIN = 'https://timothyhadfield.github.io';
  const abs = (u) => new URL(typeof u === 'string' ? u : u.url, ORIGIN + '/app/').href;
  // GitHub's servers date one deploy seconds apart, and the ETag holds that date.
  const server = { etag: '"6950a1c2-3f1"', mod: 'Mon, 28 Dec 2026 04:11:14 GMT', build: 'one' };
  const kept = new Map();
  /** A real Response: its body can be read once, as in a browser. */
  const reply = (r) => {
    const res = new Response(r.body, { headers: r.headers });
    Object.defineProperty(res, 'type', { value: 'basic' });
    const clone = res.clone.bind(res);
    res.clone = () => { const c = clone(); Object.defineProperty(c, 'type', { value: 'basic' }); return c; };
    return res;
  };
  const cache = {
    async match(u) { const r = kept.get(abs(u)); return r && reply(r); },
    async put(u, res) { kept.set(abs(u), { body: await res.text(), headers: Object.fromEntries(res.headers) }); },
    async add(u) { await this.put(u, await ctx.fetch(u)); },
  };
  const listeners = {};
  const posted = [];
  const ctx = {
    self: {
      location: new URL(ORIGIN + '/app/sw.js'),
      addEventListener: (t, fn) => { listeners[t] = fn; },
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (m) => posted.push(m) }] },
      registration: { scope: ORIGIN + '/app/', unregister: async () => {} },
    },
    caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    fetch: async (req) => {
      const url = abs(req);
      await wait(1);
      return reply({ body: `// ${url} build ${server.build}`, headers: { etag: server.etag, 'last-modified': server.mod } });
    },
    Request: class { constructor(url, init = {}) { this.url = abs(url); this.cache = init.cache; this.method = 'GET'; this.mode = init.mode || 'cors'; this.destination = ''; } },
    Response, URL, console, Promise, Date, setTimeout, clearTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL(ROOT + 'sw.js'), 'utf8'), ctx);
  let p; listeners.install({ waitUntil: (x) => { p = x; } }); await p;
  const load = async () => {
    let served;
    const held = [];
    listeners.fetch({ request: new ctx.Request('./js/app.js'), respondWith: (x) => { served = x; }, waitUntil: (x) => held.push(x) });
    const body = await (await served).text();
    await Promise.all(held);
    await wait(80);
    return body;
  };
  await load();
  ok(!posted.includes('assets-updated'), '1. nothing changed: no bar');
  Object.assign(server, { etag: '"6950a1c5-3f1"', mod: 'Mon, 28 Dec 2026 04:11:17 GMT' });
  await load();
  ok(!posted.includes('assets-updated'), '1. the same files from another of GitHub’s servers, 3 s apart: no bar');
  Object.assign(server, { etag: '"6950b000-3f1"', mod: 'Mon, 28 Dec 2026 05:11:14 GMT', build: 'two' });
  const body = await load();
  ok(/build one/.test(body), '1. a deploy: the page is still handed the whole old file');
  ok(posted.includes('assets-updated'), '1. ... and the bar comes up');
  ok(/build two/.test(await load()), '1. ... and the next load is the new build');
});

/* ---------- 2 and 3. limits on reps and body weight ---------- */
const BENCH = ex('Barbell Bench Press');
const typeIn = (box, v) => { box.focus(); box.value = String(v); fire(box, 'input'); box.blur(); };
await group('2', async () => {
  const make = (value, exercise = BENCH, field = 'reps') => {
    const got = [];
    const { node } = ui.stepper({ field, value, exercise, onChange: (v) => got.push(v) });
    app.replaceChildren(node);
    return { got, box: node.querySelector('.step-value') };
  };
  let s = make(8);
  typeIn(s.box, 99999);
  ok(s.box.value === '8' && !s.got.includes(99999), `2. 99999 reps is refused and the box goes back (${s.box.value})`);
  typeIn(s.box, 200);
  ok(s.box.value === '200' && s.got.at(-1) === 200, '2. 200 is taken');
  typeIn(s.box, 201);
  ok(s.box.value === '200', `2. 201 is not (${s.box.value})`);
  s.box.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  ok(s.box.value === '200', `2. nor is one more with the arrow key (${s.box.value})`);
  s.box.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  ok(s.box.value === '199', `2. and it steps down (${s.box.value})`);
  // A lift with no weight box really does go past 200.
  const jacks = BUILT_IN_EXERCISES.find((e) => (e.fields || []).includes('reps') && !e.fields.includes('weight'));
  s = make(20, jacks);
  typeIn(s.box, 500);
  ok(s.box.value === '500', `2. ${jacks.name}: 500 is taken (${s.box.value})`);
  typeIn(s.box, 99999);
  ok(s.box.value === '500', `2. ... and 99999 is not (${s.box.value})`);
  // Saved before the limit: shown as it is, never changed by being looked at.
  s = make(99999);
  s.box.focus(); s.box.blur();
  ok(s.box.value === '99999' && !s.got.some((v) => v !== 99999), `2. a 99999 already saved still shows (${s.box.value})`);
  typeIn(s.box, 9);
  ok(s.box.value === '9' && s.got.at(-1) === 9, '2. ... and can be put right');
});

const words = () => toastText();
await group('3', async () => {
  await store.saveSettings({ units: 'lbs' });
  const refused = await store.logBodyWeight(99999).then(() => false, () => true);
  ok(refused && !(await store.getBodyWeights()).some((r) => r.weight > 800), '3. the store takes no body weight of 99999');
  const show = async () => { app.replaceChildren(await ProfileView()); await settle(1); return app.querySelector('[aria-label^="Body weight"]'); };
  let box = await show();
  box.value = '99999';
  await press(btn(app, /weight/i));
  ok(/Enter a weight up to 800 lbs/.test(words()), `3. Body details says what it takes (${words()})`);
  ok(!(await store.getBodyWeights()).length, '3. ... and saves nothing');
  box.value = '185';
  await press(btn(app, /weight/i));
  ok((await store.getBodyWeights()).at(-1)?.weight === 185, '3. 185 is saved');
});
await group('3', async () => {
  const { setUnits } = await import(BASE + 'units.js');
  if (typeof setUnits !== 'function') return ok(false, '3. units.js has setUnits');
  setUnits('kg');
  app.replaceChildren(await ProfileView());
  app.querySelector('[aria-label^="Body weight"]').value = '400';
  await press(btn(app, /weight/i));
  ok(/Enter a weight up to 362 kg/.test(words()), `3. in kilograms too (${words()})`);
  setUnits('lbs');
});

/* ---------- 4. "Count them" counts every set on the screen ---------- */
const openSheetBtn = () => app.querySelector('.guide:not([hidden]) .guide-list') || app.querySelector('[title^="See every exercise"]');
const askSheet = () => [...document.querySelectorAll('.sheet')].find((s) => /not finished/.test(s.textContent));
const finishWorkout = async () => {
  await press(openSheetBtn());
  await press([...document.querySelectorAll('.sheet button')].find((b) => /^Finish workout/.test(b.textContent.trim())));
};
const setsOf = (rows) => rows.flatMap((s) => s.entries.flatMap((e) => e.sets));
async function save() {
  const had = new Set((await store.getSessions()).map((s) => s.id));
  const hadG = new Set((await store.getGuestSessions()).map((s) => s.id));
  await press(btn(app, /^Save workout/));
  await settle(12);
  return {
    mine: setsOf((await store.getSessions()).filter((s) => !had.has(s.id))),
    theirs: setsOf((await store.getGuestSessions()).filter((s) => !hadG.has(s.id))),
  };
}
const same = (sets, n, w, r) => sets.length === n && sets.every((s) => s.weight === w && s.reps === r);
const show = (sets) => sets.map((s) => `${s.weight}x${s.reps}`).join(', ') || 'none';
// A lift of its own each time: saving one gives it a history.
const NEW = ['Barbell Row', 'Lat Pulldown', 'Overhead Press', 'Leg Press', 'Lateral Raise', 'Machine Chest Press', 'Leg Extension', 'Seated Cable Row'].filter((n) => ex(n));
const openNew = async (view, sets = 3) => {
  const name = NEW.shift();
  if (!name) throw new Error('out of exercises');
  await store.saveSettings({ runnerView: view });
  const w = await store.saveWorkout({ name: 'First', exercises: [{ exerciseId: id(name), sets, notes: '' }] });
  app.replaceChildren(await SessionView(w.id));
  await settle(4);
  const e = draft().entries[0];
  if (e.hadHistory) throw new Error(`${name} has a history`);
  return w;
};
/** Set 1 by hand: 135 x 5, then Finished, which opens set 2. */
const firstSet = async (view) => {
  const boxes = () => (view === 'guide' ? [...app.querySelectorAll('.guide:not([hidden]) .steppers .step-value')]
    : [...app.querySelectorAll('.steppers .step-value')].filter((b) => !b.closest('.guide')));
  typeIn(boxes()[0], 135);
  await settle();
  typeIn(boxes()[1], 5);
  await settle();
  await press(view === 'guide' ? app.querySelector('.guide-next') : btn(app.querySelector('.set-list'), /^Finished/), 4);
};
for (const view of ['list', 'guide']) {
  for (const [what, n] of [['Count them', 3], ['Leave out', 1]]) {
    await group('4', async () => {
      await openNew(view);
      await firstSet(view);
      const s = draft().entries[0].sets;
      ok(s[0].done && s[0].weight === 135 && s[0].reps === 5, `4. ${view}: set 1 finished (${show(s)})`);
      await finishWorkout();
      ok(askSheet() && /2 sets not finished/.test(askSheet().textContent), `4. ${view}: 1 of 3 done, "2 sets not finished" (${sheetText().slice(0, 80)})`);
      await press(btn(askSheet(), new RegExp(`^${what}`)));
      const said = [...app.querySelectorAll('.save-stat')].map((x) => x.textContent).find((t) => /Sets/.test(t)) || '';
      const r = await save();
      ok(same(r.mine, n, 135, 5), `4. ${view}: "${what}" saves ${n} (${show(r.mine)})`);
      ok(said.includes(String(n)), `4. ${view}: and the save screen said ${n} (${said})`);
      ok(r.mine.every((x) => !('prefilled' in x) && !('done' in x)), `4. ${view}: nothing but numbers is stored`);
    });
  }
}
await group('4', async () => {
  // Somebody else in the workout, for whom it is a first time too.
  const w = await openNew('list', 4);
  const d = draft();
  d.guestNames = ['Sam'];
  d.personMeta = { Sam: {} };
  d.others = [{ name: 'Sam', index: 0, entries: JSON.parse(JSON.stringify(d.entries)) }];
  Object.assign(d.entries[0].sets[0], { weight: 135, reps: 5, done: true, touched: true });
  Object.assign(d.others[0].entries[0].sets[0], { weight: 95, reps: 8, done: true, touched: true });
  delete d.entries[0].sets[0].prefilled;
  delete d.others[0].entries[0].sets[0].prefilled;
  // One he skipped is one he said he is not doing.
  d.others[0].entries[0].sets[2].skipped = true;
  D.saveDraft(d);
  app.replaceChildren(await SessionView(w.id));
  await settle(4);
  await finishWorkout();
  ok(/You · 3 sets/.test(sheetText()) && /Sam · 2 sets/.test(sheetText()), `4. two people: each one's own number (${sheetText().slice(0, 110)})`);
  for (let i = 0; i < 2; i++) await press([...askSheet().querySelectorAll('button')].filter((b) => /^Count them/.test(b.textContent.trim()))[i]);
  const r = await save();
  ok(same(r.mine, 4, 135, 5) && same(r.theirs, 3, 95, 8), `4. ... and that many saved, a skipped one never (${show(r.mine)} | ${show(r.theirs)})`);
});
await group('4', async () => {
  // Nobody did a set of the second lift: the app's guess is not theirs.
  const entry = (sets) => ({ exerciseId: BENCH.id, fields: ['weight', 'reps'], hadHistory: false, seen: true, sets });
  const d = { entries: [entry([{ weight: 135, reps: 5, done: true }]), entry([{ weight: 0, reps: 10, prefilled: true }, { weight: 0, reps: 10, prefilled: true }])] };
  D.answerUnfinished(d, null, 'keep');
  ok(!D.unfinishedPeople(d).length && D.savedSetCount(d) === 1, '4. a guess with no set of yours above it is never counted');
});

/* ---------- 5. a birth year that is ignored does not look accepted ---------- */
const YEAR = new Date().getFullYear();
const RANGE = new RegExp(`Enter a birth year from ${YEAR - 120} to ${YEAR - 5}`);
await group('5', async () => {
  for (const bad of [YEAR - 2, 3000, 1850]) {
    await store.saveProfile({ birthYear: YEAR - 30 });
    clear();
    app.replaceChildren(await ProfileView());
    const box = app.querySelector('input[placeholder="e.g. 1994"]');
    box.value = String(bad);
    fire(box, 'change');
    await settle(3);
    ok(RANGE.test(words()), `5. ${bad}: says which years it takes (${words()})`);
    ok((await store.getProfile()).birthYear === YEAR - 30, `5. ${bad}: and the year on file stays`);
  }
  const box = app.querySelector('input[placeholder="e.g. 1994"]');
  box.value = '';
  fire(box, 'change');
  await settle(3);
  ok(!(await store.getProfile()).birthYear, '5. blank still clears it');
  // One saved before this check.
  await store.saveSettings({ birthYear: YEAR - 2 });
  app.replaceChildren(await ProfileView());
  ok(RANGE.test(app.textContent), '5. a year already saved that gives no age says so under the box');
  await store.saveProfile({ birthYear: null });
});
await group('5', async () => {
  openOnboarding({ onDone: () => {} });
  await wait(60);
  const cur = () => document.querySelector('.ob-screen.is-current');
  const title = () => (cur().querySelector('.ob-q, .ob-title') || {}).textContent || '';
  [...cur().querySelectorAll('.ob-choice')].find((b) => /Just log workouts/.test(b.textContent)).click();
  await wait(400);
  const next = () => [...cur().querySelectorAll('button')].find((b) => /^(Next|Done|Continue)/.test(b.textContent.trim()));
  ok(/About you/.test(title()), `5. About you (${title()})`);
  const [year, weight] = cur().querySelectorAll('input');
  const put = (box, v) => { box.value = String(v); fire(box, 'input'); };
  put(year, YEAR - 2);
  next().click();
  await wait(400);
  ok(RANGE.test(words()) && cur() && /About you/.test(title()), `5. first questions: ${YEAR - 2} is asked again (${words()})`);
  if (!cur()) return;
  document.querySelectorAll('.toast').forEach((n) => n.remove());
  put(year, YEAR - 30);
  put(weight, 99999);
  next().click();
  await wait(400);
  ok(/Enter a weight up to 800 lbs/.test(words()) && cur() && /About you/.test(title()), `3. first questions: 99999 lbs is asked again (${words()})`);
  if (!cur()) return;
  put(weight, 185);
  next().click();
  await wait(500);
  const prof = await store.getProfile();
  ok(prof.birthYear === YEAR - 30 && prof.bodyWeight === 185, `5. and good answers go through (${prof.birthYear}, ${prof.bodyWeight})`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
