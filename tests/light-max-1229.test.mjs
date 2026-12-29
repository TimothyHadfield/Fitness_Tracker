// Maxes from light weights, against maxes that were really lifted (2026-12-29).
// Seen failing on the old curve, which read light loads 15 % too strong.
//
// Run:  node tests/light-max-1229.test.mjs

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fails++; };
const E = await import('../js/e1rm.js');
const { suggestProgression } = await import('../js/progression.js');
const { BUILT_IN_EXERCISES } = await import('../js/exercises.js');
const LB = E.LB_PER_KG;

/* 48 people, one-rep max lifted, then mean reps to failure at a share of it.
 * https://pmc.ncbi.nlm.nih.gov/articles/PMC3900316/ (docs/research.md §1.7)
 * [lift, measured max in kg, share, reps] — every load under 35 kg. */
const REAL = [
  ['curl, young women', 20.5, 0.8, 6.5], ['curl, young women', 20.5, 0.6, 13.0],
  ['curl, older women', 14, 0.8, 8.9], ['curl, older women', 14, 0.6, 16.1],
  ['curl, young men', 41, 0.8, 6.1], ['curl, young men', 41, 0.6, 12.9],
  ['curl, older men', 26, 0.8, 6.1], ['curl, older men', 26, 0.6, 14.3],
  ['leg extension, older women', 29.4, 0.8, 7.9], ['leg extension, older women', 29.4, 0.6, 11.1],
];
const off = REAL.map(([, max, share, reps]) => E.e1rm(max * share * LB, reps) / (max * LB) - 1);
const mean = off.reduce((a, b) => a + b, 0) / off.length;
const worst = Math.max(...off.map(Math.abs));
const pct = (x) => `${x > 0 ? '+' : ''}${Math.round(x * 1000) / 10} %`;
ok(Math.abs(mean) < 0.08, `ten light results against real maxes: ${pct(mean)} on average`);
ok(worst < 0.20, `and no worse than ${pct(worst)} on any of them`);

const twenty = E.e1rm(20, 10);
ok(twenty > 26 && twenty < 32, `20 × 10 is a ${twenty.toFixed(1)} lb max`);

/* The heavier lifts are the fitted curve exactly, as before. */
{
  let moved = 0;
  for (let lb = 53; lb <= 800; lb++) {
    for (let r = 1; r <= 25; r++) {
      const fitted = lb * (1 + Math.pow(r - 1, 0.85) / (-2.55 + 4.58 * Math.log(lb / LB)));
      if (Math.abs(E.e1rm(lb, r) - fitted) > 1e-9) moved++;
    }
  }
  ok(moved === 0, `nothing from 53 lb up moves, at any rep count (${moved})`);
}

/* All three directions still agree with each other at small weights. */
{
  let bad = 0, falls = 0;
  for (let r = 2; r <= 15; r++) {
    let prev = 0;
    for (let lb = 1; lb <= 120; lb += 0.5) {
      const m = E.e1rm(lb, r);
      if (m <= prev) falls++;
      prev = m;
      if (Math.abs(E.weightForReps(m, r) - lb) > 1e-6 || Math.abs(E.repsForWeight(m, lb) - r) > 1e-6) bad++;
    }
  }
  ok(bad === 0 && falls === 0, `max → weight → reps round-trips (${bad} off) and more weight is always a higher max (${falls} falls)`);
}

/* The next step up is a different question and keeps its answer. */
{
  const curl = BUILT_IN_EXERCISES.find((e) => e.name === 'Dumbbell Curl');
  const sets = [1, 2, 3].map(() => ({ weight: 25, reps: 12 }));
  const s = suggestProgression({ history: [sets, sets], exercise: curl, step: 5 });
  ok(s.kind === 'load' && s.weight === 30 && s.reps === 8, `25 lb curls at 12 twice still move up (${s.weight} × ${s.reps})`);
}

/* The charts restate a set at another rep count. More reps: where it always was.
 * Fewer: toward the max, never past it, and at one rep the max itself. */
{
  let moved = 0, notMax = 0, falls = 0, higher = 0;
  const fit = (lb, r) => lb * (1 + Math.pow(r - 1, 0.85) / Math.max(4.58, -2.55 + 4.58 * Math.log(lb / LB)));
  for (let lb = 5; lb <= 100; lb += 5) {
    for (let r = 1; r <= 15; r++) {
      let prev = Infinity;
      for (let to = 1; to <= 15; to++) {
        const n = E.normalizeWeight(lb, r, to);
        if (to === 1 && Math.abs(n - E.e1rm(lb, r)) > 1e-6) notMax++;
        if (to > r && Math.abs(fit(n, to) - fit(lb, r)) > 1e-6) moved++;
        if (fit(n, to) > fit(lb, r) + 1e-6) higher++;
        if (n >= prev) falls++;
        prev = n;
      }
    }
  }
  ok(moved === 0 && higher === 0, `a set charted at more reps is where it was (${moved} moved), and none reads higher than before (${higher})`);
  ok(notMax === 0, `charted at one rep it is the max (${notMax} off)`);
  ok(falls === 0, `and more reps always means less weight, so two reps never pass the max (${falls})`);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
