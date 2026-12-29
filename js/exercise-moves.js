// Which exercises have a 3D figure, and which figure it is (2026-12-29).
//
// Tim: "alright Start adding the Talktofit designs to the Fitness app now."
// The figures live in exercise-3d/ and are shown by js/exercise-3d.js, which is
// loaded only when a name is tapped. This file is the table and nothing else.
//
// Pure: no DOM, no store.
//
// ⚠️ AN EXPLICIT LIST, NEVER NAME MATCHING. Every pair was looked at as rendered
// pictures first: same movement, same equipment, same grip. A figure that shows
// a slightly different lift is bad form guidance, which is worse than none.
//
// ⚠️ KEYED BY OUR ID. "Cable Kickback" exists twice in the library (Triceps and
// Glutes), and only the id tells them apart.
//
// TO ADD LIFTS: add lines here, then run
//   node tools/build-exercise-3d.mjs <upstream checkout> <folder with three + esbuild>
// and commit what it writes. tests/exercise-3d.test.mjs fails on a forgotten run.

/** Our exercise id → the figure's id. */
export const MOVES = {
  // Chest
  'barbell-bench-press--chest': 'barbell-bench-press',
  'incline-dumbbell-bench-press--chest': 'dumbbell-incline-bench-press',
  'push-up--chest': 'push-up',
  // Back
  'deadlift--back': 'barbell-deadlift',
  'barbell-row--back': 'barbell-bent-over-row-overhand',
  'dumbbell-row--back': 'dumbbell-single-arm-row',
  'pull-up--back': 'pull-ups',
  'lat-pulldown--back': 'lat-pulldown',
  'seated-cable-row--back': 'machine-seated-cable-row',
  // Shoulders
  'overhead-press--shoulders': 'barbell-overhead-press',
  'seated-dumbbell-shoulder-press--shoulders': 'dumbbell-seated-overhead-press',
  'lateral-raise--shoulders': 'dumbbell-lateral-raise',
  'face-pull--shoulders': 'cable-rope-face-pulls',
  // Biceps
  'barbell-curl--biceps': 'barbell-curl',
  'dumbbell-curl--biceps': 'dumbbell-curl',
  'hammer-curl--biceps': 'dumbbell-hammer-curl',
  // Triceps
  'triceps-pushdown--triceps': 'cable-bar-pushdown',
  // Quads
  'back-squat--quads': 'barbell-squat',
  'leg-press--quads': 'machine-leg-press',
  'leg-extension--quads': 'machine-leg-extension',
  'bulgarian-split-squat--quads': 'dumbbell-bulgarian-split-squat',
  // Hamstrings
  'romanian-deadlift--hamstrings': 'barbell-romanian-deadlift',
  'lying-leg-curl--hamstrings': 'lying-leg-curl',
  'seated-leg-curl--hamstrings': 'seated-leg-curl',
  // Glutes
  'hip-thrust--glutes': 'barbell-hip-thrust',
  // Calves
  'standing-calf-raise--calves': 'standing-calf-raise-machine',
  // Core
  'cable-crunch--core': 'kneeling-cable-crunch',
  'hanging-leg-raise--core': 'hanging-leg-raise',
};

/** Mistakes left out because they looked wrong: the figure's id → mistake ids.
 *  Read by the build script. */
export const DROP_MISTAKES = {
};

/** The figure for an exercise, or null. Takes the object, like imageFor(). */
export function moveFor(exercise) {
  const id = exercise && exercise.id;
  return id && Object.hasOwn(MOVES, id) ? MOVES[id] : null;
}
