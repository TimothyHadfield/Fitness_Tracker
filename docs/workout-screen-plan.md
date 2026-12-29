# Workout screen plan: one system instead of Auto-guide + Edit

_2026-12-29. **PHASES 0 AND 1 ARE BUILT AND LIVE (see BUILT at the end).** Phase 2 is not authorized: it waits for Tim to try phase 1 at the gym. Evidence: `workout-flow.md` and `walkthrough.md` in `C:/Users/timha/AppData/Local/Temp/claude/wt/_fitness-review/`._

## Tim's words
- 2026-12-29: "Workout details and flow and movement and whatnot are really important so we want to make that as perfect as possible (what is shown on the screen for an actual workout and how you interact with it. Everything should be really intuitive and easy to use. come up with some ideas. I don't really like our system of "auto guide" paired with the other thing. I think one system would be good but I'm not super sure."
- The manager then recommended: one exercise per screen, starting with a small version to try at the gym while Edit stays as a backup, and asking once before saving unfinished sets. Tim: "keep wroking on whatever you recommend."
- Earlier rules that still hold: no second display of the same numbers (08-28, 08-31) · ± hidden on a finished set until Edit (09-23) · untouched numbers can count, "they might intentionally not touch it if it was the same as last time" (09-23) · finishing a set must not make rows jump (10-17) · no rest-timer improvements (08-28) · everything he added to Auto-guide stays (Back, big bar, Swap, Skip, + Set, set list).

## The answer in one sentence
Turn Auto-guide into the one workout screen, by letting you tap any set, any person and any exercise from it, and retire the Edit list only once Tim no longer reaches for it.

## Phase 0: bugs that exist in either design
Reproduce each before fixing; the reports are other agents' findings. VS = js/views-session.js. Line numbers are origin/main 087ba05.
1. A set skipped in Auto-guide looks normal in the list but won't be saved, and its Finished button is hidden. Show it as skipped; Finished brings it back. Finished must not hand over to a skipped set (VS:2936, session-draft.js:429).
2. The typo warning comes one set late: 1850 was saved and copied to later sets. The first Finish holds and shows the existing warning on that set; the second Finish saves it, and only then does the weight carry. Today the carry runs before the check (guide-mode.js:379). Never block a real number. Test with the max estimate not loaded yet.
3. Swapping after 2 of 4 sets adds 4 more. The new exercise gets the sets that remain, at least 1, counted per person. In a superset, only if a test shows its rounds stay in order; otherwise solo lifts only.
4. Removing another exercise can move you off the current one.
5. "Sets recorded" shows on untouched exercises and in the remove, discard and "still open" messages. The wording uses done of planned ("1 of 3 done"). **Whether to warn is separate: use `workedSets()` (finished or typed) across everyone affected.** Remove checks only the active person today (VS:4089) but deletes for everyone (VS:4066), and a zero count clears the draft unasked (VS:577, live-session.js:138). Nobody's worked sets may ever go without a question.
6. The progress bar is green for exercises passed, not done. Green only when its sets are finished.
7. The saved summary drops "/side".
8. Skip and Swap get the same Undo toast that deleting a set has. Swap's Undo refuses once the new lift has work, restores everyone and repaints the guide. Remove already asks first.
9. Auto-guide gives turns to someone sitting out (guide-steps.js:51). Leave them out.
10. List-only, and wasted if the list goes, so only if each is a few lines: a superset reopens the same exercise; guide-ticked warm-ups show no tick; the rest timer starts when a number changes instead of on Finished.

Cut: the sticky title "without a background". It has a glass blur (css/app.css:8596) that the test browser doesn't paint. Check on a real iPhone.

## Phase 1: the trial
**A. On the Auto-guide screen**
1. The set list becomes real buttons, 44 px targets, warm-ups included. Tap one to open it. The button of the set you are on shows no numbers, since they are the big ones below.
2. **The big button always moves you on.** A finished set opens with its numbers and no ±, and a small Edit beside them brings the ± back. The Back button lands the same way. Skip is disabled on a finished set. Editing in the guide keeps the set marked done.
3. Editing a finished set never carries its weight to other sets (guide-steps.js:489).
4. Moving on from an old set returns to the set you were on.
5. People pills stay on screen when a workout has more than one person; training alone adds no pill row. After a tap on a pill, the lift shown, the ± and Finish must all belong to that person (guide-mode.js:285, 317). Test: tap the pill, +, Finish; only that person's draft changes.
6. An "Exercises" button opens the sheet that already exists. The guide gets an explicit "open this exercise" path, since `refresh()` leaves finished exercises and a superset's second lift lands on its first (VS:4467). Clear the Back history after a reorder or remove.
7. Finishing a tapped set 1 marks the unticked warm-ups as skipped; today passed warm-ups are saved as done (VS:4649).
8. The ± controls and the big button stay in one place for every kind of lift: reserve the picture's area.
9. Today's button words stay for the trial.
10. No page scroll at 393x659 and 375x667 with three warm-ups, five sets, two people, a two-line name, a plan line and a coach's note. If the sets need more room, they scroll sideways in their own row.

The Edit view stays, and so does the remembered last view.

**B. Unfinished sets, asked once when finishing**
- N = the sets Save would store that aren't finished. Blank and app-guessed sets can't be saved (session-draft.js:389), so they never count.
- When: at least one working set in the workout was finished, by anyone not sitting out, and N is above 0.
- One sheet: "9 sets not finished", N per person when there is more than one, and how many have typed numbers. Two equal buttons, "Leave out" and "Count them". Closing it goes back to the workout.
- **Always counted, never "left out":** a finished set reopened with Edit in the list (Edit deletes `done` today, VS:2915), and a set with any drop row (`done` waits for the last drop, guide-steps.js:425).
- With two or more people, each person gets their own choice in the same sheet, so someone who never taps Finished can't lose a whole session to one tap.
- Nothing finished by anyone: exactly as today, including the "not opened, saved as last time" line.
- The answer is stored on the draft. `savedPeople()` returns copies with the sets already filtered, and Save (`cleanedEntriesOf`, VS:4614) and every count use them. The draft itself keeps everything until the save succeeds. Returning to the workout clears the answer.
- Drafts from an earlier day skip `openSaveScreen` (VS:5873) and preset `leaveOutUnopened` (session-draft.js:290): ask on that path too, let the answer override the preset, and show "x of y done" until it is answered. Update tests/audit-1201 to match.
- Saved workouts are never changed afterwards.

## Phase 2, not authorized yet
Exercise strip along the top, ⋯ menu for rare actions, laptop layout with sets beside the big set, then remove the Edit list. Decide after two or three real workouts: every time Tim opens Edit, something is missing.

## Options considered
| Option | Cost | How it fails |
|---|---|---|
| **One exercise per screen (chosen)** | medium to large in full, small to medium for the trial | top of the screen may feel busy |
| One list with a smart button | medium | loses the big bar; controls move down each set |
| Auto-guide with a pull-up list | small to medium | still feels like two places |

Prior art: Liftosaur, Alpha Progression and MacroFactor use one exercise per screen; Jefit users complained about being caught in a second mode (links in workout-flow.md). Reuse: nothing to bring in; `js/guide-steps.js` already works out the order for warm-ups, drops, supersets and several people.

## Known traps
- `refresh()` in guide-mode.js goes to the first unfinished step (629-638), so opening a tapped step needs its own path; a tap on set 1 must also skip the "warm-ups first" rule in `apply()` (240-243).
- `renderAll()` doesn't repaint the guide; changes from the sheet or the pills must.
- The 3D figures open from the exercise name in this same screen: opening and closing one must leave the tapped set as it was.

## Ship and check
- Order: phase 0 (one or more pushes), then B, then A. Each stands alone.
- Every fix gets a test seen failing first. Full plain suite and browser suites with 0 failures before each push.
- Tim's case as a test: finish 7 of 16 sets, choose "Leave out", and 7 are saved; "Count them" saves 16; nothing marked saves as today. The same for two people, a reopened set, a half-finished drop set, a superset, and a draft from an earlier day.
- "No page scroll" must be tested by content, not by the page: `.guide-scroll` doesn't overflow and the note shows at least one full line.
- WebKit screenshots in demo mode at 393x659, 375x667 and laptop: warm-up, working set, finished set opened, superset, two people, no-barbell lift, the unfinished sheet, dark and light.
- Tap counts: 1 tap to log a set in both views; fixing set 1 from set 4 goes from about 7 taps to 4.

_Reviewed 2026-12-29 by plan-reviewer: 7 blockers and 9 should-fixes, all folded in above._

## Choices to flag to Tim
"Leave out / Count them" wording, the Exercises button's place, and the look of the set buttons.

## BUILT, 2026-12-29
Phase 0 in 75f47d6, B in f97ed22, A in the commit after ("Auto-guide: tap any set…"). Tests: `tests/workout-1229.test.mjs` (groups 1-10, note, B, A), each group seen failing on the code before it.
- **Taps, measured in WebKit:** fixing set 1 from set 4 is 4 taps (set, Edit, +, big button) and lands back on set 4; logging a set is 1.
- **Layout, measured at 393x659 and 375x667 with the plan's worst case:** the ± and the big button are at the same height for a warm-up, a working set, a finished set, a superset, a lift with no bar, with and without pills. "Last time" and a line of the coach's note always show. The set row scrolls sideways past five or six sets.
- **How:** `openStep()` opens what was tapped and keeps the set you left in `ahead`; `locked()` decides "numbers only"; `sync()` runs at the end of the runner's `renderAll()`; the steppers hang from the bottom of the body. Set buttons are updated in place, because new text under a finger loses the tap (WebKit).
- **Choices the plan left open:** "Last time" now comes before the coach's note · set buttons drop "lbs" · Skip is greyed on a finished set, not hidden · the assisted-lift line sits above the ± · a pill opens that person's first unfinished set, or their last one if all are done · an unfinished lift opened from Exercises carries on from there, a finished one returns you · the superset swap keeps the full plan · a set with any drop row counts even with "Leave out" · the last answer in the question goes straight on.
- **Not checked:** a real iPhone.
