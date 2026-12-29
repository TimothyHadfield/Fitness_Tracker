# 3D exercise figures: handoff (2026-12-29, work in progress)

Branch `exercise-3d`, worktree `C:/Users/timha/AppData/Local/Temp/claude/wt/fitness-3d`, from origin/main 087ba05. Local only: not pushed, not merged. **Nothing in the app is wired up yet.** Delete this file (or fold it into progress.md) when the feature ships.

## Tim's words
- 2026-12-29: "that talktofit app is pretty cool. Is there any way we could apply that to our fitness app?" Then, after the recommendation to start with the 20 most common lifts, opened by tapping the exercise name, with a correct/mistake switch: "alright Start adding the Talktofit designs to the Fitness app now."
- 2026-08-30 (js/exercise-images.js): "if the user clicks on the name of the exercise, it will pull up the picture that takes up the screen."

- 2026-12-29, later: "I'm not sure why we're only doing 20-24 common lifts. Why shouldn't we do all of them that they designed?"

## SCOPE NOW (changed 2026-12-29, replaces "about 20")
- **Every exercise of ours with a true TalktoFit match** (same movement, equipment and grip): ~140 exact name matches plus those under a different name.
- **Batch 1 = the 20-24 below, shipped live first.** Then more batches, each committed and pushed with its tests passing, until all are covered.
- The table stays an explicit list of ids. Name search only proposes candidates.
- By-eye check for every lift: sheets of the correct form and each mistake on one body, plus the other body's correct form; look closer at anything odd. Leave out what looks wrong and list it.
- **Don't add exercises to our library** for their other designs. Report how many of their designs have no exercise of ours, as a grouped list (stretches, mobility, equipment variants, new lifts...), so Tim can decide.
- Still loaded per tap, never precached, phone cache bounded. Report the total repo size added; **stop and tell the manager if the published site would pass 500 MB.**

### Matching and by-eye checks are done by four helper agents (2026-12-29)
- Results: `e3d/review/result-1.json` to `result-4.json` in the old scratchpad (format in `e3d/review/BRIEF.md`): ours, theirs, verdict `ok | unsure | bad | none`, `dropMistakes`, note. Saved as they go. **Use only "ok" entries, and leave out each entry's `dropMistakes`.**
- Batch 1 ships first from the builder's own checked lifts. Batch 2 = every remaining "ok", **once the manager says the four have finished**; look at ~15 of them in the real viewer.
- Renders: `e3d/s3.mjs`, not `s2.mjs` (real GPU, 2-3 s a lift, takes one of two render slots; `channel: 'chromium'`, `--use-angle=d3d11`). The laptop is at 100% CPU: one browser of your own, test suites split only as far as the CPU allows.

## Requirements from the manager's brief
- Batch 1: about 20 most common lifts, all main muscle groups; more later must be a data-only step. Mapping is an explicit hand-checked table of ids, never name matching.
- For every lift look at start/middle/end, correct and each mistake; drop or swap any that sinks into things, moves wrongly, or doesn't match our grip/equipment.
- Nothing 3D loads until a name is tapped (prove by request list). Never precached at service worker install. Cached on first open in a separate, bounded cache that survives a deploy. Offline and not opened yet: short plain message.
- Body sex follows the profile, plain default otherwise. App's theme and components. Few words, no page scroll, no layout jump, 320/375/393x659 and laptop.
- Close and phone Back return exactly to where the user was, including the live runner with its state and timers. Free GPU memory on close, pause when hidden, respect reduced motion.
- Any 3D failure is contained; no WebGL gives a short message, never a blank screen. An exercise with no animation looks exactly as now.
- Tests, each seen failing first: mapping ids exist on both sides and files exist, no unlisted files, lazy loading, failure path, closing restores.
- Browser checks in demo mode only (`sessionStorage ftrack:v1:demo` = `1` before load, `serviceWorkers: 'block'` except for the offline check, abort gstatic/googleapis hosts): a plain local page signs in to live Firebase. One browser at a time.
- TalktoFit name and logo are not licensed: no branding, only credit in a licences text. $0.

## Done
- `tools/exercise-3d/asset.ts, paint.ts, skin.ts`: upstream files, unchanged.
- `tools/exercise-3d/player.ts`: upstream `index.ts` cut down for us. API: `new ExercisePlayer(canvas, {url(path), accent, bad, onLost})`, `load(id, sex, opacity[])`, `play`, `pause`, `seek`, `show({id, region} | null)`, `dispose`, getters `playing/frame/frames/peak`. No auto-spin, no tap-a-muscle, pauses when hidden, gives the GPU context back, reduced motion makes `show` immediate. `peak` = frame furthest from the start pose (for starting paused under reduced motion). Upstream's pool-water shape was left out.
- It bundles (esbuild, 580 KB minified before gzip) and renders in headless Chromium and WebKit.

## Blank WebKit canvas
Measured (headless Playwright WebKit, Windows):
- WebGL2 is available there. A plain red WebGL canvas shows in screenshots, also at DPR 2, with and without antialias/alpha/preserveDrawingBuffer.
- On TalktoFit's own live page the screenshot is empty, but copying the canvas right after their frame shows the figure drawn correctly. So shaders and textures work; only the on-screen compositing of their page was empty.
- **Our player shows normally in the WebKit screenshot** (iPhone 15 profile, squat, playing and paused, no console errors). About 17 fps while playing on this laptop, 61 paused.

Not isolated: what on their page causes the empty area (guesses: auto-rotate or continuous heavy frames, their layout/CSS). Not verified: a real iPhone, including its frame rate.

## Lifts: our id -> TalktoFit id (candidates)
Checked by eye: **only the back squat** (male, correct and its 3 mistakes: looks right). Sheets are rendered but NOT looked at for the ones marked (s). The female body has not been looked at for any lift.

| Ours | Theirs |
|---|---|
| back-squat--quads | barbell-squat (checked, male) |
| barbell-bench-press--chest | barbell-bench-press (s) |
| incline-dumbbell-bench-press--chest | dumbbell-incline-bench-press (s) |
| push-up--chest | push-up (s) |
| leg-press--quads | machine-leg-press (s) |
| leg-extension--quads | machine-leg-extension (s) |
| bulgarian-split-squat--quads | bulgarian-split-squat (s; ours is Dumbbell, check it holds dumbbells) |
| romanian-deadlift--hamstrings | barbell-romanian-deadlift |
| lying-leg-curl--hamstrings | lying-leg-curl |
| seated-leg-curl--hamstrings | seated-leg-curl |
| hip-thrust--glutes | barbell-hip-thrust |
| standing-calf-raise--calves | standing-calf-raise-machine |
| deadlift--back | barbell-deadlift |
| barbell-row--back | barbell-bent-over-row, or barbell-bent-over-row-overhand (compare grip) |
| pull-up--back | pull-ups |
| lat-pulldown--back | lat-pulldown |
| seated-cable-row--back | machine-seated-cable-row |
| overhead-press--shoulders | barbell-overhead-press |
| seated-dumbbell-shoulder-press--shoulders | dumbbell-seated-overhead-press |
| lateral-raise--shoulders | dumbbell-lateral-raise |
| barbell-curl--biceps | barbell-curl |
| hammer-curl--biceps | dumbbell-hammer-curl |
| dumbbell-curl--biceps | dumbbell-curl |
| triceps-pushdown--triceps | cable-bar-pushdown |
| cable-crunch--core | kneeling-cable-crunch (or hanging-leg-raise--core -> hanging-leg-raise) |

Spares: dumbbell-row--back -> dumbbell-single-arm-row; face-pull--shoulders -> cable-rope-face-pulls; chin-up--back -> chin-ups; cable-curl--biceps -> cable-bar-curl; reverse pec deck. Trap: their `seated-calf-raise` uses dumbbells, ours is a machine, so use `machine-seated-calf-raise`.

## Licences to ship
One `exercise-3d/LICENSES.txt` with three MIT texts: talktofit (Copyright (c) 2026 Mustafa Cihat Aykaş), gym3d (Copyright (c) 2026 devteamdrew), three.js (Copyright © 2010-2026 three.js authors). Also ship upstream's `data/equipment/gym3d-LICENSE.txt` beside the equipment. Link it from the plainest place in Account/Settings (js/views-account.js).

## Big raw files, not committed
All under `C:/Users/timha/AppData/Local/Temp/claude/s/857561544244/scratchpad/` (a cleanup or reboot can clear it):
- `talktofit/`: the source clone, ~300 MB of data (github.com/cihataykas/talktofit-3d-exercises, commit 61230a8).
- `e3d/build/`: three 0.188.0 and esbuild 0.25.10, installed with `--ignore-scripts`.
- `e3d/s2.mjs` + `s2.html`: contact sheets, `node s2.mjs male <their id> ...` into `e3d/sheets/` (~8 s a lift; keep to 6 a run). Rows: correct, turned 90 degrees, each mistake. `sheet.mjs`/`sheet.html` are the older slow version; ignore.
- `e3d/wk4.mjs playing paused`: our player in WebKit. `e3d/look.mjs <words>`: search their catalogue.
- Bundle: set `$env:NODE_PATH` to `e3d/build/node_modules`, then `e3d/build/node_modules/@esbuild/win32-x64/esbuild.exe tools/exercise-3d/player.ts --bundle --format=esm --minify --target=es2022,safari16 --outfile=...`.

## Test state
No project tests run on this branch and none written. The worktree has no node_modules: jsdom resolves from the main checkout's (a junction works; remove it before removing the worktree).

## Remaining steps
1. Look at the six (s) sheets, render and look at the rest, male and female. Settle ~20 to 24.
2. `tools/build-exercise-3d.mjs`: copy only the clips, rigs, skins and equipment the chosen lifts name (both sexes) into `exercise-3d/`, write generated `js/exercise-3d-data.js` (muscles with shares, mistakes, a short hash per file), bundle `exercise-3d/player.js`. `.gitignore` ignores jpg: add `!exercise-3d/skins/*.jpg`. Report the added MB.
3. `js/exercise-images.js`: `MOVES` table and `moveFor(exercise)`.
4. `js/exercise-3d.js` (lazy import): the viewer, reusing `.exview` from ui.js `openImageViewer`. Planned layout: close button top right, name, canvas filling the rest, one fixed-height caption row (top muscles, or the mistake's name with left/right arrows), then play/pause and a `.segmented` switch Correct form | Mistakes. Check webgl2 before downloading. Muscles in `--accent`, mistakes in `--danger`. Muscle colour looked a bit pale: consider scaling shares so the largest is 1. Sex from `store.getProfile().gender`, anything but `female` is male.
5. Back: on open, `history.pushState` with the same URL and the existing state spread in. Same URL means popstate but no hashchange, so the runner is not redrawn. Reasoned, not tested. Close and Escape call `history.back()`; the router's `closeSurfaces()` must close without going back.
6. `js/ui.js` `exerciseLabel` (~1509): no picture, but a move and not `inControl`: the name becomes `.ex-label-btn` with a small faint play icon (flag this choice to Tim). `icon()` has no pause icon.
7. `sw.js`: add the two new js files to SHELL. Same-origin `/exercise-3d/` is cache-first, in a cache whose name does NOT start with `fitness-tracker-` (activate deletes those), bounded, dropping older versions of the same path.
8. Tests as above. Existing picture tests (render.test.mjs ~4558-4680, data-layer.test.mjs ~3589 and ~8820, guide-mode.test.mjs ~663) assume bench press is not tappable: use an exercise with no move for that case.
9. Full plain suite and browser suites, then screenshots at 320/375/393 and laptop, dark and light, inside the live runner, offline after first open, reduced motion, no WebGL.
10. progress.md is ~40.7 KB, over its 40 KB cap: move old detail to docs/archive, add this feature; add a chat.md entry.
11. Commit by explicit path, merge origin/main if it moved, push to main only with tests passing, `python ~/.claude/hooks/live-check.py <repo>`, check live in demo mode, remove the worktree.
12. Report to Tim's manager: live link, lifts, any that looked wrong, sizes, tests, 393px screenshots (a lift correct, with a mistake, in the runner), choices he could redirect, what's unverified, work needed for the rest.
