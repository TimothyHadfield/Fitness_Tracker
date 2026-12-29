// Headless tests for the data layer. No DOM required.
//   node tests/data-layer.test.mjs

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const { BUILT_IN_EXERCISES, makeCustomExercise } = await import('../js/exercises.js');
const {
  store, auth, seriesForExercise, chartableExercises, activityByDate, todayISO,
  normalizeWorkout, DEFAULT_SETS,
  normalizedSeries, defaultTargetReps, weightRepObservations, ageFromBirthYear,
  bodyWeightSeries, trainingForMuscle, weeklyVolumeByMuscle,
} = await import('../js/store.js');
const {
  e1rm, weightForReps, normalizeWeight, modalReps, canNormalize,
  kFactor, clampReps, repConfidence, K_FLOOR, LB_PER_KG,
} = await import('../js/e1rm.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS  ' : 'FAIL  ') + msg); if (!cond) fails++; };
const byName = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n);
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

/* ---------- library ---------- */
ok(BUILT_IN_EXERCISES.length > 200, `library has ${BUILT_IN_EXERCISES.length} exercises`);
ok(new Set(BUILT_IN_EXERCISES.map((e) => e.id)).size === BUILT_IN_EXERCISES.length, 'all ids unique');
ok(BUILT_IN_EXERCISES.every((e) => e.fields && e.fields.length), 'every exercise declares fields');

/* ---------- load types ---------- */
ok(byName('Dumbbell Bench Press').loadType === 'per_side', 'dumbbell press = per side');
ok(byName('Barbell Bench Press').loadType === 'total', 'barbell press = total');
ok(byName('Leg Press').loadType === 'total', 'machine leg press = total');
ok(byName('Lat Pulldown').loadType === 'total', 'single-stack cable pulldown = total');
ok(byName('Cable Crossover').loadType === 'per_side', 'cable crossover (two stacks) = per side');
ok(byName('Single-Arm Lat Pulldown').loadType === 'per_side', 'single-arm cable = per side');
ok(byName('Goblet Squat').loadType === 'total', 'goblet squat (one bell, two hands) = total');
ok(byName('Kettlebell Swing').loadType === 'total', 'kb swing (two hands) = total');
ok(byName('Farmer Carry').loadType === 'per_side', 'farmer carry = per side');
ok(byName('Plank').loadType === null, 'time-only exercise has no load type');
ok(byName('Running').loadType === null, 'cardio has no load type');
ok(
  BUILT_IN_EXERCISES.filter((e) => e.fields.includes('weight')).every((e) => e.loadType),
  'every weighted exercise has a load type',
);

/* ---------- the plate breakdown (2026-09-18) ---------- */
// The label under the weight stepper: which discs make this number. Every
// assertion here is about a claim printed beside a 40px figure and read with a
// bar in the other hand, so the standard is "exactly right or absent".
{
  const { plateLoad, plateLabel, LB_INVENTORY, KG_INVENTORY, inventoryFor } =
    await import('../js/plates.js');
  const { plateLoadFor } = await import('../js/exercises.js');

  const bb = plateLoadFor(byName('Barbell Bench Press'));
  const label = (lb, inv = LB_INVENTORY, opts = bb) =>
    plateLabel(plateLoad(lb, { inventory: inv, ...opts }));

  /* ---- Tim's own sentence, 2026-09-18 ---- */
  ok(label(275) === 'bar + 45, 45, 25 each side',
     `275 lb is "bar + 45, 45, 25 each side" — Tim's example, back verbatim (${label(275)})`);
  ok(label(45) === 'bar only', 'an empty 45 lb bar says so rather than listing nothing');
  ok(label(225) === 'bar + 45, 45 each side', '225 is two 45s a side');

  /* ---- 🚨 IT NEVER ROUNDS TO MAKE THE NUMBER FIT ---- */
  {
    const odd = plateLoad(137, { inventory: LB_INVENTORY, ...bb });
    ok(odd.exact === false && odd.short === 1,
       `137 lb cannot be built from 45/25/10/5/2.5 and says so — 1 lb short a side (${odd.short})`);
    ok(plateLabel(odd) === null,
       '🚨 and the LABEL is null, so the caller prints its ordinary steps hint. A nearly-right '
       + 'plate list makes the same visual claim as a right one, in the same slot, at a glance');
    ok(odd.loaded < 137,
       `⚠️ and what it did manage is UNDER the ask, never over (${odd.loaded}) — greedy only ever `
       + 'takes a plate that fits, so the failure direction is "not enough on the bar"');
    const below = plateLoad(35, { inventory: LB_INVENTORY, ...bb });
    ok(below.belowBar === true && plateLabel(below) === null,
       'a weight lighter than the empty bar is not a hard weight to build, it is an impossible one');
    ok(plateLabel(plateLoad(0, { inventory: LB_INVENTORY, ...bb })) === null,
       'and a stepper sitting at 0 shows no breakdown at all');
  }

  /* ---- 🚨 A KG USER GETS KG PLATES, NOT CONVERTED POUNDS ---- */
  // The one thing this feature could get catastrophically wrong: everything is
  // STORED in pounds, and a kilo gym owns none.
  {
    const stored = 100 * LB_PER_KG;                       // 100 kg, on disk as 220.46 lb
    ok(label(stored, KG_INVENTORY) === 'bar + 25, 15 each side',
       `100 kg is a 20 kg bar and 25 + 15 a side (${label(stored, KG_INVENTORY)})`);
    ok(label(stored, LB_INVENTORY) === null,
       '⚠️ and the IDENTICAL stored number under the pound inventory refuses outright — 220.46 lb '
       + 'is not a weight pound plates make. The inventory carries the unit; the pounds are '
       + 'converted before the greedy runs, never a pound answer relabelled afterwards');
    ok(label(20 * LB_PER_KG, KG_INVENTORY) === 'bar only', 'and the empty bar is 20 kg, not 45 lb');
    ok(inventoryFor('kg') === KG_INVENTORY && inventoryFor('lbs') === LB_INVENTORY
       && inventoryFor(undefined) === LB_INVENTORY,
       'inventoryFor() falls back to pounds, which is what the app stores');
  }

  /* ---- 🔒 EVERY WEIGHT THE STEPPER CAN REACH IS BUILDABLE, IN BOTH UNITS ---- */
  // If this ever fails the label silently disappears for a whole class of
  // weights, which reads as the feature being broken rather than as a refusal.
  {
    let missLb = 0, missKg = 0;
    for (let lb = 50; lb <= 700; lb += 5) {
      if (!plateLoad(lb, { inventory: LB_INVENTORY, ...bb }).exact) missLb++;
    }
    for (let kg = 22.5; kg <= 300; kg += 2.5) {
      if (!plateLoad(kg * LB_PER_KG, { inventory: KG_INVENTORY, ...bb }).exact) missKg++;
    }
    ok(missLb === 0, `every 5 lb step from 50 to 700 lb is loadable exactly (${missLb} misses)`);
    ok(missKg === 0,
       `⚠️ and every 2.5 kg step from 22.5 to 300 kg too — this is the float check as much as the `
       + `arithmetic one, since a round kg weight is an irrational number of pounds (${missKg} misses)`);
  }

  /* ---- 🚨 GREEDY IS ONLY MINIMAL OVER A CANONICAL SET, SO CHECK IT ---- */
  /* This is the guard on the inventories themselves, and it exists because the
   * obvious argument for greedy is FALSE here. "Each plate divides into the next
   * one up" is not why it works — 25 does not divide 45 — and the plate that
   * breaks it is the one every gym has: adding a 35 lb makes greedy say
   * 45 + 10 + 5 for 60 a side where 35 + 25 is two plates. Dropping the 15 kg
   * breaks the kg set the same way at 40. Exhaustive DP, so a plate added to
   * plates.js without re-deriving this fails here instead of quietly handing
   * out three-plate advice. */
  {
    const canonical = (plates, maxSide) => {
      const unit = plates[plates.length - 1];
      const n = Math.round(maxSide / unit);
      const p = plates.map((x) => Math.round(x / unit));
      const dp = new Array(n + 1).fill(Infinity);
      dp[0] = 0;
      for (let i = 1; i <= n; i++) {
        for (const c of p) if (c <= i && dp[i - c] + 1 < dp[i]) dp[i] = dp[i - c] + 1;
      }
      let worst = null;
      for (let i = 1; i <= n; i++) {
        let rem = i, g = 0;
        for (const c of p) while (rem >= c) { rem -= c; g++; }
        if (rem === 0 && g !== dp[i] && !worst) worst = { at: i * unit, greedy: g, best: dp[i] };
      }
      return worst;
    };
    const badLb = canonical([...LB_INVENTORY.plates], 500);
    const badKg = canonical([...KG_INVENTORY.plates], 250);
    ok(badLb === null,
       `largest-first greedy is MINIMAL over ${LB_INVENTORY.plates.join('/')} up to 500 lb a side`
       + (badLb ? ` — but ${badLb.at}: greedy ${badLb.greedy} plates vs ${badLb.best}` : ''));
    ok(badKg === null,
       `and over ${KG_INVENTORY.plates.join('/')} up to 250 kg a side`
       + (badKg ? ` — but ${badKg.at}: greedy ${badKg.greedy} plates vs ${badKg.best}` : ''));
    // 🔒 The negative control: the check above is worthless if it cannot fail.
    const with35 = canonical([45, 35, 25, 10, 5, 2.5], 500);
    ok(with35 && with35.at === 60 && with35.greedy === 3 && with35.best === 2,
       '🔒 and it CAN fail — a 35 lb plate in the set makes 60 a side three plates where two would '
       + 'do, which is exactly why 35s are not in the shipped inventory');
  }

  /* ---- which exercises get a breakdown at all ---- */
  {
    const shape = (n) => JSON.stringify(plateLoadFor(byName(n)));
    ok(shape('Barbell Bench Press') === '{"bar":true,"points":2}', 'a barbell is a bar and two sides');
    ok(shape('Leg Press') === '{"bar":false,"points":2}',
       'a 45-degree sled is two sides and NO bar — the sled’s own weight is unmarked, so the '
       + 'number typed is the plates');
    ok(shape('T-Bar Row') === '{"bar":false,"points":1}',
       '🚨 a T-bar takes every disc on ONE end — "each side" would be a lie about the machine');
    ok(shape('Landmine Press') === '{"bar":false,"points":1}',
       '⚠️ and so does a landmine press, which is FORCE_PER_SIDE — one arm and one sleeve agree '
       + 'rather than clash, which is why the single-sleeve set is consulted first');

    for (const [n, why] of [
      ['Lat Pulldown', 'a selectorised stack is a pin, not a pile of discs'],
      ['Machine Chest Press', 'the library cannot tell a plate-loaded machine from a stack, so Machine alone earns nothing'],
      ['Hammer Strength Row', 'iso-lateral arms load separately and the app cannot know which number was typed'],
      ['Dumbbell Bench Press', 'a dumbbell has no sides to load'],
      ['Cable Fly', 'a cable stack would be an outright lie'],
      ['EZ-Bar Curl', 'an EZ bar is 15 to 25 lb depending on the make — there is no bar figure to state'],
      ['Trap Bar Deadlift', 'a trap bar is 45 to 75 lb, unmarked'],
      ['Safety Bar Squat', 'a safety squat bar is 60 to 70 lb, unmarked'],
      ['Smith Machine Squat', 'a Smith bar is counterbalanced and nobody publishes the residue'],
      ['Standing Calf Raise', 'sold as a stack as often as plate-loaded'],
      ['Belt Squat', 'pin-loaded and plate-loaded models are both common'],
      ['Svend Press', 'equipment Plate — the plate IS the implement, there is no bar in the room'],
      ['Pull-Up', 'bodyweight'],
      ['Plank', 'no weight field at all'],
    ]) ok(plateLoadFor(byName(n)) === null, `no breakdown for ${n} — ${why}`);

    ok(plateLoadFor(null) === null && plateLoadFor({}) === null,
       'and nothing at all is refused rather than thrown at');
  }

  /* ---- 🛑 THE STRUCTURAL GUARD: "per side" and "two sides to load" cannot both hold ---- */
  // A row that was per_side AND given two loading points would show half the
  // plates that are on the bar — wrong by exactly a factor of two, and
  // plausible enough on screen to survive a review.
  {
    const contradictions = BUILT_IN_EXERCISES.filter((e) => {
      const pl = plateLoadFor(e);
      return pl && pl.points === 2 && e.loadType === 'per_side';
    });
    ok(contradictions.length === 0,
       contradictions.length
         ? `per-side exercises given two loading points: ${contradictions.map((e) => e.name).join(', ')}`
         : 'no exercise is both "the number is one side" and "there are two sides to load"');
    const unweighted = BUILT_IN_EXERCISES.filter((e) => plateLoadFor(e) && !e.fields.includes('weight'));
    ok(unweighted.length === 0, 'and nothing without a weight field gets a plate list');
  }

  /* ---- plates.js is pure, and stays pure ---- */
  {
    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(new URL('../js/plates.js', import.meta.url), 'utf8');
    /* 🚨 COMMENTS STRIPPED FIRST, and the first draft of this block did not do
     * it and failed — on the sentence "the inventory for a `units.units()`
     * value", which is a comment SAYING the module does not read the unit. That
     * is §0.14 in miniature: a source assertion in this codebase is searching a
     * file whose comments quote everything the code does, so a bare grep is a
     * coin toss about which copy it finds. */
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    ok(!/document\.|window\.|localStorage|Date\.now|new Date/.test(src),
       'plates.js touches no DOM, no storage and no clock');
    const imports = [...src.matchAll(/from '\.\/([\w-]+\.js)'/g)].map((m) => m[1]);
    ok(imports.length === 1 && imports[0] === 'units.js',
       `it imports units.js and nothing else (${imports.join(', ') || 'nothing'}) — LB_PER_KG is `
       + 'borrowed rather than re-typed, because a second copy of 2.2046226218 is a second thing '
       + 'that can drift');
    ok(/LB_PER_KG/.test(src) && !/units\(\)|toDisplay|fromDisplay/.test(src),
       '🚨 and it takes the CONSTANT and never the cached unit — that is module state, and a pure '
       + 'function whose answer depends on it depends on something invisible to its arguments. '
       + 'The caller picks the inventory');
  }
}

/* ---------- e1RM math (Marzagao 2026) ---------- */
// 1RM = w * (1 + (r-1)^0.85 / k(w)),  k(w) = max(K_FLOOR, -2.55 + 4.58*ln(w_kg))
ok(e1rm(100, 1) === 100, 'a single rep is its own 1RM — no extrapolation');
ok(near(e1rm(135, 5), 161.92), `e1rm(135x5) = 161.9 (${e1rm(135, 5).toFixed(2)})`);
// 🔄 43.9 → 38.5 on 2026-12-29: light loads read ~15 % strong against maxes that
// were really lifted (e1rm.js K_FLOOR, docs/research.md §1.7).
ok(near(e1rm(25, 10), 38.49), `e1rm(25x10) = 38.5 (${e1rm(25, 10).toFixed(2)})`);
ok(e1rm(0, 5) === null && e1rm(-10, 5) === null, 'non-positive weight has no e1RM');
ok(e1rm(100, 0) === null, 'zero reps has no e1RM');

// Published k values, converted from the paper's kg reference points.
ok(near(kFactor(70), 16.9, 0.05), `k(70kg barbell bench) = 16.9 (${kFactor(70).toFixed(2)})`);
ok(near(kFactor(150), 20.4, 0.05), `k(150kg deadlift) = 20.4 (${kFactor(150).toFixed(2)})`);
ok(kFactor(1) === K_FLOOR, 'k is floored below the turning point');

// The floor exists to keep the curve invertible. Above the turning point the
// published curve applies; below it, k is held constant so e1rm stays
// increasing in weight. Without this a heavier lift could score LOWER.
let prev = 0, monotonic = true;
for (let lb = 1; lb <= 400; lb += 1) {
  const v = e1rm(lb, 12);
  if (v <= prev) { monotonic = false; break; }
  prev = v;
}
ok(monotonic, 'e1rm is strictly increasing in weight across 1-400 lbs (invertible)');

// Inversion round-trips.
ok(near(weightForReps(e1rm(185, 6), 6), 185), 'weightForReps inverts e1rm');
ok(weightForReps(200, 1) === 200, 'inverting at 1 rep returns the 1RM itself');
ok(normalizeWeight(100, 5, 5) === 100, 'normalising to the same rep count is the identity');
ok(normalizeWeight(135, 5, 3) > 135, 'fewer reps means more weight');
ok(normalizeWeight(135, 5, 10) < 135, 'more reps means less weight');

// Tim's worked example: 25x10, 45x4, 35x10, 60x1, 45x10 -> compared at 10 reps.
ok(near(normalizeWeight(45, 4, 10), 33.34), `45x4 at 10 reps = 33.3 (${normalizeWeight(45, 4, 10).toFixed(2)})`);
ok(near(normalizeWeight(60, 1, 10), 36.92), `60x1 at 10 reps = 36.9 (${normalizeWeight(60, 1, 10).toFixed(2)})`);
const worked = [[25, 10], [45, 4], [35, 10], [60, 1], [45, 10]].map(([w, r]) => normalizeWeight(w, r, 10));
ok(worked.every((v, i) => i === 0 || v > worked[i - 1]), 'the worked example comes out monotonically rising');

/* ---------- choosing the rep count ---------- */
ok(modalReps([{ reps: 10, date: '2026-01-01' }, { reps: 4, date: '2026-02-01' }, { reps: 10, date: '2026-03-01' }]) === 10,
   'modal reps picks the most frequent');
ok(modalReps([{ reps: 5, date: '2026-01-01' }, { reps: 3, date: '2026-02-01' }]) === 3,
   'ties go to the most recently used');
ok(modalReps([]) === null, 'no observations means no default');
ok(modalReps([{ reps: 'x' }, { reps: null }]) === null, 'junk rep values ignored');
// ⚠️ 20 → 15 on 2026-09-13. The chart could be asked to display at a rep count
// the app refuses to infer a maximum from, which is the same number arriving at
// the same screen under two different rules. MAX_TARGET_REPS and
// MAX_EVIDENCE_REPS are both 15 now.
ok(clampReps(0) === 1 && clampReps(99) === 15, 'target reps clamped to 1-15');
ok(repConfidence(8) === 'good' && repConfidence(13) === 'fair' && repConfidence(18) === 'poor',
   'confidence degrades past 10 and 15 reps');

/* ---------- where normalising is honest ---------- */
ok(canNormalize(byName('Barbell Bench Press')), 'barbell bench can be normalised');
ok(canNormalize(byName('Dumbbell Curl')), 'dumbbell isolation work can be normalised');
ok(
  BUILT_IN_EXERCISES.filter((e) => e.equipment === 'Bodyweight').every((e) => !canNormalize(e)),
  'no bodyweight exercise is ever normalised',
);
ok(!canNormalize(byName('Pull-Up')),
   'bodyweight excluded — logged weight is added load, not total resistance');
// ⚠️ LABEL CORRECTED 2026-08-24. This line used to read "assisted excluded" and
// it still passes, but for a completely different reason: the exercise now has a
// fraction, so what refuses it here is the missing body weight, exactly as for
// the pull-up above. A green assertion whose stated reason has quietly stopped
// being the real one is worth less than no assertion — the positive case is
// pinned in tests/bodyweight.test.mjs, which is where the arithmetic lives.
ok(!canNormalize(byName('Assisted Pull-Up')),
   'assisted needs a weigh-in like any other body-weight lift — one argument still refuses it');
ok(canNormalize(byName('Assisted Pull-Up'), { bodyWeight: 180 }),
   '⚠️ …and IS normalisable once a body weight is known, which is what changed');
ok(!canNormalize(byName('Plank')), 'time-only exercise cannot be normalised');
ok(!canNormalize(byName('Push-Up')), 'reps-only exercise has no weight to normalise');
ok(!canNormalize(byName('Running')), 'cardio cannot be normalised');
ok(near(LB_PER_KG, 2.2046, 0.001), 'pound/kilogram constant');

/* ---------- workout: set counts + notes ---------- */
const bench = byName('Barbell Bench Press');
const squat = byName('Back Squat');
const plank = byName('Plank');

const w = await store.saveWorkout({
  name: 'Push',
  exercises: [
    { exerciseId: bench.id, sets: 4, notes: 'Pause on chest' },
    { exerciseId: byName('Cable Fly').id, sets: 3, notes: '' },
  ],
});
const loaded = await store.getWorkout(w.id);
ok(loaded.exercises[0].sets === 4, 'planned set count persisted');
ok(loaded.exercises[0].notes === 'Pause on chest', 'per-exercise note persisted');
ok(loaded.exerciseIds === undefined, 'legacy exerciseIds dropped on save');

/* ---------- migration ---------- */
const legacy = normalizeWorkout({ id: 'old', name: 'Legs', exerciseIds: ['a', 'b'] });
ok(legacy.exercises.length === 2, 'legacy workout migrated');
ok(legacy.exercises[0].sets === DEFAULT_SETS, `legacy defaults to ${DEFAULT_SETS} sets`);
ok(normalizeWorkout({ exercises: [{ exerciseId: 'x', sets: 0 }] }).exercises[0].sets === DEFAULT_SETS,
   'invalid set count falls back to default');

/* ---------- sessions + prefill ---------- */
await store.saveSession({
  workoutId: w.id, workoutName: 'Push', date: '2026-08-01',
  entries: [{ exerciseId: bench.id, exerciseName: bench.name, sets: [{ weight: 135, reps: 8 }, { weight: 135, reps: 7 }] }],
});
await store.saveSession({
  workoutId: w.id, workoutName: 'Push', date: '2026-08-08',
  entries: [{ exerciseId: bench.id, exerciseName: bench.name, sets: [{ weight: 155, reps: 6 }] }],
});

const last = await store.lastSetsFor(w.id, bench.id);
ok(last && last[0].weight === 155, `prefill uses most recent session (${last && last[0].weight})`);

const build = (hist, planned) =>
  Array.from({ length: planned }, (_, i) => (hist.length ? hist[Math.min(i, hist.length - 1)] : null));
ok(build(last, 4).length === 4, 'builds the planned number of sets');
ok(build(last, 4)[3].weight === 155, 'repeats the last set when history is short');

/* ---------- benchmarks ---------- */
await store.saveBenchmark({ date: '2026-06-01', exerciseId: bench.id, exerciseName: bench.name, values: { weight: 135, reps: 5 } });
await store.saveBenchmark({ date: '2026-08-12', exerciseId: bench.id, exerciseName: bench.name, values: { weight: 175, reps: 3 } });
await store.saveBenchmark({ date: '2026-06-02', exerciseId: squat.id, exerciseName: squat.name, values: { weight: 225, reps: 5 } });
await store.saveBenchmark({ date: '2026-08-13', exerciseId: squat.id, exerciseName: squat.name, values: { weight: 315, reps: 3 } });
await store.saveBenchmark({ date: '2026-07-01', exerciseId: plank.id, exerciseName: plank.name, values: { time: 60 } });

/* ---------- line series (all sources) ---------- */
const series = await seriesForExercise(bench.id, 'weight');
ok(series.length === 4, `line series mixes sessions + benchmarks (${series.length} points)`);
ok(series[series.length - 1].value === 175, 'series ends at latest value');

const chartable = await chartableExercises(2);
ok(chartable.find((c) => c.id === bench.id), 'bench is chartable');
ok(chartable.find((c) => c.id === bench.id).loadType === 'total', 'chartable carries loadType');
ok(chartable.find((c) => c.id === bench.id).normalizable, 'bench is flagged normalisable');
ok(chartable.find((c) => c.id === plank.id) === undefined
   || !chartable.find((c) => c.id === plank.id).normalizable, 'plank is not normalisable');

/* ---------- which source a chart opens on ----------
   Tim, 2026-08-16: "default should be mostly workout measurements". The graph
   used to hard default to benchmarks whenever any existed, so an exercise with
   months of logged sets and two benchmarks opened on a two-point line. Each
   source now reports how many DISTINCT DAYS it can draw, and the view opens on
   whichever has more. Days, not readings — ten sets in one afternoon is still
   one point on a chart, and counting readings would have made any single heavy
   session outvote a year of benchmarks.                                      */
{
  const bch = chartable.find((c) => c.id === bench.id);
  ok(bch.sources.benchmark.days === 2,
     `bench has two benchmark days (${bch.sources.benchmark.days})`);
  ok(bch.sources.workout.days === 2,
     `and two workout days, from three sets across them (${bch.sources.workout.days})`);
  // The vacuity guard: without this the days count could be reading sets and
  // the assertion above would still pass by coincidence.
  const wObs = await weightRepObservations(bench.id, 'workout');
  ok(new Set(wObs.map((o) => o.date)).size === 2 && wObs.length === 3,
     `${wObs.length} workout sets fall on 2 days, so days and readings genuinely differ`);
}

/* ---------- rep-normalised series (line chart) ---------- */
// bench observations: 135x5 bench, 135x8 + 135x7 workout, 155x6 workout, 175x3 bench
const obs = await weightRepObservations(bench.id);
ok(obs.length === 5, `every SET is one observation, not one per day (${obs.length})`);
ok(obs.filter((o) => o.date === '2026-08-01').length === 2, 'both sets of a session are kept');

// Every rep count appears once except none repeat, so the tie goes to the most
// recent — 3 reps, logged 2026-08-12.
ok(await defaultTargetReps(bench.id) === 3, `default target reps = 3 (${await defaultTargetReps(bench.id)})`);

const norm8 = await normalizedSeries(bench.id, 8);
ok(norm8.length === 4, `one point per day (${norm8.length})`);
ok(norm8.every((p, i) => i === 0 || p.date >= norm8[i - 1].date), 'points ordered by date');

const aug1 = norm8.find((p) => p.date === '2026-08-01');
ok(aug1.actual === true, '135x8 is a real measurement at the 8-rep target');
ok(aug1.value === 135, 'a measured point is shown at its logged weight, untouched');

const jun1 = norm8.find((p) => p.date === '2026-06-01');
ok(jun1.actual === false, '135x5 is an estimate when compared at 8 reps');
ok(jun1.value < 135, `estimated down from 5 reps to 8 (${jun1.value.toFixed(1)})`);
ok(near(jun1.value, normalizeWeight(135, 5, 8)), 'series value matches the formula directly');

// Every point round-trips to its own logged weight when the target matches.
for (const r of [3, 5, 6, 7, 8]) {
  const s = await normalizedSeries(bench.id, r);
  ok(s.filter((p) => p.actual).every((p) => p.value === p.weight),
     `measured points untouched at a ${r}-rep target`);
}

// A real measurement at the target beats a higher-scoring estimate on the same
// day, so the chart never replaces a fact with an inference.
await store.saveSession({
  workoutId: w.id, workoutName: 'Push', date: '2026-08-20',
  entries: [{ exerciseId: bench.id, exerciseName: bench.name, sets: [{ weight: 145, reps: 9 }, { weight: 200, reps: 2 }] }],
});
const aug20 = (await normalizedSeries(bench.id, 9)).find((p) => p.date === '2026-08-20');
ok(aug20.actual === true && aug20.value === 145,
   'measured 145x9 preferred over the stronger 200x2 estimate at a 9-rep target');
const aug20b = (await normalizedSeries(bench.id, 4)).find((p) => p.date === '2026-08-20');
ok(aug20b.actual === false && aug20b.value > 145,
   'with no measurement at the target, the best set that day is estimated instead');

/* ---------- one source at a time (Tim, 2026-08-15) ---------- */
// The bug he hit: a workout logged on the SAME DAY as a benchmark meant the
// point shown for that day flipped between the two depending on the rep target,
// because a real measurement at the target outranks an estimate. Mixing the
// sources also made the line lurch, since a mid-workout set and a fresh
// benchmark are not the same measurement.
await store.saveSession({
  workoutId: w.id, workoutName: 'Push', date: '2026-08-12',
  entries: [{ exerciseId: bench.id, exerciseName: bench.name, sets: [{ weight: 95, reps: 12 }] }],
});

// Reproduce the flip on mixed data.
const mixedAt12 = (await normalizedSeries(bench.id, 12)).find((p) => p.date === '2026-08-12');
const mixedAt3 = (await normalizedSeries(bench.id, 3)).find((p) => p.date === '2026-08-12');
ok(mixedAt12.source === 'workout' && mixedAt3.source === 'benchmark',
   'mixed sources: the point for a day flips with the rep target — the reported bug');

// Filtering to one source removes it entirely.
const benchOnly12 = (await normalizedSeries(bench.id, 12, 'benchmark')).find((p) => p.date === '2026-08-12');
const benchOnly3 = (await normalizedSeries(bench.id, 3, 'benchmark')).find((p) => p.date === '2026-08-12');
ok(benchOnly12.source === 'benchmark' && benchOnly3.source === 'benchmark',
   'benchmarks only: the source no longer changes with the rep target');

const allBench = await normalizedSeries(bench.id, 5, 'benchmark');
ok(allBench.every((p) => p.source === 'benchmark'), 'benchmark series contains no workout points');
ok(allBench.length === 2, `benchmark series covers only benchmark days (${allBench.length})`);

const allWork = await normalizedSeries(bench.id, 5, 'workout');
ok(allWork.every((p) => p.source === 'workout'), 'workout series contains no benchmark points');
ok(allWork.length === 4, `workout series covers only workout days (${allWork.length})`);
// The mixed series is one point per DAY, so on 2026-08-12 — which has both a
// benchmark and a workout — one of the two readings is silently discarded.
// 2 + 4 separate days collapse to 5. That lost reading is a second reason to
// chart one source at a time, beyond the jaggedness.
const mixedAll = await normalizedSeries(bench.id, 5);
ok(mixedAll.length === 5, `mixing collapses the shared day (${mixedAll.length} points)`);
ok(allBench.length + allWork.length === mixedAll.length + 1,
   'mixing silently drops exactly one reading — the shared day loses whichever source lost');

// The plain (non-normalised) path filters too.
ok((await seriesForExercise(bench.id, 'weight', 'benchmark')).every((p) => p.source === 'benchmark'),
   'seriesForExercise filters by source as well');

// Each source keeps its own habitual rep count.
ok(await defaultTargetReps(bench.id, 'benchmark') !== await defaultTargetReps(bench.id, 'workout'),
   'the two sources can default to different rep counts');

// Availability is reported per source so the picker never offers an empty one.
const chart2 = await chartableExercises(2);
const benchOpt = chart2.find((c) => c.id === bench.id);
ok(benchOpt.sources.benchmark.normalizable && benchOpt.sources.workout.normalizable,
   'both sources reported as chartable for the bench');
ok(benchOpt.usableSources.length === 2, 'bench offers a source choice');

const soloOpt = chart2.find((c) => c.id === squat.id);
ok(soloOpt.usableSources.length === 1 && soloOpt.usableSources[0] === 'benchmark',
   'squat has benchmarks only, so no pointless source toggle');
ok(soloOpt.sources.workout.normalizable === false, 'squat reports no workout data');

/* ---------- what the bar chart is built on ----------
 *
 * ⚠️ THIS BLOCK USED TO DRIVE `benchmarkComparison()`, WHICH WAS DELETED ON
 * 2026-09-06 — Bars now goes through `pickSource()` like the Graph, so it fills
 * from workout sets for somebody who never benchmarks. The assertions were not
 * simply deleted with it: what they were really pinning is the PER-DAY rule,
 * and that rule survives in `normalizedSeries()` — which is where the deleted
 * function had a second copy of it. So they are re-pointed at the surviving
 * copy rather than thrown away, because the rule is what mattered, not the
 * caller.
 *
 * The row-shaping half (sorting by biggest mover, the `incomplete` count) is
 * now `sourcedComparison()` in views-data.js and is asserted through the
 * mounted screen in tests/render.test.mjs, where it can be read the way a user
 * reads it. */
{
  // Bench benchmarks are 135x5 (June) and 175x3 (August); the modal count over
  // those two ties and resolves to the more recent, 3.
  const pts = await normalizedSeries(bench.id, 3, 'benchmark');
  ok(pts.length === 2, `two benchmark days for the bench (${pts.length})`);
  ok(pts[1].actual === true && pts[1].value === 175, 'the latest was measured at 3 reps');
  ok(pts[0].actual === false, 'the first (5 reps) is an estimate at 3 reps');
  ok(near(pts[0].value, 146.11), `135x5 normalises to 146.1 at 3 reps (${pts[0].value.toFixed(2)})`);
  ok(pts[1].value - pts[0].value < 40,
     '⚠️ normalising DEFLATES the apparent gain: raw weight would claim +40, and some of that 40 lb '
     + 'was just doing fewer reps');

  // Sessions also hold bench sets. If the source leaked, this would exceed the
  // two benchmark days.
  ok(pts.length === 2, 'workout sets stay out of a benchmark series (Rule 4 / D14)');

  // An exercise with a single benchmark cannot produce a comparison at all.
  const solo = byName('Deadlift');
  await store.saveBenchmark({ date: '2026-08-01', exerciseId: solo.id, exerciseName: solo.name, values: { weight: 405, reps: 1 } });
  ok((await normalizedSeries(solo.id, 1, 'benchmark')).length < 2,
     'one recorded day is not a comparison — a bar needs two');

  /* 🚨 SAME-DAY COLLAPSE, AND THE TIE-BREAK INSIDE IT. Adding 165x4 alongside
     175x3 on the same day must still yield ONE point for that day, and at a
     target of 4 the set actually performed at 4 reps must beat the estimate
     converted from the 3-rep set — a measurement outranks an inference even
     when the inference is the bigger number (Rule 5). This is the rule the
     deleted function had a duplicate of. */
  await store.saveBenchmark({ date: '2026-08-12', exerciseId: bench.id, exerciseName: bench.name, values: { weight: 165, reps: 4 } });
  const at4 = await normalizedSeries(bench.id, 4, 'benchmark');
  ok(at4.length === 2, `same-day benchmarks collapse to one point (${at4.length} days)`);
  ok(at4[1].value === 165 && at4[1].actual === true,
     'the measured 4-rep set wins the day over an estimate from the 3-rep set — and it is the '
     + 'SMALLER number, so this cannot pass by accident');
}

/* ---------- calendar ---------- */
const activity = await activityByDate();
ok(activity.get('2026-08-01').sessions.length === 1, 'session indexed on its date');
ok(activity.get('2026-08-12').benchmarks.length === 2, 'benchmarks indexed on their date');

// month-range math used by the scrolling calendar
const monthIdx = (y, m) => y * 12 + m;
const endIdx = monthIdx(2026, 7); // August 2026
const startIdx = Math.min(endIdx - 11, monthIdx(2026, 5)); // earliest activity June 2026
ok(endIdx - startIdx + 1 === 12, 'month range spans at least 12 months');
ok(Math.floor(startIdx / 12) === 2025 && startIdx % 12 === 8, 'range starts September 2025');

/* ---------- export / import ---------- */
const dump = await store.exportAll();
await store.clearAll();
ok((await store.getSessions()).length === 0, 'clearAll wipes sessions');
await store.importAll(dump);
ok((await store.getSessions()).length === 4, 'import restores sessions');
ok((await store.getWorkout(w.id)).exercises[0].sets === 4, 'import preserves planned set counts');

/* ---------- ⚠️ restore: what it refuses, and what it replaces ---------- *
 *
 * Found by the edge-case review 2026-08-22, fixed 2026-08-24. `importAll()`
 * validated almost nothing, MERGED rather than replaced, and had no
 * confirmation while "Delete all data" two lines below it had one.
 */
const rejects = (bad, why) => {
  let threw = null;
  try { store.inspectBackup(bad); } catch (e) { threw = e; }
  ok(threw instanceof Error && threw.message.length > 10, why);
  return threw;
};
rejects(null, 'a null file is refused');
rejects('not json', 'a string is refused');
rejects([], 'a bare array is refused — a backup is an object of collections');
// ⚠️ This one used to toast "Backup restored" having restored nothing at all,
// which is worse than failing: the user walks away believing it worked.
rejects({ foo: 1 }, '⚠️ a file with no recognised collection is refused, not silently "restored"');
rejects({ workouts: 'oops' }, 'a collection that is not a list is refused');
// ⚠️ THE ONE THAT TOOK THE APP DOWN. `{sessions:[{id:'s1'}]}` stored fine and
// then getSessions() threw on `b.date.localeCompare`, killing every screen but
// Settings through the router's catch.
const dateless = rejects({ sessions: [{ id: 's1' }] },
  '⚠️ a session with no date is refused BEFORE it is written, not after it breaks every screen');
ok(/date/.test(dateless.message), 'and the message names the actual problem');
rejects({ sessions: [{ date: '2026-01-01' }] }, 'a row with no id is refused');
rejects({ bodyWeight: [{ id: 'b', date: '2026-01-01', weight: 0 }] }, 'a zero weigh-in is refused');
rejects({ benchmarks: [{ id: 'x', date: 'whenever' }] }, 'an unparseable benchmark date is refused');

// ⚠️ NOTHING IS WRITTEN WHEN ANYTHING IS WRONG. The old code wrote each
// collection as it walked, so a good `workouts` followed by a bad `sessions`
// left the account half-restored.
const before = (await store.getSessions()).length;
let halfThrew = false;
try {
  await store.importAll({ workouts: [{ id: 'wX', name: 'X', exercises: [] }], sessions: [{ id: 'bad' }] });
} catch { halfThrew = true; }
ok(halfThrew && (await store.getSessions()).length === before
   && !(await store.getWorkouts()).some((x) => x.id === 'wX'),
   '⚠️ a backup that is bad ANYWHERE writes nothing — no half-restore');

// ⚠️ A COLLECTION THE FILE DOES NOT CARRY IS CLEARED, NOT LEFT BEHIND. This is
// the dangling-foreign-key fix: restoring a pre-systems backup used to keep the
// CURRENT systems, so a restored workout could point at a system that was never
// in the file — on disk, returned by getWorkouts(), rendered by no screen, and
// never adopted by ensureSystems() because that only looks for workouts with NO
// systemId rather than a dead one.
await store.importAll(dump);
ok((await store.getSessions()).length === 4, 'a full backup still restores everything');
await store.importAll({ workouts: [] });
ok((await store.getSessions()).length === 0,
   '⚠️ and a partial backup CLEARS what it does not carry — a restore is a snapshot, not a merge');
await store.importAll(dump);
ok((await store.getSessions()).length === 4, 'and the full backup restores again afterwards');

// The counts the confirmation sheet is built from have to be real, or the sheet
// is asking somebody to approve a number nobody computed.
const summary = store.inspectBackup(dump);
ok(summary.counts.sessions === 4 && summary.total >= 4,
   `inspectBackup reports what is actually in the file (${summary.counts.sessions} sessions)`);

/* ---------- custom exercises ---------- */
const custom = makeCustomExercise({ name: 'Sled Sprint', muscle: 'Cardio', equipment: 'Other', fields: ['time'] });
ok(custom.loadType === null, 'custom time-only exercise gets no load type');
ok(makeCustomExercise({ name: 'Odd Lift', muscle: 'Back', equipment: 'Other', fields: ['weight', 'reps'], loadType: 'per_side' }).loadType === 'per_side',
   'custom weighted exercise keeps chosen load type');

ok(/^\d{4}-\d{2}-\d{2}$/.test(todayISO()), `todayISO format (${todayISO()})`);

/* ---------- strength standards ---------- */
const ss = await import('../js/strength-standards.js');
const bm = await import('../js/body-map.js');

ok(ss.LEVELS.length === 7, 'seven levels');
ok(ss.LEVELS.map((l) => l.percentile).join() === '5,20,50,65,80,90,95', 'level percentiles as decided');
ok(ss.LEVELS.every((l, i) => i === 0 || l.percentile > ss.LEVELS[i - 1].percentile),
   'levels strictly increase');

// Every key lift must resolve to a real exercise, or that muscle silently never
// ranks — the failure would be invisible in the UI.
for (const muscle of Object.keys(ss.MUSCLE_LIFTS)) {
  const lift = ss.keyLiftFor(muscle);
  ok(lift && lift.id, `${muscle} key lift "${ss.MUSCLE_LIFTS[muscle].lift}" resolves to a real exercise`);
}
ok(ss.muscleForLift(byName('Barbell Bench Press').id) === 'Chest', 'reverse lookup works');
// 🔄 CORE BECAME RANKABLE 2026-09-04 — a measured Cable Crunch table was found
// and pulled (docs/research.md §14), which is the same bar every other key lift
// cleared. 🔄 ~~NECK DID NOT AND THERE IS NO ROUTE OUT FOR IT: nobody publishes
// neck norms.~~ **NECK BECAME RANKABLE 2026-09-23, AND THAT SENTENCE WAS SIMPLY
// FALSE** — Strength Level publishes neck curl and neck extension, unlinked from
// their browse index, which is why four places in this repo had recorded "nobody
// publishes them" as a permanent fact. docs/research.md §17.
// 🚨 IT IS STILL NOT A GENERAL LOOSENING, and this pair is what says so: a
// muscle leaves `UNRANKABLE` when a measured page is found for it, never because
// the map looks empty. Cardio and Activity have no page and no prospect of one.
ok(ss.canRank('Core'), 'Core is rankable — its key lift has a measured standard');
ok(ss.canRank('Neck'), '🔄 and so is Neck, since 2026-09-23 — a page was found, not a rule relaxed');
ok(!ss.canRank('Cardio') && !ss.canRank('Activity'),
   '🛑 and the two library shelves are not — no published standard turns a hike into a percentile');

// Every muscle drawn on the body must either be rankable or explicitly
// unrankable — otherwise a region would be permanently grey for no stated reason.
for (const m of bm.MAPPED_MUSCLES) {
  ok(ss.canRank(m) || ss.UNRANKABLE.includes(m), `drawn muscle "${m}" is rankable or declared unrankable`);
}
// And the converse. The figure is generated from an illustration by
// tools/build-body-art.py; if a regeneration lost a group, the app would rank
// that muscle and then have nowhere to show it — silently, and only on a screen
// nobody thinks to re-check. Cardio is the one lift-less group and is not drawn.
for (const m of Object.keys(ss.MUSCLE_LIFTS)) {
  ok(bm.MAPPED_MUSCLES.includes(m), `rankable muscle "${m}" is drawn on the body`);
}
// Every drawn muscle carries real geometry in at least one view.
const art = await import('../js/body-art.js');
for (const m of bm.MAPPED_MUSCLES) {
  const drawn = Object.values(art.ART)
    .map((v) => v.muscles[m] || '')
    .filter((d) => d.length > 200);
  ok(drawn.length >= 1, `"${m}" has a traced path (${drawn.length} view(s))`);
}

/* 🚨 AND THE SAME THING FOR THE FEMALE FIGURE — 2026-09-07, when there started
 * being two of them.
 *
 * ⚠️ THE ASSERTION THAT MATTERS IS THE PAIRING, VIEW BY VIEW, and it is not the
 * same claim as "each figure covers the standards table". Two figures could each
 * satisfy the loop above while disagreeing about WHICH VIEW a group is drawn on
 * — Traps on the male's back and the female's front, say — and the symptom would
 * be a muscle that cannot be tapped on one person's map and can on another's,
 * with every count in this file still green. tools/build-body-art.py refuses to
 * emit that; this is the check that the emitted files really are what it said.
 *
 * ⚠️ `MAPPED_MUSCLES` IS THE UNION OF BOTH, so the two loops above are already
 * asserting the female figure's groups against the standards table as well —
 * which is why a group drawn on ONE figure and missing from the other fails
 * "rankable muscle is drawn" only if it is missing from both. That is exactly
 * the hole this block closes. */
const artF = await import('../js/body-art-female.js');
for (const view of ['front', 'back']) {
  const male = Object.keys(art.ART[view].muscles).sort();
  const female = Object.keys(artF.ART[view].muscles).sort();
  ok(male.join('|') === female.join('|'),
    `🚨 both figures draw the same groups on the ${view} (${male.length}: ${male.join(', ')})`);
}
for (const m of bm.MAPPED_MUSCLES) {
  const drawn = Object.values(artF.ART)
    .map((v) => v.muscles[m] || '')
    .filter((d) => d.length > 200);
  ok(drawn.length >= 1, `female figure: "${m}" has a traced path (${drawn.length} view(s))`);
}
// The silhouette is the paper every fill is printed on. A view that lost it
// would render each muscle as a shape floating in nothing, which is the one
// failure that does not look like a missing muscle.
for (const view of ['front', 'back']) {
  ok(artF.ART[view].body.length > 2000,
    `female figure: the ${view} silhouette is a real path (${artF.ART[view].body.length} chars)`);
}
/* ⚠️ THE TWO FIGURES ARE DIFFERENT SHAPES AND THE APP HAS TO KNOW. Both are
 * 1527 tall on purpose — a woman and a man are drawn the same size, because this
 * is a diagram — and the female is wider because the drawing holds its hands
 * further out. `bodyAspect()` exists so a container is the picture's shape; if
 * these two were equal it would not need an argument and every call site
 * threading a sex through would be dead weight somebody would later delete. */
ok(artF.FIGURE.h === art.FIGURE.h,
  `both figures are ${art.FIGURE.h} units tall, so neither is drawn smaller`);
ok(artF.FIGURE.w > art.FIGURE.w,
  `the female figure is wider (${artF.FIGURE.w} against ${art.FIGURE.w}) — bodyAspect() has to differ`);
ok(bm.bodyAspect('female') > bm.bodyAspect('male'),
  'bodyAspect() reports the wider box for female');
ok(bm.bodyAspect(null) === bm.bodyAspect('male')
  && bm.bodyAspect(undefined) === bm.bodyAspect('male')
  && bm.bodyAspect('') === bm.bodyAspect('male'),
  '⚠️ an unknown sex falls back to the male figure rather than refusing to draw');

/* ⚠️ THE MEDIANS MOVED ON 2026-09-13 AND THEY MOVED FOR A REASON THAT IS NOT
 * ABOUT THIS FILE. The ratio table is derived by dividing Strength Level's rows
 * for two lifts; ranking the result against Gravitus medians 7-9 % lower meant
 * every converted muscle was measured against a different population from the
 * one that produced its conversion — a median Strength Level lifter read ~68th
 * on biceps and ~78th on calves. One population now answers both questions:
 * Strength Level 2026, male 180 lb / female 140 lb.
 *
 * Bench: 225 -> 220 male, 100 -> 108 female. */
const male180 = { gender: 'male', bodyWeight: 180, age: 30 };
ok(near(ss.medianFor('Chest', male180), 220, 1), `median bench at 180 lb = 220 (${ss.medianFor('Chest', male180).toFixed(1)})`);

// Allometric scaling, not a flat ratio. A flat ratio would say 183 at 150 lb;
// the surface law says ~195, which is what published standards actually show.
const male150 = { gender: 'male', bodyWeight: 150, age: 30 };
ok(near(ss.medianFor('Chest', male150), 195, 1.5), `median scales allometrically (${ss.medianFor('Chest', male150).toFixed(1)} at 150 lb)`);
ok(ss.medianFor('Chest', male150) > 220 * (150 / 180), 'allometric beats a flat bodyweight ratio');
ok(ss.medianFor('Chest', { gender: 'female', bodyWeight: 140, age: 30 }) === 108,
   'female standards are their own numbers, not a blanket multiplier');
ok(ss.medianFor('Chest', { gender: 'male' }) === null, 'no body weight means no standard');
// 🔄 ~~Neck~~ Cardio, since 2026-09-23 — Neck has a standard now, and this
// assertion needs a muscle that genuinely has none or it stops testing anything.
ok(ss.medianFor('Cardio', male180) === null, 'an unrankable muscle has no standard');
// 🚨 AND THE DERIVED HALF, PINNED AT THE REFERENCE WEIGHTS. The men's row is
// Strength Level's published page; the women's is that row x 0.606, the
// female/male median Catenaccio 2017 measured on 157 adults — because Strength
// Level's own women's table is 55 people and asks a HEAVIER woman for LESS.
// Pinning both is what stops somebody "restoring" the published female row.
ok(near(ss.medianFor('Neck', male180), 65, 1), 'the neck median is the published 65 lb for men');
ok(near(ss.medianFor('Neck', { gender: 'female', bodyWeight: 140, age: 30 }), 39, 1),
   'and 39 lb for women — 65 x 0.606, never the 47 lb their own page publishes');

/* ================= 🚨 THE NECK ROW, AND WHAT IS DERIVED IN IT =================
 *
 * Neck left `UNRANKABLE` on 2026-09-23 because a measured page was found where
 * this project had recorded "nobody publishes neck norms" as a permanent fact,
 * in four places. docs/research.md §17 is the pull.
 *
 * 🚨 THE FEMALE HALF IS THE ONLY INVENTED MEDIAN IN `MUSCLE_LIFTS`, and most of
 * this block exists to keep it labelled as one. It is the male row scaled by
 * 0.606 — the female/male median Catenaccio 2017 measured on 157 adults on one
 * dynamometer. 🛑 THE RATIO IS THE ONLY THING THAT CROSSES: newtons of isometric
 * push are not pounds on a neck curl, and §15 records the near-miss where two
 * such quantities were nearly merged because the numbers looked compatible. */
{
  const N = ss.MUSCLE_LIFTS.Neck;
  ok(N.lift === 'Neck Curl' && Boolean(byName('Neck Curl')),
     'the key lift is the Neck Curl, and it exists in the library — a key lift naming '
     + 'an exercise nobody can log rates nothing');
  ok(N.anchors.male.join('/') === '5/26/65/123/194',
     'the male row is Strength Level\'s published page at 180 lb, transcribed (2,671 men)');
  const derived = N.anchors.male.map((w) => Math.round(w * 0.606));
  ok(N.anchors.female.every((w, i) => w === derived[i]),
     `🚨 and every female anchor is the male one x 0.606 rounded to the pound `
     + `(${N.anchors.female.join('/')}) — derived, NOT a published table`);
  /* 🛑 The assertion that stops a later session "fixing" the derived row back to
   * the published one, which is the obvious-looking repair and is wrong. */
  ok(!N.anchors.female.every((w, i) => w === [2, 17, 47, 91, 147][i]),
     '🛑 and it is deliberately NOT their published female row — n=55, and its body-weight '
     + 'slope runs backwards, so the app computes 71 lb at 260 lb where they publish 39');

  /* The plausibility check, as an assertion. ⚠️ It is a CHECK, not a derivation:
   * if it ever fails, doubt the dynamometer-to-plate transfer rather than
   * nudging the ratio until the test goes green. */
  const fetched = Object.entries(ss.MUSCLE_LIFTS).filter(([m]) => m !== 'Neck')
    .map(([, s]) => s.median.female / s.median.male);
  const lo = Math.min(...fetched), hi = Math.max(...fetched);
  const neckRatio = N.median.female / N.median.male;
  ok(neckRatio >= lo && neckRatio <= hi,
     `the neck's ${neckRatio.toFixed(3)} sits inside the ${lo.toFixed(2)}-${hi.toFixed(2)} band the `
     + 'twelve fetched rows already show');

  /* 🚨 THE TWO SEXES' SPREADS AGREE TO THREE DECIMALS AND THAT IS NOT A FINDING.
   * Scaling five anchors by a constant leaves `fitSigma` unchanged, so the
   * women's curve IS the men's. If anybody ever reads the female row as evidence
   * about how women's neck strength is DISTRIBUTED, the answer is here. */
  ok(near(ss.sigmaFor('Neck', 'male', 'below'), 1.324, 0.002)
     && near(ss.sigmaFor('Neck', 'male', 'above'), 0.711, 0.002),
     'the fitted spread is 1.324 / 0.711 — 4x the bench press\'s below-median sigma');
  ok(near(ss.sigmaFor('Neck', 'female', 'below'), ss.sigmaFor('Neck', 'male', 'below'), 0.02),
     '🚨 and the women\'s is the same curve to a rounding error — the derived row claims a '
     + 'median and nothing whatever about a spread');
  ok(ss.sigmaFor('Neck', 'male', 'below') > ss.sigmaFor('Forearms', 'male', 'below'),
     '⚠️ wider even than the wrist curl, which this file already flags as a page dominated '
     + 'at the light end by people logging an empty-handed movement');

  /* 🚨 PRICED, NOT HIDDEN. standardQuality multiplies the rating's confidence, so
   * a flawless neck reading still lands below a flawed chest one. Stated as an
   * ORDERING as well as a number: whatever either constant becomes, a neck
   * reading may never be trusted more than a core one. */
  ok(ss.standardQualityFor('Neck') === 0.4, 'standardQuality is 0.4');
  ok(ss.standardQualityFor('Neck') < ss.standardQualityFor('Core'),
     '🚨 and below Core\'s, as an ordering rather than a coincidence of two constants');

  /* ⚠️ THE POINT OF THIS PAIR IS THE FLATNESS, NOT THE NUMBERS. Sixty percent
   * more weight moves a man twelve percentile points, because Elite is 38.8x
   * Beginner on that page. It reads near Intermediate for almost everybody —
   * which is a failure, in the safe direction, and still a failure. If a later
   * change makes the neck RESPONSIVE that is a new standard rather than a
   * tuning, and this assertion should be rewritten alongside it. */
  const M = { gender: 'male', bodyWeight: 180, age: 30 };
  const read = (w, r) => ss.percentileFor(e1rm(w, r), 'Neck', M);
  ok(read(40, 12) - read(25, 12) < 15,
     `🚨 25 lb x 12 reads p${read(25, 12).toFixed(1)} and 40 lb x 12 reads p${read(40, 12).toFixed(1)} — `
     + 'sixty percent more weight buys under fifteen points, so the reading is FLAT rather '
     + 'than flattering, and that is the known cost of shipping this page');
  ok(Math.abs(ss.percentileFor(65, 'Neck', M) - 50) < 0.1,
     'the median anchor still reproduces exactly, which is what makes the row usable at all');
  const beginner = ss.percentileFor(5, 'Neck', M);
  ok(beginner > 2.0 && beginner < 3.2,
     `and a man on the published Beginner mark reads p${beginner.toFixed(1)} — against Core's p4.0 `
     + 'and the bench\'s p4.5, the widest miss in the table');
}

/* ================= RATIOS.Neck, and the DIRECTION is the test =================
 * `ratio` is this exercise's load as a fraction of the KEY LIFT's, and
 * `rateMuscle()` DIVIDES by it. Strength Level's male medians are extension 69
 * and curl 65, so 69/65 = 1.06 and a 69 lb extension converts back to a 65 lb
 * curl. 🚨 Taken the other way up (0.94 — which is what this session's own brief
 * to the agent specified) it converts to 73 instead: a 13 % flattery on the
 * weakest standard in the file. */
{
  // Imported locally: `me` is bound much further down this flat script, and a
  // block that runs before its own dependency is the one failure mode a
  // progressively-seeded file has (handbook §4, "why the big files stay big").
  const mev = await import('../js/muscle-evidence.js');
  const only = (name, sex) => mev.contributionsFor(byName(name), { sex })[0];
  ok(only('Neck Curl', 'male').ratio === 1.00 && only('Neck Curl', 'male').quality === 1.00,
     'the Neck Curl is the key lift, 1.00 at quality 1.00');
  ok(only('Neck Extension', 'male').ratio === 1.06,
     '🚨 Neck Extension is 1.06 — extension OVER curl, because the estimate divides by it');
  ok(only('Neck Extension', 'male').ratio === only('Neck Extension', 'female').ratio,
     '🛑 sex-neutral on purpose: the female pages are n=55 and n=16 and their medians put the '
     + 'ratio on the OTHER side of parity, which is noise, and a {m,f} pair would dress '
     + 'sixteen women up as a finding (D31)');
  ok(only('Neck Harness Extension', 'male').ratio === only('Neck Extension', 'male').ratio
     && only('Neck Harness Extension', 'male').quality < only('Neck Extension', 'male').quality,
     'the harness carries the extension ratio at a lower quality — a strap changes the moment '
     + 'arm and nothing published maps one to a plate');
  ok(only('Neck Extension', 'male').quality <= mev.FALLBACK_MIN_QUALITY
     && only('Neck Harness Extension', 'male').quality <= mev.FALLBACK_MIN_QUALITY,
     '⚠️ and both sit under FALLBACK_MIN_QUALITY, so neck work rates Neck and stands in for nothing');
}
// Core has one now, and it is the measured figure rather than something derived
// from a neighbouring lift — 151 lb at the reference body weight.
ok(near(ss.medianFor('Core', male180), 151, 1),
   `and Core's IS the pulled number (${ss.medianFor('Core', male180).toFixed(1)} at 180 lb)`);

// Percentiles round-trip against the thresholds.
for (const l of ss.LEVELS) {
  const w = ss.weightForPercentile(l.percentile, 'Chest', male180);
  const p = ss.percentileFor(w, 'Chest', male180);
  ok(near(p, l.percentile, 0.2), `${l.name}: ${Math.round(w)} lb round-trips to the ${l.percentile}th`);
}
ok(near(ss.percentileFor(220, 'Chest', male180), 50, 0.2), 'the median lift is the 50th percentile');

// Boundary: the normal CDF is an approximation, so an exactly-median lift comes
// back as 49.999999947. A strict >= showed that person Novice while the screen
// beside it read "50th percentile" — and hitting the exact weight the targets
// panel asked for failed to grant the level.
ok(ss.percentileFor(220, 'Chest', male180) < 50, 'the CDF really does undershoot at the boundary');
ok(ss.levelFor(ss.percentileFor(220, 'Chest', male180)).key === 'intermediate',
   'an exactly-median lift still lands in Intermediate, not the level below');
for (const l of ss.LEVELS) {
  const exact = ss.weightForPercentile(l.percentile, 'Chest', male180);
  ok(ss.levelFor(ss.percentileFor(exact, 'Chest', male180)).key === l.key,
     `lifting exactly the ${l.name} target grants ${l.name}`);
}
ok(ss.percentileFor(400, 'Chest', male180) > ss.percentileFor(300, 'Chest', male180),
   'more weight is a higher percentile');

// The published tier weights, which are the whole feature.
const tiers = ss.LEVELS.map((l) => Math.round(ss.weightForPercentile(l.percentile, 'Chest', male180)));
/* ⚠️ AND THE SPREAD IS TWO-PIECE NOW, WHICH IS WHY THE LOW TIERS MOVED MOST.
 * A single sigma over-rated everybody below the median: fitted to Strength
 * Level's own anchors, the weak side of every lift is wider than the strong
 * side (0.07 apart for men, 0.11-0.17 for women), so a 140 lb woman standing
 * exactly on the published Beginner bench mark used to read the 0.25th
 * percentile rather than the 5th. Core's special-cased 0.48 was this, found
 * once and treated as a Core quirk. docs/research.md §16.9. */
ok(tiers.join() === '129,168,220,244,276,310,342', `bench tiers at 180 lb: ${tiers.join(' / ')}`);
const fTiers = ss.LEVELS.map((l) => Math.round(ss.weightForPercentile(l.percentile, 'Chest', { gender: 'female', bodyWeight: 140, age: 30 })));
ok(fTiers.join() === '46,70,108,126,150,178,206', `and the female bench tiers at 140 lb: ${fTiers.join(' / ')}`);
ok(near(ss.percentileFor(44, 'Chest', { gender: 'female', bodyWeight: 140, age: 30 }), 5, 2),
   'a woman on the published Beginner mark reads about the 5th percentile, not the 0.25th');
ok(tiers.every((v, i) => i === 0 || v > tiers[i - 1]), 'tier weights strictly increase');

ok(ss.levelFor(50).key === 'intermediate', 'the 50th is Intermediate');
ok(ss.levelFor(96).key === 'elite', 'above the top threshold stays Elite');
ok(ss.levelFor(3) === null, 'below the first threshold has no level');
ok(ss.nextLevelAfter(ss.levelFor(96)) === null, 'nothing comes after Elite');
ok(ss.nextLevelAfter(null).key === 'beginner', 'the first goal is Beginner');
ok(near(ss.levelProgress(65, ss.levelFor(50)), 1, 0.001), 'progress fills at the next threshold');
ok(near(ss.levelProgress(50, ss.levelFor(50)), 0, 0.001), 'progress is empty at the current threshold');

// Age grading. Without it a 55-year-old is measured against 25-35 year olds.
ok(ss.ageCoefficient(30) === 1 && ss.ageCoefficient(40) === 1, 'no adjustment in the 23-40 prime');
// 🔄 2026-09-27 (E-4): Harbo 2012's measured bands, not McCulloch (1.13, 1.381).
ok(near(ss.ageCoefficient(50), 1.10, 0.001), 'Harbo coefficient at 50');
ok(near(ss.ageCoefficient(60), 1.17, 0.001), 'Harbo coefficient at 60');
ok(ss.ageCoefficient(55) > ss.ageCoefficient(50), 'the coefficient rises with age');
ok(ss.ageCoefficient(18) > 1, 'juniors are graded up too (Foster)');
ok(ss.ageCoefficient(null) === 1, 'no age means no adjustment');
ok(ss.medianFor('Chest', { gender: 'male', bodyWeight: 180, age: 60 })
   < ss.medianFor('Chest', male180), 'a 60-year-old is held to a lower bar than a 30-year-old');
ok(ss.percentileFor(225, 'Chest', { gender: 'male', bodyWeight: 180, age: 60 }) > 50,
   'the same lift ranks higher for an older lifter');

// General-population readout.
ok(near(ss.generalPopulationPercentile(50), 84, 0.5), 'the median lifter is ~84th of all adults');
ok(near(ss.generalPopulationPercentile(5), 69.7, 0.5), 'even a beginner lifter is ~70th of all adults');
ok(ss.generalPopulationPercentile(95) < 100, 'the general readout never reaches 100');
ok(ss.generalPopulationPercentile(95) - ss.generalPopulationPercentile(5) < 30,
   'the whole scale compresses into a narrow band of the general population — why levels stay lifter-based');

/* ---------- profile + body weight ---------- */
// Needed before the Muscle Groups map can rank anything: standards are ratios
// to body weight and differ by sex.
const blank = await store.getProfile();
ok(blank.gender === null && blank.bodyWeight === null, 'a fresh profile is empty');
ok(blank.missing.includes('gender') && blank.missing.includes('body weight'),
   'the profile reports exactly what the map is still waiting on');

await store.saveProfile({ gender: 'male', birthYear: 1994 });
await store.logBodyWeight(181.5, '2026-08-10');
const filled = await store.getProfile();
ok(filled.gender === 'male', 'gender saved');
ok(filled.birthYear === 1994, 'birth year saved');
ok(filled.age === new Date().getFullYear() - 1994, `age derived from birth year (${filled.age})`);
ok(filled.bodyWeight === 181.5, 'latest body weight surfaced on the profile');
ok(filled.missing.length === 0, 'nothing missing once gender and weight exist');

// Age is DERIVED, never stored — a stored age silently goes stale and quietly
// moves someone into the wrong comparison band.
ok(ageFromBirthYear(1994) === new Date().getFullYear() - 1994, 'ageFromBirthYear works');
ok(ageFromBirthYear(null) === null && ageFromBirthYear('abc') === null, 'junk birth year yields no age');
ok(ageFromBirthYear(1500) === null, 'implausible birth year rejected');
ok((await store.getSettings()).age === undefined, 'age is never persisted, only birth year');

// Body weight is a dated series, so the Tier 1 trend comes free.
await store.logBodyWeight(179, '2026-08-14');
await store.logBodyWeight(178, '2026-08-15');
const weights = await store.getBodyWeights();
ok(weights.length === 3, `body weight keeps every weigh-in (${weights.length})`);
ok(weights[0].date === '2026-08-10' && weights[2].date === '2026-08-15', 'weigh-ins sorted by date');
ok((await store.latestBodyWeight()).weight === 178, 'latest weigh-in wins for the profile');

// A second weigh-in on the same day replaces the first rather than making the
// trend jagged with intra-day noise.
await store.logBodyWeight(177.5, '2026-08-15');
const afterSameDay = await store.getBodyWeights();
ok(afterSameDay.length === 3, 'same-day weigh-in replaces rather than appends');
ok((await store.latestBodyWeight()).weight === 177.5, 'the replacement is what counts');

let badWeight = false;
try { await store.logBodyWeight(0); } catch { badWeight = true; }
ok(badWeight, 'a non-positive weight is refused');

await store.saveProfile({ birthYear: 3000 });
ok((await store.getProfile()).birthYear === null, 'a future birth year is rejected');
await store.saveProfile({ birthYear: 1994 });

const toDelete = (await store.getBodyWeights())[0];
await store.deleteBodyWeight(toDelete.id);
ok((await store.getBodyWeights()).length === 2, 'a weigh-in can be deleted');

// The chart takes {date, value} like every other series, so the view never
// touches the storage shape.
const bwSeries = await bodyWeightSeries();
ok(bwSeries.length === 2, `body weight charts as a series (${bwSeries.length} points)`);
ok(bwSeries.every((p) => typeof p.value === 'number' && typeof p.date === 'string'),
   'every point is {date, value} — the shape the line chart takes');
ok(bwSeries[0].date < bwSeries[1].date, 'the series is in date order');
ok(bwSeries[bwSeries.length - 1].value === 177.5, 'the last point is the latest weigh-in');
ok(bwSeries.every((p) => p.actual !== false),
   'no body-weight point is an estimate — a scale reading is always a measurement');

/* ---------- accounts / cloud backend ---------- */
// Only the pure helpers are testable headlessly — anything touching the
// Firebase SDK needs a real project. Importing the module must NOT pull the SDK
// down; the network imports live inside init().
const fb = await import('../js/firebase-backend.js');

// Project fitness-tracker-th is configured, so the app WANTS the cloud. Node
// cannot load the Firebase SDK (it is imported over https from gstatic), which
// makes this suite an unintentionally perfect test of the D13 fallback: the
// cloud is wanted, unreachable, and must degrade instead of breaking.
ok(auth.configured() === true, 'cloud is configured');
const st = await auth.state();
ok(st.mode === 'local', 'unreachable cloud falls back to local storage rather than throwing');
ok(st.degraded === true, 'the fallback is reported as degraded, not passed off as normal');
ok(st.error !== null, 'the reason is kept so Settings can show it');
ok(st.user === null, 'no user while disconnected');

// The whole point of the fallback: logging still works with no cloud.
const offlineWorkout = await store.saveWorkout({ name: 'Offline test', exercises: [] });
ok((await store.getWorkout(offlineWorkout.id)).name === 'Offline test',
   'a workout still saves while the cloud is unreachable');

// Calling an account action without a cloud must fail loudly, not silently no-op.
let threw = false;
try { await auth.signOut(); } catch { threw = true; }
ok(threw, 'account actions refuse to run with no cloud configured');
ok(typeof auth.onChange(() => {}) === 'function', 'onChange returns an unsubscribe even when local');

// describeUser must never hand a raw Firebase user to a view.
ok(fb.describeUser(null) === null, 'no user describes as null');
const anon = fb.describeUser({ uid: 'a1', isAnonymous: true, providerData: [] });
ok(anon.isAnonymous && anon.secured === false, 'anonymous account is reported as NOT secured');
const real = fb.describeUser({ uid: 'a2', isAnonymous: false, email: 'x@y.z', providerData: [{ providerId: 'password' }] });
ok(real.secured === true && real.email === 'x@y.z', 'email account is reported as secured');
ok(real.providers.includes('password'), 'providers surfaced for the UI');
ok(fb.describeUser({ uid: 'a3', isAnonymous: false }).uid === 'a3', 'a user with no providerData still describes');

// Error codes must never reach the user raw.
ok(fb.authErrorMessage({ code: 'auth/wrong-password' }) === 'Wrong email or password.', 'known code maps to plain English');
ok(fb.authErrorMessage({ code: 'auth/email-already-in-use' }).includes('signing in'), 'duplicate email suggests signing in');
ok(!fb.authErrorMessage({ code: 'auth/some-new-code' }).includes('auth/'), 'unmapped codes never leak into the UI');
ok(fb.authErrorMessage(null) === 'Something went wrong.', 'a missing error still yields a message');
ok(fb.authErrorMessage({ code: 'unavailable' }).includes('saved on this device'),
   'offline is framed as safe, because it is');

ok(fb.isPopupFailure({ code: 'auth/popup-blocked' }), 'popup-blocked triggers the redirect fallback');
ok(!fb.isPopupFailure({ code: 'auth/wrong-password' }), 'unrelated errors do not trigger redirect');
ok(fb.isAlreadyLinked({ code: 'auth/credential-already-in-use' }), 'already-linked detected');
ok(fb.prefersRedirect() === false, 'no window (headless) means no redirect preference');

/* ---------- ⚠️ GOALS IS OFF THE TAB BAR, NOT DELETED ---------- *
 *
 * Tim, 2026-08-25: *"I want to remove the Goals section and replace it with the
 * Calendar details."* Goals is a built, tested feature (232 assertions) and the
 * instruction is about the bottom bar, not about the code — so the tab goes and
 * the route stays.
 *
 * ⚠️ AND A ROUTE WITH NO WAY IN IS DELETED IN EVERY SENSE THAT MATTERS TO A
 * USER, which is the half a "we kept the route" claim usually forgets. All
 * three halves are asserted together, because any one of them alone is
 * satisfiable while the feature is unreachable.
 *
 * ⚠️ ASSERTED ON THE SOURCE, for the reason firebase-backend.js's redirect
 * guard is: `app.js` is the boot script, exports nothing, and starts a router
 * against a real DOM on import. A structural assertion is worth more than none,
 * and what must not quietly come back is an unreachable screen.
 */
{
  const { readFileSync } = await import('node:fs');
  const appSrc = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const navBlock = appSrc.slice(appSrc.indexOf('const NAV = ['), appSrc.indexOf('];', appSrc.indexOf('const NAV = [')));

  /* 🔄 REWRITTEN 2026-09-08, AND THE RULE IT GUARDS IS UNCHANGED. Tim moved
     Calendar back into Data and put a PROFILE section in the slot it left:
     *"move the calendar section back to being a tab in the data section, and
     replace it with a profile section."* So the specific tab this block names
     has changed twice now — and the property it exists to protect has not:
     **a tab bar being redesigned must not 404 a URL, and a route with no way in
     is deleted in every sense that matters to a user.** Both features below are
     asserted in all three halves for that reason. */
  ok(/hash: '#\/me'/.test(navBlock), 'the Profile section has a nav tab');
  ok(!/hash: '#\/calendar'/.test(navBlock), 'and Calendar no longer has one — it is a Data tab again');
  ok(!/hash: '#\/goals'/.test(navBlock), 'nor does Goals');
  ok((navBlock.match(/hash: '#\//g) || []).length === 5,
     'still five tabs — the bar did not grow, Profile took the slot Calendar left');

  // Half two: both routes still resolve.
  ok(/case 'goals':/.test(appSrc), '⚠️ #/goals STILL RESOLVES — a bookmarked hash must not start 404ing');
  ok(/case 'calendar':/.test(appSrc), '⚠️ and so does #/calendar, which day and edit links hang off');

  // Half three: something on screen still points at each of them.
  const settingsSrc = readFileSync(new URL('../js/views-data.js', import.meta.url), 'utf8');
  /* 🔄 THE DOOR MOVED 2026-09-11 — Settings → Profile, step 4 of the
     Data/Profile split — and the property this assertion protects is the one it
     has always protected: **something on screen still points at Goals.** Read
     against `views-me.js` now, because that is where the row is; the pair below
     is what makes it a MOVE rather than a second door. */
  const meSrc = readFileSync(new URL('../js/views-me.js', import.meta.url), 'utf8');
  ok(/href: '#\/goals'/.test(meSrc),
     '⚠️ and something LINKS to Goals — a route nobody can reach is deleted in every sense that matters');
  ok(!/href: '#\/goals'/.test(settingsSrc),
     '🔄 …and Settings no longer does, because a move that leaves the old door open is two answers '
     + 'to "where are my goals"');
  /* ⚠️ ASSERTED ON `DATA_TABS` BY NAME, NOT ON THE FILE. `FRIEND_TABS` has
     carried a Calendar entry since 2026-09-05, so a bare search for one would
     pass or fail for the wrong reason — a vacuous assertion of exactly the kind
     §0.14 is about. It matters in both directions and this one has now been
     read both ways.

     🔄 INVERTED 2026-09-10: the calendar moved to PROFILE, so your own Data
     screen must NOT offer a second door to it. Two doors light two tabs at
     once, which is the constraint this pair of assertions has protected across
     all four of the calendar's moves. */
  const dataTabsBlock = settingsSrc.slice(settingsSrc.indexOf('const DATA_TABS = ['),
    settingsSrc.indexOf('];', settingsSrc.indexOf('const DATA_TABS = [')));
  ok(!/'calendar'/.test(dataTabsBlock),
     '🚨 the calendar is NOT a segment of your own Data screen — it moved to Profile');
  /* 🔄 ~~And the vacuity guard for that: a friend's page still HAS one, so the
     assertion above is reading the right list. Without this, deleting
     `FRIEND_TABS` entirely would leave it green.~~

     🔄 THE GUARD HAD TO BE RE-ANCHORED ON 2026-09-16, because the fact it was
     anchored to stopped being true: Tim removed the Calendar tab from a friend's
     data panel (*"because calendar is now shown in the profile menu"*), so
     `FRIEND_TABS` carries no `'calendar'` either and the old line asserts
     something the app deliberately no longer does.

     🔒 IT IS RE-ANCHORED RATHER THAN DELETED, because the risk it was written
     against is untouched: `dataTabsBlock` is cut out with two `indexOf` calls,
     and a rename would make both return -1 and hand the assertion above an empty
     string it would pass against for ever. So the guard now asks whether the
     slice really is the list — it must contain the segments that ARE in it. That
     is a stronger check than the old one and does not depend on any other list's
     contents.

     🚨 AND THE SAME CLAIM IS NOW MADE ABOUT BOTH SUBJECTS, which is what the
     2026-09-16 change means: neither screen offers a second door to a calendar
     that lives on a profile. */
  ok(/'muscles'/.test(dataTabsBlock) && /'research'/.test(dataTabsBlock),
     '🔒 …and the slice really is that list rather than an empty string a renamed constant would '
     + 'hand back — the assertion above must be able to fail');
  const friendTabsLine = settingsSrc.slice(settingsSrc.indexOf('const FRIEND_TABS ='),
    settingsSrc.indexOf(';', settingsSrc.indexOf('const FRIEND_TABS =')));
  ok(friendTabsLine.includes('FRIEND_TABS') && !/'calendar'/.test(friendTabsLine),
     "🔄 and a FRIEND's list has no calendar segment either since 2026-09-16 — their calendar is a "
     + 'section of their profile, and the panel is pulled up over that profile');
  // And it can be got out of again.
  const goalsSrc = readFileSync(new URL('../js/views-goals.js', import.meta.url), 'utf8');
  /* 🔄 THE FALLBACK IS `#/me` SINCE 2026-09-11 — it points at the screen that
     now owns Goals rather than at the one that used to. ⚠️ It is only ever the
     FALLBACK (Rule 8 sends the arrow back through history first), so what this
     counts is that all three screens still HAVE one: a screen with neither a tab
     nor a back button is a trap, and that is unchanged since 2026-08-25. */
  ok((goalsSrc.match(/back: \(\) => go\('#\/me'\)/g) || []).length === 3,
     'all three Goals screens have a way back, since none of them has a tab any more');
}

/* ---------- ⚠️ how full the cloud is — Open work 0b(c) ---------- *
 *
 * The edge-case review found that nothing warns as the 1 MiB per-document cap
 * approaches, and that the project's own estimate of where that cap lands was
 * wrong by 3× (~300 bytes a session claimed, ~1,100 measured). `cloudUsage()`
 * replaces the constant with arithmetic over the account's real rows.
 *
 * ⚠️ THE SHARPEST ASSERTION HERE IS THAT A NUMBER COSTS 8 BYTES. Firestore
 * charges 8 for every number; `JSON.stringify(225)` is three characters. A
 * training history is mostly numbers, so a size check built on JSON length
 * UNDER-counts and would fire after the thing it warns about. Two assertions
 * below fail the moment anybody "simplifies" this to a stringify.
 */
const {
  firestoreValueBytes, firestoreDocBytes, FIRESTORE_DOC_LIMIT, CLOUD_WARN_AT,
} = await import('../js/store.js');

// The published charges, one per type (Firestore → Usage and limits → Storage size).
ok(firestoreValueBytes(null) === 1 && firestoreValueBytes(undefined) === 1, 'null costs 1 byte');
ok(firestoreValueBytes(true) === 1 && firestoreValueBytes(false) === 1, 'a boolean costs 1 byte');
ok(firestoreValueBytes(0) === 8 && firestoreValueBytes(-3.75) === 8 && firestoreValueBytes(1e9) === 8,
   'EVERY number costs 8 bytes, whatever it looks like written down');
ok(firestoreValueBytes('abc') === 4, 'a string costs its UTF-8 bytes + 1');
ok(firestoreValueBytes('é') === 3, 'and it is UTF-8 bytes, not characters');
ok(firestoreValueBytes(new Date()) === 8, 'a date is stored as a timestamp: 8 bytes');

// ⚠️ The two that stop this becoming JSON.stringify().length.
ok(firestoreValueBytes(225) === 8 && JSON.stringify(225).length === 3,
   '⚠️ a number costs MORE than its text — 8 against 3 — so JSON length under-counts');
ok(firestoreValueBytes({ weight: 225, reps: 5 }) > JSON.stringify({ weight: 225, reps: 5 }).length,
   '⚠️ and a set of numbers costs more in Firestore than it does as JSON');

// A map pays 32 for existing; an array pays for its contents and nothing more.
ok(firestoreValueBytes([]) === 0, 'an empty array is free');
ok(firestoreValueBytes({}) === 32, 'an empty map still costs 32');
ok(firestoreValueBytes([1, 2, 3]) === 24, 'an array is the sum of its values — no per-array overhead');
ok(firestoreValueBytes({ a: 1 }) === 32 + 2 + 8, 'a map is 32 + each key + each value');
ok(firestoreValueBytes([{ a: 1 }, { a: 1 }]) === 2 * firestoreValueBytes({ a: 1 }),
   'nesting composes rather than compounding');
ok(firestoreValueBytes({ a: 1, b: undefined }) === firestoreValueBytes({ a: 1 }),
   'an undefined field is not charged, because the SDK refuses to send one');

// The document wrapper: a name, the two fields the backend really writes, +32.
ok(firestoreDocBytes('sessions', []) > 0 && firestoreDocBytes('sessions', []) < 200,
   'an empty collection document is overhead only');
ok(firestoreDocBytes('sessions', [{ id: 's1' }]) > firestoreDocBytes('sessions', []),
   'and it grows with the rows');

ok(FIRESTORE_DOC_LIMIT === 1048576, 'the cap is Firestore\'s 1 MiB, not a number we chose');
ok(CLOUD_WARN_AT > 0.5 && CLOUD_WARN_AT < 1,
   'the warning threshold leaves runway rather than firing at the wall');

// ⚠️ CROSS-CHECK AGAINST THE INDEPENDENT MEASUREMENT — AND IT FOUND THAT
// MEASUREMENT SHORT. The edge-case review serialised 3,000 real-shaped sessions
// and got ~1,100 bytes each, giving a ceiling near 950. The demo year agrees
// with it exactly on JSON — ~1,200 bytes a session — so the two are measuring
// the same kind of data and the demo is not unusually fat. What the review's
// number leaves out is that Firestore does not charge JSON length. The ratio
// asserted below is the whole finding: **the ceiling is nearer 520 sessions
// than 950**, and the doc has been corrected to say so.
{
  const { buildDemoData } = await import('../js/demo.js');
  const demoData = buildDemoData({ today: '2026-08-24', units: 'lbs', theme: 'dark' });
  const sess = demoData.sessions;
  const bytes = firestoreDocBytes('sessions', sess);
  const jsonPer = Buffer.byteLength(JSON.stringify(sess), 'utf8') / sess.length;
  const per = bytes / sess.length;
  const ceiling = Math.floor(FIRESTORE_DOC_LIMIT / per);

  ok(sess.length > 100, `demo year has ${sess.length} sessions to measure`);
  ok(jsonPer > 900 && jsonPer < 1500,
     `demo sessions are ordinary-sized: ${jsonPer.toFixed(0)} JSON bytes each, vs the ~1,100 the review measured`);
  ok(per / jsonPer > 1.4 && per / jsonPer < 2.0,
     `⚠️ Firestore charges ${(per / jsonPer).toFixed(2)}× the JSON — 32 bytes a map and 8 a number is not a rounding error`);
  ok(ceiling > 400 && ceiling < 700,
     `⚠️ so the real ceiling is ~${ceiling} sessions, NOT the ~950 the JSON measurement implied`);
  // The set row that makes the case in one line.
  ok(firestoreValueBytes({ weight: 205, reps: 6 }) === 60
     && JSON.stringify({ weight: 205, reps: 6 }).length === 23,
     '⚠️ one recorded set: 23 bytes of JSON, 60 to Firestore');
}

// ⚠️ THE SAFETY CLAIM. This suite runs with the cloud configured and
// unreachable, so the store is on the local backend — where the limit is
// localStorage's, a different size and a different failure. Quoting a Firestore
// ceiling here would be a confident number about the wrong storage.
ok(await store.cloudUsage() === null,
   '⚠️ cloudUsage() says NOTHING unless the data really is in Firestore');

/* ---------- can the redirect flow even finish here? ---------- */
// ⚠️ Reported by Tim from an iPhone, 2026-08-21: the Google popup opens, closes
// a second later, and nothing happens. The part worth pinning is not the popup —
// it is that the app's RECOVERY was a redirect, and Firebase document
// signInWithRedirect as unable to complete whenever the authDomain is a
// different origin from the app, because Safari 16.1+, Firefox 109+ and Chrome
// M115+ all block the cross-origin storage the handler needs.
// (firebase.google.com/docs/auth/web/redirect-best-practices)
//
// This project is exactly that shape: served from timothyhadfield.github.io,
// authDomain fitness-tracker-th.firebaseapp.com. So the one route the UI called
// "the route that always works" was the one guaranteed not to.
//
// Asserted on ORIGINS rather than on a browser sniff, deliberately: the list of
// browsers that partition third-party storage only grows, and a sniff written
// today is wrong next year.
{
  const realWindow = globalThis.window;
  globalThis.window = { location: { hostname: 'timothyhadfield.github.io' }, navigator: {} };

  ok(fb.redirectCanComplete({ authDomain: 'fitness-tracker-th.firebaseapp.com' }) === false,
     'a cross-origin authDomain cannot complete a redirect — this project, on Tim’s phone');
  ok(fb.redirectCanComplete({ authDomain: 'timothyhadfield.github.io' }) === true,
     'and a same-origin one can, which is the fix if it is ever wanted');
  ok(fb.redirectCanComplete({}) === false, 'no authDomain is not a working redirect either');

  // ⚠️ THE REGRESSION THAT MATTERS. prefersRedirect() used to return true for an
  // iOS home-screen app on the reasoning that a popup there is usually blocked.
  // True — but it was choosing between a route that MIGHT fail and one that
  // CANNOT work, and picking the second.
  globalThis.window.navigator.standalone = true;
  ok(fb.prefersRedirect({ authDomain: 'fitness-tracker-th.firebaseapp.com' }) === false,
     'an installed iOS app is NOT sent to a redirect that cannot finish');
  ok(fb.prefersRedirect({ authDomain: 'timothyhadfield.github.io' }) === true,
     'but it still prefers one where the redirect genuinely works — the reasoning survives');

  globalThis.window = realWindow;
}

/* ⚠️ AND THE BOOT PATH ASKS THE SAME QUESTION — 2026-08-22.
 *
 * Tim opened the app on his iPhone and got Firebase's own page:
 *
 *   "Unable to process request due to missing initial state … 2) Using
 *    signInWithRedirect in a storage-partitioned browser environment."
 *
 * That is `auth/missing-initial-state`, and calling `getRedirectResult()` is
 * what asks for the state it complains about. In THIS configuration a redirect
 * could never legitimately have started — the app is on github.io and the
 * authDomain is not — so the question should never be asked at boot either.
 *
 * ⚠️ ASSERTED ON THE SOURCE, because `init()` cannot be unit-tested without the
 * live SDK, a network and a browser. It is the same shape as the sw.js precache
 * check: a structural assertion is worth more than no assertion, and what must
 * not silently come back is the UNGUARDED call. */
{
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../js/firebase-backend.js', import.meta.url), 'utf8');
  const call = src.indexOf('auth.getRedirectResult(');
  ok(call !== -1, 'the redirect result is still collected somewhere — the flow is not silently gone');

  // The guard must sit above the call, in the same function.
  const guard = src.lastIndexOf('if (redirectCanComplete(FIREBASE_CONFIG))', call);
  ok(guard !== -1 && call - guard < 400,
     '⚠️ getRedirectResult() is only called where a redirect could actually have completed — '
     + 'asking otherwise is what produced auth/missing-initial-state on an iPhone');
}

/* ---------- what to do when a Google sign-in fails ---------- */
// Reported by Tim: "sometimes when I sign in using google, it says Your browser
// blocked the sign-in window". The popup was not the problem. Linking an
// anonymous account to a Google account that ALREADY EXISTS throws
// credential-already-in-use, and the recovery opened a SECOND popup — by which
// point the gesture that authorised the first one is spent, so the browser
// blocks it. Being thrown from inside the catch, nothing handled it.
{
  const plan = (code, anon) => fb.planAfterGoogleFailure({ code }, { anon });

  ok(plan('auth/credential-already-in-use', true) === 'credential',
     'an already-registered Google account signs in with the credential from the failed link');
  ok(plan('auth/email-already-in-use', true) === 'credential',
     'and so does an already-registered email');
  ok(plan('auth/account-exists-with-different-credential', true) === 'credential',
     'and an account held with a different provider');

  ok(plan('auth/popup-blocked', false) === 'redirect', 'a blocked popup goes full-page instead');
  ok(plan('auth/cancelled-popup-request', false) === 'redirect', 'so does a superseded popup');
  ok(plan('auth/operation-not-supported-in-this-environment', false) === 'redirect',
     'and an environment that cannot pop up at all');

  // Closing the window is a decision, not a failure. It used to be treated as
  // a popup failure, which bounced the user to Google's full-page redirect
  // immediately after they had deliberately backed out.
  ok(plan('auth/popup-closed-by-user', false) === 'cancelled',
     'closing the window does nothing, rather than redirecting');
  ok(plan('auth/popup-closed-by-user', true) === 'cancelled', 'the same while anonymous');
  ok(!fb.isPopupFailure({ code: 'auth/popup-closed-by-user' }),
     'a user-closed window is no longer counted as the browser refusing one');
  ok(fb.isUserCancelled({ code: 'auth/popup-closed-by-user' }), 'and is named for what it is');

  ok(plan('auth/wrong-password', false) === 'rethrow', 'anything else is reported to the user');
  ok(plan('auth/network-request-failed', true) === 'rethrow', 'including a dropped connection');

  // Not anonymous means there is nothing to link, so there is no credential
  // recovery to attempt — the error is real and belongs on screen.
  ok(plan('auth/credential-already-in-use', false) === 'rethrow',
     'already-in-use while signed in is a genuine error, not a link failure');

  ok(fb.planAfterGoogleFailure(null, { anon: true }) === 'rethrow', 'no error still yields a plan');
}

/* ---------- and the flow that acts on it ---------- */
// The decision above is only half of it; the bug was in which SDK call got
// made. This drives the real flow against a recording stub, so "never open a
// second popup" is asserted rather than assumed.
{
  const fakeAuth = (opts = {}) => {
    const calls = [];
    const record = (name) => (...args) => {
      calls.push(name);
      if (opts.throwOn === name) throw Object.assign(new Error(name), { code: opts.code });
      if (name === 'signInWithRedirect' || name === 'linkWithRedirect') return undefined;
      return { user: { uid: 'u1', email: 'tim@example.com', isAnonymous: false } };
    };
    return {
      calls,
      linkWithPopup: record('linkWithPopup'),
      signInWithPopup: record('signInWithPopup'),
      linkWithRedirect: record('linkWithRedirect'),
      signInWithRedirect: record('signInWithRedirect'),
      signInWithCredential: record('signInWithCredential'),
      GoogleAuthProvider: {
        credentialFromError: () => (opts.noCredential ? null : { providerId: 'google.com' }),
      },
    };
  };
  const run = (auth, extra = {}) => fb.googleSignInFlow({
    auth, authClient: {}, provider: {}, currentUser: { uid: 'anon' },
    anon: true, preferRedirect: false, ...extra,
  });

  // The plain success path — which the first version of these tests never
  // covered, every case having been an error case.
  let a = fakeAuth();
  let out = await run(a, { anon: false });
  ok(a.calls.join() === 'signInWithPopup' && out.user,
     `a normal sign-in opens one popup and returns the user (${a.calls.join(' → ')})`);
  a = fakeAuth();
  out = await run(a, { anon: true });
  ok(a.calls.join() === 'linkWithPopup' && out.user,
     `an anonymous upgrade links, and does not sign in separately (${a.calls.join(' → ')})`);

  /* 🚨 `created` — WHETHER THIS DEVICE'S DATA GETS CARRIED UP HANGS OFF IT
     (2026-09-08). store.js absorbs the local rows on the paths that CREATE an
     account and on no other, because signing in reaches an account with its own
     history, possibly on somebody else's phone. These pin the three branches
     that look alike from the outside — all three come back `{ user }`. */
  ok(out.created === true,
     '🚨 linking an anonymous session counts as CREATING the account — same uid, same data, now '
     + 'reachable from another device');

  a = fakeAuth();
  out = await run(a, { anon: false });
  ok(out.created === false,
     '⚠️ a plain popup sign-in does NOT claim to have created anything when the SDK will not say '
     + '— the safe answer, because guessing wrong here merges a stray browser into a real account');

  a = fakeAuth();
  a.getAdditionalUserInfo = () => ({ isNewUser: true });
  out = await run(a, { anon: false });
  ok(out.created === true, 'and a Google account nobody has used here before IS a creation');

  // THE BUG: anonymous user, Google account already registered.
  a = fakeAuth({ throwOn: 'linkWithPopup', code: 'auth/credential-already-in-use' });
  out = await run(a);
  ok(a.calls.filter((c) => /Popup/.test(c)).length === 1,
     `only ONE popup is ever opened (${a.calls.join(' → ')})`);
  ok(!a.calls.includes('signInWithPopup'),
     'the recovery never opens a second popup — that is what the browser blocked');
  ok(a.calls.includes('signInWithCredential'),
     'it signs in with the credential from the failed link instead');
  ok(out.user && out.user.email === 'tim@example.com', 'and comes back signed in');
  ok(out.created === false,
     '🚨 AND IT IS NOT A CREATION — this branch is reached precisely BECAUSE that Google account '
     + 'already exists, so the anonymous data is left behind on purpose and nothing from this '
     + 'device may be merged into somebody\'s existing history');

  // Same, but Firebase gave us no credential to reuse.
  a = fakeAuth({ throwOn: 'linkWithPopup', code: 'auth/credential-already-in-use', noCredential: true });
  out = await run(a);
  ok(!a.calls.includes('signInWithPopup'), 'with no credential it still does not reopen a popup');
  ok(a.calls.includes('linkWithRedirect') || a.calls.includes('signInWithRedirect'),
     'it redirects, which a popup blocker cannot stop');
  ok(out.redirected === true, 'and reports that the page is navigating away');

  // A genuinely blocked popup.
  a = fakeAuth({ throwOn: 'signInWithPopup', code: 'auth/popup-blocked' });
  out = await run(a, { anon: false });
  ok(a.calls.includes('signInWithRedirect') && out.redirected,
     'a blocked popup falls back to a redirect');

  // A user who closed the window is left alone.
  a = fakeAuth({ throwOn: 'signInWithPopup', code: 'auth/popup-closed-by-user' });
  out = await run(a, { anon: false });
  ok(out.cancelled === true, 'closing the window reports cancelled');
  ok(!a.calls.some((c) => /Redirect/.test(c)),
     'and does NOT bounce them to a full-page Google redirect');

  // An installed PWA never tries a popup at all.
  a = fakeAuth();
  out = await run(a, { preferRedirect: true });
  ok(!a.calls.some((c) => /Popup/.test(c)) && out.redirected,
     'in a standalone PWA it goes straight to redirect');

  // Real errors still surface.
  a = fakeAuth({ throwOn: 'signInWithPopup', code: 'auth/network-request-failed' });
  let threw = null;
  try { await run(a, { anon: false }); } catch (e) { threw = e; }
  ok(threw && threw.code === 'auth/network-request-failed', 'unrelated failures are still thrown');
}

/* ---------- merging a device into an account ---------- */
// Uploading local data must never destroy something the cloud already had.
const remoteRows = [{ id: 'a', name: 'Cloud A', updatedAt: '2026-08-10T00:00:00Z' }];
const localRows = [
  { id: 'a', name: 'Local A newer', updatedAt: '2026-08-14T00:00:00Z' },
  { id: 'b', name: 'Local only' },
];
const merged = fb.mergeRows(remoteRows, localRows);
ok(merged.length === 2, 'merge keeps both sides, keyed by id');
ok(merged.find((r) => r.id === 'a').name === 'Local A newer', 'newer timestamp wins');
ok(merged.find((r) => r.id === 'b'), 'local-only rows are added');

const olderLocal = fb.mergeRows(
  [{ id: 'a', name: 'Cloud', updatedAt: '2026-08-20T00:00:00Z' }],
  [{ id: 'a', name: 'Local', updatedAt: '2026-08-01T00:00:00Z' }],
);
ok(olderLocal[0].name === 'Cloud', 'older local data never overwrites newer cloud data');
ok(fb.mergeRows([{ id: 'a', name: 'Cloud' }], [{ id: 'a', name: 'Local' }])[0].name === 'Cloud',
   'with no timestamps the cloud wins — other devices already agree on it');
ok(fb.mergeRows(null, null).length === 0, 'merging nothing yields nothing');
ok(fb.mergeRows([], [{ name: 'no id' }]).length === 0, 'rows without an id are skipped');
ok(fb.mergeRows([{ id: 'a' }], []).length === 1, 'an empty upload leaves the cloud intact');

// Idempotence: uploading the same device twice must not duplicate anything.
const once = fb.mergeRows(remoteRows, localRows);
ok(fb.mergeRows(once, localRows).length === once.length, 'uploading twice is a no-op');

/* ---------- ⚠️ ONE DOCUMENT PER SESSION — the sharding, Open work 0b(c) ----
   The 1 MiB per-document cap put a ceiling at ~520 sessions. Sessions and
   guest sessions now live one document per row. Only the pure half is
   testable here — nothing in this project can execute a Firestore write —
   so the diff, the snapshot and the legacy merge are driven directly.      */
{
  ok(fb.SHARDED_COLLECTIONS.includes('sessions') && fb.SHARDED_COLLECTIONS.includes('guestSessions'),
     'the two collections that carry `entries` are the sharded ones');
  ok(!fb.SHARDED_COLLECTIONS.includes('settings') && !fb.SHARDED_COLLECTIONS.includes('bodyWeight'),
     'and the bounded ones are left whole');

  const rows = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 3 }];
  const snap = fb.shardSnapshot(rows);

  // ⚠️ THE WHOLE POINT: saving one session writes ONE document, not the lot.
  const edited = [{ id: 'a', v: 1 }, { id: 'b', v: 99 }, { id: 'c', v: 3 }];
  const d1 = fb.shardDiff(snap, edited);
  ok(d1.writes.length === 1 && d1.writes[0].id === 'b',
     `editing one row writes one document (${d1.writes.length})`);
  ok(d1.deletes.length === 0, 'and deletes nothing');

  // Identity is not the test — the store hands back the same objects it was
  // given, so an identity check would call everything unchanged.
  const sameContentNewObjects = rows.map((r) => ({ ...r }));
  ok(fb.shardDiff(snap, sameContentNewObjects).writes.length === 0,
     '⚠️ re-saving identical content writes nothing, even as fresh objects');

  const d2 = fb.shardDiff(snap, [{ id: 'a', v: 1 }, { id: 'd', v: 4 }]);
  ok(d2.writes.length === 1 && d2.writes[0].id === 'd', 'a new row is one write');
  ok(d2.deletes.sort().join() === 'b,c', `and the rows that went away are deleted (${d2.deletes})`);

  // clearAll() is a write of [] — every document has to go.
  ok(fb.shardDiff(snap, []).deletes.length === 3, 'clearing the collection deletes every document');
  ok(fb.shardDiff(new Map(), rows).writes.length === 3, 'a first write creates all of them');

  // A row with no id has no document name it could occupy.
  ok(fb.shardDiff(new Map(), [{ v: 1 }]).writes.length === 0, 'a row with no id is dropped, not guessed at');

  /* ---- the migration read: shard + whatever is left in the old document ---- */
  const shardRows = [{ id: 'a', v: 1 }];
  const legacyRows = [{ id: 'a', v: 'stale' }, { id: 'z', v: 26 }];
  const m = fb.mergeShardAndLegacy(shardRows, legacyRows);
  ok(m.length === 2, `legacy rows the shard has never heard of are adopted (${m.length})`);
  ok(m.find((r) => r.id === 'a').v === 1,
     '⚠️ but the SHARD wins a collision — a stale cached copy must not revert a newer edit');
  ok(m.find((r) => r.id === 'z').v === 26, 'and the genuinely new row comes through');
  ok(fb.mergeShardAndLegacy([{ id: 'a' }], []).length === 1,
     'a shard-only merge stands alone — nothing requires the legacy document to hold anything');
  ok(fb.mergeShardAndLegacy(null, null).length === 0, 'and nothing merges to nothing');

  /* ---- batching, because Firestore refuses a batch over 500 ---- */
  const many = Array.from({ length: 1201 }, (_, i) => i);
  const chunks = fb.inBatches(many);
  ok(chunks.length === 3, `1,201 operations split into three batches (${chunks.length})`);
  ok(chunks.every((ch) => ch.length <= fb.BATCH_LIMIT), 'none of them over the limit');
  ok(chunks.reduce((n, ch) => n + ch.length, 0) === 1201, 'and nothing is lost in the splitting');
  ok(fb.inBatches([]).length === 0, 'no operations means no batches at all');

}

/* ================= ⚠️ THE SHARD DRIVEN AGAINST A FIRESTORE DOUBLE =========
   createShardIO() takes its Firestore surface as an argument so this can
   drive the whole thing against an in-memory double.

   ⚠️ REWRITTEN 2026-08-28, THE DAY AFTER THE DESIGN IT TESTED ERASED THE
   SESSIONS OFF TIM'S CALENDAR. The old block proved migrate → verify →
   empty, and the emptying was the mistake: old builds read only the legacy
   document, and a stale cached read could migrate the two rows it saw and
   then overwrite a fuller server document with an empty list — a hole
   verification cannot see, because verification can only check what was
   read. The design is now ADOPTION: the legacy document is NEVER written by
   the shard path, and the first assertions below are that prohibition.

   ⚠️ THIS IS NOT A TEST AGAINST FIRESTORE and must never be described as one.
   The double below implements the calls the shard uses and nothing about
   consistency, rules, batch semantics or partial failure. What it proves is
   that the ORDER and the ARITHMETIC are right — which is the half that loses
   data when it is wrong.                                                    */
{
  // A Firestore double: paths are strings, documents are plain objects.
  function fakeFirestore() {
    const docs = new Map();          // 'users/u1/sessions/a' → data
    const log = [];
    // The server's clock. Advanced by hand so a test can say "and then, later,
    // another device wrote this".
    const clock = { now: 1_700_000_000_000 };
    const path = (ref) => ref.__path;
    const fs = {
      doc: (...args) => {
        // Either doc(db, ...segments) or doc(collectionRef, id).
        const head = args[0];
        const rest = args.slice(1);
        const base = head && head.__path ? head.__path : '';
        return { __path: [base, ...rest].filter(Boolean).join('/') };
      },
      collection: (...args) => {
        const rest = args.slice(1);
        return { __path: rest.join('/') };
      },
      async getDoc(ref) {
        const data = docs.get(path(ref));
        log.push(['getDoc', path(ref)]);
        return { exists: () => data !== undefined, data: () => data };
      },
      async getDocs(ref) {
        // A query ref carries its filter; a plain collection ref does not.
        const target = ref.__query || ref;
        const prefix = path(target) + '/';
        let hits = [...docs.entries()].filter(([k]) => k.startsWith(prefix));
        if (ref.__since) {
          const after = (a, b) => (a.seconds !== b.seconds
            ? a.seconds > b.seconds : a.nanoseconds > b.nanoseconds);
          hits = hits.filter(([, v]) => {
            const at = v && v.updatedAt;
            return at && typeof at.seconds === 'number' && after(at, ref.__since);
          });
        }
        // 💷 THE LOG RECORDS THE COST, and the assertions read it: an
        // incremental sync must show up here as a query returning a handful of
        // documents rather than a sweep of the whole collection.
        log.push([ref.__since ? 'query' : 'getDocs', path(target), hits.length]);
        return {
          forEach(fn) {
            for (const [k, v] of hits) fn({ id: k.slice(prefix.length), data: () => v });
          },
        };
      },
      /* The aggregation query. Billed at one read per 1,000 documents, which is
         the whole reason the delete check can afford to run on every sync. */
      async getCountFromServer(ref) {
        const prefix = path(ref) + '/';
        const n = [...docs.keys()].filter((k) => k.startsWith(prefix)).length;
        log.push(['count', path(ref), n]);
        return { data: () => ({ count: n }) };
      },
      query: (ref, ...clauses) => ({
        __query: ref,
        __since: clauses.find((cl) => cl && cl.__since)?.__since,
      }),
      where: (field, op, value) => ({
        // ⚠️ ONLY `>` IS MODELLED, deliberately. The first version of this
        // feature used `>=` on a millisecond cursor and re-read the whole
        // collection for ever; a double that quietly accepted either operator
        // would have let that back in unnoticed.
        __since: field === 'updatedAt' && op === '>' ? value : null,
      }),
      Timestamp: class {
        constructor(seconds, nanoseconds) { this.seconds = seconds; this.nanoseconds = nanoseconds; }
        toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
      },
      async setDoc(ref, data) { log.push(['setDoc', path(ref)]); docs.set(path(ref), data); },
      /* ⚠️ A MOVING SERVER CLOCK, not the string 'TS' the rest of this double
         used, and 🚨 IT SHARES ONE INSTANT ACROSS A BATCH exactly as Firestore
         does. That is the property that caught the millisecond cursor: a
         restore or an adoption stamps a whole collection identically, and the
         cursor has to be able to get past it. */
      serverTimestamp: () => ({
        seconds: Math.floor(clock.now / 1000),
        nanoseconds: (clock.now % 1000) * 1e6,
        toMillis() { return clock.now; },
      }),
      writeBatch() {
        const ops = [];
        return {
          set: (ref, data) => ops.push(['set', path(ref), data]),
          delete: (ref) => ops.push(['delete', path(ref)]),
          async commit() {
            log.push(['commit', ops.length]);
            for (const [kind, p, data] of ops) {
              if (kind === 'set') docs.set(p, data);
              else docs.delete(p);
            }
          },
        };
      },
    };
    return { c: { fs, db: {} }, docs, log, clock };
  }

  /* A localStorage double for the between-sessions read snapshot. Kept out of
     the Firestore double on purpose: the two fail independently, and several
     assertions below turn one off while leaving the other on. */
  function fakeStorage() {
    const items = new Map();
    return {
      getItem: (k) => (items.has(k) ? items.get(k) : null),
      setItem: (k, v) => { items.set(k, String(v)); },
      removeItem: (k) => { items.delete(k); },
      __items: items,
    };
  }

  const LEGACY = 'users/u1/collections/sessions';
  const sess = (id, w) => ({ id, date: '2026-08-01', entries: [{ exerciseId: 'x', sets: [{ weight: w, reps: 5 }] }] });
  // 2026-10-17: an ordinary write deletes only the ids it is told to — what
  // store.js derives from its own read (`from`) minus the new list.
  const named = (before, after) => ({ deletes: before.filter((r) => !after.some((a) => a.id === r.id)).map((r) => r.id) });

  /* ---- ⚠️ THE PROHIBITION: adoption never touches the legacy document ---- */
  {
    const { c, docs, log } = fakeFirestore();
    docs.set(LEGACY, { rows: [sess('s1', 100), sess('s2', 200)], updatedAt: 'TS' });
    const io = fb.createShardIO(c, 'u1');

    const rows = await io.read('sessions', docs.get(LEGACY).rows);
    ok(rows.length === 2, `both sessions come back (${rows.length})`);
    ok(docs.has('users/u1/sessions/s1') && docs.has('users/u1/sessions/s2'),
       'and each is adopted into its own document');
    ok(docs.get('users/u1/sessions/s1').row.entries[0].sets[0].weight === 100,
       'carrying the whole row, entries and all');
    ok(docs.get(LEGACY).rows.length === 2,
       '⚠️ and the legacy document STILL HOLDS BOTH ROWS — it is the backup floor now');
    ok(!log.some((e) => e[0] === 'setDoc'),
       '⚠️ NO setDoc was issued AT ALL — the shard path cannot even address the legacy document');

    // Steady state: everything adopted, a read is read-only.
    const before = log.length;
    const again = await io.read('sessions', docs.get(LEGACY).rows);
    ok(again.length === 2, 'a second read returns the same two sessions');
    ok(!log.slice(before).some((e) => e[0] === 'commit' || e[0] === 'setDoc'),
       'and writes nothing — adoption is idempotent and has converged');

    // Editing a shard row: the shard wins over the frozen legacy copy.
    await io.write('sessions', [sess('s1', 105), sess('s2', 200)]);
    const merged = await io.read('sessions', docs.get(LEGACY).rows);
    ok(merged.find((r) => r.id === 's1').entries[0].sets[0].weight === 105,
       'the shard wins a collision with the frozen legacy copy');
    ok(docs.get(LEGACY).rows.find((r) => r.id === 's1').entries[0].sets[0].weight === 100,
       'which stays frozen at what it held — a backup does not follow the edits');
  }

  /* ---- ⚠️ THE STALE-CACHE SCENARIO THAT ERASED TIM'S CALENDAR ----
     A legacy read missing rows (a stale offline cache) used to migrate what
     it saw and then overwrite the fuller SERVER document with rows: []. The
     same partial read now adopts two rows and destroys nothing.             */
  {
    const { c, docs } = fakeFirestore();
    docs.set(LEGACY, { rows: [sess('s1', 100), sess('s2', 200), sess('s3', 300), sess('s4', 400)], updatedAt: 'TS' });
    const stale = [sess('s1', 100), sess('s2', 200)];   // what a stale cache saw
    const io = fb.createShardIO(c, 'u1');
    await io.read('sessions', stale);
    ok(docs.get(LEGACY).rows.length === 4,
       '⚠️ a STALE partial read cannot cost the server document a single row');
    const all = await io.read('sessions', docs.get(LEGACY).rows);
    ok(all.length === 4, 'and a later fresh read adopts the remaining rows');
  }

  /* ---- ⚠️ THE MASS-DELETE GUARD — "make it extremely difficult to erase
     data from people's accounts" (Tim, 2026-08-28) ---- */
  {
    const { c, docs } = fakeFirestore();
    const io = fb.createShardIO(c, 'u1');
    const ten = Array.from({ length: 10 }, (_, i) => sess('s' + i, 100 + i));
    await io.write('sessions', ten, { wholesale: true });
    ok([...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length === 10,
       'ten sessions stand');

    let threw = null;
    try { await io.write('sessions', ten.slice(0, 3), named(ten, ten.slice(0, 3))); } catch (e) { threw = e; }
    ok(Boolean(threw), '⚠️ a write that would delete 7 of 10 sessions is REFUSED outright');
    ok([...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length === 10,
       'and not one document was touched — a wrong delete half means no trustworthy halves');

    await io.write('sessions', ten.slice(0, 8), named(ten, ten.slice(0, 8)));
    ok([...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length === 8,
       `deleting 2 — within MASS_DELETE_MAX (${fb.MASS_DELETE_MAX}) — still works, because ordinary deletes must`);

    let threw2 = null;
    try { await io.write('sessions', [], named(ten.slice(0, 8), [])); } catch (e) { threw2 = e; }
    ok(Boolean(threw2), 'and writing [] over 8 sessions without the wholesale flag is refused');

    await io.write('sessions', [], { wholesale: true });
    ok([...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length === 0,
       'while the declared wholesale path (Clear all, after its snapshot) still can');
  }

  /* ---- writing: one session saved is one document written ---- */
  {
    const { c, docs, log } = fakeFirestore();
    docs.set(LEGACY, { rows: [sess('s1', 100), sess('s2', 200), sess('s3', 300)], updatedAt: 'TS' });
    const io = fb.createShardIO(c, 'u1');
    const rows = await io.read('sessions', docs.get(LEGACY).rows);

    // Edit one, exactly as store.saveSession() does: read, change a row, write
    // the whole list back.
    const edited = rows.map((r) => (r.id === 's2' ? sess('s2', 225) : r));
    const before = log.length;
    await io.write('sessions', edited);
    const commits = log.slice(before).filter((e) => e[0] === 'commit');
    ok(commits.length === 1 && commits[0][1] === 1,
       `⚠️ saving one session costs ONE document write (${commits[0] && commits[0][1]}), not three`);
    ok(docs.get('users/u1/sessions/s2').row.entries[0].sets[0].weight === 225, 'and the edit landed');
    ok(docs.get('users/u1/sessions/s1').row.entries[0].sets[0].weight === 100, 'while the others sat still');

    // Deleting a session deletes its document.
    await io.write('sessions', edited.filter((r) => r.id !== 's1'), { deletes: ['s1'] });
    ok(!docs.has('users/u1/sessions/s1'), 'deleting a session deletes its document');
    ok(docs.has('users/u1/sessions/s2') && docs.has('users/u1/sessions/s3'), 'and only that one');

    // clearAll() writes [] on the wholesale path.
    await io.write('sessions', [], { wholesale: true });
    ok([...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length === 0,
       'clearing the collection removes every document');
  }

  /* ---- ⚠️ A WRITE WITH A COLD MEMO READS FIRST, OR IT DELETES NOTHING ----
     Restoring a backup replaces every collection wholesale, and on a fresh tab
     that write can be the first thing this code does to the collection.     */
  {
    const { c, docs } = fakeFirestore();
    docs.set('users/u1/sessions/old1', { row: sess('old1', 100), updatedAt: 'TS' });
    docs.set('users/u1/sessions/old2', { row: sess('old2', 200), updatedAt: 'TS' });
    const io = fb.createShardIO(c, 'u1');       // never read — memo is cold

    await io.write('sessions', [sess('new1', 300)], { wholesale: true });   // Restore
    ok(!docs.has('users/u1/sessions/old1') && !docs.has('users/u1/sessions/old2'),
       '⚠️ a cold write still clears what was there — otherwise a restore merges instead of replacing');
    ok(docs.has('users/u1/sessions/new1'), 'and writes the new row');
  }

  /* ---- an old client's NEW sessions are adopted on the next read ---- */
  {
    const { c, docs } = fakeFirestore();
    docs.set(LEGACY, { rows: [sess('s1', 100)], updatedAt: 'TS' });
    const io = fb.createShardIO(c, 'u1');
    await io.read('sessions', docs.get(LEGACY).rows);

    // An old client records a workout straight into the legacy document.
    docs.set(LEGACY, { rows: [sess('s1', 100), sess('sOld', 400)], updatedAt: 'TS' });
    const rows = await io.read('sessions', docs.get(LEGACY).rows);
    ok(rows.length === 2 && rows.some((r) => r.id === 'sOld'),
       `the old client's session is picked up (${rows.length} rows)`);
    ok(docs.has('users/u1/sessions/sOld'), 'and adopted into a document of its own');
    ok(docs.get(LEGACY).rows.length === 2,
       'while the legacy document keeps what the old client wrote — nothing empties it');
  }

  /* ---- 🆕 2026-10-16: A DELETED WORKOUT STAYS DELETED ----
     The bug: adoption copied every legacy row missing from the shard on EVERY
     read, and a deleted session is exactly a row missing from the shard — so
     it came straight back from the frozen legacy document, on this device and
     every other one. Delete, Clear all and Restore did not stick for anyone
     with pre-2026-08-28 data. Fixed by recording which legacy ids have been
     offered (users/{uid}/adoptions/{collection}); a recorded id is never
     adopted again. Rows are the real shape views-session.js's finish() writes. */
  {
    const real = (id, date, w) => ({
      id, workoutId: 'w-push', workoutName: 'Push', date,
      startedAt: `${date}T17:00:00.000Z`, finishedAt: `${date}T18:00:00.000Z`,
      createdAt: `${date}T18:00:00.000Z`, isBenchmark: false,
      entries: [{ exerciseId: 'barbell-bench-press', exerciseName: 'Barbell Bench Press',
        sets: [{ weight: w, reps: 5 }, { weight: w, reps: 5 }, { weight: w, reps: 4 }] }],
    });
    const legacyRows = Array.from({ length: 40 }, (_, i) =>
      real(`s-legacy-${i}`, `2026-0${1 + Math.floor(i / 6)}-${String(1 + (i % 6) * 4).padStart(2, '0')}`, 135 + i));
    const { c, docs } = fakeFirestore();
    docs.set(LEGACY, { rows: legacyRows, updatedAt: 'TS' });
    const shardIds = () => [...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length;

    const io = fb.createShardIO(c, 'u1');
    const first = await io.read('sessions', docs.get(LEGACY).rows);
    ok(first.length === 40 && shardIds() === 40, `all 40 legacy sessions adopt (${first.length})`);

    // Delete one, exactly as store.deleteSession() does: read, drop the row, write.
    await io.write('sessions', first.filter((r) => r.id !== 's-legacy-7'), { deletes: ['s-legacy-7'] });
    const again = await io.read('sessions', docs.get(LEGACY).rows);
    ok(!again.some((r) => r.id === 's-legacy-7'),
       '🆕 a deleted legacy session does NOT come back on the next read');
    ok(!docs.has('users/u1/sessions/s-legacy-7'), '🆕 and its document is not re-created');

    // Another device (or this one after Safari wiped its storage) — a fresh io.
    const other = await fb.createShardIO(c, 'u1').read('sessions', docs.get(LEGACY).rows);
    ok(other.length === 39 && !other.some((r) => r.id === 's-legacy-7'),
       `🆕 nor on another device (${other.length} rows)`);

    // Clear all: the wholesale path, after its snapshot.
    await io.write('sessions', [], { wholesale: true });
    const cleared = await fb.createShardIO(c, 'u1').read('sessions', docs.get(LEGACY).rows);
    ok(cleared.length === 0, `🆕 Clear all sticks: ${cleared.length} sessions after it`);

    // Restore from a backup holding 5 of them: exactly those 5, not all 40.
    await io.write('sessions', legacyRows.slice(0, 5), { wholesale: true });
    const restored = await fb.createShardIO(c, 'u1').read('sessions', docs.get(LEGACY).rows);
    ok(restored.length === 5, `🆕 Restore sticks: ${restored.length} sessions, the 5 restored`);

    // The legacy document is still never written, and an old client's NEW row
    // (an id never offered before) is still picked up.
    ok(docs.get(LEGACY).rows.length === 40, '⚠️ the legacy document still holds all 40 — never written');
    docs.set(LEGACY, { rows: [...legacyRows, real('s-oldclient', '2026-10-01', 200)], updatedAt: 'TS' });
    const picked = await fb.createShardIO(c, 'u1').read('sessions', docs.get(LEGACY).rows);
    ok(picked.length === 6 && picked.some((r) => r.id === 's-oldclient'),
       `an old client's genuinely new session is still adopted (${picked.length})`);
    const marker = docs.get('users/u1/adoptions/sessions');
    ok(marker && Array.isArray(marker.ids) && marker.ids.length === 41,
       `the marker lists every legacy id offered (${marker && marker.ids.length})`);
  }

  /* ---- 🆕 an account whose marker cannot be read behaves exactly as before ---- */
  {
    const { c, docs } = fakeFirestore();
    docs.set(LEGACY, { rows: [sess('s1', 100), sess('s2', 200)], updatedAt: 'TS' });
    const realGet = c.fs.getDoc;
    c.fs.getDoc = async (ref) => {
      if (ref.__path.includes('/adoptions/')) throw new Error('permission-denied');
      return realGet(ref);
    };
    const rows = await fb.createShardIO(c, 'u1').read('sessions', docs.get(LEGACY).rows);
    ok(rows.length === 2, 'an unreadable marker still adopts (the old behaviour, never less data)');
    ok(!docs.has('users/u1/adoptions/sessions'), 'and does not write a marker it could not read first');
  }

  /* ---- guestSessions get the same treatment, on their own path ---- */
  {
    const { c, docs } = fakeFirestore();
    const io = fb.createShardIO(c, 'u1');
    await io.write('guestSessions', [{ id: 'g1', guestName: 'Alex', entries: [] }]);
    ok(docs.has('users/u1/guestSessions/g1'), 'a guest session shards under its own collection');
    ok(!docs.has('users/u1/sessions/g1'), 'and never lands in the owner\'s sessions');
  }

  /* ---- ⚠️ TWO ACCOUNTS NEVER SHARE A MEMO ----
     A memo carried across a sign-in would diff the new account's rows against
     the previous account's, and the DELETES out of that would land on the
     documents of whoever just signed in.                                    */
  {
    const { c, docs } = fakeFirestore();
    const a = fb.createShardIO(c, 'u1');
    await a.write('sessions', [sess('s1', 100), sess('s2', 200)]);

    const b = fb.createShardIO(c, 'u2');
    await b.write('sessions', [sess('t1', 300)]);
    ok(docs.has('users/u1/sessions/s1') && docs.has('users/u1/sessions/s2'),
       '⚠️ writing as a second account leaves the first account\'s documents alone');
    ok(docs.has('users/u2/sessions/t1'), 'and writes under its own uid');
  }

  /* ---- 1,200 legacy sessions still adopt, in batches Firestore accepts ---- */
  {
    const { c, docs, log } = fakeFirestore();
    const many = Array.from({ length: 1200 }, (_, i) => sess('s' + i, 100 + i));
    docs.set(LEGACY, { rows: many, updatedAt: 'TS' });
    const io = fb.createShardIO(c, 'u1');
    const rows = await io.read('sessions', many);
    ok(rows.length === 1200, `all 1,200 adopt (${rows.length})`);
    const commits = log.filter((e) => e[0] === 'commit');
    // 3 batches of sessions + 1 for the adoption marker (2026-10-16), last.
    ok(commits.length === 4 && commits.every((e) => e[1] <= fb.BATCH_LIMIT)
       && commits[3][1] === 1,
       `in ${commits.length} batches, none over Firestore's limit of ${fb.BATCH_LIMIT}`);
    ok(docs.get(LEGACY).rows.length === 1200,
       '⚠️ and the legacy document still holds all 1,200 — nothing empties it, ever');
  }

  /* ================= 💷 READING ONLY WHAT CHANGED (2026-09-08) =============
     The cost fix. `readShard()` used to sweep the whole collection on every
     cold open, so the bill scaled with how LONG somebody had trained rather
     than how much — a three-year user cost 3× a one-year user for the same
     exercise, forever. Reads were 81 % of the bill at 10 k users.

     🚨 WHAT MAKES THIS SAFE IS THAT EVERY UNCERTAIN PATH FALLS BACK TO THE
     FULL READ. These assertions are therefore in two halves: that the cheap
     path is genuinely cheap, and — the half that matters — that it is
     ABANDONED the moment it cannot prove it has the whole collection.

     ⚠️ The double's `serverTimestamp()` moves. A constant would make every
     assertion here pass while measuring nothing.                            */
  {
    // A server stamp in the shape Firestore really hands back, for the tests
    // below that plant a document as though another device had written it.
    const stamp = (ms) => ({
      seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6,
      toMillis() { return ms; },
    });

    const counts = (log) => ({
      sweeps: log.filter((e) => e[0] === 'getDocs').length,
      queries: log.filter((e) => e[0] === 'query').length,
      docsRead: log.filter((e) => e[0] === 'getDocs' || e[0] === 'query')
        .reduce((n, e) => n + (e[2] || 0), 0),
    });

    /* ---- the headline: a second open pays for what changed, not for a year ---- */
    {
      const { c, docs, log, clock } = fakeFirestore();
      const cache = fb.localShardCache(fakeStorage());
      const io = fb.createShardIO(c, 'u1', cache);

      const year = Array.from({ length: 200 }, (_, i) => sess('s' + i, 100));
      await io.write('sessions', year, { wholesale: true });

      // A cold open: nothing cached yet, so this is the old behaviour.
      const io2 = fb.createShardIO(c, 'u1', cache);
      const first = await io2.read('sessions', []);
      ok(first.length === 200, `the first read gets all 200 sessions (${first.length})`);

      // The next cold open, with nothing changed anywhere.
      const before = log.length;
      const io3 = fb.createShardIO(c, 'u1', cache);
      const second = await io3.read('sessions', []);
      const after = counts(log.slice(before));
      ok(second.length === 200, `the second read still returns all 200 (${second.length})`);
      ok(after.sweeps === 0,
         '🚨 and it does NOT sweep the collection — that sweep is the whole cost finding');
      ok(after.docsRead === 0,
         `💷 zero documents came back, against 200 before (${after.docsRead}) — this is the ~20×`);
      ok(log.slice(before).some((e) => e[0] === 'count'),
         '⚠️ and a COUNT was asked for, because a `where >=` query is blind to deletes');
    }

    /* ---- another device's new session arrives ---- */
    {
      const { c, docs, log, clock } = fakeFirestore();
      const cache = fb.localShardCache(fakeStorage());
      await fb.createShardIO(c, 'u1', cache).write('sessions', [sess('s1', 100), sess('s2', 200)], { wholesale: true });
      await fb.createShardIO(c, 'u1', cache).read('sessions', []);

      // Somebody's other phone records a workout, later.
      clock.now += 60_000;
      docs.set('users/u1/sessions/s3', { row: sess('s3', 300), updatedAt: stamp(clock.now) });

      const before = log.length;
      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 3 && rows.some((r) => r.id === 's3'),
         `a session written on another device arrives (${rows.length} rows)`);
      ok(counts(log.slice(before)).docsRead === 1,
         `and cost ONE document read, not three (${counts(log.slice(before)).docsRead})`);
    }

    /* ---- 🚨 THE DELETE, WHICH THE QUERY CANNOT SEE ---- */
    {
      const { c, docs, log } = fakeFirestore();
      const cache = fb.localShardCache(fakeStorage());
      await fb.createShardIO(c, 'u1', cache).write('sessions', [sess('s1', 100), sess('s2', 200), sess('s3', 300)], { wholesale: true });
      await fb.createShardIO(c, 'u1', cache).read('sessions', []);

      docs.delete('users/u1/sessions/s2');          // deleted on another device

      const before = log.length;
      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 2 && !rows.some((r) => r.id === 's2'),
         `🚨 a session deleted elsewhere is GONE here too (${rows.length} rows)`);
      ok(counts(log.slice(before)).sweeps === 1,
         '⚠️ by falling back to the full read — the only honest answer, because a deleted document '
         + 'does not come back changed, it does not come back at all');
    }

    /* ---- 🚨 AND THE CASE THAT LOOKS IDENTICAL TO NO CHANGE AT ALL ----
       Delete one session, add another: the collection COUNT is unmoved, so a
       check asking "did the number of documents change?" sees nothing and a
       workout somebody deleted sits on their calendar for ever. What fires
       here is that the MERGE is one row bigger than the server: the deleted
       row is still in it, because a delete does not come back changed, it does
       not come back at all. */
    {
      const { c, docs, log, clock } = fakeFirestore();
      const cache = fb.localShardCache(fakeStorage());
      await fb.createShardIO(c, 'u1', cache).write('sessions', [sess('s1', 100), sess('s2', 200), sess('s3', 300)], { wholesale: true });
      await fb.createShardIO(c, 'u1', cache).read('sessions', []);

      clock.now += 60_000;
      docs.delete('users/u1/sessions/s2');
      docs.set('users/u1/sessions/s4', { row: sess('s4', 400), updatedAt: stamp(clock.now) });
      ok([...docs.keys()].filter((k) => k.startsWith('users/u1/sessions/')).length === 3,
         'the collection still holds exactly three documents — the count has not moved');

      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 3, `still three rows (${rows.length})`);
      ok(!rows.some((r) => r.id === 's2'),
         '🚨 THE DELETED ONE IS GONE, even though the count alone could not tell');
      ok(rows.some((r) => r.id === 's4'), 'and the new one is here');
    }

    /* ---- a local write refreshes the snapshot and does NOT move the cursor ----
       We never learn what timestamp the server gave our own document, so
       inventing one is the one way this design could skip somebody's change. */
    {
      const { c, log } = fakeFirestore();
      const storage = fakeStorage();
      const cache = fb.localShardCache(storage);
      const io = fb.createShardIO(c, 'u1', cache);
      await io.write('sessions', [sess('s1', 100)], { wholesale: true });
      await io.read('sessions', []);
      const cursorAfterRead = cache.get('u1', 'sessions').cursor;

      await io.write('sessions', [sess('s1', 100), sess('s2', 200)]);
      const snap = cache.get('u1', 'sessions');
      ok(snap.rows.length === 2, 'the snapshot follows a local write, so the next open starts from it');
      ok(snap.cursor.seconds === cursorAfterRead.seconds
         && snap.cursor.nanoseconds === cursorAfterRead.nanoseconds,
         '⚠️ but the cursor does NOT move — our own document is re-read once rather than assumed');

      // And the proof that costs nothing: the next read still returns both.
      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 2, `both sessions come back after the local write (${rows.length})`);
    }

    /* ---- every degraded path ends in a full read, which is the old behaviour ---- */
    {
      // 1. An SDK with no aggregation query at all.
      const { c, log } = fakeFirestore();
      const cache = fb.localShardCache(fakeStorage());
      await fb.createShardIO(c, 'u1', cache).write('sessions', [sess('s1', 100)], { wholesale: true });
      await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      delete c.fs.getCountFromServer;
      const before = log.length;
      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 1 && counts(log.slice(before)).sweeps === 1,
         '⚠️ a Firestore surface without getCountFromServer falls back to the full read');
    }
    {
      // 2. The count throws — offline, or a rules change.
      const { c, log } = fakeFirestore();
      const cache = fb.localShardCache(fakeStorage());
      await fb.createShardIO(c, 'u1', cache).write('sessions', [sess('s1', 100)], { wholesale: true });
      await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      c.fs.getCountFromServer = async () => { throw new Error('offline'); };
      const before = log.length;
      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 1 && counts(log.slice(before)).sweeps === 1,
         '⚠️ and so does a count that will not come back');
    }
    {
      // 3. Storage denied entirely (private browsing). Nothing is ever cached,
      //    so every read is a full read and the app is exactly as it was.
      const { c, log } = fakeFirestore();
      const deaf = { getItem: () => { throw new Error('denied'); },
                     setItem: () => { throw new Error('denied'); },
                     removeItem: () => { throw new Error('denied'); } };
      const cache = fb.localShardCache(deaf);
      const io = fb.createShardIO(c, 'u1', cache);
      await io.write('sessions', [sess('s1', 100), sess('s2', 200)], { wholesale: true });
      const rows = await fb.createShardIO(c, 'u1', cache).read('sessions', []);
      ok(rows.length === 2,
         '⚠️ a browser that refuses storage still reads correctly — it just pays what it used to');
    }
    {
      // 4. A corrupted or foreign snapshot is refused rather than trusted. It
      //    would otherwise be handed to the diff that decides what to DELETE.
      const storage = fakeStorage();
      storage.setItem('ftrack:v1:shardCache:u1:sessions',
        '{"rows":"not an array","cursor":{"seconds":1,"nanoseconds":0}}');
      ok(fb.localShardCache(storage).get('u1', 'sessions') === null,
         '🚨 a snapshot whose `rows` is not an array is refused — this feeds a delete diff');
      storage.setItem('ftrack:v1:shardCache:u1:sessions', 'not json at all');
      ok(fb.localShardCache(storage).get('u1', 'sessions') === null, 'and so is one that will not parse');
      storage.setItem('ftrack:v1:shardCache:u1:sessions', '{"rows":[],"cursorMs":1700000000000}');
      ok(fb.localShardCache(storage).get('u1', 'sessions') === null,
         '⚠️ and so is a snapshot written by the MILLISECOND version of this feature — an old '
         + 'cursor read as a new one would ask the wrong question of the server');
    }
    {
      // 5. Two accounts never read each other's snapshot.
      const storage = fakeStorage();
      const cache = fb.localShardCache(storage);
      cache.set('u1', 'sessions', { rows: [sess('s1', 100)], cursor: { seconds: 5, nanoseconds: 0 } });
      ok(cache.get('u2', 'sessions') === null,
         '🚨 a snapshot is keyed by uid — the account that signs in next never sees it');
    }

    /* ---- the arithmetic on its own, where the edge cases live ---- */
    {
      const row = (id) => ({ id });
      const ts = (s, n = 0) => ({ seconds: s, nanoseconds: n });
      const m = fb.mergeIncremental;
      const C = ts(10);

      ok(m([row('a'), row('b')], [], 2, C).full === false,
         'nothing changed and the count agrees: the snapshot stands');
      ok(m([row('a'), row('b')], [], 1, C).full === true,
         '🚨 a count SHORT of what we hold means a delete happened — full read');
      ok(m([row('a')], [{ row: row('b'), at: ts(20) }], 2, C).cursor.seconds === 20,
         'the cursor advances to the newest timestamp actually seen');
      ok(m([row('a')], [{ row: row('a'), at: ts(20) }], 1, C).full === false,
         'an UPDATE to a row we already had is not a new row, so the count still agrees');
      ok(m([row('a'), row('b')], [{ row: row('c'), at: ts(20) }], 2, C).full === true,
         '🚨 one delete and one add leaves the collection count unmoved and is STILL caught — the '
         + 'merge holds three rows against a server holding two, because the deleted row survives '
         + 'a query that can only ever return what CHANGED');
      ok(m([row('a')], [], null, C).full === true,
         'and an unknown count is never treated as agreement');
      ok(m([row('a')], [{ row: row('b'), at: null }], 2, C).cursor === C,
         '⚠️ a document with no server timestamp yet cannot drag the cursor forward');
    }

    /* ---- 🚨 THE NANOSECONDS, which is where the first version was wrong ---- */
    {
      const a = { seconds: 1700, nanoseconds: 500 };
      const b = { seconds: 1700, nanoseconds: 400 };
      ok(fb.tsAfter(a, b) === true && fb.tsAfter(b, a) === false,
         '🚨 two stamps in the SAME SECOND are ordered by nanoseconds — at millisecond resolution '
         + 'these are equal, which is exactly how a bulk-written collection pinned the cursor and '
         + 'got re-read in full on every single sync');
      ok(fb.tsAfter({ seconds: 1701, nanoseconds: 0 }, a) === true, 'seconds win when they differ');
      ok(fb.tsAfter(a, null) === true, 'anything is after nothing — an empty cursor reads everything');
      ok(fb.tsAfter(null, a) === false, 'and nothing is never after something');

      ok(fb.timestampParts({ seconds: 5, nanoseconds: 999_999_999 }).nanoseconds === 999_999_999,
         '⚠️ the nanoseconds survive the round trip into storage — truncating them here would put '
         + 'the bug straight back');
      ok(fb.timestampParts({ toMillis: () => 5999 }).seconds === 5,
         'a Timestamp that only offers milliseconds still converts');
      ok(fb.timestampParts(null) === null && fb.timestampParts({}) === null,
         'and a missing timestamp is null rather than zero, which would mean "the beginning of time"');
    }
  }

  /* ---- the backup layer, pinned where it can be pinned ----
     The store's zero-guard and snapshot wiring are module-private, so they
     are pinned at source level; the backup document path is a one-liner in
     the backend. The rules tests prove the backups subtree's permissions. */
  {
    const { readFileSync } = await import('node:fs');
    const fbSrc = readFileSync(new URL('../js/firebase-backend.js', import.meta.url), 'utf8');
    ok(/writeBackup/.test(fbSrc) && /'backups'/.test(fbSrc),
       'the backend can write users/{uid}/backups/{id}');
    const storeSrc = readFileSync(new URL('../js/store.js', import.meta.url), 'utf8');
    ok(/Refusing to overwrite/.test(storeSrc),
       'the store refuses a non-wholesale write of [] over a substantial cached collection');
    ok(storeSrc.includes("snapshotBeforeWipe('pre-clear')")
       && storeSrc.includes("snapshotBeforeWipe('pre-restore')"),
       '⚠️ and BOTH wholesale wipers snapshot to the cloud before touching anything');
    const clearIdx = storeSrc.indexOf("snapshotBeforeWipe('pre-clear')");
    const wipeIdx = storeSrc.indexOf("backend.write(c, [], { wholesale: true })");
    ok(clearIdx > 0 && wipeIdx > 0 && clearIdx < wipeIdx,
       'in that order — the snapshot happens before the first collection is cleared');
  }

  /* ================= 🚨 DELETING AN ACCOUNT (2026-09-10) =================

     Open work 27. "Delete everything permanently" cleared FIVE of the ten
     collections, could not clear the one it named correctly (a sharded write of
     [] is a mass delete and the guard refuses one), and had no way at all to
     address `shared/*` — the copy OTHER PEOPLE read. Then it deleted the auth
     user regardless, which is the step that makes everything left over
     permanently unreachable: every rule is isOwner, and the owner no longer
     exists.

     🔒 THE LOAD-BEARING ASSERTIONS HERE ARE THE TWO ABOUT FAILURE, not the one
     about the happy path. A purge that works is worth little if it cannot tell
     the difference between "everything is gone" and "I asked for it to go";
     the old code could not, which is exactly how this shipped.             */
  {
    /* An account with something in every single place one can own. Built as a
       list so the assertions can walk it rather than re-typing the paths — a
       hand-typed second copy of a list of collections is the bug being fixed. */
    const ACCOUNT_DOCS = (uid) => [
      [`users/${uid}/shared/friends`, { audience: 'friends', viewers: ['u9'] }],
      [`users/${uid}/shared/public`, { audience: 'public', isPublic: true }],
      // A legacy tier document, from before 2026-09-03. Still readable by
      // whoever is in its viewers list, so still a live grant.
      [`users/${uid}/shared/full`, { audience: 'full', viewers: ['u9'] }],
      [`users/${uid}/reactions/r1`, { kind: 'kudos', from: 'u9' }],
      [`users/${uid}/guestSessions/g1`, { row: { id: 'g1', guestName: 'Alex' }, updatedAt: 'TS' }],
      [`users/${uid}/social/graph`, { connections: ['u9'] }],
      [`users/${uid}/invites/t1`, { token: 't1' }],
      [`users/${uid}/handoffs/h1`, { from: 'u9' }],
      [`users/${uid}/disconnects/u9`, { from: 'u9' }],
      [`users/${uid}/requests/u9`, { from: 'u9', name: 'Alex' }],
      [`users/${uid}/backups/rolling-mon-sessions`, { collection: 'sessions', rows: [sess('s1', 100)] }],
    ];

    // The real list, read from the module that owns it. If somebody adds an
    // eleventh collection this fixture grows with them.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../js/store.js', import.meta.url), 'utf8');
    const COLLECTIONS = [...src.match(/const COLLECTIONS = \[([^\]]*)\]/)[1]
      .matchAll(/'([^']+)'/g)].map((m) => m[1]);
    ok(COLLECTIONS.length >= 10,
       `store.js declares ${COLLECTIONS.length} collections, and the purge is handed all of them`);

    /** Plant a whole account: ten legacy documents, 200 sessions, everything else. */
    const plant = (docs, uid) => {
      for (const name of COLLECTIONS) {
        docs.set(`users/${uid}/collections/${name}`, { rows: [{ id: 'r1' }, { id: 'r2' }], updatedAt: 'TS' });
      }
      for (let i = 0; i < 200; i++) {
        docs.set(`users/${uid}/sessions/s${i}`, { row: sess('s' + i, 100), updatedAt: 'TS' });
      }
      for (const [path, data] of ACCOUNT_DOCS(uid)) docs.set(path, data);
    };

    const under = (docs, uid) => [...docs.keys()].filter((k) => k.startsWith(`users/${uid}/`));

    /* ---- the headline: nothing of this account is left ---- */
    {
      const { c, docs, log } = fakeFirestore();
      plant(docs, 'u1');
      plant(docs, 'u2');                       // somebody else, untouched
      docs.set('directory/u1', { uid: 'u1', name: 'Tim' });

      // ⚠️ The vacuity guard. Every assertion below is about absence, and an
      // absence test over an empty fixture passes however the code is written.
      ok(under(docs, 'u1').length === 221,
         `the account starts with 221 documents (${under(docs, 'u1').length})`);

      const out = await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      ok(out.left.length === 0, `nothing survives the purge (left: ${JSON.stringify(out.left)})`);
      ok(out.errors.length === 0, 'and nothing errored');
      ok(out.deleted === 211, `211 documents deleted (${out.deleted})`);

      // The ten legacy documents cannot be deleted — firestore.rules says
      // `allow delete: if false` — so they are emptied instead, and that is the
      // ONLY thing left under this uid.
      const survivors = under(docs, 'u1');
      ok(survivors.length === COLLECTIONS.length,
         `only the ${COLLECTIONS.length} whole-list documents remain (${survivors.length})`);
      ok(survivors.every((k) => k.startsWith('users/u1/collections/')),
         'and every one of them is a collections document');
      ok(COLLECTIONS.every((n) => docs.get(`users/u1/collections/${n}`).rows.length === 0),
         'each emptied to zero rows, which is how this app has always cleared one');

      ok(under(docs, 'u2').length === 221,
         `⚠️ and the other account is untouched — all 221 of its documents (${under(docs, 'u2').length})`);
      ok(docs.has('directory/u1'),
         'the directory row is NOT this function\'s job — store.js removes it first, outside users/{uid}');
    }

    /* ---- 🚨 THE FIVE COLLECTIONS THAT USED TO BE LEFT BEHIND ----
       The old list was ['customExercises','workouts','sessions','benchmarks',
       'settings']. These five were never named at all, so every weigh-in,
       programme, goal, saved person and guest workout stayed in Firestore under
       an account that had just been told it was permanently deleted.        */
    {
      const { c, docs } = fakeFirestore();
      plant(docs, 'u1');
      const FORGOTTEN = ['bodyWeight', 'systems', 'goals', 'people'];
      ok(FORGOTTEN.every((n) => docs.get(`users/u1/collections/${n}`).rows.length === 2),
         'the four unnamed whole-list collections start with rows in them');
      ok(docs.has('users/u1/guestSessions/g1'), 'and a guest session exists');

      await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      ok(FORGOTTEN.every((n) => docs.get(`users/u1/collections/${n}`).rows.length === 0),
         '🚨 bodyWeight, systems, goals and people are cleared — they never were before');
      ok(!docs.has('users/u1/guestSessions/g1'),
         '🚨 and the guest session is gone, which was not even on the old list');
    }

    /* ---- 🚨 THE PUBLISHED COPIES GO FIRST, AND THAT IS THE ORDER ----
       `shared` is what anybody signed in can read on a public account, and
       `reactions` is friend-readable. If a purge is interrupted — a closed tab,
       a dropped connection — what has already gone must be everything OTHER
       PEOPLE could see. `write()` could never have reached either.          */
    {
      const { c, docs, log } = fakeFirestore();
      plant(docs, 'u1');
      const before = log.length;
      await fb.createAccountPurge(c, 'u1', COLLECTIONS)();

      const gone = log.slice(before)
        .filter((e) => e[0] === 'getDocs')
        .map((e) => e[1]);
      ok(gone[0] === 'users/u1/shared' && gone[1] === 'users/u1/reactions',
         `the two readable-by-others paths are swept first (${gone.slice(0, 3).join(', ')})`);
      ok(gone.indexOf('users/u1/shared') < gone.indexOf('users/u1/backups'),
         'well before the private ones');
      ok(!docs.has('users/u1/shared/full'),
         '⚠️ and a LEGACY tier document goes with them — its viewers list is still a live grant');
    }

    /* ---- 200 sessions go, and the mass-delete guard is untouched ----
       🚨 The fix `progress.md` item 27 warned against was `{ wholesale: true }`
       on the old write. The guard exists so nobody sprinkles that flag around,
       and the two flows allowed to use it snapshot to the cloud first — which
       is meaningless for an account that is about to stop existing. So the
       purge is a different path, and `write()` still refuses exactly as it
       did.                                                                  */
    {
      const { c, docs } = fakeFirestore();
      plant(docs, 'u1');
      await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      ok(!under(docs, 'u1').some((k) => k.startsWith('users/u1/sessions/')),
         'all 200 sessions are deleted without any wholesale flag anywhere');

      // The guard itself, on the same fixture, unchanged.
      const { c: c2, docs: docs2 } = fakeFirestore();
      plant(docs2, 'u1');
      let threw = null;
      // 2026-10-17: deletes are named now (the store names the rows its read
      // held that the new list leaves out), so the stale-read bug the guard
      // catches arrives as a long `deletes` list.
      const all200 = [...docs2.keys()].filter((k) => k.startsWith('users/u1/sessions/')).map((k) => k.split('/').pop());
      try { await fb.createShardIO(c2, 'u1').write('sessions', [], { deletes: all200 }); } catch (e) { threw = e; }
      ok(threw && /Refusing to delete/.test(threw.message),
         '🔒 while an ordinary write of [] over those same sessions is still refused');
      ok(docs2.has('users/u1/sessions/s0'), 'and changed nothing');
    }

    /* ---- 🔒 THE ONE THAT MATTERS: A DELETE THAT DID NOT LAND IS CAUGHT ----
       This is the whole reason the purge re-reads. The old code called
       `deleteUser()` on the strength of having ASKED for the deletions, and a
       refused write was logged to a console nobody was looking at. Here the
       batch commits successfully and quietly drops the deletes — the shape of a
       rules change, a partial outage, or a future refactor — and the purge must
       come back saying so rather than reporting a clean account.            */
    {
      const { c, docs } = fakeFirestore();
      plant(docs, 'u1');
      const realBatch = c.fs.writeBatch;
      c.fs.writeBatch = (db) => {
        const b = realBatch(db);
        return { set: b.set, delete: () => {}, commit: b.commit };   // deletes silently ignored
      };

      const out = await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      ok(out.errors.length === 0,
         'nothing threw — every batch committed and reported success');
      ok(out.left.length === 10,
         `🔒 and the purge still reports ten paths left (${out.left.length}: ${out.left.join(', ')})`);
      ok(out.left.some((s) => s.startsWith('shared (3)')),
         'naming what survived and how much of it, so the caller can say so');
    }

    /* ---- a path that cannot even be READ counts as left, never as clean ---- */
    {
      const { c, docs } = fakeFirestore();
      plant(docs, 'u1');
      const realGetDocs = c.fs.getDocs;
      c.fs.getDocs = async (ref) => {
        const path = (ref.__query || ref).__path;
        if (path === 'users/u1/backups') throw new Error('permission-denied');
        return realGetDocs(ref);
      };

      const out = await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      ok(out.left.length === 1 && out.left[0] === 'backups (could not check)',
         `⚠️ unverifiable is not the same as empty (${JSON.stringify(out.left)})`);
      ok(out.errors.some((e) => e.startsWith('backups:')), 'and the reason is carried out with it');
      ok(!docs.has('users/u1/shared/friends'),
         '🚨 while the other nine were still purged — one failure does not stop the rest, '
         + 'because a blip on backups is no reason to leave a public projection published');
    }

    /* ---- idempotent, so the retry a failure asks for actually works ---- */
    {
      const { c, docs, log } = fakeFirestore();
      plant(docs, 'u1');
      await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      const before = log.length;
      const out = await fb.createAccountPurge(c, 'u1', COLLECTIONS)();
      ok(out.left.length === 0 && out.deleted === 0,
         'a second purge finds nothing to do and says the account is clean');
      ok(!log.slice(before).some((e) => e[0] === 'commit'),
         'committing nothing at all');
    }

    /* ---- the wiring, at source level ----
       The purge can only be as complete as the list it is handed, so the thing
       worth pinning is that the list comes from the module that OWNS it rather
       than from a second copy in the backend. That copy is what held five of
       ten names. */
    {
      const fbSrc = readFileSync(new URL('../js/firebase-backend.js', import.meta.url), 'utf8');
      ok(/deleteAccount\(currentPassword, COLLECTIONS\)/.test(src),
         '🚨 store.js hands its own COLLECTIONS down to deleteAccount');
      ok(!/'customExercises', 'workouts', 'sessions', 'benchmarks', 'settings'/.test(fbSrc),
         'and the backend no longer keeps a hand-typed list of five of them');

      // Refusing beats defaulting: a purge working from a list it invented is
      // precisely the fault being fixed.
      const del = fbSrc.slice(fbSrc.indexOf('async deleteAccount('));
      ok(/Cannot delete an account without the collection list/.test(del.slice(0, 1200)),
         'a missing list is refused rather than guessed at');

      // 🔒 The order that makes the whole thing safe.
      const purgeIdx = del.indexOf('createAccountPurge');
      const throwIdx = del.indexOf('Your account was not deleted');
      const userIdx = del.indexOf('deleteUser');
      ok(purgeIdx > 0 && throwIdx > purgeIdx && userIdx > throwIdx,
         '🔒 purge, then refuse if anything is left, and only then delete the auth user — '
         + 'after deleteUser() every rule is isOwner and the owner is gone, so anything '
         + 'left behind can never be reached by anybody again');
    }
  }
}

/* ================= benchmark workouts ================= */
// A workout can be marked a benchmark; every exercise it records then becomes a
// benchmark for that day. The rows are DERIVED from the session, so the risk is
// not creating them — it is leaving stale ones behind when the session changes.
{
  const { store: st, pickBenchmarkSet } = await import('../js/store.js');
  await st.clearAll();

  const benchId = byName('Barbell Bench Press').id;
  const rowId = byName('Barbell Row').id;

  // --- which set counts ---
  ok(pickBenchmarkSet([{ weight: 135, reps: 8 }, { weight: 225, reps: 2 }], ['weight', 'reps'])
       .weight === 225, 'the heaviest e1RM set is the benchmark, not the last one');
  ok(pickBenchmarkSet([{ weight: 225, reps: 2 }, { weight: 185, reps: 8 }], ['weight', 'reps'])
       .weight === 185, 'and e1RM, not raw weight — 185x8 beats 225x2');
  ok(pickBenchmarkSet([{ reps: 12 }, { reps: 20 }], ['reps']).reps === 20,
     'bodyweight work goes on reps');
  ok(pickBenchmarkSet([{ time: 45 }, { time: 90 }], ['time']).time === 90,
     'a hold goes on the longest time');
  // A fixed-distance run: furthest wins, and among equals the FASTEST.
  const run = pickBenchmarkSet(
    [{ distance: 1, time: 500 }, { distance: 1, time: 430 }, { distance: 0.5, time: 200 }],
    ['distance', 'time']);
  ok(run.distance === 1 && run.time === 430, `a mile benchmark is the fastest one (${run.time}s)`);
  ok(pickBenchmarkSet([{ weight: 0, reps: 0 }], ['weight', 'reps']) === null,
     'an empty set is not a benchmark');
  ok(pickBenchmarkSet([], ['weight', 'reps']) === null, 'and neither is no set at all');

  // --- a normal workout makes none ---
  const plain = await st.saveSession({
    workoutId: 'w1', workoutName: 'Push', date: '2026-08-10',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 185, reps: 5 }] }],
  });
  ok((await st.getBenchmarks()).length === 0, 'a normal workout records no benchmarks');

  // --- a benchmark workout makes one per exercise ---
  const test = await st.saveSession({
    workoutId: 'w2', workoutName: 'Test day', date: '2026-08-12', isBenchmark: true,
    entries: [
      { exerciseId: benchId, exerciseName: 'Barbell Bench Press',
        sets: [{ weight: 185, reps: 5 }, { weight: 225, reps: 2 }] },
      { exerciseId: rowId, exerciseName: 'Barbell Row',
        sets: [{ weight: 155, reps: 8 }] },
    ],
  });
  let marks = await st.getBenchmarks();
  ok(marks.length === 2, `every exercise becomes a benchmark (${marks.length})`);
  ok(marks.every((m) => m.date === '2026-08-12'), 'filed on the day of the workout');
  ok(marks.every((m) => m.sourceSessionId === test.id), 'and tagged with the session that made them');
  ok(marks.find((m) => m.exerciseId === benchId).values.weight === 225,
     'each takes that exercise\'s best set');

  // --- editing must not duplicate ---
  await st.saveSession({ ...test, entries: [
    { exerciseId: benchId, exerciseName: 'Barbell Bench Press',
      sets: [{ weight: 185, reps: 5 }, { weight: 235, reps: 2 }] },
    { exerciseId: rowId, exerciseName: 'Barbell Row', sets: [{ weight: 155, reps: 8 }] },
  ] });
  marks = await st.getBenchmarks();
  ok(marks.length === 2, `re-saving updates rather than piling up (${marks.length})`);
  ok(marks.find((m) => m.exerciseId === benchId).values.weight === 235,
     'and the benchmark follows the corrected set');

  // --- moving the date moves the benchmarks with it ---
  await st.saveSession({ ...test, date: '2026-07-04', entries: [
    { exerciseId: benchId, exerciseName: 'Barbell Bench Press', sets: [{ weight: 235, reps: 2 }] },
    { exerciseId: rowId, exerciseName: 'Barbell Row', sets: [{ weight: 155, reps: 8 }] },
  ] });
  marks = await st.getBenchmarks();
  ok(marks.length === 2 && marks.every((m) => m.date === '2026-07-04'),
     'moving the record moves its benchmarks — none stranded on the old day');

  // --- dropping an exercise drops its benchmark ---
  await st.saveSession({ ...test, date: '2026-07-04', entries: [
    { exerciseId: benchId, exerciseName: 'Barbell Bench Press', sets: [{ weight: 235, reps: 2 }] },
  ] });
  marks = await st.getBenchmarks();
  ok(marks.length === 1 && marks[0].exerciseId === benchId,
     `removing an exercise removes its benchmark (${marks.length} left)`);

  // --- clearing the flag clears them ---
  await st.saveSession({ ...test, date: '2026-07-04', isBenchmark: false, entries: [
    { exerciseId: benchId, exerciseName: 'Barbell Bench Press', sets: [{ weight: 235, reps: 2 }] },
  ] });
  ok((await st.getBenchmarks()).length === 0, 'turning the flag off removes the derived benchmarks');

  // --- a hand-entered benchmark is never touched by any of this ---
  await st.saveBenchmark({ date: '2026-08-01', exerciseId: benchId,
    exerciseName: 'Barbell Bench Press', values: { weight: 250, reps: 1 } });
  await st.saveSession({ ...test, date: '2026-07-04', isBenchmark: true, entries: [
    { exerciseId: benchId, exerciseName: 'Barbell Bench Press', sets: [{ weight: 235, reps: 2 }] },
  ] });
  marks = await st.getBenchmarks();
  ok(marks.length === 2, 'a hand-entered benchmark survives a derived rebuild');
  ok(marks.filter((m) => !m.sourceSessionId).length === 1,
     'and stays distinguishable from a derived one');

  // --- deleting the record takes its benchmarks with it ---
  await st.deleteSession(test.id);
  marks = await st.getBenchmarks();
  ok(marks.length === 1 && !marks[0].sourceSessionId,
     'deleting the record deletes its benchmarks, and only those');

  await st.deleteSession(plain.id);
  await st.clearAll();
}

/* ================= pounds and kilograms ================= */
// Everything is STORED in pounds. Switching units is a display choice and must
// never rewrite a recorded number — this is the check that protects that.
{
  const u = await import('../js/units.js');

  u.setUnits('lbs');
  ok(u.units() === 'lbs', 'defaults to pounds');
  ok(u.toDisplay(135) === 135 && u.fromDisplay(135) === 135, 'pounds pass straight through');
  ok(u.weightStep() === 5, '5 lb steps');
  ok(u.withUnit(225) === '225 lbs', `pounds render plainly (${u.withUnit(225)})`);

  u.setUnits('kg');
  ok(u.units() === 'kg', 'switches to kilograms');
  ok(near(u.toDisplay(220.46), 100, 0.01), `220.46 lb reads as 100 kg (${u.toDisplay(220.46).toFixed(3)})`);
  ok(near(u.fromDisplay(100), 220.46, 0.01), '100 kg stores as 220.46 lb');
  ok(u.weightStep() === 2.5, '2.5 kg steps — the smallest pair of plates most gyms own');
  ok(u.withUnit(220.46) === '100 kg', `kilograms render to one decimal (${u.withUnit(220.46)})`);

  // The round trip is the whole promise: flip to kg and back, get the same lb.
  let worst = 0;
  for (const lb of [45, 95, 135, 185, 225, 315, 405, 500, 137.5, 182.3]) {
    u.setUnits('kg');
    const roundTripped = u.fromDisplay(u.toDisplay(lb));
    worst = Math.max(worst, Math.abs(roundTripped - lb));
  }
  ok(worst < 1e-9, `lb -> kg -> lb is lossless (worst drift ${worst})`);

  // A round number typed in kg must read back as that round number, not as
  // 59.99999 — it is stored as pounds underneath.
  u.setUnits('kg');
  ok(u.withUnit(u.fromDisplay(60)) === '60 kg', `60 kg round-trips through storage (${u.withUnit(u.fromDisplay(60))})`);
  ok(u.withUnit(u.fromDisplay(102.5)) === '102.5 kg', 'and so does a half-plate figure');

  ok(u.toDisplay('nonsense') === 0 && u.fromDisplay(undefined) === 0,
     'junk converts to zero rather than NaN');

  u.setUnits('lbs');   // leave the module as the rest of the suite expects
}

/* ========= the muscle map reads workouts, not just benchmarks ========= */
// Ranking on benchmarks alone left the best screen in the app permanently grey
// for anyone who only logs their workouts.
{
  const { store: st, muscleStrength } = await import('../js/store.js');
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-08-01');

  const benchId = BUILT_IN_EXERCISES.find((e) => e.name === 'Barbell Bench Press').id;
  const squatId = BUILT_IN_EXERCISES.find((e) => e.name === 'Back Squat').id;

  // A workout only — no benchmarks anywhere.
  await st.saveSession({
    workoutId: 'w1', workoutName: 'Push', date: '2026-08-10',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 185, reps: 5 }, { weight: 205, reps: 3 }] }],
  });
  let r = await muscleStrength();
  ok(r.ready, 'ranking is ready once the profile is complete');
  const chest = r.muscles.get('Chest');
  ok(Boolean(chest), 'a muscle ranks from workout sets alone, with no benchmark');
  ok(chest && chest.best.source === 'workout', `the source is recorded (${chest && chest.best.source})`);
  ok(chest && chest.best.weight === 205 && chest.best.reps === 3,
     'the best set wins, not the last or the heaviest-by-reps');

  // Add a stronger benchmark: it should take over, and say so.
  await st.saveBenchmark({ date: '2026-08-12', exerciseId: benchId,
    exerciseName: 'Barbell Bench Press', values: { weight: 245, reps: 1 } });
  r = await muscleStrength();
  const chest2 = r.muscles.get('Chest');
  ok(chest2.best.source === 'benchmark' && chest2.best.weight === 245,
     'a stronger benchmark takes over from the workout set');
  ok(chest2.e1rm !== chest.e1rm || chest2.best.e1rm > chest.best.e1rm,
     'and the estimate goes up with it');

  // A workout set that genuinely beats a stale benchmark must win — that is
  // real evidence the lifter has moved on since they last tested.
  await st.saveSession({
    workoutId: 'w2', workoutName: 'Push', date: '2026-08-14',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 275, reps: 2 }] }],
  });
  r = await muscleStrength();
  ok(r.muscles.get('Chest').best.source === 'workout'
     && r.muscles.get('Chest').best.weight === 275,
     'a workout set that beats a stale benchmark wins, and is labelled as such');

  // Untouched muscles stay unranked rather than guessing.
  ok(!r.muscles.has('Quads'), 'a muscle with nothing logged is not ranked');
  await st.saveSession({
    workoutId: 'w3', workoutName: 'Legs', date: '2026-08-15',
    entries: [{ exerciseId: squatId, exerciseName: 'Back Squat',
                sets: [{ weight: 315, reps: 5 }] }],
  });
  r = await muscleStrength();
  ok(r.muscles.has('Quads'), 'and starts ranking as soon as its key lift is logged');

  /* ---- work the rating had to throw away is REPORTED, not silently dropped ----
     The pull-up unlock created a second way for a muscle to be grey, and the
     two are not interchangeable: "log a weigh-in and this starts counting" is
     something a person can act on, and "nobody has measured this exercise" is
     not. Before this the panel said "nothing recorded for this muscle yet" over
     thirty sets of pull-ups, which was true of the rating and a lie about the
     training.                                                                */
  {
    await st.clearAll();
    await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });

    // ⚠️ A weigh-in is logged here on purpose, and the reason CHANGED ON
    // 2026-09-06 while the line of code did not — which is the kind of stale
    // comment this file exists to avoid, so it is rewritten rather than left.
    //
    // It used to read: "without one the map does not render at all", because
    // `profile.missing` included body weight and muscleStrength() returned
    // ready:false. That gate is gone — the map now ranks against lifters of
    // every size and says so — so "you have logged pull-ups but we don't know
    // what you weigh" IS reachable on this screen now, and the blocked list can
    // carry the actionable kind as well as the permanent kind.
    //
    // The weigh-in stays because THIS block is about the permanent kind: it
    // wants pull-ups counting normally, so that the only thing left in the
    // blocked list is work nobody has ever measured.
    await st.logBodyWeight(180, '2026-08-01');

    const pullId = BUILT_IN_EXERCISES.find((e) => e.name === 'Pull-Up').id;
    const invId = BUILT_IN_EXERCISES.find((e) => e.name === 'Inverted Row').id;
    await st.saveSession({
      workoutId: 'wp', workoutName: 'Pull', date: '2026-08-10',
      entries: [
        { exerciseId: pullId, exerciseName: 'Pull-Up',
          sets: [{ weight: 0, reps: 8 }, { weight: 0, reps: 7 }] },
        // Measured at 37–79 % of body weight depending on bar height, which the
        // app does not record. Permanently unrankable, and it must SAY so
        // rather than disappear.
        { exerciseId: invId, exerciseName: 'Inverted Row',
          sets: [{ reps: 12 }, { reps: 12 }, { reps: 10 }] },
      ],
    });

    const rb = await muscleStrength();
    ok(rb.muscles.has('Back'), 'pull-ups alone rank a muscle once a weigh-in exists');
    const bl = rb.blocked.get('Back');
    ok(Boolean(bl) && bl.sets === 3,
       `and the three inverted-row sets are reported rather than vanishing (${bl && bl.sets})`);
    ok(bl && !bl.fixable && /never been measured/.test(bl.exercises[0].reason),
       'named as the permanent kind, so no button promises a fix that does not exist');
    ok(bl && bl.exercises.every((e) => e.name !== 'Pull-Up'),
       'and the pull-ups are NOT in that list — they counted');

    // Vacuity guard. Without it the assertions above would pass just as well
    // over a rating that had quietly stopped admitting bodyweight work at all.
    const backOnly = rb.muscles.get('Back');
    ok(backOnly.contributors.some((c) => /Pull-Up/.test(c.exerciseName)),
       'the pull-up is genuinely among the evidence, not merely absent from the blocked list');
  }

  // D5: a maximum is not inferred from a very high-rep set. Found live — a
  // 135x25 burnout set extrapolated to 258 lb, beat a genuine 205x5 top set,
  // and promoted Chest a whole level. The least informative set of the week
  // was deciding the ranking.
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-08-01');
  await st.saveSession({
    workoutId: 'w9', workoutName: 'Push', date: '2026-08-10',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 205, reps: 5 }] }],
  });
  const beforeBurnout = (await muscleStrength()).muscles.get('Chest');
  await st.saveSession({
    workoutId: 'w9', workoutName: 'Push', date: '2026-08-11',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 135, reps: 25 }] }],
  });
  const afterBurnout = (await muscleStrength()).muscles.get('Chest');
  ok(afterBurnout.best.reps === 5 && afterBurnout.best.weight === 205,
     `a 25-rep burnout set is not evidence of a max (${afterBurnout.best.weight}x${afterBurnout.best.reps})`);
  ok(afterBurnout.level.name === beforeBurnout.level.name,
     `and does not move the level (${beforeBurnout.level.name} → ${afterBurnout.level.name})`);
  ok(e1rm(135, 25) > e1rm(205, 5),
     'even though the raw formula does rate it higher — which is why the gate exists');

  /* 15 reps is the documented boundary and is still ADMITTED as evidence.
   *
   * ⚠️ THIS ASSERTION USED TO READ `best.reps === 15` AND THAT WAS WEAKER THAN
   * ITS OWN SENTENCE. It passed only because a 15-rep set extrapolates to the
   * biggest number, so the old "largest estimate wins" rule handed it the seat.
   * Since 2026-09-13 the seat prefers a set at 8 reps or fewer where one
   * exists, because the curve extrapolates least from a heavy set — so a
   * 15-rep set no longer LEADS a chest that also holds a heavy triple, and the
   * assertion would have failed while the thing it names ("the cut is above 15,
   * not at it") stayed perfectly true.
   *
   * What it asserts now is admissibility itself: the set is scored, it appears
   * among the contributors, and 16 reps still is not. */
  await st.saveSession({
    workoutId: 'w9', workoutName: 'Push', date: '2026-08-12',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 185, reps: 15 }] }],
  });
  {
    const before15 = (await muscleStrength()).muscles.get('Chest');
    await st.saveSession({
      workoutId: 'w9b', workoutName: 'Push', date: '2026-08-16',
      entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                  sets: [{ weight: 225, reps: 15 }] }],
    });
    const after15 = (await muscleStrength()).muscles.get('Chest');
    ok(after15.contributorCount > before15.contributorCount,
       '15 reps is still admissible — the cut is above it, not at it');
    /* 🔄 REWRITTEN 2026-09-25 — ~~"it does not take the seat while a heavier
     * low-rep set exists"~~, and the old sentence was hiding an assumption.
     *
     * The heavier low-rep set here is a 205 × 5, and the set just added is a
     * **225 × 15** — heavier AND longer. It does not merely out-extrapolate the
     * triple, it beats it on both axes, and somebody who benches 225 for fifteen
     * is not described by "205 for five". Dominance drops the 205 × 5 and the
     * 15-rep set leads, correctly.
     *
     * 🛑 THE PREFERENCE FOR LOW REPS SURVIVES WHERE IT MEANS SOMETHING — between
     * sets that do NOT dominate each other, which is the second half below. What
     * it no longer does is refuse a set for being long when it is also heavier,
     * which is the complaint the whole dominance rule exists to answer. */
    ok(after15.best.reps === 15 && after15.best.weight === 225,
       `🔄 a 15-rep set LEADS when it beats the alternatives on both axes `
       + `(${after15.best.weight}×${after15.best.reps}) — 225 for fifteen is not described by the `
       + '205 × 5 it supersedes, and σ_rep prices the extrapolation in the blend');
    /* The other side, and the pair is the test: a heavier set at LOW reps that
     * nothing dominates still outranks a long one. Neither dominates the other,
     * so credibility decides — which is exactly where the low-rep preference
     * belongs and all it was ever meant to do. */
    await st.saveSession({
      workoutId: 'w9c', workoutName: 'Push', date: '2026-08-18',
      entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                  sets: [{ weight: 275, reps: 3 }] }],
    });
    const afterTriple = (await muscleStrength()).muscles.get('Chest');
    ok(afterTriple.best.reps === 3 && afterTriple.best.weight === 275,
       `🛑 but a heavier triple that nothing dominates still takes the seat back `
       + `(${afterTriple.best.weight}×${afterTriple.best.reps}) — 275 × 3 and 225 × 15 beat each `
       + 'other on opposite axes, so neither is dropped and the credibility comparison decides');
  }

  // A benchmark gets no exemption: a 25-rep test is no more informative.
  await st.saveBenchmark({ date: '2026-08-13', exerciseId: benchId,
    exerciseName: 'Barbell Bench Press', values: { weight: 155, reps: 25 } });
  ok((await muscleStrength()).muscles.get('Chest').best.reps !== 25,
     'and a high-rep BENCHMARK is refused too — deliberate does not mean informative');

  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-08-01');

  // Sets with no weight or no reps must not fabricate a ranking.
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-08-01');
  await st.saveSession({
    workoutId: 'w4', workoutName: 'Push', date: '2026-08-10',
    entries: [{ exerciseId: benchId, exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 0, reps: 0 }, { weight: 135 }] }],
  });
  r = await muscleStrength();
  ok(!r.muscles.has('Chest'), 'empty or repless sets do not produce a ranking');

  await st.clearAll();
}

/* ========= the observation walk is a module, and is pinned to the number =========
   `muscleStrength()` used to hold the walk that turns stored sets into evidence.
   It now calls js/strength-observations.js, so a FRIEND's rating can be computed
   the same way from rows this store never held. The extraction was supposed to
   change NOTHING, and "supposed to" is not a test — so the demo account's
   generated year is scored here and the numbers are written down.

   ⚠️ `today` is passed IN, which is the whole reason this can be a golden table
   at all. The old walk read the clock, so the same history scored differently
   every morning and nothing about it could be pinned. If these numbers move,
   something about how a set becomes evidence moved with them — the D5 gate, the
   body-weight-of-the-day rule, the prior-volume term or a ratio in
   muscle-evidence.js — and that is a decision, not a refactor.               */
{
  const { store: st, muscleStrength } = await import('../js/store.js');
  const { buildDemoData } = await import('../js/demo.js');
  const { buildObservations } = await import('../js/strength-observations.js');
  const { rateMuscle } = await import('../js/muscle-evidence.js');

  const TODAY = '2026-08-19';
  const demo = buildDemoData({ today: TODAY, units: 'lbs', theme: 'dark', palette: 'gold' });
  const exMap = new Map(BUILT_IN_EXERCISES.map((e) => [e.id, e]));
  const args = {
    sessions: demo.sessions, benchmarks: demo.benchmarks, exMap,
    bodyWeights: demo.bodyWeight, today: TODAY,
  };
  const { byMuscle, blocked } = buildObservations(args);

  /* muscle, observations, estimate, confidence, contributors, exercises —
     captured from the walk as it stood inside store.js, before it moved.

     🔄 RE-BASELINED 2026-09-04, on Tim's instruction, when the demo year gained
     a Cable Crunch and a Neck Curl (Open work 25 — the two states built that day
     were unreachable in the demo, which is the account this project uses to look
     at every screen). ⚠️ ADDING AN EXERCISE RE-ROLLS THE WHOLE SEEDED YEAR:
     every later `random()` draw shifts, so every number below moved.

     🚨 A RE-BASELINE IS NOT A PASS. These were checked for PLAUSIBILITY before
     being pasted in, which is the only thing that distinguishes re-baselining
     from deleting the test: every muscle moved by under 11 % (worst: Triceps
     +10.1 %, Quads −8.2 %, the rest under 5 %), and the demo lifter still reads
     as one coherent person — everything Novice to Proficient, clustered around
     Intermediate. A shift of 40 % anywhere would have meant the exercise
     addition changed something structural, not just the dice.

     🆕 CORE IS THE NEW ROW and it is the point of the change: 1 exercise, no
     corroboration, and confidence 0.28 — the lowest in the table — because
     Core's `standardQuality` discounts it on top of a single-exercise reading. */
  /* 🚨 RE-BASELINED 2026-09-13, AND THIS ONE IS NOT A DICE RE-ROLL. Every
   * previous re-baseline of this table came from adding an exercise and
   * shifting every later random() draw. This one is the model changing on
   * purpose, so the plausibility rule above is not enough on its own — each
   * move has to be attributable to a named change or it is a regression
   * wearing a new number. The demo year itself is byte-identical.
   *
   *   muscle       old  ->   new      what moved it
   *   Back       203.8 -> 171.2  -16%  ratio corrections (straight-arm pulldown
   *                                    0.95->0.61 was flattering it hardest)
   *                                    plus the seat preferring low-rep sets
   *   Core       124.2 ->  97.5  -22%  the seat: a 12-rep crunch used to lead
   *                                    because it extrapolates furthest; an
   *                                    8-rep set leads now
   *   Glutes     364.5 -> 311.1  -15%  hip thrust and the kickback/abduction
   *                                    corrections
   *   Calves     260.4 -> 227.2  -13%  seat + the calf median moving to SL
   *   Triceps    185.2 -> 163.5  -12%  kickback 0.20 -> 0.39, overhead dumbbell
   *                                    extension un-doubled
   *   Quads      296.9 -> 264.2  -11%  leg press / lunge / squat-variant
   *                                    corrections
   *   Chest      232.5 -> 214.0   -8%  per-hand dumbbell convention (~5 %) and
   *                                    the pec deck / machine press pairs
   *   Biceps     108.6 -> 100.0   -8%  machine curl 1.00 -> 1.23
   *   Hamstrings 268.2 -> 247.8   -8%  seated leg curl split off the lying one
   *   Forearms    96.1 ->  94.3   -2%  contributors 337 -> 273: the deadlift no
   *                                    longer stands in (the `>` fix)
   *   Shoulders  146.9 -> 144.1   -2%  raise-family splits mostly cancel
   *   Traps      233.8 -> 265.6  +14%  ⚠️ THE ONLY ONE THAT WENT UP, and the
   *                                    only one whose EVIDENCE changed shape:
   *                                    212 -> 148 contributors, 4 -> 3
   *                                    exercises, because the deadlift stopped
   *                                    standing in for it. What is left is real
   *                                    shrug work, which reads higher than the
   *                                    pull-through-a-row conversion did.
   *
   * ⚠️ THE DIRECTION IS THE FINDING. Eleven of twelve muscles came DOWN, which
   * is what the ratio audit predicted: almost every miss in the table was too
   * LOW, and the estimate divides by the ratio, so correcting them can only
   * reduce. If a later change moves this table UP across the board, that is the
   * sentence to re-read before re-baselining again.
   *
   * The lifter is still one coherent person — everything Novice to Proficient
   * around Intermediate — and no muscle changed by more than the model change
   * that explains it. */
  /* 🔄 RE-BASELINED TWICE ON 2026-09-15, AND BOTH MOVES ARE THE MODEL CHANGING
   * ON PURPOSE RATHER THAN A DICE RE-ROLL.
   *
   * FIRST, the ratio pass: two entries the sexless walk here can see. Seated
   * Calf Raise became a pair ({ m: 0.66, f: 0.75 }) so its mean went 0.66 →
   * 0.705, and Bulgarian Split Squat became { m: 0.50, f: 0.56 } so its mean
   * went 0.50 → 0.53. Nothing else in the demo's evidence moved.
   *
   * SECOND, precision weighting (plan §6.4): the blend is inverse-variance now,
   * so every muscle is led by the flattest, best-published conversion it has —
   * in practice its own KEY LIFT wherever one was trained, at σ 0.050. The
   * whole table moves −2.3 % to +2.8 %:
   *
   *     Back 171.2 → 167.3   Biceps 100.0 → 99.8    Calves 224.4 → 225.0
   *     Chest 214.0 → 212.9  Core unchanged          Forearms 94.3 → 94.7
   *     Glutes unchanged     Hamstrings 247.8 → 248.5  Quads 263.2 → 266.2
   *     Shoulders 144.1 → 147.1  Traps 265.6 → 272.9  Triceps 163.5 → 161.4
   *
   * ⚠️ EVERY CONFIDENCE IS UNCHANGED TO FOUR PLACES, and that is by design, not
   * luck: `depth`, `agreement` and the quality term still read `evidenceWeight`,
   * whose scale the fitted 1.5 in `depth` belongs to. Only the blend moved. If a
   * confidence figure ever moves in the same commit as these, something reached
   * further than it was meant to.
   *
   * The lifter is still one coherent person and no muscle changed by more than
   * the model change that explains it. */
  /* ── 🔄 RE-BASELINED 2026-09-20 FOR DOMINANCE, AND EVERY MOVE IS ATTRIBUTED ──
   *
   * Tim: *"if the lift is higher in weight AND reps, than it's better, because
   * you can just assume they stopped at the lower weight's reps and then it's a
   * higher weight."* A set heavier AND longer than another now supersedes it,
   * re-read at the weaker set's rep count. `dominate()` in muscle-evidence.js.
   *
   * FOUR MUSCLES MOVE AND EIGHT DO NOT:
   *     Back    167.3 → 184.4  (+10.2 %)    Core    97.5 → 110.1  (+12.9 %)
   *     Glutes  311.1 → 364.5  (+17.2 %)    Quads  266.2 → 296.6  (+11.4 %)
   *     Biceps · Calves · Chest · Forearms · Hamstrings · Shoulders · Traps ·
   *     Triceps — unchanged to four places, because on those no set dominated
   *     the one already seated.
   *
   * 🚨 EVERY MOVE IS UPWARD, which is the property the rule is built to have: it
   * can only replace a reading with a heavier one at the same rep count.
   *
   * ⚠️ EVERY OBSERVATION COUNT AND EVERY CONTRIBUTOR COUNT IS UNCHANGED — 720,
   * 904, 332 … and 212, 125, 84 … — and that is the load-bearing check on this
   * re-baseline rather than a coincidence. Three earlier attempts put this rule
   * in `buildObservations()`, before the safety machinery, and each was caught
   * by one of these two columns: identical straight sets collapsed, then a whole
   * progressive year folded onto a handful of dates (Back fell 720 → 44), and
   * worst, **the typo quarantine stopped working** — a mistyped 2050×5
   * dominates every real set, drags them all up to its weight, and then nothing
   * disagrees with it, so Chest read Elite at 2282 lb. Running at the seat step
   * instead means the day-screen has already quarantined that set and `perDay`
   * has already collapsed the duplicates. **If either column ever moves in the
   * same commit as these estimates, the rule has reached further than it may.**
   *
   * Two confidences soften (Back 0.8246 → 0.8169, Quads 0.9016 → 0.8510): the
   * seated readings are further apart once the truncated ones join, and less
   * agreement is less confidence. That is the model being honest, not a loss. */
  /* ── 🔄 RE-BASELINED AGAIN, SAME DAY, FOR σ_rep ──────────────────────────
   *
   * Tim: *"I don't know where the 45% trust is coming from… I want higher-rep
   * counts to count towards the 1RM estimation almost the same as lower-rep
   * counts, unless there is a good amount of data that agrees with each other."*
   *
   * `repFactor()`'s ladder had **no source for any of its numbers** and its
   * steps were cliffs — eleven reps was worth 36 % less than ten. It is replaced
   * in the blend by `repSigma()`, the measured disagreement between the seven
   * published formulas (tools/build-rep-sigma.mjs), added in quadrature with the
   * conversion doubt inside `readingSigma()`. The low-rep FILTER at the seat is
   * gone too — it is a weighting now, so a good enough long set can win.
   *
   * WHAT MOVED, and every one is small: Core 110.1 → 117.3 (+6.5 %), Quads
   * 296.6 → 294.7 (−0.6 %), Shoulders 147.1 → 146.1 (−0.7 %), Back 184.4 →
   * 184.7, Biceps −0.2 %, Calves +0.1 %, Chest −0.1 %, Hamstrings −0.1 %,
   * Triceps +0.04 %. Glutes, Forearms and Traps are unchanged to four places.
   *
   * ⚠️ THEY MOVE IN BOTH DIRECTIONS AND THAT IS CORRECT HERE, unlike the
   * dominance re-baseline above where every move had to be upward. This one
   * re-weights rather than re-reads: a long set that was over-discounted gains,
   * and a muscle whose seat was a long set on a WELL-established ratio loses a
   * little, because the rep term is now nearly all of its doubt.
   *
   * ⚠️ EVERY OBSERVATION AND CONTRIBUTOR COUNT IS UNCHANGED. Same check as
   * above, same reason: this is a weighting change and it may not cost evidence.
   * Quads' confidence rises (0.8510 → 0.8793) because the seats it now blends
   * agree more closely than the ones the filter forced on it. */
  /* 🔄 RE-BASELINED AGAIN, 2026-09-23 — TWO CHANGES, AND THEY MOVE DIFFERENT
   * COLUMNS, WHICH IS THE THING TO READ BEFORE BELIEVING EITHER.
   *
   * (1) NECK IS A THIRTEENTH ROW. It left `UNRANKABLE` the way Core did on
   * 2026-09-04: a measured page was found (Strength Level's neck curl, 2,671
   * men) where this project had asserted in four places that none existed.
   * The women's half of that page is unusable — 55 people, and it asks a
   * HEAVIER woman for LESS weight in every column — so the female anchors are
   * the male ones scaled by 0.606, the female/male median measured by
   * Catenaccio 2017 on 157 adults. docs/research.md §17.
   *
   * (2) THE MAP'S REP CEILING IS 25, NOT 15 (`MAX_MAP_REPS`), so sets that used
   * to be dropped in silence are now admitted and PRICED — a 25-rep set carries
   * about a tenth of a 15-rep set's blend weight, and the whole discount is
   * `repSigma()`, which is measured rather than chosen. `MAX_EVIDENCE_REPS` is
   * still 15 everywhere else: the charts, the personal bests, the comparison
   * screen and `setE1rm()` are untouched, because one printed number has no
   * 1/σ² to pay for a long set with.
   *
   * 🚨 THE OBSERVATION COUNTS MOVE AND THE ESTIMATES DO NOT, AND THAT IS THE
   * WHOLE FINDING OF (2). Calves 332 → 336, Quads 567 → 571, Shoulders
   * 1080 → 1093 — the 16-rep sets the demo year contains are now evidence — and
   * every estimate and confidence in those three rows is IDENTICAL to four
   * places, because one exercise gets one seat and a long set does not win it.
   * ⚠️ Read that as the guard it is: if an estimate had moved here, a set the
   * old ceiling refused would have taken a seat from a better one, which is the
   * failure the 15 was protecting against. It did not happen on this year;
   * `docs/history.md` 2026-09-23 has the same check on a year where every set is
   * long, which is where the pricing actually shows. */
  /* 🔄 RE-BASELINED 2026-09-25 — DOMINANCE STOPPED READING THE SEAT SHORT, and
   * this is the biggest single move the table has ever taken.
   *
   * Tim found it on a machine shoulder press: a set was losing its seat to a
   * truncated copy of ITSELF, because the copy carried a low rep count and
   * `seatCredit` rewards low reps. **20 of 29 seats here were truncated
   * readings**, each 4–13 % under what its own set gives.
   *
   * 🚨 TEN MUSCLES RISE AND THREE FALL, AND THE THREE ARE THE INTERESTING HALF.
   * The rewrite kept the WEAKER set's date while taking the STRONGER set's
   * weight, so an old heavy set could wear a recent set's date and read as
   * fresh — a stale personal best refreshing its own recency for ever. Glutes
   * was seated on a Deadlift 335×3 from six weeks earlier wearing last week's
   * date; it now sits on the real 285×6 and falls 6.2 %. Back −2.7 % and Quads
   * −3.4 % are the same fabrication stopping.
   *
   *   Back 184.73 → 179.71   Biceps 99.67 → 108.86   Calves 225.21 → 257.48
   *   Chest 212.83 → 224.69  Core 117.26 → 124.19    Forearms 94.68 → 104.78
   *   Glutes 364.52 → 341.77 Hamstrings 248.31 → 258.52  Neck 37.15 → 46.47
   *   Quads 294.69 → 284.77  Shoulders 146.09 → 147.02   Traps 272.88 → 300.79
   *   Triceps 161.47 → 173.23
   *
   * ⚠️ EVERY OBSERVATION AND CONTRIBUTOR COUNT IS UNCHANGED, and that is the
   * guard: this drops rows from a per-exercise SEAT contest, not from the
   * evidence. If a count had moved, dominance would be costing the map real
   * training rather than removing a duplicate. */
  /* 🔄 RE-BASELINED 2026-09-23 — EVERY SET COUNTS (Open work 10). Tim: "Rate
   * from every set, not just your top one." The model changing on purpose, so
   * every move is attributed. The demo year is byte-identical.
   *
   * What changed: each exercise's number is now its seat pooled with its other
   * strong DAYS in the window (best-of-3 envelope, each day at 1/σ², light days
   * priced by f_load against the seat, days below seat/(1+winsorK) and sets over
   * 15 reps left out), and EVERY exercise joins the muscle blend, not the top 3
   * — each capped at ONE reading's weight because its conversion error is
   * shared by all its sets (see the comment above poolExercise()).
   *
   *   Back       179.71 -> 187.02  +4.1 %  Seated Cable Row joins as a 4th
   *                                        exercise; the deadlift pools its other
   *                                        heavy days
   *   Biceps     108.86 -> 109.72  +0.8 %  second curl day pooled
   *   Calves     257.48 -> 255.51  -0.8 %  a second calf-raise day at ~95 % of
   *                                        the seat pools BELOW it — the honest
   *                                        direction: one best day was the top
   *                                        of the noise
   *   Chest      224.69 -> 227.95  +1.5 %
   *   Core       124.19 -> 124.19   0      one exercise, one strong day
   *   Forearms   104.78 -> 105.23  +0.4 %  4th/5th exercises now count
   *   Glutes     341.77 -> 353.40  +3.4 %  the real Deadlift 335x3, six weeks
   *                                        old, pools at its TRUE date and its
   *                                        own recency — not the fabricated date
   *                                        the 2026-09-25 fix removed
   *   Hamstrings 258.52 -> 261.59  +1.2 %
   *   Neck        46.47 ->  46.47   0      one exercise, one strong day
   *   Quads      284.77 -> 291.60  +2.4 %  squat pools its other heavy days
   *   Shoulders  147.02 -> 146.88  -0.1 %  same as Calves, a near-top day below
   *   Traps      300.79 -> 301.89  +0.4 %
   *   Triceps    173.23 -> 178.45  +3.0 %  3rd/4th exercises now count
   *
   * Every move is under 5 %; ten rise, two fall slightly, two stay. ⚠️ EVERY
   * CONFIDENCE AND EVERY COUNT IS UNCHANGED, on purpose: confidence still reads
   * the three listed seats, so this change moves the NUMBER only. */
  /* 🔄 RE-BASELINED 2026-09-23, SEPARATELY — LEVEL-AWARE CONVERSIONS (Open work
   * 13). Tim: "How one lift translates to another … changes a lot between
   * beginners and advanced lifters, and the app uses one fixed number." A
   * converted reading is now percentile-matched (muscle-evidence.js,
   * `toKeyLift()`), and a matched reading drops its ratio-drift σ, which was the
   * price of the fixed ratio. Kept out of the every-set commit on purpose so each
   * move below has one cause. Split by re-running with each half switched off:
   *
   *   Back       187.02 -> 190.45  +1.8 %  conversion: the lat pulldown converts
   *                                        at 0.96-1.00 where the median's was
   *                                        1.005 (σ alone is +0.1 %)
   *   Biceps     109.72 -> 110.75  +0.9 %  conversion: hammer curl 1.04 -> ~1.01
   *   Calves     255.51 -> 255.59  +0.03 % seated calf's row is nearly flat
   *   Chest      227.95 -> 228.25  +0.1 %  incline dumbbell press, also flat
   *   Hamstrings 261.59 -> 261.14  -0.2 %  two leg curls, near the median
   *   Quads      291.60 -> 287.27  -1.5 %  σ: leg press, split squat and leg
   *                                        extension shed drifts of 0.08-0.13 and
   *                                        weigh more; they read under the squat
   *   Shoulders  146.88 -> 142.32  -3.1 %  σ, the biggest move: lateral raise and
   *                                        face pull shed drifts of 0.13-0.14; the
   *                                        conversion alone is -0.3 %
   *   Triceps    178.45 -> 182.03  +2.0 %  both: pushdown converts at 0.51-0.60
   *                                        where 0.61 was the median's
   *   Core, Forearms, Glutes, Neck, Traps   0    nothing matched (key lifts and
   *                                        cross-muscle fallbacks keep their hop)
   *
   * ⚠️ CONFIDENCE MOVES THIS TIME, BECAUSE AGREEMENT DOES: Triceps 0.519 -> 0.576
   * (its two exercises now agree more), Biceps and Shoulders up, Back and Quads
   * down slightly. Holding σ fixed moves none of them, so it is the estimates
   * agreeing, not the σ change. Every observation and contributor count is
   * unchanged — this converts the same sets differently, it admits none. */
  /* 🔄 RE-BASELINED 2026-09-23, ON ITS OWN — THE SMOOTH FADE (Open work 2).
   * Tim: *"Fading smoothly is better."* Each exercise's reading may now fall no
   * faster than 2 %/week (`fadedPast()` in rateMuscle), so it can only RISE
   * against the old step rule, and only where a stronger reading aged out:
   *
   *   Hamstrings 261.14 -> 262.13  +0.4 %  a stronger stretch of one exercise
   *                                        left the window and is fading, not gone
   *   Quads      287.27 -> 287.53  +0.1 %  the same
   *   every other muscle             0
   *
   * Confidence and every count are unchanged: the fade moves the pooled VALUE
   * only. Measured through a 200-day layoff on the demo: the worst one-day drop
   * fell from 3.7 % (Shoulders) to 1.7 %, and to ≤ 0.3 % for every other muscle. */
  /* 🔄 RE-BASELINED 2026-09-26, ON ITS OWN — GLUTES FROM ALL THEIR WORK. Tim:
   * *"This machine hip thrust set is the only thing the glutes are getting based
   * off of, even though I've done Romanian deadlifts, stiff-leg deadlifts,
   * squats, and lunges."* Glutes' stand-ins now stay in the blend beside direct
   * work (`BLEND_STAND_INS`), and lunges / split squats / leg press reach the
   * glutes (`minQuality` 0.30 on the Quads hop). tests/glutes.test.mjs pins it.
   *
   *   Glutes     353.40 -> 350.42  -0.8 %  the demo's Deadlift (σ 0.05) still
   *                                        carries it; squat, RDL, leg press and
   *                                        split squat now join at small shares.
   *                                        obs 630 -> 882, contributors 64 -> 275,
   *                                        exercises 1 -> 5, confidence 0.8587 ->
   *                                        0.9126 (depth and a second opinion)
   *   every other muscle             0     byte-identical rows */
  /* 🔄 RE-BASELINED 2026-09-27, ON ITS OWN — STAND-INS BLEND FOR EVERY MUSCLE.
   * Tim, asked whether compounds should count beside direct work everywhere
   * (reversing his 2026-08-17 rule): *"Every muscle"*. rateMuscle()'s pool is
   * now every admissible reading; tests/glutes.test.mjs pins a triceps case.
   *
   *   Triceps    182.03 -> 203.88  +12.0 %  bench, incline DB bench, OHP and DB
   *                                         shoulder press stand in beside the
   *                                         pushdown (168) and overhead extension;
   *                                         the stand-ins hold ~59 % of the blend.
   *                                         conf 0.5761 -> 0.7461, 2 -> 6 exercises
   *   Hamstrings 262.13 -> 264.36   +0.8 %  deadlift and squat join the RDL and
   *                                         curls (13 % / 2 %); conf 0.8954 -> 0.9065
   *   Shoulders  142.32 -> 142.44   +0.1 %  bench + incline join (8 %); conf
   *                                         0.7976 -> 0.9207 (depth, agreement)
   *   Biceps     110.7546 -> 110.7540  0.0 % rows join (20 %) and agree; conf
   *                                         0.8049 -> 0.7816 (the row reads 94)
   *   every other muscle             0      Glutes already blended; the rest have
   *                                         no stand-ins beside direct work */
  /* 🔄 RE-BASELINED 2026-09-27, ON ITS OWN — A STAND-IN'S σ IS ITS BASE'S PLUS
   * THE HOP'S (`sigmaFor()`). A converted lift standing in (incline DB bench,
   * σ 0.131) was priced as MORE precise than the key lift itself (barbell
   * bench, σ 0.259); now the base is priced as its own direct reading would be
   * and the hop by its FALLBACK q (bench 0.234, incline 0.235). Weights only —
   * every count and every confidence is unchanged.
   *
   *   Traps      301.89 -> 294.14  -2.6 %  all stand-ins (from Back), re-weighted
   *                                        among themselves by the new σ
   *   Triceps    203.88 -> 199.41  -2.2 %  bench 11 -> 17 %, incline 29 -> 12 %,
   *                                        pushdown 26 -> 33 %
   *   Forearms   105.23 -> 104.21  -1.0 %  all stand-ins, same reason as Traps
   *   Hamstrings 264.36 -> 263.13  -0.5 %  deadlift stand-in 13 -> 5 %
   *   Glutes     350.42 -> 351.30  +0.3 %
   *   Biceps     110.75 -> 110.57  -0.2 %  rows 20 -> 8 %
   *   Shoulders  142.44 -> 142.43   0.0 %
   *   every other muscle             0     no stand-ins */
  /* 🔄 RE-BASELINED 2026-09-27, ON ITS OWN — STAND-INS CAPPED AT FAIR (E-2).
   * Plan §3.9 decision j, approved by Tim 2026-09-14 and never coded until now:
   * a reading with no direct exercise (`kind: 'fallback'`) is at most Fair,
   * confidence ≤ 0.5499. CONFIDENCE ONLY — every estimate and count is
   * byte-identical, and so is every other muscle.
   *
   *   Traps      conf 0.5618 -> 0.5499  Good -> Fair  all stand-ins (from Back)
   *   Forearms   conf 0.5777 -> 0.5499  Good -> Fair  all stand-ins
   *   every other muscle             0  direct evidence, uncapped
   *
   * The same overhaul's E-1 (dominance on curveWeight), EB-4 (window from the
   * newest set), E-7 (a performed single is a floor), E-3b (one session ≤ Fair,
   * two ≤ Good) and E-9 (nothing in the window ≤ Fair) were each checked with
   * GOLDEN_DUMP=1 and move nothing here, for all three sexes. */
  /* 🔄 RE-BASELINED 2026-12-29, ON ITS OWN — LIGHT WEIGHTS STOP READING STRONG
   * (e1rm.js K_FLOOR 4.58 -> 12, approved by Tim; docs/research.md §1.7). Only
   * sets under 53 lb (per hand for a dumbbell) can move, and only DOWN. Observation and
   * contributor counts are identical in every row.
   *
   *   Neck        46.47 ->  36.65  -21.1 %  one exercise, all of it light
   *   Biceps     110.57 -> 107.85   -2.5 %  conf 0.7816 -> 0.7627; light curls
   *   Shoulders  142.43 -> 140.56   -1.3 %  lateral raises
   *   Forearms   104.21 -> 102.88   -1.3 %
   *   Quads      287.53 -> 286.40   -0.4 %  conf 0.9424 -> 0.9299
   *   Triceps    199.41 -> 199.30   -0.1 %
   *   Glutes     351.30 -> 351.18    0.0 %
   *   every other muscle             0      trained at 53 lb and up */
  const GOLDEN = [
    ['Back', 720, 190.4488, 0.7899, 212, 4],
    ['Biceps', 904, 107.8456, 0.7627, 273, 5],
    ['Calves', 336, 255.5901, 0.9793, 84, 2],
    ['Chest', 465, 228.2494, 0.9450, 130, 2],
    ['Core', 66, 124.1868, 0.2800, 22, 1],
    ['Forearms', 904, 102.8751, 0.5499, 273, 5],
    ['Glutes', 882, 351.1755, 0.9126, 275, 5],
    ['Hamstrings', 882, 263.1274, 0.9065, 275, 5],
    // 🚨 THE LOWEST CONFIDENCE ANY MUSCLE HAS EVER CARRIED HERE — against Core's,
    // which was the previous floor and was itself built to say "the standard is
    // thin, not your training". That is `standardQuality` 0.4 doing exactly what
    // it is for, and it is the honest shape of a page whose Elite is 38.8x its
    // Beginner.
    ['Neck', 66, 36.6543, 0.1705, 22, 1],
    ['Quads', 571, 286.4010, 0.9299, 171, 4],
    ['Shoulders', 1093, 140.5631, 0.9207, 322, 6],
    ['Traps', 529, 294.1446, 0.5499, 148, 3],
    ['Triceps', 1100, 199.3023, 0.7461, 345, 6],
  ];
  ok(byMuscle.size === GOLDEN.length,
     `the demo year is evidence for ${GOLDEN.length} muscles (${byMuscle.size})`);
  let goldenOk = true, firstBad = '';
  for (const [muscle, count, est, conf, contributors, exercises] of GOLDEN) {
    const obs = byMuscle.get(muscle) || [];
    // Named, like the store does — Core's confidence depends on it.
    const rating = rateMuscle(obs, muscle);
    const bad = !rating
      || obs.length !== count
      || !near(rating.estimate, est, 0.0001)
      || !near(rating.confidence, conf, 0.0001)
      || rating.contributorCount !== contributors
      || rating.exerciseCount !== exercises;
    if (bad && goldenOk) {
      goldenOk = false;
      firstBad = rating
        ? `${muscle}: ${obs.length} obs, est ${rating.estimate.toFixed(4)}, conf `
          + `${rating.confidence.toFixed(4)}, ${rating.contributorCount}/${rating.exerciseCount}`
        : `${muscle}: no rating at all`;
    }
    // ⚠️ Re-baselining this table is a deliberate act and needs the whole row
    // set, not just the first mismatch: set GOLDEN_DUMP=1 to print every row in
    // paste-ready form. Printing it is not permission to paste it — see the
    // plausibility rule above the table.
    if (process.env.GOLDEN_DUMP && rating) {
      console.error(`    ['${muscle}', ${obs.length}, ${rating.estimate.toFixed(4)}, `
        + `${rating.confidence.toFixed(4)}, ${rating.contributorCount}, ${rating.exerciseCount}],`);
    }
  }
  ok(goldenOk,
     `every muscle scores exactly what it scored before the walk moved out of store.js${goldenOk ? '' : ' — ' + firstBad}`);

  /* 🚨 THE GOLDEN TABLE ABOVE WALKS WITHOUT A SEX, AND THE APP NEVER DOES —
   * found 2026-09-15 while re-baselining Calves. `store.js:3483` passes `sex`
   * into `buildObservations`, and the demo account is male, so every paired
   * ratio (a quarter of the table since D31) resolves to a DIFFERENT number in
   * the app than in the pin that exists to catch ratio regressions. The pin was
   * measuring the mean-of-both-sexes path that only a profile with no sex takes.
   *
   * Kept as it is — a sexless walk is a real case and the table is a long
   * baseline — with the app's own path pinned here beside it. */
  {
    const sexed = (sex) => {
      const { byMuscle: bm } = buildObservations({ ...args, sex });
      const r = rateMuscle(bm.get('Calves') || [], 'Calves');
      return r ? r.estimate : null;
    };
    const asMan = sexed('male'), asWoman = sexed('female');
    const noSex = rateMuscle(byMuscle.get('Calves') || [], 'Calves').estimate;
    /* 228.2721 → 228.6592 on 2026-09-20, re-baselined with the golden table
     * above for σ_rep. +0.17 %: this muscle's seats barely move, which is what
     * a re-weighting should do to a muscle whose evidence already agreed.
     * 🔄 228.6592 → 262.4573 on 2026-09-25, +14.8 %, with the golden table again:
     * dominance stopped reading the seat short, so the calf's own longer sets
     * are worth what they prove. The biggest single move in the table, because
     * calf work is trained at high reps and was losing the most to truncation.
     * 🔄 262.4573 → 260.4849 on 2026-09-23, −0.75 %, with the golden table (every
     * set counts): a second calf-raise day just under the seat now pools in.
     * 🔄 260.4849 → 261.1037 on 2026-09-23, +0.24 %, with the golden table
     * (level-aware conversions): the seated calf raise matched on the men's row. */
    ok(near(asMan, 261.1037, 0.0001),
       `🚨 the app's own path — the demo lifter walked as the man he is (${asMan.toFixed(4)})`);
    ok(!near(asMan, noSex, 0.0001) && !near(asWoman, noSex, 0.0001) && asWoman < noSex,
       `⚠️ and the three paths genuinely differ — male ${asMan.toFixed(2)}, no sex `
       + `${noSex.toFixed(2)}, female ${asWoman.toFixed(2)} — so the sex reaches the ratio rather `
       + `than being accepted and dropped`);
  }

  // Vacuity guard: the table above would pass just as well over a walk that had
  // quietly stopped reading sessions, if the numbers had been captured from one.
  ok(byMuscle.get('Chest').some((o) => o.source === 'workout')
     && byMuscle.get('Chest').some((o) => o.source === 'benchmark'),
     'and both sources are genuinely in the evidence, not one of them silently gone');
  ok(byMuscle.get('Chest').some((o) => o.priorVolume > 0),
     'sets that came late in a session carry what the muscle had already taken');

  /* 🚨 THE QUARANTINE MUST STAY SILENT ON A REAL YEAR, and this is the only
   * place that can say so — every other assertion about it is a fixture built
   * to make it fire. The screen itself is muscle-wide (it flags a lift against
   * OTHER lifts, in box numbers), so the thing keeping an honest reading in is
   * the 2.0x rule, stated in converted estimates. Measure the headroom rather
   * than assume it: if a ratio correction ever pushes one exercise of a muscle
   * past twice another, this fails BEFORE a user is told their real lift was
   * set aside. Worst on this year today: 1.12x, Shoulders. */
  let quarantinedAnywhere = 0, worstSpread = 0, worstSpreadMuscle = '';
  for (const [muscle, obs] of byMuscle) {
    quarantinedAnywhere += (rateMuscle(obs, muscle).quarantined || []).length;
    const perEx = new Map();
    for (const o of obs) {
      const v = Number(o.estimate) || 0;
      if (!perEx.has(o.exerciseId) || v > perEx.get(o.exerciseId)) perEx.set(o.exerciseId, v);
    }
    const vals = [...perEx.values()].sort((a, b) => b - a);
    if (vals.length > 1 && vals[1] > 0 && vals[0] / vals[1] > worstSpread) {
      worstSpread = vals[0] / vals[1];
      worstSpreadMuscle = muscle;
    }
  }
  ok(quarantinedAnywhere === 0,
     `🚨 a year of ordinary training has nothing set aside (${quarantinedAnywhere} held back)`);
  ok(worstSpread < 1.5,
     `and the widest cross-exercise disagreement inside a muscle is ${worstSpread.toFixed(2)}x `
     + `(${worstSpreadMuscle}) — comfortably under the 2.0x the quarantine needs, which is the `
     + `margin that assertion above is resting on`);

  // Pure, in the sense that matters: same rows in, same numbers out, and the
  // clock is not one of the inputs.
  const again = buildObservations(args);
  ok(JSON.stringify([...again.byMuscle]) === JSON.stringify([...byMuscle]),
     'the same history walked twice produces the identical observations');
  const later = buildObservations({ ...args, today: '2026-09-19' });
  ok(later.byMuscle.get('Chest')[0].ageDays - byMuscle.get('Chest')[0].ageDays === 31,
     'and a different `today` ages it by exactly that many days — nothing reads a clock');

  // The demo year blocks nothing, so the bag needs its own fixture. An inverted
  // row is permanently unrankable — how much body weight it carries depends on
  // bar height, which the app does not record — and must be REPORTED rather
  // than vanishing, beside pull-ups from the same session that counted fine.
  ok(blocked.size === 0, 'the demo year has no unrankable work to report');
  const pullId = BUILT_IN_EXERCISES.find((e) => e.name === 'Pull-Up').id;
  const invId = BUILT_IN_EXERCISES.find((e) => e.name === 'Inverted Row').id;
  const fixture = buildObservations({
    exMap, benchmarks: [], bodyWeights: [{ date: '2026-08-01', weight: 180 }], today: TODAY,
    sessions: [{ date: '2026-08-10', entries: [
      { exerciseId: pullId, exerciseName: 'Pull-Up', sets: [{ weight: 0, reps: 8 }, { weight: 0, reps: 7 }] },
      { exerciseId: invId, exerciseName: 'Inverted Row', sets: [{ reps: 12 }, { reps: 12 }, { reps: 10 }] },
    ] }],
  });
  const bl = fixture.blocked.get('Back');
  ok(Boolean(bl) && bl.sets === 3 && bl.exercises.length === 1
     && bl.exercises[0].name === 'Inverted Row' && !bl.fixable,
     `the three inverted-row sets are reported, and as the permanent kind (${bl && bl.sets})`);

  /* ================= 🚨 THE MAP'S OWN REP CEILING — 2026-09-23 =================
   *
   * Tim's calves panel contradicted itself: it printed the sentence written for
   * a muscle the world has no standard for, over a muscle that has one. The
   * cause was `strength-observations.js` returning on the rep gate BEFORE the
   * bookkeeping twenty lines below it, so a long set left no observation AND no
   * record that anything had been refused.
   *
   * Two changes, and the pair is the design:
   *   - the MAP reads to `MAX_MAP_REPS` (25) and PRICES what it admits at 1/σ²;
   *   - everywhere a single number is printed the ceiling is still 15. */
  {
    const { isRankableSet, isMapRankableSet, MAX_EVIDENCE_REPS, MAX_MAP_REPS, totalResistance }
      = await import('../js/e1rm.js');
    const { REP_SIGMA, repSigma } = await import('../js/rep-sigma.js');
    const bw = [{ date: '2026-01-01', weight: 180 }];
    const NOW = '2026-09-23';
    const walk = (sessions) => buildObservations({
      sessions, benchmarks: [], exMap, bodyWeights: bw, today: NOW, sex: 'male' });

    /* 🚨 THE POINT OF THIS PAIR IS THAT THERE ARE TWO NUMBERS. An assertion on
     * MAX_MAP_REPS alone would pass just as happily on the day somebody "tidied"
     * the two constants into one, which is the change it exists to prevent. */
    ok(MAX_EVIDENCE_REPS === 15 && MAX_MAP_REPS === 25,
       `D5's gate is still 15 and the map's is 25 (${MAX_EVIDENCE_REPS}, ${MAX_MAP_REPS})`);
    ok(isRankableSet(15) && !isRankableSet(16),
       'isRankableSet is UNCHANGED — 16 reps is still not evidence of a maximum anywhere else');
    ok(isMapRankableSet(16) && isMapRankableSet(25) && !isMapRankableSet(26),
       'the map admits 16 and 25 and refuses 26');
    ok(!isMapRankableSet(null) && !isMapRankableSet(NaN) && !isMapRankableSet(0),
       'a missing rep count is not a low one — the same explicit guard isRankableSet has');

    /* The ceiling is only defensible because the blend prices a long set, and
     * the price is measured. ⚠️ A BUDGET RATHER THAN A PRESENCE CHECK (§0.21):
     * at 30 reps σ is 61 %, past `SIGMA_MAX`, where the clamp eats it and every
     * long set prices identically. 25 is the last rep count the blend can tell
     * apart, so this is what catches the ceiling creeping up. */
    ok(REP_SIGMA.size === MAX_MAP_REPS,
       `the generated table covers every rep count the map can admit (${REP_SIGMA.size} rows)`);
    ok(repSigma(MAX_MAP_REPS) < 0.50,
       `and the ceiling is inside SIGMA_MAX, so a long set is priced rather than clamped `
       + `(σ=${repSigma(MAX_MAP_REPS).toFixed(3)})`);

    /* ---- the thing Tim asked for ---- */
    const calfId = BUILT_IN_EXERCISES.find((e) => e.name === 'Standing Calf Raise').id;
    const forty = (reps) => walk(Array.from({ length: 40 }, (_, w) => ({
      date: new Date(Date.UTC(2025, 11, 1) + w * 7 * 86400000).toISOString().slice(0, 10),
      entries: [{ exerciseId: calfId, exerciseName: 'Standing Calf Raise',
        sets: [{ weight: 120, reps }, { weight: 120, reps }, { weight: 120, reps }] }],
    })));
    const at15 = rateMuscle(forty(15).byMuscle.get('Calves'), 'Calves');
    const at20 = rateMuscle(forty(20).byMuscle.get('Calves') || [], 'Calves');
    ok(Boolean(at20),
       '🚨 forty weeks of 20-rep calf raises now RANK the calves — the whole of the ask');
    /* Vacuity guard, and it is what makes the line above mean anything: before
     * this change the identical fixture produced no observation AND no blocked
     * entry, so a test asserting only the sentence would have passed over a
     * build that ranked nothing. */
    const over = forty(26);
    ok(!(over.byMuscle.get('Calves') || []).length,
       'and 26 reps still ranks nothing — the ceiling is a ceiling, not a removal');
    /* 🚨 ERROR DIRECTION, PINNED. Admitting a longer set can only read STRONGER,
     * which is the cost accepted here, and the confidence has to fall with it or
     * the pricing is not happening. */
    ok(at20.estimate > at15.estimate && at20.confidence < at15.confidence,
       `a longer set reads higher and is believed LESS (${at15.estimate.toFixed(1)}@`
       + `${at15.confidence.toFixed(3)} -> ${at20.estimate.toFixed(1)}@${at20.confidence.toFixed(3)})`);

    /* ---- the refusal leaves a note, and on the RIGHT muscle ----
     * ⚠️ THE DEADLIFT IS THE FIXTURE THAT CAN FAIL AND A CALF RAISE IS NOT
     * (§0.21). Every calf raise is filed under Calves and contributes to Calves,
     * so a refusal written against `ex.muscle` and one written against the
     * contributions give the same answer and the fixture cannot tell them apart.
     * The deadlift is filed under Back and contributes to three muscles. */
    const dlId = BUILT_IN_EXERCISES.find((e) => e.name === 'Deadlift').id;
    const long = walk([{ date: '2026-08-10', entries: [{ exerciseId: dlId, exerciseName: 'Deadlift',
      sets: [{ weight: 135, reps: 30 }, { weight: 135, reps: 30 }] }] }]);
    ok(['Glutes', 'Back', 'Hamstrings'].every((m) => long.blocked.has(m)),
       `a 30-rep deadlift is reported against every muscle it contributes to, not the one the `
       + `library files it under (${[...long.blocked.keys()].join(', ')})`);
    const dbl = long.blocked.get('Glutes');
    ok(dbl.sets === 2 && dbl.exercises[0].name === 'Deadlift',
       `both refused sets are counted, by name (${dbl.sets})`);
    /* 🚨 QUOTED WHOLE RATHER THAN PATTERN-MATCHED — another module prints this
     * verbatim, and a regex on "reps" would survive the number going wrong. */
    ok(dbl.exercises[0].reason
         === 'more than 25 reps — this app does not read a maximum off a set that long',
       `and it says WHY, in the exact words the panel prints ("${dbl.exercises[0].reason}")`);
    ok(dbl.exercises[0].fixable === false,
       'not fixable — "log a heavier set of eight" is a training instruction, not a button');

    /* ABSENCE, and it is what makes the sentence safe to print. A set with no
     * rep count is not a set that was too long, and saying so would be the app
     * inventing a reason for data it never had. */
    const noReps = walk([{ date: '2026-08-10', entries: [{ exerciseId: calfId,
      exerciseName: 'Standing Calf Raise', sets: [{ weight: 120, reps: null }, { weight: 120 }] }] }]);
    ok(!(noReps.byMuscle.get('Calves') || []).length && noReps.blocked.size === 0,
       'a set with NO rep count is still dropped in silence — it is not evidence, and it is '
       + 'not "a set that long" either');

    /* ---- D5's own regression case, which now passes for a DIFFERENT reason ----
     * 🚨 THIS IS THE ASSERTION MOST LIKELY TO GO VACUOUS UNNOTICED. The burnout
     * guard (135x25 must not beat 205x5) used to pass because the 25-rep set
     * never became an observation. It is admitted now and still loses, because
     * one exercise gets ONE seat and repFactor(25) is 0.0197 against 0.95. So
     * the guard has moved from the gate to the seat rule: the first line pins
     * that the set IS there, and the rest pin that it changes nothing. */
    const benchId = BUILT_IN_EXERCISES.find((e) => e.name === 'Barbell Bench Press').id;
    const top = { date: '2026-08-10', entries: [{ exerciseId: benchId,
      exerciseName: 'Barbell Bench Press', sets: [{ weight: 205, reps: 5 }] }] };
    const burn = { date: '2026-08-11', entries: [{ exerciseId: benchId,
      exerciseName: 'Barbell Bench Press', sets: [{ weight: 135, reps: 25 }] }] };
    const both = walk([top, burn]).byMuscle.get('Chest');
    ok(both.some((o) => o.reps === 25),
       `the burnout set IS admitted now — so what follows is not vacuous `
       + `(${both.map((o) => o.weight + 'x' + o.reps).join(', ')})`);
    ok(e1rm(135, 25) > e1rm(205, 5),
       'and the raw formula still rates it above the real top set, which is what D5 was written for');
    const alone = rateMuscle(walk([top]).byMuscle.get('Chest'), 'Chest');
    const rated = rateMuscle(both, 'Chest');
    ok(Math.abs(rated.estimate - alone.estimate) < 0.01,
       `yet the rating does not move at all (${alone.estimate.toFixed(2)} -> ${rated.estimate.toFixed(2)})`);

    /* ---- 🚨 THE ONE PLACE THIS COULD HAVE GONE SILENTLY WRONG ----
     * `setE1rm()` refuses a 20-rep set, so the walk asks it for the convention at
     * 15 and extends the SAME curve by a ratio. If that ratio ever stopped
     * cancelling the per-side doubling, every dumbbell lift past the gate would
     * read half or double and nothing else in this suite would say so. Both
     * figures below are D30's convention computed independently of the module. */
    const dbId = BUILT_IN_EXERCISES.find((e) => e.name === 'Dumbbell Bench Press').id;
    const dbObs = walk([{ date: '2026-08-10', entries: [{ exerciseId: dbId,
      exerciseName: 'Dumbbell Bench Press', sets: [{ weight: 80, reps: 20 }] }] }])
      .byMuscle.get('Chest')[0];
    ok(Math.abs(dbObs.rawE1rm - 2 * e1rm(80, 20)) < 1e-6,
       `a 20-rep dumbbell set is still 2 x e1rm(per hand) — D30 survives the walk past the gate `
       + `(${dbObs.rawE1rm.toFixed(4)} vs ${(2 * e1rm(80, 20)).toFixed(4)})`);
    const pu = BUILT_IN_EXERCISES.find((e) => e.name === 'Pull-Up');
    const puObs = walk([{ date: '2026-08-10', entries: [{ exerciseId: pu.id,
      exerciseName: 'Pull-Up', sets: [{ weight: 0, reps: 20 }] }] }]).byMuscle.get('Back')[0];
    ok(Math.abs(puObs.rawE1rm - e1rm(totalResistance(pu, 0, 180).load, 20)) < 1e-6,
       `and a 20-rep pull-up is still the curve on fraction x body weight, not on the added zero `
       + `(${puObs.rawE1rm.toFixed(4)})`);
  }
  ok(fixture.byMuscle.get('Back').some((o) => /Pull-Up/.test(o.exerciseName)),
     'while the pull-ups from the same session counted');

  // And the store still reaches the same answer through the module. This is the
  // join the extraction was for: `muscleStrength()` reading MY rows, and a
  // friend's page reading THEIRS, have to be the same arithmetic. Deliberately
  // scored at todayISO() rather than the fixed day above, because that is what
  // the store passes and the agreement must hold on any day the suite runs.
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: demo.settings[0].birthYear, units: 'lbs' });
  for (const b of demo.bodyWeight) await st.logBodyWeight(b.weight, b.date);
  for (const s of demo.sessions) await st.saveSession(s);
  for (const b of demo.benchmarks) await st.saveBenchmark(b);

  const stored = await muscleStrength();
  /* ⚠️ `sex` IS PART OF THE JOIN NOW, AND LEAVING IT OUT IS EXACTLY THE FAULT
     THIS ASSERTION EXISTS TO CATCH — the same shape as the `muscle` argument
     the comment below describes. About a quarter of the ratio table is a
     male/female pair since 2026-09-13; the store passes the profile's sex, so a
     direct call that omits it silently resolves every pair to the mean of its
     two sides and the two answers diverge on precisely the exercises the sex
     axis was added for. */
  const direct = buildObservations({
    sessions: await st.getSessions(), benchmarks: await st.getBenchmarks(),
    exMap: await st.getExerciseMap(), bodyWeights: await st.getBodyWeights(),
    today: todayISO(), sex: 'male',
  });
  let agree = stored.ready && stored.muscles.size === GOLDEN.length;
  for (const [muscle, v] of stored.muscles) {
    /* ⚠️ THE MUSCLE IS PASSED, AND OMITTING IT IS WHAT THIS ASSERTION CAUGHT.
       `rateMuscle()` took an optional `muscle` on 2026-09-04 so a rating can
       carry the STANDARD's reliability as well as the evidence's. This line did
       not pass it, so the moment the demo year gained a Cable Crunch and Core
       started being rated, the store's answer and the module's answer differed
       on exactly one muscle — which is precisely the join this assertion exists
       to protect, doing its job against a change made two files away. */
    const r = rateMuscle(direct.byMuscle.get(muscle) || [], muscle);
    if (!r || !near(r.estimate, v.estimate, 1e-9) || !near(r.confidence, v.confidence, 1e-9)
        || r.contributorCount !== v.contributorCount || r.exerciseCount !== v.exerciseCount) {
      agree = false;
    }
  }
  ok(agree, 'muscleStrength() over the stored year equals the module run over the same rows');

  await st.clearAll();
}

/* ================= the offline shell (D6) ================= */
// sw.js hand-lists the files to precache, because there is no build step to
// generate one. A file added and not listed is invisible until someone opens
// the app in a basement with no signal — which is the exact case the service
// worker exists for, and the exact case nobody tests. So the list is checked
// against the repo instead.
{
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  // fileURLToPath, not pathname: the repo lives under "Code Projects" and the
  // space comes back percent-encoded otherwise.
  const up = pathMod.join(pathMod.dirname(fileURLToPath(import.meta.url)), '..');

  const sw = fsMod.readFileSync(pathMod.join(up, 'sw.js'), 'utf8');
  const listed = new Set([...sw.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean));

  const shipped = [];
  const walk = (dir, prefix) => {
    for (const f of fsMod.readdirSync(pathMod.join(up, dir), { withFileTypes: true })) {
      // ⚠️ Files only. `img/exercises/` arrived on 2026-08-30 as a DIRECTORY,
      // and a directory is not an asset — listing it here asked sw.js to
      // precache a folder. Its contents are precached by their own generated
      // block, which the exercise-picture section further down asserts.
      if (!f.isFile()) continue;
      shipped.push(prefix + f.name);
    }
  };
  walk('js', 'js/');
  walk('css', 'css/');
  walk('img', 'img/');
  shipped.push('index.html', 'icon.svg', 'manifest.webmanifest');

  const missing = shipped.filter((f) => !listed.has(f));
  ok(missing.length === 0,
     missing.length ? `sw.js precache is missing: ${missing.join(', ')}`
                    : `sw.js precaches all ${shipped.length} shipped assets`);

  const gone = [...listed].filter((f) => f && !fsMod.existsSync(pathMod.join(up, f)));
  ok(gone.length === 0,
     gone.length ? `sw.js precaches files that do not exist: ${gone.join(', ')}`
                 : 'every file sw.js precaches actually exists');

  /* ---- COLLECTIONS must agree with firestore.rules ---- */
  // ⚠️ Same shape of trap as the precache list, and worse. `progress.md` has
  // warned in prose since the beginning that a collection added to store.js and
  // not to knownCollection() has every cloud write DENIED while localStorage
  // keeps working — so it looks perfect on the machine it was written on and
  // silently loses data for anyone signed in. It had never been a test. Adding
  // `goals` on 2026-08-19 is what made that gap worth closing rather than
  // re-reading the warning.
  const storeSrc = fsMod.readFileSync(pathMod.join(up, 'js', 'store.js'), 'utf8');
  const rulesSrc = fsMod.readFileSync(pathMod.join(up, 'firestore.rules'), 'utf8');
  const names = (src, re) => {
    const m = src.match(re);
    return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort() : null;
  };
  const declared = names(storeSrc, /const COLLECTIONS = \[([^\]]*)\]/);
  const allowed = names(rulesSrc, /function knownCollection\(name\) \{\s*return name in \[([^\]]*)\]/);

  ok(declared && declared.length > 0, `store.js declares its collections (${declared && declared.length})`);
  ok(allowed && allowed.length > 0, 'firestore.rules lists the ones it will accept');
  ok(JSON.stringify(declared) === JSON.stringify(allowed),
     declared && allowed && JSON.stringify(declared) !== JSON.stringify(allowed)
       ? `COLLECTIONS and knownCollection() disagree: only in store.js `
         + `[${declared.filter((c) => !allowed.includes(c))}], only in rules `
         + `[${allowed.filter((c) => !declared.includes(c))}]`
       : 'every collection store.js writes is one firestore.rules will accept');

  // Cross-origin must be left alone: Firestore streams over long-polling and
  // the SDK comes from gstatic. Caching either would break sync to no purpose.
  ok(/url\.origin !== self\.location\.origin/.test(sw),
     'sw.js ignores cross-origin requests');
  ok(/req\.method !== 'GET'/.test(sw), 'sw.js never intercepts a write');

  /* ---- THE DOCUMENTS A SESSION IS TOLD TO READ MUST STILL BE READABLE ---- */
  // 🚨 THIS IS A REAL FAILURE THAT WENT UNNOTICED FOR WEEKS, not a tidiness
  // rule. `progress.md` grew by a dated section every session until it reached
  // 626 KB, and the tool a fresh session uses to read a file refuses anything
  // over 256 KB. So the instruction at the top of that file — "read this entire
  // file before doing anything" — had been quietly impossible for some time,
  // and nothing anywhere said so. It was found by trying, on 2026-09-04.
  //
  // ⚠️ IT IS A TEST FOR THE SAME REASON THE PRECACHE LIST IS. Both are hand-
  // maintained facts about the repo that look perfect from inside the session
  // that broke them, and both fail somewhere nobody is watching. This project's
  // own rule: an absolute claim needs a test, not a design argument.
  //
  // ⚠️ THE BUDGETS ARE DELIBERATELY WELL UNDER 256 KB, so this fails while
  // there is still room to act rather than at the moment the file stops
  // opening. When one trips, the fix is never to raise the number.
  const KB = 1024;
  const READ_WHOLE = [
    // file, budget, what to do when it trips
    ['progress.md', 160 * KB,
     'move the dated section to the TOP of docs/history.md and leave only its one-line summary here'],
    ['docs/handbook.md', 220 * KB,
     'a section has outgrown the handbook — split the offender into its own docs/ file and leave a pointer'],
    /* 🆕 §3 LEFT THE HANDBOOK ON 2026-09-08 and brought its budget with it. The
       handbook was at 215 KB of 220 and §3 alone was 68 KB of that, so this is
       the fix the row above names, taken. ⚠️ IT IS A READ-WHOLE FILE LIKE THE
       OTHERS — a session reads it at the start with progress.md and the
       handbook — which is exactly why it needs a budget rather than being
       filed with the grep-then-read archives. */
    ['docs/state.md', 160 * KB,
     'move a feature area into its own docs/ file and leave a pointer, the way §3 itself was moved'],
    ['chat.md', 220 * KB,
     'move its older half into docs/chat-archive.md, the way 2026-08-14..26 was moved on 2026-09-04 and -08'],
  ];
  for (const [rel, budget, fix] of READ_WHOLE) {
    const bytes = fsMod.statSync(pathMod.join(up, rel)).size;
    ok(bytes <= budget,
       bytes > budget
         ? `${rel} is ${Math.round(bytes / KB)} KB, past its ${budget / KB} KB budget — ${fix}`
         : `${rel} is ${Math.round(bytes / KB)} KB of its ${budget / KB} KB budget`);
  }

  // ⚠️ NO BUDGET ON THE ARCHIVES, AND THAT IS THE POINT OF THEM. docs/history.md
  // and docs/chat-archive.md are grep-then-read files: search for the date, then
  // read that range. They are allowed to be any size, and this comment exists so
  // that nobody "fixes" them to match the rule above.

  // The split is only self-maintaining while the rule is written down where the
  // next session meets it. Assert the rule itself is still there, or the files
  // stay split and the habit that split them quietly lapses.
  const handbook = fsMod.readFileSync(pathMod.join(up, 'docs', 'handbook.md'), 'utf8');
  ok(/docs\/history\.md/.test(handbook) && /one-line summary/.test(handbook),
     'the handbook still states where a session write-up goes (§0.3)');
}

/* ================= "Compared to:" — the chosen comparison group ================= */
// Tim, 2026-08-17: the user picks who they are ranked against. Three independent
// axes, each defaulting to "like me". The colours, levels and targets all follow.
{
  const me180 = { gender: 'male', bodyWeight: 180, age: 30 };
  const withCompare = (c) => ({ ...me180, compare: c });

  // ---- a bad or missing setting must never throw, and must fall back ----
  for (const junk of [null, undefined, {}, 'nonsense', 42, { sex: 'martian' },
                      { sex: 'all', weight: 'banana' }]) {
    const n = ss.normalizeCompare(junk);
    ok(ss.COMPARE_OPTIONS.sex.some((o) => o.key === n.sex)
       && ss.COMPARE_OPTIONS.weight.some((o) => o.key === n.weight)
       && ss.COMPARE_OPTIONS.age.some((o) => o.key === n.age),
       `a stored comparison of ${JSON.stringify(junk)} degrades to something valid`);
  }
  ok(ss.normalizeCompare({ sex: 'all', weight: 'banana' }).sex === 'all',
     'and a half-valid setting keeps the half that is valid');

  // ---- the default must be exactly what it always was ----
  {
    const before = ss.percentileFor(225, 'Chest', me180);
    const after = ss.percentileFor(225, 'Chest', withCompare(ss.COMPARE_DEFAULT));
    ok(near(before, after, 1e-9), 'the default comparison changes nothing at all');
    // ⚠️ 225 was the median until 2026-09-13 and is now a little above it: the
    // medians moved to Strength Level 2026 so that the ratio table and the
    // ranking share one population. The MEDIAN sitting at the 50th is asserted
    // where the medians are, above; what this line is for is that the default
    // comparison is the one an ordinary male profile gets, so it reads the
    // median off MUSCLE_LIFTS rather than restating a number.
    ok(near(ss.percentileFor(ss.MUSCLE_LIFTS.Chest.median.male, 'Chest', me180), 50, 0.5),
       `and a 180 lb man on the median bench is the 50th percentile (${before.toFixed(1)} at 225)`);
  }

  // ---- sex ----
  {
    const vsMen = ss.percentileFor(225, 'Chest', withCompare({ sex: 'male' }));
    const vsWomen = ss.percentileFor(225, 'Chest', withCompare({ sex: 'female' }));
    const vsAll = ss.percentileFor(225, 'Chest', withCompare({ sex: 'all' }));
    ok(vsWomen > vsMen, `the same bench ranks higher against women (${vsWomen.toFixed(1)} > ${vsMen.toFixed(1)})`);
    ok(vsAll > vsMen && vsAll < vsWomen,
       `and a mixed population lands between the two (${vsAll.toFixed(1)})`);
    ok(near(ss.percentileFor(225, 'Chest', withCompare({ sex: 'own' })), vsMen, 1e-9),
       'like me resolves to the user own sex');
    const her = { gender: 'female', bodyWeight: 140, age: 30 };
    ok(near(ss.percentileFor(100, 'Chest', { ...her, compare: { sex: 'own' } }),
            ss.percentileFor(100, 'Chest', { ...her, compare: { sex: 'female' } }), 1e-9),
       'and resolves to hers for a woman');
  }

  // The mixture is a real mixture, not a fudged single median: its percentile
  // must equal the share-weighted sum of the two populations' percentiles.
  {
    const v = 260;
    const m = ss.percentileFor(v, 'Chest', withCompare({ sex: 'male' }));
    const f = ss.percentileFor(v, 'Chest', withCompare({ sex: 'female' }));
    const all = ss.percentileFor(v, 'Chest', withCompare({ sex: 'all' }));
    ok(near(all, ss.MALE_SHARE * m + (1 - ss.MALE_SHARE) * f, 1e-6),
       'the combined population is the share-weighted mixture of the two, exactly');
  }

  // ---- body weight ----
  {
    const light = { gender: 'male', bodyWeight: 140, age: 30 };
    const ownWeight = ss.percentileFor(225, 'Chest', { ...light, compare: { weight: 'own' } });
    const anyWeight = ss.percentileFor(225, 'Chest', { ...light, compare: { weight: 'any' } });
    ok(ownWeight > anyWeight,
       `a light lifter ranks higher against his own weight class than against everyone (${ownWeight.toFixed(1)} > ${anyWeight.toFixed(1)})`);
    // "Any body weight" is the unscaled reference standard, not a missing value.
    ok(near(ss.percentileFor(225, 'Chest', { ...light, compare: { weight: 'any' } }),
            ss.percentileFor(225, 'Chest', { gender: 'male', bodyWeight: 180, age: 30 }), 1e-9),
       'and "any body weight" is exactly the reference standard, unscaled');
    const heavy = { gender: 'male', bodyWeight: 260, age: 30 };
    ok(ss.percentileFor(225, 'Chest', { ...heavy, compare: { weight: 'any' } })
       > ss.percentileFor(225, 'Chest', { ...heavy, compare: { weight: 'own' } }),
       'and a heavy lifter ranks higher once body weight stops being held against him');
  }

  // ---- age ----
  {
    const older = { gender: 'male', bodyWeight: 180, age: 62 };
    const graded = ss.percentileFor(225, 'Chest', { ...older, compare: { age: 'own' } });
    const ungraded = ss.percentileFor(225, 'Chest', { ...older, compare: { age: 'any' } });
    ok(graded > ungraded,
       `age grading helps a 62-year-old, and turning it off costs him (${graded.toFixed(1)} > ${ungraded.toFixed(1)})`);
    const prime = { gender: 'male', bodyWeight: 180, age: 30 };
    ok(near(ss.percentileFor(225, 'Chest', { ...prime, compare: { age: 'own' } }),
            ss.percentileFor(225, 'Chest', { ...prime, compare: { age: 'any' } }), 1e-9),
       'and it makes no difference at all in the 23–40 prime, where the coefficient is 1');
  }

  // ---- axes are independent ----
  {
    const both = ss.percentileFor(225, 'Chest', withCompare({ sex: 'female', weight: 'any' }));
    ok(Number.isFinite(both) && both > 0 && both < 100,
       'two axes can be changed at once and still produce a real percentile');
  }

/* ---- the population axis: people who lift, or everyone ---- */
// Tim, 2026-08-17, restructuring the first cut into four axes plus two presets.
// This is the one that touches D15 — "everyone" now RE-TIERS rather than being a
// footnote — so it is the one that needs the most holding to account.
{
  const me180 = { gender: 'male', bodyWeight: 180, age: 30 };
  const withCompare = (c) => ({ ...me180, compare: c });

  ok(ss.normalizeCompare({}).pool === 'lifters',
     'the default population is people who lift — the stricter comparison, not the flattering one');

  const vsLifters = ss.percentileFor(225, 'Chest', withCompare({ pool: 'lifters', sex: 'male' }));
  const vsEveryone = ss.percentileFor(225, 'Chest', withCompare({ pool: 'everyone', sex: 'male' }));
  ok(vsEveryone > vsLifters,
     `including people who do not lift raises the placing (${vsEveryone.toFixed(1)} > ${vsLifters.toFixed(1)})`);

  // THE D15 CHECK, stated as a test rather than as a warning in a comment.
  // The old general-population model assumed every non-lifter was weaker than
  // every lifter, which forced anyone who lifts at all above the 68th percentile
  // and squashed seven levels into three. Untrained adults now have their own
  // overlapping distribution, so the levels have to keep SPREADING.
  {
    const everyone = { pool: 'everyone', sex: 'all', weight: 'any', age: 'any' };
    const beginner = ss.weightForPercentile(5, 'Chest', withCompare({ pool: 'lifters', sex: 'male' }));
    const median = ss.weightForPercentile(50, 'Chest', withCompare({ pool: 'lifters', sex: 'male' }));
    const elite = ss.weightForPercentile(95, 'Chest', withCompare({ pool: 'lifters', sex: 'male' }));

    const lvB = ss.levelFor(ss.percentileFor(beginner, 'Chest', withCompare(everyone)));
    const lvM = ss.levelFor(ss.percentileFor(median, 'Chest', withCompare(everyone)));
    const lvE = ss.levelFor(ss.percentileFor(elite, 'Chest', withCompare(everyone)));

    ok(lvB && lvM && lvE, 'all three reference lifters still get a level against everyone');
    ok(lvB.percentile < lvM.percentile && lvM.percentile < lvE.percentile,
       `the levels still separate beginner/median/elite against everyone (${lvB.name} < ${lvM.name} < ${lvE.name})`);
    ok(lvB.key !== 'elite',
       `a beginner lifter does NOT read Elite against the general population (${lvB.name}) — the whole D15 objection`);
    const spread = ss.percentileFor(elite, 'Chest', withCompare(everyone))
      - ss.percentileFor(beginner, 'Chest', withCompare(everyone));
    ok(spread > 25,
       `and the percentile range across lifters stays wide (${spread.toFixed(1)} points, old model gave under 29)`);
  }

  // An untrained population must be WEAKER than a trained one, never stronger.
  ok(ss.weightForPercentile(50, 'Chest', withCompare({ pool: 'everyone', sex: 'male' }))
     < ss.weightForPercentile(50, 'Chest', withCompare({ pool: 'lifters', sex: 'male' })),
     'the median of everyone is below the median of people who lift');

  // The mixture identity holds on this axis too.
  {
    const v = 200;
    const all = ss.percentileFor(v, 'Chest', withCompare({ pool: 'everyone', sex: 'male' }));
    ok(all > 0 && all < 100 && Number.isFinite(all), 'the everyone mixture produces a real percentile');
    ok(all > ss.percentileFor(v, 'Chest', withCompare({ pool: 'lifters', sex: 'male' })),
       'and always sits above the lifters-only reading for the same weight');
  }

  /* ---- presets ---- */
  {
    const likeMe = ss.comparePreset('like-me', me180);
    ok(likeMe.pool === 'lifters' && likeMe.sex === 'male'
       && likeMe.weight === 'own' && likeMe.age === 'own',
       'the "Like me" preset is lifters of my sex, weight and age');
    const her = { gender: 'female', bodyWeight: 140, age: 30 };
    ok(ss.comparePreset('like-me', her).sex === 'female', 'and follows the user’s own sex');

    const everyone = ss.comparePreset('everyone', me180);
    ok(everyone.pool === 'everyone' && everyone.sex === 'all'
       && everyone.weight === 'any' && everyone.age === 'any',
       'the "Everyone" preset opens every axis at once');

    ok(ss.matchesPreset(likeMe, 'like-me', me180), 'a preset recognises itself');
    ok(!ss.matchesPreset(likeMe, 'everyone', me180), 'and does not recognise the other one');
    // The unset default IS "like me", so a new user sees that preset lit up
    // rather than neither of them.
    ok(ss.matchesPreset(ss.COMPARE_DEFAULT, 'like-me', me180),
       'a user who has never opened the sheet is already on "Like me"');
    ok(!ss.matchesPreset({ ...likeMe, weight: 'any' }, 'like-me', me180),
       'and changing one axis takes you off the preset');
  }

  /* ---- "People like me" is gone as a visible option ---- */
  ok(!ss.COMPARE_OPTIONS.sex.some((o) => !o.hidden && o.key === 'own'),
     '"my sex" is not offered as a choice — it is the stored default only');
  ok(ss.COMPARE_OPTIONS.sex.filter((o) => !o.hidden).map((o) => o.key).join() === 'male,female,all',
     'the sex axis offers exactly men, women and both');
  ok(ss.COMPARE_OPTIONS.pool.map((o) => o.key).join() === 'lifters,everyone',
     'and the population axis offers exactly lifters and everyone');

  /* ---- the label must carry the population every time ---- */
  for (const sex of ['male', 'female', 'all']) {
    for (const weight of ['own', 'any']) {
      for (const age of ['own', 'any']) {
        const lifters = ss.comparisonLabel(withCompare({ pool: 'lifters', sex, weight, age }));
        ok(/lifts?\b/i.test(lifters.main),
           `lifters/${sex}/${weight}/${age} says so in words ("${lifters.main}")`);

        const everyone = ss.comparisonLabel(withCompare({ pool: 'everyone', sex, weight, age }));
        ok(!/lifts?\b/i.test(everyone.main),
           `everyone/${sex}/${weight}/${age} must NOT claim a lifting population ("${everyone.main}")`);
        ok(/\ball\b/i.test(everyone.main),
           `and says it is all of them ("${everyone.main}")`);
        ok(everyone.pool === 'everyone', 'and reports which pool it used, for the panel caveat');
      }
    }
  }

  /* ---- the round trip, across every combination of all FOUR axes ---- */
  for (const pool of ['lifters', 'everyone']) {
    for (const sex of ['own', 'male', 'female', 'all']) {
      for (const weight of ['own', 'any']) {
        for (const age of ['own', 'any']) {
          const prof = withCompare({ pool, sex, weight, age });
          let worst = 0;
          let rising = true;
          let prev = 0;
          for (const lv of ss.LEVELS) {
            const w = ss.weightForPercentile(lv.percentile, 'Chest', prof);
            if (!(w > prev)) rising = false;
            prev = w;
            worst = Math.max(worst, Math.abs(ss.percentileFor(w, 'Chest', prof) - lv.percentile));
          }
          ok(worst < 1e-4,
             `${pool}/${sex}/${weight}/${age}: targets round-trip (${worst.toExponential(1)})`);
          ok(rising, `${pool}/${sex}/${weight}/${age}: targets rise with level`);
        }
      }
    }
  }
}


  // ---- the round trip has to hold for EVERY combination ----
  // levelFor() and the targets panel are held together by this: hitting the
  // weight the panel asks for must grant the level. A mixture has no closed-form
  // inverse, so this is the check that its bisection is good enough.
  for (const sex of ['own', 'male', 'female', 'all']) {
    for (const weight of ['own', 'any']) {
      for (const age of ['own', 'any']) {
        const prof = withCompare({ sex, weight, age });
        let worst = 0;
        for (const lv of ss.LEVELS) {
          const w = ss.weightForPercentile(lv.percentile, 'Chest', prof);
          const back = ss.percentileFor(w, 'Chest', prof);
          worst = Math.max(worst, Math.abs(back - lv.percentile));
          const level = ss.levelFor(back);
          ok(Boolean(level) && level.percentile >= lv.percentile - 1e-6,
             `${sex}/${weight}/${age}: hitting the ${lv.name} target actually grants ${lv.name}`);
        }
        ok(worst < 1e-4,
           `${sex}/${weight}/${age}: percentile round-trips to within 1e-4 (${worst.toExponential(1)})`);
      }
    }
  }

  // Targets must still rise with level under every comparison, or the panel
  // would list a harder level as needing less weight.
  for (const sex of ['own', 'male', 'female', 'all']) {
    const prof = withCompare({ sex });
    let rising = true;
    let prev = 0;
    for (const lv of ss.LEVELS) {
      const w = ss.weightForPercentile(lv.percentile, 'Chest', prof);
      if (!(w > prev)) rising = false;
      prev = w;
    }
    ok(rising, `targets increase with every level under sex=${sex}`);
  }

  // ---- the label ----
  // D15's rule survives the new setting: whatever group is chosen, the words on
  // screen say it is people who LIFT. The general-population figure stays a
  // separate, clearly-labelled readout.
  for (const sex of ['own', 'male', 'female', 'all']) {
    for (const weight of ['own', 'any']) {
      for (const age of ['own', 'any']) {
        const label = ss.comparisonLabel(withCompare({ sex, weight, age }));
        ok(/lifts?\b/i.test(label.main),
           `the caption for ${sex}/${weight}/${age} names a population that lifts ("${label.main}")`);
        ok(label.sub.length > 0, `and states the weight and age basis ("${label.sub}")`);
      }
    }
  }
  ok(ss.comparisonLabel(withCompare(ss.COMPARE_DEFAULT)).isDefault,
     'the default comparison knows it is the default');
  ok(!ss.comparisonLabel(withCompare({ sex: 'all' })).isDefault,
     'and a changed one knows it is not');
  ok(/any body weight/i.test(ss.comparisonLabel(withCompare({ weight: 'any' })).sub),
     'ignoring body weight is stated in words, never left implied');
  ok(/any age/i.test(ss.comparisonLabel(withCompare({ age: 'any' })).sub),
     'and so is ignoring age');
}

/* ================= muscle evidence: many exercises, one rating ================= */
// The change this suite exists for: before 2026-08-17 a muscle was ranked by ONE
// named lift, so 11 of 265 exercises could move the body map. A full week of
// training produced a single reading because the work was done with dumbbells
// and machines rather than the exact barbell lift.
{
  const me = await import('../js/muscle-evidence.js');

  // ---- load ----
  ok(me.totalLoad(80, 'per_side') === 160, 'a per-side entry is doubled to total load');
  ok(me.totalLoad(185, 'total') === 185, 'a total entry is left alone');
  ok(me.totalLoad(0, 'total') === null, 'a zero load is not a load');

  // ---- the exercises Tim actually did ----
  // Every one of these was in the library, tagged to the right muscle, and
  // contributed nothing. This is the regression that must never come back.
  const wasIgnored = [
    ['Hammer Curl', 'Biceps'],
    ['Dumbbell Shrug', 'Traps'],
    ['Dumbbell Row', 'Back'],
    ['Seated Calf Raise', 'Calves'],
    ['Machine Shoulder Press', 'Shoulders'],
  ];
  for (const [name, muscle] of wasIgnored) {
    const c = me.contributionsFor(byName(name));
    const hit = c.find((x) => x.muscle === muscle);
    ok(hit && hit.kind === 'direct', `${name} is direct evidence for ${muscle}`);
    ok(hit && hit.ratio > 0 && hit.quality > 0, `${name} converts to the ${muscle} standard`);
  }

  // ---- the 2026-08-26 ratio sweep (0h) ----
  // Every pinned number below was DERIVED from Strength Level's published
  // 180 lb male standards (the derivation is a comment on each entry in
  // muscle-evidence.js). Reverting any entry to its old reasoned value flips
  // its line here — that is the point: these stopped being opinions.
  {
    // ⚠️ TAKES A SEX SINCE 2026-09-13. About a quarter of the table is now a
    // male/female pair; with no sex the entry resolves to the mean of the two,
    // which is what every caller got before the axis existed. The pins below
    // name a sex wherever the entry is a pair, because pinning the mean would
    // pass while both real numbers were wrong.
    const ratioOf = (name, muscle, sex) => {
      const hit = me.contributionsFor(byName(name), sex ? { sex } : undefined)
        .find((x) => x.muscle === muscle && x.kind === 'direct');
      return hit ? hit.ratio : null;
    };
    /* ⚠️ THE 2026-09-13 CORRECTION ROUND MOVED ROUGHLY TWENTY-FIVE OF THESE and
     * gave a quarter of the table a sex. Entries carrying a fourth element are
     * pairs and are pinned on BOTH sides; the rest are single numbers that the
     * published pages agree on within about 10 %.
     *
     * The four that Tim and Autumn actually hit are in here by name: the
     * reverse pec deck (0.56 → 1.07, which was rating a 70 lb machine set
     * Advanced), the face pull's female side (1.04 against a man's 0.75), the
     * machine lateral raise (a doubled stack on a two-dumbbell ratio, 3.7x) and
     * the seated leg curl (carrying the lying curl's number). */
    const pinned = [
      ['Pec Deck', 'Chest', 0.90, 'male'], ['Pec Deck', 'Chest', 0.78, 'female'],
      // 2026-08-27: SL incline dumbbell press 49/66/88/113/139 doubled over
      // bench 127/169/220/277/339 → 0.772-0.820, median 0.800. Was a carried
      // 0.70. ⚠️ The flattest ratio in the table (1.1x across five levels),
      // which is why this is the one entry whose q went UP.
      ['Incline Dumbbell Bench Press', 'Chest', 0.80],
      ['Close-Grip Bench Press', 'Chest', 0.95],
      ['Machine Chest Press', 'Chest', 0.91, 'male'], ['Machine Chest Press', 'Chest', 0.75, 'female'],
      ['Lat Pulldown', 'Back', 0.95, 'male'], ['Lat Pulldown', 'Back', 1.06, 'female'],
      ['Seated Cable Row', 'Back', 0.98, 'male'], ['Seated Cable Row', 'Back', 1.06, 'female'],
      ['Deadlift', 'Back', 1.76, 'male'], ['Deadlift', 'Back', 2.02, 'female'],
      ['Sumo Deadlift', 'Back', 1.97, 'male'], ['Sumo Deadlift', 'Back', 2.17, 'female'],
      ['Rack Pull', 'Back', 2.10, 'male'], ['Rack Pull', 'Back', 2.54, 'female'],
      ['Good Morning', 'Back', 0.96, 'male'], ['Good Morning', 'Back', 1.04, 'female'],
      ['Leg Press', 'Quads', 1.73, 'male'], ['Leg Press', 'Quads', 1.94, 'female'],
      ['Leg Extension', 'Quads', 0.78],
      ['Lying Leg Curl', 'Hamstrings', 0.53],
      // ⚠️ Tim's case: the seated machine was carrying the lying curl's 0.53.
      ['Seated Leg Curl', 'Hamstrings', 0.66, 'male'], ['Seated Leg Curl', 'Hamstrings', 0.71, 'female'],
      ['Hip Thrust', 'Glutes', 0.96, 'male'], ['Hip Thrust', 'Glutes', 1.16, 'female'],
      ['Hip Abduction Machine', 'Glutes', 0.61, 'male'], ['Hip Abduction Machine', 'Glutes', 0.79, 'female'],
      ['Machine Shoulder Press', 'Shoulders', 1.23, 'male'], ['Machine Shoulder Press', 'Shoulders', 0.97, 'female'],
      ['Upright Row', 'Shoulders', 0.94],
      // ⚠️ Autumn's case: one number for both sexes rated her face pull nearly
      // Advanced. The sexes differ by a third on this one movement.
      ['Face Pull', 'Shoulders', 0.75, 'male'], ['Face Pull', 'Shoulders', 1.04, 'female'],
      // ⚠️ Tim's case: the dumbbell rear-delt ratio on a single machine stack.
      ['Reverse Pec Deck', 'Shoulders', 1.07, 'male'], ['Reverse Pec Deck', 'Shoulders', 0.94, 'female'],
      // ⚠️ and the one that needed BOTH halves: FORCE_TOTAL in exercises.js and
      // its own ratio here. Either alone leaves the 3.7x inflation.
      ['Machine Lateral Raise', 'Shoulders', 0.97, 'male'], ['Machine Lateral Raise', 'Shoulders', 0.84, 'female'],
      ['Lateral Raise', 'Shoulders', 0.53],
      ['Hammer Curl', 'Biceps', 1.04],
      // was 0.62 — the family's biggest flatter; paired 2026-09-15
      ['Concentration Curl', 'Biceps', 0.92, 'male'], ['Concentration Curl', 'Biceps', 1.02, 'female'],
      ['Preacher Curl', 'Biceps', 0.96],
      ['Cable Curl', 'Biceps', 1.11],
      ['Machine Curl', 'Biceps', 1.23, 'male'], ['Machine Curl', 'Biceps', 1.09, 'female'],
      ['Triceps Pushdown', 'Triceps', 0.61],
      ['Triceps Kickback', 'Triceps', 0.39, 'male'], ['Triceps Kickback', 'Triceps', 0.43, 'female'],
      ['Overhead Dumbbell Extension', 'Triceps', 0.24, 'male'],
      ['Dumbbell Shrug', 'Traps', 0.70],      // the third counter-direction entry
      ['Machine Shrug', 'Traps', 1.16, 'male'], ['Machine Shrug', 'Traps', 1.33, 'female'],
      ['Seated Calf Raise', 'Calves', 0.66, 'male'], ['Seated Calf Raise', 'Calves', 0.75, 'female'],
      ['Reverse Wrist Curl', 'Forearms', 0.92],
      ['Straight-Arm Pulldown', 'Back', 0.61, 'male'], ['Straight-Arm Pulldown', 'Back', 0.69, 'female'],
      ['Barbell Lunge', 'Quads', 0.62, 'male'], ['Barbell Lunge', 'Quads', 0.68, 'female'],

      /* 🆕 THE 2026-09-15 PASS — the entries the 2026-09-13 round left behind.
       * It corrected the ~25 worst; a sex-aware re-run of the same comparison
       * (male ratio against the male page, female against the female one, which
       * the old check could not do because it read a pair as its mean) found
       * fourteen more where the MALE side was already right to within 1 % and
       * the female side was 8-15 % out. Every one below is a woman being handed
       * a man's conversion, and the estimate DIVIDES by it. */
      ['Front Raise', 'Shoulders', 0.54, 'male'], ['Front Raise', 'Shoulders', 0.60, 'female'],
      ['Rear Delt Fly', 'Shoulders', 0.56, 'male'], ['Rear Delt Fly', 'Shoulders', 0.63, 'female'],
      ['Behind-the-Neck Press', 'Shoulders', 0.97, 'male'], ['Behind-the-Neck Press', 'Shoulders', 1.06, 'female'],
      ['Dumbbell Curl', 'Biceps', 0.94, 'male'], ['Dumbbell Curl', 'Biceps', 1.03, 'female'],
      ['Incline Dumbbell Curl', 'Biceps', 0.85, 'male'], ['Incline Dumbbell Curl', 'Biceps', 0.94, 'female'],
      ['Zottman Curl', 'Biceps', 0.79, 'male'], ['Zottman Curl', 'Biceps', 0.87, 'female'],
      ['Bulgarian Split Squat', 'Quads', 0.50, 'male'], ['Bulgarian Split Squat', 'Quads', 0.56, 'female'],
      ['Trap Bar Shrug', 'Traps', 1.04, 'male'], ['Trap Bar Shrug', 'Traps', 1.20, 'female'],

      /* 🚨 AND ONE SPLIT, WHICH IS THE SAME SHAPE AS THE MACHINE LATERAL RAISE.
       * A Smith machine shrug was being scored on the PLATE-MACHINE shrug page
       * — 18 % male / 21 % female high — because /Machine Shrug/ matches its
       * name. Strength Level publish both; the Smith page gives 0.99 / 1.10.
       * The rule has to sit BEFORE the machine one or the name is caught by the
       * wrong rule again, which is what the ordering block below asserts. */
      ['Smith Machine Shrug', 'Traps', 0.99, 'male'], ['Smith Machine Shrug', 'Traps', 1.10, 'female'],

      /* And four singles the sexes agree on within 3 %, where the number itself
       * was simply low: a safety bar is not a 5 % penalty on a back squat, and
       * a paused squat is not a 10 % one. */
      ['Pause Squat', 'Quads', 0.99],
      ['Safety Bar Squat', 'Quads', 1.05],
      ['Leg Press Calf Raise', 'Calves', 1.47],
      ['Dumbbell Calf Raise', 'Calves', 0.52],
    ];
    for (const [name, muscle, want, sex] of pinned) {
      const got = ratioOf(name, muscle, sex);
      ok(got === want,
         `${name} → ${muscle}${sex ? ` (${sex})` : ''} is the sourced ${want} (${got})`);
    }

    /* 🚨 THE SPLITS ARE ORDERING, AND ORDERING IS WHAT THE REGEX TABLE GETS
     * WRONG. Each of these pairs shares a family with a general rule that would
     * swallow it, and every one of them was a real defect: the machine lateral
     * raise inside /Lateral Raise/, the reverse pec deck inside the dumbbell
     * rear-delt rule, the seated leg curl inside /Leg Curl/, the straight-arm
     * pulldown inside /Pulldown/, the barbell lunge inside /Lunge/, the
     * dumbbell upright row inside /Upright Row/. If a specific rule is ever
     * moved below its family this block fails, which is the only cheap way to
     * catch it — the numbers themselves stay plausible. */
    const splits = [
      ['Machine Lateral Raise', 'Lateral Raise', 'Shoulders'],
      ['Reverse Pec Deck', 'Rear Delt Fly', 'Shoulders'],
      ['Seated Leg Curl', 'Lying Leg Curl', 'Hamstrings'],
      ['Straight-Arm Pulldown', 'Lat Pulldown', 'Back'],
      ['Barbell Lunge', 'Walking Lunge', 'Quads'],
      ['Dumbbell Upright Row', 'Upright Row', 'Shoulders'],
    ];
    for (const [specific, general, muscle] of splits) {
      const a = ratioOf(specific, muscle, 'male');
      const b = ratioOf(general, muscle, 'male');
      ok(a !== null && b !== null && a !== b,
         `${specific} has its own ratio, not ${general}'s (${a} vs ${b})`);
    }

    // Orderings the corrections must not have broken — each pair is a claim
    // about the world, not about the table.
    const lt = (a, am, b, bm, msg) => ok(ratioOf(a, am) < ratioOf(b, bm), msg);
    const qualityOf = (name, muscle) => {
      const hit = me.contributionsFor(byName(name)).find((x) => x.muscle === muscle && x.kind === 'direct');
      return hit ? hit.quality : null;
    };
    lt('Deadlift', 'Back', 'Sumo Deadlift', 'Back',
       'sumo moves more weight than conventional for the same person');
    lt('Sumo Deadlift', 'Back', 'Rack Pull', 'Back',
       'and a part-range rack pull more than either');
    lt('Dumbbell Curl', 'Biceps', 'Hammer Curl', 'Biceps',
       'a neutral grip is stronger than a supinated one — now by measurement');
    lt('Seated Calf Raise', 'Calves', 'Standing Calf Raise', 'Calves',
       'a bent knee takes gastrocnemius out, so the seated load is lower');
    lt('Single-Leg Extension', 'Quads', 'Leg Extension', 'Quads',
       'one leg moves less than two');
    lt('Face Pull', 'Shoulders', 'Overhead Press', 'Shoulders',
       'a face pull is still lighter work than a press');
    // ⚠️ THE RAISE FAMILY IS SOURCED SINCE 2026-08-27 and 0.30 was flattering
    // every raise by about 80 %. SL per-dumbbell figures at a 180 lb male,
    // doubled, over OHP 75/104/140/181/226 — the same technique as the rest of
    // the sweep. A revert of any of these three flips its own line.
    ok(ratioOf('Lateral Raise', 'Shoulders') === 0.53,
       'lateral raise 0.53 — SL 12/22/37/55/76 doubled over OHP, median of five');
    // ⚠️ Both of these grew a female side on 2026-09-15, so they are read AT a
    // sex — without one the resolver returns the mean of the pair and this
    // assertion would be measuring neither published number.
    ok(ratioOf('Front Raise', 'Shoulders', 'male') === 0.54,
       'front raise 0.54 for a man — SL 10/22/38/60/86');
    ok(ratioOf('Rear Delt Fly', 'Shoulders', 'male') === 0.56,
       'rear delt fly 0.56 for a man — SL 8/20/39/64/94');
    // ⚠️ The ordering that has to survive: a raise is still a fraction of a
    // press, which is what stops 40 lb of lateral raise reading as a big press.
    lt('Lateral Raise', 'Shoulders', 'Overhead Press', 'Shoulders',
       'and a raise is still much lighter work than the press it converts to');
    // ⚠️ q does NOT rise on any of them despite the sourcing, because the five
    // per-level ratios sweep 2-4x — there is no population constant to find.
    ok(qualityOf('Rear Delt Fly', 'Shoulders') <= qualityOf('Lateral Raise', 'Shoulders'),
       'the rear delt fly drifts most across the levels, so it is trusted least');
  }

  // Coverage, stated as a number so a regression is loud rather than subtle.
  const weighted = BUILT_IN_EXERCISES.filter((e) => e.fields.includes('weight'));
  const contributing = weighted.filter((e) => me.contributionsFor(e).length);
  ok(contributing.length >= 150,
     `${contributing.length}/${weighted.length} weighted exercises now rate a muscle (was 11)`);

  // ---- ordering of the rules ----
  // First match wins, so a specific name placed after a general one would be
  // shadowed and silently take the wrong ratio.
  const specificity = [
    ['Chest-Supported Dumbbell Row', 'Dumbbell Row'],
    ['Cross-Body Hammer Curl', 'Hammer Curl'],
    ['Dumbbell Preacher Curl', 'Preacher Curl'],
    ['Incline Dumbbell Bench Press', 'Dumbbell Bench Press'],
    ['Single-Leg Press', 'Leg Press'],
  ];
  for (const [specific, general] of specificity) {
    const a = me.contributionsFor(byName(specific)).find((x) => x.kind === 'direct');
    const b = me.contributionsFor(byName(general)).find((x) => x.kind === 'direct');
    ok(a && b && a.ratio !== b.ratio,
       `"${specific}" is not shadowed by "${general}" (${a && a.ratio} vs ${b && b.ratio})`);
  }

  // ---- the key lift always wins, wherever the library files it ----
  const cg = me.contributionsFor(byName('Close-Grip Bench Press'));
  const cgTri = cg.find((x) => x.muscle === 'Triceps');
  ok(cgTri && cgTri.ratio === 1 && cgTri.quality === 1,
     'Close-Grip Bench Press is the triceps standard even though it is filed under Chest');
  const dl = me.contributionsFor(byName('Deadlift'));
  const dlGlutes = dl.find((x) => x.muscle === 'Glutes');
  ok(dlGlutes && dlGlutes.ratio === 1 && dlGlutes.kind === 'direct',
     'Deadlift is the glute standard even though it is filed under Back');

  // ---- fallback ----
  const bench = me.contributionsFor(byName('Barbell Bench Press'));
  ok(bench.find((x) => x.muscle === 'Chest').kind === 'direct', 'bench is direct for chest');
  const benchTri = bench.find((x) => x.muscle === 'Triceps');
  ok(benchTri && benchTri.kind === 'fallback', 'and only a fallback for triceps');
  ok(benchTri.quality < bench.find((x) => x.muscle === 'Chest').quality,
     'a fallback is always worth less than the direct reading it came from');
  // An isolation movement must never stand in for another muscle.
  const fly = me.contributionsFor(byName('Cable Fly'));
  ok(!fly.some((x) => x.kind === 'fallback'),
     'a cable fly says nothing about triceps and is not allowed to pretend otherwise');

  // DIRECTION of the cross-muscle conversion. Standing in for a WEAKER muscle
  // has to produce a SMALLER estimate, not a larger one. Getting this backwards
  // rated a dumbbell row as a 429 lb wrist curl and painted Forearms Elite off a
  // single set, which no test caught because every test only checked that a
  // number existed.
  {
    const rowContribs = me.contributionsFor(byName('Barbell Row'));
    const toBack = rowContribs.find((x) => x.muscle === 'Back');
    const toBiceps = rowContribs.find((x) => x.muscle === 'Biceps');
    ok(toBiceps && toBiceps.ratio > toBack.ratio,
       `a row is a bigger multiple of a curl than of a row (${toBiceps && toBiceps.ratio.toFixed(2)} > ${toBack.ratio})`);
    const raw = 250;
    ok(raw / toBiceps.ratio < raw / toBack.ratio,
       'so the biceps estimate it implies is smaller than the back one, as it must be');
    // Same check the other way: bench standing in for triceps, whose standard is
    // lower, must come out lower.
    const b = me.contributionsFor(byName('Barbell Bench Press'));
    const bChest = b.find((x) => x.muscle === 'Chest');
    const bTri = b.find((x) => x.muscle === 'Triceps');
    ok(300 / bTri.ratio < 300 / bChest.ratio,
       'a 300 lb bench implies a close-grip bench BELOW it, never above');
    // ⚠️ Reads the medians rather than restating them: they moved on 2026-09-13
    // and a hard-coded pair here would have been a second copy to forget.
    const mChest = ss.MUSCLE_LIFTS.Chest.median;
    const mTri = ss.MUSCLE_LIFTS.Triceps.median;
    ok(near(300 / bTri.ratio,
            300 / (((mChest.male / mTri.male) + (mChest.female / mTri.female)) / 2), 1e-9),
       'and lands exactly where the published medians say it should');
  }

  // Bodyweight and assisted work logs added or subtracted load, not the load on
  // the muscle, so with no body weight in hand it cannot be converted at all.
  ok(me.contributionsFor(byName('Pull-Up')).length === 0, 'bodyweight work is not rated');
  // ⚠️ Same correction as canNormalize above: this passes because no body weight
  // was passed, NOT because assisted work is unrankable. It stopped being
  // unrankable on 2026-08-24.
  ok(me.contributionsFor(byName('Assisted Pull-Up')).length === 0,
     'and neither is assisted work, until a weigh-in makes the subtraction possible');
  ok(me.contributionsFor(byName('Assisted Pull-Up'), { bodyWeight: 180 }).length > 0,
     '⚠️ …which it then does — the assist machine rates a muscle off resistance, not off the stack');

  // ---- cross-muscle conversion comes from the published medians ----
  // ⚠️ Reads MUSCLE_LIFTS rather than restating it. The medians changed on
  // 2026-09-13 and a copy of them here would have had to be found and changed
  // too — which is the whole failure this assertion exists to prevent, one
  // level up.
  {
    const c = ss.MUSCLE_LIFTS.Chest.median;
    const t = ss.MUSCLE_LIFTS.Triceps.median;
    ok(near(me.crossMuscleRatio('Chest', 'Triceps'), ((c.male / t.male) + (c.female / t.female)) / 2, 1e-9),
       'the muscle-to-muscle conversion is derived from the medians, not a second hard-coded table');
    // ⚠️ AND IT TAKES A SEX SINCE 2026-09-13. Averaging the two was ~5 % wrong
    // for both of them: a woman's bench-to-squat is 0.64-0.67 where a man's is
    // a flat 0.74.
    ok(near(me.crossMuscleRatio('Chest', 'Triceps', 'male'), c.male / t.male, 1e-9)
       && near(me.crossMuscleRatio('Chest', 'Triceps', 'female'), c.female / t.female, 1e-9),
       'and with a sex it uses that sex\'s medians rather than the mean of the two');
  }

  /* ================= EVERY SET COUNTS — 2026-09-23, Open work 10 =================
   *
   * Tim: "Rate from every set, not just your top one." Each exercise used to
   * speak through ONE seat and only the top three exercises set the number.
   * Walked through the real pipeline (buildObservations, the app's own path, a
   * man at 180 lb), because the per-day collapse and the ratios are part of
   * what is being asserted. Fixture sizes are a real six weeks of training. */
  {
    const { buildObservations: walkObs } = await import('../js/strength-observations.js');
    const exMap = new Map(BUILT_IN_EXERCISES.map((e) => [e.id, e]));
    const NOW = '2026-09-23';
    const day = (n) => new Date(Date.UTC(2026, 8, 23) - n * 86400000).toISOString().slice(0, 10);
    const entry = (name, sets) => ({ exerciseId: byName(name).id, exerciseName: name, sets });
    const rate = (sessions) => me.rateMuscle(walkObs({ sessions, benchmarks: [], exMap,
      bodyWeights: [{ date: '2026-01-01', weight: 180 }], today: NOW, sex: 'male' })
      .byMuscle.get('Chest') || [], 'Chest');

    /* A. 🚨 THE ASK: a 4th and 5th exercise, trained hard for six weeks, move the
     *    rating. On the old code this read identically with or without them —
     *    only the top three seats ever reached the number. */
    {
      const three = [], extra = [];
      for (let w = 0; w < 6; w++) {
        three.push({ date: day(3 + w * 7), entries: [
          entry('Barbell Bench Press', [{ weight: 205, reps: 5 }, { weight: 205, reps: 5 }, { weight: 205, reps: 4 }]),
          entry('Incline Barbell Bench Press', [{ weight: 165, reps: 6 }, { weight: 165, reps: 6 }]),
          entry('Incline Dumbbell Bench Press', [{ weight: 70, reps: 8 }, { weight: 70, reps: 7 }]),
        ] });
        extra.push({ date: day(5 + w * 7), entries: [
          entry('Machine Chest Press', [{ weight: 200, reps: 8 }, { weight: 200, reps: 8 }, { weight: 200, reps: 7 }]),
          entry('Pec Deck', [{ weight: 180, reps: 10 }, { weight: 180, reps: 10 }, { weight: 180, reps: 9 }]),
        ] });
      }
      const r3 = rate(three), r5 = rate([...three, ...extra]);
      ok(r5.estimate > r3.estimate + 1,
         `🚨 a 4th and 5th exercise with many strong sets now move the rating `
         + `(${r3.estimate.toFixed(2)} -> ${r5.estimate.toFixed(2)})`);
      ok(r5.used.length === 3 && r5.pooled.length === 5,
         `the panel still lists the top three, while all five count (${r5.used.length} listed, `
         + `${r5.pooled.length} pooled)`);
      const listed = r5.used.reduce((a, u) => a + u.share, 0);
      ok(listed < 0.999 && listed > 0.5,
         `⚠️ and the listed shares are honest: they sum to less than 100 %, because the rest `
         + `of the weight is the exercises not listed (${(listed * 100).toFixed(1)} %)`);
    }

    /* B. BACK-OFF SETS DO NOT DRAG THE RATING DOWN. Twenty lighter sets after
     *    the top set, every week: the per-day collapse keeps one reading per
     *    exercise-day, so they never reach the pool at all. */
    {
      const top = (d) => ({ date: day(d), entries: [entry('Barbell Bench Press', [{ weight: 225, reps: 5 }])] });
      const topBack = (d) => ({ date: day(d), entries: [entry('Barbell Bench Press', [{ weight: 225, reps: 5 },
        ...Array.from({ length: 20 }, (_, i) => ({ weight: 135 + (i % 4) * 10, reps: 10 - (i % 3) }))])] });
      const alone = rate([top(2), top(9), top(16), top(23)]);
      const backed = rate([topBack(2), topBack(9), topBack(16), topBack(23)]);
      ok(near(backed.estimate, alone.estimate, 1e-9),
         `🚨 twenty back-off sets a day leave the rating exactly where the top sets put it `
         + `(${alone.estimate.toFixed(2)} both)`);
    }

    /* C. LIGHT DAYS DO NOT OUTVOTE A HEAVY ONE. One 225x5 a month ago, then
     *    twenty days of 135x10 since: "not evidence that you got weaker; it is
     *    simply not evidence". Far below the seat, they are not pooled. */
    {
      const heavy = { date: day(30), entries: [entry('Barbell Bench Press', [{ weight: 225, reps: 5 }])] };
      const light = (d) => ({ date: day(d), entries: [entry('Barbell Bench Press', [{ weight: 135, reps: 10 }])] });
      const alone = rate([heavy]);
      const withLight = rate([heavy, ...Array.from({ length: 20 }, (_, i) => light(1 + i))]);
      ok(near(withLight.estimate, alone.estimate, 1e-9) && withLight.used[0].weight === 225,
         `🚨 twenty light days do not pull a heavy set down, and it still leads `
         + `(${alone.estimate.toFixed(2)} -> ${withLight.estimate.toFixed(2)})`);
    }

    /* D. VOLUME IS NOT CERTAINTY. The ratio error is shared by every set of an
     *    exercise, so forty days of one exercise weigh as ONE reading beside a
     *    second exercise, not forty. Without the cap the machine press below
     *    would own ~97 % of the number. */
    {
      const bench = { date: day(10), entries: [entry('Barbell Bench Press', [{ weight: 205, reps: 5 }])] };
      const mc = (d) => ({ date: day(d), entries: [entry('Machine Chest Press', [{ weight: 200, reps: 8 }])] });
      const once = rate([bench, mc(12)]);
      const many = rate([bench, ...Array.from({ length: 40 }, (_, i) => mc(1 + 2 * i))]);
      const shareOf = (r) => r.pooled.find((p) => p.exerciseName === 'Machine Chest Press').share;
      ok(Math.abs(shareOf(many) - shareOf(once)) < 0.1,
         `🚨 forty days of one exercise do not buy it the muscle — its share barely moves `
         + `(${(shareOf(once) * 100).toFixed(1)} % -> ${(shareOf(many) * 100).toFixed(1)} %)`);
    }
  }

  /* ================= the 2026-09-13 rating rules =================
   *
   * Four changes to how one exercise's evidence is chosen, each of which used
   * to be decided by "whichever number is biggest". They are asserted here as
   * properties rather than as figures, because the figures depend on the demo
   * year and the properties are what was actually decided.
   */
  {
    const bench = byName('Barbell Bench Press');
    const day = (n) => new Date(Date.UTC(2026, 8, 3) - n * 86400000).toISOString().slice(0, 10);
    // Built the way strength-observations does, but by hand, so the fixture
    // says exactly what it means. Ratio 1 and quality 1 throughout: this block
    // is about which SET is chosen, and a conversion in the middle would only
    // make the numbers harder to read.
    const mk = (dayAgo, weight, reps, isBenchmark) => {
      const load = weight;
      const raw = e1rm(load, reps);
      return {
        estimate: raw, rawE1rm: raw, quality: 1, kind: 'direct', via: null,
        standInName: null, ratio: 1, reps, weight, loadType: 'total',
        date: day(dayAgo), ageDays: dayAgo, isBenchmark: Boolean(isBenchmark),
        exerciseId: bench.id, exerciseName: bench.name, priorVolume: 0, fatigueFactor: 1,
      };
    };

    /* 1. THE SEAT GOES TO THE MOST CREDIBLE SET, NOT THE BIGGEST. A 12-rep
     *    back-off set extrapolates to a bigger number than a 3-rep benchmark;
     *    it used to take the seat, and that is what told a lifter their tested
     *    215 was above their max. */
    {
      const r = me.rateMuscle([mk(2, 185, 12), mk(2, 215, 3, true)], 'Chest');
      ok(near(r.estimate, e1rm(215, 3), 0.01),
         `🚨 the seat goes to the 3-rep benchmark, not the 12-rep set that extrapolates higher `
         + `(${r.estimate.toFixed(1)} vs ${e1rm(185, 12).toFixed(1)})`);
    }

    /* 2. LOW-REP SETS ARE PREFERRED WHERE THEY EXIST — the curve extrapolates
     *    least from them — but a long set still leads when it is all there is. */
    {
      const withLow = me.rateMuscle([mk(2, 185, 12), mk(3, 205, 5)], 'Chest');
      /* 🔄 2026-09-23 (Open work 10): the SEAT is still the 5-rep set, and that
       * is what this pins now. The NUMBER no longer equals the seat, because the
       * 12-rep day is pooled beside it at its own precision (it sits above the
       * seat, so f_load does not discount it) — it was asserted equal to the
       * seat for as long as one set per exercise was all that counted. The
       * low-rep preference survives as precision: the answer sits nearer the
       * 5-rep reading than the 12-rep one. */
      ok(withLow.used[0].reps === 5 && withLow.used[0].weight === 205,
         'a set at 8 reps or fewer takes the seat over a longer one on the same exercise');
      const lo5 = e1rm(205, 5), hi12 = e1rm(185, 12);
      ok(withLow.estimate > lo5 && withLow.estimate < hi12
         && withLow.estimate - lo5 < hi12 - withLow.estimate,
         `🆕 and the longer day now counts beside it, weighted nearer the 5-rep reading `
         + `(${lo5.toFixed(1)} < ${withLow.estimate.toFixed(1)} < ${hi12.toFixed(1)})`);
      const longOnly = me.rateMuscle([mk(2, 185, 12)], 'Chest');
      ok(near(longOnly.estimate, e1rm(185, 12), 0.01),
         '⚠️ but a preference is not a gate: with nothing shorter, the long set still rates the muscle');
    }

    /* 3. THE WINDOW — the number may now fall. Best-ever meant twenty weeks of
     *    300 x 3 followed by twenty of 250 x 5 still read 300 for ever. */
    {
      const rows = [];
      for (let i = 0; i < 20; i++) rows.push(mk(280 - i * 7, 300, 3));
      for (let i = 0; i < 20; i++) rows.push(mk(140 - i * 7, 250, 5));
      const r = me.rateMuscle(rows, 'Chest');
      ok(near(r.estimate, e1rm(250, 5), 0.01),
         `🚨 the rating reads the recent 250 x 5, not the year-old 300 x 3 — the number can fall `
         + `(${r.estimate.toFixed(1)})`);
      const staleOnly = me.rateMuscle([mk(400, 300, 3)], 'Chest');
      ok(near(staleOnly.estimate, e1rm(300, 3), 0.01),
         '⚠️ and somebody who simply has not trained keeps their record — the window widens rather '
         + 'than emptying, so a long lay-off is not the same as getting weaker');
    }

    /* 4. WALK ORDER CANNOT CHANGE THE ANSWER. Every comparison falls through to
     *    the date and then the id. This read Fair with a year-old leader one way
     *    and High with today's the other, and the store's own sort hid it. */
    {
      const rows = [];
      for (let i = 0; i < 53; i++) rows.push(mk(i * 7, 225, 5));
      const asc = me.rateMuscle([...rows].reverse(), 'Chest');
      const desc = me.rateMuscle(rows, 'Chest');
      ok(near(asc.estimate, desc.estimate, 1e-9) && near(asc.confidence, desc.confidence, 1e-9),
         `🚨 the same history walked in either order gives the identical rating `
         + `(${asc.estimate.toFixed(4)}/${asc.confidence.toFixed(4)} both ways)`);
    }

    /* 5. THE TYPO QUARANTINE, and the two things that keep it honest: it holds
     *    back the one reading that triggered it rather than the whole day, and
     *    it does not fire on a personal best. */
    {
      const clean = [mk(30, 200, 5), mk(23, 205, 5), mk(16, 205, 5), mk(9, 210, 5)];
      ok(me.rateMuscle(clean, 'Chest').quarantined.length === 0,
         'an ordinary progression quarantines nothing');
      const pr = [...clean, mk(2, 245, 5)];
      ok(me.rateMuscle(pr, 'Chest').quarantined.length === 0,
         '⚠️ and neither does a hard personal best — the screen alone would have held this back, '
         + 'which is why a flagged reading must ALSO stand at twice the best other one');
      const typo = [...clean, mk(2, 2050, 5)];
      const rt = me.rateMuscle(typo, 'Chest');
      ok(rt.quarantined.length === 1 && rt.quarantined[0].weight === 2050,
         `🚨 a x10 slip IS held back, by name (${rt.quarantined.map((q) => q.weight).join()})`);
      ok(near(rt.estimate, me.rateMuscle(clean, 'Chest').estimate, 0.01),
         'and the rating reads exactly as it did before the typo was logged');
      const sameDay = [...clean, mk(2, 2050, 5), mk(2, 205, 5)];
      const rs = me.rateMuscle(sameDay, 'Chest');
      ok(rs.quarantined.length === 1 && rs.quarantined[0].weight === 2050,
         '⚠️ and only the offending set — the good sets logged beside it that day still count');
    }

    /* 7. σ PER RATIO ENTRY, AND THE PRECISION-WEIGHTED BLEND (plan §6.4).
     *
     *    🚨 THESE ARE ORDERING ASSERTIONS ON PURPOSE, and the reason is worth
     *    reading before adding a figure to them. The simulator cannot arbitrate
     *    this change: `tools/strength-sim.mjs` draws each exercise's personal
     *    ratio departure as `RATIO_ERROR_AT_Q0 × (1 − q)`, a function of the
     *    very number σ replaces, so scoring a σ-weighted rating against it
     *    would be marking the new scheme with the old scheme's answer key. What
     *    can be asserted is what the construction claims. */
    {
      const { RATIO_DRIFT } = await import('../js/ratio-sigma.js');
      const sig = (o) => me.sigmaFor(o);
      const obs = (name, extra) => ({
        exerciseName: name, quality: 0.5, kind: 'direct', ratio: 0.8, ...extra,
      });
      // The published drift, straight out of the generated table.
      ok(RATIO_DRIFT.get('Machine Curl') < RATIO_DRIFT.get('Reverse Curl'),
         '🚨 a machine curl\'s ratio holds across the strength range where a reverse curl\'s '
         + `doubles — 0.016 against 0.354, measured, not judged`);

      const keyLift = obs('Barbell Bench Press', { ratio: 1, quality: 1 });
      ok(sig(keyLift) <= 0.05 + 1e-9,
         '🚨 THE KEY LIFT CARRIES NO CONVERSION UNCERTAINTY — its ratio is 1.00 by construction, '
         + `so it gets the sourcing floor and nothing else (${sig(keyLift).toFixed(3)})`);
      ok(sig(obs('Machine Curl')) < sig(obs('Reverse Curl')),
         'a flat published ratio is more certain than one that drifts, all else equal');
      ok(sig(obs('Machine Curl')) > RATIO_DRIFT.get('Machine Curl'),
         '⚠️ but a machine is never trusted on drift alone — gearing varies by brand and no '
         + 'published table can see it, which is the doubt `q` was carrying');
      ok(sig(obs('Lat Pulldown', { kind: 'fallback' })) > sig(obs('Lat Pulldown')),
         'and a cross-muscle stand-in is two conversions, so it is less certain than one');
      const unknown = sig(obs('Not A Real Exercise', { quality: 0.25 }));
      ok(unknown > sig(obs('Machine Curl')) && unknown <= 0.5,
         `⚠️ an entry with no published page falls back to the q bridge rather than to a guess `
         + `(${unknown.toFixed(3)})`);

      /* 🚨 AND THE PROPERTY THE WHOLE CHANGE EXISTS FOR: between two readings
       * that disagree, the one whose conversion is better established moves the
       * answer more. Same reps, same day, same everything but the exercise. */
      const day0 = new Date(Date.UTC(2026, 8, 2)).toISOString().slice(0, 10);
      const pair = (nameA, nameB) => me.rateMuscle([
        { estimate: 200, rawE1rm: 200, quality: 0.5, kind: 'direct', ratio: 0.8, reps: 5,
          weight: 160, loadType: 'total', date: day0, ageDays: 1, isBenchmark: false,
          exerciseId: 'a', exerciseName: nameA, priorVolume: 0, fatigueFactor: 1 },
        { estimate: 300, rawE1rm: 300, quality: 0.5, kind: 'direct', ratio: 0.8, reps: 5,
          weight: 240, loadType: 'total', date: day0, ageDays: 1, isBenchmark: false,
          exerciseId: 'b', exerciseName: nameB, priorVolume: 0, fatigueFactor: 1 },
      ], 'Chest');
      const flatIsLow = pair('Machine Curl', 'Reverse Curl');       // 200 is the certain one
      const flatIsHigh = pair('Reverse Curl', 'Machine Curl');      // 300 is the certain one
      ok(flatIsLow.estimate < flatIsHigh.estimate,
         `🚨 the same two numbers land differently depending on WHICH is better established `
         + `(${flatIsLow.estimate.toFixed(1)} vs ${flatIsHigh.estimate.toFixed(1)}) — under the old `
         + `quality-weighted blend these were identical, because both entries are q 0.5`);
    }

    /* 6. THE SCREEN IS MUSCLE-WIDE, AND UNTIL 2026-09-15 THE MODULE'S OWN
     *    COMMENT SAID IT WAS NOT.
     *
     *    `screenDaily()` sorts every (exercise, day) row into ONE running
     *    series, so a lift is flagged against OTHER lifts, in box numbers.
     *    Block 5 above cannot see this: every fixture in it is one exercise,
     *    which is exactly the shape that made the wrong comment survive.
     *
     *    🚨 So the 2.0x rule is the whole safety argument rather than a
     *    refinement of one, and these assertions pin it from both sides. The
     *    ratio is in CONVERTED estimates, where exercises are comparable; the
     *    demo year's worst cross-exercise disagreement is 1.12x, so ordinary
     *    training has about half the headroom it needs to trip this. */
    {
      // Two exercises on one muscle, so `estimate` has to be settable apart
      // from the box number — that gap IS the thing under test.
      const day2 = (n) => new Date(Date.UTC(2026, 8, 3) - n * 86400000).toISOString().slice(0, 10);
      const mkx = (dayAgo, weight, reps, exerciseId, exerciseName, estimate, isBenchmark) => {
        const raw = e1rm(weight, reps);
        return {
          estimate, rawE1rm: raw, quality: 1, kind: 'direct', via: null,
          standInName: null, ratio: estimate / raw, reps, weight, loadType: 'total',
          date: day2(dayAgo), ageDays: dayAgo, isBenchmark: Boolean(isBenchmark),
          exerciseId, exerciseName, priorVolume: 0, fatigueFactor: 1,
        };
      };
      const fliesAt = (estimate) => {
        const rows = [];
        for (let i = 0; i < 10; i++) rows.push(mkx(70 - i * 7, 40, 12, 'fly', 'Dumbbell Fly', estimate));
        return rows;
      };
      const benchTest = mkx(1, 315, 3, 'bench', 'Barbell Bench Press', 343, true);

      const alone = me.rateMuscle([benchTest], 'Chest');
      ok(alone.quarantined.length === 0,
         'a single heavy bench test on its own is never held back — nothing to fail against');

      const crossed = me.rateMuscle([...fliesAt(150), benchTest], 'Chest');
      ok(crossed.quarantined.length === 1 && crossed.quarantined[0].exerciseId === 'bench',
         `🚨 but the SAME set is held back once light flies are logged beside it — the flag comes `
         + `from another exercise's series, which the old comment said could not happen `
         + `(${crossed.quarantined.map((q) => q.exerciseName).join() || 'none'})`);

      /* ⚠️ THE BOUNDARY, from both sides, because a threshold asserted from one
       * side is a threshold nobody has measured. 343/172 = 1.99x and 343/171 =
       * 2.01x, so these two fixtures differ by ONE POUND of converted estimate
       * and must disagree. */
      ok(me.rateMuscle([...fliesAt(172), benchTest], 'Chest').quarantined.length === 0,
         'at 1.99x the reading stands — this is the winsoriser\'s territory and always was');
      ok(me.rateMuscle([...fliesAt(171), benchTest], 'Chest').quarantined.length === 1,
         '⚠️ and at 2.01x it is set aside, one pound of converted estimate later');

      /* 🚨 AND THE COST OF BEING WRONG IS ONE SESSION OF PATIENCE, NOT A LOST
       * LIFT. A second day agreeing releases it — including a day that was
       * itself flagged, because two independent days agreeing IS the
       * corroboration. Without this a lifter who genuinely jumps has both
       * sessions held under by each other for ever. */
      const twice = me.rateMuscle(
        [...fliesAt(150), benchTest, mkx(8, 315, 3, 'bench', 'Barbell Bench Press', 343, true)],
        'Chest');
      ok(twice.quarantined.length === 0,
         '🚨 the same test done twice a week apart is released, and the muscle reads it');
      ok(twice.estimate > crossed.estimate,
         `and the rating moves with it — held back it read ${crossed.estimate.toFixed(0)}, `
         + `released ${twice.estimate.toFixed(0)}`);
    }
  }

  // ---- rep gate and rep weighting ----
  /* 🔄 ~~"a 25-rep set is not evidence of a maximum" / "and neither is 16"~~ —
   * BOTH REVERSED 2026-09-23, and the reversal is the point of the change. The
   * MAP reads up to `MAX_MAP_REPS` (25) because it blends at 1/σ² and can
   * therefore PRICE a long set instead of believing it. Everywhere a single
   * number gets printed the ceiling is still 15. */
  ok(me.repFactor(26) === 0, 'a 26-rep set is still not evidence of a maximum, even on the map');
  ok(me.repFactor(25) > 0, '🔄 but 25 now is — priced, not trusted');
  ok(me.repFactor(16) > 0, 'and so is 16, which used to be the silent cliff Tim walked off');
  ok(me.repFactor(15) > 0, 'and 15 is, which is where the documented cut used to sit');
  /* 🚨 THE STEPS TO 15 ARE UNTOUCHED, ASSERTED RATHER THAN ASSUMED. The whole
   * safety of this change is that nothing already rated moves; a session that
   * "tidies" the ladder into one expression would break that silently. */
  ok(me.repFactor(3) === 1.00 && me.repFactor(6) === 0.95 && me.repFactor(8) === 0.85
     && me.repFactor(10) === 0.70 && me.repFactor(12) === 0.45 && me.repFactor(15) === 0.25,
     'every step at or below 15 reps is exactly what it was before the ceiling moved');
  /* Above 15 the fall-off is DERIVED from the measured table rather than typed —
   * 0.25 x (σ15/σr)², pinned against `repSigma()` itself in the rep-sigma block
   * below, which is where that module is in scope. A hand-typed step here would
   * be the ladder Tim asked about coming back in through the roof. */
  ok(me.repFactor(25) < me.repFactor(15) / 10,
     `a 25-rep set is worth under a tenth of a 15-rep one (${me.repFactor(25).toFixed(4)})`);
  let repMonotone = true;
  for (let r = 2; r <= 25; r++) if (me.repFactor(r) > me.repFactor(r - 1)) repMonotone = false;
  ok(repMonotone, 'the rep factor never rises as reps go up, all the way to the new ceiling');

  // ---- recency ----
  ok(near(me.recencyWeight(0), 1, 1e-9), 'today counts fully');
  ok(near(me.recencyWeight(120), 0.5, 1e-9), 'and halves over 120 days');
  ok(me.freshness(60) < me.recencyWeight(60),
     'freshness decays faster than weight — old evidence still sets the number, it just stops claiming to be current');
  ok(me.freshness(10000) >= 0.12, 'freshness has a floor, so ancient evidence is not literally worthless');

  // ---- rating ----
  const obs = (o) => ({ estimate: 200, quality: 1, kind: 'direct', reps: 5, ageDays: 0,
                        isBenchmark: false, exerciseId: 'x', date: '2026-08-17', ...o });

  ok(me.rateMuscle([]) === null, 'nothing in, nothing out');
  ok(me.rateMuscle([obs({ reps: 30 })]) === null, 'a single 30-rep set produces no rating');

  // ~~Direct evidence decides; a fallback only fills a gap. Tim's call.~~
  // 🔄 2026-09-27, Tim: "Every muscle" — a fallback now joins the blend beside
  // direct work at its own precision. Against a key-lift-grade direct reading
  // (σ 0.05) a q 0.4 stand-in (σ ~0.26) and a 4x number still barely moves it:
  // the winsoriser clips it to median × 1.25 and its weight is a few percent.
  const mixed = me.rateMuscle([
    obs({ estimate: 100, kind: 'direct', exerciseId: 'direct' }),
    obs({ estimate: 400, kind: 'fallback', quality: 0.4, exerciseId: 'fall' }),
  ]);
  ok(mixed.kind === 'direct' && mixed.estimate > 100 && mixed.estimate < 102,
     `a fallback now counts beside direct evidence, but cannot outvote it however big its number (${mixed.estimate.toFixed(2)})`);
  ok(mixed.pooled.length === 2, 'and both readings are in the blend');
  ok(me.rateMuscle([obs({ estimate: 400, kind: 'fallback', quality: 0.4 })]).kind === 'fallback',
     'but it does stand in when there is nothing direct');

  // One value per exercise per day: the best set. Warm-ups and back-offs on the
  // same day must not each count as separate evidence.
  const oneDay = me.rateMuscle([
    obs({ estimate: 100, exerciseId: 'a' }), obs({ estimate: 120, exerciseId: 'a' }),
    obs({ estimate: 90, exerciseId: 'a' }),
  ]);
  ok(oneDay.contributorCount === 1, 'three sets of one exercise on one day are one observation');
  ok(near(oneDay.estimate, 120, 1e-9), 'and it is the best of them');

  /* 🆕 2026-09-23 — THE SMOOTH FADE. Tim: *"Fading smoothly is better."* A 250
   * from 88 days ago is outside the 84-day window; the only other day is a 200
   * from yesterday. It used to vanish outright (200). Two days ago — before
   * yesterday's set — it was the only reading and counted in full, so it now
   * fades from there: 250 × 0.98^(2/7). The same rule as `estimateAt()`: rise
   * readily, fall reluctantly. */
  {
    const faded = me.rateMuscle([
      obs({ estimate: 250, ageDays: 88, date: '2026-05-27', exerciseId: 'f' }),
      obs({ estimate: 200, ageDays: 1, date: '2026-08-22', exerciseId: 'f' }),
    ]);
    ok(near(faded.estimate, 250 * Math.pow(0.98, 2 / 7), 1e-6),
       `🆕 a strong set that left the window fades at 2 %/week instead of dropping out (${faded.estimate.toFixed(1)})`);
    // Back for 110 days now, training every month at 200: the 250 has faded below.
    const later = me.rateMuscle([
      obs({ estimate: 250, ageDays: 200, date: '2026-02-04', exerciseId: 'f' }),
      ...[110, 80, 50, 20].map((a) => obs({ estimate: 200, ageDays: a, date: `d${a}`, exerciseId: 'f' })),
      obs({ estimate: 200, ageDays: 1, date: '2026-08-22', exerciseId: 'f' }),
    ]);
    ok(near(later.estimate, 200, 1e-9),
       `and sixteen weeks after the lighter sets began, they have taken over (${later.estimate.toFixed(1)})`);
  }

  /* ================================================================== *
   * ⚠️ CREDIBILITY, NOT SIZE — the bug the demo account exposed
   *
   * These are the tests that were missing. Every assertion above uses three
   * DIFFERENT exerciseIds with estimates a couple of pounds apart, so neither
   * half of the fault could ever show: not one exercise filling every slot, and
   * not a flattering conversion outvoting a credible one. 1051 assertions ran
   * green over both for two months.
   * ================================================================== */

  // The shoulders case, reduced to its bones. A face pull at the top of the
  // rankable rep range converts to a far bigger overhead press than the press
  // itself measures — and it is worth a sixteenth as much. The press has to win.
  const inversion = me.rateMuscle([
    obs({ estimate: 145, quality: 1.00, reps: 3, exerciseId: 'press', isBenchmark: true }),
    obs({ estimate: 324, quality: 0.25, reps: 15, exerciseId: 'facepull', date: '2026-08-16' }),
    obs({ estimate: 320, quality: 0.25, reps: 15, exerciseId: 'facepull', date: '2026-08-15' }),
    obs({ estimate: 318, quality: 0.25, reps: 15, exerciseId: 'facepull', date: '2026-08-14' }),
  ]);
  ok(inversion.used[0].exerciseId === 'press',
     'the most CREDIBLE observation leads the rating, not the biggest one');
  ok(inversion.estimate < 200,
     `so a 145 lb press is not rated 300 by a face pull (${Math.round(inversion.estimate)} lb)`);
  ok(inversion.estimate > 145,
     'though the raise still counts for something — it is weighted down, not thrown away');

  // The other half: one exercise may not occupy every seat. The whole reason
  // for averaging three is to cancel error in any one ratio, and three readings
  // of the same exercise cancel nothing.
  const crowded = me.rateMuscle([
    obs({ estimate: 300, quality: 0.3, exerciseId: 'iso', date: '2026-08-17' }),
    obs({ estimate: 299, quality: 0.3, exerciseId: 'iso', date: '2026-08-16' }),
    obs({ estimate: 298, quality: 0.3, exerciseId: 'iso', date: '2026-08-15' }),
    obs({ estimate: 200, quality: 1.0, exerciseId: 'key' }),
  ]);
  ok(new Set(crowded.used.map((u) => u.exerciseId)).size === crowded.used.length,
     'no exercise appears twice among the observations that set the rating');
  ok(crowded.used.some((u) => u.exerciseId === 'key'),
     'and an exercise cannot be crowded out by another one logged on more days');
  ok(crowded.exerciseCount === 2, 'the rating says how many different exercises had a say');

  // ⚠️ Repetition is not corroboration, and it used to read as though it were:
  // the agreement term compared an exercise against itself, found perfect
  // agreement, and pushed confidence UP for having no second opinion at all.
  const oneLiftManyDays = me.rateMuscle([
    obs({ estimate: 200, quality: 1, exerciseId: 'a', date: '2026-08-17' }),
    obs({ estimate: 200, quality: 1, exerciseId: 'a', date: '2026-08-16' }),
    obs({ estimate: 200, quality: 1, exerciseId: 'a', date: '2026-08-15' }),
  ]);
  // 🔄 2026-09-27 (E-3b): three DATES, like `oneLiftManyDays`. One date is one
  // session and now reads at most Fair, which is a different claim from the
  // one this pair tests (agreement across exercises), so both sides get three.
  const threeLifts = me.rateMuscle([
    obs({ estimate: 200, quality: 1, exerciseId: 'a', date: '2026-08-15' }),
    obs({ estimate: 200, quality: 1, exerciseId: 'b', date: '2026-08-16' }),
    obs({ estimate: 200, quality: 1, exerciseId: 'c', date: '2026-08-17' }),
  ]);
  ok(threeLifts.confidence > oneLiftManyDays.confidence,
     `three exercises agreeing beats one exercise repeated (${threeLifts.confidence.toFixed(2)} > ${oneLiftManyDays.confidence.toFixed(2)})`);
  ok(oneLiftManyDays.exerciseCount === 1 && oneLiftManyDays.contributorCount === 3,
     'while still reporting three sessions of one exercise as exactly that');

  // Depth means "how much evidence is there", so it has to count the sessions
  // that did not make the top three. Somebody who has squatted forty times
  // knows more about their squat than somebody who squatted once.
  const manyDays = me.rateMuscle(Array.from({ length: 40 }, (_, i) =>
    obs({ estimate: 200, quality: 1, exerciseId: 'a', date: `2026-0${1 + (i % 9)}-0${1 + (i % 9)}` })));
  const oneDayOnly = me.rateMuscle([obs({ estimate: 200, quality: 1, exerciseId: 'a' })]);
  ok(manyDays.confidence > oneDayOnly.confidence,
     `a long history of one lift beats a single session of it (${manyDays.confidence.toFixed(2)} > ${oneDayOnly.confidence.toFixed(2)})`);

  // Confidence responds to the four things it claims to.
  // 🔄 2026-09-27 (E-3b): the three-reading fixtures below sit on three dates,
  // so the one-session cap (at most Fair) does not flatten the terms under test.
  const lonely = me.rateMuscle([obs({ estimate: 200, quality: 0.35, exerciseId: 'a' })]);
  const solid = me.rateMuscle([
    obs({ estimate: 200, quality: 1, exerciseId: 'a', date: '2026-08-15' }),
    obs({ estimate: 202, quality: 1, exerciseId: 'b', date: '2026-08-16' }),
    obs({ estimate: 198, quality: 1, exerciseId: 'c', date: '2026-08-17' }),
  ]);
  ok(solid.confidence > lonely.confidence,
     `agreeing high-quality evidence beats one loose reading (${solid.confidence.toFixed(2)} > ${lonely.confidence.toFixed(2)})`);

  const disagreeing = me.rateMuscle([
    obs({ estimate: 120, quality: 1, exerciseId: 'a', date: '2026-08-15' }),
    obs({ estimate: 260, quality: 1, exerciseId: 'b', date: '2026-08-16' }),
    obs({ estimate: 400, quality: 1, exerciseId: 'c', date: '2026-08-17' }),
  ]);
  ok(disagreeing.confidence < solid.confidence,
     'evidence that contradicts itself is less trustworthy than evidence that agrees');

  const stale = me.rateMuscle([
    obs({ estimate: 200, quality: 1, exerciseId: 'a', ageDays: 400 }),
    obs({ estimate: 202, quality: 1, exerciseId: 'b', ageDays: 400 }),
    obs({ estimate: 198, quality: 1, exerciseId: 'c', ageDays: 400 }),
  ]);
  ok(stale.confidence < solid.confidence, 'and year-old evidence is less trustworthy than fresh');

  const machineish = me.rateMuscle([
    obs({ estimate: 200, quality: 0.35, exerciseId: 'a', date: '2026-08-15' }),
    obs({ estimate: 202, quality: 0.35, exerciseId: 'b', date: '2026-08-16' }),
    obs({ estimate: 198, quality: 0.35, exerciseId: 'c', date: '2026-08-17' }),
  ]);
  ok(machineish.confidence < solid.confidence,
     'and evidence that needed a shaky conversion is less trustworthy than the standard lift');

  for (const r of [lonely, solid, disagreeing, stale, machineish]) {
    ok(r.confidence >= 0 && r.confidence <= 1, 'confidence stays inside 0..1');
  }

  // A benchmark is worth more than the same numbers logged mid-workout.
  ok(me.rateMuscle([obs({ estimate: 200, isBenchmark: true, exerciseId: 'a' })]).confidence
     >= lonely.confidence,
     'a deliberate test is worth at least as much as an ordinary set');

  // ---- tint ----
  ok(me.tintFor(1) === 1, 'full confidence paints the full colour');
  ok(near(me.tintFor(0), me.MIN_TINT, 1e-9), 'and no confidence still paints something');
  ok(me.MIN_TINT > 0.25,
     'the floor is high enough that "unsure" never collapses into "never trained"');
  ok(me.tintFor(0.8) > me.tintFor(0.3), 'tint rises with confidence');

  // ---- bands ----
  ok(me.confidenceBand(0.01).key === 'low' && me.confidenceBand(0.99).key === 'high',
     'confidence bands run low to high');
  ok(me.confidenceBand(NaN).key === 'low', 'a broken confidence reads as low, never as high');
}

/* ================= the whole path, through the store ================= */
{
  const { store: st, muscleStrength } = await import('../js/store.js');
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-08-01');

  const id = (n) => byName(n).id;
  const today = new Date().toISOString().slice(0, 10);

  // Tim's week: not one barbell key lift in it.
  await st.saveSession({
    workoutId: 'wk', workoutName: 'Everything', date: today,
    entries: [
      { exerciseId: id('Hammer Curl'), exerciseName: 'Hammer Curl',
        sets: [{ weight: 40, reps: 8 }] },
      { exerciseId: id('Dumbbell Shrug'), exerciseName: 'Dumbbell Shrug',
        sets: [{ weight: 90, reps: 10 }] },
      { exerciseId: id('Dumbbell Row'), exerciseName: 'Dumbbell Row',
        sets: [{ weight: 100, reps: 8 }] },
      { exerciseId: id('Seated Calf Raise'), exerciseName: 'Seated Calf Raise',
        sets: [{ weight: 200, reps: 10 }] },
      { exerciseId: id('Machine Shoulder Press'), exerciseName: 'Machine Shoulder Press',
        sets: [{ weight: 140, reps: 8 }] },
    ],
  });

  const r = await muscleStrength();
  for (const m of ['Biceps', 'Traps', 'Back', 'Calves', 'Shoulders']) {
    ok(r.muscles.has(m), `${m} rates from a non-standard exercise — the whole point of the change`);
  }
  // Per-side conversion has to survive the whole path, not just the unit test:
  // a 100 lb/side dumbbell row is 200 lb on the body.
  const back = r.muscles.get('Back');
  ok(back.estimate > e1rm(100, 8),
     `a per-side row is rated on its total load, not the number typed (${Math.round(back.estimate)})`);

  // Every rating carries a confidence, and none of them claims certainty off one
  // loose session.
  for (const [muscle, m] of r.muscles) {
    ok(m.confidence > 0 && m.confidence < 1, `${muscle} carries a real confidence`);
    ok(m.tint >= 0.38 && m.tint <= 1, `${muscle} tint is inside the painted range`);
    ok(Boolean(m.band && m.band.name), `${muscle} names its confidence in words`);
  }
  ok(r.muscles.get('Biceps').confidence < 0.72,
     'one hammer-curl set does not produce high confidence in a biceps rating');

  // The standard lift, done properly, must be trusted more than a converted
  // machine number.
  const rateAlone = async (name, weight) => {
    await st.clearAll();
    await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
    await st.logBodyWeight(180, '2026-08-01');
    await st.saveSession({
      workoutId: 'k', workoutName: 'Press', date: today,
      entries: [{ exerciseId: id(name), exerciseName: name, sets: [{ weight, reps: 5 }] }],
    });
    return (await muscleStrength()).muscles.get('Shoulders');
  };
  const direct = await rateAlone('Overhead Press', 135);
  const converted = await rateAlone('Machine Shoulder Press', 148);
  ok(direct.confidence > converted.confidence,
     `the standard lift is trusted more than a machine converted to it (${direct.confidence.toFixed(2)} > ${converted.confidence.toFixed(2)})`);

  // Fallback: bench and nothing else should still say something about triceps,
  // clearly labelled, and it must not be mistaken for direct evidence.
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-08-01');
  await st.saveSession({
    workoutId: 'b1', workoutName: 'Push', date: today,
    entries: [{ exerciseId: id('Barbell Bench Press'), exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 225, reps: 5 }] }],
  });
  const fb = await muscleStrength();
  ok(fb.muscles.get('Chest').basis === 'direct', 'bench rates chest directly');
  ok(fb.muscles.get('Triceps') && fb.muscles.get('Triceps').basis === 'fallback',
     'and stands in for triceps, marked as inferred');
  ok(fb.muscles.get('Triceps').confidence < fb.muscles.get('Chest').confidence,
     'with less confidence than the muscle it actually trained');
  ok(!fb.muscles.has('Quads'), 'and says nothing at all about a muscle it does not touch');
  ok(typeof fb.muscles.get('Triceps').hint === 'string'
     && /direct/i.test(fb.muscles.get('Triceps').hint),
     'the panel is told how to turn that inference into a real rating');

  // Adding a direct triceps exercise must take over from the inference.
  await st.saveSession({
    workoutId: 'b2', workoutName: 'Arms', date: today,
    entries: [{ exerciseId: id('Skull Crusher'), exerciseName: 'Skull Crusher',
                sets: [{ weight: 95, reps: 8 }] }],
  });
  ok((await muscleStrength()).muscles.get('Triceps').basis === 'direct',
     'a direct triceps exercise takes over from the bench inference');

  await st.clearAll();
}

/* ================= the dumbbell row ratio, now sourced ================= *
 *
 * ⚠️ 0.85 until 2026-08-24, and it inflated every dumbbell row by ~15 %. A
 * SMALLER ratio makes the estimate BIGGER, which is the direction that flatters,
 * and it was the second half of the answer to Tim's "are my lats really this
 * weak" — one of his three back lifts was reading too high.
 *
 * Derived from Strength Level at a 180 lb male, dumbbell row published PER
 * DUMBBELL and doubled, over the same five barbell row numbers the pull-up
 * entry already uses: 88/108, 134/149, 194/198, 264/255, 342/315 -> median 0.98.
 */
{
  const me2 = await import('../js/muscle-evidence.js');
  const dbRow = me2.contributionsFor(byName('Dumbbell Row')).find((c) => c.muscle === 'Back');
  ok(dbRow && near(dbRow.ratio, 0.98),
     `⚠️ a dumbbell row converts at 0.98 of a barbell row, from published standards (${dbRow && dbRow.ratio})`);
  // ⚠️ ORDERING, which is what let this entry move on its own. A chest-supported
  // row removes the torso english, so less weight moves and its ratio must stay
  // BELOW the free version. If somebody re-derives that one, this catches a
  // crossover rather than letting the family quietly invert.
  const csRow = me2.contributionsFor(byName('Chest-Supported Dumbbell Row')).find((c) => c.muscle === 'Back');
  ok(csRow && csRow.ratio < dbRow.ratio,
     'and a chest-supported row still sits below it, because bracing costs you weight');
  // The direction of the whole conversion, stated once so it cannot be inverted
  // by accident — this is the mistake that once produced a 429 lb wrist curl.
  ok(me2.contributionsFor(byName('Barbell Row')).find((c) => c.muscle === 'Back').ratio === 1.00,
     'while the key lift itself is 1.00 by definition');

  /* ⚠️ THE REST OF THE PER-SIDE DUMBBELL SWEEP, 2026-08-24. Three more anchors
     derived the same way, all reasoned too LOW, all therefore inflating their
     lifter — the estimate divides by the ratio.

       dumbbell bench press   0.72 -> 0.81   (43,64,89,119,152)x2 / (127,169,220,277,339)
       dumbbell shoulder press 0.88 -> 1.01  (34,50,71,94,120)x2 / (75,104,140,181,226)
       dumbbell curl          0.88 -> 0.94   (19,32,49,71,95)x2 / (49,73,104,140,180)

     ⚠️ 7 %, 12 % and 15 % — NOT a constant offset, which is the finding that
     matters most here: no blanket correction would have fixed this table, and
     every remaining reasoned entry has to be derived on its own. */
  // Takes a sex since 2026-09-13; without one a paired entry resolves to the
  // mean of its two sides, which is what this block wants everywhere except
  // where it names a sex explicitly.
  const ratio = (name, muscle, sex) => {
    const c = me2.contributionsFor(byName(name), sex ? { sex } : undefined)
      .find((x) => x.muscle === muscle);
    return c ? c.ratio : null;
  };
  ok(near(ratio('Dumbbell Bench Press', 'Chest'), 0.81), 'a dumbbell bench converts at 0.81 of a barbell bench');
  ok(near(ratio('Dumbbell Shoulder Press', 'Shoulders'), 1.01),
     '⚠️ and a dumbbell shoulder press ABOVE 1.00 — two dumbbells outweigh the bar most people press');
  // Paired 2026-09-15, so read at a sex rather than at the mean of the two.
  ok(near(ratio('Dumbbell Curl', 'Biceps', 'male'), 0.94),
     'and a man\'s dumbbell curl at 0.94 of his barbell curl');
  ok(near(ratio('Dumbbell Curl', 'Biceps', 'female'), 1.03),
     '⚠️ where a woman\'s is 1.03 — the whole dumbbell biceps family runs ~10 % higher for women');

  /* ⚠️ THE LAST FOUR NAMES ON 0h, DERIVED 2026-08-28. Same technique, same
     population, same 180 lb male. All three that could be derived had been
     CARRIED across a corrected anchor rather than measured:

       decline dumbbell bench  0.86 -> 0.76  (36,57,84,117,153)x2 / bench
       seated dumbbell press   0.98 -> 1.08  (40,56,76,98,122)x2  / OHP
       Arnold press            0.90 -> 0.77  (23,37,54,75,98)x2   / OHP

     Spider curl is closed as NOT DERIVABLE: SL's table is for the barbell
     version and this library's lift is a dumbbell one.

     ⚠️ THE ASSERTION BELOW USED TO SAY THE OPPOSITE, AND THAT IS THE POINT.
     It read "decline still allows MORE than flat — the inversion the anchor
     move would have created", pinning an ORDERING that had been reasoned from
     "a decline moves more load". True of a barbell (Decline Barbell is 1.03
     against a flat 1.00, and that still holds below). False of dumbbells,
     because what caps a heavy decline dumbbell press is getting the bells
     into position. The measurement puts decline below flat at every level but
     elite. A test that encodes an argument rather than a measurement will
     defend the argument — this one did, for four days. */
  // ⚠️ A PAIR SINCE 2026-09-13 — 0.76 male, 0.85 female — so it is pinned per
  // sex. The male side is the number the 2026-08-27 sweep measured and the
  // sentence below is still about that side.
  ok(near(ratio('Decline Dumbbell Bench Press', 'Chest', 'male'), 0.76),
     'decline dumbbell bench is 0.76 for a man, measured — the 0.86 it carried was reasoned');
  ok(near(ratio('Decline Dumbbell Bench Press', 'Chest', 'female'), 0.85),
     'and 0.85 for a woman, which one number for both was never going to say');
  ok(ratio('Decline Dumbbell Bench Press', 'Chest', 'male') < ratio('Dumbbell Bench Press', 'Chest', 'male'),
     '⚠️ and it sits BELOW flat, which is what the source says and what the old assertion denied');
  ok(ratio('Decline Barbell Bench Press', 'Chest') > ratio('Barbell Bench Press', 'Chest'),
     'while the BARBELL decline still sits above its flat press — the mechanism was real, just not transferable');
  ok(ratio('Incline Dumbbell Bench Press', 'Chest') < ratio('Dumbbell Bench Press', 'Chest'),
     'and incline still allows less');

  ok(near(ratio('Seated Dumbbell Shoulder Press', 'Shoulders'), 1.08),
     'a seated dumbbell press is 1.08, measured');
  ok(ratio('Seated Dumbbell Shoulder Press', 'Shoulders') > ratio('Dumbbell Shoulder Press', 'Shoulders'),
     '⚠️ ABOVE standing — a bench takes out the legs and the bracing, so the same bells imply a smaller press');
  ok(near(ratio('Arnold Press', 'Shoulders'), 0.77), 'and an Arnold press is 0.77');
  ok(ratio('Arnold Press', 'Shoulders') < ratio('Dumbbell Shoulder Press', 'Shoulders'),
     'still below a straight dumbbell press, because the rotation costs you weight');

  ok(ratio('Hammer Curl', 'Biceps') > ratio('Dumbbell Curl', 'Biceps'),
     'and a neutral grip still allows more than a supinated one');

  // ⚠️ THE DIRECTION OF THE WHOLE CLASS OF ERROR, pinned once. Every reasoned
  // per-side dumbbell ratio checked so far was too LOW, and too low flatters.
  // If a later session "corrects" one downward, this is the sentence to reread.
  for (const [n, m] of [['Dumbbell Row', 'Back'], ['Dumbbell Bench Press', 'Chest'],
                        ['Dumbbell Shoulder Press', 'Shoulders'], ['Dumbbell Curl', 'Biceps']]) {
    ok(ratio(n, m) >= 0.80,
       `${n} converts at ${ratio(n, m)} — every measured per-side anchor sits far above the guesses they replaced`);
  }
}

/* ================= a custom exercise cannot set a level (2026-08-31) =========
 *
 * Tim's friend could not find a dip machine, made a custom exercise, filed it
 * under Triceps and logged 60 lbs × 10. The app rated her triceps ADVANCED, off
 * a ratio guessed from the equipment dropdown, beside a column of Beginners.
 *
 * Tim: *"expand the library of exercises instead of trying to calculate the
 * input of a custom exercise. Still allow the user to create a custom lift, but
 * don't let it contribute to the score."*
 *
 * 🚨 THE ARITHMETIC IS REPRODUCED HERE rather than described, because the number
 * is the whole argument: 90.9 e1RM ÷ a guessed 0.80 = 113.6 lbs of "close-grip
 * bench press" against a female median of 85.
 */
{
  const me3 = await import('../js/muscle-evidence.js');
  const { makeCustomExercise } = await import('../js/exercises.js');
  const custom = makeCustomExercise({ name: 'Dip Machine', muscle: 'Triceps', equipment: 'Machine' });

  ok(me3.contributionsFor(custom).length === 0,
     '🚨 a custom exercise contributes NOTHING to any muscle rating — the equipment dropdown is '
     + 'not a measurement, and "Machine" cannot tell an assisted dip machine from a plate-loaded one');

  // ⚠️ AND IT CANNOT BE TALKED INTO ONE BY ITS NAME EITHER. The refusal is at
  // the top of buildContributions() precisely so the key-lift branch — which
  // awards ratio 1.00 at quality 1.00, the strongest evidence the app holds —
  // cannot match a custom exercise somebody named after a real lift.
  const impostor = makeCustomExercise({ name: 'Barbell Bench Press', muscle: 'Chest', equipment: 'Barbell' });
  ok(me3.contributionsFor(impostor).length === 0,
     '🚨 not even one NAMED after a key lift — that path is ratio 1.00 at quality 1.00');

  ok(/your own exercise/.test(me3.rankBlockedReason(custom) || ''),
     '⚠️ and the panel SAYS why rather than letting the sets vanish — "nothing recorded" over work '
     + 'somebody did is the fault the blocked list exists to end');
  ok(/volume/.test(me3.rankBlockedReason(custom) || ''),
     'and says what it still counts toward, because it is not being ignored');

  /* 🚨 NO LIBRARY EXERCISE IS SILENT. This is the assertion that found the
   * original six — Larsen Press, Cable Press Around, Kroc Row, Cross-Body Cable
   * Triceps Extension, Wrist Roller and Banded Hip Abduction all matched no
   * ratio rule, contributed nothing, and said nothing about it. Four now have
   * ratios and two have explanations. Any exercise added later either converts
   * or says why not; it can no longer do neither. */
  const { MUSCLE_LIFTS: LIFTS } = await import('../js/strength-standards.js');
  const silent = BUILT_IN_EXERCISES.filter((e) => {
    if (!LIFTS[e.muscle]) return false;                     // Core, Cardio: never rated
    if (me3.contributionsFor(e, { bodyWeight: 180, bodyWeightQuality: 1 }).length) return false;
    return !me3.rankBlockedReason(e, { bodyWeight: 180 });
  }).map((e) => e.name);
  ok(silent.length === 0,
     silent.length
       ? `🚨 these contribute nothing AND explain nothing: ${silent.join(', ')}`
       : 'every rankable library exercise either converts to its key lift or says why it cannot');

  /* ================= …UNLESS THE PERSON SAYS WHAT IT IS (2026-09-06) =========
   *
   * The 2026-08-31 refusal above is not reversed and every assertion in it still
   * holds. What changed is that the user can now NAME the library exercise their
   * own one is closest to, and that named match is evidence where a dropdown
   * guess never was: the app stopped inferring, and started being told.
   *
   * 🚨 THE WHOLE SAFETY ARGUMENT IS ARITHMETIC RATHER THAN A THRESHOLD, and
   * these assertions are what pin it. */
  const { STAND_IN_QUALITY, FALLBACK_MIN_QUALITY } = me3;
  const machinePress = byName('Machine Chest Press');

  const matched = makeCustomExercise({
    name: 'Chest Machine', muscle: 'Triceps', equipment: 'Machine',
    fields: ['weight', 'reps'], standInId: machinePress.id,
  });
  const matchedContribs = me3.contributionsFor(matched);
  const targetContribs = me3.contributionsFor(machinePress);

  ok(matchedContribs.length > 0,
     'a custom exercise with an explicit match DOES convert — the person supplied the one thing the '
     + 'equipment dropdown could never supply');
  ok(matchedContribs[0].muscle === targetContribs[0].muscle && matchedContribs[0].muscle === 'Chest',
     '🚨 AND THE MATCH DECIDES THE MUSCLE, NOT THE DROPDOWN. She filed the dip machine under Triceps; '
     + 'what she matched it to is a chest press, so the evidence lands on Chest. The dropdown was the '
     + 'input that produced the original bug and it no longer decides anything');
  ok(near(matchedContribs[0].quality, targetContribs[0].quality * STAND_IN_QUALITY, 1e-9),
     `the match is worth ${STAND_IN_QUALITY} of what the real exercise is worth `
     + `(${matchedContribs[0].quality.toFixed(3)} vs ${targetContribs[0].quality.toFixed(3)})`);
  ok(matchedContribs[0].quality < targetContribs[0].quality,
     '⚠️ STRICTLY less, at every ratio — so a stand-in can never out-rank the exercise it points at, '
     + 'and no future edit to the ratio table can make it');

  ok(1 * STAND_IN_QUALITY < FALLBACK_MIN_QUALITY,
     `🚨 THE STRUCTURAL ONE: the best possible match — a key lift at quality 1.00 — lands at `
     + `${STAND_IN_QUALITY}, below FALLBACK_MIN_QUALITY (${FALLBACK_MIN_QUALITY}). So even if the `
     + 'explicit fallback filter were deleted tomorrow, a user\'s match could never chain onward '
     + 'into a cross-muscle inference. The guard is arithmetic, not a branch somebody can reorder');

  ok(matchedContribs.every((c) => c.kind === 'direct'),
     'and only DIRECT contributions carry through a match — a match may not become the first hop of '
     + 'a two-muscle chain');

  /* ---- one hop, and it is structural ---- */
  const chained = makeCustomExercise({
    name: 'Chained', muscle: 'Chest', equipment: 'Machine',
    fields: ['weight', 'reps'], standInId: matched.id,
  });
  ok(me3.contributionsFor(chained).length === 0,
     '🚨 a custom exercise matched to ANOTHER CUSTOM EXERCISE converts to nothing — one hop, and to '
     + 'a real library entry only. Three estimates multiplied is the machine for confidently wrong '
     + 'numbers, and this is the door it would come through');
  ok(chained.standInId === null,
     'in fact the id never even stores, because makeCustomExercise resolves it against the library '
     + 'first — a dead reference is worse than an absent one');

  /* ---- the field split, which is the thing that would rot quietly ---- */
  ok(matchedContribs[0].standInName === machinePress.name && !matchedContribs[0].via,
     '⚠️ the match travels in its OWN field. `via` means the muscle a FALLBACK came through, and '
     + 'putting both in it would be a value whose meaning depends on reading `kind` first — correct '
     + 'until somebody reads it without `kind`, which exercise-estimate.js already does');

  /* ---- and the 2026-08-31 incident, replayed through the new path ---- */
  const asMatched = me3.contributionsFor(matched)[0];
  const asGuessed = me3.contributionsFor(machinePress)[0];
  ok(asMatched.quality < 0.2,
     `🚨 HER SET, REPLAYED: 60×10 on a made-up machine now converts at quality `
     + `${asMatched.quality.toFixed(2)} — against the ${asGuessed.quality.toFixed(2)} the real `
     + 'machine carries, and against the ratio-1.00 guess that rated her Advanced. The number is '
     + 'still hers; what changed is how much the app is willing to believe it');

  /* ---- a match to something the library itself cannot convert ----
   *
   * ⚠️ THIS USED TO POINT AT `Machine Dip` AND NO LONGER CAN. Strength Level
   * published a seated dip machine standard, so the 2026-09-13 correction round
   * gave it a real ratio and it stopped being an example of the thing this
   * assertion is about. The subject is now the Pallof press, which is
   * unconvertible for a reason that will not expire: it is an anti-rotation
   * hold, and there is no barbell lift it is a fraction OF.
   *
   * The lesson is worth more than the edit: an assertion illustrated by a
   * specific row will one day be about that row rather than about the rule, and
   * the day the row changes is the day you find out which. */
  const toUnconvertible = makeCustomExercise({
    name: 'My Anti-Rotation Hold', muscle: 'Core', equipment: 'Cable',
    fields: ['weight', 'reps'], standInId: byName('Pallof Press').id,
  });
  ok(me3.contributionsFor(toUnconvertible).length === 0
     // ⚠️ Both apostrophes. The app's copy uses a typographic one and an ASCII
     // regex silently missed it — the assertion failed while the behaviour was
     // right, which is the flattering direction for a test to be wrong in.
     && /can.t be converted|cannot be converted|published/.test(me3.rankBlockedReason(toUnconvertible) || ''),
     '⚠️ matching to an exercise the library ALREADY refuses converts to nothing and says so — '
     + 'a Pallof press has no ratio because there is no lift it is a fraction of, and a user '
     + 'pointing at it does not create one');

  /* ---- and nothing rates without an explicit choice ---- */
  ok(me3.contributionsFor(custom).length === 0
     && /your own exercise/.test(me3.rankBlockedReason(custom) || ''),
     '🛑 THE 2026-08-31 GUARANTEE IS INTACT: a custom exercise with no match chosen still converts '
     + 'to nothing, with the same wording. This is the assertion that stops the feature above from '
     + 'quietly becoming the bug it was built around');
}

/* ================= the library expansion (2026-08-31) =================
 *
 * Tim: *"Could you look into all the potential exercises you might've missed and
 * add them to the library?"* — prompted by the dip machine his friend went
 * looking for and did not find.
 */
{
  const me4 = await import('../js/muscle-evidence.js');
  const { BODY_WEIGHT_FRACTION } = await import('../js/exercises.js');
  const { totalResistance } = await import('../js/e1rm.js');
  const ratioOf = (name, muscle) => {
    const c = me4.contributionsFor(byName(name), { bodyWeight: 180, bodyWeightQuality: 1 })
      .find((x) => x.muscle === muscle);
    return c ? c.ratio : null;
  };

  ok(BUILT_IN_EXERCISES.length >= 315,
     `${BUILT_IN_EXERCISES.length} exercises in the library, up from 275`);

  /* ---- the two dip machines, which are NOT the same thing ---- */
  ok(Boolean(byName('Assisted Dip')) && Boolean(byName('Machine Dip')),
     'both dip machines exist now — the assisted one and the seated stack');
  const dip = byName('Assisted Dip');
  const light = totalResistance(dip, 20, 180);
  const heavy = totalResistance(dip, 100, 180);
  ok(light && heavy && heavy.load < light.load,
     `🚨 MORE ON THE STACK IS A LIGHTER SET on the assisted dip (${light.load} → ${heavy.load} lbs) — `
     + 'the assist flag inverts the sign, which is the whole reason it needed a table entry rather '
     + 'than a library row');
  // ⚠️ The free dip's ratio is a male/female pair since 2026-09-13 (1.35 / 1.66
  // — a woman's dip is a much bigger multiple of her bench), so this asks for
  // the male side rather than the mean.
  ok(near(me4.contributionsFor(byName('Assisted Dip'), { bodyWeight: 180, bodyWeightQuality: 1, sex: 'male' })
    .find((x) => x.muscle === 'Chest').ratio, 1.35),
     'and it converts at the free dip\'s own ratio, because by then the help is already subtracted');
  /* ⚠️ AND THE SEATED MACHINE HAS A STANDARD NOW, WHICH REVERSES THIS
   * ASSERTION. It was written on 2026-08-31 saying the leverage was unpublished
   * and guessing one was the very thing that day removed. Strength Level's
   * seated dip machine page exists (it postdates the note), so on 2026-09-13 it
   * was derived like any other entry — 1.21 of a close-grip bench for a man,
   * 1.23 for a woman. The old sentence is kept above in struck-through form
   * because the REASONING was right and only its subject expired: an
   * unpublished leverage is still a refusal, and five other comments in
   * muscle-evidence.js claiming "no published standard" turned out to be stale
   * the same way. */
  ok(me4.contributionsFor(byName('Machine Dip')).length > 0,
     '⚠️ while the SEATED machine now HAS a ratio — its standard was published after the note '
     + 'saying it never would be, and five other "nothing is published" comments were stale too');

  /* ---- the orderings that would silently invert if a rule moved ---- */
  ok(ratioOf('Seated Leg Press', 'Quads') < ratioOf('Leg Press', 'Quads'),
     '🚨 a horizontal leg press converts BELOW the 45° sled — falling into the sled\'s rule would '
     + 'have over-rated every seated leg press by about 57 %');
  ok(ratioOf('Incline Dumbbell Shrug', 'Traps') < ratioOf('Dumbbell Shrug', 'Traps'),
     'an incline shrug below a standing one — no standing leverage, far less weight');
  ok(near(ratioOf('Machine Fly', 'Chest'), ratioOf('Pec Deck', 'Chest')),
     '⚠️ "Machine Fly" converts as a pec deck (0.90) and not as the generic fly (0.30) — it is the '
     + 'same machine under the other name in use');
  ok(ratioOf('Dumbbell Squeeze Press', 'Chest') < ratioOf('Dumbbell Bench Press', 'Chest'),
     'a squeeze press below a flat press, because the adduction costs load');

  /* ---- the six that used to be silent ---- */
  for (const [n, m] of [['Larsen Press', 'Chest'], ['Cable Press Around', 'Chest'],
                        ['Kroc Row', 'Back'], ['Cross-Body Cable Triceps Extension', 'Triceps']]) {
    ok(ratioOf(n, m) > 0, `${n} converts now (${ratioOf(n, m)}) — it matched no rule at all before`);
  }
  ok(/band/.test(me4.rankBlockedReason(byName('Banded Hip Abduction')) || ''),
     '⚠️ and a BAND says the honest thing — its resistance depends on the stretch, which is not a '
     + 'conversion anybody could publish');

  /* ---- and the assisted family is complete ---- */
  ok(['Assisted Pull-Up', 'Assisted Chin-Up', 'Assisted Dip']
       .every((n) => BODY_WEIGHT_FRACTION[n] && BODY_WEIGHT_FRACTION[n].assist === true),
     'all three assist-machine movements carry the flag on the table entry, never on a name regex');
}

/* ================= within-session fatigue ================= *
 *
 * ⚠️ TIM'S SESSION, 2026-08-24, and the defect it exposed. He did assisted
 * pull-ups, then dumbbell rows, then lat pulldowns, and was too worn out to load
 * the pulldown. The pulldown then LED his Back rating — not because the app
 * rates pulldowns highly (it does not; the row family outranks them) but because
 * `evidenceWeight` multiplies by `repFactor(reps)`, which rewards low reps on
 * the premise that few reps means the weight was near a limit.
 *
 *     Lat Pulldown   quality 0.50 x repFactor(8)  = 0.425   <- led
 *     Dumbbell Row   quality 0.60 x repFactor(10) = 0.420
 *
 * It led by 0.005, entirely because fatigue held him to 8 reps instead of 10.
 * ⚠️ So fatigue did not merely depress the reading, it PROMOTED the depressed
 * reading — and adding it moved his Back rating down 32 % while moving his
 * confidence UP. docs/fatigue-plan.md.
 */
{
  const { store: st, muscleStrength } = await import('../js/store.js');
  const { fatigueFactor, FATIGUE_HALF_SETS, rateMuscle } = await import('../js/muscle-evidence.js');

  /* ---------- the factor itself ---------- */
  ok(fatigueFactor(0) === 1 && fatigueFactor(undefined) === 1 && fatigueFactor(null) === 1,
     'no prior work means no discount, and so does not knowing');
  ok(fatigueFactor(-5) === 1, 'and negative prior volume is refused rather than becoming a BONUS');
  ok(near(fatigueFactor(FATIGUE_HALF_SETS), 0.5),
     `the constant means what it says: ${FATIGUE_HALF_SETS} prior sets halves the credibility`);
  ok(fatigueFactor(1) > fatigueFactor(3) && fatigueFactor(3) > fatigueFactor(9),
     'and it falls monotonically with prior work');
  // ⚠️ THE ONE PROPERTY THAT MAKES A JUDGED CONSTANT ACCEPTABLE HERE. At no
  // value of prior volume may this function return more than 1 — it can only
  // ever withhold credibility, never manufacture it. That asymmetry is the whole
  // argument for shipping a number nobody has measured.
  let everAbove = false;
  for (let v = 0; v <= 200; v += 0.25) if (fatigueFactor(v) > 1) everAbove = true;
  ok(!everAbove, '⚠️ and across 800 values it NEVER exceeds 1 — it can only discount');

  /* ---------- the arity contract ---------- */
  const base = (over) => ({
    estimate: 200, quality: 0.6, kind: 'direct', reps: 8, ageDays: 1,
    isBenchmark: false, exerciseId: 'a', exerciseName: 'A', date: '2026-08-01', ...over,
  });
  const noField = rateMuscle([base({}), base({ exerciseId: 'b', exerciseName: 'B', estimate: 180 })]);
  const explicitOne = rateMuscle([
    base({ fatigueFactor: 1 }),
    base({ exerciseId: 'b', exerciseName: 'B', estimate: 180, fatigueFactor: 1 }),
  ]);
  ok(near(noField.estimate, explicitOne.estimate) && near(noField.confidence, explicitOne.confidence),
     '⚠️ an observation with NO fatigue field rates identically to a fresh one — unwired callers unchanged');

  /* ---------- Tim's session, end to end through the store ---------- */
  await st.clearAll();
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs', compare: 'lifters' });
  await st.logBodyWeight(180, '2026-08-01');
  const eid = (n) => byName(n).id;
  const day = new Date().toISOString().slice(0, 10);
  const ent = (n, w, r, sets = 3) => ({
    exerciseId: eid(n), exerciseName: n,
    sets: Array.from({ length: sets }, () => ({ weight: w, reps: r })),
  });
  const AP = ent('Assisted Pull-Up', 70, 8);
  const DR = ent('Dumbbell Row', 70, 10);
  const LP = ent('Lat Pulldown', 90, 8);

  const rateOrder = async (entries) => {
    for (const s of await st.getSessions()) await st.deleteSession(s.id);
    await st.saveSession({ workoutId: 'bd', workoutName: 'Back day', date: day, entries });
    return (await muscleStrength()).muscles.get('Back');
  };

  const asDone = await rateOrder([AP, DR, LP]);
  ok(asDone.contributors[0].exerciseName !== 'Lat Pulldown',
     '⚠️ the lat pulldown he did third no longer LEADS his Back rating');
  ok(asDone.contributors.find((c) => c.exerciseName === 'Lat Pulldown'),
     'while still counting — it is discounted, not thrown away (dropping it outright measured WORSE)');

  const lp = asDone.contributors.find((c) => c.exerciseName === 'Lat Pulldown');
  const dr = asDone.contributors.find((c) => c.exerciseName === 'Dumbbell Row');
  const ap = asDone.contributors.find((c) => c.exerciseName === 'Assisted Pull-Up');
  ok(ap.priorVolume === 0 && ap.fatigueFactor === 1,
     '⚠️ the FIRST exercise is never discounted — an exercise does not fatigue itself');
  ok(dr.priorVolume === 3 && lp.priorVolume === 6,
     `prior volume counts the sets that came before: row ${dr.priorVolume}, pulldown ${lp.priorVolume}`);
  ok(lp.fatigueFactor < dr.fatigueFactor && dr.fatigueFactor < ap.fatigueFactor,
     'and the discount is GRADED, not a flag — the third lift is discounted harder than the second');

  /* ---------- ⚠️ ORDER NOW MATTERS AT ALL, which it did not before ---------- */
  const reversed = await rateOrder([LP, DR, AP]);
  ok(Math.abs(reversed.estimate - asDone.estimate) > 0.5
     || reversed.contributors[0].exerciseName !== asDone.contributors[0].exerciseName,
     '⚠️ the SAME three exercises in a different order now rate differently — before this they did not');
  ok(reversed.contributors[0].exerciseName === 'Lat Pulldown',
     'and done first, the pulldown leads again — the discount is about order, not about pulldowns');

  /* ---------- ⚠️ CONFIDENCE, AND A RULE THAT HAD TO BE WEAKENED ---------- *
   *
   * The original defect: adding the fatigued third exercise moved Tim's Back
   * estimate 32 % WORSE and his confidence UP, 0.40 -> 0.44, because `depth`
   * counted it like any other reading.
   *
   * ⚠️ "CONFIDENCE MUST NEVER RISE ON A FATIGUED READING" WAS THE FIRST RULE
   * WRITTEN HERE, AND IT IS WRONG. This test asserted it and failed, correctly.
   * A third reading that lands BETWEEN two that disagree genuinely does tighten
   * the picture — his three imply 115, 229 and 136, and the 136 sits in the
   * middle, so the `agreement` term rises on its own account and deserves to.
   * A fatigued reading is weaker evidence, not anti-evidence.
   *
   * So the provable property is the narrower one below, and the end-to-end rise
   * is recorded as the measured fact it is rather than legislated away.
   */
  const tiredObs = (f) => ([
    { estimate: 229, quality: 0.6, kind: 'direct', reps: 10, ageDays: 1, isBenchmark: false,
      exerciseId: 'dr', exerciseName: 'Dumbbell Row', date: day, fatigueFactor: 1 },
    { estimate: 136, quality: 0.5, kind: 'direct', reps: 8, ageDays: 1, isBenchmark: false,
      exerciseId: 'lp', exerciseName: 'Lat Pulldown', date: day, fatigueFactor: f },
  ]);
  const asFresh = rateMuscle(tiredObs(1));
  const asTired = rateMuscle(tiredObs(fatigueFactor(6)));
  ok(asTired.confidence < asFresh.confidence,
     `⚠️ the SAME reading taken tired yields less confidence than taken fresh `
     + `(${asFresh.confidence.toFixed(3)} -> ${asTired.confidence.toFixed(3)})`);
  ok(asTired.used[0].exerciseName === 'Dumbbell Row' && asFresh.used[0].exerciseName === 'Lat Pulldown',
     'and it stops leading, which is the same fact seen from the other side');

  // ⚠️ A SECOND ASSERTION WAS REMOVED HERE ON 2026-08-24, AND THE REASON IS THE
  // POINT. It read "the fatigued third exercise now barely moves confidence at
  // all (rise < 0.02)" and it passed — until the Dumbbell Row ratio was
  // corrected from 0.85 to 0.98 later the same day, when the rise went to
  // +0.059 and it failed.
  //
  // It was never measuring the fatigue term. With better-calibrated inputs his
  // three readings agree MORE, so a third one landing between them tightens the
  // picture MORE, so confidence rises MORE — which is correct behaviour and had
  // nothing to do with fatigue. A magnitude threshold pinned to numbers from a
  // different part of the system is a test that fails when something unrelated
  // gets better. What replaced it is a comparison the feature actually controls.
  ok(asDone.confidence < reversed.confidence,
     `⚠️ the same three exercises give LESS confidence when the leader is the tired one `
     + `(${asDone.confidence.toFixed(2)} as done, ${reversed.confidence.toFixed(2)} pulldown-first)`);

  /* ---------- the hint, which is worth more than the weighting ---------- */
  // 🔄 2026-09-27: the line was shortened to "…Try it earlier once."; same claim.
  ok(/Try it earlier/.test(asDone.hint || '') && /Dumbbell Row/.test(asDone.hint || ''),
     '⚠️ the panel names the lift and says doing it earlier would read better');
  ok(!/tired you were/.test(asDone.hint || ''),
     'and does not claim to know how tired he was, which nobody measured');
  const freshFirst = await rateOrder([ent('Lat Pulldown', 140, 8), AP, DR]);
  ok(!/Try it earlier/.test(freshFirst.hint || ''),
     'and the hint is silent when the leading reading was taken fresh');
  /* 🔄 THE MAGNITUDE MOVED ON 2026-09-15 AND THE REASON IS THE INTERESTING PART.
   *
   * Measured 2026-08-24: doing that pulldown first at a weight he could actually
   * use was worth **~60 lb**, where every re-weighting scheme was worth under 5
   * — "a fatigued set is MISSING information, not corrupted information", and
   * the advice that came out of it was to do the lift fresh once.
   *
   * Under precision weighting it is worth **4.4 lb** (199.8 → 204.2), and that
   * is not the fatigue term weakening. It is the rating no longer resting on the
   * weakest conversion in the session: σ for his three readings is 0.069
   * (dumbbell row), 0.118 (pulldown) and 0.307 (assisted pull-up), so the row —
   * a flat, well-published ratio — now carries 212 of the ~295 total weight
   * where `q` gave it 0.60 of 1.44.
   *
   * 🚨 WHICH IS THE ORIGINAL COMPLAINT, FIXED FROM THE OTHER END. What Tim
   * reported was that adding the fatigued third exercise dragged his Back from
   * 212 to 145. It now reads **199.8** on the same session, because the assisted
   * pull-up — the one entry in this file whose conversion rests on an
   * unstandardised machine linkage — contributes 4 % instead of 20 %. **Order
   * matters less because the answer depends less on the reading order was
   * distorting.**
   *
   * So the assertion keeps the DIRECTION, which is the property the feature
   * controls, and the magnitude is recorded above as the measurement it is. */
  ok(freshFirst.estimate > asDone.estimate,
     `one fresh reading still reads higher than the same one taken tired `
     + `(${Math.round(asDone.estimate)} -> ${Math.round(freshFirst.estimate)})`);

  /* ---------- a benchmark stands alone ---------- */
  for (const s of await st.getSessions()) await st.deleteSession(s.id);
  await st.saveBenchmark({ exerciseId: eid('Barbell Row'), exerciseName: 'Barbell Row',
    date: day, values: { weight: 225, reps: 5 } });
  const bm = (await muscleStrength()).muscles.get('Back');
  ok(bm.contributors[0].fatigueFactor === 1 && bm.contributors[0].priorVolume === 0,
     '⚠️ a benchmark is never fatigued — it is its own session, with nothing in front of it');

  await st.clearAll();
}

/* ================= current bests: numbers without a trend ================= */
// Tim, 2026-08-17: the chart modes need two days before they draw anything, so a
// new user who had logged a whole workout was told "Nothing to chart yet" while
// the app sat on every number they had entered.
{
  const { store: st, currentBests } = await import('../js/store.js');
  await st.clearAll();
  const id = (n) => byName(n).id;
  const today = new Date().toISOString().slice(0, 10);

  ok((await currentBests()).length === 0, 'nothing recorded, nothing listed');

  await st.saveSession({
    workoutId: 'cb', workoutName: 'Full body', date: today,
    entries: [
      { exerciseId: id('Barbell Bench Press'), exerciseName: 'Barbell Bench Press',
        sets: [{ weight: 185, reps: 8 }, { weight: 205, reps: 5 }, { weight: 135, reps: 12 }] },
      { exerciseId: id('Dumbbell Row'), exerciseName: 'Dumbbell Row',
        sets: [{ weight: 90, reps: 10 }] },
      { exerciseId: id('Plank'), exerciseName: 'Plank', sets: [{ time: 90 }, { time: 120 }] },
    ],
  });

  let rows = await currentBests();
  ok(rows.length === 3, `one row per exercise from a single workout (${rows.length})`);

  const benchRow = rows.find((r) => r.name === 'Barbell Bench Press');
  // Ranked by estimated max, not by raw weight and not by the last set entered:
  // 205x5 genuinely beats 185x8, and 135x12 beats neither.
  ok(benchRow.best.weight === 205 && benchRow.best.reps === 5,
     `the best set wins on estimated max (${benchRow.best.weight}x${benchRow.best.reps})`);
  ok(benchRow.e1rm > 205, 'and the estimate is above the weight actually lifted');
  ok(benchRow.days === 0 && benchRow.sessions === 1, 'recorded today, one day counted');

  // A per-side lift keeps the number the user typed. Doubling belongs to the
  // ranking model, not to a screen that is showing them what they logged.
  const rowRow = rows.find((r) => r.name === 'Dumbbell Row');
  ok(rowRow.best.weight === 90 && rowRow.loadType === 'per_side',
     'a per-side lift reports the entered weight and says it is per side');

  // A time-based exercise has no estimated max and must not invent one, and its
  // BEST is its longest hold (🔄 2026-09-27, EB-5: it used to be the fastest,
  // so a 30 s plank beat a 120 s one).
  const plank = rows.find((r) => r.name === 'Plank');
  ok(plank.e1rm === null, 'a plank has no estimated one-rep max');
  ok(plank.best.time === 120, `and its best is the longest hold (${plank.best.time})`);

  // A benchmark on a later day should take over and be labelled.
  await st.saveBenchmark({ date: today, exerciseId: id('Barbell Bench Press'),
    exerciseName: 'Barbell Bench Press', values: { weight: 245, reps: 1 } });
  rows = await currentBests();
  const bench2 = rows.find((r) => r.name === 'Barbell Bench Press');
  ok(bench2.best.weight === 245 && bench2.best.source === 'benchmark',
     'a stronger benchmark takes over and says so');

  // Older work still appears, and is ordered behind more recent work.
  await st.saveSession({
    workoutId: 'cb2', workoutName: 'Old', date: '2026-01-05',
    entries: [{ exerciseId: id('Back Squat'), exerciseName: 'Back Squat',
                sets: [{ weight: 315, reps: 3 }] }],
  });
  rows = await currentBests();
  ok(rows[rows.length - 1].name === 'Back Squat', 'the oldest lift sorts last');
  ok(rows[rows.length - 1].days > 100, 'and reports how long ago it was');

  // Zero and blank sets must not create a row out of nothing.
  await st.saveSession({
    workoutId: 'cb3', workoutName: 'Empty', date: today,
    entries: [{ exerciseId: id('Overhead Press'), exerciseName: 'Overhead Press',
                sets: [{ weight: 0, reps: 0 }] }],
  });
  ok(!(await currentBests()).some((r) => r.name === 'Overhead Press'),
     'an empty set does not produce a row');

  await st.clearAll();
}


/* ================= workout systems ================= */
// A SYSTEM is a programme — a named group of workouts (Tim, 2026-08-17).
{
  const { store: st, clearReadCache } = await import('../js/store.js');
  const id = (n) => byName(n).id;

  /* ---- migration: workouts saved before systems existed ---- */
  await st.clearAll();
  // Written straight past the store, exactly as an older build left them: no
  // systemId at all, and one still in the ancient exerciseIds shape.
  localStorage.setItem('ftrack:v1:workouts', JSON.stringify([
    { id: 'w1', name: 'Push', exercises: [{ exerciseId: id('Barbell Bench Press'), sets: 4 }], createdAt: '2026-01-01' },
    { id: 'w2', name: 'Legs', exerciseIds: [id('Back Squat')], createdAt: '2026-01-02' },
  ]));
  // ⚠️ THE READ CACHE'S ONE CONTRACT: the store is the only writer. This test
  // deliberately breaks that to imitate rows an older build left on disk, so it
  // has to say so — otherwise it is asserting against a cached copy taken
  // before the line above ran. A real app never needs this: rows that predate
  // the store are read on a cold start, when the cache is empty. A second TAB
  // is the one case that can go briefly stale, and the background revalidation
  // catches it within 30 seconds.
  clearReadCache();

  let systems = await st.getSystems();
  ok(systems.length === 1, `orphaned workouts are adopted into one system (${systems.length})`);
  ok(systems[0].name === 'My Workouts', `and it is named for what it holds ("${systems[0].name}")`);
  let ws = await st.getWorkouts();
  ok(ws.length === 2 && ws.every((w) => w.systemId === systems[0].id),
     'every pre-existing workout ends up in it — nothing is lost or hidden');
  ok(ws.find((w) => w.name === 'Legs').exercises.length === 1,
     'and the older exerciseIds shape still upgrades on the way through');

  // Idempotent: running it again must not create a second system.
  await st.getSystems();
  await st.getSystems();
  ok((await st.getSystems()).length === 1, 'migrating twice does not create a second system');

  /* ---- an orphan is never filed into a copied programme (2026-09-23) ----
   * `ensureSystems()` adopted orphans into `systemsRows[0]`, which can be a preset copied
   * from Explore: a legacy workout would then show up inside somebody else's programme. */
  await st.clearAll();
  localStorage.setItem('ftrack:v1:systems', JSON.stringify([
    { id: 'sysP', name: 'Nippard Fundamentals', presetId: 'nippard', notes: '', createdAt: '2026-01-01' },
  ]));
  localStorage.setItem('ftrack:v1:workouts', JSON.stringify([
    { id: 'w9', name: 'Old Push', exercises: [{ exerciseId: id('Barbell Bench Press'), sets: 3 }], createdAt: '2026-01-01' },
  ]));
  clearReadCache();
  systems = await st.getSystems();
  const oldPush = (await st.getWorkouts()).find((w) => w.id === 'w9');
  ok(oldPush && oldPush.systemId !== 'sysP',
     '🚨 an orphaned workout is not filed into a programme copied from Explore');
  ok(systems.length === 2 && systems.some((s) => !s.presetId && s.id === oldPush?.systemId),
     `it gets a system of its own instead (${systems.map((s) => s.name).join(', ')})`);

  /* ---- the race that shipped ---- */
  // Read-modify-write across two collections is not atomic. Two callers running
  // the migration at once each saw "no systems", each created one, and the
  // second write clobbered the first — leaving the list pointing at a row that
  // no longer existed. It presented as an empty system list that said "Not
  // found" when tapped. WorkoutsView asking for both in one Promise.all is
  // exactly this case.
  await st.clearAll();
  localStorage.setItem('ftrack:v1:workouts', JSON.stringify([
    { id: 'r1', name: 'Push', exercises: [{ exerciseId: id('Barbell Bench Press'), sets: 3 }] },
  ]));
  clearReadCache();   // seeded past the store — see the note above
  const [raceSystems, raceWorkouts] = await Promise.all([st.getSystems(), st.getWorkouts()]);
  ok(raceSystems.length === 1,
     `concurrent callers produce exactly one system (${raceSystems.length})`);
  ok(raceWorkouts.every((w) => raceSystems.some((s) => s.id === w.systemId)),
     'and every workout points at a system that actually exists');
  // Four at once, for good measure.
  await st.clearAll();
  localStorage.setItem('ftrack:v1:workouts', JSON.stringify([
    { id: 'r2', name: 'Pull', exercises: [{ exerciseId: id('Barbell Row'), sets: 3 }] },
  ]));
  clearReadCache();   // seeded past the store — see the note above
  await Promise.all([st.getSystems(), st.getWorkouts(), st.getSystems(), st.getWorkouts()]);
  ok((await st.getSystems()).length === 1, 'four concurrent callers still produce one system');

  /* ---- create, rename, filter ---- */
  await st.clearAll();
  const ppl = await st.saveSystem({ name: 'Push Pull Legs', notes: '6 days' });
  const ul = await st.saveSystem({ name: 'Upper / Lower' });
  ok(ppl.id && ul.id && ppl.id !== ul.id, 'systems get their own ids');
  ok((await st.getSystems()).length === 2, 'and both are listed');

  await st.saveWorkout({ name: 'Push', systemId: ppl.id, exercises: [{ exerciseId: id('Barbell Bench Press'), sets: 3 }] });
  await st.saveWorkout({ name: 'Pull', systemId: ppl.id, exercises: [{ exerciseId: id('Barbell Row'), sets: 3 }] });
  await st.saveWorkout({ name: 'Upper', systemId: ul.id, exercises: [{ exerciseId: id('Overhead Press'), sets: 3 }] });

  ok((await st.getWorkouts(ppl.id)).length === 2, 'workouts filter by system');
  ok((await st.getWorkouts(ul.id)).length === 1, 'and each system sees only its own');
  ok((await st.getWorkouts()).length === 3, 'asking for all of them still returns all of them');
  // A workout created inside a system must not be adopted away by the migration.
  ok((await st.getWorkouts()).every((w) => w.systemId),
     'a workout saved with a system keeps it');

  const renamed = await st.saveSystem({ ...ppl, name: 'PPL' });
  ok(renamed.id === ppl.id, 'renaming keeps the id');
  ok((await st.getSystem(ppl.id)).name === 'PPL', 'and the new name sticks');
  ok((await st.getWorkouts(ppl.id)).length === 2, 'and its workouts are still in it');

  /* ---- names ---- */
  const blank = await st.saveSystem({ name: '   ' });
  ok((await st.getSystem(blank.id)).name === 'Untitled program',
     'a blank name falls back rather than rendering as an empty row');

  /* ---- deleting a system takes its workouts, but never history ---- */
  await st.saveSession({
    workoutId: 'gone', workoutName: 'Push', date: '2026-08-10',
    entries: [{ exerciseId: id('Barbell Bench Press'), exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 185, reps: 5 }] }],
  });
  const sessionsBefore = (await st.getSessions()).length;

  await st.deleteSystem(ppl.id);
  ok(!(await st.getSystem(ppl.id)), 'the system is gone');
  ok((await st.getWorkouts()).every((w) => w.systemId !== ppl.id),
     'its workouts go with it — they belong to it and have nowhere else to live');
  ok((await st.getWorkouts(ul.id)).length === 1, 'and another system is untouched');
  ok((await st.getSessions()).length === sessionsBefore,
     'recorded history is NOT touched — it is a record of what happened, not a plan');

  await st.clearAll();
}


/* ================= a system's weekly plan (2026-09-16) ================= */
/* Tim asked for optional scheduling on a system: seven weekday slots, or N
   repeating cycle days, each holding one of that system's workouts or Rest.
   🛑 DISPLAY ONLY — he was asked directly whether it should decide what the app
   suggests next and said no, so nothing here may end up wired into
   js/next-workout.js. */
{
  const { store: st } = await import('../js/store.js');
  const {
    WEEK, CYCLE, REST, MIN_CYCLE_DAYS, MAX_CYCLE_DAYS,
    newSchedule, normalizeSchedule, resizeSchedule, pruneSchedule, slotLabel,
  } = await import('../js/schedule.js');
  const id = (n) => byName(n).id;

  /* ---- the shape, on its own ---- */
  ok(newSchedule(WEEK).slots.length === 7 && newSchedule(WEEK).slots.every((s) => s === null),
     'a new weekly plan is seven slots and every one of them is unset');
  ok(newSchedule(CYCLE, 4).slots.length === 4, 'a new cycle is as long as it was asked to be');
  ok(newSchedule(CYCLE, 99).slots.length === MAX_CYCLE_DAYS
     && newSchedule(CYCLE, 1).slots.length === MIN_CYCLE_DAYS,
     `a cycle is clamped to ${MIN_CYCLE_DAYS}–${MAX_CYCLE_DAYS} days — ${MAX_CYCLE_DAYS} is the top`);
  ok(slotLabel(WEEK, 0) === 'Mon' && slotLabel(WEEK, 0, true) === 'Monday'
     && slotLabel(WEEK, 6) === 'Sun',
     '⚠️ the week runs Monday to Sunday, and it is NOT locale-derived — a plan whose first column moved '
     + 'because of a browser setting would disagree with the one its author typed');
  ok(slotLabel(CYCLE, 0) === 'Day 1' && slotLabel(CYCLE, 13) === 'Day 14',
     'and a cycle counts from Day 1, because day one of a rotation is not any particular weekday');

  /* ---- ABSENT means no plan, and that is what keeps it optional ---- */
  ok(normalizeSchedule(undefined) === null && normalizeSchedule(null) === null,
     '⚠️ no plan normalises to null rather than to a blank week — "a system without a schedule is '
     + 'completely unchanged" is the whole of the optional, and an empty seven boxes is a prompt');
  ok(normalizeSchedule({ kind: 'fortnight', slots: [] }) === null,
     'a plan of some third kind is not a plan');
  ok(normalizeSchedule({ kind: WEEK, slots: ['a', 'b'] }).slots.length === 7,
     'a weekly plan is seven slots however many were stored');
  ok(normalizeSchedule({ kind: WEEK, slots: [1, {}, true, '', '  ', 'w-real'] }).slots
       .filter((s) => s !== null).join() === 'w-real',
     'and anything in a slot that is not a workout id or Rest normalises to nothing');

  /* ---- growing and shrinking a cycle ---- */
  ok(resizeSchedule({ kind: CYCLE, slots: ['a', 'b'] }, 4).slots.join() === 'a,b,,',
     'growing a cycle pads with unset days rather than repeating what is there');
  ok(resizeSchedule({ kind: CYCLE, slots: ['a', 'b', 'c', 'd'] }, 2).slots.join() === 'a,b',
     '⚠️ and shrinking DISCARDS the tail rather than hiding it — a plan that remembers days its own '
     + 'boxes do not show is a plan that disagrees with itself');

  /* ---- it survives a round trip through the store ---- */
  await st.clearAll();
  const sys = await st.saveSystem({ name: 'PPL' });
  const push = await st.saveWorkout({ name: 'Push', systemId: sys.id, exercises: [{ exerciseId: id('Barbell Bench Press'), sets: 3 }] });
  const pull = await st.saveWorkout({ name: 'Pull', systemId: sys.id, exercises: [{ exerciseId: id('Barbell Row'), sets: 3 }] });
  const legs = await st.saveWorkout({ name: 'Legs', systemId: sys.id, exercises: [{ exerciseId: id('Back Squat'), sets: 3 }] });

  await st.saveSystem({ ...sys, schedule: { kind: CYCLE, slots: [push.id, pull.id, legs.id, REST] } });
  ok((await st.getSystem(sys.id)).schedule.slots.join() === [push.id, pull.id, legs.id, REST].join(),
     '🚨 a saved plan comes back off the row — normalizeSystem() SPREADS the system, unlike '
     + 'normalizeWorkout()’s field-by-field rebuild of an exercise, so a new field is not lost on read');
  ok(JSON.parse(localStorage.getItem('ftrack:v1:systems'))
       .find((r) => r.id === sys.id).schedule.slots[3] === REST,
     'and it is really on disk, not only in the object the store handed back');

  await st.saveSystem({ ...sys, schedule: { kind: 'moon-phase', slots: ['x'] } });
  ok(!('schedule' in (await st.getSystem(sys.id))),
     '⚠️ but a malformed plan is DROPPED on read rather than handed to a view — the spread would '
     + 'carry any junk on the row straight to the screen, which is why the field is named in '
     + 'normalizeSystem() at all');

  /* ---- a slot is a foreign key, and deleting a workout repairs it ---- */
  await st.saveSystem({ ...sys, schedule: { kind: WEEK,
    slots: [push.id, pull.id, legs.id, REST, push.id, null, REST] } });
  await st.deleteWorkout(pull.id);
  const after = await st.getSystem(sys.id);
  ok(after.schedule.slots[1] === null,
     '🚨 deleting a workout EMPTIES the day that named it — the dropOrphanGroups() lesson one '
     + 'collection up: a foreign key is only valid while the rest of that set still exists');
  ok(after.schedule.slots[1] !== REST,
     '🛑 and does NOT turn it into a rest day. The user planned something and it is gone, which is not '
     + 'them choosing to rest — inventing a rest day on somebody’s behalf is Rule 6 in one word');
  ok(after.schedule.slots[0] === push.id && after.schedule.slots[3] === REST
     && after.schedule.slots[4] === push.id,
     'and every other day, Rest days included, is left exactly as it was');
  ok(JSON.parse(localStorage.getItem('ftrack:v1:systems'))
       .find((r) => r.id === sys.id).schedule.slots[1] === null,
     '⚠️ the repair is WRITTEN, not applied on read — a backup taken afterwards would otherwise carry '
     + 'the dangling id');
  ok(pruneSchedule({ kind: WEEK, slots: [push.id, REST, null] }, new Set([push.id])).dropped === 0,
     'and a plan with nothing dead in it reports nothing dropped, so the ordinary delete writes '
     + 'the systems collection not at all');

  /* ---- deleting the system needs no repair: D22 takes the plan with it ---- */
  await st.deleteSystem(sys.id);
  ok(!(await st.getSystem(sys.id)),
     'deleting a system takes its plan down with the row that holds it (D22 — no other system’s plan '
     + 'could have named a workout that lived in this one)');

  /* ---- a system copied from Explore simply has none ---- */
  const { presetById } = await import('../js/preset-systems.js');
  const { system: copied } = await st.addPresetSystem(presetById('preset-ppl'));
  ok(!('schedule' in copied),
     '⚠️ a ready-made system carries NO plan rather than a broken one — presets do not describe days '
     + 'of the week, and inventing one would be the app writing somebody’s programme for them');

  await st.clearAll();
}

/* ================= a planned set as a percentage of a max ================= */
/* 2026-09-18, Tim: "you say how much the suggested weight should be relative to
 * that user's max for each set, and then when that user starts a workout that
 * suggested weight is automatically put into the weight."
 *
 * The runner half is in render.test.mjs; this is the arithmetic and the round
 * trip through the store. */
{
  const { store: st } = await import('../js/store.js');
  const {
    TARGET_STEP, MIN_TARGET, MAX_TARGET, isTarget, clampTarget,
    normalizeTargets, targetsApply, weightForTarget, summariseTargets,
  } = await import('../js/set-targets.js');
  const id = (n) => byName(n).id;

  /* ---- the bounds, and the one that is a refusal ---- */
  ok(TARGET_STEP === 5 && MIN_TARGET === 30 && MAX_TARGET === 100,
     'targets move in 5 % steps between 30 and 100');
  ok(!isTarget(105) && clampTarget(105) === 100,
     '🛑 105 % IS REFUSED AND CLAMPED, and it is a decision rather than an oversight — real '
     + 'programmes do prescribe above a max, and the max here is an ESTIMATE no human has ever '
     + 'checked against an attempt (Open work 19). Prescribing 105 % of a number that may already '
     + 'be 10 % high is the one thing on this screen that could hurt somebody');
  ok(clampTarget(72) === 70 && clampTarget(73) === 75 && clampTarget(1) === 30,
     'and anything else snaps to the nearest 5 % and into range');
  ok(clampTarget('abc') === null && clampTarget(undefined) === null,
     'a value that is not a number is null, never a default — a set quietly given a made-up '
     + 'percentage is the app inventing a weight');

  /* ---- reconciliation against the planned set count ---- */
  ok(normalizeTargets(null, 3) === null && normalizeTargets([], 3) === null,
     'no prescription is null, which is what every workout in the app has today');
  ok(normalizeTargets([70, 75, 80], 0) === null,
     'and an exercise with no sets cannot carry one');
  ok(normalizeTargets([70, 75, 80], 5).join() === '70,75,80,80,80',
     '⚠️ PADDING REPEATS THE LAST VALUE — a ramp’s last rung is the working weight, and somebody '
     + 'adding a fourth set to 70/75/80 means another set at 80. Padding with a default would '
     + 'prescribe a weight nobody chose');
  ok(normalizeTargets([70, 75, 80], 2).join() === '70,75',
     'and shrinking drops from the end, the same cut resizeSchedule() makes');
  ok(normalizeTargets([70, 'x', 80], 3) === null,
     '🚨 ONE UNUSABLE ROW DROPS THE WHOLE PRESCRIPTION rather than defaulting that set — half a '
     + 'ramp is not a ramp');
  ok(normalizeTargets([73], 2).join() === '75,75',
     'every value is snapped on the way through, so nothing downstream has to re-check the bounds');

  /* ---- what goes in the field ---- */
  const at75 = weightForTarget(75, 200, 5);
  ok(at75.weight === 150 && at75.percent === 75 && Math.round(at75.achieved) === 75,
     '75 % of a 200 lb max is 150 lb');
  const rounded = weightForTarget(75, 205, 5);
  ok(rounded.weight === 150,
     '⚠️ ROUNDING GOES DOWN, NEVER UP — 75 % of 205 is 153.75 and the answer is 150. The smallest '
     + 'pair of plates in the room is the resolution this number can honestly claim, and rounding '
     + 'up hands somebody more than the prescription said (the rule startingSet() already follows)');
  ok(rounded.achieved < 75 && rounded.achieved > 73,
     'and it reports what the rounded weight REALLY is as a percentage, so a screen printing "75 %" '
     + 'over it is doing so knowing the difference rather than inventing precision');
  ok(weightForTarget(75, 0, 5) === null && weightForTarget(75, null, 5) === null,
     'no max means no answer — the caller says so on screen rather than filling the field');
  ok(weightForTarget(30, 10, 5) === null,
     '⚠️ and a target whose nearest real increment below it is ZERO is null rather than one plate — '
     + 'the stepFor() choice in progression.js: at the bottom of the range there is nothing to be '
     + 'done about the plates in the room, and saying so beats inventing a jump');

  /* ---- which exercises it can mean anything for ---- */
  const withWeight = BUILT_IN_EXERCISES.find((e) => e.fields.includes('weight'));
  const noWeight = BUILT_IN_EXERCISES.find((e) => !e.fields.includes('weight'));
  ok(targetsApply(withWeight) === true,
     'a lift with a weight field can carry a percentage');
  ok(noWeight && targetsApply(noWeight) === false,
     '⚠️ and one without has nowhere to put the answer — the chip is ABSENT on those rather than '
     + 'disabled, and views-session.js asks the same function so the two screens cannot disagree');

  ok(summariseTargets([75, 75, 75]) === '75 %'
     && summariseTargets([70, 75, 80]) === '70/75/80 %'
     && summariseTargets([50, 60, 70, 80, 90]) === '50–90 %',
     'the chip label collapses a long ramp so a chip stays a chip');
  ok(summariseTargets(null) === null,
     'and says nothing at all when there is nothing prescribed');

  /* ---- the round trip through the store ---- */
  await st.clearAll();
  const tSys = await st.saveSystem({ name: 'Percent' });
  const benchId = id('Barbell Bench Press');
  const saved = await st.saveWorkout({
    name: 'Heavy', systemId: tSys.id,
    exercises: [{ exerciseId: benchId, sets: 3, targets: [70, 80, 90] }],
  });
  ok((await st.getWorkout(saved.id)).exercises[0].targets.join() === '70,80,90',
     '🚨 `targets` SURVIVES A READ — normalizeWorkout() rebuilds each exercise field by field, so a '
     + 'field not named there is silently dropped on every read and write, exactly as `group` and '
     + '`setType` would be');
  ok(JSON.parse(localStorage.getItem('ftrack:v1:workouts'))
       .find((r) => r.id === saved.id).exercises[0].targets.join() === '70,80,90',
     'and it is really on disk');

  await st.saveWorkout({ ...saved, exercises: [{ exerciseId: benchId, sets: 5, targets: [70, 80, 90] }] });
  ok((await st.getWorkout(saved.id)).exercises[0].targets.join() === '70,80,90,90,90',
     '⚠️ RECONCILED ON READ, not only when the builder writes it — a workout edited on an old '
     + 'build, a restored backup and a copied programme all arrive through normalizeWorkout(), and '
     + 'the set count and the percentages are two fields that must never drift apart');

  await st.saveWorkout({ ...saved, exercises: [{ exerciseId: benchId, sets: 3, targets: [70, 'x', 90] }] });
  ok(!('targets' in (await st.getWorkout(saved.id)).exercises[0]),
     'and a malformed prescription is dropped on read rather than handed to the runner');

  await st.saveWorkout({ ...saved, exercises: [{ exerciseId: benchId, sets: 3 }] });
  ok(!('targets' in (await st.getWorkout(saved.id)).exercises[0]),
     'an exercise with no targets carries no key at all — absent is the default and stays the '
     + 'default, so nothing downstream has to tell "none" from "empty"');

  /* ---- 🚨 AND IT SURVIVES THE COPY OUT OF A PRESET ---- */
  /* `addPresetSystem()` rebuilds each exercise field by field, exactly as
   * normalizeWorkout() does, so this is the SECOND place the field has to be
   * named — and a prescription dropped here would arrive in somebody's account
   * as a workout that never had one, in silence. Nippard's Legs 1 is the only
   * preset carrying targets, and it is the one to assert against because it is
   * the one a user actually copies. */
  await st.clearAll();
  const { presetById: byId } = await import('../js/preset-systems.js');
  const nipCopy = await st.addPresetSystem(byId('preset-nippard-ppl-2023'));
  const legs = (await st.getWorkouts(nipCopy.system.id)).find((w) => w.name === 'Legs 1');
  const squat = legs && legs.exercises.find((e) => e.exerciseId === id('Back Squat'));
  ok(squat && Array.isArray(squat.targets) && squat.targets.join() === '85,65,65',
     '🚨 a preset’s prescription reaches the account it is copied into — and it is 85, the BOTTOM of '
     + 'the stated 85–90 % range. This assertion caught the first version asking for 88: clampTarget() '
     + 'snaps to the 5 % grid, so 88 arrived as 90, the TOP of somebody else’s range. Erring light is '
     + `the direction the whole feature errs in (${squat ? JSON.stringify(squat.targets) : 'no squat row'})`);
  ok(legs.exercises.filter((e) => e.targets).length === 1,
     '🛑 and it is the ONLY exercise in the workout carrying one — the stiff-leg deadlift’s "50–60 % '
     + 'of the deadlift top set" is a percentage of ANOTHER LIFT and the pulldown’s 30 % is a drop, '
     + 'and forcing either into a field that means "percent of your own max on this lift" would put '
     + 'a badly wrong weight on a bar');

  await st.clearAll();
}

/* ================= ready-made systems ================= */
{
  const { store: st } = await import('../js/store.js');
  const { PRESET_SYSTEMS, presetById, presetSetCount, presetExerciseNames } =
    await import('../js/preset-systems.js');

  ok(PRESET_SYSTEMS.length >= 1, 'there is at least one ready-made system to explore');

  // THE check. Presets reference exercises BY NAME, because ids are derived from
  // name+muscle and hard-coding them would rot silently the first time a name
  // changed. That trade only holds if a test catches a name that stops
  // resolving — otherwise the failure is a workout quietly missing an exercise.
  const names = new Set(BUILT_IN_EXERCISES.map((e) => e.name));
  for (const p of PRESET_SYSTEMS) {
    const missing = presetExerciseNames(p).filter((n) => !names.has(n));
    ok(missing.length === 0,
       `every exercise in "${p.name}" resolves${missing.length ? ': MISSING ' + missing.join(', ') : ''}`);
  }

  // Each one has to describe itself well enough to choose between.
  for (const p of PRESET_SYSTEMS) {
    ok(Boolean(p.id && p.name && p.summary && p.author),
       `"${p.name}" states its id, name, summary and author`);
    ok(p.daysPerWeek > 0 && p.minutes > 0, `"${p.name}" states days per week and session length`);
    ok(p.workouts.length > 0, `"${p.name}" has workouts`);
    ok(p.workouts.every((w) => w.name && w.exercises.length),
       `every workout in "${p.name}" is named and non-empty`);
    ok(p.workouts.every((w) => w.exercises.every((e) => Number(e.sets) > 0)),
       `every exercise in "${p.name}" has a planned set count`);
    ok(presetSetCount(p) > 0, `"${p.name}" reports a total set count`);
  }
  ok(new Set(PRESET_SYSTEMS.map((p) => p.id)).size === PRESET_SYSTEMS.length,
     'preset ids are unique');
  ok(presetById('does-not-exist') === null, 'an unknown preset id returns null, not a throw');

  /* 🚨 THE DISCLAIMER IS ASSERTED WHERE IT IS PRINTED, NOT IN `notes` — 2026-09-09.
   *
   * These checks used to read `p.notes` for "not from" / "transcribed", and they
   * were right to when they were written: `notes` was the only field that said
   * it. `warning` now says it, LOUDER — a --danger hairline above the notes, the
   * shape this app reserves for what must not be skimmed — so the old assertions
   * were pinning a SECOND copy on the same screen, inches below the first.
   *
   * ⚠️ SO THEY MOVED RATHER THAN RELAXED, and got stricter on the way: what has
   * to carry the disclaimer is the text a reader actually meets, which for a
   * system with no `warning` of its own is the DEFAULT one the detail screen
   * supplies. `onScreenWarning()` resolves that the same way `views-workouts.js`
   * does, so a system cannot pass here by relying on a default that screen no
   * longer applies.
   *
   * 🔒 AND THE DUPLICATE IS NOW ITSELF A TEST — see the shared-run check below.
   * Deleting a duplicate without pinning its absence is how it comes back on the
   * next person to write a system by copying an existing one.
   */
  const DEFAULT_WARNING = 'Not official. Transcribed from published write-ups of the free videos, '
    + 'not from the author or their paid program. Sets and reps are as reported — '
    + 'check the source before you trust a number.';
  const onScreenWarning = (p) => (p.unofficial ? (p.warning || DEFAULT_WARNING) : (p.warning || ''));

  /* The longest run of consecutive words two strings share, ignoring case and
   * punctuation. A restatement shows up as a long run; two texts that merely
   * discuss the same subject do not. */
  const sharedRun = (a, b) => {
    const w = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9% ]/g, ' ').split(/\s+/).filter(Boolean);
    const A = w(a), B = w(b);
    let best = 0;
    for (let i = 0; i < A.length; i++) {
      for (let j = 0; j < B.length; j++) {
        let k = 0;
        while (A[i + k] !== undefined && A[i + k] === B[j + k]) k++;
        if (k > best) best = k;
      }
    }
    return best;
  };

  // A third-party system must never be able to look like one the app wrote, so
  // the fields that carry attribution have to exist even when empty.
  for (const p of PRESET_SYSTEMS) {
    ok('sourceName' in p && 'sourceUrl' in p,
       `"${p.name}" carries attribution fields, so a third-party system has somewhere to say so`);
    // Anything credited to a real person has to link to where it came from AND
    // say plainly that it is not their own words. Getting this wrong is the
    // difference between citing someone and impersonating them.
    if (p.author && p.author !== 'Fitness Tracker') {
      ok(Boolean(p.sourceUrl), `"${p.name}" is credited to ${p.author} and links to the source`);
      ok(p.unofficial === true, `"${p.name}" is flagged as an unofficial transcription`);
      ok(/not from|transcribed/i.test(onScreenWarning(p)),
         `"${p.name}" says on screen that it is not the author's own writing`);
    }

    /* 🔒 AND IT SAYS IT ONCE. Every transcribed system's notes used to open by
     * restating its own warning — the same claim, in almost the same words, a
     * few pixels below it. Flagged on 2026-09-08 as the biggest duplicate left
     * in the app and cut on 2026-09-09.
     *
     * ⚠️ THE THRESHOLD IS MEASURED, NOT CHOSEN. Before the cut the worst pair
     * shared FOURTEEN consecutive words (Dr. Mike's Floating Split) and the
     * others 9, 7, 7 and 4. Four is what a system that merely discusses its own
     * subject twice comes out at, so five is where a restatement begins. */
    if (p.notes && onScreenWarning(p)) {
      const run = sharedRun(p.notes, onScreenWarning(p));
      ok(run < 5,
         `"${p.name}" does not restate its own warning in its notes (longest shared run ${run} `
         + 'words) — the warning is printed directly above them, and saying it twice on one screen '
         + 'is the wordiness Tim asked to stop');
    }

    // A METHOD system is the harder case to get right: the workouts are OURS,
    // written to follow somebody else's published idea. Borrowing a reputation
    // is easier to do by accident than plagiarising a programme, so the rules
    // are stricter — the person must NOT appear as the author, must be cited,
    // and the notes must disown the workouts in as many words.
    if (p.basedOn) {
      ok(p.author === 'Fitness Tracker',
         `"${p.name}" follows ${p.basedOn.person}'s method and does NOT claim them as author`);
      ok(Boolean(p.basedOn.person && p.basedOn.sourceUrl),
         `"${p.name}" names whose method it follows and links to it`);
      ok(p.unofficial === true, `"${p.name}" is flagged unofficial`);
      // ⚠️ Moved off `notes` with the check above, and to the harder field: a
      // METHOD system's warning is the one that has to disown the workouts,
      // because borrowing a reputation is easier to do by accident than
      // plagiarising a programme.
      ok(/not written by|not .*(their|his|her)|are not theirs|NOT Dr|not by him/i.test(p.warning || ''),
         `"${p.name}" says in its warning that the workouts are not the named person's`);
      ok(/NOT|not/.test(p.warning || ''),
         `"${p.name}" carries its own warning rather than the transcription default`);
    }

    // The default warning on the detail screen says "transcribed from the free
    // VIDEOS". That is true of one system here and false of the rest, so
    // anything not transcribed from video has to override it. Caught by hand
    // once already: Arnold's Golden Six predates YouTube by forty years.
    if (p.unofficial && !/youtube|video/i.test(p.sourceName || '')) {
      ok(typeof p.warning === 'string' && p.warning.length > 0,
         `"${p.name}" is not a video transcription, so it states its own warning`);
    }
  }

  /* ---- the Nippard series is all six episodes, and they are six DIFFERENT
         workouts ----------------------------------------------------------
     Until 2026-08-19 this shipped three workouts while declaring six days a
     week, so the rating ran the same three twice and called it the programme.
     Two things need pinning, and the second is the one that matters: a count
     of six is trivially satisfiable by duplicating a day.                   */
  {
    const nip = presetById('preset-nippard-ppl-2023');
    const names = nip.workouts.map((w) => w.name);
    ok(names.join(' | ') === 'Push 1 | Pull 1 | Legs 1 | Push 2 | Pull 2 | Legs 2',
       'the Nippard series ships all six episodes, in the order they were published');
    ok(nip.workouts.length === nip.daysPerWeek,
       'and a six-day-a-week programme has six workouts, so the badge is not '
       + 'rating the same days twice');

    // The A/B pairs must be genuinely different sessions. Overlap is allowed —
    // it is the same muscle group — but a pair sharing MOST of its exercises
    // would mean somebody padded the count instead of transcribing the video.
    const exOf = (n) => new Set(nip.workouts.find((w) => w.name === n).exercises.map((e) => e.name));
    for (const day of ['Push', 'Pull', 'Legs']) {
      const a = exOf(`${day} 1`);
      const b = exOf(`${day} 2`);
      const shared = [...a].filter((x) => b.has(x)).length;
      ok(shared <= Math.min(a.size, b.size) / 2,
         `${day} 2 is a different session from ${day} 1, not a repeat `
         + `(${shared} exercise${shared === 1 ? '' : 's'} in common)`);
    }

    // The two exercises the second half of the series needed. Both are new, and
    // a preset naming an exercise the library lacks is caught above — but a
    // ranking model that silently ignores the main lift of a workout is not,
    // because contributionsFor() returns [] for anything it has no rule for.
    const { contributionsFor } = await import('../js/muscle-evidence.js');
    const cgi = BUILT_IN_EXERCISES.find((e) => e.name === 'Close-Grip Incline Bench Press');
    ok(Boolean(cgi), 'the library has the close-grip incline bench Push 2 opens on');
    ok(contributionsFor(cgi).some((c) => c.muscle === 'Chest'),
       'and it actually rates a muscle rather than being silently unrankable');

    // A two-stack cable movement: the number entered is one side. Getting this
    // wrong does not fail loudly, it halves every weight the exercise records.
    const bof = BUILT_IN_EXERCISES.find((e) => e.name === 'Bent-Over Cable Fly');
    ok(bof && bof.loadType === 'per_side',
       'the bent-over cable fly is counted per side, like every other cable fly');

    // Pull 1's lat pulldown is the series' only drop set. normalizeWorkout()
    // rebuilds each exercise field by field, so a set type survives a copy only
    // because it is named there — worth an assertion rather than an assumption.
    await st.clearAll();
    const copied = await st.addPresetSystem(nip);
    const pull1 = (await st.getWorkouts(copied.system.id)).find((w) => w.name === 'Pull 1');
    const { DROP } = await import('../js/set-types.js');
    const pulldown = pull1.exercises.find((e) => e.setType === DROP);
    ok(Boolean(pulldown) && pulldown.minis === 1,
       'copying the series brings Pull 1\'s drop set across, with its one drop');
    await st.clearAll();
  }

  /* ---- every one of them actually copies in ---- */
  // The name-resolution check above is static. This is the end-to-end version:
  // add each system for real and assert nothing was silently dropped. They are
  // not interchangeable — `skipped` counts exercises the STORE could not
  // resolve, which is a different failure from a name that is not in the
  // library at all.
  for (const p of PRESET_SYSTEMS) {
    await st.clearAll();
    const { system, skipped } = await st.addPresetSystem(p);
    ok(skipped === 0, `"${p.name}" copies in with nothing skipped (${skipped})`);
    const ws = await st.getWorkouts(system.id);
    ok(ws.length === p.workouts.length,
       `"${p.name}" brings all ${p.workouts.length} workouts`);
    const wanted = presetExerciseNames(p).length;
    const got = ws.reduce((n, w) => n + w.exercises.length, 0);
    ok(got === wanted, `"${p.name}" brings all ${wanted} exercises (${got})`);

    // IN PROGRAMME ORDER. Workouts otherwise sort by name, which shuffled
    // "Upper A, Lower A, Upper B, Lower B" into both Lowers first and turned
    // Thurston's week into an alphabetical list. The order is the author's,
    // and the notes tell you to follow it.
    ok(ws.map((w) => w.name).join(' → ') === p.workouts.map((w) => w.name).join(' → '),
       `"${p.name}" keeps programme order (${ws.map((w) => w.name).join(', ')})`);
  }

  /* ================================================================== *
   * 🚨 NOTHING THIS APP WRITES MAY CONTAIN A NESTED ARRAY — 2026-09-27
   *
   * Firestore cannot store an array whose elements are arrays. `setDoc()`
   * rejects the WHOLE document, so one bad field loses an entire collection.
   *
   * This is not hypothetical. Tim reported *"it says there are no workouts in
   * that system"* after copying a programme: `reps` was one `[lo, hi]` pair per
   * set, so the stored value was `[[3,5],[8,8]]`, the first saveWorkout() threw
   * on the real backend, the `workouts` document was never created, and every
   * read returned empty. The system row is written first and holds only
   * scalars, so it survived — a correctly-named programme containing nothing.
   *
   * 🚨 IT SURVIVED EVERY TEST IN THIS PROJECT because the only two backends the
   * suites exercise both accept it: LocalBackend is JSON.stringify, and the
   * Firestore double's setDoc stores whatever object it is handed. The one
   * place the constraint is enforced is the real server, which no test reaches.
   * So the constraint is asserted HERE instead, against the rows themselves.
   *
   * ⚠️ IT WALKS EVERY COLLECTION, not just workouts. The next nested array will
   * not be in `reps`, and this is the only thing that can catch it before a
   * user does. Keep it general; do not narrow it to the field that caused it.
   * ================================================================== */
  {
    await st.clearAll();
    // Every preset, because they are the richest rows the app can produce —
    // prescriptions, targets, set types, minis, groups and `origin` together.
    for (const p of PRESET_SYSTEMS) await st.addPresetSystem(p);

    const nested = [];
    const walk = (v, path) => {
      if (Array.isArray(v)) {
        v.forEach((el, i) => {
          if (Array.isArray(el)) nested.push(`${path}[${i}]`);
          walk(el, `${path}[${i}]`);
        });
      } else if (v && typeof v === 'object') {
        for (const [k, val] of Object.entries(v)) walk(val, path ? `${path}.${k}` : k);
      }
    };
    /* ⚠️ READ THE RAW ROWS, not the getters. The getters normalise on the way
     * out, so a shape that is only wrong ON DISK would be repaired before this
     * ever saw it — and on disk is precisely where Firestore reads from. This
     * list must match COLLECTIONS in js/store.js; a collection missing here is
     * simply unchecked, which is the quiet half of the same failure. */
    const RAW = ['customExercises', 'workouts', 'sessions', 'benchmarks', 'settings',
                 'bodyWeight', 'systems', 'goals', 'guestSessions', 'people'];
    for (const c of RAW) walk(JSON.parse(localStorage.getItem('ftrack:v1:' + c) || '[]'), c);

    ok(nested.length === 0,
       `🚨 no stored value is an array inside an array — Firestore rejects the whole document `
       + `(${nested.length ? nested.slice(0, 4).join(', ') + '…' : 'none'})`);

    /* 🔒 THE VACUITY GUARD, and this block needs one badly: if the walker were
       broken, or the presets stopped carrying prescriptions, the assertion
       above would pass while checking nothing. So prove the walker finds a
       nested array when one really is there, and prove the rows it just
       cleared really do carry the field that caused this. */
    const probe = [];
    const probeWalk = (v, path) => {
      if (Array.isArray(v)) v.forEach((el, i) => {
        if (Array.isArray(el)) probe.push(`${path}[${i}]`);
        probeWalk(el, `${path}[${i}]`);
      });
      else if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) probeWalk(val, path ? `${path}.${k}` : k);
    };
    probeWalk([{ reps: [[3, 5]] }], 'probe');
    ok(probe.length === 1, 'the walker really does find a nested array when one is there');

    const withReps = (await st.getWorkouts())
      .flatMap((w) => w.exercises).filter((e) => e.reps && e.reps.length);
    ok(withReps.length > 0,
       `…and the rows just checked really do carry prescriptions (${withReps.length} exercises)`);
    ok(withReps.every((e) => e.reps.every((r) => r && typeof r === 'object' && !Array.isArray(r)
                                                  && typeof r.lo === 'number' && typeof r.hi === 'number')),
       '🔒 a stored prescription is {lo, hi} per set, never [lo, hi] — the shape that broke Firestore');

    /* ⚠️ AND THE READING SIDE STILL UNDERSTANDS BOTH, or every workout written
       before today loses its prescription in silence on the next read. */
    const { normalizeRepSpec } = await import('../js/set-reps.js');
    ok(JSON.stringify(normalizeRepSpec([3, 5])) === '[3,5]'
       && JSON.stringify(normalizeRepSpec({ lo: 3, hi: 5 })) === '[3,5]'
       && JSON.stringify(normalizeRepSpec(8)) === '[8,8]',
       '🚨 all three shapes read back identically — the legacy pair, the stored map, and a bare number');

    await st.clearAll();
  }

  /* ================================================================== *
   * 🚨 A COPY THAT ARRIVED EMPTY CAN BE REFILLED IN PLACE — 2026-09-27
   *
   * Tim, after a real pull day: *"The jeff nippard ultimate ppl workout still
   * doesn't have any workouts inside of it … I have it as my main and couldn't
   * do my pull workout because of it."* Fixing the stored rep shape made new
   * copies work and left the empty ones empty. The fixture is exactly his
   * account's state: a system row carrying `presetId`, and nothing in it.
   * ================================================================== */
  {
    await st.clearAll();
    const nippard = presetById('preset-nippard-ppl-2023');
    const empty = await st.saveSystem({ name: nippard.name, presetId: nippard.id });
    ok((await st.getWorkouts(empty.id)).length === 0, 'the fixture is his: a copied programme holding nothing');

    const r = await st.restorePresetWorkouts(empty.id);
    const back = await st.getWorkouts(empty.id);
    ok(r.written === nippard.workouts.length && back.length === nippard.workouts.length,
       `🚨 restoring puts all ${nippard.workouts.length} workouts back (${back.length})`);
    ok((await st.getSystems()).length === 1,
       '🔒 into the SAME programme — no second copy, so it stays the one he runs');
    ok(back.map((w) => w.name).join(',') === nippard.workouts.map((w) => w.name).join(','),
       'in programme order, the same as a fresh copy');

    /* 🛑 THE ONE THING A RESTORE MUST NEVER DO IS DOUBLE A PROGRAMME. */
    let refused = null;
    try { await st.restorePresetWorkouts(empty.id); } catch (e) { refused = e.message; }
    ok(/already has workouts/.test(refused || ''),
       `🛑 a second restore is refused rather than copying everything twice (${refused})`);
    ok((await st.getWorkouts(empty.id)).length === nippard.workouts.length,
       '…and the count is unchanged by the refusal');

    const mine = await st.saveSystem({ name: 'Built by hand' });
    let notCopied = null;
    try { await st.restorePresetWorkouts(mine.id); } catch (e) { notCopied = e.message; }
    ok(/not copied from a ready-made/.test(notCopied || ''),
       'and a programme the user built has no original to restore from, so it says so');

    await st.clearAll();
  }

  /* ================================================================== *
   * 🆕 FAMOUS LIFTERS, RATED BY THE SAME ARITHMETIC — 2026-09-27
   *
   * Tim: *"compare can be against a friend or an influencer."* Every person in
   * js/public-figures.js is rated from their recorded lifts by
   * buildStrengthShare(), the function that rates the reader. These pin that
   * each one produces a map, that nobody is drawn washed out for being old,
   * and that every lift is traceable.
   * ================================================================== */
  {
    const { buildStrengthShare } = await import('../js/store.js');
    const figs = await import('../js/public-figures.js');
    const { BUILT_IN_EXERCISES: LIB } = await import('../js/exercises.js');
    const libNames = new Set(LIB.map((e) => e.name));

    ok(figs.PUBLIC_FIGURES.length >= 20, `a real list to choose from (${figs.PUBLIC_FIGURES.length})`);
    ok(figs.PUBLIC_FIGURES.some((p) => p.sex === 'f') && figs.PUBLIC_FIGURES.some((p) => p.sex === 'm'),
       'women and men both — the ranking is sex-aware, so a list of men only would leave half the users nobody');
    const lifts = figs.PUBLIC_FIGURES.flatMap((p) => p.lifts.map((l) => ({ p, l })));
    ok(lifts.every(({ l }) => libNames.has(l.exercise)),
       '🔒 every lift names an exercise that exists — an unknown name contributes NOTHING, silently');
    // A body-weight lift may carry 0: the box is the ADDED load (store.js, 2026-09-13).
    const { bodyWeightFractionFor } = await import('../js/exercises.js');
    const libByName = new Map(LIB.map((e) => [e.name, e]));
    ok(lifts.every(({ l }) => l.source && l.reps >= 1 && l.reps <= 12
         && (l.weightLb > 0 || (l.weightLb === 0 && bodyWeightFractionFor(libByName.get(l.exercise))))),
       '🚨 every lift is sourced, weighted (0 only as added load on a body-weight lift), and in the rep range the estimator reads well');
    ok(figs.PUBLIC_FIGURES.every((p) => p.bodyweightLb > 0),
       'every person has a bodyweight — the app cannot place a lift without one');
    ok(new Set(figs.PUBLIC_FIGURES.map((p) => p.id)).size === figs.PUBLIC_FIGURES.length,
       'ids are unique — two research passes named two people twice, and the duplicates were merged');

    let worst = { c: 1, who: '' };
    let blank = [];
    for (const p of figs.PUBLIC_FIGURES) {
      const map = await figs.figureStrength(p, buildStrengthShare);
      if (!map || !map.muscles.length) { blank.push(p.id); continue; }
      for (const m of map.muscles) {
        if ((m.confidence || 0) < worst.c) worst = { c: m.confidence || 0, who: `${p.id} ${m.muscle}` };
      }
    }
    ok(blank.length === 0,
       `🚨 every famous lifter rates at least one muscle — a body with nothing on it is not somebody to `
       + `compare with (${blank.join(', ') || 'none blank'})`);
    ok(worst.c >= 0.25,
       `🚨 NOBODY IS WASHED OUT FOR BEING OLD — each muscle is rated as of its freshest lift. Rated as `
       + `of the calendar, a 1968 bench drew colourless (lowest: ${worst.who} at ${worst.c.toFixed(2)})`);

    /* 🔒 AND THE MECHANISM, NOT JUST THE OUTCOME: `rows.today` really moves the
       rating. Without it every one of these would be read against the calendar. */
    const arnold = figs.figureById('arnold-schwarzenegger');
    const { rows, profile } = figs.figureRows(arnold);
    const then = await buildStrengthShare(rows, profile);
    const { today: _t, ...calendarRows } = rows;
    const now = await buildStrengthShare(calendarRows, profile);
    const conf = (m) => Math.max(...m.muscles.map((x) => x.confidence || 0));
    ok(conf(then) > conf(now) * 5,
       `rated as of 1968, Arnold's map is confident; rated as of today it is not (${conf(then).toFixed(2)} vs ${conf(now).toFixed(3)})`);
  }

  // A workout the user adds afterwards has no order and lands at the END,
  // rather than wedging itself into someone's split by its initial letter.
  {
    await st.clearAll();
    const p = presetById('preset-volume-landmarks');
    const { system } = await st.addPresetSystem(p);
    await st.saveWorkout({ name: 'Arm day I added', systemId: system.id, exercises: [] });
    const names = (await st.getWorkouts(system.id)).map((w) => w.name);
    ok(names[names.length - 1] === 'Arm day I added',
       `a workout you add yourself goes last, not first (${names.join(', ')})`);
    ok(names.slice(0, 4).join(',') === p.workouts.map((w) => w.name).join(','),
       'and the copied programme keeps its own order around it');
  }

  /* ---- adding one to an account ---- */
  await st.clearAll();
  const preset = PRESET_SYSTEMS[0];
  const { system, skipped } = await st.addPresetSystem(preset);

  ok(skipped === 0, `adding "${preset.name}" skips nothing (${skipped})`);
  ok(system.id && system.name === preset.name, 'it becomes a real system with the same name');
  ok(system.presetId === preset.id, 'and remembers which ready-made system it came from');

  const made = await st.getWorkouts(system.id);
  ok(made.length === preset.workouts.length,
     `every workout is copied in (${made.length}/${preset.workouts.length})`);
  for (const w of preset.workouts) {
    const mine = made.find((m) => m.name === w.name);
    ok(Boolean(mine), `"${w.name}" was copied`);
    ok(mine && mine.exercises.length === w.exercises.length,
       `"${w.name}" kept all ${w.exercises.length} exercises`);
    ok(mine && mine.exercises.every((e) => e.exerciseId),
       `"${w.name}" resolved every exercise to a real id`);
    ok(mine && mine.exercises[0].sets === w.exercises[0].sets,
       `"${w.name}" kept the planned set counts`);
  }
  // The per-exercise coaching notes are the reason to use somebody's programme
  // rather than a list of names, so they must survive the copy.
  ok(made.some((m) => m.exercises.some((e) => e.notes)),
     'the exercise notes come across with it');

  ok((await st.addedPresetIds()).has(preset.id), 'the account knows it has this one');

  // It is a COPY. Editing it must not be able to reach back into the preset,
  // and the preset must not change under a user who has already taken it.
  const mine = made[0];
  mine.name = 'Renamed by me';
  mine.exercises.pop();
  await st.saveWorkout(mine);
  ok(presetById(preset.id).workouts[0].name !== 'Renamed by me',
     'editing your copy does not touch the original');
  ok(presetById(preset.id).workouts[0].exercises.length > 0, 'the original still has its exercises');

  // Adding twice gives two separate copies rather than merging or failing.
  const second = await st.addPresetSystem(preset);
  ok(second.system.id !== system.id, 'adding it again makes a second, separate system');
  ok((await st.getSystems()).length === 2, 'and both are listed');
  ok((await st.getWorkouts(second.system.id)).length === preset.workouts.length,
     'the second copy is complete even though the first was edited');

  // Deleting one copy leaves the other alone.
  await st.deleteSystem(system.id);
  ok((await st.getWorkouts(second.system.id)).length === preset.workouts.length,
     'deleting one copy does not touch the other');

  await st.clearAll();
  let threw = false;
  try { await st.addPresetSystem(null); } catch { threw = true; }
  ok(threw, 'adding a non-system throws rather than writing junk');
}


/* ================= when the ORIGINAL of a copied programme changes =========
 *
 * 2026-09-20. Tim asked on 2026-09-19 whether a ready-made programme could stop
 * being a copy and follow the original. A live link was refused for three
 * reasons (docs/history.md 2026-09-19 §B) and this is the shape that was built
 * instead: the copy stays a copy, and the app can TELL somebody what moved.
 * ========================================================================= */
{
  const { createHash } = await import('node:crypto');
  const { PRESET_SYSTEMS, presetById } = await import('../js/preset-systems.js');
  const {
    presetUpdatePlan, applyPresetPlan, presetVersionOf, copiedVersionOf, describeChange,
  } = await import('../js/preset-updates.js');
  const { store: st, normalizeWorkout } = await import('../js/store.js');

  /* ---- the guard that makes a version number mean anything ---- *
   *
   * 🚨 THIS IS THE ONE ASSERTION THE WHOLE FEATURE RESTS ON, and it is here
   * rather than in a comment because a version somebody forgets to bump is
   * WORSE than no version at all: every copy in the world then believes it is
   * current, and the notice never fires again for that preset. The hash is of
   * the preset with `version` and `changes` removed — so changing the content
   * fails this, and bumping the number alone does not silence it.
   *
   * ⚠️ WHEN THIS FAILS, THE FIX IS NOT TO PASTE THE NEW HASH IN. Bump that
   * preset's `version`, add a `changes` entry saying what moved in words a
   * lifter would use, and THEN update the hash here. */
  const PINNED = [
    ['preset-nippard-ppl-2023', 3, '0a818ca6788a'],
    ['preset-israetel-floating-split', 1, '7ce8ce4e7625'],
    ['preset-arnold-golden-six', 1, 'c20c0568b820'],
    ['preset-thurston-6day', 1, '418e3081b80b'],
    ['preset-bumstead-8day', 1, 'bf445901d3f7'],
    ['preset-volume-landmarks', 1, '069013667ac0'],
    ['preset-ppl', 1, 'c0df6f59fb08'],
    ['preset-upper-lower', 1, '76964db4627b'],
    ['preset-full-body', 1, '6068a42841bb'],
    ['preset-dumbbell-home', 1, 'b15d206517a7'],
    ['preset-bodyweight', 1, '0f831d1a6a7e'],
  ];
  const contentHash = (p) => {
    const { version, changes, ...content } = p;
    void version; void changes;
    return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 12);
  };
  ok(PINNED.length === PRESET_SYSTEMS.length,
     `every ready-made system is pinned here (${PINNED.length}/${PRESET_SYSTEMS.length}) — a new `
     + 'preset must be added to this table or it ships with no version guard at all');
  for (const [id, version, hash] of PINNED) {
    const p = presetById(id);
    ok(Boolean(p), `"${id}" still exists`);
    if (!p) continue;
    ok(presetVersionOf(p) === version,
       `"${p.name}" is at version ${version}`);
    ok(contentHash(p) === hash,
       `🚨 "${p.name}" has the content version ${version} shipped with. If this failed because you `
       + 'CHANGED it: bump `version`, add a `changes` entry in the author’s voice, then update the '
       + 'hash in this table — in that order');
  }
  for (const p of PRESET_SYSTEMS) {
    const keys = p.workouts.map((w) => w.key);
    ok(keys.every(Boolean) && new Set(keys).size === keys.length,
       `"${p.name}" gives every workout a key, unique within the programme — the stable identity a `
       + 'copy is matched back by, which a NAME cannot be because names get renamed');
    for (const c of (p.changes || [])) {
      ok(Number(c.version) <= presetVersionOf(p),
         `"${p.name}" has no change note from a version it has not reached`);
      ok(typeof c.summary === 'string' && c.summary.length > 10,
         `"${p.name}" version ${c.version} says what changed in words`);
    }
  }

  /* ---- the field that is dropped in silence if nobody names it ---- */
  {
    const w = normalizeWorkout({ id: 'w', name: 'W', exercises: [
      { exerciseId: 'x', sets: 3, notes: 'n', origin: { sets: 3, notes: 'n' } },
    ] });
    ok(w.exercises[0].origin && w.exercises[0].origin.sets === 3,
       '🚨 `origin` survives normalizeWorkout() — that function REBUILDS each exercise field by '
       + 'field, so an unnamed field is lost on every read, and this one losing itself would leave '
       + 'the update notice deciding every exercise had been edited');
    ok(!('origin' in normalizeWorkout({ id: 'w', name: 'W', exercises: [{ exerciseId: 'x', sets: 3 }] })
      .exercises[0]),
       'and an exercise that never had one does not grow an empty one');
  }

  /* ---- the stamps land when a programme is copied ---- */
  await st.clearAll();
  {
    const preset = presetById('preset-nippard-ppl-2023');
    const { system } = await st.addPresetSystem(preset);
    ok(system.presetVersion === presetVersionOf(preset),
       'a fresh copy records WHICH version of the original it was taken from');
    const made = await st.getWorkouts(system.id);
    ok(made.every((w) => w.presetKey),
       'every copied workout carries the original workout’s key');
    ok(made.map((w) => w.presetKey).join(',') === preset.workouts.map((w) => w.key).join(','),
       'and they are the right keys, in the programme’s own order');
    ok(made.every((w) => w.exercises.every((e) => e.origin && e.origin.sets === e.sets)),
       'every copied exercise records what it arrived as');
    const legs = made.find((w) => w.presetKey === 'legs-1');
    const squat = legs.exercises.find((e) => e.targets);
    ok(squat && squat.origin.targets.join('/') === squat.targets.join('/'),
       '🚨 including the PRESCRIPTION — the field this whole feature exists to avoid rewriting '
       + 'under somebody without telling them');

    ok(await st.presetUpdateFor(system, made) === null,
       'and a copy taken from the current version has nothing to report');
  }

  /* ---- a fixture, so the cases below do not depend on what ships ---- */
  const byName = new Map([
    ['Back Squat', { id: 'ex-squat', name: 'Back Squat' }],
    ['Leg Curl', { id: 'ex-curl', name: 'Leg Curl' }],
    ['Calf Raise', { id: 'ex-calf', name: 'Calf Raise' }],
  ]);
  const V2 = {
    id: 'fx', version: 2,
    changes: [{ version: 2, summary: 'The squat now prescribes 85 % of your max.' }],
    workouts: [
      { key: 'legs-1', name: 'Legs 1', exercises: [
        { name: 'Back Squat', sets: 3, targets: [85, 85, 85], notes: 'Heavy.' },
        { name: 'Leg Curl', sets: 3, notes: 'Ten reps.' },
        { name: 'Calf Raise', sets: 4, notes: 'Added in v2.' },
      ] },
      { key: 'legs-2', name: 'Legs 2', exercises: [
        { name: 'Leg Curl', sets: 3, notes: 'A whole new workout.' },
      ] },
    ],
  };
  const copyAtV1 = () => [{
    id: 'w1', systemId: 's1', presetKey: 'legs-1', name: 'Legs 1', exercises: [
      { exerciseId: 'ex-squat', sets: 3, notes: 'Heavy.', origin: { sets: 3, notes: 'Heavy.' } },
      { exerciseId: 'ex-curl', sets: 3, notes: 'Ten reps.', origin: { sets: 3, notes: 'Ten reps.' } },
    ],
  }];
  const SYS1 = { id: 's1', presetId: 'fx', presetVersion: 1 };

  {
    const workouts = copyAtV1();
    const plan = presetUpdatePlan({ preset: V2, system: SYS1, workouts, byName });
    ok(plan && plan.fromVersion === 1 && plan.toVersion === 2,
       'a copy taken at version 1 is told the original is at version 2');
    ok(plan.notes.length === 1 && /85 %/.test(plan.notes[0].summary),
       'and it carries the author’s own sentence about what changed, not just a structural diff');
    const kinds = plan.changes.map((c) => c.kind).sort().join(',');
    ok(kinds === 'exercise-added,prescription,workout-added',
       `it finds the prescription, the new exercise and the new workout (${kinds})`);
    ok(plan.readyCount === 3, 'and all three are safe to take, because nothing was edited');

    const { workouts: written, creates } = applyPresetPlan({ plan, preset: V2, workouts, byName });
    const squat = written[0].exercises.find((e) => e.exerciseId === 'ex-squat');
    ok(squat.targets.join('/') === '85/85/85', 'taking it puts the prescription on the squat');
    ok(squat.origin.targets.join('/') === '85/85/85',
       '⚠️ and RESTAMPS its origin — a stamp still describing the old version would report the '
       + 'same change for ever');
    ok(written[0].exercises.length === 3 && written[0].exercises[2].exerciseId === 'ex-calf',
       '🛑 the new exercise is APPENDED, never inserted — entry order is scored by the '
       + 'within-session fatigue work, so inserting would change what an existing set means');
    ok(creates.length === 1 && creates[0].presetKey === 'legs-2',
       'and the workout the original grew is created, carrying its key');
    ok(creates[0].exercises.every((e) => e.origin),
       'stamped on the way in, like any other copy');
  }

  /* ---- 🚨 THE SAFETY PROPERTY: an edit is never overwritten ---- */
  {
    const workouts = copyAtV1();
    workouts[0].exercises[1].sets = 5;               // the user made it five sets
    const clash = { ...V2, workouts: [{ ...V2.workouts[0], exercises: [
      { name: 'Back Squat', sets: 3, notes: 'Heavy.' },
      { name: 'Leg Curl', sets: 4, notes: 'Ten reps.' },   // the original made it four
    ] }] };
    const plan = presetUpdatePlan({ preset: clash, system: SYS1, workouts, byName });
    const row = plan.changes.find((c) => c.exerciseId === 'ex-curl');
    ok(row && row.kind === 'sets' && row.status === 'edited',
       'when the original and the user changed the same exercise, it is reported as the USER’S');
    ok(plan.readyCount === 0, 'and nothing about it is offered as safe to take');
    const { workouts: written } = applyPresetPlan({ plan, preset: clash, workouts, byName });
    ok(written.length === 0, 'so applying the update writes nothing at all');

    /* 🚨 THE SAME PROPERTY WHERE IT CAN ACTUALLY FAIL, and the first version of
     * this assertion could not. It read the INPUT array back — which
     * applyPresetPlan() copies rather than mutates, so it passed however the
     * status check was written and proved nothing (§0.14, an assertion weaker
     * than its own sentence). What matters is the row that gets SAVED, so this
     * fixture gives the squat a change worth taking, which forces a write, and
     * then looks at the leg curl inside it. */
    const both = copyAtV1();
    both[0].exercises[1].sets = 5;
    const bothClash = { ...clash, workouts: [{ ...clash.workouts[0], exercises: [
      { name: 'Back Squat', sets: 3, targets: [85, 85, 85], notes: 'Heavy.' },
      { name: 'Leg Curl', sets: 4, notes: 'Ten reps.' },
    ] }] };
    const bp = presetUpdatePlan({ preset: bothClash, system: SYS1, workouts: both, byName });
    const out = applyPresetPlan({ plan: bp, preset: bothClash, workouts: both, byName }).workouts;
    ok(out.length === 1, 'the squat’s new prescription is taken, so a row really is written');
    const curl = out[0].exercises.find((e) => e.exerciseId === 'ex-curl');
    ok(curl.sets === 5,
       '🚨 and in the row that gets SAVED their five sets are still five, next to a change that '
       + 'was taken — the property the whole design exists to have');
    ok(curl.origin.sets === 3,
       '⚠️ with their old origin left in place, so a LATER version of the original can still tell '
       + 'what they changed');
    // The vacuity guard: the same fixture WITHOUT the edit does get taken, so
    // the assertion above is about the edit rather than about the comparison
    // being broken in some way that refuses everything.
    const clean = copyAtV1();
    const p2 = presetUpdatePlan({ preset: clash, system: SYS1, workouts: clean, byName });
    ok(p2.readyCount === 1 && p2.changes[0].status === 'ready',
       '⚠️ and an UNEDITED copy of the same exercise is taken — so the refusal above is the edit '
       + 'being respected, not the comparison refusing everything');
  }

  /* ---- the weaker path: a copy made before any of this existed ---- */
  {
    const workouts = [{
      id: 'w9', systemId: 's2', name: 'Legs 1', exercises: [
        { exerciseId: 'ex-squat', sets: 3, notes: 'Heavy.' },
        { exerciseId: 'ex-curl', sets: 3, notes: 'Ten reps.' },
      ],
    }];
    const old = { id: 's2', presetId: 'fx' };
    ok(copiedVersionOf(old) === null,
       'a copy with no stamp reports null rather than 0 — "we do not know", not "version zero"');
    const plan = presetUpdatePlan({ preset: V2, system: old, workouts, byName });
    ok(plan && plan.stamped === false, 'it still gets a comparison against the original today');
    ok(plan.changes.every((c) => c.status === 'manual'),
       '🛑 but every row is the user’s to do — without a stamp, "the original changed" and "you '
       + 'changed it" are the same observation');
    ok(plan.readyCount === 0 && applyPresetPlan({ plan, preset: V2, workouts, byName })
      .workouts.length === 0,
       'and nothing can be applied for them');
    ok(!plan.changes.some((c) => c.kind === 'workout-added'),
       '⚠️ nor is a missing workout called an addition — they may simply have deleted it, and an '
       + 'unstamped copy cannot tell');
    ok(plan.notes.length === 1,
       'the author’s note still reaches them, which is the half that is honest either way');
  }

  /* ---- nothing is ever deleted ---- */
  {
    const workouts = copyAtV1();
    const shrunk = { ...V2, version: 3, workouts: [{ ...V2.workouts[0], exercises: [
      { name: 'Back Squat', sets: 3, notes: 'Heavy.' },
    ] }] };
    const plan = presetUpdatePlan({ preset: shrunk, system: SYS1, workouts, byName });
    const gone = plan.changes.find((c) => c.kind === 'exercise-removed');
    ok(gone && gone.status === 'manual',
       '🛑 an exercise the original dropped is REPORTED and never removed — there is no undo in '
       + 'this app, and losing work is worse than keeping something stale');
    const { workouts: written } = applyPresetPlan({ plan, preset: shrunk, workouts, byName });
    ok(!written.length || written[0].exercises.length === 2,
       'and the leg curl is still there afterwards');
    ok(/no longer has/.test(describeChange(gone)), 'the sentence says so plainly');
  }

  /* ---- end to end, through the store ---- */
  await st.clearAll();
  {
    const preset = presetById('preset-ppl');
    const { system } = await st.addPresetSystem(preset);
    // Wind the copy back a version, as though it had been taken before a change.
    await st.saveSystem({ ...system, presetVersion: 0.5 });
    const rolled = (await st.getSystems()).find((s) => s.id === system.id);
    ok(copiedVersionOf(rolled) === null,
       'a nonsense version reads as unstamped rather than as a number to compare');

    await st.saveSystem({ ...system, presetVersion: 1 });
    const done = await st.applyPresetUpdate(system.id);
    ok(done.changed === 0 && done.created === 0,
       'applying an update that does not exist changes nothing and does not throw');
  }
  await st.clearAll();
}


/* ================= a planned set as a REP PRESCRIPTION =====================
 *
 * 2026-09-20. Tim: *"while the Nippard guidelines don't necessarily suggest the
 * % weight of max you should be lifting, it does often suggest the number of
 * reps the user should do, which can be associated as the same thing."* And on
 * what a prescription means: *"maybe assume when it perscribes reps, it's
 * assuming 1-2 RIR."* That is D33.
 * ========================================================================= */
{
  const sr = await import('../js/set-reps.js');
  const { store: st2, normalizeWorkout } = await import('../js/store.js');
  const { PRESET_SYSTEMS, presetById } = await import('../js/preset-systems.js');

  /* ---- 🚨 THE REGRESSION THAT STARTED AS A REAL BUG ---- *
   *
   * The first version of `normalizeRepSpec` ran the number through
   * `clampReps()`, which folds anything above fifteen down to fifteen because
   * a set above fifteen reps is not evidence of a maximum (D5). That is the
   * right rule for a set somebody RECORDED and the wrong one for a number a
   * coach WROTE: Nippard prescribes 20 reps on the machine lateral raise and
   * 15–20 on both calf raises, and the app stored and displayed **15**.
   *
   * 🛑 PUTTING A NUMBER IN A COACH'S MOUTH THAT HE DID NOT SAY is worse than
   * anything D5 protects against, and it failed silently in the one direction
   * nobody would think to check. The D5 gate belongs on the WEIGHT — see the
   * refusals below — never on the words. */
  ok(sr.describeRepSpec(20) === '20 reps',
     '🚨 a prescription of 20 reps reads back as 20 — NOT folded to fifteen by the rep-evidence '
     + 'ceiling, because a prescription is a quotation and not a set anybody performed');
  ok(JSON.stringify(sr.normalizeRepSpec([15, 20])) === '[15,20]',
     'and a 15–20 range keeps both ends');
  ok(sr.repsAreUsable(20) === false,
     '⚠️ while STILL refusing to price it — the ceiling moved onto the weight, it did not go away');

  /* ---- the shape ---- */
  ok(JSON.stringify(sr.normalizeRepSpec(8)) === '[8,8]',
     'a single number is a range of one, so nothing downstream has to ask which shape it was given');
  ok(JSON.stringify(sr.normalizeRepSpec([8, 5])) === '[5,8]',
     '⚠️ an inverted pair is SORTED rather than refused — "8–5 reps" is a transposition with an '
     + 'obvious intent, and dropping a whole workout\'s plan over it would be the worse answer');
  ok(sr.normalizeRepSpec(0) === null && sr.normalizeRepSpec('') === null
     && sr.normalizeRepSpec(null) === null,
     'nothing that is not a rep count becomes one');
  /* 🔄 THE STORED SHAPE IS `{lo, hi}` SINCE 2026-09-27, not `[lo, hi]`.
     Firestore cannot store an array whose elements are arrays, so a pair per
     set made the whole `workouts` document unwritable — see the nested-array
     guard above. `normalizeReps` is the boundary, so this is where the shape
     is pinned; readers still take either form. */
  ok(JSON.stringify(sr.normalizeReps([[3, 5], 8], 4))
       === '[{"lo":3,"hi":5},{"lo":8,"hi":8},{"lo":8,"hi":8},{"lo":8,"hi":8}]',
     'padding repeats the LAST prescription, the same rule `targets` follows');
  ok(sr.normalizeReps([[3, 5], 8], 1).length === 1, 'and truncation drops from the end');
  ok(sr.normalizeReps([[3, 5], 'nonsense'], 2) === null,
     '🛑 one unusable row drops the WHOLE prescription — half a plan is not a plan, and a set '
     + 'quietly given a made-up rep target is the app writing somebody\'s programme for them');

  /* ---- 🚨 the ambiguity `expandRepSpec` exists to resolve ---- */
  ok(JSON.stringify(sr.expandRepSpec([3, 5], 2)) === '[{"lo":3,"hi":5},{"lo":3,"hi":5}]',
     '🚨 `[3, 5]` is ONE range across every set — read the other way it would be set 1 at 3 reps '
     + 'and set 2 at 5, which is a different workout and would fail silently');
  ok(JSON.stringify(sr.expandRepSpec([[8, 8], [5, 5]], 2)) === '[{"lo":8,"hi":8},{"lo":5,"hi":5}]',
     'and a nested list is per-set, which is how Nippard\'s squat and incline press are written');
  /* 🔒 THE INPUT SHAPES ARE UNCHANGED, and that is the half worth pinning: a
     preset still authors `[3, 5]` and `[[8,8],[5,5]]`, and every workout
     already on disk still holds pairs. Only the OUTPUT moved. */
  ok(JSON.stringify(sr.expandRepSpec([{ lo: 8, hi: 8 }, { lo: 5, hi: 5 }], 2))
       === '[{"lo":8,"hi":8},{"lo":5,"hi":5}]',
     '…and a list already in the stored shape round-trips unchanged, which is what makes a '
     + 'second read of the same workout idempotent rather than a rewrite');
  ok(sr.expandRepSpec(null, 3) === null, 'no prescription stays no prescription');

  /* ---- D33: the reserve, and the direction it errs in ---- */
  {
    const max = 275, step = 5;
    const r = sr.weightRangeForReps(10, max, step);
    const { weightForReps } = await import('../js/e1rm.js');
    /* ⚠️ ROUNDED THE SAME WAY THE MODULE ROUNDS, and that is the whole
     * assertion. The first version of this line compared against the RAW
     * failure weight and passed with the reserve set to zero — because
     * `weightRangeForReps` rounds DOWN to the nearest plate, so 200 was
     * "lighter than" 202.7 for reasons that had nothing to do with D33. An
     * assertion that survives the mutation it was written for is weaker than
     * its own sentence (§0.14). */
    const toFailure = Math.floor(weightForReps(max, 10) / step) * step;
    ok(r.high < toFailure,
       '🚨 THE WHOLE POINT OF D33: a prescription read as carrying 1–2 in reserve is priced LIGHTER '
       + `than the same reps taken to failure (${r.high} vs ${toFailure} lb, same rounding). Every `
       + 'assumption here can only take weight OFF the bar, which is what makes it safe to make');
    ok(sr.RIR_LOW === 1 && sr.RIR_HIGH === 2,
       '🔒 and the reserve is 1–2 reps, which is Tim\'s own number and is pinned here because '
       + 'changing it silently changes every prescribed weight in the app (D33)');
    ok(JSON.stringify(r.failureReps) === '[11,12]',
       'so a prescription of 10 asks the curve about 11 and 12 — the prescription plus the reserve, '
       + 'at both ends');
    ok(r.weight === r.low,
       '⚠️ the field gets the BOTTOM of the range — the lightest weight consistent with what the '
       + 'coach asked. The lifter adds to it; the app does not start them above the prescription');
    ok(r.low % step === 0 && r.high % step === 0 && r.low <= r.high, 'both ends land on real plates');
    const fine = sr.weightRangeForReps(10, max, 1);
    ok(fine.low >= r.low,
       'and rounding goes DOWN — a coarser step can only lose weight, never gain it');
  }

  /* ---- what it refuses ---- */
  ok(sr.weightRangeForReps(8, 0, 5) === null && sr.weightRangeForReps(8, null, 5) === null,
     '🛑 no max, no weight — the same refusal `targets` makes, and for the same reason: the max is '
     + 'the lifter\'s OWN best set on that lift, never a cross-muscle estimate');
  ok(sr.repsAreUsable([12, 15]) === false,
     '🛑 "12–15 reps" is refused a weight — at 1–2 in reserve that asks the curve about 13–17, past '
     + 'where D5 says a rep count is evidence of a maximum at all');
  ok(sr.repsAreUsable([6, 8]) === true && sr.repsAreUsable([3, 5]) === true,
     '⚠️ and the low-rep prescriptions ARE priced — so the refusal above is the ceiling doing its '
     + 'job, not the module refusing everything');

  /* ---- the field that is dropped in silence if nobody names it ---- */
  {
    const w = normalizeWorkout({ id: 'w', name: 'W', exercises: [
      { exerciseId: 'x', sets: 3, reps: [[3, 5], [3, 5], [3, 5]] },
    ] });
    /* ⚠️ THE INPUT IS THE LEGACY PAIR SHAPE ON PURPOSE — this is what every
       workout written before 2026-09-27 holds, so it is also the migration
       test: a row read off disk in the old shape comes back in the new one. */
    ok(JSON.stringify(w.exercises[0].reps)
         === '[{"lo":3,"hi":5},{"lo":3,"hi":5},{"lo":3,"hi":5}]',
       '🚨 `reps` survives normalizeWorkout() — the fourth field caught by that function\'s own '
       + 'warning, and for Nippard\'s programme it is very nearly the whole of the plan');
    const grown = normalizeWorkout({ id: 'w', name: 'W', exercises: [
      { exerciseId: 'x', sets: 4, reps: [[3, 5]] },
    ] });
    ok(grown.exercises[0].reps.length === 4,
       '⚠️ and it is reconciled against the set count on every READ, not only when the builder '
       + 'writes it — a restored backup and a copied programme both arrive through here');
  }

  /* ---- Nippard's programme, which is why this exists ---- */
  {
    const nip = presetById('preset-nippard-ppl-2023');
    let carry = 0, priced = 0, bare = 0;
    for (const w of nip.workouts) {
      for (const e of w.exercises) {
        if (e.reps == null) { bare++; continue; }
        carry++;
        const spec = sr.expandRepSpec(e.reps, e.sets);
        ok(Boolean(spec), `"${w.name} / ${e.name}" has a prescription the module can read`);
        if (spec && spec.every((s) => sr.repsAreUsable(s))) priced++;
      }
    }
    ok(carry === 39 && bare === 2,
       `🚨 39 of 41 exercises carry a rep prescription and 2 do not (${carry}/${bare}) — which is `
       + 'Tim\'s whole point: this programme states reps almost everywhere and a percentage once');
    ok(priced > 25,
       `and most of them can be priced (${priced}) — a feature that refused the majority of the `
       + 'programme it was built for would not be worth the fields it adds');
    ok(bare === 2 && nip.workouts.some((w) => w.exercises.some(
      (e) => e.reps == null && /to failure/i.test(e.notes || ''))),
       '🛑 and the two without one are the "single set to failure" exercises — an effort '
       + 'instruction is not a rep target and must never be given a number');
  }

  /* ---- every preset, not just the one that was transcribed ---- */
  for (const p of PRESET_SYSTEMS) {
    for (const w of p.workouts) {
      for (const e of w.exercises) {
        if (e.reps == null) continue;
        ok(Boolean(sr.expandRepSpec(e.reps, e.sets)),
           `"${p.name} / ${w.name} / ${e.name}" has a readable prescription`);
      }
    }
  }

  /* ---- it reaches an account, through the copy ---- */
  await st2.clearAll();
  {
    const { system } = await st2.addPresetSystem(presetById('preset-nippard-ppl-2023'));
    const made = await st2.getWorkouts(system.id);
    const push1 = made.find((w) => w.presetKey === 'push-1');
    const larsen = push1.exercises[1];
    ok(JSON.stringify(larsen.reps) === '[{"lo":10,"hi":10},{"lo":10,"hi":10}]',
       '🚨 a copied programme brings its rep prescription with it, expanded to one per set — the '
       + 'second place `reps` has to be named, and the trap `targets` already fell into once');
    ok(larsen.origin && JSON.stringify(larsen.origin.reps) === JSON.stringify(larsen.reps),
       '⚠️ and the copy records it as what ARRIVED, so a later version of the original can tell a '
       + 'changed prescription from an edited one');
    const legs1 = made.find((w) => w.presetKey === 'legs-1');
    const squat = legs1.exercises[0];
    ok(squat.targets && squat.reps,
       'the Back Squat carries BOTH a percentage and a rep prescription, which is the case the '
       + 'precedence rule in views-session.js exists for — the percentage is the more specific '
       + 'claim and wins, and the reps are still the author\'s words');
  }
  await st2.clearAll();
}


/* ============ LEVEL-AWARE CONVERSIONS — PERCENTILE MATCHING (2026-09-23) ============
 *
 * Open work 13. Tim: *"How one lift translates to another (like machine press to
 * overhead press) changes a lot between beginners and advanced lifters, and the
 * app uses one fixed number."* Machine shoulder press ÷ overhead press is
 * 0.89 · 1.08 · 1.23 · 1.35 · 1.44 by level on Strength Level's own rows; the app
 * applied 1.23 to everybody.
 *
 * 🚨 WALKED THROUGH `buildObservations()`, THE APP'S OWN PATH, so the first two
 * assertions fail on the fixed-ratio code rather than on a missing export: before
 * this change Tim's 55 × 9 read 66 lb of overhead press (under the published
 * Beginner mark of 75) and a novice and an elite machine press converted at the
 * identical 1.23.
 * ================================================================================== */
{
  const { buildObservations } = await import('../js/strength-observations.js');
  const me = await import('../js/muscle-evidence.js');
  const { MUSCLE_LIFTS, percentileFor } = await import('../js/strength-standards.js');
  const { EXERCISE_STANDARDS } = await import('../js/exercise-standards.js');
  const { BUILT_IN_EXERCISES: LIB } = await import('../js/exercises.js');
  const exMapL = new Map(LIB.map((e) => [e.id, e]));
  const lib = (n) => LIB.find((e) => e.name === n);
  const machine = lib('Machine Shoulder Press');
  const walk = (name, sets, sex = 'male', bodyWeights = []) => {
    const ex = lib(name);
    const built = buildObservations({
      sessions: sets.map(([weight, reps], i) => ({
        workoutId: 'w', workoutName: 'W', date: `2026-09-${String(10 + i).padStart(2, '0')}`,
        entries: [{ exerciseId: ex.id, exerciseName: ex.name, sets: [{ weight, reps }] }],
      })),
      benchmarks: [], exMap: exMapL, bodyWeights, today: '2026-09-23', sex,
    });
    return built.byMuscle;
  };
  const ohpBeginner = MUSCLE_LIFTS.Shoulders.anchors.male[0];       // 75
  const machineBeginner = EXERCISE_STANDARDS.get('Machine Shoulder Press').m[0];  // 67

  /* ---- 🚨 TIM'S OWN SET: the contradiction is gone ---- */
  {
    const [o] = walk('Machine Shoulder Press', [[55, 9]]).get('Shoulders');
    ok(o.rawE1rm > machineBeginner,
       `(the premise) his 55 × 9 is a ${o.rawE1rm.toFixed(1)} lb machine max, above the published `
       + `Beginner machine mark of ${machineBeginner}`);
    ok(o.estimate >= ohpBeginner,
       `🚨 AND IT NOW CONVERTS TO ${o.estimate.toFixed(1)} lb OF OVERHEAD PRESS — at or above the `
       + `published Beginner overhead mark (${ohpBeginner}). At the fixed 1.23 it read `
       + `${(o.rawE1rm / 1.23).toFixed(1)}: above Beginner on one page, below it on the other`);
    ok(o.levelMatched === true && o.ratio === 1.23,
       'the observation says it was level-matched, and still carries the table’s own ratio for reference');
  }

  /* ---- 🚨 a novice and an elite machine press convert at DIFFERENT ratios ---- */
  {
    const [nov] = walk('Machine Shoulder Press', [[112, 1]]).get('Shoulders');
    const [eli] = walk('Machine Shoulder Press', [[325, 1]]).get('Shoulders');
    const rN = nov.rawE1rm / nov.estimate, rE = eli.rawE1rm / eli.estimate;
    ok(rE - rN > 0.3,
       `🚨 the novice mark converts at ${rN.toFixed(3)} and the elite mark at ${rE.toFixed(3)} — the `
       + 'published 1.08 → 1.44 drift, not one number for both');
    ok(near(rN, 1.08, 0.03) && near(rE, 1.44, 0.03),
       'and each lands within 0.03 of the ratio Strength Level’s own rows give at that level');
  }

  /* ---- the median lifter does not move, and the percentile is the SAME on both pages ---- */
  {
    const c = me.contributionsFor(machine, { sex: 'male' }).find((x) => x.muscle === 'Shoulders');
    const med = MUSCLE_LIFTS.Shoulders.median.male;
    ok(near(me.toKeyLift(c, 1.23 * med), med, 1e-9),
       '🔒 at the median the conversion IS the table’s 1.23 — only the tails move');
    const prof = { gender: 'male', bodyWeight: 180, compare: { age: 'any' } };
    const pcts = EXERCISE_STANDARDS.get('Machine Shoulder Press').m
      .map((x) => percentileFor(me.toKeyLift(c, x), 'Shoulders', prof));
    const want = [5, 20, 50, 80, 95];
    ok(pcts.every((p, i) => Math.abs(p - want[i]) < 3),
       `🚨 each published machine anchor converts to an overhead press at that anchor’s own `
       + `percentile (${pcts.map((p) => p.toFixed(1)).join(' / ')} against 5 / 20 / 50 / 80 / 95) — `
       + 'one lifter, one verdict on both pages');
    const r400 = 400 / me.toKeyLift(c, 400), r600 = 600 / me.toKeyLift(c, 600);
    ok(near(r400, r600, 1e-9),
       '🛑 past Elite the ratio stops moving: the drift was never measured out there, so it is held, '
       + 'not extrapolated');
  }

  /* ---- the inverse is exact, with a sex and without one ---- */
  {
    for (const sex of ['male', 'female', undefined]) {
      for (const bw of [undefined, 150, 230]) {
        const c = me.contributionsFor(machine, { sex, bodyWeight: bw }).find((x) => x.muscle === 'Shoulders');
        const bad = [30, 81.4, 172, 325, 700].find((x) => !near(me.fromKeyLift(c, me.toKeyLift(c, x)), x, 1e-6));
        ok(bad === undefined,
           `fromKeyLift() undoes toKeyLift() exactly (sex ${sex || 'unknown'}, body weight ${bw || 'none'})`
           + (bad === undefined ? '' : ` — failed at ${bad}`));
      }
    }
  }

  /* ---- 🔒 WHAT KEEPS TODAY'S FIXED NUMBER ---- */
  {
    const noCurve = ['Pull-Up', 'Chest Dip', 'Dumbbell Squeeze Press', 'Single-Leg Romanian Deadlift',
      'Sumo Squat', 'Cable Lateral Raise'];
    for (const n of noCurve) {
      const ex = lib(n);
      const cs = me.contributionsFor(ex, { sex: 'male', bodyWeight: 180 });
      ok(cs.length > 0 && cs.every((c) => !c.level && near(me.toKeyLift(c, 200), 200 / c.ratio, 1e-12)),
         `${n}: no published curve (or a refused one), so it converts at its fixed ratio exactly as before`);
    }
    const dl = me.contributionsFor(lib('Deadlift'), { sex: 'male' });
    ok(dl.filter((c) => c.kind === 'fallback').every((c) => !c.level)
       && dl.find((c) => c.muscle === 'Glutes' && !c.level) && dl.find((c) => c.muscle === 'Back' && c.level),
       'a key lift and every cross-muscle fallback keep their fixed hop; only the direct conversion is matched');
    const [bench] = walk('Barbell Bench Press', [[225, 3]]).get('Chest');
    ok(bench.levelMatched === false && near(bench.estimate, bench.rawE1rm, 1e-12),
       'a key lift is its own key lift — nothing converted, nothing matched');
    ok([...EXERCISE_STANDARDS].every(([n, row]) => lib(n) && lib(n).muscle === row.muscle),
       'every shipped row names a library exercise, filed under the muscle it converts into');
  }

  /* ---- σ: the drift it modelled is no longer charged twice ---- */
  {
    const base = { exerciseName: 'Machine Shoulder Press', quality: 0.35, kind: 'direct', ratio: 1.23 };
    ok(me.sigmaFor({ ...base, levelMatched: true }) < me.sigmaFor(base),
       '🔄 a level-matched reading drops the drift term (it measured exactly the error matching removes)');
    ok(me.sigmaFor({ ...base, levelMatched: true }) > 0.1,
       '⚠️ but keeps the gearing and sourcing terms the drift never measured — a machine is still a machine');
  }
}

/* ================= DOMINANCE — heavier AND longer is better ================
 *
 * 2026-09-20, and it came out of Tim reading his own Back panel: it was led by
 * a Lat Pulldown of 50×6 while an 85×12 three weeks newer contributed nothing.
 * ========================================================================= */
{
  const { buildObservations } = await import('../js/strength-observations.js');
  const { rateMuscle } = await import('../js/muscle-evidence.js');
  const { BUILT_IN_EXERCISES: LIB } = await import('../js/exercises.js');
  const exMap2 = new Map(LIB.map((e) => [e.id, e]));
  const pulldown = LIB.find((e) => e.name === 'Lat Pulldown');
  const sess = (date, weight, reps) => ({
    workoutId: 'w', workoutName: 'Pull', date,
    entries: [{ exerciseId: pulldown.id, exerciseName: pulldown.name, sets: [{ weight, reps }] }],
  });
  const rate = (sessions) => {
    const built = buildObservations({
      sessions, benchmarks: [], exMap: exMap2,
      bodyWeights: [{ date: '2026-08-01', weight: 185 }],
      today: '2026-09-20', sex: 'male',
    });
    return rateMuscle(built.byMuscle.get('Back') || [], 'Back');
  };

  /* ---- 🚨 TIM'S OWN CASE, WHICH IS WHY THIS EXISTS ---- */
  {
    const alone = rate([sess('2026-08-24', 50, 6)]);
    const both = rate([sess('2026-08-24', 50, 6), sess('2026-09-14', 85, 12)]);
    ok(both.estimate > alone.estimate * 1.5,
       `🚨 an 85×12 logged after a 50×6 RAISES the rating instead of being discarded `
       + `(${alone.estimate.toFixed(1)} → ${both.estimate.toFixed(1)} lb). Before this, seat credit `
       + 'was quality × repFactor × recency × fatigue and weight appeared nowhere in it, so doing '
       + 'more reps at more weight could only ever LOSE the seat');
    /* 🔄 REWRITTEN 2026-09-25 — THE TRUNCATION IS GONE AND THESE PIN ITS ABSENCE.
     *
     * Until today the dominated set was REWRITTEN into the dominating set read
     * at the weaker set's rep count, and these assertions pinned that: seated at
     * 85×6, with `performedReps` carrying the 12 for the screen. Tim found what
     * that cost, on a machine shoulder press: *"I did 55x9 … but it estimates
     * that my overhead press 1RM is 57."* The synthetic low-rep row competed
     * against the real set it was made from and WON, because `seatCredit`
     * multiplies by `repFactor` and the ladder rewards low reps.
     *
     * 🛑 SO ADDING A WORSE SET MADE YOU WEAKER — the exact complaint this whole
     * section was built to answer, reintroduced one level down by its own fix.
     * The dominated set is simply DROPPED now; nothing is manufactured. */
    const seat = both.used.find((u) => u.exerciseId === pulldown.id);
    ok(seat.reps === 12 && seat.weight === 85,
       `🚨 the seat is the set he actually did — 85×12 (${seat.weight}×${seat.reps}) — not a `
       + 'synthetic 85×6 assembled from the weight of one set and the rep count of another');
    /* ⚠️ THE LINE ABOVE CHECKS THE LABEL AND THIS ONE CHECKS THE NUMBER, which is
     * the difference a mutation found once: a row can read `reps: 12` while
     * carrying a six-rep value. §0.14's third corollary. */
    const { setE1rm: se } = await import('../js/set-e1rm.js');
    const truncated = se(pulldown, 85, 6, {}).e1rm;
    const whole = se(pulldown, 85, 12, {}).e1rm;
    ok(Math.abs(seat.rawE1rm - whole) < 0.01,
       `🚨 and the NUMBER is its full twelve-rep reading (${seat.rawE1rm.toFixed(1)} lb, not the `
       + `${truncated.toFixed(1)} the six-rep truncation used to give). Rep uncertainty is priced by `
       + 'the measured σ_rep in the blend, which is where it has belonged since 2026-09-20 — not by '
       + 'quietly reading the set short');
    ok(!both.used.some((u) => u.exerciseId === pulldown.id && u.weight === 50),
       '⚠️ and the 50×6 is gone from the pool rather than rewritten — dominance removes a set that '
       + 'another set beats on both axes, which is all it ever needed to do');
    ok(seat.performedReps === undefined && seat.performedDate === undefined,
       '🛑 NOTHING MANUFACTURES AN OBSERVATION ANY MORE. `performedReps`/`performedDate` existed '
       + 'only to paper over the splice — the panel printed "85 × 6" on a day he did 50 × 6 — and '
       + 'with no splice there is nothing to paper over. The READERS stay, for a friend still '
       + 'publishing them from an older build');
  }

  /* ---- 🚨 AND THE HALF NOBODY HAD NOTICED: THE REWRITE LAUNDERED RECENCY ----
   *
   * Found while re-baselining on 2026-09-25, and it is the worse of the two
   * faults. The rewritten row kept the WEAKER set's `date` and took the STRONGER
   * set's weight, so a light recent set inherited an old heavy set's whole
   * estimate **at the recent date**. `recencyWeight` then read it as fresh.
   *
   * 🛑 A STALE PERSONAL BEST REFRESHED ITS OWN RECENCY FOR EVER. On the demo year
   * this was holding three muscles up: Glutes was seated on a Deadlift 335×3 from
   * six weeks earlier, wearing last week's date because a 285×3 had been logged
   * last week. Those muscles fall now, and the fall is the fabrication stopping.
   */
  {
    const heavyOld = sess('2026-07-10', 200, 3);
    const lightNew = sess('2026-09-18', 150, 3);
    const r = rate([heavyOld, lightNew]);
    const seat = r.used.find((u) => u.exerciseId === pulldown.id);
    ok(seat.weight === 200 ? seat.date === '2026-07-10' : true,
       `🚨 a 200×3 stays dated the day it was lifted (${seat.weight}×${seat.reps} on ${seat.date}) — `
       + 'it may not borrow the date of a lighter set at the same rep count');
    ok(!(seat.weight === 200 && seat.date === '2026-09-18'),
       '🛑 and specifically NOT 200 lb wearing the recent set\'s date, which is what the rewrite '
       + 'produced and what let an old PR keep refreshing itself');
  }

  /* ---- 🚨 THE SAME RULE ONE LEVEL UP, AND THE FIRST FIX MISSED IT ---- *
   *
   * Tim reported the rating STILL reading 55×6 after dominance shipped, and he
   * was right: the fix was in the seat comparison only. Each exercise-day is
   * collapsed to one set FIRST, by `betterSameDay`, which is the same
   * `quality × repFactor` with no weight term — so on the day he pulled 85×12
   * he had opened with 65×8, the 8-rep set won the day on rep count, and the
   * heavy set was gone before the seat ever saw it.
   *
   * 🔒 THE GENERAL FORM, AND IT IS WHY THIS TEST EXISTS: **a rule enforced at
   * one of two places that make the same comparison is not enforced.** Both
   * comparisons had to learn it.
   *
   * ⚠️ AND THE DEMO YEAR DOES NOT PRODUCE THIS SHAPE, which is exactly how the
   * half-fix passed every suite while doing nothing on his phone. The golden
   * table did not move when this was fixed. A fixture is needed or there is no
   * cover at all. */
  {
    const sameDay = (date, sets) => ({
      workoutId: 'w' + date, workoutName: 'Pull', date,
      entries: [{ exerciseId: pulldown.id, exerciseName: pulldown.name, sets }],
    });
    const built = buildObservations({
      sessions: [
        sameDay('2026-08-24', [{ weight: 55, reps: 6 }]),
        sameDay('2026-09-14', [{ weight: 65, reps: 8 }, { weight: 75, reps: 10 },
                               { weight: 85, reps: 12 }]),
      ],
      benchmarks: [], exMap: exMap2,
      bodyWeights: [{ date: '2026-08-01', weight: 185 }],
      today: '2026-09-20', sex: 'male',
    });
    const r = rateMuscle(built.byMuscle.get('Back'), 'Back');
    const seat = r.used.find((u) => u.exerciseId === pulldown.id);
    ok(seat.weight === 85,
       `🚨 TIM'S ACTUAL CASE: an 85×12 logged as the THIRD set of a day that opened with 65×8 still `
       + `reaches the rating (seated ${seat.weight}×${seat.reps}). Before this it was discarded by `
       + 'the per-day collapse, one step before the seat, and the rating read the 65×8');
    /* 🔄 2026-09-25 — ~~read at 8 reps~~. The day pass drops the sets the 85×12
     * beats on both axes instead of rewriting them, so the day's winner is the
     * set itself at its own rep count. */
    ok(seat.reps === 12,
       `⚠️ at its own twelve reps (${seat.reps}) — the 65×8 and 75×10 it beats on BOTH axes are `
       + 'dropped from the day, not folded into a synthetic 85×8');
    ok(seat.performedReps === undefined,
       '🛑 and nothing is stamped for the screen, because nothing was spliced');
  }

  /* ---- 🔄 THE CHAIN — AND SINCE 2026-09-25 THERE IS NOTHING TO CHAIN ---- *
   *
   * `dominate()` still runs twice, once per exercise-day and once at the seat.
   * When it REWROTE rows, the second pass could stamp the first pass's own
   * truncation and name a set nobody did (85 × 8 rather than 85 × 12) — quieter
   * than the original fault and the same kind. Dropping is idempotent: a set
   * that survives one pass is unchanged by the next, so the whole class is gone.
   *
   * ⚠️ THE FIXTURE IS KEPT EXACTLY AS IT WAS — heavy day older, short set newer —
   * because it is the shape that made the chain visible, and a fixture retired
   * along with the bug it caught is how the next version of that bug ships. */
  {
    const sameDay = (date, sets) => ({
      workoutId: 'w' + date, workoutName: 'Pull', date,
      entries: [{ exerciseId: pulldown.id, exerciseName: pulldown.name, sets }],
    });
    const built = buildObservations({
      sessions: [
        sameDay('2026-08-24', [{ weight: 65, reps: 8 }, { weight: 85, reps: 12 }]),
        sameDay('2026-09-14', [{ weight: 55, reps: 6 }]),
      ],
      benchmarks: [], exMap: exMap2,
      bodyWeights: [{ date: '2026-08-01', weight: 185 }],
      today: '2026-09-20', sex: 'male',
    });
    const r = rateMuscle(built.byMuscle.get('Back'), 'Back');
    const seat = r.used.find((u) => u.exerciseId === pulldown.id);
    ok(seat.weight === 85 && seat.reps === 12,
       `🚨 the seat is the real 85 × 12 (${seat.weight}×${seat.reps}), reached through two passes `
       + 'of dominance without either one altering it — dropping is idempotent where rewriting '
       + 'compounded');
    ok(seat.date === '2026-08-24' && seat.performedReps === undefined,
       `⚠️ dated the day it was lifted (${seat.date}) with nothing stamped for the screen. The old `
       + 'rewrite would have carried 85 lb onto the newer 55×6\'s date and read it as fresh');
  }

  /* ---- 🛑 THE ASYMMETRY, WHICH IS TIM'S OWN CAVEAT ---- */
  {
    const r = rate([sess('2026-09-10', 100, 3), sess('2026-09-14', 60, 10)]);
    const seat = r.used.find((u) => u.exerciseId === pulldown.id);
    ok(seat.weight === 100 && seat.reps === 3,
       '🛑 heavier but SHORTER does not supersede — *"If the weight was higher but the reps was '
       + 'lower, that\'s not necessarily something we could do."* Neither set dominates, so the '
       + 'ordinary credibility comparison decides and nothing is rewritten');
    ok(seat.performedReps === undefined && seat.performedDate === undefined,
       '⚠️ and an unsuperseded row carries NO performed* fields at all, so the panel falls through '
       + 'to `reps`/`date` — which is what every row in a normal history is, and what every rating '
       + 'published before 2026-09-21 is');
  }

  /* ---- more reps at the SAME weight, and more weight at the SAME reps ---- */
  {
    const same = rate([sess('2026-09-10', 80, 5), sess('2026-09-14', 80, 9)]);
    const seat = same.used.find((u) => u.exerciseId === pulldown.id);
    /* 🔄 2026-09-25 — ~~"read back at its rep count … never worse for having
     * carried on"~~. It was never worse and it was never BETTER: reading the
     * 9-rep set at five reps landed on exactly the number the 5-rep set already
     * gave, so the extra four reps bought nothing at all. **This is Tim's machine
     * shoulder press in miniature** — the case that found it. */
    ok(seat.reps === 9 && seat.weight === 80,
       `🚨 at one weight the LONGER set holds the seat at its own rep count `
       + `(${seat.weight}×${seat.reps}) — carrying on now counts for something`);
    const alone5 = rate([sess('2026-09-10', 80, 5)]);
    ok(same.estimate > alone5.estimate * 1.05,
       `🛑 AND IT IS WORTH MORE THAN THE SHORT SET ALONE (${alone5.estimate.toFixed(1)} → `
       + `${same.estimate.toFixed(1)} lb). This is the assertion that would have caught the fault: `
       + 'the old rule made these two identical, so doing five more reps at the same weight moved '
       + 'the rating by exactly zero');
    const heavier = rate([sess('2026-09-10', 70, 8), sess('2026-09-14', 95, 8)]);
    const s2 = heavier.used.find((u) => u.exerciseId === pulldown.id);
    ok(s2.weight === 95,
       'and at one rep count the heavier set simply wins, which it already did');
  }

  /* ---- 🚨 IT MUST NEVER LOWER A RATING ---- */
  {
    const base = rate([sess('2026-09-01', 70, 8), sess('2026-09-05', 90, 4)]);
    const plus = rate([sess('2026-09-01', 70, 8), sess('2026-09-05', 90, 4),
                       sess('2026-09-14', 95, 10)]);
    ok(plus.estimate >= base.estimate,
       '🚨 adding a set that beats everything already there can only RAISE the rating '
       + `(${base.estimate.toFixed(1)} → ${plus.estimate.toFixed(1)}) — the property the whole rule `
       + 'exists to guarantee, and the one Tim caught the app breaking');
  }

  /* ---- 🛑 AND IT MUST NOT REACH THE TYPO QUARANTINE ---- *
   *
   * The reason this rule is in the seat step and not in buildObservations(). A
   * mistyped 2050 dominates every real set, so an earlier version dragged them
   * all up to its weight — and the day-screen, which works by spotting a set
   * that disagrees with its neighbours, then had nothing left to spot. */
  {
    const typo = rate([sess('2026-09-01', 70, 8), sess('2026-09-05', 85, 6),
                       sess('2026-09-08', 90, 5), sess('2026-09-14', 2050, 5)]);
    const seat = typo.used.find((u) => u.exerciseId === pulldown.id);
    ok(seat.weight !== 2050,
       '🛑 a mistyped 2,050 lb pulldown is still quarantined and does NOT take the seat — the '
       + 'screen runs BEFORE this rule, which is the whole reason it lives where it does');
    ok(typo.estimate < 300,
       `and the rating stays a human number (${typo.estimate.toFixed(1)} lb) rather than the four `
       + 'figures the un-screened set produces');
  }
}


/* ================= σ_rep — the rep count's MEASURED uncertainty ============
 *
 * 2026-09-20. Tim: *"I don't know where the 45% trust is coming from… I want
 * higher-rep counts to count towards the 1RM estimation almost the same as
 * lower-rep counts, unless there is a good amount of data that agrees with each
 * other recorded for that 1RM already, so using the low rep count just adds
 * precision and confidence."*
 * ========================================================================= */
{
  const { repSigma, REP_SIGMA } = await import('../js/rep-sigma.js');
  const { readingSigma, sigmaFor, repFactor: rf } = await import('../js/muscle-evidence.js');

  /* ---- 🚨 IT IS MEASURED, WHICH THE LADDER IT REPLACED WAS NOT ---- *
   *
   * The old `repFactor` asserted 1.00 / 0.95 / 0.85 / 0.70 / 0.45 / 0.25 and
   * NOTHING sourced any of it — no tool fitted it, docs/research.md does not
   * contain it, and its own comment cites the research only for the shape. It
   * was also a staircase: eleven reps was worth 36 % less than ten, and thirteen
   * 44 % less than twelve, on evidence that says "less accurate" rather than
   * "worth half". σ now comes from the disagreement between the seven published
   * formulas in §1.2 (tools/build-rep-sigma.mjs). */
  ok(repSigma(1) === 0,
     '🚨 a ONE-rep set has zero conversion uncertainty — nothing is converted, and the formulas\' '
     + 'raw disagreement at r = 1 is an artefact of how they were fitted rather than doubt');
  {
    let monotone = true;
    for (let r = 2; r <= 15; r++) if (repSigma(r) < repSigma(r - 1)) monotone = false;
    ok(monotone, '⚠️ and σ rises with every rep — more extrapolation is never less doubt');

    /* ⚠️ MEASURED ON THE WEIGHT, NOT ON σ, and the first version of this
     * assertion got that wrong. σ itself jumps 37 % from two reps to three —
     * which sounds alarming and means nothing, because it is 1.6 % rising to
     * 2.2 %. What the ladder's cliffs actually cost a set was WEIGHT, so that is
     * what the smoothness claim has to be about. The key lift is the harshest
     * case, since there σ_rep is nearly the whole of the doubt. */
    const key = { kind: 'direct', standInName: null, ratio: 1, quality: 1,
                  exerciseName: 'Barbell Row' };
    const w = (r) => 1 / Math.pow(readingSigma({ ...key, reps: r }), 2);
    let worstNew = 0;
    let worstOld = 0;
    for (let r = 2; r <= 15; r++) {
      worstNew = Math.max(worstNew, 1 - w(r) / w(r - 1));
      if (rf(r - 1) > 0) worstOld = Math.max(worstOld, 1 - rf(r) / rf(r - 1));
    }
    ok(worstNew < worstOld / 1.8,
       `🔒 ONE EXTRA REP NOW COSTS AT MOST ${(100 * worstNew).toFixed(0)} % of a set's weight, `
       + `against the ladder's ${(100 * worstOld).toFixed(0)} % — and it is spread across every rep `
       + 'rather than concentrated at two invented boundaries with flats between them');
  }
  ok(repSigma(12) > repSigma(8) && repSigma(8) > repSigma(3),
     'a 12-rep set is genuinely less certain than an 8, and an 8 than a 3 — Reynolds (2006) and '
     + 'Mayhew (2008) both find the equations degrade above ten, so the PREFERENCE was never wrong');
  /* 🔄 ~~"the table stops at D5's ceiling"~~ — IT STOPS AT `MAX_MAP_REPS` (25)
   * SINCE 2026-09-23, and the reason it stops THERE is the interesting half:
   * at 30 reps σ is 61.3 %, past `SIGMA_MAX` (0.50), so every set from about 30
   * up would price identically and the pricing would stop being a measurement.
   * The table ending at 25 is a statement, not an omission. */
  ok(REP_SIGMA.size === 25 && repSigma(99) === REP_SIGMA.get(25),
     'the table stops where the clamp makes it meaningless, and does not extrapolate past it');
  /* Rows 1–15 are the same numbers they were before the table was extended —
   * this is what makes "nothing already rated moves" a measurement. */
  ok(repSigma(15).toFixed(5) === '0.09575' && repSigma(8).toFixed(5) === '0.03078'
     && repSigma(1) === 0,
     'and extending it changed no row that already existed');
  /* The seat comparison above 15 is the measured σ ratio rather than a new
   * hand-typed step. Pinned here because `repSigma` is in scope. */
  const rfx = (await import('../js/muscle-evidence.js')).repFactor;
  for (const r of [16, 20, 25]) {
    ok(Math.abs(rfx(r) - 0.25 * (repSigma(15) / repSigma(r)) ** 2) < 1e-12,
       `repFactor(${r}) is 0.25 x (σ15/σ${r})² — derived, not chosen (${rfx(r).toFixed(4)})`);
  }

  /* ---- 🚨 THE BEHAVIOUR HE ASKED FOR, AND IT FALLS OUT OF THE QUADRATURE ---- */
  {
    const keyLift = { kind: 'direct', standInName: null, ratio: 1, quality: 1,
                      exerciseName: 'Barbell Row' };
    const machine = { kind: 'direct', standInName: null, ratio: 1.1, quality: 0.4,
                      exerciseName: 'Machine Row' };
    const w = (o, reps) => 1 / Math.pow(readingSigma({ ...o, reps }), 2);
    const share = (o) => w(o, 12) / w(o, 8);

    ok(share(machine) > 0.8,
       `🚨 ON A LIFT WHOSE CONVERSION IS ALREADY DOUBTFUL, a 12-rep set carries `
       + `${(100 * share(machine)).toFixed(0)} % of an 8-rep set's weight — *"almost the same"*, `
       + 'because the rep count is not what the doubt is about. The old ladder said 53 %');
    ok(share(keyLift) < share(machine) - 0.15,
       `⚠️ AND ON THE KEY LIFT ITSELF it is ${(100 * share(keyLift)).toFixed(0)} % — there the ratio `
       + 'is exact, so σ_rep is nearly all that is left and the low-rep set really does *"just add '
       + 'precision"*. One rule, two answers, which a multiplicative ladder could not express');
    /* ⚠️ ONLY THE MACHINE IS ASSERTED TO DIFFER FROM THE LADDER, and the first
     * version claimed both did. The key lift lands at ~57 % against the ladder's
     * 53 %, which is close — and that is the honest result rather than a
     * failure: where the rep count IS most of the doubt, a measured σ and a
     * hand-drawn ladder happen to agree. The ladder's fault was never that every
     * number was wrong; it was that it gave the SAME answer everywhere. */
    ok(Math.abs(0.45 / 0.85 - share(machine)) > 0.2,
       '🔒 and on the machine it is nowhere near the ladder\'s 53 %, which applied one discount to '
       + 'every exercise alike whether the rest of the estimate was solid or a guess');
  }

  /* ---- the two doubts stay two functions ---- */
  {
    const key = { kind: 'direct', standInName: null, ratio: 1, quality: 1, reps: 10,
                  exerciseName: 'Barbell Row' };
    ok(readingSigma(key) > sigmaFor(key),
       '⚠️ `readingSigma` is strictly larger than `sigmaFor` — the rep term is ADDED to the '
       + 'conversion doubt rather than replacing it');
    ok(sigmaFor({ ...key, reps: 3 }) === sigmaFor({ ...key, reps: 12 }),
       '🔒 and `sigmaFor` itself is untouched by reps, so "the key lift carries no CONVERSION '
       + 'uncertainty" stays true — folding the two together made that sentence false while every '
       + 'caller still read it as true, and a failing test is what insisted on two functions');
  }

  /* ---- 🛑 the preference survives where it belongs ---- */
  ok(rf(3) > rf(12),
     '🛑 `repFactor` still exists and still prefers low reps — it decides which set SPEAKS for an '
     + 'exercise, which is a different question from how much its number is worth in the blend');
}


/* ================= which workout is next ================= */
{
  const { suggestNext, describeSuggestion, agoWords, daysBetween } =
    await import('../js/next-workout.js');

  const SYS = [{ id: 'sA', name: 'Push Pull Legs' }, { id: 'sB', name: 'Upper / Lower' }];
  // In DISPLAY order, which is what store.getWorkouts() returns.
  const PPL = [
    { id: 'wPush', name: 'Push', systemId: 'sA', order: 0, exercises: [] },
    { id: 'wPull', name: 'Pull', systemId: 'sA', order: 1, exercises: [] },
    { id: 'wLegs', name: 'Legs', systemId: 'sA', order: 2, exercises: [] },
  ];
  const sess = (workoutId, date, workoutName) => ({ id: 's' + date, workoutId, workoutName, date });
  const call = (o) => suggestNext({ today: '2026-08-17', systems: SYS, ...o });

  /* ---- the plain case ---- */
  {
    const s = call({ workouts: PPL, sessions: [sess('wPush', '2026-08-15', 'Push')] });
    ok(s && s.workout.id === 'wPull', 'after Push, the next workout is Pull');
    ok(s.reason === 'stalest', 'and it says it chose the workout waited on longest (2026-08-26 rule)');
  }

  /* ---- ⚠️ TIM'S COUNTER-EXAMPLE, 2026-08-26 — the reason the rule changed ----
   * Monday Pull, Tuesday Legs. The old next-in-list rule looked only at the
   * newest session, and on a self-built system with no `order` the list is
   * alphabetical — Legs, Pull, Push — so "after Legs" was Monday's Pull again.
   * The least-recently-done rule answers Push, which is the answer a person
   * gives instantly. */
  {
    const unordered = [
      { id: 'wLegs', name: 'Legs', systemId: 'sA', exercises: [] },
      { id: 'wPull', name: 'Pull', systemId: 'sA', exercises: [] },
      { id: 'wPush', name: 'Push', systemId: 'sA', exercises: [] },
    ];
    const s = call({ workouts: unordered, sessions: [
      sess('wLegs', '2026-08-16', 'Legs'),
      sess('wPull', '2026-08-15', 'Pull'),
      sess('wPush', '2026-08-10', 'Push'),
    ] });
    ok(s && s.workout.id === 'wPush',
       '⚠️ Pull Monday, Legs Tuesday → Push — not Monday\'s Pull again (the bug Tim reported)');
    ok(s.nextDaysSince === 7, `and it knows how long Push has waited (${s.nextDaysSince} days)`);

    // Never-done beats everything — do the thing you have not done.
    const s2 = call({ workouts: unordered, sessions: [
      sess('wLegs', '2026-08-16', 'Legs'),
      sess('wPull', '2026-08-15', 'Pull'),
    ] });
    ok(s2 && s2.workout.id === 'wPush' && s2.nextNeverDone === true,
       'a workout never done at all is the stalest of all');

    // Ties break by rotation order AFTER the last workout done, so a fresh
    // copy of an ORDERED programme still walks the author\'s sequence.
    const s3 = call({ workouts: PPL, sessions: [sess('wPush', '2026-08-15', 'Push')] });
    ok(s3.workout.id === 'wPull',
       'with Pull and Legs both never done, the author\'s order picks Pull — programme order survives as the tie-break');
    ok(s3.daysSince === 2, 'it knows how long ago the last one was');
    ok(s3.lastName === 'Push', 'and what the last one was');
    ok(describeSuggestion(s3) === 'Not done yet.',
       'the caption is one short fact: Pull has never been done (S-02, overhaul 2026-09-27)');
    // The button carries the name, so the sentence under it must not repeat it.
    ok(!/\bPull\b/.test(describeSuggestion(s).replace('Push Pull Legs', '')),
       'the caption does not repeat the name already on the button');
  }

  /* ---- it WRAPS. A rotation's last workout is followed by its first ---- */
  {
    const s = call({ workouts: PPL, sessions: [sess('wLegs', '2026-08-16', 'Legs')] });
    ok(s.workout.id === 'wPush', 'after the last workout it wraps back to the first');
  }

  /* ---- order, not alphabet ---- */
  // The whole feature rests on `order`. Alphabetically these are Legs, Pull,
  // Push, so a suggestion built on names would answer "Push" here and be wrong.
  {
    const s = call({ workouts: PPL, sessions: [sess('wPull', '2026-08-16', 'Pull')] });
    ok(s.workout.id === 'wLegs',
       'the rotation follows programme order, not alphabetical order');
  }

  /* ---- nothing recorded yet ---- */
  {
    const s = call({ workouts: PPL, sessions: [] });
    ok(s.workout.id === 'wPush' && s.isStart, 'with no history it starts at the top of the rotation');
    ok(/First workout/.test(describeSuggestion(s)), 'and says so rather than inventing a last session');
  }

  /* ---- two systems and no history: SAY NOTHING ---- */
  // Guessing which programme somebody meant to start is exactly the
  // confident-and-wrong this app is built against.
  {
    const both = [...PPL, { id: 'wUp', name: 'Upper', systemId: 'sB', order: 0, exercises: [] }];
    ok(call({ workouts: both, sessions: [] }) === null,
       'two systems and no history means no suggestion at all');
    // But one session is enough to know which programme they are on.
    const s = call({ workouts: both, sessions: [sess('wUp', '2026-08-16', 'Upper')] });
    ok(s && s.system.id === 'sB', 'one session picks the system out');
    ok(s.workout.id === 'wUp', 'and a one-workout system suggests itself again');
    ok(s.isOnlyWorkout && /only workout/i.test(describeSuggestion(s)),
       'saying it is the only one, so repeating it does not read as a bug');
  }

  /* ---- trained today: offer, never refuse ---- */
  {
    const s = call({ workouts: PPL, sessions: [sess('wPush', '2026-08-17', 'Push')] });
    ok(s.trainedToday && s.workout.id === 'wPull', 'training today still suggests the next one');
    ok(/already did Push today/.test(describeSuggestion(s)),
       'and says you already trained rather than telling you not to');
    ok(!/rest|too much|don.t/i.test(describeSuggestion(s)),
       'Rule 6: it never scolds — that would be an opinion it has not earned');
  }

  /* ---- a workout deleted after being run ---- */
  // D22 keeps the SESSION when a workout is deleted, so the newest row can point
  // at a workout that no longer exists. Dead-ending there would silence the
  // suggestion permanently for anyone who has ever deleted a workout.
  {
    const s = call({ workouts: PPL, sessions: [
      sess('wGone', '2026-08-16', 'Deleted day'),
      sess('wPush', '2026-08-14', 'Push'),
    ] });
    ok(s && s.workout.id === 'wPull',
       'a session pointing at a deleted workout is skipped, not fatal');
    ok(s.daysSince === 3, 'and the date read is the one it actually used');
  }

  /* ---- sessions handed over in the wrong order ---- */
  {
    const s = call({ workouts: PPL, sessions: [
      sess('wPush', '2026-08-10', 'Push'), sess('wPull', '2026-08-16', 'Pull'),
    ] });
    ok(s.workout.id === 'wLegs', 'the newest session wins whatever order they arrive in');
  }

  /* ---- nothing to suggest from ---- */
  ok(call({ workouts: [], sessions: [] }) === null, 'no workouts means no suggestion');
  ok(call({ workouts: [{ id: 'x', name: 'Loose', systemId: null, exercises: [] }], sessions: [] }) === null,
     'a workout in no system cannot be a rotation');

  /* ---- dates ---- */
  // Parsed as LOCAL midnight. `new Date('2026-08-17')` is UTC and lands on the
  // 16th for anyone west of Greenwich, which would put every suggestion a day
  // out for half the world.
  ok(daysBetween('2026-08-15', '2026-08-17') === 2, 'day arithmetic counts days');
  ok(daysBetween('2026-08-17', '2026-08-17') === 0, 'the same day is zero days');
  ok(daysBetween('2026-02-28', '2026-03-01') === 1, 'and crosses a month end');
  ok(agoWords(0) === 'today' && agoWords(1) === 'yesterday' && agoWords(3) === '3 days ago',
     'recent days are named, not dated');
  ok(agoWords(9) === 'a week ago' && agoWords(21) === '3 weeks ago', 'and longer gaps round to weeks');
  ok(describeSuggestion(null) === '', 'no suggestion describes as nothing, not "undefined"');

  /* ---- it works on a real preset, end to end ---- */
  {
    const { store: st } = await import('../js/store.js');
    const { presetById } = await import('../js/preset-systems.js');
    await st.clearAll();
    const preset = presetById('preset-israetel-floating-split');
    const { system } = await st.addPresetSystem(preset);
    const ws = await st.getWorkouts(system.id);
    const s = suggestNext({
      systems: await st.getSystems(), workouts: await st.getWorkouts(),
      sessions: [sess(ws[0].id, '2026-08-16', ws[0].name)], today: '2026-08-17',
    });
    ok(s.workout.name === 'Legs 1',
       `after Pull 1 the floating split says Legs 1 (${s.workout.name})`);
    await st.clearAll();
  }
}


/* ================= set types: supersets and drop sets ================= */
{
  const st = await import('../js/set-types.js');
  const { store: store2 } = await import('../js/store.js');

  const ex = (id, sets = 3, extra = {}) => ({ exerciseId: id, sets, notes: '', ...extra });

  /* ---- naming ---- */
  ok(st.groupLabel(2) === 'Superset' && st.groupLabel(3) === 'Tri-set' && st.groupLabel(5) === 'Giant set',
     'a block is named for how many exercises are in it');

  /* ---- linking ---- */
  {
    let list = [ex('a'), ex('b'), ex('c')];
    list = st.toggleLink(list, 0);
    ok(st.isLinked(list, 0) && !st.isLinked(list, 1), 'linking joins exactly one boundary');
    ok(st.blocksOf(list).length === 2, 'which makes two blocks out of three exercises');

    // Joining onto an existing block GROWS it — a superset becomes a tri-set
    // rather than splitting into two blocks that happen to be adjacent.
    list = st.toggleLink(list, 1);
    const blocks = st.blocksOf(list);
    ok(blocks.length === 1 && blocks[0].items.length === 3, 'joining again grows it into a tri-set');
    ok(st.groupLabel(blocks[0].items.length) === 'Tri-set', 'and it calls itself a tri-set');

    // Splitting a tri-set in the middle leaves a pair and a single; the single
    // must stop being a group at all.
    const split = st.toggleLink(list, 0);
    ok(st.blocksOf(split).length === 2, 'splitting a tri-set leaves two blocks');
    ok(split[0].group == null, 'and the exercise left on its own is no longer in a group');
    ok(split[1].group != null && split[1].group === split[2].group, 'while the other two stay joined');
  }

  /* ---- joining two blocks merges BOTH of them ---- */
  // Found in review. Stamping the id on only the exercise next to the boundary
  // left the rest of the right-hand block on its old id, so joining two
  // supersets produced [A0 B0 C0 D1] and D — a group of one — was dissolved.
  // Tapping "Superset with next" between two supersets silently un-supersetted
  // the last exercise.
  {
    const g = (n) => (n === undefined ? null : n);
    const four = [ex('a', 3, { group: 0 }), ex('b', 3, { group: 0 }),
      ex('c', 3, { group: 1 }), ex('d', 3, { group: 1 })];
    const joined = st.toggleLink(four, 1).map((e) => g(e.group));
    ok(joined.every((x) => x != null && x === joined[0]),
       `joining two supersets makes ONE block of four, losing nobody (${JSON.stringify(joined)})`);
    ok(st.blocksOf(st.toggleLink(four, 1))[0].items.length === 4,
       'and it is a giant set');

    // The same trap from the other side: a solo joined onto an existing block.
    const solo = st.toggleLink([ex('a'), ex('b', 3, { group: 0 }), ex('c', 3, { group: 0 })], 0);
    ok(st.blocksOf(solo).length === 1 && st.blocksOf(solo)[0].items.length === 3,
       'joining a lone exercise onto a superset grows it to a tri-set');
  }

  /* ---- an orphaned group is not a group ---- */
  // Both save paths drop entries with nothing in them, and the edit form can
  // remove one outright. Either leaves the survivor claiming to be in a
  // superset, and the day view would bracket it alone and label it "Superset" —
  // a false statement about what the user actually did.
  {
    const kept = st.dropOrphanGroups([
      { exerciseId: 'a', group: 0 },
      { exerciseId: 'b', group: 1 }, { exerciseId: 'c', group: 1 },
    ]);
    ok(kept[0].group === undefined, 'an entry left alone in its group loses the group');
    ok(kept[1].group === 1 && kept[2].group === 1, 'while a real pair keeps it');
    ok(st.dropOrphanGroups([]).length === 0 && st.dropOrphanGroups(null).length === 0,
       'and it copes with nothing at all');
  }

  /* ---- the banner only offers members that are IN this round ---- */
  {
    const steps = st.stepsFor([{ sets: 3, group: 0 }, { sets: 1, group: 0 }]);
    ok(steps[0].roundMembers.length === 2, 'round one has both members');
    ok(steps[2].roundMembers.length === 1 && steps[2].roundMembers[0] === 0,
       'and later rounds list only who is still in them — a button to a step that '
       + 'does not exist would do nothing and say nothing');
    ok(steps.every((s) => s.roundMembers.includes(s.entryIndex)),
       'every step is in its own round');
  }

  /* ---- a group of one is never a group ---- */
  {
    // Reached by deleting the other member, which is an ordinary thing to do.
    const orphan = st.normalizeGroups([ex('a', 3, { group: 7 }), ex('b')]);
    ok(orphan[0].group === undefined, 'a group with one member left dissolves');
    // And the same id appearing in two separate runs is two blocks, not one.
    const scattered = st.normalizeGroups([
      ex('a', 3, { group: 1 }), ex('b', 3, { group: 1 }),
      ex('c'), ex('d', 3, { group: 1 }), ex('e', 3, { group: 1 }),
    ]);
    ok(scattered[0].group !== scattered[3].group,
       'the same id in two non-adjacent runs is renumbered into two blocks');
  }

  /* ---- THE WALK. This is what makes a superset a superset ---- */
  {
    let list = [ex('a', 3), ex('b', 3), ex('c', 2)];
    list = st.toggleLink(list, 0);           // a+b supersetted, c on its own
    const steps = st.stepsFor(list);
    const shape = steps.map((s) => `${s.entryIndex}r${s.round == null ? '-' : s.round}${s.restsAfter ? '*' : ''}`);
    ok(shape.join(' ') === '0r0 1r0* 0r1 1r1* 0r2 1r2* 2r-*',
       `a superset alternates A,B,A,B — not all of A then all of B (${shape.join(' ')})`);

    // The rest rule IS the feature. Rest belongs after the last exercise of a
    // round; a timer that fired between them would be telling you to do the
    // opposite of what a superset is.
    ok(steps.filter((s) => s.restsAfter).length === 4,
       'rest comes once per round, plus once for the solo exercise');
    ok(steps[0].restsAfter === false, 'and never in the middle of a round');
    ok(steps[6].round === null && steps[6].restsAfter === true,
       'a solo exercise is still one step that rests after it');
  }

  /* ---- a short member drops out of the later rounds ---- */
  {
    let list = [ex('a', 3), ex('b', 1)];
    list = st.toggleLink(list, 0);
    const steps = st.stepsFor(list);
    ok(steps.length === 4, 'a member planned for fewer sets does not hold up the block');
    ok(steps[0].restsAfter === false && steps[1].restsAfter === true,
       'round one still has two exercises in it');
    ok(steps[2].restsAfter === true,
       'and from round two the remaining exercise rests after each set');
  }

  /* ---- DROP SETS: one drop set is ONE hard set ---- */
  {
    // docs/handbook.md §6 locks this. It is true here BY CONSTRUCTION — drops live
    // inside the set object — so every existing count of `sets.length` keeps
    // counting one without knowing drop sets exist. Flattening them into `sets`
    // would have inflated every volume figure in the app.
    const sets = [
      { weight: 185, reps: 8, minis: [{ weight: 135, reps: 6 }, { weight: 95, reps: 8 }] },
      { weight: 185, reps: 7 },
    ];
    ok(st.hardSetCount(sets) === 2, 'two sets with drops on one of them is TWO hard sets, not four');
    ok(st.miniSetCount(sets) === 4, 'but four mini-sets were actually performed');
    ok(st.minisOf(sets[1]).length === 0 && Array.isArray(st.minisOf(sets[1])),
       'a set with no drops reports an empty array, never undefined');
    ok(st.setTypeLabel({ setType: st.DROP, minis: 2 }) === 'Drop set · 2 drops'
       && st.setTypeLabel({}) === 'Straight sets', 'a set type says what it is in words');
    ok(st.plannedMinis({ setType: st.DROP }) === 1 && st.plannedMinis({}) === 0,
       'a drop set with no count planned means one drop');
    ok(st.plannedMinis({ setType: st.MYO }) === 3,
       'a myo-rep with no count planned means three mini-sets — the usual 3–5');
    ok(st.setTypeLabel({ setType: st.MYO }) === 'Myo-reps · 3 mini-sets',
       'and it calls them mini-sets, not drops');
    ok(st.miniLabel(st.MYO, 2) === 'Mini-set 2' && st.miniLabel(st.DROP, 2) === 'Drop 2',
       'the two nested types name their continuations differently');
    ok(st.isNested(st.DROP) && st.isNested(st.MYO) && !st.isNested(null),
       'both nested types are recognised as nested, and straight sets are not');

    // ⚠️ The stored key was `drops` for the few hours when drop sets were the
    // only nesting type. Records written then must keep working, or the rename
    // silently eats somebody's workout.
    ok(st.minisOf({ weight: 100, drops: [{ weight: 60, reps: 8 }] }).length === 1,
       'a record written under the old `drops` key still reads back');
    ok(st.miniSetCount([{ weight: 100, drops: [{}, {}] }]) === 3,
       'and still counts its mini-sets');

    // ⚠️ AND THE PLAN SIDE OF THE RENAME, WHICH minisOf() DOES NOT COVER.
    // `drops` was the key on BOTH shapes: an array of mini-sets inside a
    // recorded set, and a COUNT on a workout exercise. minisOf() reads the old
    // array; plannedMinis() read only `minis`, so a workout planned with four
    // drops came back as one — the default — and a backup taken in that window
    // restores as a different workout from the one that was saved. Silent, and
    // it looks exactly like the plan having always said one.
    ok(st.plannedMinis({ setType: st.DROP, drops: 4 }) === 4,
       'a workout planned under the old `drops` key keeps its four drops');
    ok(st.plannedMinis({ setType: st.MYO, drops: 5 }) === 5,
       'and the same for myo-rep match sets');
    // `minis` wins where both are present, and an ARRAY under `drops` — the
    // recorded-set shape arriving where a count belongs — falls to the default
    // rather than to NaN.
    ok(st.plannedMinis({ setType: st.DROP, minis: 2, drops: 6 }) === 2,
       'the current key wins where a row carries both');
    ok(st.plannedMinis({ setType: st.DROP, drops: [{}, {}] }) === 1,
       'and a mini-set ARRAY under `drops` is not a count — it falls back to the default');
  }

  /* ---- it SURVIVES a round trip through the store ---- */
  // normalizeWorkout() rebuilds each exercise field by field, so a new field is
  // dropped on every read unless it is named there. That is the exact way this
  // feature could have looked finished and silently done nothing.
  {
    await store2.clearAll();
    const sys = await store2.saveSystem({ name: 'Set types' });
    const exId = BUILT_IN_EXERCISES[0].id;
    const exId2 = BUILT_IN_EXERCISES[1].id;
    await store2.saveWorkout({
      name: 'Grouped', systemId: sys.id,
      exercises: [
        { exerciseId: exId, sets: 3, notes: '', group: 0 },
        { exerciseId: exId2, sets: 3, notes: '', group: 0 },
        { exerciseId: BUILT_IN_EXERCISES[2].id, sets: 3, notes: '', setType: 'drop', minis: 2 },
        { exerciseId: BUILT_IN_EXERCISES[3].id, sets: 3, notes: '', setType: 'myo' },
      ],
    });
    const back = (await store2.getWorkouts(sys.id))[0];
    ok(back.exercises[0].group != null && back.exercises[0].group === back.exercises[1].group,
       'a superset survives being written and read back');
    ok(back.exercises[2].setType === 'drop' && back.exercises[2].minis === 2,
       'and so does a drop set with its drop count');
    ok(back.exercises[3].setType === 'myo' && back.exercises[3].minis === 3,
       'a myo-rep survives too, defaulted to three mini-sets');
    ok(back.exercises[2].group === undefined, 'a solo exercise carries no group');

    // A recorded session keeps its drops, and they do not become extra sets.
    await store2.saveSession({
      workoutId: back.id, workoutName: 'Grouped', date: '2026-08-17',
      entries: [{
        exerciseId: exId, exerciseName: 'x', group: 0,
        sets: [{ weight: 185, reps: 8, minis: [{ weight: 135, reps: 6 }] }],
      }],
    });
    const saved = (await store2.getSessions())[0];
    ok(saved.entries[0].sets.length === 1, 'a recorded drop set is still one set');
    ok(st.minisOf(saved.entries[0].sets[0]).length === 1, 'with its drop kept alongside it');
    ok(saved.entries[0].group === 0, 'and the session remembers it was part of a superset');
    await store2.clearAll();
  }

  /* ---- the presets that document a superset now carry one ---- */
  {
    const { PRESET_SYSTEMS } = await import('../js/preset-systems.js');
    let found = 0;
    for (const p of PRESET_SYSTEMS) {
      for (const w of p.workouts) {
        for (const b of st.blocksOf(w.exercises)) if (b.group != null) found++;
      }
    }
    ok(found >= 2, `ready-made systems can express a superset and at least two do (${found})`);

    // And it survives being copied into an account — the thing that would
    // otherwise flatten somebody else's programme on the way in.
    await store2.clearAll();
    const { presetById } = await import('../js/preset-systems.js');
    const { system } = await store2.addPresetSystem(presetById('preset-nippard-ppl-2023'));
    const push = (await store2.getWorkouts(system.id)).find((w) => w.name === 'Push 1');
    const grouped = st.blocksOf(push.exercises).filter((b) => b.group != null);
    ok(grouped.length === 1 && grouped[0].items.length === 2,
       'copying Nippard\'s Push 1 brings its superset with it');
    await store2.clearAll();

    // THE POINT OF MYO-REPS. Dr. Mike's Floating Split is myo-reps almost end
    // to end, and until they existed it shipped with its structure flattened
    // and a warning saying so. Copying it must now bring them across.
    const iz = await store2.addPresetSystem(presetById('preset-israetel-floating-split'));
    const all = await store2.getWorkouts(iz.system.id);
    const myo = all.flatMap((w) => w.exercises).filter((e) => e.setType === st.MYO);
    ok(myo.length >= 8,
       `Dr. Mike's Floating Split copies in with its myo-reps intact (${myo.length} exercises)`);
    ok(myo.every((e) => e.minis >= 1), 'each with a mini-set count');
    // And the warning no longer claims the structure was stripped out, because
    // it is not — a warning that has stopped being true is worse than none.
    const preset = presetById('preset-israetel-floating-split');
    ok(!/only record straight sets|structure stripped/i.test(preset.warning),
       'and the warning no longer says the structure was removed');
    ok(/CUTTING split/.test(preset.warning),
       'while still leading with what IS still true of it');
    await store2.clearAll();

    // THE SYSTEM SET TYPES WERE BUILT FOR. Chris Bumstead's programme is drop
    // sets, a tri-set and a superset; as a flat list it would have been a list
    // of the exercises in his programme rather than his programme. Copying it
    // has to bring all three across or the feature bought nothing.
    const cb = await store2.addPresetSystem(presetById('preset-bumstead-8day'));
    const cbWorkouts = await store2.getWorkouts(cb.system.id);
    const cbAll = cbWorkouts.flatMap((w) => w.exercises);
    ok(cbAll.filter((e) => e.setType === st.DROP).length === 8,
       `Bumstead copies in with all eight drop sets (${cbAll.filter((e) => e.setType === st.DROP).length})`);

    const cbBlocks = cbWorkouts.flatMap((w) => st.blocksOf(w.exercises)).filter((b) => b.group != null);
    const sizes = cbBlocks.map((b) => b.items.length).sort();
    ok(sizes.join(',') === '2,3',
       `and with one superset and one tri-set intact (blocks of ${sizes.join(' and ')})`);
    ok(cbBlocks.some((b) => st.groupLabel(b.items.length) === 'Tri-set'),
       'the tri-set is recognised as a tri-set');
    await store2.clearAll();

    // ⚠️ A COPY MUST RATE THE SAME AS THE ORIGINAL. Tim, 2026-08-18: the
    // percentage on Explore differed from the same system in his library,
    // because addPresetSystem dropped the programme's own days-per-week and the
    // copy fell back to "one pass a week". Push Pull Legs is three workouts
    // trained six days — as a three-day programme it scores far lower.
    for (const id of ['preset-ppl', 'preset-bumstead-8day', 'preset-arnold-golden-six']) {
      const p = presetById(id);
      const { system } = await store2.addPresetSystem(p);
      const saved = await store2.getSystem(system.id);
      ok(saved.daysPerWeek === p.daysPerWeek,
         `${p.name} copies in carrying its ${p.daysPerWeek} days a week`);
      ok((saved.cycleDays || 0) === (p.cycleDays || 0),
         'and its cycle length, which is what makes an 8-day split an 8-day split');
      await store2.clearAll();
    }
  }
}

/* ================================================================== *
 * ⚠️ trainingForMuscle() counts CALENDAR days, in every timezone
 *
 * The "why progress stalls" numbers on the Goals screen — sets a week and
 * sessions a week on one muscle — are a rate, so they are only as good as the
 * day count underneath them.
 *
 * That day count used to be `Math.floor(localMidnight / 86400000)`, which is a
 * stable index only while the zone's UTC offset stays on one side of zero.
 * Europe/London, Dublin, Lisbon and the Canaries are UTC+0 in winter and UTC+1
 * in summer, so local midnight sits on the same UTC day all winter and on the
 * PREVIOUS one all summer — and the index steps by 0 or 2 across each DST
 * change. Measured before the fix: 28 consecutive training days spanning
 * 29 March 2026 reported a 27-day span and 14.52 sets a week instead of 14.00.
 *
 * Run in a CHILD PROCESS under an explicit TZ. Node cannot restore the system
 * zone once process.env.TZ has been reassigned, so flipping it in-process would
 * silently re-zone every assertion after this one.
 * ================================================================== */
{
  const { execFileSync } = await import('node:child_process');
  const storeUrl = new URL('../js/store.js', import.meta.url).href;
  const exUrl = new URL('../js/exercises.js', import.meta.url).href;
  const probe = `
    const mem = new Map();
    globalThis.localStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
    const { store, trainingForMuscle } = await import(${JSON.stringify(storeUrl)});
    const { BUILT_IN_EXERCISES } = await import(${JSON.stringify(exUrl)});
    const bench = BUILT_IN_EXERCISES.find((e) => e.name === 'Barbell Bench Press');
    // 28 consecutive days of two bench sets, straddling the spring DST change.
    const sessions = [];
    for (let i = 0; i < 28; i++) {
      const d = new Date(Date.UTC(2026, 2, 15) + i * 86400000).toISOString().slice(0, 10);
      sessions.push({ id: 's' + i, workoutId: 'w', workoutName: 'W', date: d,
        entries: [{ exerciseId: bench.id, exerciseName: bench.name,
          sets: [{ weight: 185, reps: 5 }, { weight: 185, reps: 5 }] }] });
    }
    await store.importAll({ sessions });
    const t = await trainingForMuscle('Chest', 28, '2026-04-11');
    console.log(JSON.stringify([t.sessions, t.spanDays, Math.round(t.weeklySets * 100) / 100]));
  `;
  const run = (tz) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', probe],
    { env: { ...process.env, TZ: tz }, encoding: 'utf8' }).trim());

  const london = run('Europe/London');
  ok(london[1] === 28,
     '⚠️ 28 consecutive training days span 28 days in Europe/London too — the clocks going '
     + 'forward must not shorten the window a weekly rate is divided by');
  ok(london[2] === 14,
     'so two sets a day for four weeks is 14 sets a week, not 14.52 — a rate is only as good as '
     + 'the day count under it');

  // Vacuity guard: a zone whose offset never crosses UTC+0 was always right, so
  // the assertions above are about the ZONE rather than about these dates.
  const ny = run('America/New_York');
  ok(JSON.stringify(ny) === JSON.stringify(london),
     'and every zone agrees — a calendar day is not a local instant');
}

/* ==================================================================
 * THE READ CACHE — 2026-08-22
 *
 * Tim reported the nav bar feeling laggy on his iPhone on good signal.
 * Measured: building a screen costs 11-72 ms at 4x CPU throttling, and every
 * tab then asked the backend for whole collections it had already been given —
 * Workouts 5 reads, Goals 7, and `sessions` re-fetched by four of the six. On
 * Firestore each of those is a getDoc that waits for the server even with
 * offline persistence on. It was never Firebase being slow.
 *
 * ⚠️ The dangerous half is not the speed, it is WHICH reads may be cached. This
 * store does read-modify-write everywhere, and serving one of those from a
 * cache means writing a whole collection back from a stale copy — which erases
 * anything changed elsewhere. So: getters cached, mutations never.
 * ================================================================== */
{
  const { store: st, clearReadCache } = await import('../js/store.js');

  // Count trips to real storage, which is what a getDoc would be in the cloud.
  const realGet = localStorage.getItem;
  let hits = [];
  localStorage.getItem = (k) => { hits.push(k); return realGet(k); };
  const readsOf = (c) => hits.filter((k) => k === 'ftrack:v1:' + c).length;

  await st.clearAll();
  clearReadCache();

  hits = [];
  await st.getSessions();
  const firstReads = readsOf('sessions');
  await st.getSessions();
  await st.getSessions();
  ok(firstReads === 1 && readsOf('sessions') === 1,
     `three getSessions() calls hit storage once, not three times (${readsOf('sessions')})`);

  // ⚠️ Fast is worthless if it is wrong. A write must be visible immediately —
  // the cache records what was written rather than waiting to be told.
  const cw = await st.saveWorkout({ name: 'Cache test', exercises: [] });
  await st.saveSession({ workoutId: cw.id, workoutName: 'Cache test', date: '2026-08-22', entries: [] });
  const after = await st.getSessions();
  ok(after.length === 1 && after[0].workoutName === 'Cache test',
     'and a session saved a moment ago is in the very next read, not one refresh later');

  // ⚠️ THE SAFETY PROPERTY. saveSettings is a read-modify-write: it merges a
  // patch into the stored row and writes the whole row back. If it read through
  // the cache, a value changed anywhere else would be silently overwritten.
  await st.saveSettings({ units: 'lbs' });
  await st.getSettings();                       // warm the cache
  const raw = JSON.parse(localStorage.getItem('ftrack:v1:settings'));
  raw[0].gender = 'female';                     // changed behind the store's back
  localStorage.setItem('ftrack:v1:settings', JSON.stringify(raw));
  await st.saveSettings({ units: 'kg' });       // must NOT write from the cached copy
  const merged = JSON.parse(localStorage.getItem('ftrack:v1:settings'))[0];
  ok(merged.units === 'kg' && merged.gender === 'female',
     '⚠️ a read-modify-write reads FRESH — saving units does not erase a field set elsewhere');

  // The rows handed out are a copy of the list, so a caller sorting or
  // splicing them cannot reorder what everybody else is about to be given.
  clearReadCache();
  const listA = await st.getSessions();
  listA.length = 0;
  const listB = await st.getSessions();
  ok(listB.length === 1, 'emptying a returned array does not empty the cache behind it');

  clearReadCache();
  ok((await st.getSessions()).length === 1,
     'and clearing the cache re-reads from storage rather than returning nothing');

  localStorage.getItem = realGet;
}

/* ==================================================================
 * WORKOUT DURATION — the estimate on Record and the minutes on feed cards
 * (Tim, 2026-08-26). The timer he asked for already existed: startedAt and
 * finishedAt are on every session. These pin the read side.
 * ================================================================== */
{
  const { sessionMinutes, roundMinutes, estimateWorkoutMinutes } =
    await import('../js/next-workout.js');

  const s = (mins) => ({
    workoutId: 'w1',
    startedAt: '2026-08-20T10:00:00.000Z',
    finishedAt: new Date(Date.parse('2026-08-20T10:00:00.000Z') + mins * 60000).toISOString(),
  });

  ok(sessionMinutes(s(47)) === 47, 'a session knows how long it took');
  ok(sessionMinutes(s(2)) === null, 'under five minutes is not a workout — dropped');
  ok(sessionMinutes(s(14 * 60)) === null, 'a draft left open overnight is dropped, not averaged in');
  ok(sessionMinutes({ startedAt: 'x', finishedAt: 'y' }) === null, 'garbage stamps are dropped');
  ok(sessionMinutes({}) === null, 'sessions from before finishedAt existed are dropped');

  ok(roundMinutes(47) === 45 && roundMinutes(48) === 50, 'estimates round to the nearest 5 minutes');
  ok(roundMinutes(2) === 5, 'and never below 5');

  const w = { id: 'w1', exercises: [{ sets: 4 }, { sets: 3 }, { sets: 3 }] };
  const none = estimateWorkoutMinutes(w, []);
  ok(none && none.minutes === 30 && none.measured === false,
     `no history falls back to sets × 3 min (${none && none.minutes})`);
  const one = estimateWorkoutMinutes(w, [s(52)]);
  ok(one && one.minutes === 50 && one.measured === true && one.count === 1,
     'one recording replaces the guess with a measurement');
  const many = estimateWorkoutMinutes(w, [s(40), s(45), s(240), s(46)]);
  ok(many && many.minutes === 45,
     `the MEDIAN, so one four-hour outlier cannot drag the estimate (${many && many.minutes})`);
  ok(estimateWorkoutMinutes({ id: 'w2', exercises: [] }, []) === null,
     'a workout with no sets estimates nothing rather than "5 min"');
}

/* ==================================================================
 * GUEST SESSIONS — a name with no account (Open work 0e, guest half)
 *
 * The load-bearing property is SEPARATION: a guest's training is stored in
 * its own collection, so nothing that reads `sessions` — the muscle map, the
 * charts, volume, the social projection — can ever count it as the owner's.
 * These tests pin the separation from both sides, because a one-way check
 * would pass if both reads were accidentally pointed at the same rows.
 * ================================================================== */
{
  const { store: st, clearReadCache } = await import('../js/store.js');
  await st.clearAll();
  clearReadCache();

  const guestRow = await st.saveGuestSession({
    guestName: 'Alex',
    workoutId: 'w1', workoutName: 'Push',
    date: '2026-08-20',
    entries: [{ exerciseId: 'bench', exerciseName: 'Barbell Bench Press',
      sets: [{ weight: 95, reps: 8 }] }],
  });
  ok(Boolean(guestRow.id), 'a guest session gets an id');

  await st.saveSession({
    workoutId: 'w1', workoutName: 'Push', date: '2026-08-21',
    entries: [{ exerciseId: 'bench', exerciseName: 'Barbell Bench Press',
      sets: [{ weight: 185, reps: 5 }] }],
  });

  const mine = await st.getSessions();
  const theirs = await st.getGuestSessions();
  ok(mine.length === 1 && mine[0].entries[0].sets[0].weight === 185,
     '⚠️ the owner\'s sessions do not contain the guest\'s training');
  ok(theirs.length === 1 && theirs[0].guestName === 'Alex' && theirs[0].entries[0].sets[0].weight === 95,
     '⚠️ the guest\'s session is readable, under their name, with their numbers');

  // Newest first, same contract as getSessions.
  await st.saveGuestSession({ guestName: 'Alex', workoutId: 'w1', workoutName: 'Push',
    date: '2026-08-22', entries: [] });
  const sorted = await st.getGuestSessions();
  ok(sorted[0].date === '2026-08-22' && sorted[1].date === '2026-08-20',
     'guest sessions come back newest first');

  // Passing the id back is an UPSERT, not an insert — this is what makes
  // tapping Finish twice after a mid-save failure safe rather than doubling.
  await st.saveGuestSession({ ...guestRow, workoutName: 'Push (edited)' });
  ok((await st.getGuestSessions()).length === 2,
     '⚠️ re-saving with the same id updates in place rather than duplicating');

  await st.deleteGuestSession(guestRow.id);
  ok((await st.getGuestSessions()).length === 1
     && (await st.getSessions()).length === 1,
     'deleting a guest session leaves the owner\'s sessions alone');

  // A backup carries guests, and restore gatekeeps them like sessions: the
  // getter sorts on the date, so a dateless row would crash every read.
  const dump = await st.exportAll();
  ok(Array.isArray(dump.guestSessions) && dump.guestSessions.length === 1,
     'a backup carries guest sessions');
  let refused = null;
  // The row carries an id so the generic id gate cannot be the one that
  // fires — this pins the DATE gate specifically, the field whose absence
  // crashes getGuestSessions()'s sort.
  try { st.inspectBackup({ guestSessions: [{ id: 'g-1', guestName: 'Alex' }] }); }
  catch (e) { refused = e.message; }
  ok(Boolean(refused) && /date/.test(refused),
     `a guest row with no date is refused before anything is written (${refused})`);

  await st.clearAll();
  clearReadCache();
  ok((await st.getGuestSessions()).length === 0, 'clearAll clears guest sessions too');
}


/* ---------- the profile-photo cropper (js/image-crop.js) ----------
 *
 * Tim, 2026-08-26: the old centre-crop cut a square out of the middle of a
 * phone photo and hoped, so a face that was not dead centre became an avatar of
 * somebody's shoulder. What is asserted here is the ONE invariant the editor
 * rests on — the crop square never leaves the image — because the way that
 * fails is a stored avatar with a blank wedge in it, which the round display
 * renders as a broken picture rather than as a choice.
 */
{
  const crop = await import('../js/image-crop.js');

  const b = crop.cropBounds(3000, 4000);
  ok(b.maxSide === 3000, 'zoomed right out, the crop is the whole SHORT edge (3000 of 3000x4000)');
  ok(b.minSide === 750, 'zoomed right in, four times closer and no further');

  // A small image must stay usable rather than having no zoom range at all.
  ok(crop.cropBounds(200, 200).minSide === 64, 'a small photo keeps a 64px floor to zoom into');
  ok(crop.cropBounds(50, 50).minSide === 50, 'a photo smaller than the floor cannot zoom past itself');
  ok(crop.canZoom(3000, 4000) === true && crop.canZoom(50, 50) === false,
     'and the editor is told which of those it is, so the slider can say so');

  // ⚠️ THE INVARIANT, swept rather than sampled. Every zoom, every centre,
  // including centres far outside the image, must produce a rect inside it.
  let escaped = 0, swept = 0;
  for (const [w, h] of [[3000, 4000], [4000, 3000], [640, 640], [200, 300], [51, 90]]) {
    for (let t = 0; t <= 1.0001; t += 0.1) {
      for (const cx of [-9999, -1, 0, w / 3, w / 2, w, w + 9999]) {
        for (const cy of [-9999, 0, h / 2, h, h + 9999]) {
          const r = crop.cropRect(w, h, t, cx, cy);
          swept++;
          if (r.x < 0 || r.y < 0 || r.x + r.side > w || r.y + r.side > h || r.side < 1) escaped++;
        }
      }
    }
  }
  ok(swept > 1000 && escaped === 0,
     `the crop square never leaves the image (${swept} combinations, ${escaped} escapes)`);

  // The sign. Dragging the picture RIGHT shows more of its LEFT, so the crop
  // centre moves left — get this backwards and the photo runs away from the
  // finger, which is the whole feel of the control.
  const mid = crop.panBy(1000, 1000, 0.5, 500, 500, 40, 0, 300);
  ok(mid.cx < 500, 'dragging the photo right moves the crop centre LEFT');
  ok(crop.panBy(1000, 1000, 0.5, 500, 500, 0, 40, 300).cy < 500, 'and the same downward');

  // Dragging is in SOURCE pixels, so the same swipe moves the same amount of
  // picture whatever size the phone rendered the stage at.
  const small = crop.panBy(2000, 2000, 0, 1000, 1000, 30, 0, 300);
  const large = crop.panBy(2000, 2000, 0, 1000, 1000, 60, 0, 600);
  ok(near(small.cx, large.cx, 1e-6), 'a drag is measured in the picture, not in screen pixels');

  // Zooming out at the edge slides back in rather than refusing to move.
  const corner = crop.zoomTo(1000, 1000, 1, 100, 100);
  const out = crop.zoomTo(1000, 1000, 0, corner.cx, corner.cy);
  ok(out.cx === 500 && out.cy === 500, 'zooming out from a corner re-centres rather than jamming');

  // layout() and cropRect() must describe the SAME rectangle, or the circle
  // shows one thing and the saved file is another — the exact complaint the
  // feature exists to fix.
  const FRAME = 300;
  for (const [zoom, cx, cy] of [[0, 1500, 2000], [0.5, 900, 1200], [1, 800, 3200]]) {
    const box = crop.layout(3000, 4000, zoom, cx, cy, FRAME);
    const rect = crop.cropRect(3000, 4000, zoom, cx, cy);
    const srcX = (0 - box.left) / box.scale;
    const srcY = (0 - box.top) / box.scale;
    ok(near(srcX, rect.x, 1.5) && near(srcY, rect.y, 1.5),
       `what the circle frames is what gets cut (zoom ${zoom})`);
    ok(near(FRAME / box.scale, rect.side, 1.5), `and at the same size (zoom ${zoom})`);
  }

  ok(crop.initialCrop(3000, 4000).zoom === 0,
     'a photo opens zoomed right out, showing the most of itself it can');
  const sq = crop.cropRect(4000, 4000, 0, 2000, 2000);
  ok(sq.side === 4000 && sq.x === 0 && sq.y === 0,
     'a square photo zoomed out is the whole photo, so nothing is cropped away by default');
}


/* ---------- the Activity group (docs/activities-plan.md §3 item 1) ----------
 *
 * A group added for the WORDS — "Rock Climbing · Cardio" read as though the app
 * thought a climb was a treadmill. ⚠️ The whole risk of the change is that it
 * splits things off the one shelf the model already refused, so the refusals
 * have to be inherited rather than re-earned. If Activity is missing from
 * either list below, a swim starts counting as training: weekly sets against a
 * muscle, a programme rating that moves, a percentile on a hike. That is D27
 * failing silently, which is the only way it could fail.
 */
{
  const { UNRANKABLE } = await import('../js/strength-standards.js');
  const { weeklyVolume } = await import('../js/volume-map.js');
  const { MUSCLE_GROUPS } = await import('../js/exercises.js');

  ok(MUSCLE_GROUPS.includes('Activity'), 'Activity is a group a user can filter the library by');
  ok(UNRANKABLE.includes('Activity'),
     '⚠️ and it is UNRANKABLE — no published standard turns a 40-minute hike into a percentile');
  ok(UNRANKABLE.includes('Cardio'), 'and Cardio still is too, which the split must not have moved');

  const activities = BUILT_IN_EXERCISES.filter((e) => e.muscle === 'Activity');
  ok(activities.length >= 8, `the things you go and do are on it (${activities.length})`);
  for (const name of ['Running', 'Swimming', 'Rock Climbing', 'Hiking', 'Walking']) {
    ok(activities.some((e) => e.name === name), `  ${name} is an Activity, not a muscle group`);
  }
  // The line between the two shelves is WHERE you do it, so the gym machines
  // must have stayed put — moving them would change what a treadmill interval
  // inside a real workout counts as.
  ok(byName('Treadmill Run').muscle === 'Cardio', 'a treadmill is still Cardio — it is training');
  ok(byName('Rowing Machine').muscle === 'Cardio', 'and so is the rower');

  // ⚠️ THE ONE THAT MATTERS. Driven through the real function rather than read
  // off the NO_VOLUME set, because the set being right is not the same claim as
  // the volume model consulting it.
  const exMap = new Map(BUILT_IN_EXERCISES.map((e) => [e.id, e]));
  const sum = (m) => [...m.values()].reduce((a, v) => a + v, 0);
  const swimId = byName('Swimming').id;
  const climbId = byName('Rock Climbing').id;
  const total = sum(weeklyVolume([{
    name: 'Sunday', exercises: [{ exerciseId: swimId, sets: 3 }, { exerciseId: climbId, sets: 3 }],
  }], exMap, 1));
  ok(total === 0, '⚠️ six sets of swimming and climbing produce ZERO weekly volume on every muscle');

  // ⚠️ VACUITY GUARD. The zero above proves nothing unless the identical call
  // shape counts a real lift — and the first version of this test got the
  // signature wrong, totalled zero for the bench press too, and would have
  // shipped as a pass. That is the whole reason this line exists.
  const liftedTotal = sum(weeklyVolume([{
    name: 'Sunday', exercises: [{ exerciseId: byName('Barbell Bench Press').id, sets: 3 }],
  }], exMap, 1));
  ok(liftedTotal > 0,
     `and the same call counts three sets of bench (${liftedTotal.toFixed(1)}), so the zero is a result`);

  // ⚠️ REP NORMALISATION MUST NEVER REACH AN ACTIVITY — activities-plan §3
  // item 3. It holds today because canNormalize() demands both a weight and a
  // reps field and a distance/time exercise has neither, so this is a
  // by-construction guarantee rather than a check somewhere. Pinned anyway:
  // the way it would break is somebody relaxing that condition for a reason
  // that has nothing to do with running, and a mile does not have a one-rep max.
  for (const name of ['Running', 'Swimming', 'Rock Climbing', 'Hiking']) {
    const ex = byName(name);
    ok(canNormalize(ex, { bodyWeight: 180 }) === false,
       `  ${name} is never converted to an equivalent load`);
  }
  ok(canNormalize(byName('Barbell Bench Press'), {}) === true,
     'while an ordinary lift still is, so the four above are a result and not a broken call');
}


/* ---------- importing a file from another app (js/import-file.js) ----------
 *
 * docs/integrations-plan.md Phase 1. ⚠️ NOTHING HERE HAS EVER SEEN A REAL
 * EXPORT FILE from Strava, MacroFactor or anyone else — the column names come
 * from published documentation. So what is asserted is not "we parse Strava
 * correctly", which would be a claim this project cannot back. It is the three
 * things that would corrupt somebody's history SILENTLY if they were wrong:
 * the date order, the weight unit, and whether importing twice duplicates.
 */
{
  const imp = await import('../js/import-file.js');

  /* --- CSV, the boring part that breaks everything downstream --- */
  const csv = imp.parseCSV('a,b,c\ntwo,"two, with comma",3\n4,"say ""hi""",6\n');
  ok(csv.length === 3, 'a header and two rows');
  ok(csv[1][1] === 'two, with comma',
     '⚠️ a comma INSIDE quotes is one field — splitting on "," shifts every column after it');
  ok(csv[2][1] === 'say "hi"', 'and an escaped quote comes back as one quote');
  ok(imp.parseCSV('﻿date,x\n2026-01-01,1\n')[0][0] === 'date',
     'a leading BOM is stripped — Excel writes one and it corrupts the first header');
  ok(imp.parseCSV('a,b\r\n1,2\r\n').length === 2, 'CRLF line endings read the same as LF');

  /* --- finding the columns --- */
  const cols = imp.detectColumns(['Activity Date', 'Activity Name', 'Distance', 'Moving Time', 'Elapsed Time']);
  ok(cols.date === 'Activity Date' && cols.name === 'Activity Name', 'headers are matched by name');
  ok(cols.duration === 'Moving Time',
     '⚠️ moving time wins over elapsed time — they are different numbers and a pace needs the first');
  ok(imp.detectColumns(['DATE', 'weight_kg']).date === 'DATE',
     'matching ignores case and punctuation');

  /* --- ⚠️ THE DATE ORDER. This is the one that would be wrong silently. --- */
  ok(imp.readDate('2026-08-26') === '2026-08-26', 'ISO is read as ISO');
  ok(imp.readDate('2026-08-26T10:17:33Z') === '2026-08-26', 'and an ISO timestamp keeps its day');
  ok(imp.readDate('Aug 26, 2026, 10:17:33 AM') === '2026-08-26', 'a named month cannot be ambiguous');
  ok(imp.readDate('26 Aug 2026') === '2026-08-26', 'in either order');
  ok(imp.readDate('26/08/2026') === '2026-08-26',
     '26/08 can only be day-first, because there is no 26th month, so it resolves without asking');
  ok(imp.readDate('08/26/2026') === '2026-08-26', 'and 08/26 can only be month-first');
  // The one that matters: both numbers under 13, so the cell cannot say.
  ok(imp.readDate('03/04/2026').ambiguous === true,
     '⚠️ 03/04/2026 REFUSES to resolve itself — it is 3 April or 4 March and nothing says which');
  ok(imp.readDate('03/04/2026', 'dmy') === '2026-04-03', 'told day-first, it is 3 April');
  ok(imp.readDate('03/04/2026', 'mdy') === '2026-03-04', 'told month-first, it is 4 March');

  // A whole column can usually settle it, and must say so honestly when it cannot.
  ok(imp.dateOrderOf(['03/04/2026', '26/08/2026']) === 'dmy',
     'one unambiguous cell settles the order for the whole column');
  ok(imp.dateOrderOf(['03/04/2026', '08/26/2026']) === 'mdy', 'and the other way');
  ok(imp.dateOrderOf(['03/04/2026', '05/06/2026']) === 'ambiguous',
     '⚠️ a column with no evidence in it reports ambiguous rather than picking one');
  ok(imp.dateOrderOf(['2026-01-01']) === 'none', 'and ISO dates need no ruling at all');

  /* --- durations and distances --- */
  ok(imp.readDuration('1:23:45') === 5025, 'h:mm:ss');
  ok(imp.readDuration('23:45') === 1425, 'mm:ss');
  ok(imp.readDuration('1800') === 1800, 'a bare number is seconds');
  ok(imp.readDuration('30', 'minutes') === 1800, 'unless the header said minutes');
  ok(Math.abs(imp.toMiles(5, 'km') - 3.106855) < 0.001, '5 km is 3.11 miles');
  ok(Math.abs(imp.toMiles(5000, 'm') - 3.106855) < 0.001, 'and 5000 m is the same distance');
  ok(imp.distanceUnitOf('Distance (km)') === 'km' && imp.distanceUnitOf('distance_mi') === 'mi',
     'the unit is read from the column header');

  /* --- ⚠️ THE WEIGHT UNIT, which is the other silent corruption --- */
  const wcols = { date: 'date', weight: 'weight' };
  const wrecs = [{ date: '2026-08-01', weight: '75' }];
  const noUnit = imp.readWeights(wrecs, wcols, {});
  ok(noUnit.needsUnit === true && noUnit.rows.length === 0,
     '⚠️ a weight column with no unit in its name imports NOTHING and asks — 75 kg read as 75 lb '
     + 'would record somebody at a third of their real weight');
  const asKg = imp.readWeights(wrecs, wcols, { weightUnit: 'kg' });
  ok(Math.abs(asKg.rows[0].weight - 165.35) < 0.02, 'told kg, 75 becomes 165.3 lbs');
  const asLb = imp.readWeights(wrecs, wcols, { weightUnit: 'lb' });
  ok(asLb.rows[0].weight === 75, 'told lbs, 75 stays 75 — everything is stored in pounds');
  ok(imp.readWeights([{ date: '2026-08-01', weight: '7' }], wcols, { weightUnit: 'lb' })
     .problems.implausible === 1,
     'a 7 lb body weight is refused rather than rewriting every pull-up on that day');

  /* --- ⚠️ RE-IMPORTING THE SAME FILE MUST NOT DOUBLE ANYTHING --- */
  const acols = { date: 'Date', name: 'Name', distance: 'Distance', duration: 'Time' };
  const arecs = [
    { Date: '2026-08-01', Name: 'Morning Run', Distance: '3.1', Time: '28:00' },
    { Date: '2026-08-03', Name: 'Swim', Distance: '', Time: '35:00' },
    { Date: '2026-08-04', Name: 'Nothing', Distance: '', Time: '' },
  ];
  // ⚠️ A bare "Distance" header does not say its unit, so nothing is read until
  // the caller says which. Strava exports kilometres; reading them as miles
  // makes every run 61 % long, silently. Caught by driving a Strava-shaped file
  // through the screen, not by reading the code.
  const noUnit2 = imp.readActivities(arecs, acols, {});
  ok(noUnit2.needsDistanceUnit === true && noUnit2.rows.length === 0,
     '⚠️ an unlabelled distance column imports NOTHING and asks, exactly like weight does');
  ok(imp.readActivities(arecs, { ...acols, distance: 'Distance (km)' }, {}).rows.length === 2,
     'while a header that names its unit needs no question');
  const asKm = imp.readActivities(arecs, acols, { distanceUnit: 'km' });
  ok(Math.abs(asKm.rows[0].entries[0].sets[0].distance - 1.93) < 0.02,
     'and 3.1 km comes in as 1.93 miles, not 3.1');
  const first = imp.readActivities(arecs, acols, { distanceUnit: 'mi' });
  ok(first.rows.length === 2, 'two readable activities');
  ok(first.problems.empty === 1, 'and a row recording neither a distance nor a time is skipped');
  const again = imp.readActivities(arecs, acols, { distanceUnit: 'mi' });
  ok(first.rows[0].id === again.rows[0].id,
     '⚠️ the SAME row produces the SAME id every time — this is what makes a re-import an upsert');
  ok(first.rows[0].id !== first.rows[1].id, 'and two different rows do not collide');

  const keyOf = (r) => `${r.date}|${(r.workoutName || '').toLowerCase()}`;
  const plan = imp.planImport(first.rows,
    [{ id: first.rows[0].id, date: '2026-08-01', workoutName: 'Morning Run' }], keyOf);
  ok(plan.fresh.length === 1 && plan.repeat === 1,
     'importing the same export twice adds only what is new');
  ok(imp.planImport(first.rows, [], keyOf).fresh.length === 2,
     'and a first import brings everything in');

  // Something logged by hand on the same day is FLAGGED, not silently dropped —
  // whether it is the same session is the user's call, not the parser's.
  const collide = imp.planImport(first.rows,
    [{ id: 'typed-by-hand', date: '2026-08-01', workoutName: 'morning run' }], keyOf);
  ok(collide.collides === 1 && collide.fresh.length === 2,
     'a same-day same-name record already there is counted and reported, not dropped');

  /* --- an imported activity is exactly what the quick log writes (D27) --- */
  const row = first.rows[0];
  ok(!row.workoutId,
     '⚠️ an imported activity has NO workoutId, so the rotation suggestion skips it');
  ok(row.entries.length === 1 && row.entries[0].sets.length === 1,
     'one entry, one set — the shape every existing screen already reads');
  ok(row.entries[0].sets[0].time === 1680 && row.entries[0].sets[0].distance === 3.1,
     'carrying the time and distance that were in the file');

  /* --- the batch write, which is the other half of "import twice is safe" --- */
  const { store: ist, clearReadCache: iclear } = await import('../js/store.js');
  await ist.clearAll();
  iclear();
  const r1 = await ist.importRows('sessions', first.rows);
  ok(r1.added === 2 && r1.replaced === 0, 'a first import adds both activities');
  const r2 = await ist.importRows('sessions', again.rows);
  ok(r2.added === 0 && r2.replaced === 2,
     '⚠️ and importing the identical file again REPLACES rather than adding — no doubled training');
  iclear();
  ok((await ist.getSessions()).length === 2, 'so the account still holds two sessions, not four');

  // Weigh-ins merge by DAY, because this store has always kept one per day.
  const w1 = await ist.importRows('bodyWeight', [
    { id: 'imp_bw_a', date: '2026-08-01', weight: 180 },
    { id: 'imp_bw_b', date: '2026-08-02', weight: 181 },
  ]);
  ok(w1.added === 2, 'two weigh-ins on two days');
  const w2 = await ist.importRows('bodyWeight', [{ id: 'imp_bw_c', date: '2026-08-01', weight: 179 }]);
  ok(w2.replaced === 1 && w2.added === 0,
     '⚠️ a second reading on a day already recorded REPLACES it — one weigh-in per day, as always');
  iclear();
  const bws = await ist.getBodyWeights();
  ok(bws.length === 2, 'so there are still two days');
  ok(bws.find((b) => b.date === '2026-08-01').id === 'imp_bw_a',
     'and the original row keeps its id, so nothing pointing at it is orphaned');
  await ist.clearAll();
  iclear();
}

/* ================= ⚠️ THE SAME EXERCISE TWICE IN ONE SESSION =================
   Fixed 2026-08-28. Four readers did `entries.find(e => e.exerciseId === id)`
   and stopped at the first hit, so a second entry for the same exercise was
   invisible to the chart, to the modal rep count and to the pre-fill.

   ⚠️ REACHABLE THROUGH THE SWAP, not through the editor. The workout editor
   refuses a duplicate outright; the runner splits an entry when sets are
   already logged, so swapping away from a lift and back again — the machine
   was taken, then it freed up — leaves two entries under one exerciseId.

   The shape below is exactly what that leaves behind:
     Leg Press  2 sets   (what you managed before the machine was taken)
     Hack Squat 1 set    (what you did instead)
     Leg Press  2 sets   (heavier, once it freed up)                          */
{
  const { store: st, seriesForExercise: series2, weightRepObservations: obs2 }
    = await import('../js/store.js');
  await st.clearAll();

  const press = byName('Leg Press');
  const hack = byName('Hack Squat');
  const swapped = {
    workoutId: 'wSwap', workoutName: 'Legs', date: '2026-09-01',
    entries: [
      { exerciseId: press.id, exerciseName: press.name, sets: [{ weight: 300, reps: 10 }, { weight: 300, reps: 9 }] },
      { exerciseId: hack.id, exerciseName: hack.name, sets: [{ weight: 200, reps: 8 }] },
      { exerciseId: press.id, exerciseName: press.name, sets: [{ weight: 360, reps: 6 }, { weight: 360, reps: 5 }] },
    ],
  };
  await st.saveSession(swapped);

  const sets = await obs2(press.id, 'workout');
  ok(sets.length === 4,
     `every set of both entries is an observation (${sets.length}) — the second entry used to vanish`);
  ok(sets.filter((o) => o.weight === 360).length === 2,
     'including the two heavy sets, which came after the swap back');

  const pts = await series2(press.id, 'weight', 'workout');
  ok(pts.length === 1 && pts[0].value === 360,
     `the day's best set is the best across BOTH entries (${pts[0] && pts[0].value}), not the first entry's 300`);

  // ⚠️ LAST rather than first. The pre-fill answers "what did you do on this
  // lift last time", and the first entry is the two sets you gave up on.
  const pre = await st.lastSetsFor('wSwap', press.id);
  ok(pre && pre.length === 2 && pre[0].weight === 360,
     `the pre-fill reads the entry you FINISHED (${pre && pre[0].weight}), not the abandoned stub`);

  // The other exercise in the session is untouched by any of this.
  const hackObs = await obs2(hack.id, 'workout');
  ok(hackObs.length === 1 && hackObs[0].weight === 200, 'an exercise logged once still reads once');

  /* ---------- progression sees the same thing ---------- */
  const { historyFor } = await import('../js/progression.js');
  const hist = historyFor([swapped], { exerciseId: press.id, workoutId: 'wSwap' });
  ok(hist.length === 1 && hist[0][0].weight === 360,
     `progression reads one row per session, and it is the finished entry (${hist[0][0].weight})`);

  /* ---------- and the muscle map was never wrong here ----------
     It walks every entry in order, because it has to for the fatigue
     discount. Asserted so a later refactor cannot quietly regress it to the
     `.find()` shape the other four had.                                     */
  const { muscleStrength } = await import('../js/store.js');
  await st.saveSettings({ gender: 'male', birthYear: 1994, units: 'lbs' });
  await st.logBodyWeight(180, '2026-09-01');
  const quads = (await muscleStrength()).muscles.get('Quads');
  const lp = quads && quads.contributors.find((c) => c.exerciseName === 'Leg Press');
  ok(lp && lp.weight === 360,
     `the leg press contributes its heaviest set (${lp && lp.weight}), which lives in the third entry`);
  // ⚠️ The sharpest evidence that the walk is ordered rather than grouped: the
  // set is charged for the two leg-press sets AND the hack squat that came
  // before it — 3 sets of prior Quads volume, not 0 and not 2.
  ok(lp && lp.priorVolume === 3,
     `and it is charged for everything done before it in the session (${lp && lp.priorVolume} sets)`);

  await st.clearAll();
}

/* ================= research data (the Research tab, 2026-08-28) ============
   js/research-data.js — Harbo 2012's measured means, normalised. The numbers
   here are transcribed from a published table, so what a test can catch is
   the ARITHMETIC (normalisation, ranges) and the honesty properties (peak is
   100, nothing extrapolated past the measured bands, no invented groups). */
{
  const rd = await import('../js/research-data.js');
  const { ageCoefficient } = await import('../js/strength-standards.js');

  for (const g of ['male', 'female']) {
    const series = rd.ageStrengthSeries(g);
    ok(series.length === 8, `${g}: eight muscle groups, no more — Chest/Back/Traps are refused, not faked`);
    ok(series.every((s) => Math.max(...s.points.map((p) => p.pct)) === 100),
       `${g}: every group's strongest band reads exactly 100%`);
    ok(series.every((s) => s.points.length === 6), `${g}: six measured bands per group`);
    const ages = series[0].points.map((p) => p.age);
    ok(ages[0] === rd.AGE_BANDS[g][0] && ages[5] === rd.AGE_BANDS[g][5],
       `${g}: the x range is the measured band means (${ages[0]}–${ages[5]}), not the study's extreme individuals`);
  }
  ok(rd.NOT_COVERED.join() === 'Chest,Back,Traps', 'the refused groups are exactly the unmeasured ones');

  // Spot-checks against the paper's Table 5 (male): Quads 146 Nm at ~74 over
  // a 215 peak; Shoulders peak in the SECOND band (67 at ~34), which is the
  // kind of shape one shared curve cannot produce and is why this source.
  const male = rd.ageStrengthSeries('male');
  const quads = male.find((s) => s.muscle === 'Quads');
  ok(near(quads.points[5].pct, 67.9, 0.1), `oldest Quads band is 146/215 = 67.9% (${quads.points[5].pct})`);
  const sh = male.find((s) => s.muscle === 'Shoulders');
  ok(sh.points[1].pct === 100 && sh.points[0].pct < 100,
     '⚠️ Shoulders peak in the 30s band, not the 20s — a per-group shape, the whole point of the chart');

  // The app's grading curve: flat 100 through the 23–40 plateau, lower after.
  const ref = rd.appGradingCurve(ageCoefficient, 24, 74);
  ok(ref.length === 51, 'one reference point per year of the measured range');
  ok(ref.find((p) => p.age === 30).pct === 100 && ref.find((p) => p.age === 24).pct === 100,
     'the plateau reads 100%');
  ok(ref.find((p) => p.age === 74).pct < ref.find((p) => p.age === 55).pct,
     'and it declines with age after it');
}

/* ================= publish follows the data (2026-08-28) =================
   Source-pinned because schedulePublish and the boot heal need the remote
   backend, which no test here can stand up. The pure brain (needsRepublish)
   is fully tested in social.test.mjs; these pin the WIRING — the half whose
   absence let Autumn's published muscle map freeze at connection time. */
{
  const { readFileSync } = await import('node:fs');
  const st = readFileSync(new URL('../js/store.js', import.meta.url), 'utf8');
  for (const fn of ['saveSession', 'deleteSession', 'saveBenchmark', 'deleteBenchmark',
                    'logBodyWeight', 'deleteBodyWeight', 'importRows']) {
    const body = st.slice(st.indexOf(`async ${fn}(`), st.indexOf(`async ${fn}(`) + 2200);
    ok(body.includes('schedulePublish()'),
       `${fn} schedules a publish — friends' copies follow the data now`);
  }
  ok(!st.slice(st.indexOf('async saveGuestSession(')).slice(0, 700).includes('schedulePublish'),
     "and saveGuestSession does NOT — a guest's training is never published as the owner's");
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  ok(app.includes('social.healStalePublish()'),
     '⚠️ boot heals stale projections — the repair for accounts that trained before this wiring existed');
}

/* ================= the research topics (2026-08-30) =====================
   Tim: "before we put anything on here, we need to be confident… it's also
   important for this to be readable and understandable for the user, so make
   sure it doesn't get too wordy."

   ⚠️ BOTH HALVES OF THAT ARE ASSERTED HERE, and the second half is the one
   no other assertion can catch. Every check anybody would naturally write on
   this content checks something is PRESENT — a source, a caveat, a
   confidence — and none of them can see prose piling back up over the next
   six sessions. The word budgets are the muscle panel's 40-word cap applied
   to a screen that will be edited far more often than that one. */
{
  const rt = await import('../js/research-topics.js');
  const { TOPICS, SOURCES, CONFIDENCE, CONFIDENCE_ORDER, citedSourceKeys,
    topicSources, topicWordCount } = rt;

  ok(TOPICS.length >= 8, `${TOPICS.length} topics`);
  ok(new Set(TOPICS.map((t) => t.id)).size === TOPICS.length, 'topic ids are unique');

  // Tim's brief, item by item — each of his questions has a home.
  for (const id of ['growth-vs-strength', 'free-weights-vs-machines', 'warmup-and-stretching',
                    'time-of-day', 'misconceptions', 'failure-and-rir', 'sets-and-reps']) {
    ok(TOPICS.some((t) => t.id === id), `Tim asked for it and it is here: ${id}`);
  }

  for (const t of TOPICS) {
    ok(CONFIDENCE_ORDER.includes(t.confidence),
       `${t.id}: confidence is one of the three declared levels`);
    ok(Boolean(t.question && t.lead && t.answer), `${t.id}: has a question, a lead and an answer`);
    // ⚠️ EVERY topic admits a limit. A topic with nothing to admit is a topic
    // nobody checked — and this app's whole credibility is not overclaiming.
    ok(Boolean(t.caveat) && t.caveat.length > 40, `${t.id}: states its own limit`);
    ok(t.points.length >= 3, `${t.id}: at least three specifics`);
    // ⚠️ AND EVERY CLAIM CARRIES A SOURCE. This is the assertion that stops
    // somebody adding a plausible sentence they read somewhere.
    for (const [i, p] of t.points.entries()) {
      ok(Array.isArray(p.sources) && p.sources.length > 0,
         `${t.id}: point ${i + 1} cites something`);
      ok((p.sources || []).every((k) => SOURCES[k]),
         `${t.id}: point ${i + 1} cites a source that is actually defined`);
    }
  }

  // Word budgets. Answers get two sentences, a whole topic gets a screen.
  for (const t of TOPICS) {
    const answerWords = t.answer.trim().split(/\s+/).length;
    ok(answerWords <= 45, `${t.id}: the answer is ${answerWords} words (cap 45)`);
    const total = topicWordCount(t);
    ok(total <= 260, `${t.id}: ${total} words in total (cap 260)`);
    for (const [i, p] of t.points.entries()) {
      const w = `${p.myth || ''} ${p.text}`.trim().split(/\s+/).length;
      ok(w <= 48, `${t.id}: point ${i + 1} is ${w} words (cap 48)`);
    }
  }

  // Sources: defined once, cited by key, and every URL is a real https link.
  for (const [k, s] of Object.entries(SOURCES)) {
    ok(Boolean(s.label), `source ${k} has a label`);
    ok(!s.url || /^https:\/\/\S+$/.test(s.url), `source ${k}'s link is a plain https URL`);
    // `n` is what the study covered. "13 studies, 1,016 people" and "one trial
    // of 12 undergraduates" read identically once both are called "research".
    ok(Boolean(s.n), `source ${k} says what it actually covered`);
  }
  const cited = citedSourceKeys();
  ok(cited.length >= 15, `${cited.length} distinct sources cited`);
  const unused = Object.keys(SOURCES).filter((k) => !cited.includes(k));
  ok(unused.length === 0, `no source is defined and left uncited (${unused.join(', ') || 'none'})`);
  ok(Object.values(SOURCES).filter((s) => s.url).length === Object.keys(SOURCES).length,
     'every source resolved to a link that was opened during the pull');

  // topicSources dedupes and preserves first-use order — the source line under
  // a topic must not print the ACSM stand four times.
  const g = TOPICS.find((t) => t.id === 'growth-vs-strength');
  const gs = topicSources(g);
  ok(new Set(gs.map((s) => s.key)).size === gs.length, 'a topic lists each source once');
  ok(gs[0].key === 'lopez2021', 'and in the order the topic first uses them');

  /* ⚠️ THE THREE CLAIMS THAT WOULD BE WORST TO GET BACKWARDS, pinned as text.
     Each is a place where the popular version of the finding is the OPPOSITE
     of the finding, so a well-meaning edit is exactly how they would flip. */
  const text = (id) => {
    const t = TOPICS.find((x) => x.id === id);
    return `${t.answer} ${t.points.map((p) => p.text).join(' ')} ${t.caveat}`.toLowerCase();
  };
  ok(/does not reduce injury risk/.test(text('warmup-and-stretching')),
     '⚠️ stretching is stated NOT to prevent injury — the null result is the finding');
  ok(/closer to failure do grow more/.test(text('failure-and-rir')),
     '⚠️ "not to failure" is not stated as permission to stop early');
  ok(/no time of day/.test(text('time-of-day')) || /neither for nor against/.test(text('time-of-day')),
     '⚠️ time of day is stated as no difference, not as an optimum');
  ok(/cannot check/.test(text('growth-vs-strength')),
     '⚠️ the topic says the app cannot see how heavy the plan was — §6.13.3 on screen');

  /* ── FACETS AND HOOKS — 2026-09-07, docs/research-plan.md ──────────────────
     The section/tag/hook fields exist so the list can grow past eleven topics
     without becoming a tree. These assertions are what stops the vocabulary
     rotting and the hooks drifting into the thing this whole tab exists to
     argue against. */
  const { SECTIONS, SECTION_ORDER, TAGS, HOOK_BANNED_WHEN_LIMITED } = rt;

  ok(SECTION_ORDER.length === Object.keys(SECTIONS).length,
     'every section is ordered and every ordered section exists');
  ok(SECTION_ORDER.every((s) => SECTIONS[s]), 'the order names only real sections');

  for (const t of TOPICS) {
    ok(Boolean(SECTIONS[t.section]), `${t.id}: sits in a section that exists (${t.section})`);
    ok(Array.isArray(t.tags) && t.tags.length > 0, `${t.id}: carries at least one tag`);
    // ⚠️ The closed vocabulary is the whole point — "rest", "rest times" and
    // "rest periods" would split one filter into three within a month.
    for (const g of t.tags) ok(Boolean(TAGS[g]), `${t.id}: '${g}' is in the tag vocabulary`);
    ok(new Set(t.tags).size === t.tags.length, `${t.id}: no tag is repeated`);

    ok(Boolean(t.hook), `${t.id}: has a hook`);
    const hookWords = t.hook.trim().split(/\s+/).length;
    ok(hookWords <= 14, `${t.id}: the hook is ${hookWords} words (cap 14)`);
    ok(!/[.!?]\s+\S/.test(t.hook.trim()), `${t.id}: the hook is one sentence`);

    /* 🚨 THE ASSERTION THIS SECTION EXISTS FOR. A hook may be as loud as it
       likes about WHAT a finding is and may never overstate HOW SURE anyone
       is. On a `limited` topic the certainty words are the exact failure the
       research library documents in its own sources — a headline firmer than
       the evidence review printed directly beneath it. */
    if (t.confidence === 'limited') {
      for (const w of HOOK_BANNED_WHEN_LIMITED) {
        ok(!new RegExp(`\\b${w}\\b`, 'i').test(t.hook),
           `${t.id}: a limited finding's hook does not claim "${w}"`);
      }
    }

    if (t.contested) {
      ok(Boolean(t.contested.what && t.contested.verdict),
         `${t.id}: a contested topic states the disagreement and the verdict`);
      ok(!t.contested.confidence || CONFIDENCE_ORDER.includes(t.contested.confidence),
         `${t.id}: the verdict's confidence is one of the declared levels`);
    }
  }

  // Contested is a badge rather than a section, so it must stay rare enough to
  // mean something. If most topics are contested the badge says nothing.
  const contestedCount = TOPICS.filter((t) => t.contested).length;
  ok(contestedCount <= Math.ceil(TOPICS.length / 2),
     `${contestedCount} of ${TOPICS.length} topics are contested — the badge still means something`);

  // Every tag in the vocabulary should eventually be used, but an unused one is
  // a backlog item rather than a bug, so this only reports.
  const usedTags = new Set(TOPICS.flatMap((t) => t.tags));
  console.log(`      (tags in use: ${usedTags.size}/${Object.keys(TAGS).length})`);
}

/* ================= movement families (2026-08-30) =======================
   Tim: "categorize similar exercises together, and when the user clicks on
   'swap' it will show them a few alternative exercises that will achieve the
   same or similar result."

   ⚠️ THE LOAD-BEARING ONE IS RESOLUTION. The table names exercises as strings,
   which is what makes it readable and what makes it able to rot: rename an
   exercise in the library and a family member silently points at nothing, and
   the only symptom is a slightly shorter list nobody counts. Same class of
   fault as `preset-systems.js` referencing exercises by name, and the same
   fix — assert every one resolves, to EXACTLY one exercise. */
{
  const ef = await import('../js/exercise-families.js');
  const { FAMILIES, familyOf, alternativesFor, allMembers } = ef;
  const LIB = BUILT_IN_EXERCISES;
  const matches = (m, ex) => {
    const bar = m.indexOf('|');
    return bar < 0 ? ex.name === m
      : (ex.name === m.slice(0, bar) && ex.muscle === m.slice(bar + 1));
  };

  ok(FAMILIES.length >= 30, `${FAMILIES.length} movement families`);
  ok(new Set(FAMILIES.map((f) => f.id)).size === FAMILIES.length, 'family ids are unique');
  ok(FAMILIES.every((f) => f.label && f.members.length >= 2),
     'every family has a label and at least two members — a family of one is not a family');

  let unresolved = 0;
  for (const f of FAMILIES) {
    for (const m of f.members) {
      const hits = LIB.filter((e) => matches(m, e));
      if (hits.length !== 1) { unresolved++; console.log(`   ↳ ${f.id}: "${m}" → ${hits.length} hits`); }
    }
  }
  ok(unresolved === 0, `all ${allMembers().length} family members resolve to exactly one exercise`);

  // ⚠️ ONE FAMILY PER EXERCISE. Without this, "alternatives" quietly becomes
  // "anything sharing a word", and the first row of the swap sheet stops being
  // a judgement anybody made.
  const multi = LIB.filter((e) => FAMILIES.filter((f) => f.members.some((m) => matches(m, e))).length > 1);
  ok(multi.length === 0, `no exercise is in two families (${multi.map((e) => e.name).join(', ') || 'none'})`);

  const covered = LIB.filter((e) => familyOf(e));
  ok(covered.length >= LIB.length - 8,
     `${covered.length} of ${LIB.length} exercises have a family`);

  /* 🚨 THE FOUR WITHOUT ONE ARE A DECISION, NOT A GAP, and this pins it. Hip
     Adduction is the OPPOSITE movement to Hip Abduction on a machine that
     looks the same; suggesting one for the other would be the most misleading
     row this feature could produce. Same for Neck Curl against Neck Extension
     and Tibialis Raise against the calf raises. If somebody "completes" the
     table later, this fails and they read the comment. */
  for (const name of ['Hip Adduction Machine', 'Tibialis Raise', 'Neck Curl']) {
    const ex = byName(name);
    ok(ex && !familyOf(ex),
       `⚠️ ${name} has NO family on purpose — it is the opposite movement to its lookalike`);
  }
  {
    const ab = byName('Hip Abduction Machine');
    const alts = alternativesFor(ab, LIB).items.map((i) => i.exercise.name);
    ok(!alts.includes('Hip Adduction Machine'),
       '🚨 and abduction never offers adduction as an alternative');
  }

  // The suggestions themselves.
  {
    const bench = byName('Barbell Bench Press');
    const r = alternativesFor(bench, LIB);
    ok(r.reason === 'family' && /pressing/i.test(r.familyLabel), 'a bench press knows its movement');
    ok(r.items.length === 5, `five alternatives by default (${r.items.length})`);
    ok(!r.items.some((i) => i.exercise.id === bench.id), 'and never itself');
    const names = r.items.map((i) => i.exercise.name);
    ok(names.includes('Dumbbell Bench Press') && names.includes('Machine Chest Press'),
       `the dumbbell and machine versions are offered (${names.join(', ')})`);
  }
  {
    // ⚠️ THE EQUIPMENT SPREAD, which is the whole feature. Ranked on score
    // alone a leg press offered five barbell squats — all correct, all the
    // same answer — while the hack squat and goblet squat sat below the cut.
    const lp = byName('Leg Press');
    const kinds = new Set(alternativesFor(lp, LIB).items.map((i) => i.exercise.equipment));
    ok(kinds.size >= 4, `a leg press offers ${kinds.size} different kinds of equipment`);
    const pull = new Set(alternativesFor(byName('Lat Pulldown'), LIB).items.map((i) => i.exercise.equipment));
    ok(pull.size >= 3, `a lat pulldown offers ${pull.size} different kinds of equipment`);
  }
  {
    // No family → same muscle group, and the caller is told which it got, so
    // the screen can say "same movement" or "other Glutes exercises" honestly.
    const r = alternativesFor(byName('Neck Curl'), LIB);
    ok(r.reason === 'muscle' && r.familyLabel === null, 'a family-less exercise falls back to its muscle group');
    ok(r.items.every((i) => i.exercise.muscle === 'Neck'), 'and the fallback stays inside that group');
  }
  {
    // Already in today's session: MARKED, never hidden. Swapping away and back
    // is the case the runner's split path exists for.
    const bench = byName('Barbell Bench Press');
    const db = byName('Dumbbell Bench Press');
    const r = alternativesFor(bench, LIB, { inSession: [db.id] });
    const row = r.items.find((i) => i.exercise.id === db.id);
    ok(Boolean(row), 'an exercise already in the session is still offered');
    ok(row && row.inSession === true, 'and it is flagged so the user can see it');
  }
  {
    // Deterministic: same inputs, same order, every time. Nothing here may use
    // Math.random(), for the reason demo.js states about its own year.
    const a = alternativesFor(byName('Lateral Raise'), LIB).items.map((i) => i.exercise.id);
    const b = alternativesFor(byName('Lateral Raise'), LIB).items.map((i) => i.exercise.id);
    ok(a.join() === b.join(), 'the order is deterministic');
  }
  {
    // A custom exercise has no family by construction — the table is written
    // against the built-in library. It must degrade to the muscle fallback
    // rather than throw or come back empty.
    const custom = makeCustomExercise({ name: 'My Weird Press', muscle: 'Chest', equipment: 'Other' });
    const r = alternativesFor(custom, [...LIB, custom]);
    ok(r.reason === 'muscle' && r.items.length > 0, 'a custom exercise still gets suggestions');
  }
}

/* ================= exercise pictures (2026-08-30) =======================
   Tim asked for a picture beside every exercise name. The ART is a purchase he
   has not made yet — the style he wants is a paid stock library — so the
   feature shipped ahead of it and these assertions guard the seam.

   ⚠️ THE MANIFEST IS GENERATED FROM THE DIRECTORY, and the whole reason to
   check it here is that the drift is SILENT: a filename typed wrong shows no
   picture, and "no picture" is the normal state of this feature, so nothing
   looks wrong. A forgotten `node tools/build-exercise-images.mjs` must fail
   loudly instead. */
{
  const { readdirSync, existsSync, readFileSync } = await import('node:fs');
  const ei = await import('../js/exercise-images.js');
  const { MANIFEST, IMAGE_DIR, imageFor, imageForId, hasImages, manifestPaths } = ei;
  const dir = new URL('../img/exercises/', import.meta.url);

  const ids = Object.keys(MANIFEST);
  const libIds = new Set(BUILT_IN_EXERCISES.map((e) => e.id));
  const strays = ids.filter((id) => !libIds.has(id));
  ok(strays.length === 0,
     `every picture is named for a real exercise id (${strays.join(', ') || 'none stray'})`);

  // ⚠️ Against the DIRECTORY, so a rebuild that was not run fails here.
  if (existsSync(dir)) {
    const onDisk = readdirSync(dir)
      .filter((f) => !f.startsWith('.') && f !== 'README.md');
    const expected = new Set(ids.map((id) => `${id}.${MANIFEST[id]}`));
    const missing = onDisk.filter((f) => !expected.has(f));
    ok(missing.length === 0,
       `⚠️ the manifest matches img/exercises/ (${missing.length ? `run tools/build-exercise-images.mjs — unlisted: ${missing.join(', ')}` : 'in step'})`);
    ok(ids.every((id) => onDisk.includes(`${id}.${MANIFEST[id]}`)),
       'and every manifest entry is a file that actually exists');
  }

  // 🚨 D6: a picture the worker was never told about is a picture that is
  // missing in a gym basement. The generator writes both lists; this proves it.
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  ok(sw.includes('// BEGIN EXERCISE IMAGES') && sw.includes('// END EXERCISE IMAGES'),
     'sw.js carries the generated block the tool writes into');
  const unprecached = manifestPaths().filter((p) => !sw.includes(`./${p}`));
  ok(unprecached.length === 0,
     `🚨 every picture is precached for offline (${unprecached.join(', ') || 'all of them'})`);

  // The resolver itself, which has to be right before there is any art at all.
  const bench = byName('Barbell Bench Press');
  ok(imageFor(null) === null && imageFor({}) === null, 'no exercise, no picture — and no throw');
  ok(imageForId('not-a-real-id') === null, 'and an unknown id resolves to nothing');
  ok(hasImages() === (ids.length > 0), 'hasImages() reflects the manifest');
  // Drive the "there is art" branch without inventing a file.
  MANIFEST[bench.id] = 'webp';
  try {
    ok(imageFor(bench) === `${IMAGE_DIR}${bench.id}.webp`,
       'a bought picture resolves to img/exercises/<id>.<ext>');
    ok(imageFor(bench) === imageForId(bench.id), 'by object and by id agree');
    /* ⚠️ KEYED BY ID, NOT BY NAME, and this is the assertion that pins why.
       "Cable Kickback" exists TWICE in the library — once for Triceps, once
       for Glutes — so a name-keyed manifest would eventually paint a triceps
       picture over a glute exercise and nobody would ever report it. */
    const kicks = BUILT_IN_EXERCISES.filter((e) => e.name === 'Cable Kickback');
    ok(kicks.length === 2, 'the library really does hold two "Cable Kickback"s');
    MANIFEST[kicks[0].id] = 'webp';
    ok(imageFor(kicks[0]) !== null && imageFor(kicks[1]) === null,
       '🚨 giving one of them a picture does not give the other one');
    delete MANIFEST[kicks[0].id];
  } finally {
    delete MANIFEST[bench.id];
  }
  ok(Object.keys(MANIFEST).length === ids.length, 'and the manifest is left as it was found');
}

/* ================================================================== *
 * WEEKLY SETS PER MUSCLE — Data → Volume (2026-08-31)
 *
 * D3's headline metric, for every muscle at once. Runs LAST because it calls
 * importAll(), which replaces every collection.
 *
 * ⚠️ THE FIRST ASSERTION IS THE LOAD-BEARING ONE: this and trainingForMuscle()
 * must return the same number for the same muscle on the same day. Two screens
 * quoting different weekly set counts for someone's chest would be worse than
 * either screen not existing, and the only structural defence is that both read
 * one window helper — which is what this pins.
 * ================================================================== */
{
  const bench = byName('Barbell Bench Press');
  const squat = byName('Back Squat');
  const sets = (n, w) => Array.from({ length: n }, () => ({ weight: w, reps: 8 }));
  const day = (date, ex, n, w) => ({
    id: 's' + date, workoutId: 'w', workoutName: 'W', date,
    entries: [{ exerciseId: ex.id, exerciseName: ex.name, sets: sets(n, w) }],
  });

  /* Four bench days and two squat days, the first on 2026-03-15 and read on
     2026-04-11 — a span of exactly 28 days, so the weeks divide cleanly and
     every number below is checkable by hand.
     ⚠️ THE BENCH DAYS ARE 4, 4, 2, 2 SETS RATHER THAN 3, 3, 3, 3, and that is
     what makes the "both screens agree" assertion below mean anything. An even
     fixture reports the same sets-a-week over ANY window inside it, so a mutation
     that had one of the two functions reading a different window passed
     unnoticed — the test was measuring nothing. Front-loading the sets makes the
     rate depend on where the window starts. */
  await store.importAll({ sessions: [
    day('2026-03-15', bench, 4, 185), day('2026-03-18', squat, 5, 275),
    day('2026-03-22', bench, 4, 185), day('2026-03-29', bench, 2, 185),
    day('2026-04-01', squat, 5, 275), day('2026-04-05', bench, 2, 185),
  ] });

  const v = await weeklyVolumeByMuscle(28, '2026-04-11');
  const m = (name) => v.muscles.find((x) => x.muscle === name);

  ok(v.spanDays === 28 && v.weeks === 4 && v.sessions === 6,
     `six sessions over a 28-day span, four weeks (${v.spanDays}/${v.sessions})`);
  ok(v.enough === true, 'and that is over the two-week floor, so a weekly rate may be stated');

  const solo = await trainingForMuscle('Chest', 28, '2026-04-11');
  ok(near(solo.weeklySets, m('Chest').weeklySets, 1e-9),
     '🚨 the Goals screen and this one report the SAME sets a week for the same muscle — one '
     + 'window helper, so they cannot drift apart');
  ok(near(solo.sessionsPerWeek, m('Chest').sessionsPerWeek, 1e-9),
     'and the same sessions a week, counted on direct work in both');

  ok(near(m('Chest').weeklySets, 3), `12 bench sets over four weeks is 3 a week (${m('Chest').weeklySets})`);
  ok(near(m('Quads').weeklySets, 2.5), `10 squat sets is 2.5 a week (${m('Quads').weeklySets})`);
  /* ⚠️ THE FRACTIONAL RULE IS THE WHOLE SCREEN. A bench press is DIRECT for
     chest and INDIRECT for triceps and the front delt (Pelland Table 1), so the
     same 12 sets are 12 for chest and 6 for each of those. A version counting
     any involvement as a whole set would read 12/12/12 here. */
  ok(near(m('Triceps').weeklySets, 1.5) && near(m('Shoulders').weeklySets, 1.5),
     `and the triceps and delts get HALF of every press — 1.5 a week (${m('Triceps').weeklySets})`);
  ok(near(m('Glutes').weeklySets, 1.25), 'a squat is half a set for glutes, so 1.25 a week');

  ok(near(m('Chest').sessionsPerWeek, 1) && m('Triceps').sessionsPerWeek === 0,
     '⚠️ frequency counts DIRECT work only — four press days are a chest day a week and never a '
     + 'triceps day, or every pressing session would be a back day because of the deadlift');

  /* ⚠️ EVERY MUSCLE IS LISTED, INCLUDING THE UNTRAINED ONES. "You have done no
     calf work for a month" is the finding; a screen that simply omitted calves
     would be answering a different question. */
  ok(v.muscles.length === 12, `all twelve volume muscles are listed (${v.muscles.length})`);
  ok(m('Calves').weeklySets === 0 && m('Calves').contributors.length === 0,
     'and a muscle with no work is present, on zero, rather than absent');

  ok(v.muscles.map((x) => x.weeklySets).every((n, i, a) => i === 0 || a[i - 1] >= n),
     'rows arrive sorted, most-trained first');

  /* ⚠️ THE CONTRIBUTORS MUST SUM TO THE TOTAL, or the panel naming them is a
     panel nobody can check against their own sessions. */
  ok(v.muscles.every((row) =>
    near(row.contributors.reduce((t, c) => t + c.sets, 0), row.totalSets, 1e-9)),
     '🚨 every muscle\'s named exercises add up to exactly its own total');
  ok(m('Chest').contributors[0].name === 'Barbell Bench Press'
    && m('Chest').contributors[0].kind === 'direct'
    && near(m('Chest').contributors[0].sets, 12),
     'the chest total names the lift that built it: 12 direct sets of bench');
  ok(m('Triceps').contributors[0].kind === 'indirect',
     'and the triceps line says its sets arrived indirectly');

  /* ---- under a fortnight: no rate, and it says so ---- */
  await store.importAll({ sessions: [day('2026-04-08', bench, 4, 185), day('2026-04-10', bench, 4, 185)] });
  const short = await weeklyVolumeByMuscle(28, '2026-04-11');
  ok(short.enough === false && short.spanDays === 4,
     '⚠️ four days of history is not a weekly rate, and the flag says so rather than the screen '
     + 'printing 14 sets a week off two sessions');
  ok(near(short.muscles.find((x) => x.muscle === 'Chest').totalSets, 8),
     'the raw count is still there for the screen to show instead (8 sets so far)');
  ok(await trainingForMuscle('Chest', 28, '2026-04-11') === null,
     'while the Goals screen, which puts that number in a sentence, still gets nothing at all');

  /* ---- the per-session ceiling, spread across the exercises that caused it ---- */
  await store.importAll({ sessions: [
    day('2026-03-15', bench, 30, 185), day('2026-04-11', bench, 1, 185),
  ] });
  const cl = await weeklyVolumeByMuscle(28, '2026-04-11');
  const chest = cl.muscles.find((x) => x.muscle === 'Chest');
  ok(cl.clamped === true, 'a 30-set chest session trips the per-session ceiling');
  ok(near(chest.totalSets, 25),
     `⚠️ and is credited with 24, not 30 — above the top of the measured range nothing further is `
     + `counted (${chest.totalSets} = 24 + the single set on the second day)`);
  ok(near(chest.contributors.reduce((t, c) => t + c.sets, 0), chest.totalSets, 1e-9),
     '🚨 and the named exercises still add up to it — the clamp is spread across them rather than '
     + 'left as a difference nobody can account for');
  await store.clearAll();
}

/* ---------- one session's own numbers (js/session-stats.js) ----------
 *
 * The feed card's stat row. ⚠️ VOLUME IS DELIBERATELY NOT HERE — Tim's call on
 * 2026-09-01 was to put the SET COUNT in that column, and the module header
 * records why that is also the honest choice for a friend's session (a
 * bodyweight set has no external load to total, and their body weight is
 * published only at the top tier). These assertions pin the count.
 */
{
  const { sessionStats, recordedSetCount, setsLabel } = await import('../js/session-stats.js');

  const s = sessionStats([
    { exerciseId: 'a', exerciseName: 'Bench Press', sets: [{ weight: 135, reps: 8 }, { weight: 135, reps: 8 }] },
    { exerciseId: 'b', exerciseName: 'Pull-Up', sets: [{ reps: 10 }, { reps: 8 }, { reps: 6 }] },
    { exerciseId: 'c', exerciseName: 'Never Reached', sets: [{ weight: 0, reps: 0 }, {}] },
  ]);
  ok(s.sets === 5, `sets are counted across exercises (${s.sets})`);
  ok(s.exercises === 2,
     '🚨 an exercise nobody logged a set against is not counted as done — a workout finished early '
     + 'must not claim the exercises it never reached');
  ok(s.byExercise.length === 2 && s.byExercise[0].name === 'Bench Press',
     'the breakdown keeps the order they were done in');
  ok(s.byExercise[1].sets === 3, 'and carries each exercise\'s own count');

  ok(sessionStats([]).sets === 0 && sessionStats(undefined).sets === 0,
     'an empty session is 0 sets, not NaN and not a crash');

  // ⚠️ A bodyweight set counts exactly like a loaded one. It is the reason the
  // column is sets rather than volume: this session is 3 sets of real work, and
  // any external-load total would have called it zero.
  ok(sessionStats([{ exerciseName: 'Pull-Up', sets: [{ reps: 10 }, { reps: 8 }, { reps: 6 }] }]).sets === 3,
     '⚠️ a bodyweight set counts — which external-load volume could not have done for a friend');

  // The nesting rule, which is the oldest resolved-without-asking decision here.
  ok(recordedSetCount({ sets: [{ weight: 200, reps: 6, minis: [{ weight: 150, reps: 5 }, { weight: 100, reps: 5 }] }] }) === 1,
     '🚨 a drop set is ONE hard set, not one plus its minis — counting the drops would inflate '
     + 'every total the moment somebody used a set type');

  ok(setsLabel(1) === '1 set' && setsLabel(4) === '4 sets', 'one set is singular');
}

/* ---------- typed personal records (js/personal-bests.js) ----------
 *
 * Weight · Volume · 1RM, the way Hevy types them (social-plan §12.15/§13
 * Step 5). This arithmetic ran for five days as a private closure inside
 * views-session.js with no test on it at all; extracting it was half the job
 * and this block is the other half.
 *
 * ⚠️ The 1RM kind is the first thing this function has ever emitted that is an
 * ESTIMATE rather than a measurement, so the assertions below pin both halves
 * of the Rule 5 answer: the rep gate that decides what may be inferred FROM,
 * and the flag that tells a screen to say so.
 */
{
  const { personalBests, PB_LABEL } = await import('../js/personal-bests.js');

  const ent = (id, name, sets) => ({ exerciseId: id, exerciseName: name, sets });
  const was = (entries) => [{ id: 'old', entries }];
  const kindsOf = (list) => list.map((p) => p.kind).join(' ');
  const of = (list, kind) => list.find((p) => p.kind === kind) || null;

  /* ---- nothing to beat is not a record ---- */
  ok(personalBests([ent('a', 'Bench', [{ weight: 100, reps: 5 }])], [], []).length === 0,
     '🚨 the first time an exercise is ever logged is still not a personal best — every set of it '
     + 'is trivially a maximum and a trophy for that teaches that the trophy is noise');

  /* ---- all three kinds, in Hevy's order ---- */
  const three = personalBests(
    [ent('a', 'Bench', [{ weight: 105, reps: 5 }])],
    was([ent('a', 'Bench', [{ weight: 100, reps: 5 }])]), []);
  ok(kindsOf(three) === 'weight volume e1rm',
     `one better set can be three records, listed Weight · Volume · 1RM (${kindsOf(three)})`);
  ok(of(three, 'weight').now === 105 && of(three, 'weight').was === 100,
     'the weight record is the heaviest ever, and says what it beat');
  ok(of(three, 'volume').now === 525 && of(three, 'volume').was === 500,
     'the volume record is ONE set’s weight × reps (105 × 5), not the session total');
  ok(near(of(three, 'e1rm').now, e1rm(105, 5), 1e-9) && near(of(three, 'e1rm').was, e1rm(100, 5), 1e-9),
     'and the 1RM record is e1rm.js applied to the same two sets');

  /* ---- the kinds genuinely disagree, which is the whole reason for typing them ---- */
  const heavier = personalBests(
    [ent('a', 'Bench', [{ weight: 105, reps: 5 }])],
    was([ent('a', 'Bench', [{ weight: 100, reps: 10 }])]), []);
  ok(kindsOf(heavier) === 'weight',
     '⚠️ 105 × 5 after 100 × 10 is a WEIGHT record and nothing else — less total work and, by the '
     + 'curve, a smaller estimated max. One untyped PR could not have said that');

  const longer = personalBests(
    [ent('a', 'Bench', [{ weight: 100, reps: 8 }])],
    was([ent('a', 'Bench', [{ weight: 100, reps: 5 }])]), []);
  ok(kindsOf(longer) === 'volume e1rm',
     'and the same weight for more reps is a volume and a 1RM record with no weight record — '
     + 'matching the bar you actually walked up to, which had not moved');

  /* ---- D5: what may be inferred from, on BOTH sides of the comparison ---- */
  const gated = personalBests(
    [ent('a', 'Bench', [{ weight: 140, reps: 5 }])],
    was([ent('a', 'Bench', [{ weight: 100, reps: 5 }, { weight: 135, reps: 25 }])]), []);
  ok(near(of(gated, 'e1rm').was, e1rm(100, 5), 1e-9),
     '🚨 the 25-rep set is refused as 1RM evidence (D5, MAX_EVIDENCE_REPS) — the formula scores it '
     + 'at 258 lb and it would have stood in the way of a real 140 × 5 forever');
  ok(of(gated, 'volume') === null,
     '⚠️ but the same set still counts as VOLUME, which is measured rather than inferred — 3,375 lb '
     + 'of work happened, and 140 × 5 does not beat it');

  const burnout = personalBests(
    [ent('a', 'Bench', [{ weight: 60, reps: 20 }])],
    was([ent('a', 'Bench', [{ weight: 100, reps: 5 }])]), []);
  ok(kindsOf(burnout) === 'volume',
     'and a 20-rep burnout set today earns the volume record it deserves and no 1RM trophy at all');

  /* ---- the gate is PER KIND, so no record is ever "up from 0" ---- */
  const firstLoaded = personalBests(
    [ent('p', 'Pull-Up', [{ weight: 25, reps: 8 }])],
    was([ent('p', 'Pull-Up', [{ reps: 10 }, { reps: 12 }])]), []);
  ok(firstLoaded.length === 0,
     '🚨 the first time a bodyweight lift is ever loaded is not a weight record — there is no '
     + 'weight history to beat, and "up from 0 lbs" is not a thing that happened');

  /* ---- bodyweight stays on reps, and only where there is no weight ---- */
  const bw = personalBests(
    [ent('p', 'Pull-Up', [{ reps: 14 }])],
    was([ent('p', 'Pull-Up', [{ reps: 12 }])]), []);
  ok(kindsOf(bw) === 'reps' && bw[0].now === 14 && bw[0].was === 12,
     'a lift with no weight in it gets a reps record and no weight record');
  ok(personalBests([ent('a', 'Bench', [{ weight: 100, reps: 12 }])],
       was([ent('a', 'Bench', [{ weight: 100, reps: 5 }])]), [])
       .every((p) => p.kind !== 'reps'),
     '⚠️ and a loaded lift never gets one, because "more reps at less weight" is not a bigger '
     + 'number and the app must not imply it is');

  /* ---- MINI-SETS COUNT TOWARD TODAY, not just toward history ----
   * The decision: SYMMETRIC, both sides, minis included. The old closure read
   * `[set, ...minisOf(set)]` for history and the bare parent sets for today,
   * so a drop could raise the bar and never clear it. */
  const drop = personalBests(
    [ent('a', 'Bench', [{ weight: 200, reps: 3, minis: [{ weight: 120, reps: 12 }] }])],
    was([ent('a', 'Bench', [{ weight: 150, reps: 6 }])]), []);
  ok(of(drop, 'volume').now === 1440,
     '🚨 THE DECISION WENT SYMMETRIC: the 120 × 12 drop is today’s volume record (1,440), beating '
     + 'its own 200 × 3 parent — minis have always counted as history and now count as evidence '
     + 'today too, which is the only way a set can beat the bar it is allowed to set');
  ok(personalBests([ent('a', 'Bench', [{ weight: 100, reps: 5 }])],
       was([ent('a', 'Bench', [{ weight: 90, reps: 5, minis: [{ weight: 130, reps: 2 }] }])]), [])
       .every((p) => p.kind !== 'weight'),
     'and the same rule read backwards: a mini in the past is still something to beat');

  /* ---- per-side load ---- */
  const exMap = new Map([['d', { id: 'd', name: 'Dumbbell Press', loadType: 'per_side' }]]);
  const perSide = personalBests(
    [ent('d', 'Dumbbell Press', [{ weight: 50, reps: 10 }])],
    was([ent('d', 'Dumbbell Press', [{ weight: 45, reps: 10 }])]), [], exMap);
  ok(of(perSide, 'volume').now === 1000 && of(perSide, 'volume').was === 900,
     '⚠️ a per-side lift does DOUBLE work: 50 lb dumbbells for 10 is 1,000 lb, not 500. Volume is '
     + 'a sum and a sum has a right answer');
  ok(of(perSide, 'volume').perSide === true && of(three, 'volume').perSide === false,
     'and the record says the doubling happened, so the screen can print "(both sides)" — 50 × 10 '
     + 'does not multiply out to 1,000 and a total nobody can check is a total nobody should '
     + 'be asked to believe');
  ok(of(perSide, 'weight').now === 50 && near(of(perSide, 'e1rm').now, e1rm(50, 10), 1e-9),
     '⚠️ but the weight and 1RM records stay in the units the set was LOGGED in (50, not 100), '
     + 'because every other screen prints that lift as 50/side and a record must be a number the '
     + 'lifter recognises');
  ok(personalBests([ent('d', 'Dumbbell Press', [{ weight: 50, reps: 10 }])],
       was([ent('d', 'Dumbbell Press', [{ weight: 45, reps: 10 }])]), []).find((p) => p.kind === 'volume').now === 500,
     'with no exercise map the doubling simply does not happen — and `now` and `was` still go '
     + 'through the same rule, so the comparison stays honest even when the library does not');

  /* ---- an estimate is flagged as one ---- */
  ok(three.filter((p) => p.estimated).map((p) => p.kind).join() === 'e1rm',
     '🚨 exactly one kind is flagged `estimated` and it is the 1RM — this is the flag the finish '
     + 'screen turns into the word "estimated" beside it, because an inference may never look '
     + 'like a measurement (Rule 5)');
  ok(of(three, 'e1rm').weight === 105 && of(three, 'e1rm').reps === 5,
     'and it carries the real set it was estimated from, so the guess can be checked against '
     + 'something that actually happened');
  ok(PB_LABEL.weight === 'Weight' && PB_LABEL.volume === 'Volume' && PB_LABEL['e1rm'] === '1RM',
     'the four kinds have names a screen can print without inventing its own');

  /* ---- a record has to be big enough to see ---- */
  const hair = personalBests(
    [ent('a', 'Bench', [{ weight: 135, reps: 3 }])],
    was([ent('a', 'Bench', [{ weight: 105, reps: 10 }])]), []);
  ok(kindsOf(hair) === 'weight',
     '⚠️ 135 × 3 and 105 × 10 both estimate to 150 lb, so the 0.05 lb between them is not a 1RM '
     + 'record — the estimate is compared at the precision it is PRINTED at, or the screen would '
     + 'read "up from" a number identical to the one beside it');

  /* ---- benchmarks are history too ---- */
  ok(personalBests([ent('a', 'Bench', [{ weight: 150, reps: 5 }])], [],
       [{ exerciseId: 'a', values: { weight: 200, reps: 1 } }]).every((p) => p.kind !== 'weight'),
     'a benchmark counts as something to beat — a tested max is the most deliberate record there is');

  /* ---- Rule 6: no opinion on a mile ---- */
  ok(personalBests([ent('r', 'Run', [{ time: 300, distance: 2 }])],
       was([ent('r', 'Run', [{ time: 400, distance: 1 }])]), []).length === 0,
     'time and distance are left alone — the app has no opinion on which direction of a mile is '
     + 'better (Rule 6)');
}

/* ================================================================== *
 * RANKING SOMEBODY WHOSE PROFILE IS INCOMPLETE — 2026-09-06
 *
 * The map used to refuse the whole body over two missing settings, and
 * docs/direction.md §3.1 reversed that: *"something is always better than
 * nothing"*, with the half Tim kept being *"have a way to be upfront about it."*
 *
 * 🚨 THE ASSERTIONS THAT MATTER HERE ARE THE ONES ABOUT WHAT IS **NOT**
 * INVENTED AND WHAT IS **NOT** PUBLISHED. Ranking on an assumption is only
 * defensible while both of those hold, and neither is visible on screen:
 * a guessed body weight would look exactly like a real one, and a friend
 * reading a guessed grid has nothing to check it against.
 * ================================================================== */
{
  const { withAssumptions, normalizeCompare } = await import('../js/strength-standards.js');
  const { muscleStrength, buildStrengthShare } = await import('../js/store.js');

  /* ---- what it does, and what it refuses to do ---- */
  const bare = { gender: null, bodyWeight: null, age: 30, compare: null, missing: ['gender', 'body weight'] };
  const a = withAssumptions(bare);

  ok(a.gender === 'male' && a.assumed.includes('sex'),
     'no sex on the profile assumes male, and SAYS it did — every median in MUSCLE_LIFTS is a '
     + 'male/female pair and MALE_SHARE already records that lifters skew male, so it is the modal '
     + 'answer rather than a value judgement');
  ok(normalizeCompare(a.compare).weight === 'any' && a.assumed.includes('body weight'),
     '🚨 NO BODY WEIGHT IS EVER INVENTED. A missing weigh-in widens the comparison to lifters of '
     + 'every size — a real group that can be named truthfully — rather than standing the user next '
     + 'to a made-up 180 lb man');
  ok(!(a.bodyWeight > 0),
     '⚠️ and the mutation guard for that: `bodyWeight` stays empty. The day somebody "helpfully" '
     + 'fills it with REF_BW, the axis above still reads `any` and this is the only assertion that '
     + 'would notice a number had been conjured');
  ok(bare.gender === null && bare.bodyWeight === null,
     'the input profile is not mutated — the assumption is for one render and must never leak back '
     + 'toward anything that writes settings');
  ok(a.missing.join() === 'gender,body weight',
     '`missing` rides through untouched, so every screen that asks the user to fill the gap is '
     + 'still asking');

  const full = { gender: 'female', bodyWeight: 150, age: 30, compare: null, missing: [] };
  const f = withAssumptions(full);
  ok(f.assumed.length === 0 && f.gender === 'female' && f.bodyWeight === 150,
     'a complete profile is handed back untouched and assumes NOTHING — the vacuity guard, because '
     + 'a function that always claimed an assumption would pass every test above');
  ok(normalizeCompare(f.compare).weight !== 'any',
     'and it does not widen a comparison nobody asked to widen');

  const sexOnly = withAssumptions({ gender: 'male', bodyWeight: 190, age: 30, compare: null, missing: [] });
  ok(sexOnly.assumed.length === 0,
     'the two gaps are independent: a profile with both fields assumes neither');

  /* ---- the map really does rank now ----
     Seeded from scratch rather than inherited: this block runs last, and what
     the store happens to hold by then is whatever the section above it left. */
  await store.clearAll();
  await store.saveSettings({ gender: null, birthYear: 1994, units: 'lbs' });
  await store.logBodyWeight(180, '2026-08-01');
  await store.saveSession({
    workoutId: 'w1', workoutName: 'Push', date: '2026-08-10',
    entries: [{ exerciseId: byName('Barbell Bench Press').id,
                exerciseName: 'Barbell Bench Press',
                sets: [{ weight: 185, reps: 5 }, { weight: 205, reps: 3 }] }],
  });

  const noSex = await muscleStrength();
  ok(noSex.ready === true && noSex.muscles.size > 0,
     '🚨 THE HEADLINE: with no sex on file the map RANKS instead of returning nothing. Before '
     + '2026-09-06 this was `ready:false` and an account holding a year of sets was shown "Tell us '
     + 'about you first" and not one number');
  ok((noSex.profile.assumed || []).includes('sex'),
     'and the profile it hands back is the one the colours were actually computed against, carrying '
     + 'the list of what had to be assumed — a screen cannot state a comparison group the numbers '
     + 'were not built from');

  /* ---- 🔄 and it IS published, saying what was assumed ----
     ~~An assumed map is never published~~ — REVERSED 2026-09-27 at Tim's word
     ("even if there are whatever user errors it still is working as much as it
     can"). The caveat now travels in the map; tests/compare-publish.test.mjs
     pins the rest (same numbers as the owner's screen, the reader's line). */
  const assumedShare = await buildStrengthShare();
  ok(assumedShare !== null && Array.isArray(assumedShare.assumed) && assumedShare.assumed.includes('sex'),
     '🚨 AN ASSUMED MAP IS PUBLISHED WITH ITS ASSUMPTION ON IT (2026-09-27) — the friend reads the '
     + 'same map the owner does, and `assumed` is what lets their screen say so');

  await store.saveSettings({ gender: 'male' });
  const restored = await muscleStrength();
  ok(restored.ready === true && (restored.profile.assumed || []).length === 0,
     'putting the sex back assumes nothing again');
  ok(await buildStrengthShare() !== null,
     '⚠️ THE VACUITY GUARD FOR THE REFUSAL ABOVE — with a real profile it publishes. Without this, '
     + 'a buildStrengthShare() that had been broken into returning null forever would pass the '
     + 'assertion above and look like a safety feature');

  /* ---- 🆕 THE TWO "More details" NUMBERS ON THE PUBLISHED ROWS, 2026-09-21 ----
   *
   * `tests/social.test.mjs` asserts the WHITELIST that lets them through. This
   * asserts the thing that feeds it — that `buildStrengthShare()` really puts
   * them on the rows, from a real rating rather than a hand-written fixture.
   * 🔒 Without this block, deleting both lines from the store projection leaves
   * every social assertion green, because those build their own input.
   *
   * ⚠️ A SECOND EXERCISE IS SEEDED FIRST, AND IT IS NOT DECORATION. Everything
   * above this line runs on one lift, and `rateMuscle()` gives one seat per
   * exercise — so Chest had exactly ONE contributor and its estimate was the
   * muscle's estimate by construction. The vacuity guard below caught that
   * honestly on the first run: with one row it cannot tell a real projection
   * from one that copied the muscle figure onto every row. Added after every
   * assertion above has already run, so none of them sees it. */
  await store.saveSession({
    workoutId: 'w1', workoutName: 'Push', date: '2026-08-24',
    entries: [{ exerciseId: byName('Incline Dumbbell Bench Press').id,
                exerciseName: 'Incline Dumbbell Bench Press',
                sets: [{ weight: 70, reps: 8 }] }],
  });
  const shareDoc = await buildStrengthShare();
  const chest = shareDoc.muscles.find((m) => m.muscle === 'Chest');
  const rows = chest && chest.contributors;
  ok(rows && rows.length && rows.every((c) => c.estimate > 0),
     '🚨 EVERY PUBLISHED CONTRIBUTOR CARRIES THE 1RM THAT ROW ALONE WOULD HAVE GIVEN, in the key '
     + "lift's terms — the first of the two extra columns");
  ok(rows.every((c) => Number.isFinite(c.share) && c.share >= 0 && c.share <= 1),
     '⚠️ and the fraction of the answer it bought, in [0,1] — the number that explains why the '
     + 'rating did not come out at the biggest row on the list');
  ok(rows.some((c) => c.estimate !== chest.estimate),
     "🛑 THE VACUITY GUARD: at least one row disagrees with the muscle's own figure. A projection "
     + 'that copied the muscle estimate onto every row would pass both assertions above while '
     + 'telling a reader that three different sets each independently said the same thing');
  ok(!('evidenceWeight' in rows[0]) && !('quality' in rows[0]) && !('ratio' in rows[0])
     && !('curveWeight' in rows[0]),
     '🚨 AND THE REST OF THE RATING ROW STAYS HOME. `contributors` is `rating.used` — the live '
     + 'observation objects, carrying a dozen internal terms — so this projection is the only '
     + 'thing between them and a stranger, and it NAMES what travels rather than deleting what '
     + 'does not');
}

/* ================================================================== *
 * BEST LIFTS, EVER (js/profile-records.js) — 2026-09-11
 *
 * `personal-bests.js` answers "did what I just did beat anything", once, on
 * the finish screen. Nothing answered the standing question a Profile is for:
 * "what are my best lifts, ever?" This block is that module.
 *
 * 🚨 THE TWO THINGS THESE ASSERTIONS EXIST TO PIN, because both are places
 * where a plausible implementation would be quietly wrong:
 *
 *   1. IT DOES NOT FORK `personal-bests.js`. D5's rep ceiling, the per-side
 *      factor, the mini-set rule and the weight/reps exclusivity are IMPORTED,
 *      so the assertions below are also assertions that the import is real —
 *      a copy would drift the first day one of those changed.
 *   2. RULE 5. The measured best and the estimated max are separate fields,
 *      only one of them carries `estimated: true`, and the estimate carries
 *      the real set it was computed from.
 * ================================================================== */
{
  const { bestLifts, DEFAULT_LIMIT } = await import('../js/profile-records.js');

  const E = (id, name, sets) => ({ exerciseId: id, exerciseName: name, sets });
  const S = (id, date, entries) => ({ id, date, entries });
  const one = (r) => r.lifts[0];

  /* ---- empty is the normal case, not an edge case ---- */
  const none = bestLifts([]);
  ok(none.empty === true && none.lifts.length === 0 && none.total === 0,
     '🚨 a new account has no best lifts and the module says so in a field — `empty` is the '
     + 'first-run state of every profile there will ever be, so the screen must not have to infer '
     + 'it from an array length');
  ok(bestLifts(null).empty === true && bestLifts(undefined).empty === true,
     'and nothing about a missing history throws — the store can hand back nothing at all');

  /* ---- 🚨 THE DELIBERATE DIVERGENCE FROM personalBests() ---- */
  const once = bestLifts([S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 135, reps: 5 }])])]);
  ok(once.lifts.length === 1 && one(once).best.value === 135,
     '🚨 A LIFT DONE ONCE STILL HAS A BEST, and this is the one rule this module refuses to '
     + 'inherit. personalBests() gives a first-ever log no trophy because there was nothing to '
     + 'beat — that gate is about a CELEBRATION. Asked "what is your best bench", somebody who has '
     + 'benched once has a true answer, and a blank there would invent an absence (direction §3.1)');
  ok((await import('../js/personal-bests.js')).personalBests(
       [E('a', 'Bench', [{ weight: 135, reps: 5 }])], [], []).length === 0,
     '⚠️ and the pairing that makes the sentence above mean something: the SAME history gives '
     + 'personalBests() nothing at all. Two questions, two answers, one set of arithmetic');
  ok(one(once).days === 1 && one(once).sets === 1,
     'and the upfront half Tim kept — `days` says it is one session, so the screen can print that '
     + 'beside the number rather than dressing one afternoon as a career best');
  ok(one(once).firstDate === '2026-01-05' && one(once).lastDate === '2026-01-05',
     'with the day it happened on, so a record can be pointed at');

  /* ---- the best is the best EVER, across the whole history ---- */
  const history = [
    S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 135, reps: 5 }])]),
    S('s2', '2026-02-05', [E('a', 'Bench', [{ weight: 185, reps: 3 }])]),
    S('s3', '2026-03-05', [E('a', 'Bench', [{ weight: 155, reps: 10 }])]),
  ];
  const ever = bestLifts(history);
  ok(one(ever).best.value === 185 && one(ever).best.date === '2026-02-05',
     'the heaviest set ever recorded is the headline, and it names the day it was set — not the '
     + 'most recent session, which is what a "current" number would have said');
  ok(one(ever).days === 3 && one(ever).firstDate === '2026-01-05' && one(ever).lastDate === '2026-03-05',
     'and the span of the evidence rides with it');
  ok(one(ever).best.kind === 'weight' && one(ever).best.estimated === false,
     '⚠️ the headline is MEASURED and says so — `estimated: false` is not decoration, it is the '
     + 'field a screen reads to decide whether the word "estimated" belongs beside the number');

  /* ---- ⚠️ HEAVIEST AND BEST-ESTIMATE DISAGREE, WHICH IS THE POINT ---- */
  ok(near(one(ever).estimatedMax.value, e1rm(155, 10), 1e-9),
     '🚨 THE DISAGREEMENT IS THE INTERESTING PART: the heaviest day was 185 × 3 and the best '
     + 'estimated max came off 155 × 10. Returning one number would have thrown that away, and '
     + 'returning only the estimate would have put a model where a measurement belongs');
  ok(one(ever).estimatedMax.weight === 155 && one(ever).estimatedMax.reps === 10
     && one(ever).estimatedMax.date === '2026-03-05',
     '🚨 RULE 5: the estimate carries the real set it was fed and the day it was performed, so the '
     + 'guess can be checked against something that actually happened');
  ok(one(ever).estimatedMax.estimated === true && one(ever).best.estimated === false,
     '🚨 and exactly one of the two is flagged as an inference — an estimate may never look like a '
     + 'measurement, and the two are reached by different NAMES so a screen cannot print one where '
     + 'it meant the other by accident');
  ok(one(ever).sameSet === false,
     '⚠️ `sameSet` false is the cue that there is a second day worth naming — 185 × 3 and 155 × 10 '
     + 'are two different afternoons and the screen has both');

  const agree = bestLifts([
    S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 135, reps: 5 }])]),
    S('s2', '2026-02-05', [E('a', 'Bench', [{ weight: 185, reps: 5 }])]),
  ]);
  ok(one(agree).sameSet === true,
     'and true where one set is both, so the screen can say it once instead of twice');

  /* ---- 🚨 D5, IMPORTED RATHER THAN REIMPLEMENTED ---- */
  const burnout = bestLifts([
    S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 100, reps: 5 }])]),
    S('s2', '2026-02-05', [E('a', 'Bench', [{ weight: 135, reps: 25 }])]),
  ]);
  ok(near(burnout.lifts[0].estimatedMax.value, e1rm(100, 5), 1e-9),
     '🚨 D5 (MAX_EVIDENCE_REPS): the 25-rep set is refused as evidence of a maximum — the curve '
     + 'scores it at 258 lb, which would sit at the top of somebody’s profile forever off a '
     + 'burnout set. The gate is `measure()` in personal-bests.js, imported, not copied');
  ok(burnout.lifts[0].best.value === 135 && burnout.lifts[0].best.date === '2026-02-05',
     '⚠️ but the same set is still the heaviest weight they have ever held, because that half is '
     + 'MEASURED. D5 refuses an inference, it does not delete a lift');

  /* ---- ties go to the day it was first hit ---- */
  const tied = bestLifts([
    S('s2', '2026-05-05', [E('a', 'Bench', [{ weight: 225, reps: 1 }])]),
    S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 225, reps: 1 }])]),
    S('s3', '2026-09-05', [E('a', 'Bench', [{ weight: 225, reps: 1 }])]),
  ]);
  ok(one(tied).best.date === '2026-01-05',
     '⚠️ a record is set the FIRST time it is hit, not the last time it is matched — re-dating 225 '
     + 'every time somebody repeats it would quietly claim they were still improving. Note the '
     + 'sessions are handed in out of order, as getSessions() returns them');

  /* ---- bodyweight lifts, and the exclusivity rule from kindsFor() ---- */
  const pull = bestLifts([
    S('s1', '2026-01-05', [E('p', 'Pull-Up', [{ reps: 8 }])]),
    S('s2', '2026-02-05', [E('p', 'Pull-Up', [{ reps: 14 }])]),
  ]);
  ok(one(pull).best.kind === 'reps' && one(pull).best.value === 14,
     'a lift with no weight in it is judged on reps, or pull-ups would vanish off a profile');
  ok(one(pull).estimatedMax === null && one(pull).sameSet === null,
     '⚠️ and there is no estimated max to state — `sameSet` is null rather than false, because '
     + '"they came off different sets" and "there is no estimate" are different facts');
  ok(bestLifts([S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 100, reps: 12 }])])])
       .lifts[0].best.kind === 'weight',
     '⚠️ a loaded lift never gets a reps headline — "more reps at less weight" is not a bigger '
     + 'number, and that exclusivity is kindsFor() in personal-bests.js doing the deciding');

  /* ---- Rule 6: no opinion on a mile ---- */
  ok(bestLifts([S('s1', '2026-01-05', [E('r', 'Running', [{ time: 300, distance: 2 }])])]).empty === true,
     'time and distance produce no best at all — the app has no opinion on which direction of a '
     + 'mile is better (Rule 6), and a profile is the worst place to invent one');

  /* ---- mini-sets are sets ---- */
  const drop = bestLifts([
    S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 100, reps: 5 }])]),
    S('s2', '2026-02-05', [E('a', 'Bench', [{ weight: 95, reps: 6, minis: [{ weight: 145, reps: 2 }] }])]),
  ]);
  ok(one(drop).best.value === 145 && one(drop).sets === 3,
     '⚠️ a drop off a drop set was really performed and really recorded, so it is evidence — '
     + 'allSetsOf() is imported, and `sets` counts all three rows');

  /* ---- benchmarks count, and say they are benchmarks ---- */
  const bench = bestLifts(
    [S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 185, reps: 3 }])])],
    { benchmarks: [{ exerciseId: 'a', date: '2026-04-05', values: { weight: 225, reps: 1 } }] });
  ok(one(bench).best.value === 225 && one(bench).best.source === 'benchmark',
     '⚠️ a tested max is the most deliberate record there is, so it counts — and the row says '
     + 'which source it came from. Rule 4 / D14 forbid CHARTING the two as one line; they have '
     + 'never said a benchmark is not a maximum');
  ok(one(bench).days === 2,
     'and a benchmark day is a day this lift was trained');
  ok(one(ever).best.source === 'workout',
     'the vacuity guard for that: an ordinary set says `workout`, so `source` is really being set '
     + 'rather than being a constant nobody reads');

  /* ---- per-side ---- */
  const exMapPS = new Map([['d', { id: 'd', name: 'Dumbbell Press', loadType: 'per_side' }]]);
  const ps = bestLifts(
    [S('s1', '2026-01-05', [E('d', 'Dumbbell Press', [{ weight: 50, reps: 10 }])])],
    { exMap: exMapPS });
  ok(one(ps).perSide === true && one(ps).best.value === 50,
     '⚠️ a per-side record stays in the units it was LOGGED in — 50, not 100 — because every other '
     + 'screen prints that lift as 50/side and a record must be a number the lifter recognises. '
     + '`perSide` is how the screen knows to say so');
  ok(bestLifts([S('s1', '2026-01-05', [E('d', 'Dumbbell Press', [{ weight: 50, reps: 10 }])])])
       .lifts[0].perSide === false,
     'and with no exercise map nothing is doubled and nothing claims to be, exactly as in '
     + 'personalBests()');

  /* ---- ⚠️ ORDERING: a list of 300 exercises is not a readout ---- */
  const many = [];
  for (let i = 0; i < 8; i++) {
    for (let d = 0; d < 8 - i; d++) {
      many.push(S(`s${i}-${d}`, `2026-01-0${d + 1}`,
        [E(`x${i}`, `Lift ${i}`, [{ weight: 100 + i, reps: 5 }])]));
    }
  }
  const ranked = bestLifts(many);
  ok(ranked.total === 8 && ranked.shown === DEFAULT_LIMIT && ranked.lifts.length === DEFAULT_LIMIT,
     `⚠️ a profile shows a handful (${DEFAULT_LIMIT}) and reports the rest as a COUNT, so the `
     + 'screen can say "6 of 8" without recounting — a database dump is not a readout');
  ok(ranked.lifts.map((l) => l.name).join(' ') === 'Lift 0 Lift 1 Lift 2 Lift 3 Lift 4 Lift 5',
     '🚨 ordered by TRAINING DAYS, most first. Not by pounds — there is no honest ranking of a 405 '
     + 'deadlift against a 40 lateral raise, and sorting by weight sorts by which movements happen '
     + 'to load heavy, which is a property of the barbell (Rule 6)');
  ok(bestLifts(many, { limit: 0 }).lifts.length === 8,
     'and `limit: 0` returns everything, for a screen that wants the full list');

  const recency = bestLifts([
    S('o1', '2026-01-01', [E('old', 'Old Lift', [{ weight: 100, reps: 5 }])]),
    S('o2', '2026-01-02', [E('old', 'Old Lift', [{ weight: 100, reps: 5 }])]),
    S('n1', '2026-06-01', [E('new', 'New Lift', [{ weight: 100, reps: 5 }])]),
    S('n2', '2026-06-02', [E('new', 'New Lift', [{ weight: 100, reps: 5 }])]),
  ]);
  ok(recency.lifts.map((l) => l.name).join(' ') === 'New Lift Old Lift',
     '⚠️ equal days break on the most recent — but recency is only the TIE-BREAK, never the sort. '
     + 'One curious afternoon on a cable crossover must not push a five-year squat off a profile');
  ok(recency.lifts[0].lastDate === '2026-06-02' && recency.lifts[1].lastDate === '2026-01-02',
     'and the known weakness of ranking by days — an abandoned lift still ranks — is answered with '
     + 'information rather than a decay constant nobody has measured: every row carries the day it '
     + 'was last trained');

  /* ---- imported sessions have no exerciseId ---- */
  const imported = bestLifts([
    { id: 'i1', date: '2026-01-05', entries: [{ exerciseName: 'Squat', sets: [{ weight: 200, reps: 5 }] }] },
    { id: 'i2', date: '2026-02-05', entries: [{ exerciseName: 'Squat', sets: [{ weight: 225, reps: 5 }] }] },
  ]);
  ok(imported.lifts.length === 1 && one(imported).best.value === 225 && one(imported).days === 2,
     '🚨 an imported session carries an exerciseName and NO id (import-file.js), so keying on the '
     + 'id alone would drop somebody’s whole imported history off their profile without saying so');

  /* ---- a renamed exercise reads as what it is called now ---- */
  const renamed = bestLifts([
    S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 135, reps: 5 }])]),
    S('s2', '2026-02-05', [E('a', 'Barbell Bench Press', [{ weight: 145, reps: 5 }])]),
  ]);
  ok(one(renamed).name === 'Barbell Bench Press',
     'a renamed exercise reads as whatever it is called now, not as whatever it was called the '
     + 'first time it was logged');

  /* ---- pure ---- */
  const src = [S('s1', '2026-01-05', [E('a', 'Bench', [{ weight: 135, reps: 5 }])])];
  const before = JSON.stringify(src);
  bestLifts(src, { exMap: exMapPS, benchmarks: [] });
  ok(JSON.stringify(src) === before,
     'and it mutates nothing it was handed — this module is pure, takes no clock and must never '
     + 'import store.js, which is the only reason any of this is testable');
}

/* ================================================================== *
 * BEST LIFTS, RANKED (js/profile-ranking.js) — 2026-09-12
 *
 * Tim: *"display the core lifts, and then have 'other lifts' in an
 * expandable section below it … just show the weight of an estimated 1RM for
 * each of these, and show the confidence below it … colorize the number based
 * on where that measurement puts that user among people like them … Order the
 * core lifts from highest ranking exercise (beginner-elite) to lowest, and do
 * the same for ordering the other lifts."*
 *
 * 🚨 THE FIXTURE IS BUILT SO THE ORDERINGS DISCRIMINATE. A list sorted by
 * pounds and a list sorted by level agree far too often to tell apart on an
 * ordinary history, so this one has: a squat at 343 lb that ranks BELOW a
 * curl at 139; a core lift never done that still gets a converted number; a
 * core lift whose muscle has only a stand-in rating, which must come back
 * with NO number rather than a three-hop one; a per-side dumbbell lift; a
 * custom exercise that has a number and no standard; and a pull-up with no
 * weigh-in, which has a best and no pound figure.
 *
 * Mutation-checked: flipping `byRank` to ascending fails the two ordering
 * assertions (core and other) and nothing else — see the session notes.
 * ================================================================== */
{
  const { rankedLifts, CORE_LIFTS, CORE_MUSCLES } = await import('../js/profile-ranking.js');
  const { muscleRatings } = await import('../js/store.js');
  const { MUSCLE_LIFTS } = await import('../js/strength-standards.js');

  const E = (name, sets) => ({ exerciseId: byName(name).id, exerciseName: name, sets });
  const custom = makeCustomExercise({ name: 'Belt Squat', muscle: 'Quads', equipment: 'Machine' });

  const sessions = [
    { id: 'r1', date: '2026-08-20', entries: [
      E('Back Squat', [{ weight: 315, reps: 3 }]),
      E('Barbell Curl', [{ weight: 125, reps: 3 }]),
    ] },
    { id: 'r2', date: '2026-08-22', entries: [
      E('Dumbbell Bench Press', [{ weight: 80, reps: 8 }]),
      E('Dumbbell Shoulder Press', [{ weight: 50, reps: 6 }]),
      E('Pull-Up', [{ reps: 12 }]),
      { exerciseId: custom.id, exerciseName: 'Belt Squat', sets: [{ weight: 200, reps: 10 }] },
    ] },
    { id: 'r3', date: '2026-08-24', entries: [E('Back Squat', [{ weight: 275, reps: 5 }])] },
  ];
  // The library plus the custom one; muscleRatings() takes the sessions by hand
  // and reads the library from the store, which is what the app does too.
  const exMap = new Map(await store.getExerciseMap());
  exMap.set(custom.id, custom);
  /* 🔄 `sex: 'male'` SINCE 2026-09-23 (level-aware conversions). The profile
   * below is a man, and `muscleRatings()` with no rows reads the sex off the
   * profile — so the app rates him as a man. This fixture used to rate him
   * sexless and rank him as a man, which agreed only while every ratio it
   * touched was one number for both sexes; a level curve is per sex, and the
   * consistency check further down is exactly the assertion that noticed. */
  const muscles = await muscleRatings({ sessions, benchmarks: [], bodyWeights: [], sex: 'male' });
  const profile = { gender: 'male', bodyWeight: 180, age: 30, compare: null, missing: [] };
  const before = JSON.stringify(sessions);

  const r = rankedLifts({ sessions, benchmarks: [], exMap, muscles, profile });
  const byLift = (list, name) => list.find((l) => l.name === name);
  const names = (list) => list.map((l) => l.name).join(' · ');

  /* ---- the core eight, always ---- */
  ok(CORE_LIFTS.length === 8 && CORE_LIFTS.map((c) => c.name).join(' · ')
       === 'Back Squat · Barbell Bench Press · Deadlift · Overhead Press · Barbell Row · '
       + 'Romanian Deadlift · Barbell Curl · Close-Grip Bench Press',
     'the core lifts are the key lifts of eight muscles — Tim’s four, plus the row, the RDL, the '
     + 'curl and the close-grip bench — named from MUSCLE_LIFTS rather than typed a second time');
  ok(CORE_LIFTS.every((c) => MUSCLE_LIFTS[c.muscle] && MUSCLE_LIFTS[c.muscle].lift === c.name),
     'and each one really is its muscle’s standard, so the list cannot drift from the table');
  ok(!CORE_MUSCLES.includes('Core') && !CORE_MUSCLES.includes('Traps')
     && !CORE_MUSCLES.includes('Calves') && !CORE_MUSCLES.includes('Forearms'),
     '⚠️ Core is NOT a core lift — Cable Crunch rests on one measured source with its own σ and a '
     + 'standard-quality penalty, and a quarter of ab training — nor are the three assistance '
     + 'muscles; they still rank under "other lifts" the day they are trained');
  ok(r.core.length === CORE_LIFTS.length,
     `🚨 every core lift gets a row, trained or not — ${r.core.length} of ${CORE_LIFTS.length}`);
  ok(r.core.every((l) => l.estimated === true) && r.other.every((l) => l.estimated === true)
     && r.estimated === true,
     '🚨 RULE 5: every row carries `estimated: true` — a recorded row’s 1RM is a MODEL of a set, '
     + 'and the set itself sits beside it under a different name');

  /* ---- 🚨 THE ORDERING, AND IT IS BY LEVEL, NOT BY POUNDS ---- */
  /* ⚠️ THE BENCH AND THE SQUAT SWAPPED ON 2026-09-13 AND NEITHER LIFT MOVED.
   * Both are Proficient; the order within a level is by percentile, and the
   * converted bench (72nd) now sits a little above the squat (70th) because the
   * chest median came down from 225 to Strength Level's 220 while the squat
   * median went up. The ORDER RULE is unchanged and is what this pins — level
   * first, unrated last — so the expectation is rebuilt from the rows rather
   * than retyped, and the rule itself is asserted underneath where it cannot be
   * satisfied by a lucky string. */
  ok(names(r.core) === 'Barbell Curl · Barbell Bench Press · Back Squat · Overhead Press · '
       + 'Barbell Row · Close-Grip Bench Press · Deadlift · Romanian Deadlift',
     `🚨 core lifts run highest level first, unrated last, ties by name — got "${names(r.core)}"`);
  {
    const rated = r.core.filter((l) => l.percentile !== null);
    ok(rated.every((l, i) => i === 0 || rated[i - 1].percentile >= l.percentile),
       'and the rule itself: every rated row sits at or above the next one, whatever the medians do');
  }
  {
    const curl = byLift(r.core, 'Barbell Curl');
    const squat = byLift(r.core, 'Back Squat');
    // ⚠️ The curl reads Advanced rather than Expert since the medians moved to
    // one population (2026-09-13). The PAIR is what discriminates and it still
    // does: a 343 lb squat sits below a 139 lb curl.
    ok(squat.oneRM > curl.oneRM * 2 && squat.percentile < curl.percentile
       && curl.level.key === 'advanced' && squat.level.key === 'proficient',
       `⚠️ THE DISCRIMINATING PAIR: a ${Math.round(squat.oneRM)} lb squat ranks BELOW a `
       + `${Math.round(curl.oneRM)} lb curl (${squat.level.name} vs ${curl.level.name}), because the `
       + 'order is a property of the lifter against people like them, not of the barbell');
    ok(curl.source === 'recorded' && curl.best && curl.best.weight === 125 && curl.best.reps === 3
       && squat.best.weight === 315 && squat.best.reps === 3 && squat.days === 2,
       '🚨 RULE 5: a recorded row carries the measured set it was modelled from (125 × 3, 315 × 3) '
       + 'and how many days stand behind it, so the estimate can be checked against a thing that '
       + 'happened');
    ok(near(squat.oneRM, e1rm(315, 3), 1e-9) && squat.confidence === 1 && squat.band.key === 'high',
       'the squat’s 1RM is its own best set through the app’s own curve — 315 × 3 beats 275 × 5 — '
       + 'at a key lift’s 1.00 ratio and a triple’s 1.00 rep factor: High confidence, and earned');
  }

  /* ---- a core lift never done still gets a number, and says it was converted ---- */
  {
    const bench = byLift(r.core, 'Barbell Bench Press');
    const db = byLift(r.other, 'Dumbbell Bench Press');
    ok(bench.source === 'converted' && bench.days === 0 && bench.oneRM > 0
       && bench.from.join() === 'Dumbbell Bench Press',
       '🚨 a core lift NEVER recorded still has a row and a number — the muscle’s rating run back '
       + 'out through the ratio table — and `source: converted` plus `from` name what it rests on');
    ok(near(bench.oneRM, muscles.get('Chest').estimate, 1e-9) && near(bench.percentile, db.percentile, 1e-9),
       '⚠️ the consistency check: the converted bench and the recorded dumbbell bench it came from '
       + 'sit on the SAME percentile, because the key-lift equivalent of the recorded set is the '
       + 'rating (total ÷ ratio) and the converted number is the rating × 1.00');
    const ohp = byLift(r.core, 'Overhead Press');
    /* 🔄 2026-09-27 (Tim: "Every muscle" — stand-ins blend beside direct work).
     * The Shoulders rating now rests on the dumbbell shoulder press AND the
     * dumbbell bench standing in, so the converted OHP no longer sits on the
     * shoulder press's own percentile (48.5 vs 44.7, both Novice). What still
     * holds is the rule itself: the converted row IS the rating × 1.00, and its
     * `from` names both lifts it rests on. The exact-percentile consistency is
     * still pinned by the bench above, whose muscle has one source. */
    const dbsp = byLift(r.other, 'Dumbbell Shoulder Press');
    ok(ohp.source === 'converted' && ohp.level && ohp.level.key === 'novice'
       && dbsp.level && dbsp.level.key === 'novice'
       && near(ohp.oneRM, muscles.get('Shoulders').estimate, 1e-9)
       && ohp.from.includes('Dumbbell Shoulder Press') && ohp.from.includes('Dumbbell Bench Press'),
       'and the overhead press off the dumbbell press — Novice on both rows, the rating × 1.00, '
       + `resting on both lifts that rate Shoulders (${ohp.from.join(', ')})`);
    ok(bench.band && typeof bench.confidence === 'number' && bench.confidence < 1,
       'a converted row carries estimateOneRM()’s own confidence and band, untouched — the rating’s '
       + 'credence times the conversion’s quality, never a ± figure');
  }

  /* ---- 🚨 a core lift with nothing to say still appears, with no number ---- */
  {
    const row = byLift(r.core, 'Barbell Row');
    const dl = byLift(r.core, 'Deadlift');
    const rdl = byLift(r.core, 'Romanian Deadlift');
    const cgb = byLift(r.core, 'Close-Grip Bench Press');
    ok(row && row.oneRM === null && row.level === null && row.percentile === null && row.why === 'no-evidence',
       '🚨 an unrated core lift is NEVER dropped: the barbell row comes back with `oneRM: null` and '
       + 'says why — nothing recorded for its muscle — so the screen can say so rather than show '
       + 'seven lifts and let the eighth go missing');
    ok(muscles.get('Glutes') && muscles.get('Glutes').kind === 'fallback'
       && dl.oneRM === null && dl.why === 'stand-in-only'
       && rdl.oneRM === null && rdl.why === 'stand-in-only'
       && cgb.oneRM === null && cgb.why === 'stand-in-only',
       '🚨 A STAND-IN RATING IS NOT CONVERTED OUTWARD. The squat stands in for Glutes and '
       + 'Hamstrings and the dumbbell bench for Triceps, so all three muscles HAVE a rating — and '
       + 'the deadlift, the RDL and the close-grip bench still get no number, because '
       + 'estimateOneRM() is called with default options and `allowFallback` has exactly one named '
       + 'caller, which this is not. Three estimates multiplied is the chain that module refuses');
    ok(r.core.slice(4).every((l) => l.percentile === null)
       && r.core.slice(0, 4).every((l) => l.percentile !== null),
       'the four without a percentile sit after the four with one, whatever their names');
  }

  /* ---- 🚨 OTHER LIFTS: the same ordering, and the heaviest is last ---- */
  ok(names(r.other) === 'Dumbbell Bench Press · Dumbbell Shoulder Press · Belt Squat',
     `🚨 other lifts run highest level first, unrated last — got "${names(r.other)}"`);
  {
    const belt = byLift(r.other, 'Belt Squat');
    ok(belt.oneRM > byLift(r.other, 'Dumbbell Bench Press').oneRM && belt.percentile === null
       && belt.level === null && belt.why === 'no-conversion' && belt.source === 'recorded',
       `⚠️ THE OTHER DISCRIMINATING ROW: the custom belt squat is the heaviest lift in the list `
       + `(${Math.round(belt.oneRM)} lb) and it is LAST, because there is no published way to rank `
       + 'it — its number is still shown, its level is honestly absent');
    ok(near(belt.confidence, 0.70, 1e-9) && belt.band.key === 'good',
       'an unranked recorded lift prices only the doubt it has — the rep curve at ten reps (0.70) — '
       + 'because nothing about it was converted');
    ok(!r.other.some((l) => CORE_LIFTS.some((c) => c.name === l.name)),
       'and no core lift is listed twice');
  }

  /* ---- per-side: the curve sees ONE HAND, and the answer is doubled ----
   *
   * 🚨 THIS ASSERTION IS REVERSED FROM WHAT IT SAID BEFORE 2026-09-13, ON TIM'S
   * DECISION, AND THE REVERSAL IS THE POINT. It used to require
   * `e1rm(TOTAL load)` and to explicitly forbid `e1rm(per hand) × 2`, on the
   * argument that the rating pipeline doubles before the curve so this must
   * too. The argument was sound and the thing it was consistent WITH was wrong:
   *
   *   · Marzagão was fitted with dumbbells logged PER HAND (docs/research.md
   *     §1.3, which said so all along and told callers to pass the per-side
   *     number), so k(w) means the per-hand weight.
   *   · The ratio table was derived from Strength Level's per-dumbbell 1RM
   *     tables, doubled — the same convention.
   *
   * So the pipeline was the file out of step, not this one. Both go through
   * `setE1rm()` in js/set-e1rm.js now, which is the single place the convention
   * lives, and the two numbers agree by construction rather than by two files
   * remembering the same rule. The old text is kept above because the FAILURE
   * MODE it describes is real and still the thing to watch: k grows with the
   * log of the weight, so the two readings differ by pounds, and any screen
   * that picks the other one silently disagrees with every other screen. */
  {
    const db = byLift(r.other, 'Dumbbell Bench Press');
    ok(db.perSide === true && near(db.oneRM, e1rm(80, 8) * 2, 1e-9) && near(db.shown, db.oneRM / 2, 1e-9),
       '🚨 a per-side lift’s 1RM is e1rm(PER HAND) doubled — 80/side × 8 is scored as e1rm(80, 8) × 2, '
       + 'which is the convention the curve was fitted in — and `shown` halves it back to the figure '
       + 'the lifter recognises');
    ok(!near(db.oneRM, e1rm(160, 8), 0.5),
       `⚠️ and NOT e1rm(160 × 8) (${e1rm(160, 8).toFixed(1)} vs ${db.oneRM.toFixed(1)}): the k-factor `
       + 'grows with the log of the weight, so the two differ by pounds — this is the same assertion '
       + 'as before with the sides swapped, and it is what stops a screen drifting onto the other one');
    ok(near(db.confidence, 0.85 * 0.65, 1e-9) && db.band.key === 'good',
       'a recorded non-key lift’s confidence is the rep factor (8 reps: 0.85) times the ratio’s '
       + 'quality (dumbbell bench: 0.65) — the level is read THROUGH the ratio even though the '
       + 'pounds were never converted, so the band has to price it');
  }

  /* ---- reps-only work is kept, not dressed as a 1RM ---- */
  ok(r.repsOnly.length === 1 && r.repsOnly[0].name === 'Pull-Up' && r.repsOnly[0].reps === 12
     && !byLift(r.other, 'Pull-Up'),
     '⚠️ a pull-up with no weigh-in has a true best (12 reps) and no honest pound figure — it is '
     + 'returned in `repsOnly` so the screen can list it, never silently dropped and never given a '
     + '1RM in pounds it does not have');

  /* ---- "people like them" is the account’s own setting, assumptions stated ---- */
  ok(Array.isArray(r.assumed) && r.assumed.length === 0 && r.profile.assumed.length === 0,
     'a complete profile assumes nothing, and says so with an empty list rather than a missing one');
  {
    const bare = rankedLifts({ sessions, exMap, muscles,
      profile: { gender: null, bodyWeight: null, age: null, compare: null, missing: ['gender', 'body weight'] } });
    ok(bare.assumed.join() === 'sex,body weight' && bare.core.length === 8
       && byLift(bare.core, 'Barbell Curl').percentile !== null,
       '🚨 no sex and no weigh-in still RANKS — assumed male, compared against lifters of every '
       + 'size — and `assumed` carries both so the screen must say it, exactly as the muscle map '
       + 'has since 2026-09-06');
    ok(!(bare.profile.bodyWeight > 0),
       'and no body weight is invented on the way: the overlay widens the axis, it never fills the '
       + 'number');
    const women = rankedLifts({ sessions, exMap, muscles, profile: { ...profile, compare: { sex: 'female' } } });
    ok(byLift(women.core, 'Back Squat').percentile > byLift(r.core, 'Back Squat').percentile,
       '`profile.compare` is honoured — the same squat sits higher against women who lift, so the '
       + 'comparison group really is the account’s own setting and not a hard-coded population');
  }

  /* ---- Rule 6, and purity ---- */
  ok(!/\b(weak|strong|stronger|weaker)\b/i.test(JSON.stringify(r)),
     'no verdict word anywhere in the return — the colour is the screen’s, and it is the level ramp');
  ok(JSON.stringify(sessions) === before,
     'and it mutates nothing it was handed — pure, no clock, never imports store.js');
  ok(rankedLifts({}).core.length === 8 && rankedLifts({}).other.length === 0,
     'handed nothing at all it still returns the eight core rows, each with `oneRM: null`');
}

console.log(fails === 0 ? '\nAll checks passed.' : `\n${fails} check(s) FAILED.`);
process.exit(fails === 0 ? 0 : 1);
