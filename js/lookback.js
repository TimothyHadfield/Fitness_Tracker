/* lookback.js — what one person did on one lift before today (2026-12-31).
 *
 * Pure: rows in, facts out. No DOM, no store, no clock. The workout screen
 * reads it for the sheet behind "Last time". It decides nothing of its own:
 * the best is `bestLifts()`'s (so a slip typed long ago is held here exactly as
 * it is on Profile), and which session "Last time" came from is
 * progression.js's.
 */
import { bestLifts } from './profile-records.js';
import { lastSessionDate } from './progression.js';
import { personalBests } from './personal-bests.js';
import { allSetsOf } from './set-types.js';

/** How many sessions the sheet lists. */
export const LOOKBACK_LIMIT = 5;

/**
 * @param {object} rows   ONE person's `{ sessions, benchmarks, bodyWeights }`
 * @param {object} opts   `{ exerciseId, workoutId, location, exercise, exMap, limit }`
 *   — the same `where` the "Last time" line was read with
 * @returns {{ sessions: Array<{ date, name, sets }>,
 *             best: { weight, reps, date } | null }}
 *   `sessions` newest first, from any workout; the one "Last time" quotes is
 *   always among them. `best` is null for a lift logged by time or distance.
 */
export function lookbackOf(rows, opts) {
  const { exerciseId, exMap, limit = LOOKBACK_LIMIT } = opts;
  const all = [];
  for (const s of (rows && rows.sessions) || []) {
    const entries = ((s && s.entries) || []).filter((e) => e && e.exerciseId === exerciseId && (e.sets || []).length);
    if (entries.length) all.push({ date: s.date || null, name: s.workoutName || '', entries });
  }
  all.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const shown = all.slice(0, limit);
  const last = lastSessionDate(rows.sessions, opts);
  if (last && !shown.some((s) => s.date === last)) {
    const it = all.find((s) => s.date === last);
    if (it) shown[shown.length - 1] = it;
  }

  const lift = bestLifts(all, {
    exMap, limit: 1, bodyWeights: rows.bodyWeights || [],
    benchmarks: (rows.benchmarks || []).filter((b) => b && b.exerciseId === exerciseId),
  }).lifts[0];
  let best = null;
  if (lift) {
    // The heaviest set; where it was lifted more than once, the one with the
    // most reps, which is the set the estimate came from.
    const est = lift.estimatedMax;
    const from = est && lift.best.kind === 'weight' && est.weight === lift.best.weight ? est : lift.best;
    best = { weight: from.weight, reps: from.reps, date: from.date };
  }
  return {
    sessions: shown.map((s) => ({ date: s.date, name: s.name, sets: s.entries.flatMap((e) => e.sets) })),
    best,
  };
}

/**
 * Which of today's finished sets hold a record: `personalBests()` itself, asked
 * about them the way the page after saving asks about the whole workout, so the
 * two cannot disagree. A set that a later one beats stops holding it.
 *
 * @param {Array} finished `[{ index, sets }]` — each finished set as it would be
 *   saved (`sets` is that one set, its drops inside it)
 * @param {object} rows    the person's `{ sessions, benchmarks, bodyWeights }`
 * @param {object} opts    `{ exerciseId, exMap, date, ownId }`; `ownId` is this
 *   workout's own id once a save has been tried, so it cannot be its own history
 * @returns {Map<number, object>} set index → the set or drop that earned it
 */
export function bestsAmong(finished, rows, opts) {
  const { exerciseId, exMap, date, ownId = null } = opts;
  const held = new Map();
  const records = personalBests(
    [{ exerciseId, exerciseName: '', sets: finished.flatMap((f) => f.sets) }],
    (rows.sessions || []).filter((s) => !ownId || s.id !== ownId),
    (rows.benchmarks || []).filter((b) => !ownId || b.sourceSessionId !== ownId),
    exMap, { bodyWeights: rows.bodyWeights || [], date },
  );
  const n = (v) => Number(v) || 0;
  for (const p of records) {
    for (const f of finished) {
      const set = allSetsOf(f.sets).find((s) => n(s.weight) === n(p.weight) && n(s.reps) === n(p.reps));
      if (!set) continue;
      if (!held.has(f.index)) held.set(f.index, set);
      break;
    }
  }
  return held;
}
