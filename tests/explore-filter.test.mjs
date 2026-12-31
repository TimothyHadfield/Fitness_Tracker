// 2026-12-31: filter the ready-made programs by days a week, level and equipment.
// Seen FAILING on 50d66da before it was built.
//
//   node tests/explore-filter.test.mjs          (needs jsdom)
import { JSDOM } from 'jsdom';
import { pathToFileURL } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/#/explore', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['document', 'location', 'history', 'Node']) globalThis[k] = window[k];
globalThis.window = window;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();

const BASE = process.env.JS_DIR ? pathToFileURL(process.env.JS_DIR + '/').href : new URL('../js/', import.meta.url).href;
const { PRESET_SYSTEMS, presetEquipment } = await import(BASE + 'preset-systems.js');
const { ExploreView } = await import(BASE + 'views-workouts.js');
let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); c ? pass++ : fail++; };

const app = document.getElementById('app');
const show = async () => app.replaceChildren(await ExploreView());
const chips = () => [...app.querySelectorAll('.explore-filter .chip')];
const chip = (t) => chips().find((c) => c.textContent === t);
const names = () => [...app.querySelectorAll('.list .row-rated')].filter((r) => !r.hidden)
  .map((r) => PRESET_SYSTEMS.find((p) => r.querySelector('.row-title').textContent.startsWith(p.name)).id);
const want = (fn) => PRESET_SYSTEMS.filter(fn).map((p) => p.id);
const same = (a, b) => a.length > 0 && a.join() === b.join();
const tap = (t) => { const c = chip(t); if (!c) throw new Error(`no "${t}" chip`); c.click(); };

try {
  await show();
  ok(names().length === PRESET_SYSTEMS.length, 'nothing lit: every program is listed');
  const words = chips().map((c) => c.textContent);
  ok(words.join() === '3 days,4 days,6 days,Beginner,Intermediate,Advanced,No equipment,Dumbbells,Full gym', `the options come from the programs themselves (${words})`);
  ok(chips().every((c) => c.tagName === 'BUTTON' && c.getAttribute('aria-pressed') === 'false'), 'every option is a button that is lit or not lit');
  const order = [...app.querySelectorAll('.explore-filter, .list')];
  ok(order[0].classList.contains('explore-filter'), 'they sit above the list');

  const before = chips();
  tap('3 days');
  ok(chip('3 days').getAttribute('aria-pressed') === 'true', 'a tap lights it');
  ok(same(names(), want((p) => p.daysPerWeek === 3)), `3 days: only those (${names()})`);
  ok(chips().every((c, i) => c === before[i]), 'the options stay the same buttons, in place');
  tap('4 days');
  ok(same(names(), want((p) => p.daysPerWeek === 3 || p.daysPerWeek === 4)), 'two of the same kind: either');
  tap('Dumbbells');
  ok(same(names(), want((p) => p.daysPerWeek < 5 && presetEquipment(p) !== 'Full gym')), 'a different kind as well: both must fit');
  tap('Dumbbells'); tap('3 days'); tap('4 days');
  ok(names().length === PRESET_SYSTEMS.length && chips().every((c) => c.getAttribute('aria-pressed') === 'false'), 'tapped again: unlit, and everything is back');
  tap('Beginner');
  ok(same(names(), want((p) => p.level === 'Beginner' || p.level === 'Any')), 'a program for any level fits every level');
  tap('Beginner');

  // What can be done with what is there, not only the programs labelled with it.
  const need = (...g) => want((p) => g.includes(presetEquipment(p)));
  tap('Full gym');
  ok(names().length === PRESET_SYSTEMS.length, `a full gym can do every program (${names().length} of ${PRESET_SYSTEMS.length})`);
  tap('Full gym'); tap('Dumbbells');
  ok(same(names(), need('Dumbbells', 'No equipment')), `dumbbells: also the ones that need nothing (${names()})`);
  tap('Dumbbells'); tap('No equipment');
  ok(same(names(), need('No equipment')), `no equipment: only those (${names()})`);
  tap('No equipment');

  tap('6 days'); tap('No equipment');
  ok(names().length === 0, 'nothing fits: no rows');
  const none = app.querySelector('.explore-none');
  ok(none && !none.hidden && /No program fits/.test(none.textContent), 'and it says so');
  // Leaving for a program and coming back keeps the choice.
  await show();
  ok(names().length === 0 && chip('6 days').getAttribute('aria-pressed') === 'true', 'coming back to the list keeps what was lit');
  app.querySelector('.explore-none button').click();
  ok(names().length === PRESET_SYSTEMS.length && app.querySelector('.explore-none').hidden && chips().every((c) => c.getAttribute('aria-pressed') === 'false'), 'Clear brings every program back');
  ok(PRESET_SYSTEMS.every((p) => p.daysPerWeek > 0 && p.level && presetEquipment(p)), 'every program has all three facts');
} catch (e) { ok(false, `threw: ${e.stack.split('\n').slice(0, 2).join(' ')}`); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
