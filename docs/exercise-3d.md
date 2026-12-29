# 3D exercise figures (live 2026-12-29)

Tap a lift's name → full-screen 3D figure, Correct form | Mistakes. 230 of our exercises, 227 figures.
Built from github.com/cihataykas/talktofit-3d-exercises, commit 61230a8 (MIT; the name and logo are not
licensed, so no branding, only `exercise-3d/LICENSES.txt`). First brief and decisions:
`docs/archive/exercise-3d-handoff-2026-12-29.md`.

## Tim's words
- "alright Start adding the Talktofit designs to the Fitness app now." Then: "I'm not sure why we're only
  doing 20-24 common lifts. Why shouldn't we do all of them that they designed?"

## Rules
- `js/exercise-moves.js` is a hand-checked list of ids. Never match by name. A figure that shows a slightly
  different lift is worse than none. `DROP_MISTAKES` holds single mistakes that looked wrong.
- Don't add exercises to our library for their other designs: Tim's call.
- Loaded on the tap, never in SHELL, phone cache bounded to 200 files.
- To add lifts: clone the commit above, `npm install --ignore-scripts three@0.188.0 esbuild@0.25.10` in a
  folder, add lines to `MOVES`, run `tools/build-exercise-3d.mjs` (usage in its header).

## Known flaw
- The female body has a small tear in the skin at one armpit when hanging from a bar (Dead Hang, the bottom of
  Pull-Up): a pointed flap, plain at 393 px. Not seen on Overhead Press. It is upstream's model.

## Ours, left out on purpose
- **Looked wrong or a different lift:** Seal Row (bar through the bench), Neutral-Grip Pull-Up (straight bar),
  Jump Rope (turns backwards), Lying Leg Curl (roller on the calf), Floor Press (dumbbells, ours is a barbell),
  Spider Curl (barbell, ours is dumbbells), Machine Hip Thrust (other machine), Leg Press Calf Raise (knees
  bend), Kettlebell Clean and Press, Front Squat (elbows down), Zercher Squat (bar through the forearms), Hack
  Squat (arms through the plates), Pendulum Squat (never stands up), Sissy Squat (hips bent),
  Behind-the-Back Shrug (bar in front).
- **Doubtful:** Shadow Boxing, Cable Leg Curl, Dumbbell Preacher Curl, Single-Leg Hip Thrust, Seated Dumbbell
  Calf Raise, Cable Crossover, Machine Dip, Preacher Curl, Power Clean, Hang Clean, Clean and Jerk, Turkish
  Get-Up, Cross-Body Cable Triceps Extension, Triceps Dip, Curtsy Lunge, Belt Squat, Reverse Pec Deck, Machine
  Rear Delt Fly, Cable Shrug, Neck Curl, Neck Extension.
- **No true match in their set:** 55, for example Kroc Row, Dumbbell Romanian Deadlift, Split Squat, Low-Bar
  Squat, Push Press, Ab Wheel Rollout, Russian Twist.

## Their designs with no exercise of ours (422)
Suspension straps 50 · stretches, mobility and tests 36 · hinges, bridges and carries 36 · lunges and step-ups
33 · raises, shrugs and shoulder rehab 32 · rows and face pulls 31 · glutes, hips and calves 24 · arms 24 ·
power and jumps 23 · bench variants 22 · core 22 · cardio 22 · chest and overhead presses 19 · squats 17 ·
push-ups 12 · pull-ups and pulldowns 12 · leg machines and curls 7.
