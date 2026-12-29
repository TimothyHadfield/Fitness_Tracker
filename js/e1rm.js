// Rep normalisation.
//
// The problem: 45 lbs x 4 reps and 25 lbs x 10 reps are not comparable as raw
// weight, so a benchmark chart that plots weight alone is misleading.
//
// The fix is indirect. Convert every entry to an estimated one-rep max — a
// rep-count-free common currency — then convert back down to whichever rep
// count we want to display at. Both directions use the same curve, so an entry
// already at the target rep count round-trips to exactly itself.
//
// Formula: Marzagao (2026), fitted on 303,494 near-failure sets across 388
// exercises. It generalises Epley by letting the rep-to-1RM conversion factor
// vary with the weight lifted instead of being fixed:
//
//   1RM  = w * (1 + (r - 1)^0.85 / k(w))
//   k(w) = -2.55 + 4.58 * ln(w)              w in KILOGRAMS, never under 12
//                                            (K_FLOOR below, 2026-12-29)
//
// Why weight-dependent: the reps<->%1RM curve genuinely differs by exercise
// (Nuzzo et al. 2024 found exercise type is the ONLY meaningful moderator —
// not sex, age, or training status). Weight stands in for exercise type, since
// light lifts tend to be small-muscle isolation work with a steep curve and
// heavy lifts are large compound movements with a flat one. Every classical
// formula (Epley, Brzycki, Mayhew, Wathen) uses one fixed factor for every
// exercise, which is why they misfire across a 265-exercise library.
//
// See docs/research.md section 1 for the evidence and the limits.
//
// 2026-09-13 (docs/strength-accuracy-plan.md §2.2, §2.7): the chart's rep
// ceiling is 15 like the evidence gate; a burnout set no longer votes for the
// chart's rep target; a weigh-in carried forward ages (BW_STALE_DAYS); and the
// "any unit" claim on e1rm() is corrected — it is pounds, and always was.

import { bodyWeightFractionFor } from './exercises.js';

const ALPHA = 0.85;   // sub-linear rep scaling
const A = -2.55;      // k intercept
const B = 4.58;       // k slope on ln(weight)

export const LB_PER_KG = 2.2046226218;

// The fit alone needs a floor at B rather than the paper's 0.5. Below k = B the
// published curve is DECREASING in weight — a heavier lift would score a lower
// 1RM, which is nonsense and would break the inverse. The turning point sits at
// exactly k = B (w ~ 4.74 kg / 10.5 lbs). Holding k constant below any point at
// or above it keeps the curve strictly increasing everywhere, so the inversion
// below always has a unique answer.
const FIT_FLOOR = B;

/* 🔄 2026-12-29 (Tim approved): THE FLOOR IS 12, NOT B, so light weights stop
 * reading far too strong. 20 × 10 was called a 37 lb max; it is 31 now.
 *
 * k falls with the weight typed, for a barbell, cable or machine as much as a
 * dumbbell. The paper never saw a real max: it was fitted so that sets AGREE
 * with each other. Against sets taken at 60 % and 80 % of a max that was really
 * lifted (docs/research.md §1.7: 48 people, arm curls and leg extensions), it
 * read loads under 35 kg 15 % too strong on average, and 34–44 % for older
 * women's curls. The k those sets imply runs 11 to 23 there and never 5 to 10.
 * At 12 the same sets read 6 % strong. A higher floor would fit a little closer
 * still, but 12 is where the fit already is at 24 kg, so NOTHING FROM 53 LB UP
 * MOVES AT ALL. */
export const K_FLOOR = 12;

export function kFactor(weightKg) {
  return Math.max(K_FLOOR, A + B * Math.log(weightKg));
}

/**
 * Two sets of one lift, compared: the curve as fitted, with no raised floor.
 *
 * ⚠️ NOT A MAX, and nothing may print it as one. "Is 30 × 8 harder than 25 × 12"
 * is the question the paper was fitted on (300,000 pairs of nearby sets), so its
 * own k answers it; how far a light set is from one real rep is the question it
 * never saw, and e1rm() answers that. Used by progression.js and, below, by
 * normalizeWeight() for the charts.
 */
export function setDifficulty(weight, reps) {
  const w = Number(weight);
  const r = Number(reps);
  if (!(w > 0) || !(r >= 1)) return null;
  return w * (1 + Math.pow(r - 1, ALPHA) / Math.max(FIT_FLOOR, A + B * Math.log(w / LB_PER_KG)));
}

// Estimated 1RM, in POUNDS. ~~in whatever unit `weight` came in — the
// conversion to kg is internal to k(w), and the result scales linearly with the
// input~~ — that was wrong (docs/strength-accuracy-plan.md §2.7): the result
// is linear in `weight` but k(w) is NOT, so a kilogram fed in here is read as a
// pound and lands on the wrong part of the curve. Every caller passes pounds;
// `repsForWeight()` below says so too, and now the two comments agree.
//
// ⚠️ A LOGGED SET DOES NOT COME HERE DIRECTLY ANY MORE (2026-09-13). The load
// convention — per hand then doubled, body weight in, help subtracted — is
// decided once in js/set-e1rm.js, and `setE1rm()` is what a set goes through.
// This stays the bare curve for callers that already hold a total load.
export function e1rm(weight, reps) {
  const w = Number(weight);
  const r = Number(reps);
  if (!(w > 0) || !(r >= 1)) return null;
  if (r === 1) return w;
  return w * (1 + Math.pow(r - 1, ALPHA) / kFactor(w / LB_PER_KG));
}

// Inverse: the weight that would produce this e1RM at `reps`.
// e1rm() is strictly increasing in weight (see K_FLOOR), so bisection is safe.
export function weightForReps(target, reps) {
  const t = Number(target);
  const r = Number(reps);
  if (!(t > 0) || !(r >= 1)) return null;
  if (r === 1) return t;
  let lo = 0, hi = t;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (e1rm(mid, r) < t) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The OTHER inverse: how many reps `weight` allows, given a one-rep max.
 *
 * ⚠️ THIS ONE IS CLOSED FORM AND `weightForReps` IS NOT, and the asymmetry is
 * not an oversight in either. Going to a weight, k depends on the unknown, so
 * there is no closed form and it bisects. Going to a rep count, the weight is
 * given, so k(w) is a constant and r falls straight out:
 *
 *     1RM = w · (1 + (r−1)^α / k(w))     ⇒     r = 1 + [ k(w) · (1RM/w − 1) ]^(1/α)
 *
 * Returns `null` at or above the one-rep max, because there is no rep count
 * there — that is what a maximum means — and a caller printing "0 reps" would
 * be saying something different and wrong.
 *
 * ── 🚨 TWO THINGS A CALLER MUST NOT FORGET ────────────────────────────────
 *
 * 1. **THIS ANSWERS "REPS TO MOMENTARY FAILURE", WHICH IS NOT WHAT PEOPLE DO.**
 *    docs/research.md §3, graded 🟢: asked to predict their own reps to failure,
 *    141 lifters under-guessed — experienced ones by 1–2, less experienced by
 *    4–5 — and even believing you are at failure you typically have reps left.
 *    The app has no reps-in-reserve field and never will (D28), so this number
 *    is systematically HIGHER than the reps somebody will actually stop at.
 *    Present it as a rough guide, never as a target or a prescription.
 *
 * 2. **IT IS THE MARZAGAO CURVE, AND THE REPO HOLDS A SECOND CURVE THAT
 *    DISAGREES.** docs/research.md §2 (Nuzzo et al. 2024, graded 🟢 — 952
 *    tests, 7,289 people) publishes a reps-at-%1RM table saying ~9 reps at 80 %
 *    on the bench and ~13 on the leg press. This function says ~7 at 80 % on a
 *    bench-press-weight load. **They disagree by about two reps and nothing
 *    reconciles them.**
 *
 *    Marzagao is used anyway, and the reason is internal consistency rather
 *    than a belief that it is more accurate: every e1RM in this app comes from
 *    that curve, so predicting reps with a different one would mean somebody
 *    who performed the predicted reps produced an e1RM contradicting the
 *    estimate that suggested them. An app disagreeing with itself is worse than
 *    an app agreeing with the smaller of two literatures. Nuzzo's table is also
 *    sparse — only the 80 % and 70 % rows carry per-exercise figures at all,
 *    and it covers no rows, presses or isolation work (§2, "coverage gap").
 *
 * ⚠️ Weight is in POUNDS, like everything else here — `e1rm()` divides by
 * LB_PER_KG internally, so its "any unit" comment is wrong and this one is not.
 */
export function repsForWeight(target, weight) {
  const t = Number(target);
  const w = Number(weight);
  if (!(t > 0) || !(w > 0)) return null;
  if (w >= t) return null;
  const inner = kFactor(w / LB_PER_KG) * (t / w - 1);
  if (!(inner > 0)) return null;
  return 1 + Math.pow(inner, 1 / ALPHA);
}

// Same lift expressed at a different rep count.
//
// 🔄 2026-12-29: the LOWER of the two curves, which only differ under 53 lb.
// Restated at MORE reps that is the fitted one, so those points did not move
// with K_FLOOR and Tim's own example (25×10, 45×4, 35×10, 60×1, 45×10 at ten
// reps) still rises all the way. Restated at FEWER reps it is a guess toward
// the max, where the fitted one reads strong, so it is e1rm()'s, and at one rep
// it is e1rm() exactly: a two-rep weight can never pass the max.
export function normalizeWeight(weight, fromReps, toReps) {
  const from = Number(fromReps), r = Number(toReps);
  if (from === r) {
    const w = Number(weight);
    return w > 0 ? w : null;
  }
  if (r < from) {
    const max = e1rm(weight, from);
    return max === null ? null : weightForReps(max, r);
  }
  const t = setDifficulty(weight, from);
  if (t === null || !(r >= 1)) return null;
  let lo = 0, hi = t;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (setDifficulty(mid, r) < t) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ------------------------------------------------------------------ *
 * Body weight as resistance
 * ------------------------------------------------------------------ *
 *
 * A bodyweight movement logs the ADDED load and an assisted one logs the
 * SUBTRACTED load, so neither number is the load on the muscle and neither is
 * comparable to a barbell's. That is why both were refused outright — see the
 * old comment preserved under canNormalize().
 *
 * ⚠️ THE ASSIST HALF OF THIS WAS DEAD CODE UNTIL 2026-08-24. The `spec.assist`
 * branch below was written with the bodyweight work and no exercise could set
 * the flag — `Assisted Pull-Up` had no fraction entry, and bodyWeightFractionFor()
 * hardcoded `assist: false`. So the one assist machine in the app went through
 * the ordinary weighted path instead, where more weight reads as a harder set.
 * If you are adding an assisted exercise, the flag goes on the TABLE ENTRY in
 * exercises.js; nothing here needs changing.
 *
 * What changed is that body weight is recorded as a dated series, so the
 * missing term is available:
 *
 *   total resistance = fraction x body weight + added        (bodyweight)
 *   total resistance = fraction x body weight - assistance   (assisted)
 *
 * TWO NUMBERS, HELD TO DIFFERENT STANDARDS, and keeping them apart is the whole
 * honesty of this feature:
 *
 *   `fraction` — how much of your body weight the movement actually carries.
 *     PUBLISHED BIOMECHANICS ONLY. It lives in exercises.js with a source on
 *     every entry, and an exercise with no published figure gets no entry and
 *     stays unrankable. This is not a place to reason from first principles.
 *
 *   `ratio`    — what that resistance is worth against the muscle's key lift.
 *     A reasoned estimate, exactly like every other entry in the RATIOS table
 *     in muscle-evidence.js, and carrying a quality that says so.
 *
 * ⚠️ THE BODY WEIGHT MUST BE THE ONE FROM THE DATE OF THE SET. Somebody who has
 * lost 20 lb must not have last year's pull-ups re-scored at today's weight —
 * that would rewrite their history every time they stood on a scale, and it
 * would move in the wrong direction (losing weight would make their old
 * pull-ups look easier). bodyWeightOn() is what enforces it.
 */

// A weigh-in carried FORWARD is what your weight was; a weigh-in carried
// BACKWARD is an assumption. Both are usable, one is worth less.
export const EXTRAPOLATED_BW_QUALITY = 0.70;

/**
 * How fast a weigh-in carried FORWARD loses its worth — 2026-09-13
 * (docs/strength-accuracy-plan.md §2.7, agent C's D10).
 *
 * ~~A carried-forward weigh-in was worth full quality whatever the gap~~: a
 * single weigh-in two years old scored every pull-up since at that weight, with
 * the same q as one taken that morning. Now
 *
 *     quality = max(EXTRAPOLATED_BW_QUALITY, 1 − gapDays / BW_STALE_DAYS)
 *
 * so a weigh-in from this morning is worth 1, one from a year ago 0.5 of the
 * way to the floor, and one older than two years is worth exactly what a
 * backward-carried assumption is — never less, because a weight you DID have
 * is never worse evidence than one you are assumed to have had.
 *
 * ⚠️ 730 DAYS IS JUDGED, NOT MEASURED. Nothing published says how fast an
 * adult's weight drifts from a stale reading; what is known is that it drifts,
 * and that the floor here can only ever WITHHOLD credibility from a
 * body-weight lift — it cannot raise one. That asymmetry is what lets a judged
 * constant stand in for a measured one, the same argument FATIGUE_HALF_SETS
 * makes in muscle-evidence.js.
 */
export const BW_STALE_DAYS = 730;

function dayNumber(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return null;
  // Date.UTC on both sides, so this is a pure day count with no local/UTC mix
  // and no DST hole. Both operands are bare calendar dates, never instants.
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000;
}

/* 🆕 2026-10-17 (motion audit): THE SORTED SERIES IS KEPT PER ARRAY. Every
 * call used to re-parse and re-sort every weigh-in, and a Profile build asks
 * once per set — measured as the single largest self-time on that screen's
 * first open (103 ms at 1× CPU). Kept in a WeakMap keyed by the array the
 * caller handed in, so it dies with the array.
 *
 * ⚠️ A HIT IS CHECKED, NOT TRUSTED. The store hands out fresh copies of its
 * lists, but a caller could still edit a row or the array in place; so the
 * kept entry remembers each row object and the weight/date it read off it, and
 * any difference recomputes. That check is one pass of comparisons — no date
 * parsing, no sort — which is what made the old call expensive. */
const sortedCache = new WeakMap();
function sortedWeighIns(rows) {
  if (!Array.isArray(rows)) return [];
  const kept = sortedCache.get(rows);
  if (kept && kept.refs.length === rows.length && kept.refs.every((r, i) => rows[i] === r
    && (!r || (r.weight === kept.w[i] && r.date === kept.d[i])))) {
    return kept.usable;
  }
  const usable = rows
    .map((r) => ({ weight: Number(r && r.weight), date: r && r.date, day: dayNumber(r && r.date) }))
    .filter((r) => r.weight > 0 && r.day !== null)
    .sort((a, b) => a.day - b.day);
  sortedCache.set(rows, {
    refs: rows.slice(),
    w: rows.map((r) => (r ? r.weight : undefined)),
    d: rows.map((r) => (r ? r.date : undefined)),
    usable,
  });
  return usable;
}

/**
 * What you weighed on `date`, from the dated weigh-in series.
 *
 * @param {Array} rows  [{ date: 'YYYY-MM-DD', weight }] in any order, POUNDS
 * @param {string} date the day of the SET, not today
 * @returns null if there is not a single weigh-in on record, else
 *   { weight, date, basis, gapDays, quality }
 *     basis 'carried'      — the newest weigh-in at or before that day. Its
 *                            quality falls with the gap (BW_STALE_DAYS), never
 *                            below the extrapolated floor.
 *     basis 'extrapolated' — every weigh-in is LATER, so the earliest one is
 *                            carried backward. An assumption, and priced as one.
 *
 * Returning null rather than falling back to today's weight is the point. "We
 * don't know" has to survive all the way to the screen; a silently guessed body
 * weight would make up a number and show it in the same colour as a measured
 * one, which is Rule 5 in reverse.
 */
export function bodyWeightOn(rows, date) {
  const day = dayNumber(date);
  const usable = sortedWeighIns(rows);
  if (!usable.length || day === null) return null;

  // The newest weigh-in at or before `day`: a binary search over the sorted
  // list (same answer as walking it; equal days keep their sorted order, and
  // the LAST of them wins, as the walk did).
  let lo = 0, hi = usable.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (usable[mid].day <= day) lo = mid + 1; else hi = mid; }
  const best = lo > 0 ? usable[lo - 1] : null;
  if (best) {
    const gapDays = day - best.day;
    return {
      weight: best.weight, date: best.date, basis: 'carried',
      gapDays,
      // Ages with the gap — see BW_STALE_DAYS. A same-day weigh-in is worth 1.
      quality: Math.max(EXTRAPOLATED_BW_QUALITY, 1 - gapDays / BW_STALE_DAYS),
    };
  }
  const first = usable[0];
  return {
    weight: first.weight, date: first.date, basis: 'extrapolated',
    gapDays: first.day - day, quality: EXTRAPOLATED_BW_QUALITY,
  };
}

/**
 * The load actually resisted by one set of a bodyweight or assisted movement.
 *
 * @returns null when this exercise has no published fraction, or when no body
 *   weight is known. Null means UNRANKABLE and must stay visible as such.
 *   Otherwise { load, fraction, quality, base, added, assist }.
 */
export function totalResistance(exercise, loggedWeight, bodyWeight) {
  const spec = bodyWeightFractionFor(exercise);
  if (!spec) return null;
  const bw = Number(bodyWeight);
  if (!(bw > 0)) return null;

  const base = spec.fraction * bw;
  // A reps-only exercise logs no weight at all, which is not a missing number —
  // it is zero added load, and the resistance is fully determined without it.
  const extra = Number(loggedWeight);
  const added = Number.isFinite(extra) && extra > 0 ? extra : 0;

  const load = spec.assist ? base - added : base + added;
  // More assistance than your own body weight is not a lighter lift, it is a
  // nonsense entry. Refuse rather than produce a negative resistance.
  if (!(load > 0)) return null;

  return { load, fraction: spec.fraction, quality: spec.quality, base, added, assist: Boolean(spec.assist) };
}

/* ------------------------------------------------------------------ *
 * Which exercises this can honestly be applied to
 * ------------------------------------------------------------------ */

// The original reasoning, kept because it is still true of every bodyweight
// exercise WITHOUT a published fraction:
//
//   Bodyweight movements are excluded because the logged weight is the ADDED
//   load, not the total resistance — a dip logged at 25 lbs is really bodyweight
//   plus 25, and the ratio between the two shifts as the added weight changes,
//   so the distortion is not a constant offset that cancels out. The source
//   study excluded these outright for the same reason.
//
//   Assisted movements are worse: there the logged weight is assistance, so more
//   weight means an easier lift. Normalising would inverse the whole chart.
//
// What has changed is only that the missing term is now computable — for the
// exercises somebody has actually measured. The rest stay refused.
//
// ⚠️ Note what the paragraph above is and is not saying, because the assist
// entry added on 2026-08-24 does not contradict it. Normalising the RAW number
// would still invert the chart; nothing normalises the raw number. What is
// charted is `fraction × body weight − assistance`, which rises as the
// assistance falls. The regex below is now only a fallback for an assisted
// exercise with no fraction entry, and it must stay: the day somebody adds
// "Assisted Dip" to the library without adding a fraction for it, this is what
// stops the stack setting being read as a load.
//
// ⚠️ `opts` is not optional decoration. Called with one argument this returns
// exactly what it always did, because one argument means "I have not looked up
// a body weight" — which is the true state of any caller that has not been
// wired up, and of any user with no weigh-in at all. A bodyweight movement
// becomes normalisable only when a caller hands over a real body weight.
export function canNormalize(exercise, opts) {
  if (!exercise || !Array.isArray(exercise.fields)) return false;
  const spec = bodyWeightFractionFor(exercise);
  if (spec) {
    if (!exercise.fields.includes('reps')) return false;
    return Number(opts && opts.bodyWeight) > 0;
  }
  if (!exercise.fields.includes('weight') || !exercise.fields.includes('reps')) return false;
  if (exercise.equipment === 'Bodyweight') return false;
  if (/^assisted\b/i.test(exercise.name || '')) return false;
  return true;
}

// Why normalisation is unavailable, for the caption. Null when it is available.
//
// Same arity rule as canNormalize(), for the same reason: with one argument the
// wording is unchanged, because a caller that has not looked up a body weight
// really is still charting added load. With `opts` it can say the true and far
// more useful thing — that a weigh-in is the missing piece.
export function normalizeBlockedReason(exercise, opts) {
  if (!exercise || !Array.isArray(exercise.fields)) return null;
  const spec = bodyWeightFractionFor(exercise);
  if (spec) {
    if (!opts) {
      if (!exercise.fields.includes('weight')) return null;
      return spec.assist
        ? 'the logged weight is assistance, not resistance'
        : 'the logged weight is added load, not your total resistance';
    }
    if (!exercise.fields.includes('reps')) return null;
    if (!(Number(opts.bodyWeight) > 0)) {
      return 'we don’t know what you weighed — log a weigh-in and this becomes chartable';
    }
    return null;
  }
  if (!exercise.fields.includes('weight') || !exercise.fields.includes('reps')) return null;
  if (/^assisted\b/i.test(exercise.name || '')) {
    return 'the logged weight is assistance, not resistance';
  }
  if (exercise.equipment === 'Bodyweight') {
    return 'nobody has measured how much of your body weight this one carries';
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Choosing the rep count to compare at
 * ------------------------------------------------------------------ */

export const MIN_TARGET_REPS = 1;
// ~~20~~ 15 since 2026-09-13 (docs/strength-accuracy-plan.md §2.2, decision l).
// The chart's rep target used to be allowed five reps PAST the point where the
// app refuses to read a maximum from a set, so three 25-rep sets could set the
// chart to 20 and plot every real set normalised to a rep count the curve is
// not trusted at. The ceiling is now the same number as the evidence gate
// below, and it is declared as that number so the two cannot drift apart.
export const MAX_TARGET_REPS = 15;

/**
 * The most reps a set may have and still count as EVIDENCE of a maximum (D5:
 * "don't normalise above 15").
 *
 * MAX_TARGET_REPS is a different thing — it caps the rep count a chart may be
 * *displayed* at, where the user has asked for it explicitly. This caps what
 * the app is willing to infer a 1RM from on its own. ~~They differ~~ Since
 * 2026-09-13 they are the same number: a target the curve cannot be trusted at
 * is not a target worth offering.
 *
 * Worth stating why it matters, because leaving it unenforced was a real bug:
 * the formula happily extrapolates 135x25 to 258 lb, which beat a genuine
 * 205x5 top set and promoted a muscle a whole level on the strength of a
 * burnout set.
 */
export const MAX_EVIDENCE_REPS = 15;

/** Is this set something a maximum can honestly be inferred from? */
export function isRankableSet(reps) {
  const r = Number(reps);
  return Number.isFinite(r) && r >= 1 && r <= MAX_EVIDENCE_REPS;
}

/**
 * 🚨 THE MUSCLE MAP'S OWN CEILING, AND IT IS THE ONLY THING THAT MAY USE IT —
 * 2026-09-23, on Tim's instruction to make the calves and the neck rank like
 * every other muscle. `docs/calf-neck-ranking-plan.md` §1.5 option B, taken
 * narrow rather than global.
 *
 * ⚠️ `MAX_EVIDENCE_REPS` IS STILL 15 AND `isRankableSet()` IS UNCHANGED. The
 * charts, the personal bests, progression, the comparison screen and
 * `setE1rm()` all keep the old gate, deliberately: raising the global number
 * would move a bench-press figure on a screen nobody asked about, and D5's 15 is
 * what stops the burnout bug it was written for — 135 × 25 extrapolates to
 * 258 lb, which beat a real 205 × 5 top set and promoted a muscle a whole level
 * on the least informative set of the week.
 *
 * ── SO WHY IS 25 HONEST HERE AND NOT THERE? ─────────────────────────────────
 *
 * **Because the map's blend is inverse-variance and the other callers' is not.**
 * `rateMuscle()` weights every reading by 1/σ² (`readingSigma()` in
 * muscle-evidence.js), so a long set does not have to be BELIEVED to be
 * admitted — it can be PRICED, and the price is measured rather than judged.
 * `tools/build-rep-sigma.mjs` now runs to 25 and reports the disagreement
 * between the seven classical formulas of `docs/research.md` §1.2 at every rep
 * count: 9.6 % at 15, 18.8 % at 20, 34.1 % at 25. Through 1/σ² a 20-rep set
 * carries about 31 % of a 15-rep set's vote on a key lift and a 25-rep set about
 * 10 %. It speaks, quietly, and a real 8-rep set drowns it out nine times over.
 *
 * Everywhere else one set becomes ONE PRINTED NUMBER — a personal best, a chart
 * point, a suggested working weight — and there is no 1/σ² to pay with. A
 * number is either shown or it is not, so 15 stays.
 *
 * 🛑 25 RATHER THAN 30, AND THE REASON IS THE CLAMP. At 30 reps σ_rep is 61 %,
 * past `SIGMA_MAX` (0.50) in muscle-evidence.js — every set from 30 up would
 * price identically, so the pricing would stop being a measurement and start
 * being a floor. 25 is the last rep count the blend can still tell apart.
 *
 * ⚠️ THE ERROR DIRECTION IS UP, AND ONLY UP, AND THAT IS THE COST TIM ACCEPTED.
 * Admitting a set the curve extrapolates further can only ever read stronger:
 * a 180 lb man's 120 lb calf raise reads 192 lb at 15 reps and 233 lb at 25,
 * p20.2 → p30.6. On the calf standard — the second-widest in the file — that is
 * five points per five reps inside one level; on a narrow standard like the
 * bench it would cross two level boundaries, which is exactly why this ceiling
 * does not leave the map. `docs/fatigue-plan.md` §4 refuses this move in writing
 * for the global case, and it is still refused there.
 */
export const MAX_MAP_REPS = 25;

/**
 * Is this set something the MUSCLE MAP may price? Same shape as
 * `isRankableSet()`, ceiling `MAX_MAP_REPS`.
 *
 * ⚠️ One caller, and it should stay that way: `buildObservations()` in
 * js/strength-observations.js. If a second module wants this, the question to
 * ask first is whether that module blends at 1/σ² — if it prints, it wants
 * `isRankableSet()`.
 */
export function isMapRankableSet(reps) {
  const r = Number(reps);
  return Number.isFinite(r) && r >= 1 && r <= MAX_MAP_REPS;
}

// Returns null for anything that is not a usable rep count. The explicit type
// guard matters: Number(null) and Number('') are both 0, which would otherwise
// clamp up to 1 and turn missing data into a silent "1 rep".
export function clampReps(n) {
  if (typeof n !== 'number' && typeof n !== 'string') return null;
  if (typeof n === 'string' && n.trim() === '') return null;
  const r = Math.round(Number(n));
  if (!Number.isFinite(r)) return null;
  return Math.min(MAX_TARGET_REPS, Math.max(MIN_TARGET_REPS, r));
}

// The rep count that appears most often in what was actually recorded.
// Ties go to the one used most recently — that tracks what you are doing now
// rather than what you did a year ago.
//
// Deliberately computed over ALL observations, never over the plotted series:
// the plotted series depends on the target, so deriving the target from it
// would be circular and the chart could not settle.
//
// ⚠️ A SET ABOVE MAX_EVIDENCE_REPS DOES NOT VOTE (2026-09-13, plan §2.2).
// Before this, clampReps() folded a 25-rep burnout set down to the ceiling, so
// three of them elected a target at the very top of the range — the rep count
// the curve is least trusted at, chosen by the sets that are not evidence of a
// maximum at all. D5 says those sets are not read for a max; they do not get
// to pick the rep count everything else is normalised to either.
export function modalReps(observations) {
  const tally = new Map();
  for (const o of observations || []) {
    if (!isRankableSet(o && o.reps)) continue;
    const r = clampReps(o && o.reps);
    if (r === null) continue;
    const prev = tally.get(r);
    const date = (o && o.date) || '';
    if (!prev) tally.set(r, { reps: r, count: 1, latest: date });
    else {
      prev.count++;
      if (date > prev.latest) prev.latest = date;
    }
  }
  if (!tally.size) return null;
  return [...tally.values()].sort(
    (a, b) => b.count - a.count || b.latest.localeCompare(a.latest) || b.reps - a.reps,
  )[0].reps;
}

// Prediction quality degrades above roughly 10 reps, and past ~15 the set is
// limited by breathing, grip, and pain tolerance rather than strength.
export function repConfidence(reps) {
  const r = Number(reps);
  if (r <= 10) return 'good';
  if (r <= 15) return 'fair';
  return 'poor';
}
