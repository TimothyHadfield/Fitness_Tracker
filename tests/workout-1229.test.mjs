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

/* ---- A: the tappable Auto-guide. Seen failing on f97ed22. ---- */
const setBtn = (re) => [...app.querySelectorAll('.guide-sets .gs-row')].find((b) => re.test((b.getAttribute && b.getAttribute('aria-label')) || ''));
const tapSet = async (n) => { const b = setBtn(new RegExp(`^Set ${n}\\b`)); if (!b) throw new Error(`no button for set ${n}`); await press(b); };
const at = () => text('.guide-where').trim();
const live = () => [...app.querySelectorAll('.guide-steppers .step-btn')].some((b) => !b.disabled);
const editPill = () => app.querySelector('.guide-steppers .guide-edit');
const pillOf = (n) => [...app.querySelectorAll('.people-bar .person-chip')].find((b) => b.textContent.trim() === n);
const own = (name) => (draft().forName === name ? draft().entries : (draft().others.find((o) => o.name === name) || {}).entries);
const bump = async () => { [...app.querySelectorAll('.guide-steppers .step-btn')][1].dispatchEvent(new window.Event('pointerdown', { bubbles: true })); [...app.querySelectorAll('.guide-steppers .step-btn')][1].click(); await settle(); };
const three = (d) => { const e = d.entries[0]; e.sets = e.sets.map((s, i) => (i < 3 ? did(185) : { weight: 185, reps: 5 })); e.active = 3; };

await group('A', async () => {
  // Fixing set 1 from set 4: 4 taps (set 1, Edit, +, big button), then set 4 again.
  await open([BENCH, LAT], { view: 'guide', edit: three });
  ok(/Set 4 of 4/.test(at()), `A. on set 4 (${at()})`);
  ok(!/185/.test((setBtn(/^Set 4/).getAttribute('aria-label'))), 'A. the button of the set you are on says no numbers');
  await tapSet(1);
  ok(/Set 1 of 4/.test(at()), `A. a tap on set 1 opens it (${at()})`);
  ok(!live() && weightBox().readOnly && weightBox().value === '185', 'A. finished: its numbers, and no ±');
  ok(app.querySelector('.guide-skip').disabled, 'A. ... and no Skip');
  ok(Boolean(editPill()), 'A. ... with a small Edit');
  await press(editPill());
  ok(live() && !editPill(), 'A. Edit brings the ± back');
  await bump();
  let s = draft().entries[0].sets;
  ok(s[0].weight > 185 && s[0].done, `A. + changes it and it stays done (${s[0].weight})`);
  ok(s.slice(1).every((x) => x.weight === 185), `A. and no other set takes its weight (${s.map((x) => x.weight)})`);
  await press(next());
  ok(/Set 4 of 4/.test(at()) && !draft().entries[0].sets[3].done, `A. the big button goes back to the set you were on (${at()})`);
  await press(app.querySelector('.guide-back'));
  ok(!live() && Boolean(editPill()), `A. Back lands on a finished set the same way (${at()})`);
  await press(next());
  ok(/Set 4 of 4/.test(at()), 'A. ... and the big button moves on again');
});
await group('A', async () => {
  // Through several old sets, and home by its own button or by Back.
  await open([BENCH, LAT], { view: 'guide', edit: three });
  await tapSet(1); await tapSet(2);
  await press(next());
  ok(/Set 4 of 4/.test(at()), `A. two old sets, one tap home (${at()})`);
  await tapSet(1);
  await press(app.querySelector('.guide-back'));
  ok(/Set 4 of 4/.test(at()), 'A. Back from a tapped set is home too');
  ok(/Lateral/.test(next().textContent), `A. ... and the big button points on, not back (${next().textContent})`);
  // A slip while fixing is held like any other.
  await tapSet(1); await press(editPill());
  await type(weightBox(), 1850);
  next().click(); await settle(3);
  ok(/Set 1 of 4/.test(at()) && draft().entries[0].sets[1].weight === 185, 'A. 1850 typed while fixing is held once');
  next().click(); await settle(3);
  ok(/Set 4 of 4/.test(at()) && draft().entries[0].sets.slice(1).every((x) => x.weight === 185), 'A. ... then kept, on that set only');
});
await group('A', async () => {
  // Warm-ups passed over by starting the work were not done.
  const warm = (d) => { d.entries[0].warmups = [{ weight: 95, reps: 5, done: true }, { weight: 135, reps: 5 }, { weight: 155, reps: 3 }]; };
  await open([BENCH, LAT], { view: 'guide', edit: warm });
  ok(/Warm-up 2/.test(at()), `A. on warm-up 2 (${at()})`);
  await tapSet(1);
  ok(/Set 1 of 4/.test(at()) && live(), `A. set 1 opens though warm-ups are left (${at()})`);
  await press(next());
  const e = draft().entries[0];
  ok(/Set 2 of 4/.test(at()), `A. then set 2, not back to a warm-up (${at()})`);
  ok(e.warmups[0].done && !e.warmups[0].skipped && e.warmups[1].skipped && e.warmups[2].skipped, `A. the two unticked ones are skipped (${JSON.stringify(e.warmups)})`);
  ok(Boolean(setBtn(/^Warm-up 1/)) && Boolean(setBtn(/^Warm-up 3.*skipped/)), 'A. warm-ups are buttons too');
  await finishWorkout(); await answer('Leave out');
  const r = await save();
  ok(r.rows[0].entries[0].warmups.length === 1, `A. and only the one done is saved (${JSON.stringify(r.rows[0].entries[0].warmups)})`);
});
await group('A', async () => {
  // Pills: the lift, the ± and Finish belong to whoever was tapped.
  await open([BENCH, LAT], { view: 'guide', guests: ['Sam'], edit: (d) => { for (const s of d.others[0].entries[0].sets) s.weight = 95; } });
  ok(pillOf('Sam') && !app.querySelector('.people-bar').hidden, 'A. two people: the pills stay on screen');
  const mine = JSON.stringify(own(null)[0].sets);
  await press(pillOf('Sam'));
  ok(/Sam/.test(at()) && weightBox().value === '95', `A. Sam's pill opens Sam's set (${at()}, ${weightBox().value})`);
  await bump();
  await press(next());
  ok(own('Sam')[0].sets[0].done && own('Sam')[0].sets[0].weight > 95, `A. + and Finish land on Sam (${JSON.stringify(own('Sam')[0].sets[0])})`);
  ok(JSON.stringify(own(null)[0].sets) === mine, 'A. and nothing of mine changed');
  // A number still in the box belongs to the person it was typed for.
  await press(pillOf('Sam'));
  await type(weightBox(), 100);
  await press(pillOf('You'));
  ok(own('Sam')[0].sets[1].weight === 100 && own(null)[0].sets.every((s) => s.weight !== 100), `A. a number typed and not left stays Sam's (${own('Sam')[0].sets.map((s) => s.weight)})`);
  ok(/You/.test(at()), `A. and You are on screen (${at()})`);
  // Sitting out from the pill hands the turn on; the pill still opens you.
  await press(app.querySelector('.people-bar .person-del'));
  ok(draft().ownerOut && /Sam/.test(at()), `A. sitting out hands the turn to Sam (${at()})`);
  await press(pillOf('You · out'));
  await press(app.querySelector('.people-bar .person-del'));
  ok(!draft().ownerOut && /You/.test(at()), `A. and you can train again (${at()})`);
  await open([BENCH], { view: 'guide' });
  ok(app.querySelector('.people-bar').hidden, 'A. training alone: no pill row');
});
const goTo = async (name) => {
  await press(app.querySelector('.guide-list'));
  await press([...document.querySelectorAll('.reorder-row .row-main')].find((b) => b.textContent.includes(name)));
  document.querySelectorAll('.sheet-backdrop, .sheet').forEach((n) => n.remove());
};
await group('A', async () => {
  // The Exercises button, to a finished lift and back.
  await open([BENCH, OHP, LAT], { view: 'guide', edit: (d) => { d.entries[0].sets = d.entries[0].sets.map(() => did(185)); d.index = 1; } });
  ok(/Overhead Press/.test(text('.guide-ex')), 'A. on the second lift');
  await goTo('Barbell Bench Press');
  ok(/Barbell Bench/.test(text('.guide-ex')) && /Set 1 of 4/.test(at()) && !live(), `A. a finished exercise opens on its set 1 (${text('.guide-ex')}, ${at()})`);
  await press(next());
  ok(/Overhead Press/.test(text('.guide-ex')), `A. and the big button goes back to where you were (${text('.guide-ex')})`);
  await goTo('Lateral Raise');
  ok(/Lateral/.test(text('.guide-ex')) && draft().index === 2 && live(), 'A. an unfinished one opens ready to do');
  await press(next());
  ok(/Lateral/.test(text('.guide-ex')) && /Set 2/.test(at()), `A. ... and carries on from there (${at()})`);
});
await group('A', async () => {
  // A superset's second lift.
  await open([{ id: BENCH, more: { group: 1 } }, { id: LAT, more: { group: 1 } }], { view: 'guide' });
  await goTo('Lateral Raise');
  ok(/Lateral/.test(text('.guide-ex')), `A. a superset's second lift opens itself (${text('.guide-ex')})`);
});
await group('A', async () => {
  // Reorder and remove, from the guide.
  await open([BENCH, OHP, LAT], { view: 'guide', edit: (d) => { d.index = 1; d.entries.forEach((e) => { e.sets = e.sets.map(() => ({ weight: 0, reps: 0 })); }); } });
  await press(app.querySelector('.guide-skip'));
  ok(!app.querySelector('.guide-back').disabled, 'A. there is a step to go back to');
  await press(app.querySelector('.guide-list'));
  const grip = [...document.querySelectorAll('.reorder-row .grip')][1];
  grip.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  await settle();
  ok(/Overhead Press/.test(draft().entries[0].exerciseName) && /Overhead Press/.test(text('.guide-ex')) && /Set 2/.test(at()), `A. moved up the list, the lift on screen stays (${text('.guide-ex')}, ${at()})`);
  await type(weightBox(), 50); weightBox().blur(); await settle();
  ok(draft().entries[0].sets[1].weight === 50, 'A. ... and its numbers still land on it');
  await removeRow(0);
  ok(draft().entries.length < 3 || document.querySelector('.sheet .danger, .sheet .btn'), 'A. removing it');
  const yes = [...document.querySelectorAll('.sheet button')].find((b) => /^Remove$/.test(b.textContent.trim()));
  if (yes) await press(yes);
  ok(draft().entries.length === 2 && !/Overhead/.test(text('.guide-ex')) && !/Nothing/.test(text('.guide-ex')), `A. the one after it takes the screen (${text('.guide-ex')})`);
});
await group('A', async () => {
  // A drop set's rows, and the last set of all still finishes the workout.
  await open([{ id: BENCH, sets: 2, more: { setType: 'drop', minis: 1 } }], { view: 'guide', edit: (d) => {
    d.entries[0].sets[0] = { ...did(185), minis: [{ weight: 135, reps: 6 }] }; d.entries[0].active = 1;
  } });
  const drop = setBtn(/^Set 1, Drop 1/);
  ok(Boolean(drop), 'A. a drop is a button');
  if (drop) await press(drop);
  ok(!live() && weightBox().value === '135', `A. ... and opens its own numbers (${weightBox().value})`);
  await press(next());
  ok(/Set 2 of 2/.test(at()), `A. then back to set 2 (${at()})`);
  await open([{ id: LAT, sets: 2 }], { view: 'guide', edit: (d) => { d.entries[0].sets[0] = did(20); d.entries[0].active = 1; } });
  await tapSet(1); await press(next()); await press(next());
  ok(onSaveScreen(), 'A. finishing the last set after a detour still goes to Save');
  const r = await save();
  ok(r.mine === 2, `A. with both sets (${r.mine})`);
});

/* N: the numbers builder's leftovers and the sliced note. Seen failing on 6b9d080. */
await group('N', async () => {
  // The extra rep that earns a step too big to take reaches the box.
  const [CURL, CABLE] = ['Barbell Curl', 'Cable Lateral Raise'].map(id);
  for (const n of [2, 5]) {
    await store.saveSession({
      workoutName: 'Light', date: ago(n).slice(0, 10), startedAt: ago(n), finishedAt: ago(n), isBenchmark: false,
      entries: [{ exerciseId: CURL, sets: [0, 1, 2].map(() => ({ weight: 50, reps: 10 })) }, { exerciseId: CABLE, sets: [0, 1, 2].map(() => ({ weight: 20, reps: 15 })) }],
    });
  }
  await open([{ id: CURL, sets: 3, more: { reps: [10, 10, 10] } }, { id: CABLE, sets: 3, more: { reps: [[12, 15], [12, 15], [12, 15]] } }]);
  const [c, l] = draft().entries;
  const say = (e) => e.sets.map((s) => `${s.weight}x${s.reps}`).join(' ');
  ok(c.suggestion.pastPlan && c.repPlan && !c.repPlan.withheld, `N. 50 × 10 twice: progression asks for one more rep (${c.suggestion.headline})`);
  ok(c.sets.every((s) => s.weight === 50 && s.reps === 11), `N. ... and the sets open at 11, past a plan of 10 (${say(c)})`);
  ok(l.suggestion.pastPlan && l.repPlan.withheld === 'too-many-reps', `N. a 12–15 plan the app will not price (${l.repPlan.withheld})`);
  ok(l.sets.every((s) => s.weight === 20 && s.reps === 16), `N. ... opens at 16 too (${say(l)})`);
});
await group('N', async () => {
  // A first dumbbell weight is one you can lift ten times by the app's own curve.
  const { repsForWeight } = await import(BASE + 'e1rm.js');
  const { estimateOneRM } = await import(BASE + 'exercise-estimate.js');
  const { muscleStrength } = await import(BASE + 'store.js');
  const DB = id('Incline Dumbbell Bench Press');   // done by no group above
  await open([DB]);
  const e = draft().entries[0];
  const est = estimateOneRM(BUILT_IN_EXERCISES.find((x) => x.id === DB), (await muscleStrength()).muscles);
  const w = e.sets[0].weight;
  const [here, up] = [w, w + 5].map((x) => repsForWeight(est.oneRM / 2, x));
  ok(e.opening === 'derived' && here >= 10 && up < 10, `N. first incline dumbbell bench: ${w} a hand, ${here.toFixed(1)} reps to failure (${w + 5}: ${up.toFixed(1)})`);
});
await group('N', async () => {
  // A long note on a small screen: whole lines, and a tap reads it all.
  const NOTE = 'Chest up, feet flat, and pause for a full second on the chest before every press.';
  await open([{ id: BENCH, more: { notes: NOTE } }], { view: 'guide', edit: (d) => { d.entries[0].notes = NOTE; } });
  const slot = app.querySelector('.guide-note');
  const fix = (n, k, v) => Object.defineProperty(n, k, { value: v, configurable: true });
  const popped = () => document.querySelector('.help-pop');
  slot.click();
  ok(!slot.classList.contains('is-cut') && !popped(), 'N. a note that fits is not a button');
  // 54 px of room for a 20 px line and a 62 px note, as measured at 375 px.
  const real = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const bottom = this.classList.contains('note-card') ? 44 : this.parentNode === slot ? 20 : 0;
    return { top: 0, left: 0, right: 0, width: 0, height: bottom, bottom };
  };
  fix(slot, 'clientHeight', 34); fix(slot, 'scrollHeight', 85);
  await press(setBtn(/^Set 2/));
  ok(slot.classList.contains('is-cut') && slot.getAttribute('role') === 'button', 'N. one that does not fit is cut to whole lines');
  const out = slot.querySelector('.note-card');
  ok(out && out.classList.contains('is-out'), 'N. ... a line with no room is left out, not sliced');
  const before = at();
  slot.click();
  ok(popped() && popped().textContent.includes(NOTE) && /Last time/.test(popped().textContent), `N. ... and a tap reads all of it (${popped() ? popped().textContent : 'nothing'})`);
  ok(at() === before, 'N. ... with the set still the same');
  slot.click();
  window.HTMLElement.prototype.getBoundingClientRect = real;
  document.querySelectorAll('.help-pop').forEach((n) => n.remove());
});
await group('N', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(process.env.JS_DIR ? `${BASE}${f}` : `../js/${f}`, import.meta.url), 'utf8');
  ok(!/Apple Health/.test(read('views-import.js')) && !/Apple Health/.test(read('views-account.js')), 'N. Apple Health is offered nowhere');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
