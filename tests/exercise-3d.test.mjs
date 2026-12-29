// The 3D figures (2026-12-29).   node tests/exercise-3d.test.mjs   (needs jsdom)
//
// What is pinned: the table is real on both sides and every file it needs is in
// the repo (a forgotten `node tools/build-exercise-3d.mjs` fails here); nothing
// 3D is named outside the viewer; the name is the button; no WebGL and a broken
// load each end in one line; the phone's Back closes it without moving the
// route; and the worker keeps a figure for good, bounded, away from the shell.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { JSDOM } from 'jsdom';

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fails++; };
const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root));

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  url: 'http://localhost/#/session/x', pretendToBeVisual: true,
});
const { window } = dom;
Object.assign(globalThis, {
  window, document: window.document, location: window.location, history: window.history, Node: window.Node,
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  ResizeObserver: class { observe() {} disconnect() {} },
  localStorage: window.localStorage, sessionStorage: window.sessionStorage,
  MutationObserver: window.MutationObserver, HTMLElement: window.HTMLElement,
});
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const { MOVES, DROP_MISTAKES, moveFor } = await import(new URL('js/exercise-moves.js', root));
const { LIFTS, FILES } = await import(new URL('js/exercise-3d-data.js', root));
const { BUILT_IN_EXERCISES } = await import(new URL('js/exercises.js', root));
const { exerciseLabel, closeSurfaces } = await import(new URL('js/ui.js', root));

/* ---------- the table ---------- */
{
  const ids = new Set(BUILT_IN_EXERCISES.map((e) => e.id));
  const lost = Object.keys(MOVES).filter((id) => !ids.has(id));
  ok(Object.keys(MOVES).length >= 20 && !lost.length, `every listed exercise is in the library (${Object.keys(MOVES).length}; missing: ${lost.join(', ') || 'none'})`);
  const figures = new Set(Object.values(MOVES));
  const noData = [...figures].filter((f) => !LIFTS[f]);
  const extra = Object.keys(LIFTS).filter((f) => !figures.has(f));
  ok(!noData.length && !extra.length, `the built data matches the table (run tools/build-exercise-3d.mjs: ${[...noData, ...extra].join(', ') || 'in step'})`);
  ok(Object.values(LIFTS).every((l) => l.muscles.length && l.shares.length === l.muscles.length && Math.max(...l.shares) > 0),
     'every figure names its muscles, with a share each');
  ok(Object.entries(DROP_MISTAKES).every(([f, bad]) => LIFTS[f].mistakes.every(([m]) => !bad.includes(m))),
     'a mistake that looked wrong is not offered');
  ok(moveFor({ id: 'constructor' }) === null && moveFor(null) === null && moveFor({ id: 'nope' }) === null,
     'an exercise with no figure answers null');
}

/* ---------- the files ---------- */
{
  const have = [];
  const walk = (d) => { for (const e of readdirSync(new URL('exercise-3d/' + d, root), { withFileTypes: true })) {
    if (e.isDirectory()) walk(d + e.name + '/'); else have.push(d + e.name);
  } };
  walk('');
  const texts = ['LICENSES.txt', 'equipment/gym3d-LICENSE.txt'];
  const unlisted = have.filter((f) => !FILES[f] && !texts.includes(f));
  const missing = [...Object.keys(FILES), ...texts].filter((f) => !have.includes(f));
  ok(!unlisted.length && !missing.length, `exercise-3d/ holds exactly the listed files (${have.length}; wrong: ${[...unlisted, ...missing].slice(0, 5).join(', ') || 'none'})`);
  const moved = Object.entries(FILES).filter(([f, h]) => createHash('sha256').update(read('exercise-3d/' + f)).digest('hex').slice(0, 8) !== h);
  ok(!moved.length, `every version stamp matches its file (${moved.map(([f]) => f).slice(0, 3).join(', ') || 'all'})`);

  // The player asks for what each clip's own header names.
  const gaps = [];
  for (const f of Object.keys(LIFTS)) for (const sex of ['male', 'female']) {
    const path = `clips/${f}-${sex}.bin`;
    if (!FILES[path]) { gaps.push(path); continue; }
    const b = read('exercise-3d/' + path);
    const h = JSON.parse(b.subarray(8, b.readUInt32LE(4)).toString('utf8'));
    const names = [h.prop, h.stationary, ...(h.pieces || []).map((p) => p[0]), ...(h.rigid || [])].filter(Boolean).map((n) => 'equipment/' + n);
    for (const n of ['rigs/' + h.rig, ...names]) for (const x of ['.json', '.bin']) if (!FILES[n + x]) gaps.push(n + x);
    for (const [id] of LIFTS[f].mistakes) if (!h.guides || !h.guides[id]) gaps.push(`${path} has no mistake ${id}`);
  }
  ok(!gaps.length, `every clip has its body, equipment and mistakes (${gaps.slice(0, 4).join(', ') || 'complete'})`);
  const mb = have.reduce((n, f) => n + statSync(new URL('exercise-3d/' + f, root)).size, 0) / 1048576;
  ok(mb < 200, `the figures stay well inside what GitHub Pages allows (${mb.toFixed(1)} MB)`);

  const lic = read('exercise-3d/LICENSES.txt').toString('utf8');
  ok(/Mustafa Cihat Aykaş/.test(lic) && /devteamdrew/.test(lic) && /three\.js authors/.test(lic), 'all three licences are there, letters intact');
}

/* ---------- nothing loads early ---------- */
{
  const names = readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js'));
  const eager = names.filter((f) => !['exercise-3d.js', 'exercise-3d-data.js'].includes(f)
    && /(from|^import)\s*['"]\.\/exercise-3d/m.test(read('js/' + f).toString('utf8')));
  ok(!eager.length, `no screen imports the viewer up front (${eager.join(', ') || 'none'})`);
  const sw = read('sw.js').toString('utf8');
  ok(!/'\.\/exercise-3d\//.test(sw), 'no figure file is in the precache');
}

/* ---------- the name is the button ---------- */
const squat = BUILT_IN_EXERCISES.find((e) => e.id === 'back-squat--quads');
const none = { id: 'my-own-lift', name: 'My Own Lift' };
{
  const b = exerciseLabel({ exercise: squat, tag: 'h2', className: 'session-ex-name' });
  ok(b.tagName === 'BUTTON' && b.querySelector('h2.session-ex-name').textContent === 'Back Squat', 'a lift with a figure: its name is a button');
  ok(b.getAttribute('aria-label') === 'Show Back Squat in 3D', 'and says what it opens');
  ok(exerciseLabel({ exercise: squat, inControl: true }).tagName === 'SPAN', 'inside a row it stays plain text');
  const plain = exerciseLabel({ exercise: none, tag: 'h2' });
  ok(plain.tagName === 'H2' && plain.textContent === 'My Own Lift' && !plain.children.length, 'no figure: the plain name, unchanged');
}

/* ---------- open, fail, close ---------- */
{
  const app = document.getElementById('app');
  const runner = document.createElement('input'); runner.value = '185';
  const btn = exerciseLabel({ exercise: squat });
  app.append(runner, btn);
  let hashes = 0; window.addEventListener('hashchange', () => { hashes++; });
  history.replaceState({ navIndex: 4 }, '');
  const before = history.length;
  const opened = async () => { for (let i = 0; i < 100 && !document.querySelector('.ex3d'); i++) await wait(20); await wait(60); return document.querySelector('.ex3d'); };

  window.HTMLCanvasElement.prototype.getContext = () => null;
  btn.click();
  let v = await opened();
  ok(Boolean(v) && v.getAttribute('role') === 'dialog' && /Back Squat/.test(v.textContent), 'tapping it opens the viewer with the name on it');
  ok(/can’t show 3D/.test(v.querySelector('.ex3d-msg').textContent), 'no WebGL: it says so');
  ok(/Quads/.test(v.querySelector('.ex3d-caption').textContent), 'and still names the muscles');
  ok(history.length === before + 1 && history.state.navIndex === 4 && history.state.ex3d === true, 'one history entry, carrying the app’s own state');

  const [good, bad] = v.querySelectorAll('.seg');
  bad.click();
  ok(bad.getAttribute('aria-selected') === 'true' && good.getAttribute('aria-selected') === 'false'
     && v.querySelector('.ex3d-mistake').textContent === LIFTS['barbell-squat'].mistakes[0][2], 'Mistakes shows the first one');
  v.querySelector('[aria-label="Next mistake"]').click();
  ok(v.querySelector('.ex3d-mistake').textContent === LIFTS['barbell-squat'].mistakes[1][2], 'the arrow goes to the next');
  good.click(); bad.click();
  ok(v.querySelector('.ex3d-mistake').textContent === LIFTS['barbell-squat'].mistakes[1][2], 'and the switch comes back to it');

  history.back();
  await wait(120);
  ok(!document.querySelector('.ex3d'), 'the phone’s Back closes it');
  ok(hashes === 0 && location.hash === '#/session/x' && history.state.navIndex === 4, 'with no route change');
  ok(runner.isConnected && runner.value === '185', 'and what was typed underneath is untouched');

  // A broken GPU: something answers getContext, and then nothing works.
  window.HTMLCanvasElement.prototype.getContext = () => ({ getExtension: () => null });
  const warn = console.warn; const err = console.error; console.warn = () => {}; console.error = () => {};
  btn.click();
  v = await opened();
  for (let i = 0; i < 100 && !/didn’t load/.test(v.textContent); i++) await wait(20);
  ok(/didn’t load/.test(v.querySelector('.ex3d-msg').textContent) && /Try again/.test(v.textContent), 'a load that fails says so, and offers another go');
  v.querySelector('.ex3d-close').click();
  await wait(120);
  ok(!document.querySelector('.ex3d') && !history.state.ex3d && hashes === 0, 'the ✕ closes it and takes its history entry with it');

  btn.click(); v = await opened();
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(120);
  ok(!document.querySelector('.ex3d') && !history.state.ex3d, 'so does Escape');

  btn.click(); v = await opened();
  closeSurfaces();
  ok(!document.querySelector('.ex3d'), 'and a route change puts it away');
  console.warn = warn; console.error = err;
}

/* ---------- the worker ---------- */
{
  const ORIGIN = 'https://example.test';
  const listeners = {}; const boxes = new Map(); const net = []; const dropped = [];
  const box = (n) => { if (!boxes.has(n)) boxes.set(n, new Map()); const m = boxes.get(n); return {
    match: async (u) => m.get(String(u.url || u)), put: async (u, r) => { m.set(String(u.url || u), r); },
    keys: async () => [...m.keys()].map((url) => ({ url })), delete: async (u) => m.delete(String(u.url || u)), add: async () => {},
  }; };
  let online = true;
  const ctx = {
    self: { location: new URL(ORIGIN + '/app/sw.js'), addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] }, registration: { unregister: async () => {} } },
    caches: { open: async (n) => box(n), keys: async () => [...boxes.keys(), 'fitness-tracker-v0'], delete: async (n) => { dropped.push(n); return boxes.delete(n); } },
    fetch: async (r) => { net.push(r.url); if (!online) throw new Error('offline'); return { ok: true, type: 'basic', headers: new Map(), clone() { return this; }, from: r.url }; },
    Request: class { constructor(url) { this.url = url; } }, Response: { error: () => ({ error: true }) }, URL, console, Promise, Date,
  };
  vm.createContext(ctx); vm.runInContext(read('sw.js').toString('utf8'), ctx);
  const ask = async (path) => {
    let res; const more = [];
    listeners.fetch({ request: { url: `${ORIGIN}/app/exercise-3d/${path}`, method: 'GET', mode: 'cors' }, respondWith: (p) => { res = p; }, waitUntil: (p) => more.push(p) });
    const out = await res; await Promise.all(more); return out;
  };
  const held = () => [...(boxes.get('exercise-3d-v1') || new Map()).keys()].map((k) => k.split('/exercise-3d/')[1]);

  await ask('clips/a-male.bin?v=1'); await ask('clips/a-male.bin?v=1');
  ok(net.length === 1, 'a figure file is asked of the network once');
  online = false;
  const again = await ask('clips/a-male.bin?v=1');
  ok(again && again.ok && net.length === 1, 'and shows with no signal after that');
  online = true;
  await ask('clips/a-male.bin?v=2');
  ok(held().join() === 'clips/a-male.bin?v=2', 'a new version replaces the old one');
  await ask('player.js?v=9&try=2');
  ok(held().includes('player.js?v=9'), 'a second try is kept under the plain address');
  await ask('rigs/r.bin?v=1');
  for (let i = 0; i < 230; i++) await ask(`clips/n${i}.bin?v=1`);
  ok(held().length === 202, `the cache is bounded (${held().length} files)`);
  ok(held().includes('player.js?v=9') && held().includes('rigs/r.bin?v=1') && !held().includes('clips/n0.bin?v=1') && held().includes('clips/n229.bin?v=1'),
     'the oldest lifts go first, never the player or a body');
  let p; listeners.activate({ waitUntil: (x) => { p = x; } }); await p;
  ok(boxes.has('exercise-3d-v1') && dropped.includes('fitness-tracker-v0'), 'an app update keeps the figures');
}

console.log(`\n${fails ? fails + ' FAILED' : 'all passed'}`);
process.exit(fails ? 1 : 0);
