// 2026-12-31: tap "Last time" during a workout, and "New best" when a set is
// finished. Every group was seen FAILING on 50d66da before it was built.
//
//   node tests/lookback.test.mjs                (needs jsdom)
//   JS_DIR=<another js folder> / ONLY=last,best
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
const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;

const BASE = process.env.JS_DIR ? pathToFileURL(process.env.JS_DIR + '/').href : new URL('../js/', import.meta.url).href;
const { BUILT_IN_EXERCISES } = await import(BASE + 'exercises.js');
const { store } = await import(BASE + 'store.js');
const D = await import(BASE + 'session-draft.js');
const { SessionView } = await import(BASE + 'views-session.js');

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); c ? pass++ : fail++; };
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const app = document.getElementById('app');
const clear = () => {
  document.querySelectorAll('.sheet-backdrop, .sheet, .toast, .help-pop').forEach((n) => n.remove());
  app.replaceChildren();
  D.clearDraft();
};
const group = async (name, fn) => {
  if (only && !only.includes(name)) return;
  try { await fn(); } catch (e) { ok(false, `${name} threw: ${e.stack.split('\n').slice(0, 3).join(' ')}`); }
  clear();
};
const settle = async (n = 2) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 25)); skew += 450; } };
const btn = (root, re) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()) && !b.closest('[hidden]'));
const press = async (b) => { if (!b) throw new Error('no such button'); b.click(); await settle(); };
const draft = () => D.loadDraft();
const sheets = () => [...document.querySelectorAll('.sheet')];
const sheetText = () => sheets().map((s) => s.textContent).join(' ').replace(/\s+/g, ' ');
const toastText = () => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' ');
function type(box, v) {
  box.focus();
  box.value = String(v);
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
}
const boxes = () => {
  const g = [...app.querySelectorAll('.guide:not([hidden]) .steppers .step-value')];
  return g.length ? g : [...app.querySelectorAll('.steppers .step-value')].filter((b) => !b.closest('.guide'));
};
const id = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n).id;
const [BENCH, OHP, LAT, PUSH] = ['Barbell Bench Press', 'Overhead Press', 'Lateral Raise', 'Push-Up'].map(id);
const ago = (n) => new Date(realNow() - n * 86400000).toISOString();
const row = (sets) => sets.map(([weight, reps]) => ({ weight, reps }));
const past = (n, workoutName, entries, more = {}) => ({
  workoutName, date: ago(n).slice(0, 10), startedAt: ago(n), finishedAt: ago(n), isBenchmark: false, ...more,
  entries: entries.map(([exerciseId, sets]) => ({ exerciseId, exerciseName: BUILT_IN_EXERCISES.find((e) => e.id === exerciseId).name, sets: row(sets) })),
});
// Seven bench days: the best (225 for 3) is older than the five the sheet lists.
const BENCH_DAYS = [
  [3, 'Push day', [[185, 5], [190, 4]]], [10, 'Push day', [[185, 5], [185, 5]]], [17, 'Upper', [[180, 5]]],
  [24, 'Push day', [[175, 5]]], [31, 'Push day', [[170, 5]]], [38, 'Push day', [[225, 2], [225, 3]]], [45, 'Push day', [[165, 5]]],
];
for (const [n, name, sets] of BENCH_DAYS) await store.saveSession(past(n, name, [[BENCH, sets], [PUSH, [[0, 20]]]]));

/** A workout opened for real, its draft then changed by `edit`, and reopened. */
async function open(exercises, { view = 'list', guests = [], edit } = {}) {
  clear();
  await store.saveSettings({ runnerView: view });
  const w = await store.saveWorkout({ name: 'Day', exercises: exercises.map((x) => ({ exerciseId: x.id || x, sets: x.sets || 3, notes: '', ...(x.more || {}) })) });
  await SessionView(w.id);
  await settle();
  const d = draft();
  for (const e of d.entries) { e.warmups = []; e.warmAuto = false; }
  if (guests.length) {
    d.guestNames = guests;
    d.personMeta = Object.fromEntries(guests.map((g) => [g, {}]));
    d.others = guests.map((name) => ({ name, index: 0, entries: JSON.parse(JSON.stringify(d.entries)) }));
  }
  if (view === 'guide') d.view = 'guide'; else delete d.view;
  if (edit) edit(d);
  D.saveDraft(d);
  app.replaceChildren(await SessionView(w.id));
  await settle();
  return w;
}
const did = (weight, reps = 5) => ({ weight, reps, done: true, touched: true });
const lastBtn = () => app.querySelector('.guide:not([hidden]) .last-time') || app.querySelector('.pane-scroll .last-time, .session-pane .last-time, .last-time');
const titleText = () => (document.querySelector('.sheet .sheet-head') || {}).textContent || '';
const rowsIn = () => [...document.querySelectorAll('.sheet .finish-ex')].map((r) => r.textContent.replace(/\s+/g, ' ').trim());

/* ---- 1. Tap "Last time" ------------------------------------------------ */
for (const view of ['list', 'guide']) {
  await group('last', async () => {
    const at = `last. ${view}`;
    await open([BENCH, OHP], { view });
    const b = lastBtn();
    ok(b && b.tagName === 'BUTTON' && /^Last time: 185/.test(b.textContent), `${at}: "Last time" is a button with the same words (${b && b.textContent})`);
    if (!b) return;
    // A number half typed: iOS keeps the box focused when a button is tapped.
    const box = boxes()[0];
    type(box, 192.5);
    const before = JSON.stringify(draft().entries.map((e) => e.sets.length));
    await press(b);
    ok(sheets().length === 1 && /Barbell Bench Press/.test(sheetText()), `${at}: opens one sheet for the lift`);
    const rows = rowsIn();
    ok(/^Best.*[^0-9]*225 lbs × 3$/.test(rows[0]), `${at}: the best comes first, with its set (${rows[0]})`);
    ok(rows.length === 6, `${at}: then the last five sessions (${rows.length - 1})`);
    ok(/3 days ago/.test(rows[1]) && /Push day/.test(rows[1]) && /185 lbs × 5/.test(rows[1]) && /190 lbs × 4/.test(rows[1]), `${at}: newest first, every set (${rows[1]})`);
    ok(/Upper/.test(rows[3]) && /180 lbs × 5/.test(rows[3]), `${at}: from any workout (${rows[3]})`);
    const s = draft().entries[0].sets[0];
    ok(s.weight === 192.5 && !s.done, `${at}: the number being typed is kept, and the set is still open (${s.weight})`);
    ok(JSON.stringify(draft().entries.map((e) => e.sets.length)) === before, `${at}: nothing else changed`);
    await press(document.querySelector('.sheet [aria-label="Close"]') || btn(sheets()[0], /close|done/i));
    ok(boxes()[0] && Number(boxes()[0].value) === 192.5, `${at}: and it is on screen when the sheet closes (${boxes()[0] && boxes()[0].value})`);
  });
}

await group('last', async () => {
  await open([PUSH, OHP]);
  await press(lastBtn());
  ok(/^Best.*× 20$/.test(rowsIn()[0]), `last. a lift with no weight: the best is the reps (${rowsIn()[0]})`);
  await open([OHP]);
  ok(!lastBtn(), 'last. a lift never done has nothing to tap');
});

await group('last', async () => {
  // Sam's own past sessions, on this phone, and never mine.
  await store.saveGuestSession({ ...past(5, 'Push day', [[BENCH, [[95, 8]]]]), guestName: 'Sam' });
  await open([BENCH], { guests: ['Sam'], edit: (d) => {
    const mine = { name: null, index: 0, entries: d.entries };
    const sam = d.others.shift();
    d.entries = sam.entries; d.forName = 'Sam'; d.others.unshift(mine);
    d.entries[0].hadHistory = true; d.entries[0].lastSummary = '95 lbs  × 8';
  } });
  await press(lastBtn());
  ok(/^Sam · Barbell Bench Press/.test(titleText()), `last. two people: the sheet names whose it is (${sheetText().slice(0, 60)})`);
  ok(/^Best.*95 lbs × 8$/.test(rowsIn()[0]) && rowsIn().length === 2 && !/185|225/.test(sheetText()), `last. ... and shows only theirs (${rowsIn().join(' | ')})`);
  clear();
  await open([BENCH], { guests: ['Sam'] });
  await press(lastBtn());
  ok(/^You · Barbell/.test(titleText()) && !/95 lbs/.test(sheetText()), 'last. ... and mine shows only mine');
});

await group('last', async () => {
  // The rows never arrive (a friend's shared history with no signal): what the
  // workout already holds is shown, and never anybody else's.
  const real = store.getGuestSessions;
  try {
    await open([BENCH], { guests: ['Rae'], edit: (d) => {
      const mine = { name: null, index: 0, entries: d.entries };
      const rae = d.others.shift();
      d.entries = rae.entries; d.forName = 'Rae'; d.others.unshift(mine);
      d.entries[0].hadHistory = true; d.entries[0].lastSummary = '65 lbs  × 8';
      store.getGuestSessions = () => new Promise(() => {});
    } });
    await press(lastBtn());
    ok(rowsIn().length === 1 && /Last time ?65 lbs × 8/.test(rowsIn()[0]), `last. history that never arrives still shows last time (${rowsIn().join(' | ')})`);
  } finally { store.getGuestSessions = real; }
});

/* ---- 2. "New best" when the set is finished ----------------------------- */
const marks = () => [...app.querySelectorAll('.set-list .set-item:not(.set-warm):not(.set-drop)')]
  .map((r, i) => (r.querySelector('.new-best:not([hidden])') ? i + 1 : null)).filter(Boolean).join();
const guideMarks = () => [...app.querySelectorAll('.guide .gs-row:not(.is-warm):not(.is-drop)')]
  .map((r, i) => (/new best/.test(r.getAttribute('aria-label')) ? i + 1 : null)).filter(Boolean).join();
const finishBtn = (i) => btn(app.querySelectorAll('.set-list .set-item:not(.set-warm):not(.set-drop)')[i], /^Finished/);
const editBtn = (i) => btn(app.querySelectorAll('.set-list .set-item:not(.set-warm):not(.set-drop)')[i], /^Edit/);
const fill = async (w, r) => { const [a, b] = boxes(); type(a, w); a.blur(); type(b, r); b.blur(); await settle(); };
const bestsOnFinishPage = () => [...app.querySelectorAll('.finish-pr')].map((n) => n.textContent.replace(/\s+/g, ' ')).join(' | ');
async function saveIt() {
  await press(btn(app, /^Finish workout/) || app.querySelector('.session-footer .good'));
  await settle();
  const w = btn(app, /^Save workout/);
  await press(w);
  await settle(12);
}

await group('best', async () => {
  await open([BENCH, OHP]);
  await fill(185, 5);
  await press(finishBtn(0));
  ok(marks() === '' && !/New best/.test(toastText()), `best. 185 × 5 again is not one (${marks()})`);
  await fill(230, 3);
  ok(marks() === '', 'best. typed and not finished: not yet');
  finishBtn(1).click();
  await new Promise((r) => setTimeout(r, 25));
  ok(marks() === '2', `best. 230 × 3 finished: set 2 says so at once (${marks()})`);
  ok(/New best · 230 lbs × 3/.test(toastText().replace(/\s+/g, ' ')), `best. ... and is said once out loud (${toastText()})`);
  const t = document.querySelector('.toast');
  ok(t && t.classList.contains('toast-through') && !t.querySelector('button'), 'best. ... in a note a finger goes straight through');
  ok(boxes().length === 2 && draft().entries[0].active === 2, 'best. the next set is already open');
  ok(!/best/i.test(JSON.stringify(draft())), 'best. nothing about it is written to the draft');
  await press(editBtn(1));
  ok(marks() === '', 'best. Edit takes it back');
  await fill(200, 3);
  await press(finishBtn(1));
  ok(marks() === '', `best. corrected to 200 × 3: still gone (${marks()})`);
  await press(editBtn(1));
  await fill(230, 3);
  await press(finishBtn(1));
  await fill(235, 2);
  await press(finishBtn(2));
  // 235 × 2 is the heaviest, 230 × 3 the bigger single set and the better estimate.
  ok(marks() === '2,3', `best. two sets, each with a record of its own (${marks()})`);
  await press(btn(app, /Next/));
  await saveIt();
  const page = bestsOnFinishPage();
  ok(/Weight ?235 lbs/.test(page) && /230 lbs/.test(page), `best. the page after saving names the same two sets (${page})`);
});

await group('best', async () => {
  await open([LAT, PUSH]);
  await fill(30, 10);
  await press(finishBtn(0));
  ok(marks() === '' && !/New best/.test(toastText()), 'best. the first time ever is not a new best');
});

await group('best', async () => {
  await open([PUSH]);
  const reps = boxes().pop();
  type(reps, 24); reps.blur(); await settle();
  await press(finishBtn(0));
  ok(marks() === '1' && /New best/.test(toastText()), `best. push-ups count by reps (${marks()})`);
});

await group('best', async () => {
  // Fixed again after the page reloads: worked out from the sets, never remembered.
  const w = await open([BENCH], { edit: (d) => { d.entries[0].sets[0] = did(240, 5); d.entries[0].active = 1; } });
  await settle(4);
  ok(marks() === '1' && !/New best/.test(toastText()), `best. back after a reload it is still there, and not said again (${marks()} ${toastText()})`);
  void w;
});

await group('best', async () => {
  await open([BENCH, OHP], { view: 'guide' });
  await fill(245, 5);
  await press(app.querySelector('.guide-next'));
  ok(guideMarks() === '1' && /New best · 245/.test(toastText()), `best. guide: the finished set's button says it (${guideMarks()} ${toastText()})`);
  ok(/Set 2/.test(app.querySelector('.guide-where').textContent), 'best. guide: and it is already on set 2');
  await press(app.querySelectorAll('.guide .gs-row')[0]);
  await press(btn(app.querySelector('.guide'), /^Edit$/));
  await fill(150, 5);
  ok(guideMarks() === '', `best. guide: corrected to 150, it is gone (${guideMarks()})`);
});

await group('best', async () => {
  await open([BENCH], { guests: ['Sam'] });
  await fill(250, 5);
  await press(finishBtn(0));
  ok(draft().forName === 'Sam' && marks() === '', `best. two people: it is Sam's turn, with no mark of mine on it (${marks()})`);
  ok(/^You: new best · 250 lbs × 5/.test(toastText().replace(/\s+/g, ' ')), `best. ... and the note says whose it was (${toastText()})`);
  await fill(100, 8);   // more than Sam has ever done
  document.querySelectorAll('.toast').forEach((n) => n.remove());
  await press(finishBtn(0));
  ok(!/best/i.test(toastText()), 'best. the app keeps no bests for others, so it says none for Sam');
  ok(draft().forName == null && marks() === '1', `best. back on mine, set 1 carries it (${marks()})`);
});

/* ---- 3. The note lies over the workout's name, never over a number ------ */
for (const view of ['list', 'guide']) {
  await group('note', async () => {
    await open([BENCH, OHP], { view });
    const real = window.HTMLElement.prototype.getBoundingClientRect;
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      return this.tagName === 'H1' ? { top: 14, left: 58, width: 200, height: 25, right: 258, bottom: 39 } : real.call(this);
    };
    try {
      await fill(260, 3);
      if (view === 'guide') app.querySelector('.guide-next').click(); else finishBtn(0).click();
      await new Promise((r) => setTimeout(r, 25));
      const t = document.querySelector('.toast');
      ok(t && t.classList.contains('toast-over') && t.style.left === '50px' && t.style.maxWidth === '208px' && t.style.bottom === 'auto',
        `note. ${view}: where it lies (${t && t.getAttribute('style')})`);
    } finally { window.HTMLElement.prototype.getBoundingClientRect = real; }
  });
}
await group('tap', async () => {
  // The list: nothing-to-tap just below "Last time" is its own; anything else is not.
  await open([BENCH, OHP]);
  const real = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains('last-time') ? { top: 100, bottom: 119, left: 14, right: 200, width: 186, height: 19 } : real.call(this);
  };
  const hit = (sel, y) => {
    app.querySelector(sel).dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 60, clientY: y }));
    const n = sheets().length;
    document.querySelectorAll('.sheet-backdrop, .sheet').forEach((s) => s.remove());
    return n;
  };
  try {
    ok(hit('.pane-scroll .sets-head', 137) === 1 && draft().entries[0].editing !== false, 'tap. 18 px below the line opens it, and the open set stays open');
    ok(hit('.pane-scroll .set-list', 137) === 0, 'tap. a set at the same place keeps its own tap');
    ok(hit('.pane-scroll .sets-head', 145) === 0, 'tap. further down it is not for it');
  } finally { window.HTMLElement.prototype.getBoundingClientRect = real; }
});
await group('cut', async () => {
  // A stray "…" after "Last time": the room its tap area takes under the line
  // counted as a line that did not fit (393 px, 2026-12-31).
  await open([BENCH, OHP], { view: 'guide' });
  const slot = app.querySelector('.guide-note');
  const real = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const bottom = this.parentNode === slot ? 21 : 0;
    return { top: 0, left: 0, right: 0, width: 0, height: bottom, bottom };
  };
  Object.defineProperty(slot, 'clientHeight', { value: 21, configurable: true });
  Object.defineProperty(slot, 'scrollHeight', { value: 33, configurable: true });
  try {
    await press(app.querySelectorAll('.guide .gs-row')[1]);
    ok(!slot.classList.contains('is-cut') && !slot.querySelector('.has-more'), `cut. one line that fits has no … (${slot.className})`);
  } finally { window.HTMLElement.prototype.getBoundingClientRect = real; }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
