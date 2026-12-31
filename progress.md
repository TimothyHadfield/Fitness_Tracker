# Fitness Tracker — progress (handoff for Claude)

## START HERE
_Newest work = the first Status blocks. Repo-local `core.autocrlf=false` (CRLF broke
`shell.test`). Snapshots: `docs/archive/progress-2026-10-17b.md`, `-10-17`, `-09-28`, `-09-27`, `-09-25`. Headings in chat.md are a SESSION sequence; git is the
tie-breaker on dates. For Claude only; Tim doesn't read this.
**Catch-up authorizes nothing**: only "Authorized next steps" below is approved work._
1. Read this file (short on purpose — the full pre-2026-09-27 version, every essay and dated summary,
   is `docs/archive/progress-2026-09-27.md`; grep it, don't read it whole).
2. Read `docs/direction.md` — Tim's interview; **it overrules the handbook** where they disagree.
3. Read `docs/handbook.md` (how to work: §0 traps, §1 agreement, §4 file map, §5 design rules, §6
   locked decisions D1–D33, §9 known gaps) and `docs/state.md` (what every screen does today).
   **Every `§N` means the handbook, except `§3`, which is `docs/state.md`.**
Dated write-ups: `docs/history.md` (newest first, ~800 KB — grep the date, read that range).
Chat log: `chat.md` (from 2026-09-15; older in `docs/chat-archive.md`).

## Goal right now
A real product for strangers, headed for the Apple App Store "in the next few months", free, as big
as the biggest lifting apps. Tim drives the design screen by screen; right now that means fixing what
he hits in real training and building what he names (lately Home/notifications and comparison).

## Status

**Live and working** (details per screen in `docs/state.md`): logging runner with set types,
Finished/Edit per set, warm-up sets, how-to-count notes, a live typo warning, per-person joint workouts, rep prescriptions and % targets · programmes (current system,
presets from Explore with update tracking, weekly/cycle plan boxes, restore for an empty copy) ·
Data (muscle map with 13 ranked groups incl. Calves/Neck/Core, Volume, Graph, Bars, Research) ·
Profile (`#/me`: best lifts, body, goal, calendar, workouts as feed cards) · friends feed with
kudos/comments, tappable "On your workouts" strip · friend profiles and the compare-bodies screen,
now also against **50 famous lifters** (221 lifts; Seid, Eubank, Togi added 2026-09-22) · Goals · accounts (anonymous-first, Google, delete) · offline
PWA with deploy notice · a temporary note-to-the-developer inbox (`#/notes`, take it out when the
first users stop being new).

**Three small additions 2026-12-31 (Tim: "should be the best of every app"; `tests/lookback`):**
- **"Last time" is a button** (list and Auto-guide): a sheet with the best set, then the last five sessions
  from any workout. `js/lookback.js` is pure; the best is `bestLifts()`'s. Reads `ownRowsFor(person on screen)`,
  the rows the captions already hold, so no signal is needed; if they never come it shows the one line the
  workout has. Everybody's sheet is theirs alone.
- **"New best" as a set is finished:** `bestsOf(entry)` asks `personalBests()` about the finished sets and marks
  the ones holding a record, so it matches the page after saving. Worked out each time, never in the draft;
  Edit takes it back. "You" only: the app keeps no bests for others. `toast(…, { through: true })` lets taps by.
- **Ready-made programs filter** (`tests/explore-filter`): days, level, equipment (`presetEquipment`), options from
  the presets themselves. Two in a row = either, rows add up, "Any" level fits all; lit until the app closes.

**The site is published WITHOUT code comments since 2026-12-31.** Every push to main runs
`.github/workflows/publish.yml` → `tools/build-site.mjs`: the tracked files, comments removed from js/, css/
and sw.js, nothing renamed or reordered. It checks every script token by token and that every precached file
is there; a failed step publishes nothing and the old site stays up. Source here stays commented. First visit
(104 precached files, live, gzip): 2,249 → 1,265 KB; code alone 1,587 → 604 KB.
- **To go back, one command, then push any commit:**
  `gh api -X PUT repos/TimothyHadfield/Fitness_Tracker/pages -f build_type=legacy`
- **A live file no longer equals the repo's:** compare with a build:
  `npm i --no-save acorn@8.14.0` (it REPLACES the test packages, see Traps), `node tools/build-site.mjs <empty folder>`.
- Comments that name a licence or author, or mark a section a test looks for, are kept (`KEEP`).

**Strength figure, a test page since 2026-12-31** (`strength-figure/`, linked from nowhere, made-up numbers, not in the offline list): 3D male and
female, muscles sized by percentile and weeks off. Built by `tools/strength-figure/`; its formula's picks are marked in `core.js`. Tim judges it first.

**Real browser, made-up accounts, emulators, 2026-12-31 (`tools/e2e/run.mjs`; header says how):** whole
workout, signal lost and back, reload, close and reopen, two tabs, Discard, correct and delete seen by a
friend, sign out with a workout open, update from an old version. All pass in Chromium and WebKit phone, and
Chromium laptop. Bugs it found, all older than that day's pushes, fixed and live:
- 46e39b9 with no signal, Save and opening a workout were refused on an account missing a list. `getDoc`
  REJECTS offline for a document that doesn't exist; `readDoc` then asks the phone's copy, which knows.
- 4353ae3 signing out with no signal errored and left the open workout for the next person (`guestIfReachable`).
- e8b78cc a connection that answers nothing held Save > 25 s: reads now wait 4 s (`READ_WAIT_MS`), then use
  what the phone holds; never "empty" when it holds nothing. Save there takes 8.5 s, sign-out 4.5 s ("Signing
  out…" shows), with no signal at all under 1 s. Home no longer tells a signed-in person to make an account.
- After a deploy the app can reload once while opening instead of showing the bar (`reloadOnceForNewBuild`): meant.

**Code-review fixes 2026-12-31 (six findings, all confirmed by a failing test first):**
- `slow-answer-1231`, `deleted-stays-gone` (`markPublishDue`) → `docs/archive/progress-2026-12-31.md`.
- `right-account` (a898117): `lastCloudUid` is written at EVERY account change, each account has its own
  label for offline work, and `backend.write` refuses if the account moved ("Account changed, not saved.").
  **Workouts already waiting on a phone:** a label naming the account that connects, with no other account
  since (`SURE_KEY`), goes up once as before. Any other old label can't be proven right, so it goes to nobody:
  rows and label stay on the phone (`strandedWrites:unsure:…`) and block nothing; saving such a row again
  puts it under the account signed in then. Nothing offers them back yet.
- `draft-guard-1231` (e835415): the draft carries `rev`; `saveDraft` refuses a copy that is behind, and
  `clearDraft` leaves the start time in `ftrack:v1:draftCleared` so a late save can't revive it. A MISSING
  draft without that is written again (never lose sets to a dropped key). In tests, reusing one `startedAt`
  after `clearDraft` on the SAME object is refused; a new object always writes.
- `tests/fake-cloud.mjs` = several accounts on one fake Firestore, for tests like these.

**New-user bugs 2026-12-30 (`newuser-1230`) and wrong numbers/imports 2026-12-29 (`calc-1229`,
`import-1229`)** → `docs/archive/progress-2026-12-31.md`. Open: ui.js stepper `display()` rounds kg to one decimal.

**3D exercise figures 2026-12-29 (Tim: "Start adding the Talktofit designs to the Fitness app now";
`tests/exercise-3d`):** tapping a lift's name opens a full-screen 3D figure, Correct form | Mistakes.
`exercise-3d/` + `js/exercise-3d-data.js` are GENERATED (`tools/build-exercise-3d.mjs`); own cache, never in
SHELL. How it works, what was left out: `docs/exercise-3d.md`, `docs/archive/progress-2026-12-31.md`.

**Workout screen, phases 0 and 1 2026-12-29 (`docs/workout-screen-plan.md`, BUILT section;
`tests/workout-1229`):** every set in the Auto-guide is a button; a finished one opens with a small Edit
and the big button goes back to the set you were on (`openStep`, `locked`, `sync` in guide-mode.js) ·
people pills and Exercises in the guide · Finish asks once about unfinished sets, "Leave out" / "Count
them" (`d.unfinished`; `savedPeople()` returns filtered copies) · a likely typo is held on its own set
(`typoGate`) · the guide shows whole lines only, a tap reads the rest (`fitNote`); in the list "Last time"
sticks under the name (`--ex-head-h`). **Phase 2 (dropping the Edit list) is NOT authorized: Tim tries this at the gym first.**

**Set-loss audit 2026-12-01 (`tests/audit-1201`)** → `docs/archive/progress-2026-12-29.md`. Every "N sets"
of an unsaved workout and Save itself read `savedPeople()`; `render`'s clock is pinned to 2026-09-05.

**Private imports, lighter start after a long break, light maxes 2026-12-29** →
`docs/archive/progress-2026-12-31.md`. Progression compares sets with `setDifficulty()`, never `e1rm()`.

**In-depth audit 2026-10-17 (Tim: "extreamly in-depth analysis … Keep working until you don't think
you know what to improve"): DONE.** 5 analysts → 5 builders, all live (data safety, calculation,
visuals, runner, motion/speed — blocks below). Every remaining finding is Tim's call (looks, wording,
layout); the manager put the top ones to him on 2026-10-17. Older Status blocks (sweep 10-16, motion
pass 2, whole-app review, 09-23 fixes) → `docs/archive/progress-2026-10-17b.md`.

**Lead batch 2026-10-17 (`tests/lead-1017.test.mjs`)** → `docs/archive/progress-2026-10-17b.md`. After
a deploy sw.js refreshes every shell file and Refresh waits for `'reload-ready'` (4 s cap). Low, open:
`listReactions()` uncapped.

**Data safety 2026-10-17 (`tests/datasafety-1017.test.mjs` 30, `-ui-1017` 11; seen failing first):**
every store mutation runs in a per-collection queue (`inQueue`/`rmw` in store.js) · **deletes are
NAMED** (`opts.deletes`, from `from:` rows) — only `wholesale`/`replace` infer them, so two overlapping
saves can't delete each other's workout · cloud commits race 4 s / offline (`commitOrQueue`); a
queued Save shows "Saved on this phone — will upload." · Clear all / Restore republish the friends
copy and delete `photos/*` not kept · a failed lazy import reloads once a minute · rules pin comment
ids to `c_<session>_<uid>_…` (deployed) · sign-out clears the uid's session shard cache ·
`#/day/<not a date>` reads Not found.

**Calculation audit and Tim's two answers 2026-10-17 (`calc-1017`, `final-1017`)** →
`docs/archive/progress-2026-12-31.md`.

**Visual bug fixes, Runner audit fixes, Motion/speed audit 2026-10-17** →
`docs/archive/progress-2026-12-29.md`.

**Defaults built 2026-11-10 (`tests/defaults-1110`)** → `docs/archive/progress-2026-12-29.md`.
**Rules NOT deployed — the manager deploys.** App Check still off (later, when strangers arrive).

**Waiting on Tim:** none. Numbers si-a/si-b/si-c/8/fb are cited in code comments; never reuse them.
Old table: `docs/archive/progress-2026-10-17.md`.

**Rules that came out of 2026-09-24:** never re-raise c-icons or c-levelcolours; UI words are
**"Body details"**, **"gender"**, **"program"** (code ids/routes unchanged); CSS has 5 font-size
tokens / 3 weights — use them, not new px values.

**Flagged to Tim, unchanged:** 5 small items (drag pointercancel, demo levels, long-sets-only
lifter, neck panel words, `.body-wrap`) — `docs/archive/progress-2026-10-17b.md`.

**Expect these reports — all deliberate:** a friend's gender/age/friends appear only after THEIR app
republishes (`healStalePublish()`); his pre-2026-09-20 Nippard copy has no percentages (unstamped
snapshot); the calendar does not draw the current month when the last recording is older than it; a
famous lifter's arms/shoulders are converted from bench, not measured; a partner gets no pull-up
caption (their bodyweight isn't on this phone).

## Authorized next steps
- **2026-10-17 (Tim via the manager): "any fixes or improvements you feel confident about go ahead
  and do, pretty much always. You don't have to ask me."** Not covered: new looks, new wording beyond
  fixing errors, new features, money, deleting/migrating real data.
- **2026-12-29: 3D figures for every lift of ours with a true match: DONE.** Not covered: adding new
  exercises for their other designs.
- **2026-11-10: "Build those now"** — the 5 Waiting defaults: BUILT on branch defaults-1110 (Status).
- **2026-10-17 in-depth audit: DONE**, and Tim's two follow-up answers (row jump, comment purge)
  are BUILT and live (Status).
- Every authorization through 2026-09-28 is DONE and live (sign-in fixes 49fb4da, overhaul 0668e46,
  Auto-guide, 09-26 legs batch, motion pass 2). Verbatim quotes: `docs/archive/progress-2026-10-17b.md`
  and `docs/archive/progress-2026-09-25.md`.
- Still standing from 2026-09-23: *"stop asking about accuracy check and friend's sign in problem"*
  (Open work 30, 0f) and *"leave the famous lifters comparison for now"* (34) — never raise.

## Standing instructions (Tim's words)
- **Message length** (2026-09-27): *"Never give me messages that long. Always 2-3 paragraphs max
  unless I ask for more information. Make every word you give me intentional."* A hard cap.
- **Always commit and push finished work without asking** (memory, and §1).
- **Catch-up is read-only** (2026-09-11): *"When I tell you to catch up with progress.md, you should
  not start working on anything until I tell you. It's okay to tell me what you think next steps are,
  but don't start working until I tell you to."* An authorisation from an earlier session never
  carries into this one.
- **Between jobs, say what is done and stop** — don't propose what to build. If he asks "what's
  next?", give a real ranked answer, excluding P1–P4 and the items he said he'd raise.
- **`Fitness_Research/` is not yours** (2026-09-18): *"I have a seperate research agent that is
  working inside that folder and is staying inside it. I don't want you to overlap with anything it's
  doing, so make sure you don't go in it. Just ignore what it's doing inside there."* Never read, edit,
  tidy or report on it; its changes in `git status` are normal, not loose ends. **A second parallel
  agent has worked on the app itself** (2026-09-20) — a file or suite you don't recognise isn't stale
  or yours; check `git log` first. The untracked `Claude Data/` is another agent's: stay out.
- **Never touch visuals unprompted** (2026-09-04, his strongest rule): the app *"looks very
  AI-generated and not very professional"*, and *"I don't want you to automatically go fixing things
  yourself, I think it needs a human perspective."* He points, you execute. Don't shorten copy
  globally; for wordiness he names a screen (Rule 9 governs; Research's teaching content is carved
  out: *"we should allow it to describe that section sufficiently"*).
- **No "not verified on a phone" warnings** (2026-09-04): *"Don't record the 'not verified on iphone'
  warnings at all. I'm constantly testing almost every part of the cite so when something has a
  problem, I'll come to you."* Shipped is working unless he says otherwise. (A *predicted number* is a
  different claim and still unverified — see below.)
- **Don't ask about other people's opinions**: *"I don't want you to ask me about other's
  oppinions."*
- **Recommend only when asked.** One exception he granted: if a decision now would be expensive to
  undo once moderation exists, say so at the time.
- **Don't bring him other apps' features** (2026-09-26): *"okay forget the improvements from other
  apps. I want to build it myself."* The review is reference, not a queue.
- **Sub-agents are wanted** (asked three times): *"Deploy many sub-agents to get it done if you
  need"*, *"Remember to delploy sub-agents."* Rules below under Traps.
- **Moderation/safety**: *"I'm not concerned about saftey whatsoever as of right now"*; reporting and
  blocking are wanted eventually — *"just put it in the notes."* No plan, no build.
- **Discovery feed**: the old refusal is lifted — *"It has to go eventually."* Nothing built, no plan
  asked for; finding strangers can't ship before blocking/reporting.
- **A rename is coming and he will bring it.** Don't push; keep "Fitness Tracker" cheap to change.
- **App icon = "Rise · Black Ember"** (Tim picked it 2026-09-25 from 10 Rise variants; plate-sun
  eclipse on black). Files: `icon.svg` (tab), `apple-touch-icon.png`, `icon-192/512.png` (full-bleed,
  from `docs/logos/rise-v4-square.svg`). *"I still like the dusk mirror one, so just save it for now"*
  → `docs/logos/rise-v2-*.svg`. Name ideas + what he thought of them: `docs/name-ideas.md` (not
  decided — don't rename until he says).
- **Accessibility work is deferred** (2026-09-17): *"Let's not work on the accessibility for a
  while."* Don't offer it again; he'll raise it.
- **Photos are ON** (2026-09-25, lifting the 09-10 pause): *"start deploying the 'take a picture'
  feature … after a workout"* — free, no card (Firestore, not Storage), same audience as the workout.
- **Onboarding questions + first-run tour** (2026-09-25): BUILT and live, `docs/onboarding-plan.md`.
- **Look and motion polish** (2026-09-25): *"really work on design and annimation improvements …
  shading, reflection graphics, shining … eye-catching logos, good coloring"*. Depth + motion BUILT and
  live (`docs/polish-plan.md`, `js/motion.js`, `--t-celebrate` 640ms for wins only). **App icon reopened
  by that ask**: round 1 of 6 logos rejected (*"None of these feel quite right… ignore the name…
  just go off the image"*); round 2 (marks only) → he liked "Rise" → 10 variants → picked Black
  Ember, INSTALLED (see icon line below). Picks page https://claude.ai/artifact/5dQgjHSQr8A1H6kTbZ8Lvw.
- **He took these himself** — don't start or offer: checking the estimator against a real attempt
  (Open work 19: *"I'll do 4 myself sometime this week, but I'll come to you about it"*); asking about
  public/private on first sign-in (*"I'll work on #2 along with some other things later"*).
- **Wanted, not authorised** (2026-09-04): handles instead of the enumerable directory (16), the
  estimator check (19), a two-account round trip, warm-up typing (0c) — *"All of these are things I
  want to work on, but I'll let you know about them."*
- **Don't surface the pinned items P1–P4** as "the next thing to do" (2026-08-28): *"do everything
  you think is an actually good change, then pin the rest for later (don't bring them up as the 'next
  thing to do' later though)."*
- **Home is the hub** (2026-09-08): *"Any details that don't go in any of the other main sections
  (data, workouts, etc) go into the home page … It's going to be the hub of all basic interaction."*
  A placement rule, not a request to fill it. **Data = what training MEANS, Profile = what you DID,
  Account = logistics** (direction.md §4b).

## Traps / rules that bite
- **All 22 environment traps are the handbook's §0 numbered list** — read it before the first tool
  call. The ones hit most recently:
- **(2026-10-17, manager rule) Never write or run commands inside any `.claude` folder** (incl.
  `.claude/worktrees/`): it prompts Tim. New worktrees go to `C:/Users/timha/AppData/Local/Temp/claude/wt/fitness-<name>`
  (`git -C <project> -c core.autocrlf=false worktree add ...`); remove old ones only via PowerShell.
- **(2026-10-17) The working copy had gone CRLF** (264 files; system git has `autocrlf=true`), which
  crashes `shell.test` ("Cannot read properties of null"). Repo-local `core.autocrlf=false` is now set
  and non-.md files were converted byte-exact to LF (Fitness_Research untouched). If git status lists
  files whose `git diff` is empty, `git add` those names (same blob; only refreshes the stat).
- **(2026-10-17) A store write deletes ONLY what it names.** New mutations: use `rmw()` or wrap in
  `inQueue([...])` and pass `from: rows` (the read they changed); a write with neither deletes nothing.
- **Every anonymous sign-in goes through `createUserKeeper()`** (firebase-backend.js, 2026-09-28):
  `init()` = `connect()` + wait for a user; the auth listener re-signs a dropped user; signOut /
  deleteAccount use it too. `tests/auth-keeper.test.mjs` fails if any `signInAnonymously(` appears
  outside it. A REAL account dropped by Firebase (not our sign-out: `leftAt` 10 s window) is stored at
  `ftrack:v1:droppedAccount` → Account shows "You were signed out" and Sign in pre-fills the email.
- **(2026-10-17) The stepper's number box must stay `type="text"`** (keypad from `inputmode`):
  WebKit can't select inside `type=number`, so typing appended to the old value (1800 → 1180080).
- **`.btn` beats `[hidden]`** (display: inline-flex): any button toggled with `.hidden` needs a
  `[hidden]` rule. `.btn[hidden]` exists now (49fb4da) — "Continue in this window" had shown to every
  guest for weeks.
- **Mocks must use the REAL `auth.state()` shape** (`offline: true`, `isAnonymous`), never the
  consumer's field names — a `reason: 'offline'` mock hid a live bug until 2026-09-28.
- **Headless checks on the LIVE site each make one anonymous Firebase user** (harmless; several from
  2026-09-28). Seed state with phone-view `--local`; from PowerShell the JSON quotes get stripped —
  run it from Bash.
- **The guard blocks shell writes to any .md** (incl. `git show > x.md`); `git restore -- file.md`
  and `Copy-Item` work. Never split chat.md in a script: a latin1 `indexOf` on "—" returned -1 and
  duplicated the header (2026-09-28, restored).
- **Headless runs MUST pass `serviceWorkers: 'block'`** (2026-09-27): Playwright's route-abort does
  not cover requests the service worker makes, and one review run opened live Firestore channels from
  an empty profile (both failed CORS; a stray anonymous user may exist in fitness-tracker-th —
  harmless, not Tim's; never delete without Tim).
- **List collections merge, they don't overwrite** (dc931dc, `createListIO` in firebase-backend.js):
  a write sends arrayRemove/arrayUnion of only what changed vs this device's last read. Settings and
  Restore (`{replace:true}`) are still plain replaces. Emulator tests: `sync-merge.test.mjs` and
  `rules.test.mjs` (`firebase emulators:exec --only firestore "node tests/<f>"`); exclude both plus
  `sw-update` (needs Chrome) from the plain suite.
- **Firestore refuses an array inside an array, and BOTH test backends accept one** (§0.22). One bad
  field loses a whole collection document. → the data-layer suite walks every collection for nested
  arrays; never "tidy" `reps` back from `{lo, hi}` to `[lo, hi]`.
- **Wesley Hadfield is a REAL account, not a test one** (Tim's late brother, added 2026-09-27 at Tim's
  request: login timhadfield7+wesley@gmail.com, uid eJfV6emvgbSQx7O9VVrVSK5VkhG3, two "Trainer
  benchmark" sessions 2026-03-17 / 2026-08-20, weigh-ins 230/215/190). Never delete, "clean up" or
  write to it without Tim; its app never opens again, so Tim was pre-added to its connections.
- **Settings writes go through ONE queue (`inSettingsQueue`, store.js, 5df2aaa)** — overlapping
  read-modify-writes lost Wesley's gender live. Never write settings around it. Still open: same
  pattern in bodyWeight/goals/systems, and two tabs/devices can race (needs a Firestore transaction).
- **Group workouts are auto-added by the RECIPIENT's app** (`social.autoApplyHandoffs()`, run from
  app.js on start/sign-in/resume ≤1/min and before Home/Friends list offers); setting
  `askBeforeGroupWorkouts` (off by default) keeps Add/No; non-friends' offers wait; saved id `s-<offer id>`.
- **Landmine press / T-bar row / landmine row / landmine squat bar handling is doubtful** (5df2aaa
  notes): SL's landmine beginner (41 lb) is lighter than the bar; not checked for the others.
- **A local reproduction cannot clear a cloud path.** Latency and write validation differ; so does
  every race latency opens. → never tell Tim his data is fine off a `LocalBackend` run.
- **`npm i --no-save` REPLACES what is installed.** → one command: `npm i --no-save jsdom@30.1.1 jsqr
  @firebase/rules-unit-testing` (jsdom 31.3.0 makes 6 suites fail; not the app). A suite with 0 PASS and 0 FAIL was skipped, not passed (§0.18).
- **Stage by name; never `git add -A` / `git commit -a`; never `stash`/`reset`/`checkout`/`pull
  --rebase`** — another agent writes into this checkout and HEAD moves (§0.20). Verify each commit
  with `git show --name-only --format="" <sha> | grep -c Fitness_Research` → must print 0.
- **Never edit markdown or JS through a script** (PowerShell, Python, `sed -i`): encoding damage and
  CRLF→LF, which also skews the byte budgets (§0.11). Use Edit/Write. A byte-exact `cp` or raw-buffer
  split is fine.
- **When Tim reports something broken, check the LIVE site first** (§0.13): hash the deployed file
  against HEAD; a home-screen app resumes on an old build.
- **The rules emulator dies silently on the Oracle JDK** → `JAVA_HOME` = Temurin 21 (§0.9).
- **`render`'s "the exercise line chart draws an SVG" + "gridlines" failed once in four runs
  (2026-09-23)** — a settle-timing flake; rerun before believing it.
- **`tests/sw-update.test.mjs` is flaky on this machine**; don't report it as reliably passing or
  weaken it. It and `rules` are not in the 25-suite total.
- **Git worktrees fail under OneDrive** → put them in `C:/Users/timha/AppData/Local/Temp/claude/wt/` with
  `-c core.autocrlf=false` (works, 2026-12-31).
- **Git Bash rewrites a bare `"#/route"` argument into a Windows path** (`#C:/Program Files/Git/...`)
  → pass `"index.html#/route"`. **A no-demo screenshot signs in anonymously to the LIVE project**
  unless gstatic/googleapis are blocked in the browser (happened 2026-09-24).
- **Parallel builders in one checkout work** when each owns named files; the manager runs the suite
  and commits per builder. Wave files that overlap go in a second wave.
- **Screenshots of logged-in screens use the demo, not an account:** set sessionStorage
  `ftrack:v1:demo`='1' before load (playwright webkit from `~/.claude/tools/node_modules`), serve with
  `python -m http.server`; in the runner retry-click Push until `.set-list` exists (it loads late).
- **Golden table** (data-layer, `GOLDEN`): any rating-maths change re-baselines it in its OWN commit
  with a per-muscle before→after comment; `GOLDEN_DUMP=1` prints paste-ready rows to stderr.
- **A test double more permissive than the real thing turns a guarantee into an assumption** — ask
  what the real one refuses and assert that against the data.
- **Doc byte budgets are a test** (data-layer): progress 160 KB, handbook 220 KB, state 160 KB,
  chat 220 KB. **The handbook is at ~219 KB — collapse before adding.** Never raise a number.
- **A research wave shares ONE web-search budget (200) across the whole session, and it runs out**
  (2026-09-21: six agents, four of them starved mid-job). Order the groups by what matters most, and
  expect the last ones to fall back to fetching known sites directly. **YouTube blocked caption
  downloads for hours** that same session, which is why Togi, Alex Eubank, Noel Deyzel, Whitney
  Simmons and Krissy Cela are still unsourced (Open work 34) — their numbers are only spoken aloud.
  **A weekly usage limit killed one agent outright**; its people simply kept their old data.
  **2026-09-22: five parallel transcript-pullers got this IP blocked in ~50 minutes** — run ONE
  paced agent. `js/public-figures.js` regenerates byte-exactly with
  `JSON.stringify(arr,null,2).replace(/^(\s*)"(\w+)":/gm,'$1$2:')` — verify the baseline matches first.
- **Sub-agent rules:** disjoint named file sets (nobody near `css/app.css` or `tests/` unless it's
  theirs; one agent owns `tests/`); agents never commit or run tree-changing git; name the session
  date and a scratch path of their own in every brief; "proposed tests" ≠ run tests; after any agent
  dies, diff its header against its body (a half-written agent leaves a header that lies); read every
  report's "what I decided NOT to do".
- **When a function's OUTPUT shape changes, grep every caller of that function** — not its sibling.
  (2026-09-27: changing `normalizeReps` broke the runner through `expandRepSpec`.)
- **A test that pins the tokens does not pin the motion** — the a11y duration check reads the three
  `--t*` tokens, not hard-coded `@keyframes` (Rule 7's 250 ms).
- **GitHub Pages publishes everything tracked** → `.gitignore` refuses `*.tmp` and root `.png`; Hevy
  screenshots never go in the repo (social-plan §12.12).

## Decisions
- **Locked decisions D1–D33 live in `docs/handbook.md` §6** and design Rules 1–9 in §5. Recent,
  not yet D-numbered:
- 2026-10-17 · Tim (question box, all "Recommended"): KEEP the rep guess on the max's own curve
  (supersedes 09-13 "Nuzzo with a band" for the middle number); Months tap SLIDES to this month;
  FIX the ~51px runner row jump on finishing a set; delete-account ALSO deletes the person's comments
  on friends' workouts. Last two BUILT 2026-10-17 (Status "Tim's two answers"). Tim added:
  *"stop asking me questions if you already have recommended answers."*
- 2026-09-27 · overhaul decisions (Look 3 glass/Barlow/grain, two-device list merge via
  arrayUnion/arrayRemove, word cap test, import skips logged days, 7-day break rule, warm-ups snap to
  plates, `.set-del` stays 21px on purpose) are in `docs/overhaul-plan.md` and chat.md's last entry.
- 2026-09-27 · Auto-guide bar view and notification links: see `docs/archive/progress-2026-10-17b.md`.
- 2026-09-27 · your workouts and a friend's feed share one card (`js/workout-card.js`); `alwaysOpen`
  is the only difference.
- 2026-09-27 · adding a preset still does NOT make it current; the screen says so instead.
- 2026-09-27 · rep prescriptions are STORED as `{lo, hi}` per set; read in any of three shapes.
- 2026-09-27 · swap keeps only `locked || touched` sets; Open work 15's save question untouched.
- 2026-09-27 · famous lifters are rated by `buildStrengthShare()` like anyone, each muscle as of its
  freshest lift (`figureStrength()`); meet singles are benchmarks, gym sets sessions.
- 2026-09-21 · famous lifters: PEAK window, strongest in absolute terms; tests never pin a real
  person's numbers (full lines in `docs/archive/progress-2026-10-17b.md`).

## NOT verified
_Tim's rule bans device warnings ("not verified on a phone"). This list is only for claims no screen
can check._
- **2026-12-31 fixes:** ran against the Firebase emulators in real browsers, never the live project or a real
  iPhone; "a connection that answers nothing" was a paused local proxy.
- **2026-12-29 3D figures:** speed, heat and memory on a real iPhone (only headless WebKit and Chromium).
- **2026-09-28 sign-in:** WHY the brother's user dropped is reasoned (likely Safari storage eviction
  mid-visit; plain Firebase Auth has no anonymous auto-cleanup). Google delete's re-auth popup after
  awaits on iOS (if blocked, nothing is deleted). Reset continue-URL (falls back to plain email on
  `continue-uri` errors). The 15 s start-up stall limit and the cache epoch are reasoned, not
  reproduced. Google in a plain Safari tab has never been tried (suggested to Tim).
- **2026-09-27 overhaul:** the blur itself (headless WebKit on Windows doesn't paint backdrop-filter;
  computed styles checked) · wake lock, share sheet, `persist()` on a real iPhone · the live cloud
  stranded-write merge · the first-save nudge in real anonymous cloud mode · a real Strong/Hevy export
  (fixtures from published headers; Strong 6 warm-up marker "W" assumed) · thousands-row imports
  against real Firestore/phone storage · `--chrome-b` tracking a footer that grows mid-set (jsdom
  wiring only) · (sw-update fixed b021f76; needs Chrome, not in the default suite) · list merge:
  browser SDK 10.12.2 vs the Node SDK the emulator test used, and the narrow race between read and
  arrayUnion (reasoned) · settings merge on reconnect runs outside inSettingsQueue (reasoned) ·
  wave 5: widths under 390px, the light Months calendar, Settings with the mini strip looks tight ·
  a stray anonymous Firestore user may exist from a headless run before `serviceWorkers:'block'`
  (harmless; never delete without Tim).
- **2026-09-26:** Autumn's cause (no gender / no weigh-in in her Body details) is REASONED — her data
  was never read. Hip thrust machine ratio 0.60 is reasoned (lever brands vary). Warm-up set COUNT
  rule is judgement, not from a paper. Plate drawing in kg only checked in a stepper panel.
- **2026-09-27 Tim chose "Every muscle"**: fallbacks blend beside direct work everywhere (6787ff2;
  the 2026-08-17 rule is reversed), then `sigmaFor()` fixed so a key-lift base is never trusted less
  than a converted one (Tim's synthetic glutes 278.3).
- **2026-09-27 later, live:** (a) Tim: *"I don't want it to be our job to fix anything"* → an assumed
  map IS published now with `assumed` + a reader line (reverses 2026-09-06); legacy docs show saved
  levels (b48c924). Autumn must open the new build once; building her map on the viewer's phone was
  NOT done (two rankings could disagree) — offered. (b) Machines by mechanics
  (`docs/machine-conversion-plan.md`, `js/machine-mechanics.js`): Tim chose split entries + a
  "Leverage" picker, 2.5× default, Smith bar added in conversion, old hip thrust sets re-read as lever.
  Names "Machine Hip Thrust (Plates at Hips)/(Weight Stack)", "Leverage", "Same as a bar" = his to
  check. Picker surviving a reload NOT verified (demo saves nothing). Pendulum squat, reverse hyper,
  Smith bench ratio still reasoned/left.
- **No predicted number has ever been checked against a real attempt** (Open work 19 — Tim's). Don't
  describe any estimate as accurate.
- **Review wave 2 (81fada0):** the checker's "N more" is only test-checked (demo has no checker
  lines); sheet slide checked by computed style only; reduced motion and light theme not shot.
- The 2026-09-27 race fixes (`writeGeneration` in `store.js`; `ensureSystems()` re-read) are reasoned,
  not asserted — the window is zero on `LocalBackend` and seconds on Firestore.
- **2026-10-17 data safety:** the 4 s queue on a real offline iPhone, the reads before the commit
  while offline, and races ACROSS tabs/devices (the queue is per tab) are reasoned · sign-out cache
  clear is a source check · republish after a wipe and `photos/*` listing never ran on real Firestore.
- **2026-10-17 motion audit:** that a 16px date box stops iOS's focus zoom (WebKit engine can't show
  it); the slow-network race on a real flaky connection (measured only with a delayed local server).
- Delete account ran on live Firestore 2026-09-23 (`tools/live-check.mjs` S4, 45/45); not run for an
  email/password re-auth or a Google-linked account. Two orphan ANONYMOUS auth users may remain.
- File import has never parsed a real export from any service.
- No preset has been version-bumped for real; the stamped update path has only run in tests.
- The live read pattern (Open work 26) was measured on 3–4 sessions, not a training history.
- Smooth fade (2026-09-23): measured only on the demo year + a synthetic layoff. Reasoned, untested
  on real data: after a break of more than 84 days the old number slides 2 %/week instead of dropping
  at the first lighter session (same as `estimateAt()`); no hysteresis, so level-boundary flapping is
  unmeasured under it.
- Motion pass 2 real-iPhone feel (springs at 120 Hz, edge swipe vs Safari's, pull-to-refresh, pinch,
  theme reveal) and Profile's ~330 ms first build at 4× throttle — list in `docs/motion2-plan.md`.
- "At least X" uses 2σ of `readingSigma()` (~98 % one-sided) — never checked against real attempts.

## Rejected / parked
- ~~Moving off GitHub Pages (Firebase Hosting / Cloudflare) so Google redirect works~~ · 2026-09-28 ·
  Tim: *"okay don't do it."* A new origin strands every guest's data, installs and links; the popup
  already works in the home-screen app. Only worth revisiting together with the rename.
- ~~Merging a guest's workouts into an EXISTING account on sign-in~~ · 2026-09-08 rule (create
  absorbs, sign-in never); 2026-09-28 fixed the warning instead.
- **Parked 2026-09-23 at Tim's word — DO NOT ASK ABOUT THESE AGAIN:** ~~famous-lifter retry (was Open
  work 34; Deyzel, Swoll, Cela, Cummings, Simmons unsourced; leads in docs/history.md 2026-09-22)~~
  *"leave the famous lifters comparison for now"* · ~~strength-accuracy backtest on his export (was
  30)~~ · ~~his friend's sign-in failure (was 0f)~~ — *"stop asking about accuracy check and friend's
  sign in problem."*
- **Pinned P1–P4** (don't offer): P1 activity PRs (crosses D27) · P2 Strava feed exclusion · ~~P3
  competitive review~~ ran 2026-09-26, set aside · P4 effort-size research (likely a written "no").
- **Parked at Tim's word:** 10 live Strava sync (needs Blaze + card) · 12 AirPods controls ("Wait") ·
  13 importing food ("Wait"; collides with D1/D26).
- ~~Features from other apps~~ · 2026-09-26 · "I want to build it myself"; MEV/MRV volume targets have
  no literature behind them; showing uncertainty on a strength number is the one position no
  competitor holds.
- ~~Owner-side twin of the friend session screen~~ · two screens describing one workout must agree forever.
- ~~Making a copied programme current on add~~ · 2026-09-27 · copying to look is not switching.
- ~~A bar-height / hand-height field~~ · 2026-09-06 · the diagnosis was wrong (research.md §15).
- ~~Fatigue Tier 3 load multiplier~~ · the only mechanism that makes a number bigger than observed.
- ~~A reps-in-reserve field~~ · D28; D33's assumption about a COACH's prescription is not it.
- ~~Rest-timer improvements~~ · declined by Tim; rest timer is off by default.
- ~~Reorganising the big files~~ · assessed, answer no (handbook §4 "Why the big files stay big").
- ~~Volume in pounds~~ · Tim chose a set count ("Replace Volume for # of sets").
- ~~Famous lifters with no published weight × reps~~ (Sam Sulek, David Laid, Noel Deyzel, Jeff Seid,
  Christian Guzman, Whitney Simmons, Stephanie Buttermore, Krissy Cela, Sydney Cummings) · 2026-09-27 ·
  never guess a real person's numbers. ~~Tia-Clair Toomey~~ · Olympic lifts rate no muscle here.
  ~~Equipped records~~ (Coan's gear totals, Coleman's 800 squat, Eddie Hall) · different lifts.

## Map
- `index.html`, `sw.js` (precache — a test fails if a `js/` file is missing from it), `firestore.rules`
  (must list every collection in `store.js` COLLECTIONS; deploy with the client).
- `js/store.js` · the only data layer (read cache, backends, ratings, `buildStrengthShare`).
- `js/firebase-backend.js` · Firestore adapter; `sessions`/`guestSessions` sharded, `workouts` one doc.
- `js/views-*.js` · screens; `js/views-session.js` is the runner, `views-social.js` the friends/compare.
- `js/muscle-evidence.js` · ratios, confidence, the blend (read before touching ranking).
- `js/set-reps.js` · rep prescriptions — stored `{lo, hi}` (§0.22). `js/set-targets.js` · % of max.
- `js/workout-card.js` · the shared feed/profile card. `js/public-figures.js` · 47 famous lifters,
  GENERATED from research — correct a number only against its cited source. Each person is one PEAK
  window (`peak`), each lift its own weigh-in (`bodyweightLb`) and a `note` saying why it is in;
  regenerate by merging per-group research JSON, never by hand-editing 213 entries.
- `tools/live-check.mjs` · the only thing that writes to the LIVE project (`--yes-write-to-live`, §0.16).
- `docs/handbook.md` · how to work · `docs/state.md` · what the app does · `docs/direction.md` · what
  Tim wants (overrules) · `docs/history.md` · dated log · `docs/archive/` · old progress snapshots ·
  `docs/chat-archive.md` · chat before 2026-09-15 · `docs/*-plan.md` · feature plans · `docs/research.md`.
- **Tests:** `node tests/<name>.test.mjs` for each no-Chrome suite (needs `npm i --no-save jsdom@30.1.1
  jsqr`); `rules` and `sync-merge` need the emulator + Temurin 21; `sw-update` needs Chrome.
  **Last run 2026-12-31 (e8b78cc): 113 of 113 suites, on the source AND on the published copy;
  `rules`, `sync-merge` and `sw-update` pass too (on GitHub's Linux).** `runner-fix-w4` fails on Linux only
  (a Windows path in it); `motion`'s "lets go of them at rest" flaked once under load. Check
  EXIT CODES too — a crashed suite prints no FAIL. All at once (PowerShell):
  `$global:tp=0;$global:tf=0; Get-ChildItem tests/*.test.mjs | ? { $_.Name -notin 'rules.test.mjs','sw-update.test.mjs','sync-merge.test.mjs' } | % { $o = node $_.FullName 2>&1 | Out-String; $p=([regex]::Matches($o,'(?m)^\s*PASS')).Count; $f=([regex]::Matches($o,'(?m)^\s*FAIL')).Count; $global:tp+=$p; $global:tf+=$f; if($f -or $LASTEXITCODE){ "$($_.Name): $f FAIL exit $LASTEXITCODE" } }; "TOTAL PASS $tp FAIL $tf"`
- **Live:** https://timothyhadfield.github.io/Fitness_Tracker/ · GitHub Pages from `main` (deploy =
  push, through `publish.yml`) · Firebase project `fitness-tracker-th` · run locally `python -m http.server 8765`
  (ES modules don't load over `file://`).
