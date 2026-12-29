// A lighter start after a long break, and the quick way back up (2026-12-29).
// Played forward through historyFor / lastSessionDate / suggestProgression /
// applySuggestion, the calls the workout screen makes. Seen failing on the old
// code, which repeated the old weight after any break.
//
// Run:  node tests/comeback-1229.test.mjs

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fails++; };

const P = await import('../js/progression.js');
const { BUILT_IN_EXERCISES } = await import('../js/exercises.js');
const { suggestProgression, applySuggestion, historyFor, lastSessionDate } = P;

const exOf = (n) => BUILT_IN_EXERCISES.find((e) => e.name === n);
const BENCH = exOf('Barbell Bench Press');
const CURL = exOf('Dumbbell Curl') || exOf('Dumbbell Bicep Curl');
const PULLUP = exOf('Pull-Up');
const ASSIST = exOf('Assisted Pull-Up');
ok(BENCH && CURL && PULLUP && ASSIST, 'the four lifts exist');

const START = Date.UTC(2026, 0, 5) / 86400000;
const iso = (n) => new Date((START + n) * 86400000).toISOString().slice(0, 10);
const S = (w, r, n = 3) => Array.from({ length: n }, () => ({ weight: w, reps: r }));
const at = (n, ex, sets, workoutId = 'w1') => ({ date: iso(n), workoutId, entries: [{ exerciseId: ex.id, sets }] });
const sorted = (rows) => [...rows].sort((a, b) => b.date.localeCompare(a.date));

const ask = (rows, ex, today, opts = {}) => {
  const sessions = sorted(rows);
  const where = { exerciseId: ex.id, workoutId: 'w1', exercise: ex };
  const history = historyFor(sessions, where);
  const last = lastSessionDate(sessions, where);
  const s = suggestProgression({
    history, exercise: ex, step: 5, bodyWeight: 180,
    daysSinceLast: Math.round((Date.parse(iso(today)) - Date.parse(last)) / 86400000), ...opts,
  });
  return { s, sets: applySuggestion(history[0].map((x) => ({ ...x })), s) };
};

/* ---- how much lighter, by how long ---- */
const base = [at(-14, BENCH, S(220, 5)), at(-7, BENCH, S(225, 5)), at(0, BENCH, S(225, 5))];
for (const [days, want, note] of [
  [28, 225, undefined], [55, 225, undefined],
  [70, 200, '11% lighter after 10 weeks off'],
  [200, 180, '20% lighter after 29 weeks off'],
  [900, 180, '20% lighter after 129 weeks off'],
]) {
  const { s, sets } = ask(base, BENCH, days);
  ok(s.kind === 'layoff' && s.weight === want && sets.every((x) => x.weight === want && x.reps === 5),
    `bench 225 × 5, ${days} days off → ${sets[0].weight} × ${sets[0].reps}`);
  ok(s.note === note, `  and the note reads ${JSON.stringify(s.note)}`);
  ok(s.fromWeight === 225, '  and it still knows last time was 225');
}

/* ---- nothing goes up, nothing silly at small weights ---- */
{
  let up = 0, big = 0, offStep = 0, reps = 0, n = 0;
  for (const ex of [BENCH, CURL]) {
    for (const step of [2.5, 5, 5.51155655]) {
      for (let k = 1; k * step <= 500; k++) {
        const w = k * step;
        for (const days of [21, 56, 100, 182, 400]) {
          const { s, sets } = ask([at(0, ex, S(w, 8))], ex, days, { step });
          n++;
          if (s.weight > w + 1e-6) up++;
          if (s.weight < w * 0.75 - 1e-6) big++;
          if (Math.abs(s.weight / step - Math.round(s.weight / step)) > 1e-6) offStep++;
          if (sets.some((x) => x.reps !== 8)) reps++;
        }
      }
    }
  }
  ok(up === 0 && big === 0 && offStep === 0 && reps === 0,
    `${n} cases: never heavier (${up}), never under three quarters (${big}), always a real step (${offStep}), reps kept (${reps})`);
}
ok(ask([at(0, BENCH, S(45, 10))], BENCH, 100).s.weight === 45, 'an empty bar stays an empty bar');
ok(ask([at(0, CURL, S(15, 10))], CURL, 100).s.weight === 15, 'a 15 lb dumbbell stays 15: the next one down is a third off');
ok(ask([at(0, CURL, S(15, 10))], CURL, 100).s.note === undefined, 'and nothing claims it is lighter');

/* ---- the whole ramp comes down, in order ---- */
{
  const ramp = [{ weight: 45, reps: 10 }, { weight: 135, reps: 5 }, { weight: 205, reps: 5 }, { weight: 225, reps: 5 }];
  const { sets } = ask([at(0, BENCH, ramp)], BENCH, 200);
  const w = sets.map((x) => x.weight);
  ok(w[0] === 45 && w[1] === 105 && w[2] === 160 && w[3] === 180, `45 / 135 / 205 / 225 after 200 days → ${w.join(' / ')}`);
  ok(sets.every((x, i) => x.reps === ramp[i].reps), 'with the same reps');
}

/* ---- pull-ups and the assist machine ---- */
{
  const added = ask([at(0, PULLUP, S(45, 6))], PULLUP, 100);
  ok(added.s.weight > 0 && added.s.weight < 45, `a +45 lb pull-up starts back at +${added.s.weight}`);
  const plain = ask([at(0, PULLUP, S(0, 8))], PULLUP, 200);
  ok(plain.s.weight === 0 && plain.s.note === undefined && plain.sets[0].reps === 8, 'a plain pull-up has no weight to drop');
  const help = ask([at(0, ASSIST, S(60, 8))], ASSIST, 100);
  ok(help.s.weight > 60 && help.s.weight < 120, `60 lb of help becomes more help, ${help.s.weight}, never less`);
  const blind = ask([at(0, ASSIST, S(60, 8))], ASSIST, 200, { bodyWeight: null });
  ok(blind.s.weight === 60, 'with no weigh-in the assist machine stays where it was');
}

/* ---- the way back up ---- */
const comeBack = (rows, day0, ex, sessions, opts) => {
  const all = [...rows];
  const did = [];
  for (let i = 0; i < sessions; i++) {
    const { sets } = ask(all, ex, day0 + i * 4, opts);
    did.push(sets[0].weight);
    all.push(at(day0 + i * 4, ex, sets));
  }
  return did;
};
{
  const ten = comeBack(base, 70, BENCH, 6);
  ok(ten[0] === 200 && ten.indexOf(225) > 0 && ten.indexOf(225) <= 4,
    `after 10 weeks, doing what it says: ${ten.join(' → ')}`);
  const half = comeBack(base, 200, BENCH, 7);
  ok(half[0] === 180 && Math.max(...half) >= 220 && half.every((w, i) => i === 0 || w >= half[i - 1]),
    `after 200 days: ${half.join(' → ')}`);
  ok(ten.every((w) => w <= 230) && half.every((w) => w <= 225), 'never past the old weight on the way');
  const missed = ask([...base, at(70, BENCH, S(200, 3))], BENCH, 74);
  ok(missed.s.weight === 200, 'a first session that missed its reps does not earn the climb');
}

/* ---- a break has to be a real one ---- */
{
  const elsewhere = [...base, at(63, BENCH, S(225, 5), 'other')];
  ok(ask(elsewhere, BENCH, 70).s.weight === 225, 'benching last week in another workout is not a break');
  const everyNine = [at(0, BENCH, S(225, 5)), at(63, BENCH, S(200, 5))];
  ok(ask(everyNine, BENCH, 126).s.weight === 200, 'somebody who does a lift every nine weeks is lowered once, not every time');
  ok(ask(everyNine, BENCH, 63 + 250).s.weight === 160, 'but a much longer break after that does count');
}

ok(P.PROGRESSION_WHY.some((t) => /10 % lighter/.test(t)) && !P.PROGRESSION_WHY.some((t) => /will not tell you to go lighter/.test(t)),
  'and the Goals help says what the app now does');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
