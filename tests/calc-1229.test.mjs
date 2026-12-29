// The 2026-12-29 calculation fixes: which set "your max" is read from, plans
// with fixed reps on light weights, volume after a break, small rep records and
// quarter-kilo weights. Every case was seen failing on 087ba05 first.
//
// Run:  node tests/calc-1229.test.mjs

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS  ' : 'FAIL  ') + msg); if (!cond) fails++; };

const { BUILT_IN_EXERCISES } = await import('../js/exercises.js');
const { ownBestSet } = await import('../js/exercise-estimate.js');
const { suggestProgression } = await import('../js/progression.js');
const { holdTypos } = await import('../js/personal-bests.js');
const E1 = await import('../js/e1rm.js');
const { e1rm } = E1;
// Set against set is its own question since the light-weight curve (e1rm.js).
const setDifficulty = E1.setDifficulty || e1rm;
const units = await import('../js/units.js');
const S = await import('../js/store.js');

const ex = (name) => {
  const e = BUILT_IN_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise called ${name}`);
  return e;
};
const TODAY = '2026-12-29';
const ago = (n, from = TODAY) => {
  const [y, m, d] = from.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - n * 86400000).toISOString().slice(0, 10);
};

/* ---- 1 and 2: which set speaks for the lift ---- */

// [weight, reps, days ago, 'b' for a benchmark]
const pick = (name, list) => {
  const e = ex(name);
  const own = ownBestSet(e, {
    sessions: list.filter((x) => x[3] !== 'b').map(([weight, reps, d]) => ({
      date: ago(d), entries: [{ exerciseId: e.id, sets: [{ weight, reps }] }],
    })),
    benchmarks: list.filter((x) => x[3] === 'b').map(([weight, reps, d]) => ({
      exerciseId: e.id, date: ago(d), values: { weight, reps },
    })),
    bodyWeights: [],
  }, TODAY);
  return `${own.weight}x${own.reps}`;
};
const BENCH = 'Barbell Bench Press';
const is = (got, want, msg) => ok(got === want, `${msg} (${got})`);

is(pick(BENCH, [[185, 5, 130, 'b'], [205, 4, 6]]), '205x4',
  'an August benchmark of 185x5 gives way to 205x4 last week');
is(pick(BENCH, [[185, 5, 130, 'b'], [225, 1, 6]]), '225x1',
  'and to a single at 225, so the max is never below a weight just lifted');
is(pick(BENCH, [[185, 5, 6, 'b'], [205, 4, 6]]), '205x4', 'a heavier set on the benchmark\'s own day counts too');
is(pick(BENCH, [[205, 4, 130], [185, 5, 6, 'b']]), '185x5',
  'but a newer benchmark still beats an older workout set');
is(pick(BENCH, [[185, 5, 40, 'b'], [175, 5, 3]]), '185x5', 'and a newer set that is not better changes nothing');

is(pick(BENCH, [[75, 5, 20], [70, 12, 5]]), '70x12', 'bench 75x5, then 70x12: the twelve counts');
is(pick('Back Squat', [[115, 5, 20], [105, 12, 5]]), '105x12', 'squat 115x5, then 105x12');
is(pick('Leg Press', [[300, 6, 20], [270, 15, 5]]), '270x15', 'leg press 300x6, then 270x15');
// 25x12 was the example until the light-weight curve changed the same day: the
// two maxes are 39.8 and 41.0 now, twelve is a rep over the expected 11, and the
// 30x6 rightly stays.
is(pick('Dumbbell Curl', [[30, 6, 20], [25, 15, 5]]), '25x15', 'curl 30x6 a hand, then 25x15');
is(pick('Dumbbell Curl', [[30, 6, 20], [25, 12, 5]]), '30x6', 'but 25x12 is about what a 30x6 already predicts');
is(pick(BENCH, [[70, 12, 20], [75, 5, 5]]), '75x5', 'the other way round, the newer low-rep set still leads');
is(pick(BENCH, [[75, 5, 20], [70, 8, 5], [65, 9, 4]]), '70x8',
  'a long set inside what the max already predicts does not take over');

// Tim's own case (strength-accuracy plan 3.4): the back-off set must not hide the test.
is(pick(BENCH, [[215, 3, 2, 'b'], [185, 12, 2]]), '215x3', 'a 185x12 back-off the same day never hides a 215x3 test');
is(pick(BENCH, [[215, 3, 2], [185, 12, 2]]), '215x3', 'nor when the 215x3 was an ordinary set');
is(pick(BENCH, [[215, 3, 2, 'b'], [185, 12, 1]]), '215x3', 'nor a 185x12 the day after the test');
is(pick(BENCH, [[215, 3, 19, 'b'], [185, 12, 1]]), '215x3', 'a test stands for three weeks');
is(pick(BENCH, [[185, 12, 9], [215, 3, 2, 'b']]), '215x3', 'nor an older 185x12');
is(pick(BENCH, [[215, 3, 60, 'b'], [185, 12, 1]]), '185x12', 'two months later the newer set speaks');
is(pick(BENCH, [[225, 5, 9], [2250, 5, 2]]), '225x5', 'a mistyped 2250 is still never the max');

/* ---- 3: one number for "now", one for "best ever" ---- */
{
  const e = ex(BENCH);
  const rows = {
    sessions: [
      { id: 's1', date: S.todayISO(), entries: [{ exerciseId: e.id, sets: [{ weight: 205, reps: 4 }, { weight: 175, reps: 10 }] }] },
    ],
    benchmarks: [{ id: 'b1', exerciseId: e.id, date: ago(130, S.todayISO()), values: { weight: 185, reps: 5 } }],
    bodyWeights: [],
  };
  const now = ownBestSet(e, rows, S.todayISO());
  ok(Math.abs(now.e1rm - e1rm(205, 4)) < 0.05, `Profile and the workout screen read the 205x4, like the muscle map (${now.e1rm.toFixed(1)})`);
  const best = (await S.currentBests(rows)).find((r) => r.id === e.id);
  ok(Math.abs(best.e1rm - e1rm(175, 10)) < 0.05, `Data keeps the best effort ever (${best.e1rm.toFixed(1)})`);
}

/* ---- 4: fixed reps on a light weight ---- */

const day = (weight, reps) => [{ weight, reps }, { weight, reps }, { weight, reps }];
// Do exactly what it says, session after session.
const obey = (exercise, weight, reps, range, n, step = 5) => {
  const hist = [day(weight, reps)];
  const seen = [];
  for (let i = 0; i < n; i++) {
    const s = suggestProgression({ history: hist, exercise, step, range });
    seen.push(s);
    hist.unshift(day(s.weight, s.reps));
  }
  return seen;
};
const show = (seen) => seen.map((s) => `${s.weight}x${s.reps}`).join(' ');
{
  const bench5 = obey(ex(BENCH), 45, 5, [5, 5], 12);
  ok(bench5[1].weight === 45 && bench5[1].reps === 6,
    `5x5 at the empty bar, made twice: one more rep, not the same again (${show(bench5)})`);
  ok(bench5.some((s) => s.weight === 50 && s.reps === 5), 'and the reps earn 50x5');
  const cases = [
    ['3x10 bench', BENCH, 45, 10, [10, 10]],
    ['10-rep curl', 'Dumbbell Curl', 30, 10, [10, 10]],
    ['10-12 curl', 'Dumbbell Curl', 30, 12, [10, 12]],
  ];
  for (const [label, name, w, r, range] of cases) {
    const seen = obey(ex(name), w, r, range, 14);
    const up = seen.find((s) => s.weight > w);
    ok(Boolean(up) && up.reps === range[0], `${label} at ${w} moves up (${show(seen)})`);
  }

  // Swept: no step asked for this way is harder than what was just done, the
  // reps never pass the app's own ceiling, and a rep is only asked for when it
  // leads to a step.
  let harder = 0; let past = 0; let early = 0; let steps = 0; let deadEnd = 0;
  for (const name of [BENCH, 'Dumbbell Curl', 'Lateral Raise', 'Triceps Pushdown']) {
    const e = BUILT_IN_EXERCISES.find((x) => x.name === name) || ex('Dumbbell Curl');
    for (let w = 5; w <= 100; w += 5) {
      for (const range of [[5, 5], [8, 8], [10, 10], [10, 12], [12, 15]]) {
        for (let r = range[1]; r <= 20; r++) {
          const s = suggestProgression({ history: [day(w, r), day(w, Math.max(range[1], r - 1))], exercise: e, step: 5, range });
          if (s.reps > 20) past++;
          if (s.weight > w) {
            steps++;
            if (s.bigStep && setDifficulty(s.weight, s.reps) > setDifficulty(w, r) + 1e-9) harder++;
          }
          const once = suggestProgression({ history: [day(w, r)], exercise: e, step: 5, range });
          if (once.weight > w) early++;
          if (s.weight === w && s.reps > r) {
            let reach = false;
            for (let k = r + 1; k <= 20; k++) if (setDifficulty(w + 5, range[0]) <= setDifficulty(w, k)) reach = true;
            if (!reach) deadEnd++;
          }
        }
      }
    }
  }
  ok(steps > 100 && harder === 0, `none of ${steps} steps is harder than the set just done`);
  ok(past === 0 && early === 0, 'never past 20 reps, and never on one session');
  ok(deadEnd === 0, 'an extra rep is only asked for when it leads to a step');
  const none = suggestProgression({ history: [day(20, 15), day(20, 15)], exercise: ex('Dumbbell Curl'), step: 5 });
  ok(none.kind === 'noIncrement' && none.reps === 15, 'with no plan naming the reps, the lift still holds as before');
}

/* ---- 5: back after a break ---- */
{
  const e = ex(BENCH);
  const now = S.todayISO();
  const at = (n) => ({ id: `s${n}`, date: ago(n, now), entries: [{ exerciseId: e.id, sets: day(100, 8).concat(day(100, 8)).slice(0, 4) }] });
  const twoWeeks = [0, 2, 5, 7, 9, 12, 14].map(at);
  const chest = async (sessions) => (await S.weeklyVolumeByMuscle(28, now, sessions))
    .muscles.find((m) => m.muscle === 'Chest').weeklySets;
  const fresh = await chest(twoWeeks);
  const back = await chest([...twoWeeks, at(150)]);
  ok(fresh > 0 && Math.abs(fresh - back) < 1e-9,
    `one workout five months ago does not halve the week (${fresh.toFixed(1)} and ${back.toFixed(1)})`);
  const steady = await chest([...twoWeeks, ...[16, 19, 21, 23, 26, 28, 30, 33].map(at)]);
  ok(Math.abs(steady - 12) < 1.1, `somebody who never stopped is still read over the whole four weeks (${steady.toFixed(1)})`);
  const missed = await chest([...twoWeeks, at(33)]);
  ok(missed < fresh, `and a session a few days before the window still makes it four weeks (${missed.toFixed(1)})`);
}

/* ---- 7: a small rep record is not a typo ---- */

const held = (...reps) => holdTypos(reps.map((r, i) => ({ date: ago((reps.length - i) * 3), weight: 0, reps: r })), { metric: 'reps' }).size;
ok(held(1, 1, 2) === 0, 'pull-ups 1 to 2 count straight away');
ok(held(3, 3, 6) === 0 && held(5, 5, 11) === 0, 'so do 3 to 6 and 5 to 11');
ok(held(5, 5, 5, 50) === 1, '5 to 50 is still held');
ok(held(10, 10, 100) === 1 && held(1, 11) === 1, 'and so are 10 to 100 and 1 to 11');

/* ---- 8: quarter-kilo weights ---- */

units.setUnits('kg');
const kg = (v) => units.fmtWeight(units.fromDisplay(v));
is(kg(41.25), '41.25', '41.25 kg reads 41.25');
is(kg(61.25), '61.25', 'and 61.25');
is(kg(60), '60', 'a round 60 stays 60');
is(kg(22.5), '22.5', 'and 22.5');
is(units.fmtWeight(225), '102.1', 'a weight typed in pounds keeps one decimal');
is(units.fmtWeight(135), '61.2', '135 lb too');
units.setUnits('lbs');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
