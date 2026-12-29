// Progression — what to put on the bar next time.
//
// docs/goals-plan.md §8 · docs/research.md §12. Tim, 2026-08-18:
//   "The amount that the weight or reps increase should have nothing to do with
//    your goal. However, it should still have a system… Most of the time
//    increasing the weight (even by a little) is too much, so a good system
//    could be increase the reps by 1 for 2-3 weeks, and then increase the weight
//    while going back down in reps."
//
// That is double progression, and it is the American College of Sports Medicine
// position stand ("Progression Models in Resistance Training for Healthy
// Adults", 2009) almost word for word.
//
// ── ⚠️ THIS IS THE ONE PART OF THIS APP THAT COULD HURT SOMEBODY ─────────────
//
// Everything else here can only be wrong on a screen. This suggests a weight a
// person will then try to lift, so the two rules below are not style points.
//
// 1. ⚠️ NOTHING IN THIS FILE MAY READ A GOAL, A DEADLINE, OR HOW FAR BEHIND
//    ANYBODY IS. goals-plan §3.1: load that follows a calendar pushes hardest at
//    exactly the wrong moment. Somebody who has missed two weeks is "behind
//    schedule", and handing them a HEAVIER weight for it is backwards — the
//    correct response to a lay-off is to come back lighter. The same logic
//    pushes harder on the week somebody slept badly, is ill, or is stressed.
//
//    ⚠️ THAT IS WHY THIS IS ITS OWN MODULE AND NOT PART OF goals.js. It imports
//    nothing from Goals, is handed no goal and no date, and has no clock. The
//    refusal is structural rather than a promise in a comment, and there is a
//    test that feeds a goal, a deadline and a deficit in through the options bag
//    and requires the output to be byte-identical.
//
//    Every progression model that works — double progression, autoregulation,
//    RIR- and velocity-based — reads WHAT YOU JUST DID. None of them read a
//    calendar. This one reads your last two sessions of this exercise, and
//    nothing else.
//
// 2. ⚠️ A CLOCK MAY SUPPRESS A SUGGESTION. IT MAY NEVER CREATE OR INCREASE ONE.
//
//    Rule 1 says nothing may get heavier because a deadline is close. The same
//    harm arrives from the other side: handing somebody a heavier weight than
//    they have touched in a month is exactly what §3.1 exists to prevent,
//    whether the trigger is a deadline or a gap. §3.1's objection was never
//    "clocks are forbidden" — it was that TIME MUST NOT MAKE THE APP ASK FOR
//    MORE.
//
//    So this module accepts exactly one temporal fact, `daysSinceLast`, and it
//    is a plain day count measured by the caller — there is still no clock in
//    here and nothing to compare a deadline against (historyFor() only counts
//    the days between two stored sessions). All it can do is take away: after a
//    gap the app falls back to last time's numbers, and after a long one to
//    lighter ones, and says why in one sentence.
//
//    ⚠️ THE ASYMMETRY IS THE RULE, not a condition attached to one branch.
//    🔄 Until 2026-12-29 a gap never prescribed a reduction either ("nobody has
//    measured one"). Studies have, for long breaks, and Tim approved using
//    them: see COMEBACK below. Under eight weeks off it still only holds. The
//    way back up afterwards is earned by the session done, never by the
//    calendar, and stops at the old weight. A swept test asserts the property
//    directly: across every lift, weight and history, adding a gap of any
//    length can never produce a suggestion heavier than the same history with
//    no gap at all.
//
// 3. ⚠️ PROPOSE, NEVER IMPOSE. This pre-fills, exactly as the runner already
//    pre-fills last time's numbers, and it says out loud that it is a
//    suggestion. Tim's own note in vision.md §1.2: "Silent adjustment is the
//    kind of thing that destroys trust if it is wrong once."
//
// ── THE RULE ─────────────────────────────────────────────────────────────────
//
//   1. Hold the load and add reps up the range.
//   2. When the top of the range is hit on TWO CONSECUTIVE sessions, add the
//      smallest load increment that lands inside 2–10 %, and drop the reps back
//      to the bottom of the range.
//   3. Size the step by the lift — the position stand says "on the basis of
//      muscle group size and involvement".
//   4. When no honest increment exists, SAY SO, and suggest another rep, an
//      extra set, or microplates. research.md §12.2: a 5 lb jump only enters the
//      2–10 % band at 50 lb and above, so for most isolation work, most dumbbell
//      work and every beginner's compounds a rep is the only increment fine
//      enough. Silently proposing a 17 % jump would be worse than saying it.
//
// Pure: no DOM, no store, no clock. Same shape as e1rm.js, set-types.js,
// volume-map.js and optimal.js.

import { volumeContributions } from './volume-map.js';
// setDifficulty, not e1rm: this file only asks which of two sets is harder.
import { totalResistance, MAX_EVIDENCE_REPS, setDifficulty } from './e1rm.js';
import { bodyWeightFractionFor } from './exercises.js';

/* ------------------------------------------------------------------ *
 * The published numbers
 * ------------------------------------------------------------------ */

/**
 * ACSM 2009, stated directly in the position stand: "a 2–10 % increase in load
 * should be applied when the individual can perform the current workload for
 * one to two repetitions over the desired number on two consecutive training
 * sessions", the size chosen "on the basis of muscle group size and
 * involvement".
 *
 * ⚠️ research.md §12.4: this band is a practitioner consensus, not a
 * dose–response curve. 🟡 on the exact numbers, 🟢 on the shape.
 */
export const LOAD_BAND = { min: 0.02, max: 0.10 };

/**
 * "Muscle group size and involvement" made computable, and it is the ONLY place
 * the app's own judgement enters the load rule.
 *
 * A lift gets the top of the band when it is BOTH a large muscle group AND
 * trains more than one muscle. Everything else — every isolation movement, and
 * every small-group lift — is capped at half the band.
 *
 * ⚠️ IT ERRS SMALL ON PURPOSE. Every case this rule gets wrong, it gets wrong by
 * proposing a lighter jump than it could have, which is the only direction it is
 * safe to be wrong in. An exercise the app has never seen falls through to the
 * cautious half too.
 */
export const ISOLATION_MAX = 0.05;

const LARGE_GROUPS = new Set(['Chest', 'Back', 'Quads', 'Hamstrings', 'Glutes', 'Full Body']);

export function isCompound(exercise) {
  if (!exercise || !exercise.muscle) return false;
  if (!LARGE_GROUPS.has(exercise.muscle)) return false;
  return volumeContributions(exercise).length > 1;
}

export function loadCeiling(exercise) {
  return isCompound(exercise) ? LOAD_BAND.max : ISOLATION_MAX;
}

/**
 * The rep ranges double progression walks up.
 *
 * ⚠️ THE LADDER IS OURS AND IS LABELLED AS OURS. The app has no field for a
 * prescribed rep range — a workout stores a set COUNT, not a range — so the
 * range has to be inferred from what somebody is actually doing. The ladder is
 * the ordinary set of training ranges; 8–12 is the one the position stand names
 * for novices, and 3–12 is inside the 1–12 RM it gives for everyone else.
 *
 * The first band whose top is at least your rep count wins, so a rep count
 * sitting on a boundary is at the TOP of the lower band rather than the bottom
 * of the higher one. That matters: it is what lets somebody running 3×8 earn a
 * load increase at 8 instead of being walked up to 12 first.
 *
 * Under 3 reps falls into 3–5 rather than getting a band of its own. A band
 * ending at 1 or 2 would mean a load increase dropping somebody to a single,
 * which is a far larger change than this rule should ever propose.
 */
export const REP_BANDS = [[3, 5], [6, 8], [8, 12], [12, 15], [15, 20]];

/**
 * How long a gap has to be before the app stops proposing a step up.
 *
 * ⚠️ THIS NUMBER IS OURS AND NOTHING SUPPORTS IT, because nothing exists to
 * support it: research.md §12.4 records that the ACSM position stand "says
 * nothing about what to do after a missed block", and no other source here
 * offers a threshold either. It is a round judgement, labelled as one, in the
 * same way the rep ladder above is.
 *
 * Three weeks rather than two, for a reason that is at least stateable: a
 * fortnight between two sessions of one lift is inside plenty of people's
 * normal cadence — a low-frequency programme, a busy fortnight, an eight-day
 * cycle read across a holiday — and a threshold that fires on ordinary training
 * would withhold the feature from the people using it correctly.
 *
 * ⚠️ And the cost of being wrong is the argument for not agonising over it. Too
 * high and somebody gets one session at last time's numbers, which is exactly
 * what this app did before progression existed. Too low and the same. The
 * threshold cannot make anything heavier at any value, which is what makes a
 * guessed number acceptable here and would not make a guessed deload percentage
 * acceptable.
 */
export const LAYOFF_DAYS = 21;

/**
 * 🆕 2026-12-29 (Tim approved): HOW MUCH LIGHTER TO START AFTER A LONG BREAK.
 *
 * What was measured (docs/research.md §12.6 has the links): about four weeks off
 * costs next to nothing; athletes off for a mean of 7 weeks lost 14.5 %; squat
 * strength fell 13 % over 30 weeks and 17 % over 24 in two older studies. Lost
 * strength came back in about half the time it was lost.
 *
 * ⚠️ THE ROUND STEPS ARE OURS, fitted to those: 10 % from eight weeks, 20 % from
 * six months (a little past the measured loss, because it is a first day back).
 *
 * `COMEBACK_MAX_DROP` is for small weights: with 5 lb steps a 15 lb dumbbell can
 * only go to 10, a third off, so it stays put instead.
 */
export const COMEBACK = [
  { days: 182, drop: 0.20 },
  { days: 56, drop: 0.10 },
];
export const COMEBACK_DAYS = COMEBACK[COMEBACK.length - 1].days;
const COMEBACK_MAX_DROP = 0.25;
const EMPTY_BAR = 44;   // pounds, just under a 20 kg bar (44.09)

/** One weight after the drop: rounded down to a real step, or unchanged. */
function lighter(weight, { drop, step, barbell }) {
  const w = Number(weight);
  if (!(w > 0)) return weight;
  const s = Number(step) > 0 ? Number(step) : 5;
  const least = Math.max(s, w * (1 - COMEBACK_MAX_DROP), barbell && w >= EMPTY_BAR ? EMPTY_BAR : 0);
  let out = Math.floor((w * (1 - drop)) / s + 1e-6) * s;
  while (out < least - 1e-6) out += s;
  return out < w - 1e-6 ? out : w;
}

export function repRangeFor(reps) {
  const r = Number(reps);
  if (!Number.isFinite(r)) return REP_BANDS[2];
  const band = REP_BANDS.find((b) => r <= b[1]);
  return band || REP_BANDS[REP_BANDS.length - 1];
}

/**
 * The range this lift is being TRAINED in — read across recent sessions, not
 * from the last one alone.
 *
 * ⚠️ ONE SESSION CANNOT ANSWER THIS, AND READING IT FROM ONE SESSION MEANT THE
 * APP DESTROYED THE RANGE IT HAD JUST TOLD SOMEBODY TO USE. The bands share
 * their boundaries — 8 is the top of 6–8 and the bottom of 8–12, and so are 12
 * and 15 — and `repRangeFor` resolves a boundary DOWNWARDS on purpose (see
 * above), so that somebody running 3×8 earns a load increase at 8 rather than
 * being walked to 12 first. That is right for reading a session cold and wrong
 * the moment the app's own advice produced the session:
 *
 *   "+5 lb and back to 8 reps"   ← said with range 8–12
 *   next session, 8 reps read cold  → range 6–8, already at the top
 *   two sessions later            → +5 lb again, and back to 6 reps
 *
 * A lifter who did exactly as they were told was migrated out of 8–12 into 6–8
 * and left there, taking a load increase every two sessions instead of walking
 * the range — faster than double progression prescribes, from a module whose
 * whole stated bias is to err small. Measured over twelve obedient sessions:
 * 185 × 10 became 200 × 6, and the range never came back.
 *
 * ⚠️ THE MAXIMUM, AND THAT ASYMMETRY IS THE POINT. History may only ever widen
 * the range upward, never narrow it — `REP_BANDS` tops rise, so a larger input
 * can never return a lower band. A higher range makes the top HARDER to reach
 * and drops the reps LESS far when it is, so this can only ever withhold a load
 * increase, never bring one forward. Same shape as the lay-off rule: the safe
 * direction is the only direction it can push. A swept test asserts it directly.
 *
 * The cost is stated rather than hidden: somebody genuinely moving from 12s to
 * triples is held in their old range until the 12s fall out of the window, which
 * is a few sessions of the app declining to add weight. That is the cautious
 * failure, and it is the one to have.
 */
export function trainingRange(history) {
  const rows = (history || []).map(sessionSummary).filter(Boolean);
  /* 🆕 EA-8 (2026-09-27): A REP TYPO MAY NOT SET THE RANGE. "225 × 50" for
   * "225 × 5" read as a 50-rep best and held a squat at 15–20 for three
   * sessions of "one more rep", where the clean history earned +5 lb. A session
   * whose best set is more than twice the MEDIAN of the others is left out.
   * It needs two others to have a median worth the name; with fewer, nothing is
   * dropped and the old reading stands. The newest-session half of this rule
   * lives in suggestProgression (it returns null on a rep jump).
   *
   * 🆕 EST-FIX (2026-09-27): A REPEATED NUMBER IS A CHANGE OF RANGE, NOT A TYPO.
   * [135 × 11, 135 × 11, 185 × 5, 185 × 5] had both 11s dropped against a median
   * of 5, so a lifter who had moved to 8–12 was told "+5 lbs, back to 3 reps".
   * That narrowed the range, which the maximum rule above forbids. A session is
   * dropped only when no other session in the window is also that high. */
  const kept = rows.length >= 3
    ? rows.filter((r, i) => {
      const others = rows.filter((_, j) => j !== i).map((o) => o.bestAtTop).sort((a, b) => a - b);
      const mid = others.length % 2
        ? others[(others.length - 1) / 2]
        : (others[others.length / 2 - 1] + others[others.length / 2]) / 2;
      if (!(r.bestAtTop > 2 * mid)) return true;
      return others.some((b) => b > 2 * mid);
    })
    : rows;
  const best = kept.reduce((m, r) => Math.max(m, r.bestAtTop), 0);
  return repRangeFor(best);
}

/**
 * A rep range handed in by the caller (a plan's prescription), or null.
 * Accepts `[lo, hi]` or `{lo, hi}`; anything else is refused rather than
 * guessed at, and the history-read range is used instead.
 */
function givenRange(range) {
  if (!range) return null;
  const pair = Array.isArray(range) ? range : [range.lo, range.hi];
  const lo = Math.round(Number(pair[0]));
  const hi = Math.round(Number(pair[1]));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (lo < 1 || hi < 1 || lo > 50 || hi > 50) return null;
  return lo <= hi ? [lo, hi] : [hi, lo];
}

/* ------------------------------------------------------------------ *
 * Reading a session
 * ------------------------------------------------------------------ */

const EPS = 0.01;   // pounds. Two weights typed in kg round-trip to within this.
const sameWeight = (a, b) => Math.abs(Number(a) - Number(b)) < EPS;

const trim = (n) => String(Math.round(Number(n) * 100) / 100);
const defaultFmt = (lb) => `${trim(lb)} lbs`;

// The published band, in words, in one place — so no sentence on any screen can
// quote a different pair of numbers from the one the code applies.
const bandText = () =>
  `${Math.round(LOAD_BAND.min * 100)}–${Math.round(LOAD_BAND.max * 100)} %`;

/**
 * What one session of one exercise did, reduced to the two numbers the rule
 * needs.
 *
 * ⚠️ BOTH ENDS ARE KEPT, AND THEY DO DIFFERENT JOBS. Reps almost always fall
 * across the sets of a working weight — 6, 6, 4, 3 is an ordinary session, not a
 * failed one — so one number cannot describe it.
 *
 *   bestAtTop  says which rep RANGE this lift is being trained in. It has to be
 *              the best set, because that is what the lifter can do fresh.
 *   repsAtTop  is the MINIMUM, and it is what gates a load increase. Double
 *              progression asks every set to reach the top of the range before
 *              the weight moves, so the weakest set decides.
 *
 * ⚠️ Getting this wrong was visible only in a real browser. Anchoring the range
 * on the minimum too made the app tell somebody who had just pressed 190 × 6
 * that "the weight moves once you have hit 5" — a target they had already beaten
 * in the same session, and one that would then have dropped them to 3 reps.
 *
 * Mini-sets (drops, myo-reps) are not counted: they live inside a set and are
 * deliberately lighter or shorter, so they would drag the working numbers down
 * for doing exactly what they are supposed to do.
 */
export function sessionSummary(sets) {
  // ⚠️ Filtered on REPS, not on weight. A pull-up, a dip and a push-up are all
  // logged with a weight of 0 — the field means ADDED load — so requiring a
  // weight threw away every bodyweight movement in the library and returned
  // "nothing to say" for a session that plainly happened.
  const rows = (sets || []).filter((s) => s && Number(s.reps) > 0);
  if (!rows.length) return null;
  const topWeight = rows.reduce((m, s) => Math.max(m, Number(s.weight) || 0), 0);
  const atTop = topWeight > 0 ? rows.filter((s) => sameWeight(s.weight, topWeight)) : rows;
  return {
    topWeight,
    // No load at all: either the exercise records none, or the lifter is adding
    // none. Either way there is nothing to step up but the reps.
    weightless: topWeight <= 0,
    repsAtTop: atTop.reduce((m, s) => Math.min(m, Number(s.reps)), Infinity),
    bestAtTop: atTop.reduce((m, s) => Math.max(m, Number(s.reps)), 0),
    setsAtTop: atTop.length,
  };
}

/**
 * The LAST entry in `session` that logged sets for this exercise.
 *
 * ⚠️ A DELIBERATE COPY of the helper in `js/store.js`, which carries the full
 * write-up of why it exists (one session can hold the same exercise twice —
 * the swap splits, and swapping back splits again). It is duplicated rather
 * than imported because this module is pure and importing the store would
 * invert the dependency; three lines is the cheaper price. Change one, change
 * both.
 *
 * Last rather than first: after a swap-back the first entry is the sets you
 * gave up on, and this feeds the pre-fill for next time.
 */
function lastLoggedEntry(session, exerciseId) {
  const hits = (session.entries || [])
    .filter((e) => e.exerciseId === exerciseId && e.sets && e.sets.length);
  return hits.length ? hits[hits.length - 1] : null;
}

/**
 * The recent sessions of one exercise, newest first, as arrays of sets.
 *
 * Same precedence the runner's own pre-fill has always used: this workout's own
 * history first, and only if there is none, the exercise anywhere. Doing a lift
 * inside a different programme is still evidence of what you can lift, but it is
 * weaker evidence about what belongs in THIS session.
 *
 * @param {Array} sessions  store.getSessions() — newest first
 */
/* 🆕 S-08b (2026-09-27): A MACHINE AT ONE GYM IS NOT THE MACHINE AT ANOTHER.
 * Stacks, pulleys and cams differ, so 150 on one gym's cable row says little
 * about the next gym's. Barbells and dumbbells weigh the same everywhere, so
 * only these two travel badly. */
const GYM_BOUND_EQUIPMENT = new Set(['Machine', 'Cable']);
const gymOf = (s) => {
  const g = s && (typeof s.location === 'string' ? s.location : s.gym);
  return typeof g === 'string' && g.trim() ? g.trim().toLowerCase() : null;
};

function scanSessions(sessions, {
  exerciseId, workoutId, limit = 4, location = null, gym = null, equipment = null, exercise = null,
} = {}) {
  const scan = (filterFn) => {
    const out = [];
    for (const s of sessions || []) {
      if (!filterFn(s)) continue;
      const entry = lastLoggedEntry(s, exerciseId);
      if (entry) out.push({ date: s.date, sets: entry.sets });
      if (out.length >= limit) break;
    }
    return out;
  };

  /* 🆕 S-09 (2026-09-27): A LIGHTER WEEK IS NOT WHAT YOU CAN DO. A session saved
   * with `deload: true` is skipped here, so next week's pre-fill is not the
   * light numbers and progression does not read them as a regression. Used only
   * when nothing else exists — a deload is still better than a blank. Volume,
   * calendar and stats read sessions elsewhere and still count it. */
  const chain = (base) => {
    const here = gymOf({ location: location == null ? gym : location });
    const kind = equipment || (exercise && exercise.equipment) || null;
    // Only when the account really has two gyms. One gym, or none typed, and
    // this is the old precedence byte for byte.
    if (here && GYM_BOUND_EQUIPMENT.has(kind)) {
      const gyms = new Set((sessions || []).map(gymOf).filter(Boolean));
      if (gyms.size >= 2) {
        const sameGym = (s) => base(s) && gymOf(s) === here;
        const ownHere = scan((s) => sameGym(s) && s.workoutId === workoutId);
        if (ownHere.length) return ownHere;
        const anyHere = scan(sameGym);
        if (anyHere.length) return anyHere;
      }
    }
    const own = scan((s) => base(s) && s.workoutId === workoutId);
    return own.length ? own : scan(base);
  };
  const full = chain((s) => !(s && s.deload === true));
  return full.length ? full : chain(() => true);
}

/**
 * @param {Array} sessions  store.getSessions(), newest first
 * @param {object} opts     { exerciseId, workoutId, limit,
 *   location — this session's gym name (S-08b; `gym` is accepted too),
 *   equipment — or `exercise`, whose `.equipment` is read }
 *   Machine and Cable history prefers the same gym, only when the sessions
 *   hold two or more gym names. Deload sessions are skipped unless nothing
 *   else exists (S-09).
 */
export function historyFor(sessions, opts) {
  const rows = scanSessions(sessions, opts);
  const out = rows.map((r) => r.sets);
  /* 🆕 2026-12-29: WHERE THE LONG BREAKS WERE, counted across EVERY session of
   * the exercise, not just this workout's: a bench press done last week in
   * another workout is not a break. Differences between stored days only, so
   * there is still no clock here. Not enumerable: `history` stays a plain list
   * of sessions to everything else that reads it.
   *   since   days from the newest row here to the newest session anywhere
   *   before  for each row, days off before it (null: nothing earlier) */
  const days = rows.length
    ? (sessions || []).filter((s) => s && lastLoggedEntry(s, (opts || {}).exerciseId))
      .map((s) => dayOf(s.date)).filter((d) => d !== null)
    : [];
  const newest = days.reduce((m, d) => Math.max(m, d), -Infinity);
  Object.defineProperty(out, 'breaks', {
    value: {
      since: rows.length && dayOf(rows[0].date) !== null ? newest - dayOf(rows[0].date) : 0,
      before: rows.map((r) => {
        const d = dayOf(r.date);
        const prev = days.reduce((m, x) => (x < d ? Math.max(m, x) : m), -Infinity);
        return d === null || prev === -Infinity ? null : d - prev;
      }),
    },
  });
  return out;
}

function dayOf(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : null;
}

/**
 * The day this exercise was last done, as the stored YYYY-MM-DD string.
 *
 * ⚠️ A STRING, and no arithmetic on it. Turning it into a gap needs today, and
 * today is a clock — so the caller does that and hands this module a plain
 * number of days. Keeping the date maths out of here is what makes "there is no
 * clock in this file" checkable rather than a claim.
 */
export function lastSessionDate(sessions, opts) {
  const rows = scanSessions(sessions, { ...opts, limit: 1 });
  return rows.length ? rows[0].date || null : null;
}

/* ------------------------------------------------------------------ *
 * The load step
 * ------------------------------------------------------------------ */

/**
 * The smallest increment you can actually make that still lands inside the band.
 *
 * Increments are whole multiples of the smallest step the lifter has — 5 lb, or
 * 2.5 kg, which is what units.js calls a step because it is the smallest PAIR of
 * plates most gyms own.
 *
 * ⚠️ Returns null when there is no honest answer, and that is a result rather
 * than a failure. research.md §12.2: at 30 lb the smallest jump available is
 * 16.7 %, and there is nothing to be done about that with the plates in the
 * room. Saying so is more use than proposing it.
 *
 * @param {number} weight   the working weight, in pounds
 * @param {number} step     smallest available increment, in pounds
 * @param {number} ceiling  top of the band for this lift
 */
export function smallestHonestIncrement(weight, step, ceiling = LOAD_BAND.max) {
  const w = Number(weight), s = Number(step);
  if (!(w > 0) || !(s > 0)) return null;
  const floor = w * LOAD_BAND.min;
  const cap = w * ceiling;
  for (let k = 1; k * s <= cap + 1e-9; k++) {
    if (k * s >= floor - 1e-9) return k * s;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * The suggestion
 * ------------------------------------------------------------------ */

/**
 * What to put on the bar, and why.
 *
 * ⚠️ THE ARGUMENTS ARE THE WHOLE POINT. There is no goal here, no deadline and
 * no deficit — only the last sessions of this exercise, the plates available,
 * and how long ago the last one was. That last one is the single temporal fact
 * this function accepts, and by rule 2 in the header it can only ever take a
 * suggestion AWAY. Anything added to this signature that could make the answer
 * heavier for a reason other than what was lifted reintroduces goals-plan §3.1.
 *
 * @param {Array<Array>} history  recent sets for this exercise, newest first
 * @param {object} exercise       for sizing the step by the lift
 * @param {number} step           smallest available load increment, in pounds
 * @param {number} daysSinceLast  gap since the last session of this exercise,
 *                                measured by the caller. Unknown is fine and
 *                                suppresses nothing.
 * @param {number} bodyWeight     pounds, for the movements where the lifter IS
 *                                most of the load. Unknown is fine.
 * @param {Function} fmt          weight -> display string; the view passes the
 *                                user's unit, tests get pounds
 * @param {number[]|{lo,hi}} range  🆕 EA-1, optional. A plan's own rep range
 *                                (`[lo, hi]` or `{lo, hi}`), used INSTEAD of
 *                                the range read from history. It is a fact
 *                                about the programme, not a goal or a date,
 *                                so rule 1 holds. Omitted or unusable: the
 *                                history-read range, exactly as before.
 * @returns {object|null}  null when there is nothing honest to say
 */
export function suggestProgression({
  history, exercise, step = 5, daysSinceLast = null, bodyWeight = null, fmt = defaultFmt,
  range: planRange = null,
} = {}) {
  const fields = (exercise && exercise.fields) || [];
  // The rule is stated in reps, with load as the second lever where there is
  // one. An exercise measured in time or distance has no double progression at
  // all, and inventing one for it would be exactly the unearned opinion Rule 6
  // forbids.
  if (!fields.includes('reps')) return null;

  const last = sessionSummary((history || [])[0]);
  if (!last) return null;

  /* 🆕 EA-3 / EA-8 (2026-09-27): A TYPO IN THE NEWEST SESSION IS THE ONE THAT
   * FEEDS THE PRE-FILL. 1350 × 5 after a run of 135 × 5 was read as the new
   * working weight ("the same again — 1350 × 5"), and 225 × 50 for 225 × 5 as a
   * 50-rep best. The quarantine elsewhere only releases a slip once a LATER day
   * disagrees, which is too late for the very next session. So a newest session
   * at twice the previous one's weight, or twice its best reps, gets no
   * suggestion at all: the runner falls back to plain last time's numbers,
   * which the lifter can see and correct. A refusal, never a number. */
  /* 🆕 EST-FIX (2026-09-27): NEVER REFUSE REAL PROGRESS TO CATCH A TYPO. A
   * weighted pull-up going from +10 to +20 lb is 190 → 200 lb of real load, not a
   * doubling; an assist machine's number is help, so more of it is easier; and a
   * light day after a heavy one has more reps at LESS weight. So the weight test
   * compares total resistance (skipped on assist machines, and on body-weight
   * lifts with no weigh-in, where the total is unknown), and the reps test runs
   * only when the weight is unchanged. */
  const prevSummary = sessionSummary((history || [])[1]);
  if (prevSummary) {
    const spec = bodyWeightFractionFor(exercise);
    if (!(spec && spec.assist)) {
      const loadOf = (w) => {
        if (!spec) return w;
        const r = totalResistance(exercise, w, bodyWeight);
        return r ? r.load : null;
      };
      const lastLoad = loadOf(last.topWeight);
      const prevLoad = loadOf(prevSummary.topWeight);
      if (lastLoad != null && prevLoad > 0 && lastLoad >= 2 * prevLoad) return null;
    }
    if (sameWeight(last.topWeight, prevSummary.topWeight)
      && prevSummary.bestAtTop > 0 && last.bestAtTop > 2 * prevSummary.bestAtTop) return null;
  }

  // ⚠️ Across the history, never from `last` alone — see trainingRange(). Read
  // from one session, the app's own "back to 8 reps" was re-read next time as
  // the top of 6–8 and quietly moved the lifter down a band for good.
  // A plan's own range, when the caller hands one in, wins (EA-1).
  const range = givenRange(planRange) || trainingRange(history);

  // ⚠️ THE BAND IS A PERCENTAGE OF WHAT YOU ARE ACTUALLY LIFTING, and on a
  // pull-up most of that is you. `totalResistance()` in e1rm.js is the app's one
  // answer to "how much load was that really" — imported rather than copied,
  // because two versions of a body-weight table would drift and this one is
  // sourced line by line.
  //
  // Without it, 5 lb on a 25 lb dip belt reads as a 20 % jump and gets refused,
  // when against ~205 lb of real resistance it is 2.4 % and is exactly the step
  // the position stand describes. Barbell, dumbbell and machine work is
  // untouched: `totalResistance` returns null for everything with no body-weight
  // fraction, so `resistance` is the entered weight and nothing changes.
  const res = totalResistance(exercise, last.topWeight, bodyWeight);

  // ⚠️ An ASSIST machine runs the other way — the number you enter is help, so
  // adding to it makes the set EASIER. A load rule that proposed "+5 lb" there
  // would be proposing a regression while reading like progress.
  //
  // ⚠️ AND UNTIL 2026-08-24 THAT IS EXACTLY WHAT IT DID. This guard was written
  // as a precaution for "the day one is flagged", and the comment above it said
  // nothing in the table was — which was true, and hid the fact that
  // `Assisted Pull-Up` was in the app the whole time with no fraction entry.
  // No entry means `res` is null, means `assisted` is false, means the assist
  // machine fell through to the ordinary load rule: Tim's 70 lb assisted pull-up
  // was two good sessions away from being told "+5 lb and back to 6 reps",
  // making the set easier and calling it progress. Found in the gym on
  // 2026-08-24, by using it.
  //
  // ⚠️ THE LESSON IS ABOUT THE GUARD, NOT THE MACHINE. A branch that cannot be
  // reached by any input the app accepts is not defensive code, it is a comment
  // that reads like defensive code — and it stopped anybody looking, twice. If a
  // guard's own note says "nothing hits this today", that is the moment to check
  // whether something should.
  //
  // 🚨 AND THE SAME HOLE AGAIN, ONE LEVEL DOWN — 2026-09-24. `res` is null with
  // no weigh-in on file, so `assisted` was false for every assisted lift of a
  // lifter who had never weighed in, and 70 help × 12 twice read "+5 lbs". The
  // machine is an assist machine whatever the lifter weighs, so the flag comes
  // from the exercise. `unpriced` is that case: the direction is known, the
  // resistance is not, so the step is the plate step and no percentage is quoted.
  const bwSpec = bodyWeightFractionFor(exercise);
  const assisted = res ? Boolean(res.assist) : Boolean(bwSpec && bwSpec.assist);
  const unpriced = assisted && !res;
  const resistance = res ? res.load : last.topWeight;
  const bodyBase = res ? res.base : 0;

  // ⚠️ ASSISTED IS NOT WEIGHTLESS ANY MORE. It used to be folded in here so the
  // suggestion degraded to "one more rep" — safe, and wrong in a way that
  // compounds: taking 5 lb off the stack is a real, honest, measurable step
  // forward, and a rule that never proposes one leaves the lifter to work out
  // their own progression on the single exercise where the numbers are least
  // intuitive. The direction is handled at the load branch instead.
  const weightless = !fields.includes('weight')
    || (last.weightless && !(bodyBase > 0));

  // "at 190 lbs" is right; "at 0 lbs" is not — an unweighted pull-up is done at
  // body weight, and that is what the sentence has to call it.
  //
  // ⚠️ And "at 70 lbs" is a lie on an assist machine, where the 70 is help. One
  // phrase, resolved once, so no branch below can describe that number as weight
  // lifted — the sentences are the whole product here (D8) and a correct number
  // under a wrong preposition is still wrong advice.
  const atLoad = assisted
    ? (last.topWeight > 0 ? `with ${fmt(last.topWeight)} of help` : 'with no help')
    : (last.topWeight > 0 ? `at ${fmt(last.topWeight)}` : 'at body weight');

  // ── 0. A long gap HOLDS OR LIGHTENS, and that is all time may do ──
  //
  // ⚠️ Checked before every branch below, so there is no path on which a gap
  // can reach the load rule at all. Under COMEBACK_DAYS what comes back is last
  // time's numbers; past it, a lighter weight with a `note` saying so.
  const gap = Number(daysSinceLast);
  const breaks = (history && history.breaks) || { since: 0, before: [] };
  if (Number.isFinite(gap) && gap >= LAYOFF_DAYS) {
    // Somebody who does a lift every nine weeks has already had the drop once;
    // a second would walk them down for good.
    const off = gap - (breaks.since || 0);
    const tier = COMEBACK.find((t) => off >= t.days);
    const hadIt = breaks.before[0] >= COMEBACK_DAYS && breaks.before[0] >= off * 0.75;
    if (tier && !hadIt && !weightless && !unpriced && last.topWeight > 0) {
      const ease = {
        drop: tier.drop,
        step: Number(step) > 0 ? Number(step) : 5,
        barbell: Boolean(exercise && exercise.equipment === 'Barbell'),
        // Body-weight and assist lifts move by pounds, not by a share of the belt.
        byPounds: assisted || bodyBase > 0,
      };
      // On a pull-up or a dip the drop is a share of the whole load, so it comes
      // off the belt first and stops at body weight. On an assist machine it is
      // more help, and always less help than the lifter weighs.
      let to;
      if (assisted) {
        to = Math.ceil((bodyBase - resistance * (1 - ease.drop)) / ease.step - 1e-6) * ease.step;
        while (bodyBase - to < resistance * (1 - COMEBACK_MAX_DROP) - 1e-6) to -= ease.step;
        to = Math.max(to, last.topWeight);
      } else if (bodyBase > 0) {
        to = Math.max(0, Math.floor((resistance * (1 - ease.drop) - bodyBase) / ease.step + 1e-6) * ease.step);
      } else {
        to = lighter(last.topWeight, ease);
      }
      if (!sameWeight(to, last.topWeight)) {
        const weeks = Math.round(off / 7);
        const cut = Math.max(1, Math.round((Math.abs(last.topWeight - to) / resistance) * 100));
        return {
          fromWeight: last.topWeight,
          fromReps: last.repsAtTop,
          range,
          compound: isCompound(exercise),
          kind: 'layoff',
          daysSinceLast: gap,
          weight: to,
          reps: last.repsAtTop,
          ease,
          note: `${cut}% lighter after ${weeks} weeks off`,
          headline: assisted ? `${fmt(to)} of help to start back` : `${fmt(to)} to start back`,
          why: `It has been about ${weeks} weeks, so this starts ${cut}% lighter. `
            + 'Get your reps and the weight climbs back quickly.',
        };
      }
    }
    return {
      fromWeight: weightless ? null : last.topWeight,
      fromReps: last.repsAtTop,
      range,
      compound: isCompound(exercise),
      kind: 'layoff',
      daysSinceLast: gap,
      weight: weightless ? null : last.topWeight,
      reps: last.repsAtTop,
      headline: 'what you did last time',
      why: `It has been about ${Math.round(gap / 7)} weeks since you last did this one, so this is `
        + 'what you last did rather than a step up. Take it from wherever it feels right today.',
    };
  }

  // ── 0'. THE WAY BACK UP AFTER A LIGHTER START (2026-12-29) ──
  //
  // The two-sessions rule would take months to regain weight the lifter already
  // had, and measured strength returns in about half the time it was lost. So
  // while they are under their old weight, each session that makes the old reps
  // earns half the distance back. Never past the old weight: from there the
  // ordinary rule takes over.
  const cameBack = breaks.before.findIndex((d) => d >= COMEBACK_DAYS);
  const old = cameBack >= 0 ? sessionSummary(history[cameBack + 1]) : null;
  if (old && !weightless && !unpriced) {
    const away = (old.topWeight - last.topWeight) * (assisted ? -1 : 1);
    const plan = givenRange(planRange);
    const need = Math.min(old.repsAtTop, plan ? plan[0] : Infinity);
    if (away > EPS && last.repsAtTop >= need) {
      const s = Number(step) > 0 ? Number(step) : 5;
      const up = Math.min(away, Math.max(s, Math.ceil(away / 2 / s - 1e-6) * s));
      const to = last.topWeight + (assisted ? -up : up);
      return {
        fromWeight: last.topWeight,
        fromReps: last.repsAtTop,
        range,
        compound: isCompound(exercise),
        resistance,
        kind: 'load',
        comeback: true,
        weight: to,
        reps: last.repsAtTop,
        addedWeight: assisted ? -up : up,
        pct: Math.round((up / resistance) * 1000) / 10,
        headline: `back up to ${fmt(to)}${assisted ? ' of help' : ''}`,
        why: `You got your reps after the break, so this moves back toward the ${fmt(old.topWeight)} `
          + `${assisted ? 'of help ' : ''}you used before it.`,
      };
    }
  }

  // ── 0a. THE REP CEILING — the terminal state this rule did not have ──
  //
  // ⚠️ TWO BRANCHES BELOW USED TO ADD A REP FOREVER. `repsOnly` and
  // `noIncrement` both returned `repsAtTop + 1` with nothing to stop them, so a
  // lifter who did exactly what the app said was walked from a 20 lb lateral
  // raise at 10 reps to **20 × 37** over thirty sessions, and a 60 lb curl to
  // 60 × 34. Found 2026-08-22 by playing the rule forward through the runner's
  // own save path, on the branches the 2026-08-20 play-forward test did not
  // cover. That test walked the bench, which is the branch that had already
  // been fixed. *Play every branch forward, not the one that broke.*
  //
  // ⚠️ IT WAS ALSO CONTRADICTING TWO OTHER PARTS OF THIS APP. `REP_BANDS` stop
  // at 20, so past 20 the suggestion prints a range it is already outside of —
  // "another rep, 37" over "range 15–20". And D5 refuses a set above
  // MAX_EVIDENCE_REPS as evidence of a maximum, so the app's own advice was
  // walking the exercise out of its own muscle map.
  //
  // So there is a ceiling, and reaching it is a REFUSAL rather than a smaller
  // step: hold last time's numbers, say why, and name the ways up. That is the
  // same shape as the lay-off branch above and as `noIncrement` itself — this
  // module's answer to "no honest step exists" is always to say so, never to
  // invent one.
  const REP_CEILING = REP_BANDS[REP_BANDS.length - 1][1];
  const atCeiling = last.repsAtTop >= REP_CEILING;

  // ⚠️ ONLY the pull-up case, and the `last.weightless` term is what makes it
  // so. A pull-up is weightless because nobody has told the app what the lifter
  // weighs, and "log a weigh-in" is then a true and actionable thing to say. A
  // 20 lb lateral raise is NOT that: it has a weight, it is simply one the
  // plates cannot honestly step. Without this term the ceiling told somebody
  // holding two dumbbells to weigh themselves and get a belt.
  const couldLoad = !assisted && last.weightless
    && fields.includes('weight') && !(bodyBase > 0);

  /* 🆕 2026-12-29: A PLAN'S FIXED REPS COULD NEVER EARN THE WEIGHT. 5×5 at the
   * empty bar said "the same again" for good: 5 lb is past the 10 % band, and
   * EA-2's way out drops the reps to the bottom of the range, which "5" does not
   * have. So when a PLAN names the reps, find the rep count at this weight that
   * makes the step, taken at the plan's bottom reps, no harder (EA-2's own test).
   * Short of it, one more rep; at it, the weight. Nothing within REP_CEILING:
   * null, and the lift holds as before. With no plan range this never runs, so
   * EA-2's "never past its range" stands there. */
  const earnReps = (() => {
    const s = Number(step);
    if (!givenRange(planRange) || assisted || weightless || !(s > 0) || !(resistance > 0)) return null;
    const next = setDifficulty(resistance + s, range[0]);
    if (!next) return null;
    for (let r = range[1]; r <= REP_CEILING; r++) {
      const now = setDifficulty(resistance, r);
      if (now && next <= now) return r;
    }
    return null;
  })();
  const earned = earnReps !== null && last.repsAtTop >= earnReps;

  if (atCeiling && !earned && (weightless
    || (!unpriced && smallestHonestIncrement(resistance, step, loadCeiling(exercise)) === null))) {
    return {
      fromWeight: weightless ? null : last.topWeight,
      fromReps: last.repsAtTop,
      range,
      compound: isCompound(exercise),
      kind: 'repCeiling',
      weight: weightless ? null : last.topWeight,
      reps: last.repsAtTop,
      headline: weightless
        ? `the same again — ${last.repsAtTop}`
        : `the same again — ${last.repsAtTop} ${atLoad}`,
      why: `${last.repsAtTop} reps is the top of every range this app uses, and past about there `
        + 'more reps is a different quality of training rather than a step up in strength — sets '
        + `above ${MAX_EVIDENCE_REPS} do not count as evidence of a maximum here. So this stops `
        + 'asking for another rep. '
        + (couldLoad
          ? 'Log a weigh-in and this exercise gets the full rule, since the app can then say what a '
            + 'percentage would be a percentage of. Adding weight with a belt works too.'
          : weightless
            ? 'A harder variation, or adding weight if you can, is the way on from here.'
            : 'Microplates, an extra set, or a harder variation are the ways on from here.'),
    };
  }

  // ── 0b. Nothing to add but reps ──────────────────────────────────────
  //
  // A push-up records reps and has no weight field at all; a pull-up has one but
  // the app does not know what the lifter weighs, so it cannot say what a
  // percentage would be a percentage OF. Double progression with the load lever
  // removed is just "one more rep", and it is the only progression these
  // movements have — declining to say anything, which is what this did before,
  // left the whole bodyweight half of the library with no rule at all.
  if (weightless) {
    const did = last.bestAtTop === last.repsAtTop
      ? `You did ${last.repsAtTop} last time.`
      : `Last time was ${last.bestAtTop} down to ${last.repsAtTop}.`;
    return {
      fromWeight: null,
      fromReps: last.repsAtTop,
      range,
      compound: isCompound(exercise),
      kind: 'repsOnly',
      weight: null,
      reps: last.repsAtTop + 1,
      headline: `one more rep — ${last.repsAtTop + 1}`,
      why: `${did} There is no weight to add on this one, so a rep is the only step there is.`,
    };
  }

  // ⚠️ The range comes from the BEST sets and the gate from the weakest — see
  // sessionSummary(). Using one number for both is the defect the browser found.
  const rangeText = `${range[0]}–${range[1]}`;
  const atTop = last.repsAtTop >= range[1];

  const base = {
    fromWeight: last.topWeight,
    fromReps: last.repsAtTop,
    range,
    compound: isCompound(exercise),
    // What the percentages below are percentages OF. Equal to the entered weight
    // for everything but the seven body-weight movements, and the reason the
    // band means what it says on those.
    resistance,
  };

  /* 🆕 EA-9 (2026-09-27): SINGLES AND DOUBLES ARE NOT A RANGE TO CLIMB. 405 × 1
   * came back as "405 × 2", and asking for a double at somebody's max is the
   * one suggestion this module says it must never make. With no RIR field
   * (D28) a logged single is often a max, so the answer is the same again.
   *
   * 🆕 EST-FIX (2026-09-27): ONLY ON A LOADED LIFT. A beginner's 2 pull-ups at
   * body weight, or 2 reps with 60 lb of help, are not a max single — they are
   * where somebody starts, and "the same again" held them there for good. So
   * this applies to a lift with added weight that is not an assist machine and
   * has no body-weight base, or when the plan's own range tops out at 2. */
  const planTopsLow = Boolean(givenRange(planRange)) && range[1] <= 2;
  const loadedLift = last.topWeight > 0 && !assisted && !bwSpec;
  if (last.bestAtTop <= 2 && (loadedLift || planTopsLow)) {
    return {
      ...base,
      kind: 'repeat',
      nearMax: true,
      weight: last.topWeight,
      reps: last.repsAtTop,
      headline: assisted || !(last.topWeight > 0)
        ? `the same again — ${last.repsAtTop} ${atLoad}`
        : `the same again — ${fmt(last.topWeight)} × ${last.repsAtTop}`,
      why: 'Singles and doubles are usually close to a max. A % target is the way to programme them.',
    };
  }

  // ── 1. Below the top of the range: hold the load, take a rep ──────────
  if (!atTop) {
    const did = last.bestAtTop === last.repsAtTop
      ? `You did ${last.repsAtTop} ${atLoad} last time.`
      : `Last time was ${last.bestAtTop} down to ${last.repsAtTop} ${atLoad}.`;
    return {
      ...base,
      kind: 'reps',
      weight: last.topWeight,
      reps: last.repsAtTop + 1,
      headline: `one more rep ${atLoad}`,
      why: `${did} Reps first — the weight moves once every set reaches ${range[1]}, twice in a row.`,
    };
  }

  // ── 2. At the top once: the 2-for-2 rule says do it again ─────────────
  const prev = sessionSummary((history || [])[1]);
  const twice = prev && sameWeight(prev.topWeight, last.topWeight) && prev.repsAtTop >= range[1];

  if (!twice) {
    return {
      ...base,
      kind: 'repeat',
      weight: last.topWeight,
      reps: last.repsAtTop,
      headline: assisted
        ? `the same again — ${last.repsAtTop} ${atLoad}`
        : last.topWeight > 0
          ? `the same again — ${fmt(last.topWeight)} × ${last.repsAtTop}`
          : `the same again — ${last.repsAtTop} at body weight`,
      why: `Every set reached the top of ${rangeText} last time. Do it again and the weight goes up `
        + '— the rule asks for two sessions, because one is noise.',
    };
  }

  // ── 3. At the top twice: take the smallest honest step ────────────────
  //
  // ⚠️ ON AN ASSIST MACHINE THE STEP IS SUBTRACTION, and it has a floor the
  // barbell case does not: assistance stops at zero. Below zero is not a heavier
  // lift, it is a different exercise — so the terminal state names that exercise
  // rather than inventing a number, which is this module's answer everywhere
  // else it runs out of honest moves.
  if (assisted && !(last.topWeight > 0)) {
    return {
      ...base,
      kind: 'assistGone',
      weight: last.topWeight,
      reps: last.repsAtTop,
      headline: 'no help left to take off',
      why: `You hit the top of ${rangeText} twice in a row with the machine set to nothing, so `
        + 'these are pull-ups. Log them as Pull-Up from here — then the way up is a belt or a '
        + 'dumbbell between your feet, and this exercise has no step left to give.',
    };
  }

  const ceiling = loadCeiling(exercise);
  // ⚠️ Against the RESISTANCE, not against the number typed into the box. On a
  // barbell they are the same; on a dip belt they are not, and the band is a
  // statement about load lifted.
  // With no weigh-in on an assist machine there is no resistance to size a
  // band against — `resistance` would be the HELP — so the step is one plate.
  const inc = unpriced
    ? (Number(step) > 0 ? Number(step) : null)
    : smallestHonestIncrement(resistance, step, ceiling);

  if (inc === null) {
    const s = Number(step);
    const pct = Math.round((s / resistance) * 1000) / 10;
    const overBand = pct > LOAD_BAND.max * 100;

    /* 🆕 EA-4 (2026-09-27): A WEIGH-IN MUST NEVER REMOVE A STEP. On an assist
     * machine with a weigh-in, one stack plate can be past the band (40 kg of
     * help on a 55 kg lifter leaves 33 lb resisted, so 2.5 kg is 16.7 %), and
     * the rule froze her at 20 reps — while the same lifter with NO weigh-in
     * got the plate off every time. So the plate comes off here too, reps back
     * to the bottom, and it says the step is bigger than usual. */
    if (assisted && s > 0 && last.topWeight > 0) {
      const drop = Math.min(s, last.topWeight);
      const nextAssist = last.topWeight - drop;
      return {
        ...base,
        kind: 'load',
        bigStep: true,
        weight: nextAssist,
        reps: range[0],
        addedWeight: -drop,
        pct: Math.round((drop / resistance) * 1000) / 10,
        headline: nextAssist > 0
          ? `less help — ${fmt(nextAssist)} and back to ${range[0]} reps`
          : `no help — ${range[0]} unassisted reps`,
        why: `Top of ${rangeText} twice in a row. One plate off is a bigger step than the usual `
          + `${bandText()}, and it is the smallest the stack has. Reps back to ${range[0]}.`,
      };
    }

    /* 🆕 EA-2 (2026-09-27): THE ONE REAL STEP, WHEN IT IS NO HARDER. A 65 lb
     * press, a 25 lb curl and a 22 kg dumbbell bench walked 8 → 20 reps and
     * froze, because 5 lb (2.5 kg) is past this app's cap for the lift. But on
     * the app's own curve, the step taken at the BOTTOM of the range is no
     * harder than what was just done at the top: 70 × 6 (e1RM 90.7) against
     * 65 × 8 (91.2). When that holds, offer it. When it does not, HOLD at the
     * top of the range — no extra rep past it — and name microplates or an
     * extra set. The ceiling branch above stays the backstop. */
    if (!assisted && s > 0 && resistance > 0) {
      const now = setDifficulty(resistance, range[1]);
      const next = setDifficulty(resistance + s, range[0]);
      if (earned || (now && next && next <= now)) {
        return {
          ...base,
          kind: 'load',
          bigStep: true,
          weight: last.topWeight + s,
          reps: range[0],
          addedWeight: s,
          pct,
          headline: `+${fmt(s)}${bodyBase > 0 ? ' added' : ''} and back to ${range[0]} reps`,
          why: `Top of ${rangeText} twice in a row. ${fmt(s)} is a ${pct} % jump, bigger than the `
            + `usual ${bandText()}, but at ${range[0]} reps it is no harder than what you just did.`,
        };
      }
      if (earnReps !== null) {
        return {
          ...base,
          kind: 'reps',
          pastPlan: true,
          weight: last.topWeight,
          reps: last.repsAtTop + 1,
          headline: `one more rep ${atLoad}`,
          why: `${fmt(s)} more is a ${pct} % jump. At ${earnReps} reps in every set the weight moves, `
            + `and reps go back to ${range[0]}.`,
        };
      }
    }

    // ⚠️ §8.2 rule 4. The plates in the room cannot make an honest step, and
    // saying that is the useful answer.
    //
    // ⚠️ TWO DIFFERENT REFUSALS, AND THEY MUST NOT SHARE A SENTENCE. At 30 lb
    // the smallest jump is 16.7 % and is simply past the published band. At
    // 60 lb on an isolation lift it is 8.3 % — INSIDE the published band, and
    // refused only because this app sizes the step by the lift. Telling
    // somebody "2–10 % is the recommended step" while refusing an 8.3 % jump
    // would be a sentence contradicting itself on screen.
    //
    // 🔄 EA-2: it HOLDS at the top of the range now rather than adding a rep.
    // A rep past the top walked the lift out of its own range, 8 → 20.
    return {
      ...base,
      kind: 'noIncrement',
      weight: last.topWeight,
      reps: last.repsAtTop,
      smallestPct: pct,
      headline: `the same again — ${last.repsAtTop} ${atLoad}`,
      // "a 8.3 % jump" reads as a typo. 8, 11 and 18 are the percentages in
      // range that are spoken with a vowel.
      //
      // ⚠️ "add" is wrong on an assist machine — the plate comes OFF the stack.
      // Same arithmetic, opposite verb, and the verb is what the reader acts on.
      why: `The smallest ${assisted ? 'change you can make here' : 'weight you can add here'} is `
        + `${/^(8|11|18)/.test(String(pct)) ? 'an' : 'a'} `
        + `${pct} % jump, `
        + (overBand
          ? `past the recommended ${bandText()}. `
          : `and that step is sized by the lift — a single-muscle exercise wants the bottom of the `
            + `${bandText()} band. `)
        + (assisted
          ? 'An extra set is the way up — an assist stack has no microplates.'
          : 'An extra set, or microplates, are the ways up.'),
    };
  }

  // ⚠️ CLAMPED AT ZERO. `inc` is sized against the resistance (your body weight
  // less the help), so on a lifter down to their last few pounds of assistance
  // it can be larger than the assistance itself — and 3 lb minus a 5 lb step is
  // not a −2 lb setting, it is an unassisted pull-up. Taking the rest off is a
  // SMALLER step than the band asks for, which is the one direction this module
  // is willing to be wrong in (see ISOLATION_MAX).
  const drop = assisted ? Math.min(inc, last.topWeight) : inc;
  const pct = unpriced ? null : Math.round(((assisted ? drop : inc) / resistance) * 1000) / 10;

  if (unpriced) {
    const nextAssist = last.topWeight - drop;
    return {
      ...base,
      kind: 'load',
      weight: nextAssist,
      reps: range[0],
      addedWeight: -drop,
      pct,
      headline: nextAssist > 0
        ? `less help — ${fmt(nextAssist)} and back to ${range[0]} reps`
        : `no help — ${range[0]} unassisted reps`,
      why: `Top of ${rangeText} twice in a row, so ${fmt(drop)} comes off the stack. Reps back to `
        + `${range[0]}${nextAssist > 0 ? '.' : ', and these are pull-ups now.'} Log a weigh-in and `
        + 'this can size the step against your own weight.',
    };
  }

  if (assisted) {
    const nextAssist = last.topWeight - drop;
    return {
      ...base,
      kind: 'load',
      weight: nextAssist,
      reps: range[0],
      addedWeight: -drop,
      pct,
      headline: nextAssist > 0
        ? `less help — ${fmt(nextAssist)} and back to ${range[0]} reps`
        : `no help — ${range[0]} unassisted reps`,
      // Naming the resistance outright is worth more here than anywhere else in
      // this function: the number in the box goes DOWN while the work goes UP,
      // and a lifter watching that box is entitled to see the number that rose.
      why: `Top of ${rangeText} twice in a row, so ${fmt(drop)} comes off the stack — that takes you `
        + `from ${fmt(resistance)} to ${fmt(resistance + drop)} of your own weight, a ${pct} % step `
        + `inside the recommended ${bandText()}. Reps back to ${range[0]}`
        + (nextAssist > 0 ? '.' : ', and these are pull-ups now.'),
    };
  }

  return {
    ...base,
    kind: 'load',
    weight: last.topWeight + inc,
    reps: range[0],
    addedWeight: inc,
    pct,
    headline: `+${fmt(inc)}${bodyBase > 0 ? ' added' : ''} and back to ${range[0]} reps`,
    // ⚠️ Two sentences, not one with a clause bolted on. The body-weight case
    // has more to say — what the percentage is a percentage OF, and how you
    // physically add five pounds to a pull-up (D8, at the moment of use) — and
    // saying it inside the barbell sentence ran to six lines on a 360px phone
    // and pushed the sets off the screen. Naming the real load outright also
    // lets the reader check the number rather than take 2.8 % on trust.
    why: bodyBase > 0
      ? `Top of ${rangeText} twice in a row, and ${fmt(inc)} is ${pct} % of the ${fmt(resistance)} `
        + `you really lift — inside the recommended ${bandText()}. Reps back to ${range[0]}`
        + (last.topWeight <= 0 ? '; add it with a belt or a dumbbell between your feet.' : '.')
      : `Every set hit the top of ${rangeText} twice in a row, so the weight takes the smallest `
        + `step available — ${pct} %, inside the recommended ${bandText()} — and reps drop back to `
        + `${range[0]}.`,
  };
}

/**
 * Lay a suggestion over the sets the runner already pre-filled from history.
 *
 * ⚠️ ONLY THE SETS AT THE WORKING WEIGHT ARE TOUCHED. A lighter set is a warm-up
 * or a back-off, and overwriting the whole list with one number would flatten a
 * ramp somebody built on purpose.
 *
 * ⚠️ And while the load is being HELD, reps are never lowered: a set that
 * already beat the suggestion keeps its own number. The only place reps come
 * down is a load increase, which is the rule.
 */
export function applySuggestion(sets, suggestion) {
  const rows = (sets || []).map((s) => ({ ...s }));
  if (!suggestion) return rows;
  // ⚠️ A lay-off that only HOLDS changes nothing. One that starts lighter takes
  // the whole ramp down with it (warm-ups and back-offs too, or a 95 lb warm-up
  // could end up above the working set), and never touches the reps.
  if (suggestion.kind === 'layoff') {
    if (!suggestion.ease) return rows;
    const { weight: to, fromWeight: from, ease } = suggestion;
    for (const s of rows) {
      if (sameWeight(s.weight, from)) s.weight = to;
      else if (Number(s.weight) > 0) {
        s.weight = ease.byPounds
          ? Math.max(0, Number(s.weight) + to - from)
          : Math.min(to, lighter(s.weight, ease));
      }
    }
    return rows;
  }
  for (const s of rows) {
    // No load anywhere — every set is the working set, and only reps move.
    if (suggestion.fromWeight === null) {
      s.reps = Math.max(Number(s.reps) || 0, suggestion.reps);
      continue;
    }
    if (!sameWeight(s.weight, suggestion.fromWeight)) continue;
    s.weight = suggestion.weight;
    s.reps = suggestion.kind === 'load'
      ? suggestion.reps
      : Math.max(Number(s.reps) || 0, suggestion.reps);
  }
  return rows;
}

/**
 * The paragraph the Goals screen shows, kept here rather than in the view for
 * the same reason next-workout.js builds its own caption: a sentence written
 * beside a rule drifts away from it, and both halves keep looking fine alone.
 *
 * ⚠️ The second line is the one that matters. A goals screen that also talked
 * about weights would read as though the goal were driving them.
 */
/* 🔄 SPLIT ACROSS THE "?" ON 2026-09-09 (Design Rule 9), and the split is the
 * interesting part rather than the cut. This was four paragraphs and about 150
 * words, permanently on the Goals screen, under numbers that change.
 *
 * 🚨 WHAT STAYS ON THE SCREEN IS THE SAFETY CLAIM, not a summary of the rest.
 * Rule 9's test is whether a sentence changes what the reader thinks a number
 * IS — and somebody who set a goal and then watches the runner pre-fill a
 * heavier weight has every reason to assume the two are connected. That belief
 * is the one this app cannot allow (docs/goals-plan.md §3.1 is the only thing in
 * here that could cause physical harm), so it is said in three short sentences
 * in front of them and never behind a tap.
 *
 * ⚠️ WHAT MOVES IS THE MECHANISM: how a step is chosen, the ACSM band it has to
 * fit inside, why reading the calendar would be backwards, what a lay-off does,
 * and that every number is only ever a proposal. All of it is WHY.
 *
 * 🔄 The lay-off line used to end "it will not tell you to go lighter either,
 * because nobody has measured by how much". Since 2026-12-29 the app does start
 * lighter after a long break (COMEBACK above), so the line says that instead.
 */
/* 🔄 TWO LINES SINCE 2026-09-27 (words W-14). Both kept word for word: they
 * are the safety claim, and render.test reads them on the screen. The third
 * line ("reads your last two sessions") is mechanism, so it moved to the
 * first line of the ?. */
export const PROGRESSION_EXPLAINER = [
  'Your goal never touches that number.',
  'Nothing gets heavier because a deadline is close.',
];

/** The mechanism, behind the "?" beside the block above. */
export const PROGRESSION_WHY = [
  'The suggestion reads your last two sessions of that exercise — and nothing about your goal.',
  'How a step is chosen. Hold the weight and add a rep until you hit the top of the range twice '
  + 'in a row. Then the weight takes the smallest step that still lands inside the 2–10 % the ACSM '
  + 'position stand recommends, and the reps drop back to the bottom.',
  'Why the calendar is kept out of it. A suggestion that read your deadline would push hardest on '
  + 'somebody coming back from two weeks off, which is exactly backwards.',
  // The one place a clock touches a weight, and the reader deserves to know
  // which direction it can push. See rule 2 in this file's header.
  'Time can only ever take weight away. After three weeks off a lift, the app offers what you last '
  + 'did instead of a step up. After eight weeks it starts about 10 % lighter, and after six months '
  + 'about 20 %. Then it climbs back to your old weight in a few sessions.',
  'And it only ever proposes. Every number is pre-filled and editable, and there is a one-tap way '
  + 'back to last time\'s numbers on the exercise itself.',
];
