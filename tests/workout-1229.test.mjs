// 2026-12-29: the workout screen, docs/workout-screen-plan.md.
// Every numbered group was seen FAILING on a16eb44 before its fix.
//
//   node tests/workout-1229.test.mjs            (needs jsdom)
//   JS_DIR=<another js folder> ...              runs it against other code
//   ONLY=2,3 ...                                runs some groups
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
  document.querySelectorAll('.sheet-backdrop, .sheet, .toast').forEach((n) => n.remove());
  app.replaceChildren();
  D.clearDraft();
};
const group = async (name, fn) => {
  if (only && !only.includes(name)) return;
  try { await fn(); } catch (e) { ok(false, `${name} threw: ${e.stack.split('\n').slice(0, 3).join(' ')}`); }
  clear();
};
// Long enough for the lazy estimates, and past the double-tap guard.
const settle = async (n = 2) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 25)); skew += 450; } };
const btn = (root, re) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()) && !b.closest('[hidden]'));
const press = async (b) => { if (!b) throw new Error('no such button'); b.click(); await settle(); };
const draft = () => D.loadDraft();
const text = (sel) => (app.querySelector(sel) || {}).textContent || '';
const sheetText = () => [...document.querySelectorAll('.sheet')].map((s) => s.textContent).join(' ');
const toastText = () => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' ');
const undo = () => press([...document.querySelectorAll('.toast button')].pop());
async function type(box, v) {
  box.focus();
  box.value = String(v);
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
}
const weightBox = () => app.querySelector('.guide:not([hidden]) .steppers .step-value')
  || [...app.querySelectorAll('.steppers .step-value')].find((b) => !b.closest('.guide'));

const id = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n).id;
const [BENCH, OHP, LAT, INCL] = ['Barbell Bench Press', 'Overhead Press', 'Lateral Raise', 'Machine Chest Press'].map(id);
const ago = (n) => new Date(realNow() - n * 86400000).toISOString();
for (const n of [3, 10, 17]) {
  await store.saveSession({
    workoutName: 'Earlier', date: ago(n).slice(0, 10), startedAt: ago(n), finishedAt: ago(n), isBenchmark: false,
    entries: [BENCH, OHP, LAT, INCL].map((exerciseId, k) => ({ exerciseId, sets: [185, 115, 20, 155].slice(k, k + 1).flatMap((weight) => [{ weight, reps: 5 }, { weight, reps: 5 }]) })),
  });
}
/** A workout opened for real, its draft then changed by `edit`, and reopened. */
async function open(exercises, { view = 'list', guests = [], edit } = {}) {
  clear();
  await store.saveSettings({ runnerView: view });
  const w = await store.saveWorkout({ name: 'Day', exercises: exercises.map((x) => ({ exerciseId: x.id || x, sets: x.sets || 4, notes: '', ...(x.more || {}) })) });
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
const rows = () => [...app.querySelectorAll('.set-list .set-item:not(.set-warm):not(.set-drop)')];
const next = () => app.querySelector('.guide-next');

await group('1', async () => {
  await open([BENCH], { edit: (d) => { d.entries[0].sets[0] = did(185); d.entries[0].sets[1].skipped = true; d.entries[0].active = 0; } });
  const row = rows()[1];
  ok(/skipped/.test(row.textContent), '1. a set skipped in the Auto-guide says so in the list');
  const f = btn(row, /^Finished/);
  ok(f && !f.classList.contains('is-idle'), '1. ... and its Finished button shows');
  if (f) await press(f);
  const s = draft().entries[0].sets[1];
  ok(s.done && !s.skipped, '1. Finished brings it back');
  // Finishing set 1 must not hand over to a skipped set 2.
  await open([BENCH], { edit: (d) => { d.entries[0].sets[1].skipped = true; d.entries[0].active = 0; } });
  await press(btn(rows()[0], /^Finished/));
  ok(draft().entries[0].active === 2, `1. Finished on set 1 opens set 3, past the skipped one (set ${draft().entries[0].active + 1})`);
});

for (const view of ['list', 'guide']) {
  for (const slow of [false, true]) {
    await group('2', async () => {
      const at = `2. ${view}${slow ? ', estimates still loading' : ''}`;
      const real = store.getSessions;
      const w = await open([BENCH], { view });
      if (slow) {
        // Every read behind the estimates answers late, on a fresh screen.
        const slowed = {};
        for (const k of ['getSessions', 'getAllBenchmarks', 'getBenchmarks', 'getProfile']) {
          if (typeof store[k] !== 'function') continue;
          slowed[k] = store[k];
        }
        app.replaceChildren(await SessionView(w.id));
        for (const k of Object.keys(slowed)) store[k] = async (...a) => { await new Promise((r) => setTimeout(r, 120)); return slowed[k].apply(store, a); };
        setTimeout(() => Object.assign(store, slowed), 600);
      }
      const go = () => (view === 'guide' ? next() : btn(rows()[0], /^Finished/));
      await type(weightBox(), 1850);
      go().click();
      await settle(slow ? 16 : 3);
      let s = draft().entries[0].sets;
      ok(s[0].weight === 1850 && !s[0].done, `${at}: the first Finish holds 1850 on its own set (${s[0].done ? 'saved' : 'held'})`);
      ok(s[1].weight !== 1850, `${at}: and it is not copied to set 2 (${s[1].weight})`);
      ok(/typo/i.test(app.textContent), `${at}: the warning shows on that set`);
      if (go()) go().click();
      await settle(3);
      s = draft().entries[0].sets;
      ok(s[0].done && s[0].weight === 1850, `${at}: a second Finish saves it`);
      ok(s[1].weight === 1850 && s[3].weight === 1850, `${at}: and only then does it carry (${s[1].weight})`);
      store.getSessions = real;
    });
  }
  await group('2', async () => {
    await open([BENCH], { view });
    await type(weightBox(), 190);
    (view === 'guide' ? next() : btn(rows()[0], /^Finished/)).click();
    await settle(3);
    const s = draft().entries[0].sets;
    ok(s[0].done && s[0].weight === 190 && s[1].weight === 190, `2. ${view}: an ordinary 190 saves and carries on one tap`);
  });
}

/** Swap the exercise on screen for `name` through the runner's own sheet. */
async function swapTo(name, opener) {
  await press(opener);
  const row = () => [...document.querySelectorAll('.sheet button')].find((b) => b.textContent.includes(name));
  if (!row()) {
    const more = [...document.querySelectorAll('.sheet button')].find((b) => /other|all exercises|search|pick/i.test(b.textContent));
    if (more) await press(more);
  }
  if (!row()) throw new Error(`no ${name} in the swap sheet: ${sheetText().slice(0, 300)}`);
  await press(row());
  await settle(4);
}
const swapBtn = () => app.querySelector('.guide:not([hidden]) .guide-swap') || btn(app, /^Swap/);

for (const view of ['list', 'guide']) {
  await group('3', async () => {
    await open([BENCH, LAT], { view, guests: ['Sam'], edit: (d) => {
      d.entries[0].sets[0] = did(185); d.entries[0].sets[1] = did(185); d.entries[0].active = 2;
      d.others[0].entries[0].sets[0] = did(135);
    } });
    await swapTo('Machine Chest Press', swapBtn());
    const mine = draft().forName == null ? draft().entries : draft().others.find((o) => o.name == null).entries;
    const sams = draft().forName === 'Sam' ? draft().entries : draft().others.find((o) => o.name === 'Sam').entries;
    ok(mine[0].sets.length === 2 && mine[1].exerciseId === INCL && mine[1].sets.length === 2,
      `3. ${view}: swapped after 2 of 4, the new lift gets 2 (${mine.map((e) => e.sets.length)})`);
    ok(sams[1].sets.length === 3, `3. ${view}: Sam had done 1, so gets 3 (${sams.map((e) => e.sets.length)})`);
    // 8. Undo.
    ok(document.querySelector('.toast button'), `8. ${view}: the swap offers Undo`);
    if (!document.querySelector('.toast button')) return;
    await undo();
    const back = draft();
    const all = [back.entries, ...back.others.map((o) => o.entries)];
    ok(all.every((es) => es.length === 2 && es[0].exerciseId === BENCH && es[0].sets.length === 4), `8. ${view}: Undo puts everybody back (${all.map((es) => es.map((e) => e.sets.length))})`);
    ok(all.flatMap((es) => es[0].sets).filter((s) => s.done).length === 3, `8. ${view}: with every finished set`);
    ok(/Barbell Bench Press/.test(text(view === 'guide' ? '.guide-ex' : '.session-ex-name')), `8. ${view}: and the screen shows it`);
  });
}
await group('3', async () => {
  await open([BENCH], { edit: (d) => { d.entries[0].sets.forEach((_, i) => { d.entries[0].sets[i] = did(185); }); } });
  await swapTo('Machine Chest Press', swapBtn());
  ok(draft().entries[1].sets.length === 1, '3. all four done: the new lift still gets one');
  if (!document.querySelector('.toast button')) { ok(false, '8. a swap offers Undo'); return; }
  // Work on the new lift, then Undo: refused.
  const d = draft();
  const toastUndo = [...document.querySelectorAll('.toast button')].pop();
  await press(btn(rows()[0], /^Finished/));
  toastUndo.click();
  await settle();
  ok(draft().entries.length === 2 && draft().entries[1].sets[0].done, '8. Undo is refused once the new lift has a set');
  ok(d.entries.length === 2, '8. ... and both lifts stay');
});
await group('3', async () => {
  // The plan's own number survives, for "Update <Workout>".
  await open([BENCH], { edit: (d) => { d.entries[0].sets[0] = did(185); } });
  await swapTo('Machine Chest Press', swapBtn());
  ok(draft().entries[1].plannedSets === 4, `3. the plan still says 4 sets (${draft().entries[1].plannedSets})`);
});

async function openExercises() {
  const b = app.querySelector('.guide:not([hidden]) .guide-list') || app.querySelector('[title^="See every exercise"]');
  await press(b);
}
const removeRow = async (n) => {
  const row = [...document.querySelectorAll('.reorder-row')][n];
  await press([...row.querySelectorAll('button')].find((b) => /remove|delete/i.test(b.getAttribute('aria-label') || b.title || b.textContent)));
};

await group('4', async () => {
  // The numbers here are blank, so the old code asks nothing and only the place is tested.
  const blank = (d) => { d.index = 1; for (const e of d.entries) e.sets = e.sets.map(() => ({ weight: 0, reps: 0 })); };
  await open([BENCH, OHP, LAT, INCL], { edit: blank });
  await openExercises();
  await removeRow(2);
  await settle(3);
  ok(draft().entries.length === 3 &&/Overhead Press/.test(text('.session-ex-name')), `4. removing a later exercise leaves you where you were (${text('.session-ex-name')})`);
  await open([BENCH, LAT, OHP, INCL], { edit: (d) => { blank(d); d.index = 2; } });
  await openExercises();
  await removeRow(0);
  await settle(3);
  ok(/Overhead Press/.test(text('.session-ex-name')) && draft().index === 1, `4. ... and removing an earlier one (${text('.session-ex-name')})`);
});

await group('5', async () => {
  await open([BENCH, OHP], { guests: ['Sam'], edit: (d) => { d.entries[0].sets[0] = did(185); d.others[0].entries[1].sets[0] = did(95); } });
  await openExercises();
  ok(/1 of 4 done/.test(sheetText()) && /0 of 4 done/.test(sheetText()) && !/recorded/.test(sheetText()), '5. the sheet says "1 of 4 done", not "recorded"');
  // Overhead Press: nothing of mine, but Sam has a set in it.
  await removeRow(1);
  ok(/Remove Overhead Press\?/.test(sheetText()) && /1 of 8 sets done/.test(sheetText()), '5. removing it asks first, because Sam has a set in it');
  ok(draft().others[0].entries.length === 2, '5. ... and nothing is gone yet');
});
await group('5', async () => {
  // Numbers typed and not finished are still asked about.
  await open([BENCH, OHP], { edit: (d) => { Object.assign(d.entries[0].sets[0], { weight: 200, reps: 3, touched: true }); } });
  const other = await store.saveWorkout({ name: 'Other', exercises: [{ exerciseId: LAT, sets: 2, notes: '' }] });
  app.replaceChildren(await SessionView(other.id));
  ok(/still open/.test(app.textContent) && /0 of 8 sets done, 1 typed in/.test(app.textContent), '5. another workout still asks before throwing typed numbers away');
  await open([BENCH, OHP]);
  app.replaceChildren(await SessionView(other.id));
  ok(!/still open/.test(app.textContent), '5. one nobody touched is cleared without a question');
});

await group('6', async () => {
  await open([BENCH, OHP, LAT], { edit: (d) => {
    d.entries[0].sets = d.entries[0].sets.map(() => did(185));
    d.entries[1].sets[0] = did(115);
    d.index = 2;
  } });
  const dots = [...app.querySelectorAll('.session-progress span')].map((s) => s.className.trim());
  ok(/done/.test(dots[0]) && !/done/.test(dots[1]) && /current/.test(dots[2]), `6. green only when its sets are finished (${dots.join(' | ')})`);
});

await group('7', async () => {
  const perSide = BUILT_IN_EXERCISES.find((e) => e.loadType === 'per_side' && e.fields.join() === 'weight,reps')
    || BUILT_IN_EXERCISES.find((e) => /side/.test(e.loadType || ''));
  await open([{ id: perSide.id, sets: 1 }], { edit: (d) => { d.entries[0].sets[0] = did(60); } });
  await press(btn(app, /^Finish/) || app.querySelector('.session-footer .good'));
  await settle();
  await press(btn(app, /^Save workout/));
  await settle(12);
  ok(/60 lbs?\/side/.test(text('.finish-record')), `7. the saved summary keeps "/side" (${text('.finish-record')})`);
});

await group('8', async () => {
  await open([BENCH], { view: 'guide' });
  await press(app.querySelector('.guide-skip'));
  ok(/Set 1 skipped/.test(toastText()) && document.querySelector('.toast button'), '8. Skip offers Undo');
  if (!document.querySelector('.toast button')) return;
  await undo();
  const e = draft().entries[0];
  ok(!e.sets[0].skipped && e.active === 0 && /Set 1/.test(text('.guide-where')), `8. Undo goes back to the set, unskipped (${text('.guide-where')})`);
});

await group('9', async () => {
  await open([BENCH, OHP], { view: 'guide', guests: ['Sam', 'Rae'], edit: (d) => {
    d.ownerOut = true;
    // Sam's list is on screen; mine is parked.
    const mine = { name: null, index: 0, entries: d.entries };
    const sam = d.others.shift();
    d.entries = sam.entries; d.forName = 'Sam'; d.others.unshift(mine);
  } });
  const seen = [];
  for (let i = 0; i < 6; i++) { seen.push(draft().forName); next().click(); await settle(); }
  ok(seen.join() === 'Sam,Rae,Sam,Rae,Sam,Rae', `9. somebody sitting out gets no turn (${seen.map((x) => x || 'You').join()})`);
});

await group('10', async () => {
  await open([{ id: BENCH, more: { group: 1 } }, { id: OHP, more: { group: 1 } }]);
  if (draft().entries[0].group == null) { ok(false, '10. fixture is not a superset'); return; }
  await press(btn(rows()[0], /^Finished/));
  ok(/Overhead Press/.test(text('.session-ex-name')), `10. in a superset, Finished goes to the next exercise of the round (${text('.session-ex-name')})`);
  await open([BENCH], { edit: (d) => { d.entries[0].warmups = [{ weight: 95, reps: 5, done: true }]; } });
  const warm = app.querySelector('.set-list .set-warm');
  ok(warm && /✓/.test(warm.textContent), '10. a warm-up ticked in the Auto-guide shows its tick');
  // Rest starts on Finished, not each time a number changes.
  await store.saveSettings({ restTimer: true });
  await open([BENCH]);
  await type(weightBox(), 190);
  weightBox().blur();
  await settle();
  ok(!draft().restStartedAt, '10. a number changing does not start the rest');
  await press(btn(rows()[0], /^Finished/));
  ok(draft().restStartedAt > 0, '10. Finished does');
  await open([{ id: BENCH, more: { setType: 'drop', minis: 1 } }], { edit: (d) => { d.entries[0].sets[0].minis = [{ weight: 95, reps: 8 }]; } });
  await press(btn(rows()[0], /^Finished/));
  ok(draft().restStartedAt > 0, '10. ... for a drop set too, once it is finished');
  await store.saveSettings({ restTimer: false });
});

await group('note', async () => {
  for (const view of ['list', 'guide']) {
    await open([BENCH], { view, edit: (d) => { d.entries[0].suggestion = { ...(d.entries[0].suggestion || {}), kind: 'layoff', note: '10% lighter after 10 weeks off' }; } });
    const line = [...app.querySelectorAll(`${view === 'guide' ? '.guide' : '.session-pane, .screen'} .prefill-note`)].map((n) => n.textContent).find((t) => /Last time/.test(t)) || '';
    ok(/Last time: .+ · 10% lighter after 10 weeks off/.test(line), `note. ${view}: "Last time" says why the start is lighter (${line})`);
  }
});

/* ---- B: the sets nobody finished, asked about once. Seen failing on 75f47d6. ---- */
const askSheet = () => [...document.querySelectorAll('.sheet')].find((s) => /not finished/.test(s.textContent));
const answer = async (what, person = 0) => {
  const s = askSheet();
  if (!s) return ok(false, `B. the question is asked (${what})`);
  await press([...s.querySelectorAll('button')].filter((b) => b.textContent.trim() === what)[person]);
};
const finishWorkout = async () => {
  await openExercises();
  await press([...document.querySelectorAll('.sheet button')].find((b) => /^Finish workout/.test(b.textContent.trim())));
};
const onSaveScreen = () => /Save workout/.test(text('.topbar h1'));
const statSets = () => Number([...app.querySelectorAll('.save-stat')].filter((s) => /Sets/.test(s.textContent)).map((s) => s.querySelector('.save-stat-value').textContent)[0]);
/** Tap Save; what reached the store, mine and each guest's, and the raw rows. */
async function save() {
  const had = new Set((await store.getSessions()).map((s) => s.id));
  const hadG = new Set((await store.getGuestSessions()).map((s) => s.id));
  const shown = statSets();
  await press(btn(app, /^Save workout/));
  await settle(12);
  const mine = (await store.getSessions()).filter((s) => !had.has(s.id));
  const theirs = (await store.getGuestSessions()).filter((s) => !hadG.has(s.id));
  const n = (r) => r.reduce((k, s) => k + s.entries.reduce((m, e) => m + e.sets.length, 0), 0);
  return { shown, mine: n(mine), theirs: n(theirs), rows: [...mine, ...theirs] };
}
/** 7 of 16 done: all four of the first, three of the second. */
const seven = (d) => {
  d.entries[0].sets = d.entries[0].sets.map(() => did(185));
  d.entries[1].sets = d.entries[1].sets.map((s, i) => (i < 3 ? did(115) : s));
};
const FOUR = [BENCH, OHP, LAT, INCL];
const flags = (r) => r.rows.flatMap((s) => s.entries.flatMap((e) => e.sets)).filter((s) => 'done' in s || 'reopened' in s || 'touched' in s || 'skipped' in s).length;

for (const [what, want] of [['Leave out', 7], ['Count them', 16]]) {
  await group('B', async () => {
    await open(FOUR, { edit: (d) => { seven(d); d.entries[2].sets[0].touched = true; } });
    await finishWorkout();
    ok(askSheet() && /9 sets not finished/.test(askSheet().textContent) && !onSaveScreen(), `B. 7 of 16 done: "9 sets not finished" is asked first (${sheetText().slice(0, 90)})`);
    ok(askSheet() && /1 typed in/.test(askSheet().textContent), 'B. ... and says one has typed numbers');
    await answer(what);
    ok(onSaveScreen() && !/not opened/.test(app.textContent), `B. ${what}: on to the save screen, with no second line about it`);
    ok(draft().entries.flatMap((e) => e.sets).length === 16, `B. ${what}: the draft still holds all 16`);
    const r = await save();
    ok(r.mine === want && r.shown === want, `B. ${what}: ${want} saved (shown ${r.shown}, stored ${r.mine})`);
    ok(flags(r) === 0, `B. ${what}: nothing but numbers is stored`);
  });
}
await group('B', async () => {
  await open(FOUR);
  await finishWorkout();
  ok(!askSheet() && onSaveScreen() && /not opened — saved as last time/.test(app.textContent), 'B. nothing marked finished: no question, today’s line');
  const r = await save();
  ok(r.mine === 16, `B. ... and all 16 saved (${r.mine})`);
  await open(FOUR, { edit: (d) => { for (const e of d.entries) e.sets = e.sets.map(() => did(100)); } });
  await finishWorkout();
  ok(!askSheet() && onSaveScreen(), 'B. everything finished: no question');
});
await group('B', async () => {
  // Closing the sheet, and coming back to the workout, both ask again.
  await open(FOUR, { edit: seven });
  await finishWorkout();
  await press(document.querySelector('.sheet [aria-label="Close"]'));
  ok(!onSaveScreen() && app.querySelector('.set-list') && !draft().unfinished, 'B. closing it goes back to the workout');
  await finishWorkout();
  await answer('Leave out');
  await press(app.querySelector('.topbar button'));
  ok(app.querySelector('.set-list') && !draft().unfinished, 'B. going back to the workout clears the answer');
  await finishWorkout();
  ok(Boolean(askSheet()), 'B. and the next Finish asks again');
});
await group('B', async () => {
  // Blank sets and the app's own guesses never count, so never get asked about.
  await open([BENCH, OHP], { edit: (d) => {
    d.entries[0].sets = d.entries[0].sets.map(() => did(185));
    d.entries[1].sets = [{ weight: 0, reps: 0 }, { weight: 95, reps: 5, prefilled: true }, { weight: 115, reps: 5, skipped: true }];
  } });
  await finishWorkout();
  ok(!askSheet() && onSaveScreen(), 'B. blank, guessed and skipped sets raise no question');
});
await group('B', async () => {
  // Edit on a finished set takes its mark off; it is still a set that was done.
  await open([BENCH, OHP], { edit: (d) => { d.entries[0].sets = d.entries[0].sets.map((s, i) => (i < 2 ? did(185) : s)); d.entries[0].active = 2; } });
  await press(btn(rows()[0], /^Edit/));
  await finishWorkout();
  ok(askSheet() && /6 sets not finished/.test(askSheet().textContent), `B. a set reopened with Edit is not "not finished" (${sheetText().slice(0, 60)})`);
  await answer('Leave out');
  const r = await save();
  ok(r.mine === 2, `B. ... and is saved with "Leave out" (${r.mine})`);
  ok(flags(r) === 0, 'B. ... with no trace of the mark');
});
await group('B', async () => {
  // A drop set halfway: the top set and one drop row, never marked done.
  await open([{ id: BENCH, more: { setType: 'drop', minis: 2 } }], { edit: (d) => {
    d.entries[0].sets[0] = did(185);
    d.entries[0].sets[1] = { weight: 185, reps: 5, touched: true, minis: [{ weight: 135, reps: 6, touched: true }] };
  } });
  await finishWorkout();
  await answer('Leave out');
  const r = await save();
  ok(r.mine === 2 && r.rows[0].entries[0].sets[1].minis.length === 1, `B. a half-finished drop set is kept (${r.mine})`);
});
await group('B', async () => {
  // A superset with one half never finished: no lone half claims to be one.
  await open([{ id: BENCH, more: { group: 1 } }, { id: OHP, more: { group: 1 } }], { edit: (d) => { d.entries[0].sets = d.entries[0].sets.map(() => did(185)); } });
  await finishWorkout();
  await answer('Leave out');
  const r = await save();
  ok(r.mine === 4 && r.rows[0].entries.length === 1 && r.rows[0].entries[0].group == null, `B. a superset with one half left out saves the other as a plain lift (${r.mine})`);
});
for (const [mine, sams, want] of [['Leave out', 'Count them', [2, 8]], ['Count them', 'Leave out', [8, 1]]]) {
  await group('B', async () => {
    await open([BENCH, OHP], { guests: ['Sam'], edit: (d) => {
      d.entries[0].sets[0] = did(185); d.entries[0].sets[1] = did(185); d.others[0].entries[0].sets[0] = did(95);
    } });
    await finishWorkout();
    ok(askSheet() && /13 sets not finished/.test(askSheet().textContent) && /You · 6 sets/.test(askSheet().textContent) && /Sam · 7 sets/.test(askSheet().textContent), `B. two people: a number each (${sheetText().slice(0, 110)})`);
    await answer(mine, 0);
    ok(Boolean(askSheet()) && !onSaveScreen(), 'B. ... it waits for the second answer');
    await answer(sams, 1);
    const r = await save();
    ok(r.mine === want[0] && r.theirs === want[1] && r.shown === want[0] + want[1], `B. ... mine "${mine}", Sam's "${sams}": ${r.mine} and ${r.theirs} saved`);
  });
}
await group('B', async () => {
  // You are sitting out: your old numbers are nobody's business.
  await open([BENCH], { guests: ['Sam'], edit: (d) => { d.ownerOut = true; d.others[0].entries[0].sets[0] = did(95); } });
  await finishWorkout();
  ok(askSheet() && /3 sets not finished/.test(askSheet().textContent) && !/You ·/.test(askSheet().textContent), `B. somebody sitting out is not asked about (${sheetText().slice(0, 80)})`);
});
await group('B', async () => {
  // A save that fails keeps the whole draft, answer or not.
  await open(FOUR, { edit: seven });
  await finishWorkout();
  await answer('Leave out');
  const real = store.saveSession;
  store.saveSession = async () => { throw new Error('storage full'); };
  await press(btn(app, /^Save workout/));
  await settle(8);
  store.saveSession = real;
  ok(draft() && draft().entries.flatMap((e) => e.sets).length === 16, 'B. a failed save leaves all 16 sets in the draft');
  const r = await save();
  ok(r.mine === 7, `B. ... and the retry saves the 7 (${r.mine})`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
