// Calendar, day detail, graphs, settings.

import {
  store, auth, social, seriesForExercise, chartableExercises, activityByDate, todayISO,
  normalizedSeries, defaultTargetReps, bodyWeightSeries, SOURCE_LABEL, currentBests,
  CLOUD_WARN_AT, weeklyVolumeByMuscle, weightRepObservations, muscleStrength,
} from './store.js';
import {
  hypertrophyTier, strengthTier, INDIRECT_NOTE_WEEKLY, SESSION_CEILING,
  VOLUME_SHADES, volumeShade,
} from './volume-map.js';
import { bodySvg, setSelected, MAPPED_MUSCLES, bodyAspect } from './body-map.js';
import { FIELD_META, LOAD_LABEL } from './exercises.js';
import {
  clampReps, repConfidence, normalizeBlockedReason, MIN_TARGET_REPS, MAX_TARGET_REPS,
  MAX_EVIDENCE_REPS,
} from './e1rm.js';
/* 🔄 ~~`e1rm` is imported above~~ IT IS NOT, SINCE 2026-09-13 (plan §2.1, §2.2, §2.8).
 * This screen used to call the curve on the raw contents of the weight box, which meant
 * three wrong answers at once: an assisted pull-up scored the HELP (more help, bigger
 * "~max"), a dumbbell set was scored per hand and printed as though it were the total,
 * and a 25-rep burnout set was scored at all — 135 × 25 printed "~258 max" over a real
 * 205 × 5 on the same day. `setE1rm()` is the one place a logged set becomes a maximum
 * and it settles all three; `shownMax()` is the number a screen prints beside it. */
import { setE1rm, shownMax } from './set-e1rm.js';
import {
  setChildren, el, iconBtn, toast, screenShell, emptyState, confirmSheet, openSheet, miniStepper, chevron,
  fmtSet, fmtField, fmtDateLong, fmtDateShort, trimNum, fmtTime, loadBadge, exerciseLabel,
  refreshRoute, helpDot, wireSegmented, arrivedByLink,
} from './ui.js';
import { muscleGroupsPane } from './views-muscles.js';
// Namespace, so a missing export is `undefined` and guarded rather than a load error.
import * as muscleViews from './views-muscles.js';
import * as plates from './plates.js';
import { normalizeCompare, matchesPreset } from './strength-standards.js';
import { ageStrengthSeries, appGradingCurve, AGE_SOURCE, NOT_COVERED } from './research-data.js';
import {
  TOPICS, CONFIDENCE, CONFIDENCE_ORDER, SECTIONS, SECTION_ORDER, topicSources,
} from './research-topics.js';
import { ageCoefficient } from './strength-standards.js';
import { minisOf, groupLabel, miniLabel, recordedFields } from './set-types.js';
import { yearsToShow, buildYear, daysLabel, publishedDaysLabel, DOW_LABELS } from './year-grid.js';
import * as units from './units.js';
import { photoBox } from './photo.js';
import { warmupChips } from './workout-card.js';
import { spring, springTransform, velocityTracker, rubberBand } from './spring.js';
import { arrivePane, motionAllowed } from './motion.js';

const go = (hash) => { location.hash = hash; };

// Which way the calendar is being read. Module-level so it survives leaving the
// screen and coming back — somebody who prefers the year view should not have
// to re-pick it after every trip to a day.
//
// 🔄 YEARS SINCE 2026-09-12, ~~Months~~. Tim: *"it automatically shows almost a
// full year before the user's first recording, so they have to scroll down in
// order to see anything … make the year display the default for the calendar
// in all scenarios."* Months was the default because it was the original view;
// what that cost is above — on the one door whose scroller cannot be landed
// (Profile, where the calendar sits under the avatar and the stats), Months
// opened on the earliest month drawn and a reader scrolled through a year of
// empty grids to reach today. Years fits the whole history on one screen and
// has no such arrival problem, and Months is one tap away — and that tap now
// lands on the current month wherever the calendar is (see `paint`).
let calMode = 'years'; // 'months' | 'years'

/* 🚨 ONE CONTROL, TWO MEMORIES — 2026-09-10, when a friend's calendar got the
 * Months/Years switch (Tim: *"you can see their calendar, but can't select
 * between months and years. Make it so you can."*).
 *
 * This is the same guard `graphMode` has, for the same reason. Browsing
 * somebody else may not silently change what MY calendar opens on.
 *
 * 🔄 ~~and the default matters more here than it does for a tab, because the
 * two views make different claims. Months shows the range it holds and nothing
 * beyond it. Years draws a whole calendar year and leaves everything outside
 * their sixty published sessions blank — true, captioned, and still the view
 * that most needs the reader to have chosen it. So a friend's page opens on
 * Months and Years is one tap away, rather than inheriting a preference formed
 * on a screen showing a whole history.~~
 *
 * YEARS SINCE 2026-09-12, on Tim's instruction — *"make the year display the
 * default for the calendar in all scenarios (including viewing a friend's
 * calendar)"*. The hazard the struck reasoning names is real and is still
 * answered, just not by the default: `CAVEAT_YEARS` sits in the open under the
 * switch and says that the blanks are not rest and that the count is of
 * published days. A caveat that is on the screen in the view that needs it is
 * the honesty; opening one tap away from that view was only ever a hedge.
 *
 * ⚠️ IT IS STILL MODULE STATE, not per-render: somebody comparing two friends'
 * years should not re-pick it on every page. It is simply not the same variable
 * as mine. */
let friendCalMode = 'years';

/* 🆕 A DOOR THAT OPENS MY CALENDAR ON A CHOSEN MODE — overhaul wave 2 (the
 * Profile "This week" row opens it on Months). Mine only: a friend's memory is
 * never moved from outside. Anything but 'months' | 'years' is ignored, so a
 * bad caller cannot leave the switch showing neither. */
export function setCalMode(mode) {
  if (mode === 'months' || mode === 'years') calMode = mode;
  return calMode;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

// Whole days between two ISO dates. Noon avoids a DST shift turning a clean
// multiple of 24h into 23 and rounding a day away.
const dayGap = (a, b) =>
  Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);

/* ================================================================== *
 * Calendar
 * ================================================================== */

/**
 * Months run as one continuous vertical scroll rather than paging with arrows.
 *
 * 🔄 ~~The range covers at least the last 12 months, extended back to the
 * earliest thing recorded~~ IT IS THE FIRST RECORDING'S MONTH THROUGH THE
 * LAST'S — 2026-09-16. Tim: *"with the months note, don't show any months that
 * were before or after the first and last recording. Right now it shows 10
 * months of emptyness before the user's first recording."*
 *
 * 🚨 THE COLLAPSE MADE THE COST VISIBLE RATHER THAN CREATING IT. Twelve months
 * of blank grids was ~350px of nothing each; collapsed, the same ten months are
 * ten one-line rows — cheaper, and now unmistakably a list of nothings. Somebody
 * who started training in July met ten rows saying "No recordings" before
 * anything they had done. A month before the first recording is not a gap in a
 * training history; there was no history yet to have a gap in — the argument
 * `monthsChart` has been making about its own leading columns since the morning.
 *
 * ⚠️ INTERIOR EMPTY MONTHS STAY, and that is the whole distinction. A month
 * between two months that hold something is a real silence in a real history,
 * and it is exactly what the one-line collapse was built for. Only the ends move.
 *
 * 🚨 IT IS BUILT FROM THE COUNTS, NOT FROM THE ACTIVITY KEYS, so there is ONE
 * range and one predicate for the whole view. `activeDaysByMonth` decides what a
 * recording is (a session or a benchmark — the grid's own test); the list, the
 * collapse and the bar chart above them all read this same map. Built from
 * `activity.keys()` instead, a date whose record holds neither would open the
 * range on a month that then drew itself as "No recordings" — the first month of
 * the calendar being an empty one, which is the reported fault back again.
 *
 * ⚠️ AND IT NO LONGER READS THE CLOCK. The old range ended at `new Date()`; the
 * ends are now facts about the data, so the only clock in this screen is the
 * `today` the caller passes — one source of "now" per render rather than two
 * that can disagree across midnight.
 *
 * @param {Map} counts  'YYYY-MM' → active days, from `activeDaysByMonth`.
 * @returns {Array} `{year, month}` first-to-last, or EMPTY when nothing is
 *   recorded at all. See `paint` for what an empty range draws.
 */
function monthRange(counts) {
  const keys = [...counts.keys()].sort();
  if (!keys.length) return [];
  // 'YYYY-MM' sorts lexically in date order, which is why the key is padded.
  const idx = (key) => {
    const [y, m] = key.split('-').map(Number);
    return y * 12 + (m - 1);
  };
  const out = [];
  for (let i = idx(keys[0]); i <= idx(keys[keys.length - 1]); i++) {
    out.push({ year: Math.floor(i / 12), month: i % 12 });
  }
  return out;
}

// The 'YYYY-MM' key a month object answers to. One place, because three things
// read this map and a key built twice is a key built two ways eventually.
const monthKey = ({ year, month }) => `${year}-${String(month + 1).padStart(2, '0')}`;

/**
 * 🆕 HOW MANY DAYS OF EACH MONTH CARRY ANYTHING — 2026-09-16, and it feeds both
 * halves of Tim's ask: *"if a month has no recordings in it, just say the month
 * and say no recordings"* and *"show a bar chart … the number of days workouts
 * recorded in that month"*.
 *
 * 🚨 THE PREDICATE IS THE GRID'S OWN, DELIBERATELY. A cell fills when the day
 * holds a session or a benchmark (`monthBlock`), and `yearsPane`'s `active()`
 * lights a square on exactly the same test — activities are logged as sessions,
 * so they are already inside the first half of it. If "no recordings" meant
 * anything narrower, a month would collapse to one line while the Years grid
 * beside it showed lit squares for the same days, and only one of the two could
 * be right. Nothing here decides afresh what counts as a trained day; it counts
 * what the calendar already draws.
 *
 * ⚠️ ONE ENTRY PER DAY, so counting entries counts DAYS and not sessions — the
 * same rule `daysLabel` states over the year grid, for the same reason: two
 * workouts on a Tuesday are one square there and must be one unit of bar here,
 * or the chart's y-axis stops describing the picture beside it. `activityByDate`
 * keys its map by date, which is what makes that true by construction.
 */
function activeDaysByMonth(activity) {
  const out = new Map();
  for (const [isoDate, rec] of activity) {
    if (!rec || !(rec.sessions.length || rec.benchmarks.length)) continue;
    const key = String(isoDate).slice(0, 7);
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}

/**
 * @param {Function|false} [onDay]  ⚠️ WHERE A DAY GOES, and it is a parameter
 *   since 2026-09-05 because `#/day/<iso>` is MY day. On a friend's calendar
 *   that link would open my own training for the date I tapped on theirs — the
 *   same day, the wrong person, and it would look like it had worked.
 *
 *   🚨 `false` MAKES THE CELLS INERT RATHER THAN NO-OP BUTTONS. A friend's
 *   calendar has nowhere to go: there is no screen for one of their days. A
 *   button that does nothing is worse than no button — it takes focus, it is
 *   announced as a control, and it teaches a keyboard or screen-reader user to
 *   press something that will never answer.
 */
/* 🚨 A PUBLISHED SESSION CALLS IT `name`; MINE CALLS IT `workoutName` — found
 * 2026-09-10, while putting the Years switch on a friend's calendar.
 *
 * `projectSession()` in js/social.js writes `name: session.workoutName || 'Workout'`,
 * so a friend's document has no `workoutName` on it at all. Everything below
 * read `s.workoutName` — which meant **every cell of a friend's calendar said
 * "Workout"**, whatever their workout was called, and worse, the cell's
 * accessible name was built without the fallback and read literally
 * *"February 10: undefined"*. Shipped since the friend calendar did, and
 * invisible to every test because no fixture used the published shape.
 *
 * ⚠️ THE TWO KEYS CANNOT COLLIDE, which is what makes one line safe here rather
 * than a guess. A local session is written with `workoutName` and never a
 * `name` (store.js, views-session.js, views-edit-session.js, import-file.js,
 * demo.js); a published one is written with `name` and never a `workoutName`.
 * So this reads whichever key the document in hand actually has, and falls back
 * to the same word the publisher does. */
const sessionName = (s) => (s && (s.workoutName || s.name)) || 'Workout';

/**
 * @param {number} [activeDays]  how many days of this month hold anything, from
 *   `activeDaysByMonth`. Zero collapses the month to one line — see below.
 */
function monthBlock(year, month, activity, today, onDay = null, activeDays = null) {
  // 🆕 MONDAY FIRST — review 2026-09-24, so Months and Years (js/year-grid.js) start
  // their weeks on the same day. getDay() is Sunday = 0; this makes Monday 0.
  const first = (new Date(year, month, 1).getDay() + 6) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const isCurrent = today.startsWith(`${year}-${String(month + 1).padStart(2, '0')}`);

  /* 🆕 A MONTH WITH NOTHING IN IT IS ONE LINE — 2026-09-16. Tim: *"when you go
   * in the months display, if a month has no recordings in it, just say the
   * month and say no recordings, don't show an entire month of empty boxes."*
   *
   * 🚨 THIS IS THE 2026-09-12 COMPLAINT FROM THE OTHER SIDE, and reading it that
   * way is what makes the two fixes agree instead of fight. Then: *"it
   * automatically shows almost a full year before the user's first recording, so
   * they have to scroll down in order to see anything."* That was answered by
   * moving the ARRIVAL — Years became the default on every door and a tap on
   * Months lands on the current month — which is why the empty grids stopped
   * being the first thing anybody met. It never made them cost less to scroll
   * past, and thirty-one blank 66px boxes is about 350px of nothing per month.
   * Landing fixed where you start; this fixes what is between you and the rest.
   *
   * ⚠️ WHAT IT KEEPS IS AS LOAD-BEARING AS WHAT IT DROPS. The section is still a
   * `.cal-month`, still carries `data-current-month` when it is this month, and
   * is still the last block when it is: `landOnCurrentMonth` finds its target by
   * that attribute and pads `lastElementChild`, so a collapsed current month —
   * an ordinary state on the 1st of a month — must stay findable and paddable or
   * a tap on Months would stop landing on exactly the day it matters most.
   *
   * 🛑 AND THE MONTH IS NOT SKIPPED. A month that is not drawn at all reads as a
   * month that does not exist; a named month saying "No recordings" is a
   * measurement. That is the same distinction the bar chart's zero columns make
   * (see `monthsChart`) — one is a list item, the other is a reading. */
  if (activeDays === 0) {
    return el('section', {
      class: 'cal-month is-empty' + (isCurrent ? ' is-current' : ''),
      dataset: isCurrent ? { currentMonth: 'true' } : {},
    },
      el('div', { class: 'cal-month-head' },
        el('h2', { class: 'cal-title', text: `${MONTHS[month]} ${year}` }),
        // Plain text rather than an `emptyState`: that block is a headline, a
        // paragraph and usually a button, and thirteen of them stacked down a
        // scroller would cost more height than the grids they replaced.
        el('span', { class: 'cal-none', text: 'No recordings' }),
      ),
    );
  }

  const cells = [
    ...Array.from({ length: first }, () => el('div', { class: 'cal-cell blank' })),
    ...Array.from({ length: days }, (_, i) => {
      const day = i + 1;
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const rec = activity.get(iso);

      const cls = ['cal-cell'];
      if (iso === today) cls.push('today');
      if (rec && rec.sessions.length) cls.push('has-workout');
      else if (rec && rec.benchmarks.length) cls.push('has-benchmark-only');

      // ⚠️ THE INNER SPAN IS NOT DECORATION. `.cal-tag` is a flex box that
      // centres its content so the name sits in the middle of the space it
      // fills; the line clamp that keeps a long name to two lines needs its own
      // block to apply to, and putting both on one element makes them fight.
      const tag = (cls, text) =>
        el('span', { class: 'cal-tag ' + cls, title: text }, el('span', { text }));

      const tags = [];
      if (rec) {
        const shown = rec.sessions.slice(0, 2);
        for (const s of shown) tags.push(tag('w', sessionName(s)));
        if (rec.sessions.length > shown.length) {
          tags.push(el('span', { class: 'cal-tag more', text: `+${rec.sessions.length - shown.length}` }));
        }
        if (rec.benchmarks.length) tags.push(tag('b', 'Benchmark'));
      }

      const label = rec
        ? `${MONTHS[month]} ${day}: ${rec.sessions.map(sessionName).join(', ')}${rec.benchmarks.length ? (rec.sessions.length ? ', ' : '') + 'benchmark' : ''}`
        : `${MONTHS[month]} ${day}, nothing recorded`;

      // Inert where there is nowhere to go — see the note on `onDay`.
      return el(onDay === false ? 'div' : 'button', {
        class: cls.join(' '),
        'aria-label': label,
        ...(onDay === false
          ? { role: 'img' }
          : { onClick: () => (onDay ? onDay(iso) : go('#/day/' + iso)) }),
      },
        el('span', { class: 'cal-day', text: String(day) }),
        el('span', { class: 'cal-tags' }, tags),
      );
    }),
  ];

  return el('section', {
    class: 'cal-month' + (isCurrent ? ' is-current' : ''),
    dataset: isCurrent ? { currentMonth: 'true' } : {},
  },
    el('div', { class: 'cal-month-head' },
      el('h2', { class: 'cal-title', text: `${MONTHS[month]} ${year}` }),
      el('div', { class: 'cal-dows' },
        ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => el('div', { class: 'cal-dow', text: d }))),
    ),
    el('div', { class: 'cal-grid' }, cells),
  );
}

/* ------------------------------------------------------------------ *
 * The month bar chart — 2026-09-16
 *
 * Tim: *"if the user has more than 5 months of recordings in it, show a bar
 * chart that has the months as the x axis and the number of days workouts
 * recorded in that month as the y axis."*
 *
 * 🚨 MONTHS ONLY, AND THAT IS A DECISION RATHER THAN A PLACE IT HAPPENED TO
 * LAND. Years already shows the whole history at a glance — one square a day,
 * every year on one screen — so a second summary over it would be two pictures
 * of the same claim, and the reader would have to work out which one to believe.
 * The Months view is the one that cannot see a shape: it is a list you scroll,
 * and after this change a run of quiet months is a run of one-line rows. The
 * chart is what gives that list a shape again.
 *
 * 🚨 ON A FRIEND'S CALENDAR THE Y-AXIS SAYS **PUBLISHED**, NOT TRAINED, and this
 * is the third place in this file that rule is applied rather than the first —
 * `publishedDaysLabel` over their year grid and "N days published" beside each
 * year are the same sentence. Their document holds their most recent sixty
 * sessions, so a bar of 12 is twelve days they SHARED and is bounded by sixty
 * however much they trained: a count of publishing printed under the name of
 * training (docs/state.md's Calendar row, direction.md §3.1). ⚠️ It is renamed
 * rather than withheld, for the reason `year-grid.js` gives at length — the
 * picture is one `role="img"` with one label, so blanking the figure leaves a
 * screen-reader user nothing at all.
 *
 * 🛑 NO VERDICT AND NO TREND LINE (Rule 6). There is no line of best fit, no
 * "your best month", no arrow and no colour that means good: a bar is taller or
 * it is shorter, and what that is worth is not something this app knows. The one
 * superlative on screen is the y-axis maximum, which is a scale and not a
 * compliment.
 *
 * ⚠️ AN INTERIOR EMPTY MONTH GETS A ZERO COLUMN, WHICH IS THE EXACT OPPOSITE OF
 * WHAT THE LIST DOES ABOVE, AND BOTH ARE RIGHT. A collapsed row is a list item —
 * it says "nothing here" and costs a line. A column is a MEASUREMENT: the x-axis
 * is time, evenly spaced, so dropping February would put January next to March
 * and draw a continuous eight months over a history that stopped for one. A gap
 * has to read as a gap, and on this picture that means an empty column standing
 * in its own place with its own label.
 *
 * ⚠️ THE ZERO COLUMN DRAWS NO STUB, and that was measured rather than felt. A
 * 2px mark at the baseline would have to be a colour: `--rule` sits at 1.29:1 on
 * `--ground` and cannot be seen at all, and anything visible enough to see reads
 * as a small quantity rather than as none. So a zero month is an empty column
 * over the baseline hairline that runs the full width of the plot, with its
 * month label under it like every other — present, placed, and unmistakably
 * nothing. The exact figure is in the picture's reading either way.
 *
 * 🔄 ~~LEADING EMPTY MONTHS ARE TRIMMED HERE; TRAILING ONES ARE NOT~~ — SINCE
 * 2026-09-16 BOTH ENDS ARE TRIMMED AND `monthRange` DOES IT, for the list and
 * the chart at once. The reason is unchanged and was first written down here:
 * `monthRange` used to reach back at least twelve months, so somebody who
 * started in June opened on nine zero columns before their first recording —
 * precisely the "a year of nothing before you get to anything" Tim reported on
 * 2026-09-12, redrawn as a chart. Months before the first thing recorded are not
 * a gap in training; there was no history yet.
 *
 * 🛑 WHAT DID NOT SURVIVE IS THE EXCEPTION FOR THE CURRENT MONTH — *"'this month
 * so far' is a reading somebody came for"*. That held while the range ran to
 * today whatever happened; Tim's 2026-09-16 ask is that it runs to the last
 * recording, so a current month with nothing in it is on neither picture. Making
 * this one keep a trailing zero column would put a bar over a month the list
 * below it does not draw, which is worse than the reading it saves.
 *
 * ⚠️ 36 BARS AT 360px: THE PLOT SCROLLS SIDEWAYS INSIDE ITS OWN BOX AND OPENS AT
 * THE RIGHT-HAND END. Rule 1 forbids the window scrolling, not a wide picture
 * scrolling inside its container, and the alternative — squeezing 36 months into
 * ~300px — gives an 8px column and no room for a month label, which is a chart
 * that has stopped being readable in order to avoid a gesture. The slot is fixed
 * at 22px + 3px so **twelve months fit without scrolling at 360px** and anything
 * longer scrolls; it opens scrolled to the most recent month for the same reason
 * the list below it lands on the current one. The y-axis sits OUTSIDE the
 * scroller so the scale cannot be scrolled away from the bars it measures.
 *
 * ⚠️ COLOUR IS `--accent`, THE COLOUR A TRAINED DAY IS ALREADY PAINTED IN
 * (`.yr-cell.on`, `.cal-tag.w`), so the chart is not introducing a fifth meaning
 * for a fourth colour. Validated with the `dataviz` skill's validator rather
 * than by eye, per handbook §Colour: one series, so the categorical CVD checks
 * are n/a; chroma floor passes; contrast against `--ground` is **7.74:1 dark**
 * and **4.52:1 light**, against the 3:1 WCAG 1.4.11 needs for a non-text mark.
 * ⚠️ The validator's *lightness band* check FAILS on the dark accent (L 0.731
 * against a 0.43–0.77 band) — and it fails identically on the teal and indigo
 * palettes' accents, because that check is about keeping several categorical
 * slots discriminable from each other and there is only one slot here. It is
 * recorded rather than silently passed over.
 *
 * ⚠️ NO NUMBER ON EVERY BAR. The skill's own anti-pattern list names it, and at
 * 36 columns it is thirty-six 9px numerals over 14px bars. The y-axis carries
 * the scale, and every exact figure is in the `aria-label` — which is also why
 * the label enumerates rather than summarising: on a chart the values ARE the
 * content, and a summary would be the one reading that cannot be checked.
 * ------------------------------------------------------------------ */

// "more than five months of recordings", Tim's own threshold. Months WITH
// something in them, not months drawn: six months of training spread over three
// years is six, and the chart it earns is 36 columns of which 30 are zero.
const CHART_MIN_MONTHS = 5;

/**
 * @param {Array}  months   the same `monthRange` the list below is built from.
 * @param {Map}    counts   'YYYY-MM' → active days, from `activeDaysByMonth`.
 * @param {boolean} friend  somebody else's calendar: the y-axis counts what
 *   they PUBLISHED. See the block above.
 * @returns {Node|null}  null when there is nothing to draw or too little to be
 *   worth drawing — the caller renders no chart at all rather than an empty one.
 */
function monthsChart(months, counts, friend) {
  const at = (m) => counts.get(monthKey(m)) || 0;

  /* 🔄 ~~`const first = months.findIndex((m) => at(m) > 0)` and a slice from
   * it~~ — THE TRIM MOVED INTO `monthRange` ON 2026-09-16 AND THIS DRAWS THE
   * RANGE IT IS GIVEN. The list underneath now stops at the first and last
   * recording too (Tim's ask), so a second trim here would be a second answer to
   * one question: the moment the two rules differed by a month, the chart's
   * left-hand column would name a month the list below it does not draw. One
   * range, computed once, passed to both.
   *
   * ⚠️ THE OLD REASONING IS NOT STRUCK, IT IS RELOCATED — leading empty months
   * are still not drawn, and still for the reason this function first argued
   * (there was no history yet to have a gap in). What changed is who trims.
   *
   * 🛑 AND THE OLD EXCEPTION IS GONE WITH IT: *"the CURRENT month stays even at
   * zero, because 'this month so far' is a reading somebody came for."* It was a
   * true statement about a range that always ran to today. The range runs to the
   * last recording now, so a current month with nothing in it is not drawn on
   * EITHER picture — and a chart that kept a trailing zero column the list below
   * it had no row for would be the same drift the paragraph above forbids. */
  const span = months;
  if (!span.length) return null;
  if (span.filter((m) => at(m) > 0).length <= CHART_MIN_MONTHS) return null;

  const max = Math.max(...span.map(at));
  const title = friend ? 'Days published each month' : 'Days trained each month';

  /* The picture's whole reading, month by month. The year is repeated only when
   * it changes, which is how the visible axis is labelled too — a screen reader
   * and a pair of eyes get the same chart or one of them is being told a
   * different story. */
  const reading = [];
  let saidYear = null;
  for (const m of span) {
    const name = MONTHS[m.month].slice(0, 3);
    reading.push(`${m.year === saidYear ? name : `${name} ${m.year}`}: ${at(m)}`);
    saidYear = m.year;
  }
  const a = span[0];
  const z = span[span.length - 1];
  const aria = `${title}, ${MONTHS[a.month]} ${a.year} to ${MONTHS[z.month]} ${z.year}. `
    + `${reading.join('; ')}.`;

  const bars = el('div', { class: 'mchart-bars' }, span.map((m) => {
    const v = at(m);
    return el('div', { class: 'mchart-slot' },
      el('div', {
        class: 'mchart-bar' + (v ? '' : ' is-zero'),
        // ⚠️ The height is inline because it is DATA, not style — the same
        // reason `yr-grid` writes its column count inline. A zero column is
        // given no height at all rather than `height:0%`, so the stylesheet
        // owns what "nothing" looks like in one place.
        ...(v ? { style: `height:${((v / max) * 100).toFixed(2)}%` } : {}),
      }));
  }));

  let shownYear = null;
  const labels = el('div', { class: 'mchart-labels' }, span.map((m) => {
    const newYear = m.year !== shownYear;
    shownYear = m.year;
    return el('div', { class: 'mchart-slot' },
      el('span', { class: 'mchart-x', text: MONTHS[m.month].slice(0, 3) }),
      // ⚠️ ALWAYS RENDERED, EVEN EMPTY. The two rows keep their columns in line
      // by having identical slots; a year label that exists on some slots and
      // not others would make those slots taller and tilt the month names
      // against the bars they belong to.
      el('span', { class: 'mchart-yr', text: newYear ? String(m.year) : '' }),
    );
  }));

  const scroller = el('div', { class: 'mchart-scroll' },
    /* 🚨 ONE `role="img"` WITH ONE LABEL, which is the shape `js/year-grid.js`
     * settled on and for its reason: the alternative is a focus stop per column
     * that announces a number with no scale beside it. The bars are not
     * separately focusable and carry no names of their own. */
    el('div', { class: 'mchart-plot', role: 'img', 'aria-label': aria }, bars, labels));

  // ⚠️ Deferred, because the node is not in the document yet and `scrollWidth`
  // of a detached element is 0. jsdom lays nothing out, so this is a no-op
  // there and the arrival is the browser's to show — the same split
  // `landOnCurrentMonth` documents at length.
  setTimeout(() => { scroller.scrollLeft = scroller.scrollWidth; }, 0);

  return el('section', { class: 'mchart' },
    el('div', { class: 'section-label', text: title }),
    el('div', { class: 'mchart-body' },
      // Two ticks, not a ladder: the top of the scale and the floor. A month
      // count runs 0–31 and the bars are read against each other, so extra
      // gridlines would be chrome bought with height this screen does not have.
      el('div', { class: 'mchart-y' },
        el('span', { class: 'mchart-tick mono', text: String(max) }),
        el('span', { class: 'mchart-tick mono', text: '0' })),
      scroller,
    ),
  );
}

/* ------------------------------------------------------------------ *
 * The year grid — years of training on one screen
 *
 * Tim, 2026-08-22, with a reference image: one tiny box per day, coloured if
 * he trained. The maths is in `js/year-grid.js`; this is the drawing.
 *
 * ⚠️ TAP SELECTS, IT DOES NOT NAVIGATE — and that is a touch decision, not a
 * preference. A cell here is about 6px on a 393px phone, because 53 weeks have
 * to fit across, which is the whole point of the view. Six pixels is under any
 * hit-target standard there is, so a tap that navigated would send people to
 * days they did not mean roughly as often as to days they did. Instead a tap
 * fills a readout that stays on screen, and the readout itself is the
 * full-width control that opens the day. Two taps, neither of them a gamble.
 *
 * ⚠️ WCAG 2.5.8 is satisfied by EQUIVALENCE, not by exemption. Every day
 * reachable here is reachable at 40px in the Months view, one tap away on the
 * same screen — the standard's own "equivalent control" case. The small squares
 * are an enhancement layered over that, never the only route to a day, which is
 * also why the grid is a picture with a summary rather than 366 focus stops
 * nobody can land on.
 * ------------------------------------------------------------------ */

/**
 * @param {object} [opts]
 * @param {Function} [opts.countLabel]  🚨 WHAT THE NUMBER BESIDE A YEAR IS
 *   CALLED, and it is a parameter since 2026-09-10 rather than a constant.
 *   `daysLabel` says "N days trained", which is true of my own grid and false of
 *   a friend's: their document holds sixty published sessions, so the count is
 *   of days they PUBLISHED and cannot exceed 60 however much they trained. See
 *   `publishedDaysLabel` in js/year-grid.js for the whole argument.
 * @param {string} [opts.gridHint]  the second sentence of the picture's
 *   description. Mine points at Months, where every day is a 40px control; a
 *   friend's cannot, because their cells are inert, so it says what the picture
 *   is instead.
 */
function yearsPane(activity, today, onPick, opts = {}) {
  const countLabel = opts.countLabel || daysLabel;
  const gridHint = opts.gridHint || 'Open the Months view to reach a day.';
  const active = (isoDate) => {
    const rec = activity.get(isoDate);
    return Boolean(rec && (rec.sessions.length || rec.benchmarks.length));
  };

  const years = yearsToShow([...activity.keys()], today);
  return years.map((year) => {
    const g = buildYear(year, active, today);

    const cells = [];
    g.columns.forEach((week, ci) => {
      week.forEach((cell, ri) => {
        if (!cell) return;
        const cls = ['yr-cell'];
        if (cell.active) cls.push('on');
        if (cell.isToday) cls.push('today');
        cells.push(el('div', {
          class: cls.join(' '),
          style: `grid-column:${ci + 1};grid-row:${ri + 1}`,
          dataset: { iso: cell.iso },
        }));
      });
    });

    const grid = el('div', {
      class: 'yr-grid',
      style: `grid-template-columns:repeat(${g.columns.length},minmax(0,1fr))`,
      role: 'img',
      'aria-label': `${year}: ${countLabel(g.activeDays)}. ${gridHint}`,
      onClick: (e) => {
        const box = e.target.closest('.yr-cell');
        if (!box) return;
        grid.querySelectorAll('.yr-cell.sel').forEach((n) => n.classList.remove('sel'));
        box.classList.add('sel');
        onPick(box.dataset.iso);
      },
    }, cells);

    return el('section', { class: 'yr' },
      el('div', { class: 'yr-head' },
        el('h2', { class: 'yr-title', text: String(year) }),
        el('span', { class: 'yr-count', text: countLabel(g.activeDays) }),
      ),
      // The month strip lives INSIDE the two-column body so it shares the
      // grid's own column track. Sitting outside it, it would have to guess the
      // width of the day-name gutter, and a month label one gutter out of true
      // is worse than no month labels at all.
      el('div', { class: 'yr-body' },
        // ⚠️ minmax(0,1fr), NEVER 1fr. A bare `1fr` is `minmax(auto, 1fr)`, so
        // each column refuses to shrink below the min-content of the label
        // sitting in it — 53 columns each forced to the width of "Jan" made
        // this strip a third wider than the grid it labels and slid every
        // month leftward. Measured 2026-08-22: "Nov" sat over 20 August.
        // A month label two columns out of true is a lie nobody can catch by
        // eye at 7px, which is exactly why it was measured rather than looked at.
        el('div', { class: 'yr-months', style: `grid-template-columns:repeat(${g.columns.length},minmax(0,1fr))` },
          g.monthLabels.map((m) => el('span', {
            class: 'yr-month', text: m.text, style: `grid-column:${m.col + 1}/span 4`,
          }))),
        el('div', { class: 'yr-dows' },
          DOW_LABELS.map((d) => el('span', { class: 'yr-dow', text: d }))),
        grid,
      ),
    );
  });
}

/**
 * THE CALENDAR, BUILT ONCE AND SHOWN IN THREE PLACES — 2026-09-08, Tim: *"I
 * think we should move the calendar section back to being a tab in the data
 * section."*, and 2026-09-10: *"When you view a friend's data, you can see their
 * calendar, but can't select between months and years. Make it so you can."*
 *
 * 🚨 IT RETURNS ITS CONTROLS AND A PAINTER RATHER THAN A SCREEN, and that is
 * what lets the same calendar be a nav tab (`#/calendar`, still a route, still
 * bookmarkable), the sixth segment of the Data screen and a friend's fifth tab
 * without a second copy of Months, Years, the readout and the day links. The
 * rule this project keeps relearning — see the note above `GraphView` — is that
 * two subjects share one function or they drift apart; two PLACES are no
 * different, and a subject and a place together are the case that drifts fastest.
 *
 * The caller supplies the node the grids are painted into: the Calendar tab
 * hands over its `.pane-scroll`, the Data screen its `.graph-host`. Everything
 * else — which mode is on, where a day goes, what the readout says — lives here.
 *
 * 🚨 A FRIEND DIFFERS IN FOUR THINGS AND EVERY ONE OF THEM IS AN HONESTY
 * DECISION rather than a layout one. They are enumerated here because the
 * previous answer was a second, thinner calendar in `renderCalendarPane`, and
 * that is exactly the drift this function exists to stop:
 *
 *   1. **The cells are inert.** `#/day/<iso>` is MY training for that date, and
 *      there is no screen for one of theirs. See the note on `monthBlock`.
 *   2. **The readout does not navigate either**, and is therefore not a button.
 *      It still names what they did on the day you tapped — that is the whole
 *      value of a 6px square — but a control that cannot answer is worse than no
 *      control, so it is a live region rather than a dead link.
 *   3. **The count beside a year says "published", not "trained"** — their
 *      document holds sixty sessions, so the figure is bounded by what they
 *      share and says nothing about what they did. `publishedDaysLabel`.
 *   4. **A caveat sits under the switch, in the open, and it is longer in
 *      Years.** Rule 9 puts WHY behind a "?" and keeps WHAT on the screen; the
 *      window IS what this picture is, so it stays in the open. Months can only
 *      under-draw the range it holds. Years draws a whole calendar year and
 *      leaves every day outside the window blank, which reads as rest unless the
 *      screen says otherwise.
 *
 * ⚠️ `calMode` STAYS MODULE STATE and is deliberately shared by my two doors. It
 * is "how I read a calendar", not "how this screen was left": somebody who
 * prefers Years should not have to re-pick it because they arrived through the
 * other door. A friend's page keeps `friendCalMode` instead — see the note
 * beside those two declarations for why browsing somebody else may not move it.
 *
 * 🆕 **AND THE PROFILE TAB IS THE FOURTH DOOR SINCE 2026-09-10**, which is what
 * `land` is for. On the Calendar screen and the Data screen the calendar is
 * effectively the whole pane, so jumping the scroller to the current month is
 * the right arrival. On Profile it sits UNDER the avatar, the stats and
 * whatever else that screen grows, and yanking the page down past all of it to
 * land on this month would hide the screen somebody just opened. The calendar
 * is the same calendar; only where the pane starts is different.
 *
 * 🔄 **`land: false` IS ABOUT THE ARRIVAL ONLY, SINCE 2026-09-12.** Tim: *"when
 * the month display is selected, the current month should be the one that is
 * being viewed to start, and then the viewer can scroll up for earlier
 * months."* A tap on Months is a request to look at the months, and the month
 * to look at is this one — on every door, Profile included. So the first paint
 * is the host's call (Profile says no, and Years is the default there anyway),
 * and a tap on the switch lands wherever the calendar is. The scroller it lands
 * is still the host's `.pane-scroll` rather than a scroller of the calendar's
 * own: a second scrollbar nested inside the Profile pane is how a phone ends up
 * with two of them fighting over one drag (see `.me-cal` in app.css), and Rule
 * 1's "inner scrolling is acceptable for the calendar" is about the Calendar
 * screen, where the calendar IS the pane.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.friend]  somebody else's page: the four differences
 *   above, and the other mode memory.
 * @param {string}  [opts.who]     what to call them in the caveat.
 * @param {boolean} [opts.land]    default true. False keeps the host's own
 *   scroller where the reader left it ON THE FIRST PAINT — see the Profile
 *   note above. A tap on the switch lands either way.
 */
export function ownCalendar(activity, today, opts = {}) {
  const friend = Boolean(opts.friend);
  const who = opts.who || 'They';
  const land = opts.land !== false;
  // 🆕 2026-09-16. Counted once for the whole calendar rather than per paint:
  // the answer cannot change while this object is alive, and both the collapsed
  // rows and the chart above them have to be counting the same thing.
  //
  // 🔄 AND THE RANGE IS NOW DERIVED FROM IT rather than from the activity map —
  // one predicate decides what a recording is, and the two ends of the list, the
  // collapse of each row and the chart's columns are all answers from it. Order
  // matters here: the counts have to exist before the range can be asked for.
  const monthCounts = activeDaysByMonth(activity);
  const months = monthRange(monthCounts);

  const readMode = () => (friend ? friendCalMode : calMode);
  const writeMode = (m) => { if (friend) friendCalMode = m; else calMode = m; };

  // ⚠️ RESERVED, NEVER REVEALED. The readout holds its row whether or not a day
  // is selected, because Design Rule 3's corollary — content must not shrink
  // because you asked it a question — is exactly what a line appearing on tap
  // would break: every grid below it would jump by its height the first time
  // anybody touched a square. Empty, it says what to do instead.
  //
  // 🚨 A DIV ON A FRIEND'S PAGE, NOT A DISABLED BUTTON. Their day has nowhere to
  // go, and the same argument that makes their month cells inert applies with
  // more force to a full-width control: it would take focus, be announced as a
  // button, and never answer. The text it carries is the same either way.
  const readout = el(friend ? 'div' : 'button', {
    class: 'yr-readout', 'aria-live': 'polite',
    ...(friend ? {} : { disabled: true }),
    text: friend ? 'Tap a day to see what they did' : 'Tap a day to see what you did',
  });

  const pickDay = (isoDate) => {
    const rec = activity.get(isoDate) || { sessions: [], benchmarks: [] };
    const names = rec.sessions.map(sessionName);
    if (rec.benchmarks.length) names.push(`${rec.benchmarks.length} benchmark${rec.benchmarks.length > 1 ? 's' : ''}`);
    if (!friend) {
      readout.disabled = false;
      readout.onclick = () => go('#/day/' + isoDate);
    }
    // ⚠️ The YEAR is part of the date here, where it is not on other screens.
    // This is the one view in the app showing several years at once, and
    // "Jul 14" over a grid holding four different July 14ths names nothing.
    setChildren(readout,
      el('span', { class: 'yr-r-date', text: fmtDateShort(isoDate, { year: true }) }),
      el('span', { class: 'yr-r-what', text: names.length ? names.join(' · ') : 'Nothing recorded' }),
      friend ? null : chevron(),
    );
  };

  // The grid is the content, so the legend rides in the header rather than
  // costing a row of its own. In Years mode the legend would be wrong — that
  // view paints one colour on purpose — so it is hidden and the readout takes
  // the row underneath instead.
  const legend = el('div', { class: 'legend' },
    el('span', {}, el('i', { class: 'w' }), 'Workout'),
    el('span', {}, el('i', { class: 'b' }), 'Benchmark'),
  );

  /* 🚨 THE SIXTY-SESSION CAVEAT, AND IT GREW A SECOND HALF FOR YEARS.
   *
   * The first sentence is unchanged and is the one their Volume and Graph tabs
   * carry too — a calendar looks more like a complete history than anything else
   * on their page, so an empty February could mean they rested or could mean it
   * fell out of the window.
   *
   * ⚠️ YEARS MAKES THAT WORSE IN TWO SPECIFIC WAYS AND BOTH ARE NAMED. The grid
   * paints a whole calendar year whether or not the window reaches back that
   * far, so the blank half of a year is a statement about publishing that reads
   * as a statement about training; and the figure beside the year is capped at
   * sixty by construction. Neither is a rounding error, so neither is left to be
   * worked out — `docs/direction.md` §3.1: a best-effort number clearly labelled
   * beats a blank, and a number presented as something it is not is still wrong.
   *
   * 🛑 IT IS NOT BEHIND A "?" (Rule 9). The dot holds WHY; this is WHAT the
   * picture is. */
  const CAVEAT_MONTHS =
    `From the most recent sixty sessions ${who} publishes — not their whole history.`;
  // ⚠️ THE CLOSING CLAUSE DELIBERATELY AVOIDS THE PHRASE "days trained", and
  // that is a test talking rather than a style note: the assertion guarding this
  // screen is that those two words appear NOWHERE on somebody else's page, which
  // is the only shape of check that catches `daysLabel` being wired back in by
  // accident. A caveat that quotes the forbidden phrase to disown it would blunt
  // the one guard that cannot be fooled.
  // Word cap (2026-09-27): one 21-word sentence became two short ones — both
  // still on screen, since they say what the picture IS.
  const CAVEAT_YEARS = `${CAVEAT_MONTHS} Days outside it are blank whether or not they `
    + 'trained. Each year\'s number counts published days only.';
  const caveat = friend ? el('div', { class: 'field-help', text: CAVEAT_MONTHS }) : null;

  const tabs = [['months', 'Months'], ['years', 'Years']].map(([m, label]) =>
    el('button', {
      class: 'seg', role: 'tab', 'aria-selected': String(readMode() === m), text: label,
      onClick: () => {
        if (readMode() === m) return;
        const held = land ? null : holdSwitchStart();
        writeMode(m);
        paint();
        if (held) holdSwitchEnd(held);
      },
    }));

  /* 🆕 2026-10-17 (motion audit): ON PROFILE THE SWITCH STAYS UNDER THE FINGER.
   * Profile's pane holds the whole profile, so swapping a tall Months list for
   * the short Years grid used to clamp the scroller and drop the switch (and
   * everything under it) down the screen — layout shift 0.67, measured. The
   * switch's screen position is recorded before the swap and the scroller is
   * put back so it is still there after; when the page has become too short
   * for that, a spacer at the very end gives it the room (the same trade
   * `landOnCurrentMonth` makes for the last month). The Months tap still lands
   * on the current month (Tim, 2026-09-12) — `glide` below makes that a
   * visible slide from where the switch was, not a jump. */
  function holdSwitchStart() {
    const pane = host && host.isConnected ? scrollerOf(host) : null;
    if (!pane) return null;
    const spacer = pane.querySelector(':scope > .cal-hold');
    if (spacer) spacer.remove();
    return { pane, at: top.getBoundingClientRect().top };
  }
  function holdSwitchEnd({ pane, at }) {
    if (readMode() !== 'years') return;   // Months: the landing glides (paint → landOnCurrentMonth)
    // Where the switch sits IN THE FLOW now — a stuck (sticky) switch reports
    // where it is pinned instead, so it is unstuck for the one measurement.
    const was = top.style.position;
    top.style.position = 'static';
    const natural = top.getBoundingClientRect().top;
    top.style.position = was;
    const want = pane.scrollTop + (natural - at);
    const room = pane.scrollHeight - pane.clientHeight;
    if (want > room) {
      pane.append(el('div', { class: 'cal-hold', 'aria-hidden': 'true', style: `height:${Math.ceil(want - room)}px;flex:none` }));
    }
    pane.scrollTop = Math.max(0, want);
  }

  // ⚠️ THE CAVEAT GOES DIRECTLY UNDER THE SWITCH, and the readout stays LAST.
  // `.yr-readout` carries a hairline on its top edge and is drawn as the closing
  // row of this block; a paragraph under that line reads as belonging to the
  // grid below rather than to the control above it.
  const top = el('div', { class: 'cal-modes' },
    el('div', { class: 'segmented sub', role: 'tablist' }, tabs), caveat, legend, readout);

  // The node the grids go in, handed over by whoever is showing this.
  let host = null;
  // Whether the grids have been painted into it yet. The first paint is the
  // ARRIVAL — the screen somebody just opened — and only there does `land`
  // have a say. Every paint after it was asked for by a tap on the switch.
  let painted = false;

  /**
   * ⚠️ THE CONTAINER IS NEVER REPLACED, only repainted — and that is not a
   * performance choice.
   *
   * `app.js` PREPENDS things into the node a view returns: in the demo account
   * it prepends the "nothing is saved" strip. The first version of this switch
   * rebuilt the whole screen and swapped it in, which silently threw that strip
   * away — so switching to Years inside the demo removed the one thing on the
   * page saying the data is invented. Caught by a screenshot, not by a test.
   *
   * The general rule, which is worth more than this instance: **a view does not
   * own the node it returned.** Anything re-rendering itself in place must
   * repaint its own contents and leave the container alone. On the Data screen
   * that matters twice over: the node here is the shared `.graph-host` every
   * other segment paints into, and it belongs to `GraphView`.
   */
  function paint() {
    const isYears = readMode() === 'years';
    tabs.forEach((b) => b.setAttribute('aria-selected', String(b.textContent === (isYears ? 'Years' : 'Months'))));
    legend.hidden = isYears;
    readout.hidden = !isYears;
    // The window sentence is true in both modes; only Years needs the two extra
    // clauses, so the text is swapped rather than a second block being revealed.
    if (caveat) caveat.textContent = isYears ? CAVEAT_YEARS : CAVEAT_MONTHS;

    if (!host) return;
    /* 🔄 A TAP LANDS ON EVERY DOOR; ONLY THE ARRIVAL IS THE HOST'S CALL —
     * 2026-09-12. `land: false` used to mean "never move this scroller", and
     * with Months as the default that left the Profile tab opening on the
     * earliest month drawn, a year of empty grids above today (Tim's report).
     * Years is the default now, so the arrival lands nothing on Profile and
     * shows the whole history at a glance; the tap on Months is the reader
     * asking for the months, and the current one is where they start. */
    const arriving = !painted;
    painted = true;
    if (isYears) {
      const yearsOpts = friend ? {
        countLabel: publishedDaysLabel,
        // ⚠️ NOT "open the Months view to reach a day". Their month cells are
        // inert, so pointing a screen-reader user at them would be an
        // instruction that cannot be carried out. Describe the picture instead.
        gridHint: `Only the sessions ${who} publishes are drawn.`,
      } : {};
      setChildren(host, ...(activity.size
        ? yearsPane(activity, today, pickDay, yearsOpts)
        // ⚠️ Unreachable on a friend's page today — `renderCalendarPane` returns
        // its own empty state before building this — but the words may not be
        // wrong if it ever is reached: "every day you finish a workout" is my
        // voice, on somebody else's screen.
        : [friend
          ? emptyState('Nothing to draw yet', `${who} has not published any sessions you can read.`)
          : emptyState('No training recorded yet',
            'Every day you finish a workout fills in a square here. A year fits on one screen.')]));
      // The scroller is the pane, which is the host itself on the Calendar tab
      // and its parent on the Data screen. ⚠️ Not on Profile, on arrival OR on
      // a tap: there the pane holds the whole profile and the top of it is the
      // avatar. On a tap the switch is under the reader's finger and the grids
      // paint directly below it, so the right scroll position is the one they
      // already have.
      const pane = land ? host.closest('.pane-scroll') : null;
      if (pane) pane.scrollTop = 0;
      // Motion 2 · Data: where the calendar IS the pane, the year blocks grow to
      // fill it (the bottom half was empty); and the squares light up once.
      if (pane) fitYears(host, pane);
      lightUpYears(host, `${friend ? `them:${who}` : 'me'}|years`);
    } else {
      /* 🆕 THE CHART GOES ABOVE THE MONTHS AND INSIDE THE HOST — 2026-09-16.
       * Inside, so switching to Years takes it away with them: it is a reading
       * of the Months view, not a second header. Above, because it is the
       * summary the list underneath cannot show.
       *
       * ⚠️ IT DOES NOT DISTURB THE LANDING. `landOnCurrentMonth` finds its
       * target by `[data-current-month]` and pads `lastElementChild`, and the
       * chart is neither — it is the FIRST child and carries no month
       * attribute. Adding height above the current month is exactly what the
       * scroller was written to absorb (it measures against the pane's own
       * rect rather than through `offsetTop`), and the padding still lands on
       * the last month rather than on the chart. */
      /* 🆕 NO RECORDINGS AT ALL, SO NO RANGE — 2026-09-16, and this case is
       * created by the trim rather than uncovered by it. The months used to run
       * from a year ago to today whatever the store held, so a fresh account met
       * twelve month blocks; the range is now the first recording through the
       * last, and somebody with no recordings has neither.
       *
       * 🚨 AN EMPTY STATE RATHER THAN A BARE MONTH OF BOXES, and rather than
       * nothing. Drawing this month alone would be a screen of empty squares
       * saying nothing, which is the shape of the thing Tim asked to remove;
       * drawing nothing at all is a blank pane that reads as a screen that
       * failed. `emptyState()` is the app's own answer and Years already gives
       * exactly this reader exactly this sentence — so the two views agree on
       * what an empty history looks like instead of disagreeing.
       *
       * ⚠️ IT IS THE SAME WORDS AS YEARS, INCLUDING THE FRIEND VARIANT, because
       * the reader is the same person one tap away. "A year fits on one screen"
       * is Years' own line and is left out of it; what this promises is what
       * Months does — a month fills in as you train. */
      if (!months.length) {
        setChildren(host, friend
          ? emptyState('Nothing to draw yet', `${who} has not published any sessions you can read.`)
          : emptyState('No training recorded yet',
            'Each workout you finish fills in its day.'));
        return;
      }
      setChildren(host,
        monthsChart(months, monthCounts, friend),
        ...months.map(({ year, month }) => monthBlock(
          year, month, activity, today, friend ? false : null,
          monthCounts.get(monthKey({ year, month })) || 0)));
      // ⚠️ `arriving` is what keeps Profile's first paint still when the
      // reader's memory hands it Months (`calMode` is shared with the Calendar
      // screen): the page they just opened does not move under them. A tap
      // does — see the note above `arriving`.
      // 🆕 2026-09-25 (phone review): on Profile the switch sticks above the
      // months (Motion 2 · Layout), so each heading sticks under it at its
      // measured height. Measured, not a constant: the friend variant carries
      // the caveat sentence and wraps to a different height.
      const box = host.closest('.me-cal');
      if (box) requestAnimationFrame(() => box.style.setProperty('--cal-modes-h', `${top.offsetHeight}px`));
      // 🆕 2026-10-17: a tap on Profile GLIDES to the month (the switch stayed
      // put through the swap; the page then slides, it does not teleport).
      if (land || !arriving) landOnCurrentMonth(host, { glide: !land && !arriving });
      wireMonthSwipe(host);
    }
  }

  return {
    top,
    paint(node) { host = node; paint(); },
  };
}

export async function CalendarView() {
  const cal = ownCalendar(await activityByDate(), todayISO());

  const screen = screenShell({
    profile: true,
    // ⚠️ ITS OWN TITLE, and it keeps it even though Calendar is a Data segment
    // again since 2026-09-08. `#/calendar` is a route in its own right —
    // `#/day/<date>` and `#/edit/<id>` hang off it — so this screen still has to
    // stand up alone. Wearing the Data switch here would light a segment for a
    // screen that is not the Data screen.
    title: 'Calendar',
    top: cal.top,
    scroll: [],
  });

  cal.paint(screen.querySelector('.pane-scroll'));
  return screen;
}

/**
 * @param {Node} container  where the month sections were painted — the scroller
 *   itself on the Calendar tab, the `.graph-host` inside it on the Data screen.
 *   `closest()` starts at the element itself, so one call resolves both.
 */
/* 🚨 AND THE CURRENT MONTH MAY NOT BE ON THE SCREEN AT ALL SINCE 2026-09-16,
 * WHICH IS THE WHOLE RISK IN THAT DAY'S TRIM. The months now stop at the last
 * recording (Tim's ask), so somebody who last trained in June is shown June and
 * nothing after it — and this function's target, the section carrying
 * `data-current-month`, is simply not drawn.
 *
 * 🛑 THAT MAY NOT BE ALLOWED TO MEAN "THE LANDING QUIETLY STOPS". The landing is
 * Tim's own fix from 2026-09-12 — *"the current month should be the one that is
 * being viewed to start, and then the viewer can scroll up for earlier months"* —
 * and a `return` on a missing target would leave the pane wherever the previous
 * view happened to have it: on the Data screen and on Profile that is a scroller
 * somebody else set, so a tap on Months would land in the middle of a stranger's
 * scroll position and read as a bug rather than as an absence.
 *
 * ⚠️ SO THE FALLBACK IS THE MOST RECENT MONTH DRAWN, and it is the same request
 * answered against the range that exists: "start me where the history is". The
 * last month drawn always HAS something in it — it is the month of the last
 * recording, by construction of `monthRange` — so this lands on training rather
 * than on a collapsed row, and earlier months are still reached by scrolling up.
 *
 * 🔒 `data-landed` GOES ON WHICHEVER OF THE TWO WAS AIMED AT, never on the
 * current month as a matter of course. jsdom lays nothing out, so that attribute
 * is the only record a test has of where the scroller was pointed; a stamp that
 * always named the current month would be a claim about a section that is not on
 * the page. The section it sits on is the answer to "what did this land on".
 *
 * ⚠️ THE NAME IS KEPT. It still lands on the current month wherever the current
 * month is drawn, which is every calendar that has anything recorded this month,
 * and renaming it would strand five comments and a docs row that call it by
 * name — the fallback is a second case of one behaviour, not a second
 * behaviour. */
function landOnCurrentMonth(container, { glide = false } = {}) {

  // Land on the current month once the screen is in the document.
  //
  // ⚠️ THE SCROLL HAS TO BE GIVEN SOMETHING TO SCROLL AGAINST FIRST. The current
  // month is the LAST section in the list, so a scroller that ends with it
  // cannot bring it to the top: the assignment below is silently CLAMPED to
  // `scrollHeight - clientHeight` and the calendar opens with the previous month
  // filling the top of the screen. Measured 2026-08-21 at 393×852 — it asked for
  // 4363, got 4076, and 287px of a phone showed July when today was in August.
  // Deterministic, every visit, and invisible to every existing test because
  // nothing asserts where a scroller ended up.
  //
  // The arithmetic was never wrong, so the fix is not new arithmetic. The last
  // month is given exactly the trailing room the shortfall needs and no more —
  // padding it by a fixed fraction of the viewport would work too and would put
  // half a screen of void under December for the sake of August.
  setTimeout(() => {
    const pane = scrollerOf(container);
    // The current month when it is drawn; the most recent month drawn when it
    // is not. `.cal-month` rather than `lastElementChild` because the chart is a
    // child of this container too — and the empty-range case has neither, which
    // is what the null check below is for.
    const drawn = container.querySelectorAll('.cal-month');
    const current = container.querySelector('[data-current-month]')
      || drawn[drawn.length - 1] || null;
    if (!pane || !current) return;

    // ⚠️ THE LAST MONTH, not the pane's last child. On the Data screen the pane
    // holds one element — the host every segment paints into — so asking the
    // pane would pad the host itself and move nothing. ⚠️ And on Profile the
    // pane's last child is the whole calendar block, which is the same mistake
    // one level up; the container is still the host, so this still finds the
    // month.
    const last = container.lastElementChild;
    if (last) {
      const shortfall = pane.clientHeight - last.getBoundingClientRect().height;
      last.style.paddingBottom = shortfall > 0 ? `${Math.ceil(shortfall)}px` : '';
    }

    // Measured against the pane rather than through offsetTop: the two elements
    // do not share an offsetParent (the pane's is #app, a month's is body), so
    // subtracting one from the other only works by coincidence of layout.
    // 🆕 2026-09-25: minus a stuck Months/Years switch (phone Profile), so the
    // month's heading lands just under the switch rather than beneath it.
    const delta = current.getBoundingClientRect().top - pane.getBoundingClientRect().top
      - stuckCover(container, pane);
    // 🆕 2026-10-17 (motion audit): on a Profile tap the page slides to the month
    // with the app's travel spring instead of jumping (Tim's rule: visible
    // motion, not teleportation). Reduced motion, or a finger landing on the
    // pane mid-slide, ends it where it is / at the target at once.
    if (glide && delta && motionAllowed()) {
      const from = pane.scrollTop;
      const room = pane.scrollHeight - pane.clientHeight;
      const to = Math.max(0, Math.min(room, from + delta));
      let ctl = null;
      let stopped = false;
      const stop = () => { stopped = true; if (ctl) ctl.stop(); ctl = null; };
      pane.addEventListener('touchstart', stop, { once: true, passive: true });
      pane.addEventListener('wheel', stop, { once: true, passive: true });
      ctl = spring({
        from, to, preset: 'glide',
        onUpdate: (y) => { if (!stopped) pane.scrollTop = y; },
        onRest: () => {
          stopped = true;
          ctl = null;
          pane.removeEventListener('touchstart', stop);
          pane.removeEventListener('wheel', stop);
        },
      });
    } else {
      pane.scrollTop += delta;
    }

    // ⚠️ THE MONTH THE SCROLLER WAS AIMED AT, STAMPED ON THE MONTH. jsdom lays
    // nothing out — every rect above is zero and `scrollTop` stays 0 — so a test
    // cannot see where the pane went, and "did a tap on Months land?" would
    // otherwise be a question only a browser could answer. The attribute
    // records that this section was the target; whether the heading actually
    // came to rest at the top of the pane is still the browser's to show
    // (measured 2026-08-21, see above). Nothing styles it. It is also a
    // per-paint record rather than a flag on the pane, because the section is
    // rebuilt on every paint: a Years paint after a landed Months leaves no
    // stale claim behind.
    current.dataset.landed = 'true';
  }, 0);
}

/* 🔄 2026-09-25 (review round 4): HOW MUCH OF THE PANE'S TOP A STUCK SWITCH
 * COVERS — phone Profile only, where the Months/Years switch sticks (Motion 2 ·
 * Layout). It sticks at the pane's PADDING edge, not its border edge, so the
 * cover is the pane's top padding plus the switch: measured 11 + 68 at 393, and
 * counting only the 68 left September's first week 7px under its own heading on
 * open. Zero wherever the switch does not stick (the Calendar screen, a laptop),
 * so those land exactly as before. */
function stuckCover(container, pane) {
  const modes = container.closest('.me-cal')?.querySelector(':scope > .cal-modes');
  try {
    if (!modes || getComputedStyle(modes).position !== 'sticky') return 0;
    return (parseFloat(getComputedStyle(pane).paddingTop) || 0) + modes.getBoundingClientRect().height;
  } catch (_) { return 0; }
}

/* 🆕 2026-09-25 (review): THE NEAREST SCROLLER, NOT ALWAYS THE PANE. On the
 * laptop's two-column Profile the calendar is the right column and scrolls on
 * its own (`.me-cal-host`, Motion 2 · Layout); landing on the pane there
 * scrolled the whole page — the left column went 6,000px up and out of view and
 * ~600px of nothing sat beside one month (measured, 1440×900). Everywhere else
 * the host does not scroll, so this is the pane, exactly as before. */
export function scrollerOf(node) {
  for (let n = node; n && n.nodeType === 1; n = n.parentElement) {
    if (n.classList.contains('pane-scroll')) return n;
    let oy = '';
    try { oy = getComputedStyle(n).overflowY; } catch (_) {}
    if (oy === 'auto' || oy === 'scroll') return n;
  }
  return null;
}

/**
 * THE DATA SWITCH — three ways of looking backwards, in one control.
 *
 * ⚠️ CALENDAR LEFT THIS CONTROL ON 2026-08-25 and became its own nav tab, on
 * Tim's instruction. That reverses the 2026-08-22 merge, whose argument was that
 * both are the past — one drawn as squares, one as lines. The argument was about
 * what the two screens ARE; his is about how often he opens them, and he is the
 * one using this in a gym. Frequency wins over taxonomy.
 *
 * ⚠️ AND IT TAKES THE CONTROL'S ONE ODDITY WITH IT. All three remaining entries
 * are now the same kind of thing: in-page state on `#/graphs`. Calendar was the
 * only one that navigated, which is why this function needed a special case and
 * an `onChartMode` fallback for "arriving from the calendar". Both are gone.
 *
 * 🔄 CALENDAR CAME BACK ON 2026-09-08 AND THE ODDITY DID NOT. It is a mode like
 * every other one now — `renderCalendarPane` paints the shared `.graph-host`,
 * nothing here navigates, and the special case and the `onChartMode` fallback
 * stayed deleted. `#/calendar` is still a route, but it is a route the tab does
 * not use; that is why this reversal costs one entry in the list rather than
 * bringing the 2026-08-22 shape back with it.
 *
 * ⚠️ MUSCLES IS FIRST AND IS THE DEFAULT — Tim, 2026-08-25: *"In the Data
 * section, the muscle group should be the first tab and the default tab for when
 * the user opens the section."* See `graphMode`'s initial value; the order here
 * and that value have to agree, and there is an assertion that they do.
 *
 * ⚠️ "Bars", not "Bar Chart". The 2026-08-21 phone survey measured the
 * THREE-segment version clipping this exact label to "Bar Char" at 393px. The
 * row is back to three segments, so the label would now fit — it is kept short
 * anyway, because nothing is gained by the word and a fourth segment has been
 * added to this row once already.
 */
// ⚠️ FIVE segments since 2026-08-31 (Volume joined), and the fifth was measured
// before it shipped because this file's own note said to. Driven at 360px, both
// themes: the row is 293px wide, the five labels render 63 + 60 + 51 + 39 + 68 =
// 281px, `scrollWidth === clientWidth` on the row and on every segment, and the
// four that were already there are the SAME width they were with four segments —
// nothing was squeezed. ⚠️ THAT LEAVES 12px, so a SIXTH does not fit and this is
// the last one that can be added without shortening a label. 🔄 **STILL TRUE,
// NO LONGER THE RULING** — a sixth arrived on 2026-09-08 and the row was made to
// scroll instead of being squeezed. Read the block below before this one.
//
// ⚠️ Volume sits SECOND, beside Muscles, because they are two readings of the
// same body — "how strong is it" and "how much work is it getting" — and the two
// chart modes belong together after them.
/* 🔄 FIVE SEGMENTS AGAIN SINCE 2026-09-10 — CALENDAR MOVED TO PROFILE, and this
 * is its FOURTH move. Every one has been Tim's, and this one came out of a
 * question rather than an instruction: *"The main profile section is looking
 * really empty right now and the settings profile section is really crowded …
 * Should the profile menu even be a main section? … I think showing the
 * calendar as a main section was nice, but I think we can also display it in the
 * data section in a good way (although it's not in a great place right now)."*
 *
 * 🚨 THE TWO COMPLAINTS WERE ONE PROBLEM, AND THE MEASUREMENT IS WHAT SAID SO.
 * Profile was empty because everything that belongs on it already lived here,
 * and this control was simultaneously overfull — **six segments physically did
 * not fit**, and only worked because the row was made to scroll on 2026-09-08.
 * The measured figures are kept below because they are the evidence: a tab that
 * needs a scrolling tab bar is a tab holding two jobs. Splitting them by what
 * they ANSWER puts five here and fixes the overflow outright:
 *
 *   • **what it MEANS** — Muscles, Volume, Graph, Bars, Research. Analysis.
 *   • **what you DID** — the calendar. A record, and Profile's job.
 *
 * ⚠️ THE ROW STILL SCROLLS AND THAT RULE STAYS. It is what makes any future
 * sixth segment degrade rather than break, and `wireSegmented()` still centres
 * the selected one. Removing it because five happen to fit today would be
 * deleting the guard that made the overflow survivable.
 *
 * ⚠️ **A FRIEND'S PAGE KEEPS ITS CALENDAR SEGMENT** — `FRIEND_TABS` below is
 * built from the first four of these plus Calendar, and it is unaffected. There
 * is no Profile tab for somebody else, so their page is the only door to their
 * calendar and it stays where it is.
 *
 * The 2026-09-08 measurement, kept as the record of why six was too many.
 * Re-driven over CDP at 320 / 360 / 375 / 390 / 393 / 430 / 768px, both themes:
 *
 *   Muscles 62.59 · Volume 60.08 · Graph 50.73 · Bars 39.23 · Research 68.22 ·
 *   Calendar 68.00 = 348.85px of segment, + 5 gaps × 2px + 4px of padding =
 *   **362.86px of row against a 290px slot at 360px** — the profile button and
 *   the header's padding take the other 70. It needed ~433px to fit outright.
 *   Unfixed, the bar ran 58.86px past the right edge and Calendar showed
 *   **11.14px of its 68** — the "C" and nothing else — with 0px at 320px and no
 *   sideways gesture on the document to bring it back.
 *
 * ⚠️ NO LABEL IS EVER ELLIPSISED. `.seg` carries `min-width: fit-content`, so a
 * segment cannot be squeezed below its own text. That is why scrolling was the
 * right answer rather than a dodge, and it is still true of five. */
const DATA_TABS = [['muscles', 'Muscles'], ['volume', 'Volume'], ['trend', 'Graph'],
  ['compare', 'Bars'], ['research', 'Research']];

/* 🔄 ~~A FRIEND'S FIFTH TAB IS THEIR CALENDAR, NOT RESEARCH — Tim, 2026-09-05:
 * *"with the 'research' tab replaced with that user's 'calendar' data."* … the
 * swap is the right way round … the position is kept … `slice(0, 4)` is
 * load-bearing now that my own list ends in Calendar too.~~
 *
 * 🔄 SOMEBODY ELSE'S DEFAULT IS THE FIRST FOUR AND NOTHING ELSE — 2026-09-16.
 * Tim: *"because calendar is now shown in the profile menu, remove it as a tab
 * in the 'view data' section when looking at another person's information."*
 * Their calendar is a section of their profile now, so the segment was a second
 * door onto one thing rather than a fifth subject.
 *
 * ⚠️ RESEARCH IS STILL OUT, and for the argument the struck text made: eleven
 * topics about training in general, identical on everybody's screen, so on
 * somebody else's page it is a tab that is not about them. That is why this is
 * `slice(0, 4)` rather than `DATA_TABS` with one entry removed.
 *
 * ⚠️ IT IS A DEFAULT WITH NO CALLER TODAY and is kept on purpose, which is the
 * opposite call from the one made about `markFriendTrail` the same day. The
 * friend panel names its segments explicitly (`FRIEND_SEGMENTS` in
 * views-social.js), so nothing reaches this — but this is what `GraphView`
 * falls back to when it is handed somebody else's rows and told nothing else,
 * and a fallback that drew MY six tabs over THEIR training would put Research
 * and a second calendar on a stranger's screen. A dead branch that answers a
 * question correctly is not the same object as a mechanism kept past its
 * reason. */
const FRIEND_TABS = DATA_TABS.slice(0, 4);

/* 🆕 EVERY SEGMENT THIS SCREEN CAN DRAW, BY KEY — 2026-09-16, so a caller can
 * ASK for a set of tabs instead of being inferred into one.
 *
 * 🚨 WHY A CALLER SHOULD BE ABLE TO. Research is left off a friend's page for a
 * reason about CONTENT — Tim: *"exclude research because it doesn't share
 * anything new"*, it being eleven topics about training in general, identical on
 * everybody's screen — and until today that reason was expressed as "this
 * screen was given rows, therefore it is somebody else's, therefore four tabs
 * and a calendar". That works exactly as long as those two things stay the same
 * question. `opts.segments` lets the caller that HAS the reason state it, and
 * `FRIEND_TABS` stays as the default so nothing that does not pass one changes.
 *
 * ⚠️ ORDER COMES FROM THE CALLER'S LIST, not from this map — a caller asking
 * for a set of tabs is entitled to their order, and reading it out of an object
 * would silently impose this file's.
 *
 * ⚠️ `calendar` IS IN THIS MAP AND IN NOBODY'S LIST SINCE 2026-09-16 — it left
 * `DATA_TABS` on 2026-09-10 and `FRIEND_TABS` today, both times because the
 * calendar had become a section of a profile and a segment would be a second
 * door onto it. It stays HERE because this map is "every segment this screen can
 * draw", which is a different statement from "every segment somebody is
 * currently shown": `renderCalendarPane` is whole, tested and one word away, and
 * the calendar has moved four times in a month. Its pane is unreachable until a
 * caller asks for it by name, which is the honest state and is written down
 * rather than left to be discovered. */
const TAB_LABEL = {
  muscles: 'Muscles', volume: 'Volume', trend: 'Graph', compare: 'Bars',
  research: 'Research', calendar: 'Calendar',
};

/**
 * @param {Function} [setMode]  🚨 HOW THE CHOSEN TAB IS REMEMBERED, and it is a
 *   parameter for the same reason `openCompareSheet`'s `save` is. `graphMode` is
 *   MODULE state — the tab you left your own Data screen on — and a friend's
 *   page must not write it. Browsing somebody else would otherwise change which
 *   tab your own screen opens on. One control, two memories.
 *
 *   ⚠️ AND THE HARM CHANGED SHAPE ON 2026-09-08 WITHOUT GETTING SMALLER. It
 *   used to be that picking their Calendar left `graphMode` holding a key not in
 *   `DATA_TABS`, so my next visit fell through to the trend chart. `calendar` is
 *   now a real key of mine, so the same tap would instead open MY Data screen on
 *   MY calendar — no longer a broken value, still a screen I did not choose,
 *   and now indistinguishable from having chosen it. The guard is unchanged and
 *   the reason to keep it is not weaker.
 */
function dataTabs(active, onChartMode, tabs = DATA_TABS, setMode = null) {
  return el('div', { class: 'segmented', role: 'tablist' },
    tabs.map(([key, label]) =>
      el('button', {
        class: 'seg', role: 'tab', 'aria-selected': String(key === active),
        // NOTHING here is disabled. Both chart modes fall back to the
        // current-bests list when they cannot draw a line, so a tab always
        // leads somewhere useful — which is the whole point of that list
        // existing. Disabling them was what made a new user's Data screen
        // feel empty.
        disabled: false,
        text: label,
        onClick: (e) => {
          if (setMode) setMode(key);
          else graphMode = key;
          if (!onChartMode) { go('#/graphs'); return; }
          /* 🔄 2026-09-25 (review round 4): THE TAB LIGHTS NOW, THE PANE BUILDS
           * AFTER THAT FRAME. Building Bars inside the tap held the old tab lit
           * for ~150ms (measured, 4× throttle); now the tap's own frame shows the
           * choice, and the pane (and its slide) follows in the next task.
           * Reduced motion (and jsdom) build in the tap, exactly as before. */
          if (!motionAllowed()) { onChartMode(); return; }
          const bar = e && e.currentTarget && e.currentTarget.parentElement;
          if (bar) bar.querySelectorAll('.seg').forEach((b) => b.setAttribute('aria-selected', String(b === e.currentTarget)));
          afterPaint(onChartMode);
        },
      })),
  );
}

/* ================================================================== *
 * Day detail
 * ================================================================== */

/**
 * "Send this to <name>" for a guest record — Open work 0e's friend half.
 *
 * ⚠️ IT ASKS WHO, rather than guessing from the guest's name. A guest name is
 * free text typed mid-workout ("Alex", "alex", "my brother"), and matching that
 * against a friends list would eventually put somebody's training in the wrong
 * account. Picking from the real list is one tap and cannot be wrong.
 */
function handoffRow(guest, date) {
  return el('button', {
    class: 'btn small block', text: `Send this to ${guest.guestName}`,
    onClick: async (ev) => {
      /* ⚠️ A RECORD THAT ALREADY KNOWS WHOSE IT IS DOES NOT ASK AGAIN.
       * Since 2026-08-29 a session recorded for a FRIEND carries their uid, so
       * the chooser below would be asking a question the row has already
       * answered — and offering the chance to send somebody's training to the
       * wrong person. The chooser stays for rows recorded for a guest, where
       * there genuinely is nothing to go on but a typed name. */
      if (guest.forUid) {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          await social.offerSession(guest.forUid, guest, guest.guestName);
          toast(`Sent to ${guest.guestName}.`);
        } catch (err) { toast(err.message); }
        btn.disabled = false;
        return;
      }
      let state;
      try { state = await social.state(); } catch (_) { state = { available: false }; }
      if (!state.available || !state.connections.length) {
        toast('Connect with them on the Friends tab first.');
        return;
      }
      const sheet = openSheet({
        title: 'Send this to whom?',
        body: el('div', { class: 'list' },
          el('div', { class: 'field-help', text:
            `They'll be offered “${guest.workoutName || 'Workout'}” from ${fmtDateLong(date)}. `
            + 'Nothing is added unless they accept; your copy stays.' }),
          ...state.connections.map((c) => el('button', {
            class: 'row', style: 'width:100%;text-align:left',
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                await social.offerSession(c.uid, guest, guest.guestName);
                toast(`Sent to ${c.name || 'them'}.`);
                sheet.close();
              } catch (err) { btn.disabled = false; toast(err.message); }
            },
          }, el('div', { class: 'row-main' },
             el('div', { class: 'row-title', text: c.name || 'Friend' })))),
        ),
      });
    },
  });
}

export async function DayView(date) {
  // 🆕 2026-10-17: a link to a day that is not a real date ("#/day/garbage")
  // printed "Invalid Date" twice; it reads Not found like any missing record.
  const asDate = new Date(`${date}T00:00:00Z`);
  const real = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
    && !Number.isNaN(asDate.getTime()) && asDate.toISOString().slice(0, 10) === date;
  if (!real) {
    return screenShell({
      title: 'Not found', back: () => go('#/calendar'),
      scroll: emptyState('That day does not exist', 'The link may be broken.'),
    });
  }
  const [activity, exMap, guestRows] = await Promise.all([
    activityByDate(), store.getExerciseMap(),
    // Older stores have no guest collection; an empty list is the right read.
    store.getGuestSessions().catch(() => []),
  ]);
  const rec = activity.get(date) || { sessions: [], benchmarks: [] };
  const guestSessions = guestRows.filter((g) => g.date === date);

  const scroll = [];

  if (!rec.sessions.length && !rec.benchmarks.length && !guestSessions.length) {
    scroll.push(emptyState('Nothing recorded on this day',
      'Days fill in automatically when you finish a workout or log a benchmark.'));
  }

  // The set-by-set body of one session, shared by the owner's records and the
  // guests' — what was done reads identically whoever did it.
  const entryNodes = (s) => s.entries.map((e, ei) => {
    const ex = exMap.get(e.exerciseId);
    const fields = recordedFields(e, ex);
    const loadType = ex ? ex.loadType : null;
    // A superset was performed as one unit, so the record has to say so —
    // otherwise the day reads as two ordinary exercises that happened to be
    // next to each other, which is not what was done.
    const prev = s.entries[ei - 1];
    const opensGroup = e.group != null && (!prev || prev.group !== e.group);
    return el('div', { class: 'detail-ex' + (e.group == null ? '' : ' in-group') },
      opensGroup
        ? el('div', { class: 'detail-group-label', text:
            groupLabel(s.entries.filter((o) => o.group === e.group).length) })
        : null,
      el('div', { class: 'detail-ex-head' },
        exerciseLabel({ exercise: exMap.get(e.exerciseId), name: e.exerciseName,
          tag: 'span', className: 'detail-ex-name' }),
        loadType ? loadBadge(loadType) : null,
      ),
      el('div', { class: 'detail-sets' },
        // Warm-ups first (2026-09-27), marked "W", never numbered or counted —
        // they live in `entry.warmups`, not `sets` (see workout-card.js).
        ...warmupChips(e, fields, loadType),
        // A set and its drops are ONE run, so a wrap can never leave a drop
        // sitting next to the wrong set number.
        ...e.sets.map((set, i) => el('div', { class: 'detail-set-run' },
          el('div', { class: 'detail-set' },
            el('b', { text: `Set ${i + 1}` }),
            el('span', { text: fmtSet(set, fields, loadType) }),
          ),
          // Mini-sets follow their set and are never given a set number
          // of their own — one drop set or myo-rep is one hard set (§6).
          ...minisOf(set).map((d) => el('div', { class: 'detail-set is-drop' },
            el('b', { text: '↳ ' + miniLabel(e.setType).toLowerCase() }),
            el('span', { text: fmtSet(d, fields, loadType) }),
          )),
        )),
      ),
    );
  });

  for (const s of rec.sessions) {
    const setCount = s.entries.reduce((n, e) => n + e.sets.length, 0);
    scroll.push(el('div', { class: 'card' },
      el('div', { class: 'day-head' },
        el('div', { style: 'flex:1;min-width:0' },
          el('div', { class: 'day-title' },
            s.workoutName || 'Workout',
            s.isBenchmark ? el('span', { class: 'bench-badge', text: 'benchmark' }) : null,
          ),
          /* The description typed during the workout (social-plan §13 Step 2).
           * Under the title and above the counts, which is where it sits on
           * the feed card too — it is what the session WAS, and the counts are
           * what it contained. Read-only here; the pencil beside it is the way
           * to change it, the same as every other fact on this card.
           * `.wrap` because a sentence that ellipsises at one line is a
           * sentence you cannot read, and this one is up to 280 characters. */
          s.note ? el('div', { class: 'row-sub wrap', text: s.note }) : null,
          el('div', { class: 'row-sub', text: `${s.entries.length} exercise${s.entries.length === 1 ? '' : 's'} · ${setCount} set${setCount === 1 ? '' : 's'}` }),
        ),
        // Edit before delete: correcting a record is the common intent, and
        // putting the destructive button first invites the wrong tap.
        iconBtn('edit', 'Edit this workout record', () => go('#/edit/' + s.id)),
        iconBtn('trash', 'Delete this workout record', () => confirmSheet({
          title: 'Delete this record?',
          message: `“${s.workoutName}” from ${fmtDateLong(date)} will be permanently removed, including from your graphs.`,
          onConfirm: async () => { await store.deleteSession(s.id); toast('Record deleted'); refresh(); },
        })),
      ),
      ...entryNodes(s),
      // The workout's photo (2026-09-25), under what was done, as on its card.
      s.photo ? photoBox({
        size: s.photo,
        load: () => store.photoFor(s.id).then((r) => (r ? r.url : null)),
      }) : null,
    ));
  }

  /* Sessions recorded FOR A GUEST — somebody trained with, on this phone,
   * with no account of their own (Open work 0e). Kept apart from the owner's
   * records because they are apart: nothing in them touches the owner's
   * graphs, muscle map or volume, and the label has to make that visible
   * rather than leave a stranger's squat looking like the owner's. No edit —
   * a guest record is a favour held for somebody, not training to maintain;
   * delete covers the mistyped ones. */
  if (guestSessions.length) {
    scroll.push(el('div', { class: 'section-label', text: 'Recorded for others' }));
    for (const g of guestSessions) {
      const setCount = g.entries.reduce((n, e) => n + e.sets.length, 0);
      scroll.push(el('div', { class: 'card' },
        el('div', { class: 'day-head' },
          el('div', { style: 'flex:1;min-width:0' },
            el('div', { class: 'day-title', text: `${g.guestName} — ${g.workoutName || 'Workout'}` }),
            el('div', { class: 'row-sub', text:
              `Their session, kept on your account · ${g.entries.length} exercise${g.entries.length === 1 ? '' : 's'} · ${setCount} set${setCount === 1 ? '' : 's'}` }),
          ),
          iconBtn('trash', `Delete ${g.guestName}'s record`, () => confirmSheet({
            title: 'Delete this record?',
            message: `${g.guestName}’s “${g.workoutName}” from ${fmtDateLong(date)} will be permanently removed. It is the only copy — they have no account it could live on.`,
            onConfirm: async () => { await store.deleteGuestSession(g.id); toast('Record deleted'); refresh(); },
          })),
        ),
        ...entryNodes(g),
        /* ⚠️ HANDING IT OVER — Open work 0e's friend half, built 2026-08-27.
         *
         * The guest half stores this under the recorder's account because the
         * person had no account to put it on. The moment they DO — Tim's friend
         * who could not sign in, now signed in and connected — this row is the
         * bridge: offer it to them and their own client writes it into their own
         * training on accept.
         *
         * ⚠️ It OFFERS rather than sends, which was Tim's own call. They see
         * what was logged in their name before it lands, and nothing is ever
         * written into anybody's history by somebody else's client. */
        handoffRow(g, date),
      ));
    }
  }

  // Benchmarks derived from a benchmark WORKOUT are already shown, set by set,
  // in that workout's own card above. Listing them again here would make the day
  // read as twice as much work as was actually done, so only hand-entered
  // benchmarks get their own section; the workout card carries a badge instead.
  const ownBenchmarks = rec.benchmarks.filter((b) => !b.sourceSessionId);
  if (ownBenchmarks.length) {
    scroll.push(el('div', { class: 'section-label', text: 'Benchmarks' }));
    for (const b of ownBenchmarks) {
      const ex = exMap.get(b.exerciseId);
      const fields = ex ? ex.fields : Object.keys(b.values || {});
      const loadType = ex ? ex.loadType : null;
      scroll.push(el('div', { class: 'card' },
        el('div', { class: 'day-head' },
          el('div', { style: 'flex:1;min-width:0' },
            el('div', { class: 'detail-ex-head' },
              exerciseLabel({ exercise: exMap.get(b.exerciseId), name: b.exerciseName,
                tag: 'span', className: 'detail-ex-name' }),
              loadType ? loadBadge(loadType) : null,
            ),
            el('div', { class: 'row-sub mono', text: fmtSet(b.values || {}, fields, loadType) }),
          ),
          iconBtn('trash', 'Delete benchmark', () => confirmSheet({
            title: 'Delete this benchmark?',
            message: `${b.exerciseName} from ${fmtDateLong(date)} will be permanently removed.`,
            onConfirm: async () => { await store.deleteBenchmark(b.id); toast('Benchmark deleted'); refresh(); },
          })),
        ),
      ));
    }
  }

  return screenShell({
    title: fmtDateShort(date),
    sub: fmtDateLong(date),
    back: () => go('#/calendar'),
    scroll,
  });
}

// Force the router to rebuild the current view after a delete. ⚠️ Re-renders in
// place — the old `#/blank` bounce pushed two history entries and broke the
// back arrow (2026-09-02, see refreshRoute()).
function refresh() {
  refreshRoute();
}

/* ================================================================== *
 * Graphs
 * ================================================================== */

// Body weight is charted through the same exercise picker rather than taking a
// fourth tab — it is the same question, a number over time, and the mode switch
// is already three wide on a phone. It sits LAST so the default chart on the
// Data screen is still a lift.
const BODY_WEIGHT_ID = '__bodyweight';

let graphChoice = { exerciseId: null, field: null };
// ⚠️ 'muscles', NOT 'trend' — Tim, 2026-08-25: the muscle map is the first tab
// and the one the Data screen opens on. It is also the mode that works with the
// least history: a single benchmark colours the map, where a line chart needs
// two points before it can draw anything. This is module-level, so it survives
// leaving the screen and comes back where you left it; 'muscles' is only the
// value the session STARTS at.
// 'muscles' | 'volume' | 'trend' | 'compare' | 'research' | 'calendar'
let graphMode = 'muscles';

/* 🆕 A BEST-LIFT ROW ON PROFILE OPENS THAT LIFT'S GRAPH (review, 2026-09-24).
 * Sets the same module state the tab and the picker set, then the caller
 * navigates to `#/graphs`. A lift with too little history to chart falls back
 * to the first chartable one, exactly as a stale choice already does. */
export function chartLift(exerciseId) {
  graphMode = 'trend';
  graphChoice = { exerciseId, field: null };
}
let compareField = null;
// exerciseId -> rep count everything is compared at. Seeded from the most
// frequently recorded rep count, then whatever the user steps it to.
// Keyed by exercise AND source, because the two sources can have different
// habitual rep counts.
const targetReps = new Map();
// exerciseId -> 'benchmark' | 'workout'. An explicit tap always wins.
const sourceChoice = new Map();

// WHICHEVER SOURCE HAS MORE DAYS TO DRAW, ties to benchmarks.
//
// Tim, 2026-08-16: *"default should be mostly workout measurements"* — the one
// part of that day's request that went unmet for three days. It used to hard
// default to benchmarks whenever any existed, so an exercise with forty logged
// sessions and two benchmarks opened on a two-point line and hid the forty.
// Most people never record a benchmark at all; the ones who do record a handful
// beside months of training.
//
// This is NOT a breach of D14. That rule is about never MIXING the two on one
// line — a benchmark is taken fresh and a workout set comes after everything
// else, so charting them together makes strength look like it swings wildly,
// and one-point-per-day silently discarded a reading. Both problems are about
// combining sources. Which single source is preselected is a different
// question, and the chips are one tap away either way.
//
// Ties go to benchmarks because a deliberate test IS the better measurement —
// this only overrules that when the other source has strictly more to show.
function pickSource(opt) {
  const chosen = sourceChoice.get(opt.id);
  if (chosen && opt.usableSources.includes(chosen)) return chosen;
  if (opt.usableSources.length < 2) return opt.usableSources[0];
  const best = opt.usableSources.reduce((a, b) =>
    ((opt.sources[b].days || 0) > (opt.sources[a].days || 0) ? b : a),
  opt.usableSources.includes('benchmark') ? 'benchmark' : opt.usableSources[0]);
  return best;
}

/**
 * The Data screen — and, since 2026-09-05, a friend's Data screen too.
 *
 * 🚨 ONE FUNCTION, TWO SUBJECTS, AND THAT IS THE POINT. Tim: *"I want it to look
 * nearly exactly like how a user views their own data section."* The literal way
 * to get that is for it to BE the same function: every pane, every empty state,
 * every caption and every control comes from here, so a friend's Volume screen
 * cannot drift from yours by a pixel or a word.
 *
 * ⚠️ THE ALTERNATIVE WAS A SECOND SET OF PANES, which is what this project keeps
 * writing warnings about — `musclePanel()` was exported on 2026-09-03 for
 * exactly this reason, and `muscleRatings(rows)` and `weeklyVolumeByMuscle(rows)`
 * grew their row parameters on the same argument. Six more store getters grew
 * one for this.
 *
 * @param {object} [opts]
 * @param {{sessions,benchmarks,bodyWeight}} [opts.rows]  somebody else's
 *   published training. Absent means mine, read from the store.
 * @param {string} [opts.subject]  whose it is, for titles and captions.
 * @param {string} [opts.tab]      which tab to open on.
 * @param {string[]} [opts.segments]  which tabs to show, by key, in this order.
 *   Absent means the default for the subject. See TAB_LABEL for why a caller
 *   should be able to say rather than be inferred.
 * @param {Function} [opts.back]   where the arrow goes; only for a friend.
 * @param {Function} [opts.down]   a DOWN arrow instead — "put this panel away".
 *   Only for a screen that arrived by rising; see the shell call at the bottom.
 * @param {Function} [opts.musclesPane]  renders the Muscles tab. A friend's map
 *   comes from their published grid and cannot be recomputed here.
 * @param {Node} [opts.musclesExtra]  appended under the Muscles pane — the
 *   friend page's "Recent workouts", which Tim asked to keep under the body.
 */
export async function GraphView(opts = {}) {
  const rows = opts.rows || null;
  const subject = opts.subject || null;
  /* 🚨 WHOSE BODY THE VOLUME FIGURE DRAWS (2026-09-07, the female figure).
   * `rows` present means this screen is showing somebody else, and their sex has
   * to come from THEIR published document — reading the account's own here would
   * draw a friend's training on the reader's body, which is the same mistake as
   * ranking her against men (fixed 2026-09-09, one screen over). So the fallback
   * is deliberately only on the own-screen branch, and a friend that publishes
   * no sex gets the default figure rather than the reader's. */
  const sex = rows ? (opts.sex || null) : (await store.getProfile()).gender;
  /* ⚠️ `benchmarkComparison()` USED TO BE READ HERE AND IS NOT ANY MORE. Bars is
   * no longer benchmarks-only — it builds its rows through `pickSource()` so a
   * lift with workout sets and no benchmarks can still be compared — and two
   * comparison builders over one screen is two answers the day either changes.
   * The store getter is left exported: it is a fair question to ask and nothing
   * about it was wrong, it just is not the only question this tab asks. */
  const [options, bwPoints, bests] = await Promise.all([
    chartableExercises(2, rows), bodyWeightSeries(rows), currentBests(rows),
  ]);

  // ONE weigh-in is enough to normalise a pull-up, where TWO are needed to draw
  // a body-weight line — different questions, so they get different thresholds
  // rather than sharing the convenient one.
  const latestBodyWeight = bwPoints.length
    ? Number(bwPoints[bwPoints.length - 1].value) || 0
    : 0;

  /* ⚠️ THE WEIGH-IN OF THE SET'S OWN DAY, not the latest one — 2026-09-13.
   * `normalizedSeries()` and `currentBests()` both resolve a body-weight lift's
   * resistance against the weigh-in nearest before the set, and this screen has to
   * ask the same question the same way or a pull-up from March is scored at
   * September's body weight. `latestBodyWeight` above is a different question — it
   * asks whether the app knows the reader's weight AT ALL, which is what decides
   * whether the lift can be charted and what the blocked caption may offer. */
  const bodyWeightOnDate = (date) => {
    let hit = null;
    for (const p of bwPoints) {
      if (!(Number(p.value) > 0) || !p.date || p.date > date) continue;
      if (!hit || p.date > hit.date) hit = p;
    }
    return hit ? Number(hit.value) : 0;
  };

  // Two weigh-ins to make a line, the same bar every exercise has to clear.
  const bwOption = bwPoints.length >= 2
    ? { id: BODY_WEIGHT_ID, name: 'Body weight', fields: ['weight'] }
    : null;
  const trendOptions = bwOption ? [...options, bwOption] : options;

  // No early return. An earlier version bailed out to a bare empty state when
  // there was nothing to chart, which took the mode switch with it and made
  // Muscles unreachable — precisely when it is the most useful thing here,
  // since it works off a single benchmark and explains what to record next.
  // Each mode now renders its own empty state inside the normal shell.
  // No mode is force-switched away from any more either. A mode with no line to
  // draw still shows where every lift stands, so bouncing the user to a
  // different tab would take away the thing they came to look at.

  // The chart owns the screen. Controls are one compact row, and the mode switch
  // lives in the header instead of a redundant "Graphs" heading.
  const top = el('div', { class: 'graph-controls' });
  const host = el('div', { class: 'graph-host' });

  /* Which tabs, and whose memory of the chosen one. ⚠️ A friend's page keeps its
   * own `mode` rather than writing the module-level `graphMode` — see dataTabs.
   * ⚠️ `opts.segments` is an explicit ask and wins; the two defaults are what
   * every existing caller already got. See TAB_LABEL for why it exists. */
  const tabs = Array.isArray(opts.segments) && opts.segments.length
    ? opts.segments.filter((k) => TAB_LABEL[k]).map((k) => [k, TAB_LABEL[k]])
    : (rows ? FRIEND_TABS : DATA_TABS);
  let mode = rows
    ? (tabs.some(([k]) => k === opts.tab) ? opts.tab : 'muscles')
    : graphMode;
  const setMode = rows ? ((k) => { mode = k; }) : ((k) => { graphMode = k; mode = k; });
  const modeSwitch = dataTabs(mode, () => render(), tabs, setMode);
  // Motion 2 · Data: whose training this is, so my first show of a pane and a
  // friend's are separate; and the pane last painted, so a tab change knows
  // which side the new pane lives on.
  const whose = rows ? `them:${subject || ''}` : 'me';
  let paintedMode = null;

  /* ---------- trend (line, all sources) ---------- */

  async function renderTrend() {
    if (!trendOptions.length) {
      setChildren(top);
      // A line needs two days. Where there is only one, the numbers still exist
      // and are worth showing — telling someone who has just logged a full
      // workout that there is "nothing to chart" reads as the app having lost
      // their data (Tim, 2026-08-17).
      setChildren(host, bestsPane(bests, 'Record a lift on two different days to draw a line.'));
      return;
    }
    if (!graphChoice.exerciseId || !trendOptions.find((o) => o.id === graphChoice.exerciseId)) {
      graphChoice = { exerciseId: trendOptions[0].id, field: trendOptions[0].fields[0] };
    }
    const opt = trendOptions.find((o) => o.id === graphChoice.exerciseId);

    const mkOption = (o) =>
      el('option', { value: o.id, text: o.name, selected: o.id === graphChoice.exerciseId });

    const picker = el('select', {
      class: 'input compact',
      'aria-label': 'What to chart',
      onChange: (e) => {
        graphChoice.exerciseId = e.target.value;
        const next = trendOptions.find((o) => o.id === e.target.value);
        graphChoice.field = next.fields[0];
        targetReps.clear();          // recompute defaults for the new exercise
        render();
      },
    },
      // Grouped only when there is something to separate — a lone group label
      // over one item is noise.
      bwOption && options.length
        ? [el('optgroup', { label: 'Exercises' }, options.map(mkOption)),
           el('optgroup', { label: 'You' }, mkOption(bwOption))]
        : trendOptions.map(mkOption),
    );

    if (opt.id === BODY_WEIGHT_ID) return renderBodyWeight(picker);

    const source = pickSource(opt);

    // Only offered when the exercise genuinely has both. No control for a
    // choice that doesn't exist (D28).
    const sourceChips = opt.usableSources.length > 1
      ? el('div', { class: 'chips tight' }, opt.usableSources.map((s) =>
          el('button', {
            class: 'chip', 'aria-pressed': String(s === source),
            text: SOURCE_LABEL[s],
            onClick: () => { sourceChoice.set(opt.id, s); render(); },
          })))
      : null;

    if (opt.sources[source].normalizable) return renderNormalized(opt, picker, source, sourceChips);

    // Everything else keeps a plain metric selector: for a weighted carry or a
    // run, the two metrics do not trade off against each other the way weight
    // and reps do, so choosing between them is a real choice.
    const fields = opt.sources[source].fields;
    if (!fields.includes(graphChoice.field)) graphChoice.field = fields[0];

    setChildren(top,
      el('div', { class: 'control-row' },
        picker,
        sourceChips,
        fields.length > 1
          ? el('div', { class: 'chips tight' }, fields.map((f) =>
              el('button', {
                class: 'chip', 'aria-pressed': String(f === graphChoice.field),
                text: FIELD_META[f].label,
                onClick: () => { graphChoice.field = f; render(); },
              })))
          : null,
      ),
    );

    if (!graphChoice.field) {
      setChildren(host, emptyState('Nothing to chart from this source',
        `No ${SOURCE_LABEL[source].toLowerCase()} recorded for this exercise yet.`));
      return;
    }

    const points = await seriesForExercise(graphChoice.exerciseId, graphChoice.field, source, rows);
    if (points.length < 2) {
      // One point is not a line, but it IS a measurement. Show it.
      const one = points[0];
      if (!one) {
        setChildren(host, emptyState('Nothing to chart from this source',
          `No ${SOURCE_LABEL[source].toLowerCase()} recorded for this exercise yet.`));
        return;
      }
      /* 🚨 THE ESTIMATE IS BUILT FROM THE SAME SOURCE AND THE SAME DAY as the
       * value printed above it. `currentBests()` was the tempting shortcut and
       * it is the wrong one here: it ranks benchmarks and workout sets together
       * on purpose, so a chart showing a workout set would have printed a max
       * computed from a benchmark and said nothing about the swap — precisely
       * the mixing Rule 4 / D14 forbids, arriving through the back door.
       *
       * ⚠️ There may be no pair to estimate from at all — a plank, a run, a
       * carry — and that is a stated outcome rather than a gap: the recording
       * and its day are still shown, and `est` simply stays null. */
      const sameDay = (await weightRepObservations(opt.id, source, rows))
        .filter((o) => o.date === one.date);
      /* 🚨 EVERY CANDIDATE GOES THROUGH setE1rm(), WHICH IS THE WHOLE FIX HERE
       * (2026-09-13, plan §2.1/§2.2/§2.8). The old walk called `e1rm(o.weight, o.reps)`
       * on the raw box: a 25-rep burnout set could win the day (D5 was not applied on
       * this tab at all), an assisted pull-up's HELP was scored as the load so more
       * help was a bigger number, and a dumbbell's per-hand weight was scored and
       * printed as if it were the whole lift. `null` back means the set cannot honestly
       * yield a maximum, and such a set simply is not a candidate — the recording and
       * its day are still shown, which is what this state is for. */
      const bw = bodyWeightOnDate(one.date);
      let top = null;
      let topEst = null;
      for (const o of sameDay) {
        const est = setE1rm(opt.exercise, o.weight, o.reps, bw ? { bodyWeight: bw } : undefined);
        if (!est) continue;
        if (!topEst || est.e1rm > topEst.e1rm) { top = o; topEst = est; }
      }
      setChildren(host, oneRecordingState({
        /* ⚠️ THIS USED TO BRANCH, AND THE REASON IT NO LONGER HAS TO IS THE
         * POINT. `fmtField` hard-coded "lbs" while the estimated max beside it
         * went through the user's unit, so this sentence could read
         * "120 lbs … ~81 kg max" — and the workaround was to bypass fmtField for
         * weight. `fmtField` was fixed at the source on 2026-09-06, so the
         * branch is gone rather than left standing as a fossil that quietly
         * says the bug is still there. */
        setText: fmtField(graphChoice.field, one.value),
        date: one.date,
        source,
        est: shownMax(topEst),
        estFrom: top
          ? `${units.withUnit(top.weight)}${topEst.perSide ? '/side' : ''} × ${top.reps} that day`
          : '',
        flags: estFlags(topEst),
      }));
      return;
    }

    // Passing the body weight changes what this can SAY, not just what it
    // computes: without it a bodyweight exercise is told "we only chart the
    // added load", which is a dead end. With it the caption can name the one
    // thing that would fix it — a weigh-in — or stay silent because there is
    // nothing to fix. `latestBodyWeight` is 0 when nobody has ever weighed in,
    // which is exactly the case that wants the actionable wording.
    const blocked = normalizeBlockedReason(opt.exercise, { bodyWeight: latestBodyWeight });
    const plot = el('div', { class: 'chart-wrap' });
    setChildren(host,
      plot,
      el('div', { class: 'chart-foot' },
        summaryStats(points, graphChoice.field),
        graphChoice.field === 'weight' && opt.loadType
          ? el('div', { class: 'chart-caption' }, loadBadge(opt.loadType),
              el('span', { text: `weight shown is ${LOAD_LABEL[opt.loadType]}` }))
          : null,
        blocked
          ? el('div', { class: 'chart-caption' },
              el('span', { text: `Not compared at a fixed rep count — ${blocked}.` }))
          : null,
      ),
    );
    fillChart(plot, points, graphChoice.field, null, axisUnit(graphChoice.field),
      { key: `${whose}|${graphChoice.exerciseId}|${graphChoice.field}|${source}` });
  }

  /* ---------- rep-normalised trend (weight + reps exercises) ---------- */

  async function renderNormalized(opt, picker, source, sourceChips) {
    const key = opt.id + '|' + source;
    let target = targetReps.get(key);
    if (target == null) {
      target = clampReps(await defaultTargetReps(opt.id, source, rows)) || 10;
      targetReps.set(key, target);
    }

    setChildren(top,
      el('div', { class: 'control-row' },
        picker,
        sourceChips,
        el('div', { class: 'rep-target' },
          miniStepper({
            value: target,
            min: MIN_TARGET_REPS,
            max: MAX_TARGET_REPS,
            label: 'reps',
            onChange: (v) => { targetReps.set(key, v); render(); },
          }),
          el('span', { class: 'rep-target-label', text: 'reps' }),
        ),
      ),
    );

    const points = await normalizedSeries(opt.id, target, source, rows);
    /* ⚠️ READ DEFENSIVELY. `dropped` and `droppedMaxReps` are named properties hung on
     * the returned ARRAY (store.js), so an older cached module, a friend's rows built
     * by a build that predates them, or any future caller handing back a plain list
     * leaves them undefined — and `undefined` must mean "nothing to say", not NaN on
     * the screen. */
    const droppedSets = Number(points && points.dropped) || 0;
    const droppedNote = droppedSets
      ? `${droppedSets} set${droppedSets === 1 ? '' : 's'} over ${MAX_EVIDENCE_REPS} reps `
        + `${droppedSets === 1 ? "isn't" : "aren't"} used here.`
      : '';

    if (points.length < 2) {
      const p = points[0];
      /* ⚠️ THE SET AS IT WAS RECORDED, NOT THE NORMALISED VALUE. Every point on
       * this chart is a weight restated at the target rep count, and for a set
       * that was not performed at that count the restated weight is itself an
       * estimate. With one point there is nothing to compare it against, so
       * printing it would be an estimate standing in for the measurement —
       * Rule 5 the wrong way round. `p.weight × p.reps` is what was lifted; the
       * estimated max beside it is the derived number, and it is labelled.
       *
       * 🔄 ONE EXCEPTION SINCE 2026-09-13 (plan §2.1): a body-weight lift. There
       * `p.weight` is the contents of the box — 0 for a plain pull-up, and the HELP
       * on an assist machine — so "0 lbs × 8" was the one case where printing the
       * logged number told the reader less than nothing. `p.load` is the resistance
       * the chart actually plots for that point, and `flags` names it in words rather
       * than letting it pass as a weight somebody put on a bar.
       *
       * ⚠️ AND THE MAX COMES OFF THE POINT, NOT OFF A SECOND CALCULATION. `p.rank`
       * is the total `setE1rm()` produced in the store, with the weigh-in of the set's
       * own day; re-deriving it here from `p.weight` was the old `e1rm(p.weight, p.reps)`
       * and it was a different number for every dumbbell and every pull-up. */
      setChildren(host, p
        ? oneRecordingState({
            setText: p.bodyIncluded
              ? `${units.withUnit(p.load)} × ${p.reps}`
              : `${units.withUnit(p.weight)}${p.perSide ? '/side' : ''} × ${p.reps}`,
            date: p.date,
            source,
            est: shownMax({ perSide: p.perSide, e1rm: p.rank }),
            estFrom: 'that set',
            flags: estFlags(p),
            dropped: droppedNote,
          })
        : emptyState('Nothing to chart from this source',
            `No ${SOURCE_LABEL[source].toLowerCase()} with both a weight and a rep count `
            + 'recorded for this exercise yet.'
            /* 🚨 "NOTHING RECORDED" WOULD BE A LIE WHEN THE SETS EXIST AND WERE
             * REFUSED. A lifter whose only pulldowns are 20-rep burnout sets has
             * recorded plenty; the app declined to read a maximum off any of it, and
             * saying which of the two happened is the difference between "log
             * something" and "log a heavier set". */
            + (droppedNote ? ` ${droppedNote}` : '')));
      return;
    }

    const measured = points.filter((p) => p.actual).length;
    const conf = repConfidence(target);
    const plot = el('div', { class: 'chart-wrap' });

    setChildren(host,
      plot,
      el('div', { class: 'chart-foot' },
        summaryStats(points, 'weight', true, true, target),
        el('div', { class: 'chart-caption' },
          opt.loadType ? loadBadge(opt.loadType) : null,
          el('span', { class: 'pt-key' }),
          el('span', {
            // 🔄 ~~` · total`~~ — the badge in front of this line already says it (review 2026-09-24).
            text: `${SOURCE_LABEL[source]} only · ${measured} measured at ${target} reps · rest estimated`,
          }),
        ),
        /* 🚨 WHAT THE CHART REFUSED TO DRAW IS SAID ON THE CHART — 2026-09-13, plan
         * §2.2. D5 is enforced in `normalizedSeries()` now, so a 25-rep burnout set no
         * longer becomes a 189.7 lb point that beats a real 205 × 5 on the same day.
         * But a set vanishing without a word is its own fault: a lifter who logged
         * three sets and sees two points reads it as data loss, and the one thing
         * they could do about it — take a heavier set to a lower rep count — is
         * exactly what the sentence implies.
         *
         * ⚠️ IT IS A SEPARATE CAPTION FROM THE WARNING BELOW, AND THE TWO ARE NOT THE
         * SAME CLAIM. That one is about the rep count the reader chose on the stepper
         * ("estimates get looser above 10 reps"); this one is about the SETS the app
         * would not read. The audit found the target warning standing in for both,
         * which meant a chart at 8 reps built from three 25-rep sets carried no
         * warning at all (plan §2.2). Plain, not `warn`: nothing here is wrong. */
        droppedNote
          ? el('div', { class: 'chart-caption' }, el('span', { text: droppedNote }))
          : null,
        /* 🔄 ~~"Estimates above 15 reps are unreliable."~~ and its "?" — deleted
         * 2026-09-23 (Tim: "whatever you think for all"). It needed a target of 16
         * and MAX_TARGET_REPS is 15, so it never had a reader. */
        conf !== 'good'
          ? el('div', { class: 'chart-caption warn' },
              el('span', { text: 'Estimates get looser above 10 reps.' }))
          : null,
      ),
    );
    // The line is the weight for `target` reps, and the axis now says so (review 2026-09-24).
    // Keyed without the rep target: stepping 5 → 6 reps redraws the same lift, not a new line.
    fillChart(plot, points, 'weight', null, `${units.units()} for ${target} reps`,
      { key: `${whose}|${opt.id}|norm|${source}` });
  }

  /* ---------- body weight ---------- */

  // No sources to choose between and nothing to normalise, so the control row
  // is just the picker and the chart gets the rest of the screen (Rule 3).
  function renderBodyWeight(picker) {
    setChildren(top, el('div', { class: 'control-row' }, picker));

    const days = dayGap(bwPoints[0].date, bwPoints[bwPoints.length - 1].date);
    const plot = el('div', { class: 'chart-wrap' });
    setChildren(host,
      plot,
      el('div', { class: 'chart-foot' },
        // Direction is deliberately NOT judged here. Gaining is the goal for one
        // person and losing it for the next, and nothing has ever asked which —
        // colouring a gain red would be the app inventing an opinion it has no
        // basis for. Every point is a real weigh-in, so every point keeps a
        // marker (Rule 5); nothing here is estimated.
        // Last `false`: a weigh-in keeps its decimal — 0.6 lb is real on a scale.
        summaryStats(bwPoints, 'weight', false, false),
        el('div', { class: 'chart-caption' }, el('span', {
          text: `${bwPoints.length} weigh-ins over ${days} day${days === 1 ? '' : 's'} · one per day, `
            + 'the last one that day wins',
        })),
      ),
    );
    fillChart(plot, bwPoints, 'weight', 'Body weight over time', units.units(), { key: `${whose}|bw` });
  }

  /* ---------- compare (paired bars) ---------- */

  /**
   * Where each lift started and where it is now — ONE SOURCE PER LIFT.
   *
   * 🚨 IT USED TO BE BENCHMARKS ONLY, AND THAT LEFT THE TAB BLANK FOR ALMOST
   * EVERYBODY. `benchmarkComparison()` needs the same exercise benchmarked on
   * two different days; most people never record a benchmark at all, so Bars
   * fell through to bestsPane() while the app held months of workout sets that
   * answer exactly the question the screen asks. docs/direction.md §3.1 — a
   * clearly-labelled best-effort number beats a blank.
   *
   * 🚨 ONE SOURCE PER ROW, AND THE ROW SAYS WHICH (Rule 4 / D14). A row whose
   * "First" is a benchmark and whose "Now" is a mid-workout set is the mixing
   * that rule exists to stop: a benchmark is taken fresh and a workout set comes
   * after everything else the session did, so the pair would read as strength
   * swinging when nothing had happened but a change of measuring instrument.
   * The guarantee here is structural rather than a check — every row is built
   * from ONE call to `seriesForExercise`/`normalizedSeries` with an explicit
   * `source`, and those never return the other one's readings. A lift whose
   * picked source cannot supply two days is dropped rather than patched from
   * the other; the source is then named on the row itself.
   *
   * ⚠️ WHICH SOURCE IS `pickSource()` — the Graph's own picker, not a second
   * rule. Whichever has more days to draw, ties to benchmarks, and an explicit
   * tap on the Graph's source chips wins here too. Two tabs reading one body of
   * data must not disagree about which half of it they are reading.
   */
  async function sourcedComparison() {
    // Fixed order, so the field chips do not reshuffle with whatever the walk
    // happened to see first.
    const FIELD_ORDER = ['weight', 'reps', 'time', 'distance'];
    const byField = {};
    const covered = new Set();

    const mkRow = (opt, src, pts, atReps) => {
      const first = pts[0], last = pts[pts.length - 1];
      return {
        id: opt.id,
        name: opt.name,
        loadType: opt.loadType,
        source: src,
        atReps,
        // Only a normalised series has anything to be estimated ABOUT: a raw
        // field is the number that was written down.
        startActual: atReps ? first.actual !== false : true,
        nowActual: atReps ? last.actual !== false : true,
        start: first.value,
        startDate: first.date,
        now: last.value,
        nowDate: last.date,
        delta: last.value - first.value,
        pct: first.value === 0 ? null : ((last.value - first.value) / Math.abs(first.value)) * 100,
        count: pts.length,
      };
    };

    // Everything one source can say about one exercise. Returns [] rather than
    // reaching for the other source — that decision belongs to the caller, and
    // it is the decision that keeps a row unmixed.
    const fromSource = async (opt, src) => {
      const s = opt.sources[src];
      if (!s) return [];
      const out = [];

      if (s.normalizable) {
        // The same rep target the Graph is using for this exercise and source,
        // seeded from the modal rep count the first time either tab asks.
        const key = opt.id + '|' + src;
        let target = targetReps.get(key);
        if (target == null) {
          target = clampReps(await defaultTargetReps(opt.id, src, rows)) || 10;
          targetReps.set(key, target);
        }
        const pts = await normalizedSeries(opt.id, target, src, rows);
        if (pts.length >= 2) out.push(['weight', mkRow(opt, src, pts, target)]);
      }

      for (const f of s.fields) {
        // Once weight is compared at a fixed rep count, the raw weight and the
        // bare rep count are each half of a result — "reps went 10 → 4" is not
        // an answer. The same suppression `benchmarkComparison()` makes.
        if (s.normalizable && (f === 'weight' || f === 'reps')) continue;
        const pts = await seriesForExercise(opt.id, f, src, rows);
        if (pts.length >= 2) out.push([f, mkRow(opt, src, pts, null)]);
      }
      return out;
    };

    for (const opt of options) {
      // Picked source first; the other usable one only if the picked one has
      // nothing to say at all. Never both — see the block comment.
      const picked = pickSource(opt);
      const order = [picked, ...opt.usableSources.filter((s) => s !== picked)];
      for (const src of order) {
        const built = await fromSource(opt, src);
        if (!built.length) continue;
        for (const [f, row] of built) {
          if (!byField[f]) byField[f] = [];
          byField[f].push(row);
          covered.add(row.id);
        }
        break;
      }
    }

    // Biggest movers first — the chart's job is to show change.
    for (const f of Object.keys(byField)) byField[f].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

    return {
      fields: FIELD_ORDER.filter((f) => byField[f]),
      byField,
      // Lifts the app holds a number for and still cannot compare: one recorded
      // day. Counted off `bests`, which is every lift with anything at all.
      pending: (bests || []).filter((b) => !covered.has(b.id)).length,
    };
  }

  /* ⚠️ REBUILT ONLY WHEN THE SOURCE OR REP-TARGET CHOICES HAVE MOVED. Those are
   * module-level maps the Graph tab writes to, so a cache with no key goes stale
   * the moment somebody taps a source chip and comes back — and rebuilding on
   * every field-chip tap walks every exercise again for a list that cannot have
   * changed. The signature is taken AFTER the build because the build itself
   * seeds `targetReps`; taking it before guarantees a miss on the next call. */
  let compareCache = null;
  const compareSig = () => JSON.stringify([[...sourceChoice], [...targetReps]]);

  async function renderCompare() {
    if (!compareCache || compareCache.key !== compareSig()) {
      const data = await sourcedComparison();
      compareCache = { key: compareSig(), data };
    }
    const cmp = compareCache.data;

    if (!cmp.fields.length) {
      setChildren(top);
      setChildren(host, bestsPane(bests,
        'Record a lift on two different days to draw a bar.'));
      return;
    }
    if (!compareField || !cmp.fields.includes(compareField)) compareField = cmp.fields[0];
    const barRows = cmp.byField[compareField];

    /* 🔄 ~~the First/Latest legend~~ — DROPPED 2026-09-27 (screens SC-12): every
     * row already labels its two bars Start and Now, and the legend called them
     * something else. */
    setChildren(top,
      cmp.fields.length > 1
        ? el('div', { class: 'control-row' },
          el('div', { class: 'chips tight' }, cmp.fields.map((f) =>
            el('button', {
              class: 'chip', 'aria-pressed': String(f === compareField),
              text: FIELD_META[f].label,
              onClick: () => { compareField = f; render(); },
            }))))
        : null,
    );

    const anyNormalized = barRows.some((r) => r.atReps);
    const usedSources = [...new Set(barRows.map((r) => r.source))];
    // 🆕 SC-12: a row names its source only when the list MIXES sources. When
    // every row is from one, the caption says it once for all of them.
    const bars = barChart(barRows, compareField, { sourcePerRow: usedSources.length > 1 });
    growBars(bars, '.bar-track > .bar', `${whose}|bars`);
    setChildren(host,
      bars,
      el('div', { class: 'chart-foot' },
        el('div', { class: 'chart-caption help-line' },
          el('span', {
            // ⚠️ THE CAPTION SAYS THE RULE, THE ROW SAYS THE ANSWER. When every
            // row happens to come from one source the caption can state it
            // outright; when they differ, the only honest sentence up here is
            // that no row mixes them, and the label on each row carries which.
            text: (usedSources.length === 1
              ? `${SOURCE_LABEL[usedSources[0]]} only`
              : 'One source per lift, never mixed — each row says which')
              + (cmp.pending ? ` · ${cmp.pending} more need a second recorded day` : ''),
          }),
          // W P1: how to read "@N reps" and a faded bar is WHY, so it is behind the ?.
          anyNormalized
            ? helpDot('@N reps = weight compared at that rep count. Faded bars are estimated.',
              { label: 'How to read these bars', title: 'Bars' })
            : null),
      ),
    );
  }

  async function render() {
    // Indexed off the shared list, so adding or reordering a segment cannot
    // leave the selected state pointing at the wrong one.
    modeSwitch.querySelectorAll('.seg').forEach((b, i) =>
      b.setAttribute('aria-selected', String(tabs[i][0] === mode)));
    /* Muscles is the one mode with a side panel on a wide screen, so it is the
     * one mode that lays out as a row. The class carries that; the CSS decides
     * at which width it actually applies.
     *
     * 🚨 AND A FRIEND'S MAP MUST NOT TAKE THAT CLASS — 2026-09-09, Tim: *"right
     * now viewing another person's profile (specifically on a laptop) is a
     * mess."* It was, and this line was the whole of it. `is-muscles` makes the
     * host a ROW at 860px, which is right for the two children your own map puts
     * in it (the figure and its panel) and catastrophic for the SEVEN a friend's
     * page does — their face, the map, their body weight, two headings, their
     * recent workouts and the disconnect footer all became columns side by side,
     * each squeezed to a word or two wide, with the workouts running off the
     * right-hand edge behind a horizontal scrollbar.
     *
     * ⚠️ THE SIDE-BY-SIDE LAYOUT IS NOT LOST, it moved INSIDE the pane where the
     * two things that belong beside each other are: `.map-split` in
     * views-social.js. The host is a plain column either way, which is what a
     * page of stacked sections has always wanted. */
    host.classList.toggle('is-muscles', mode === 'muscles' && !opts.musclesPane);
    host.classList.toggle('is-shared-muscles', mode === 'muscles' && Boolean(opts.musclesPane));
    // Volume lays out like Muscles on a laptop (figure | list); the CSS decides the width.
    host.classList.toggle('is-volume', mode === 'volume');
    if (mode === 'muscles') {
      /* 🚨 A FRIEND'S MAP IS NOT `muscleGroupsPane` WITH ROWS, AND CANNOT BE.
       * Their percentile was computed on THEIR device against their body weight
       * and age, neither of which is in a published document — that is the whole
       * design (js/shared-map.js). So the friend page hands in its own renderer,
       * which reads the published grid, rather than this screen recomputing a
       * number it does not have the inputs for. */
      if (opts.musclesPane) await opts.musclesPane(host, top);
      else await muscleGroupsPane(host, top);
      /* ⚠️ APPENDED, NOT A SIXTH TAB. Tim asked for the friend page's recent
       * workouts to stay "below that user's body view as it is now" — it is the
       * list you scroll to after looking at their map, and promoting it to a tab
       * would put it behind one more decision than it deserves. */
      if (opts.musclesExtra) host.append(opts.musclesExtra);
    } else if (mode === 'volume') {
      await renderVolumePane(host, top, { rows: rows && rows.sessions, subject, sex });
    } else if (mode === 'compare') await renderCompare();
    else if (mode === 'research') await renderResearchPane(host, top);
    else if (mode === 'calendar') await renderCalendarPane(host, top, { rows, subject });
    else await renderTrend();

    /* 🆕 MOTION 2 · DATA — the pane that just painted. A CHANGE OF TAB slides the
     * new pane in from the side its tab sits on (Bars is right of Graph, so it
     * comes from the right), every time: that is travel, and it says where you
     * went. The pane's own arrival — its rows, numbers, bars — plays once per
     * session through `arrivePane` (js/motion.js). A chip tap or a reload of
     * the same pane moves nothing. The first paint is the screen's own arrival. */
    const was = paintedMode;
    paintedMode = mode;
    if (was !== null && was !== mode && host.isConnected) {
      const idx = (k) => tabs.findIndex(([t]) => t === k);
      slideIn([top, host], Math.sign(idx(mode) - idx(was)) || 1);
    }
    if (host.isConnected) arrivePane(host, `data:${whose}:${mode}`);
  }

  await render();

  /* 🆕 MY DATA TAB REACHED BY A LINK WEARS A BACK ARROW FOR THAT VISIT — overhaul
   * I-8a (Profile's best lift → Data: back lands on Profile). The router stamps
   * the visit (`arrivedByLink()` in ui.js); a tab tap leaves the profile button.
   * The arrow goes back through history; with none, it simply stays put. */
  const linkBack = !rows && !opts.back && arrivedByLink() ? () => {} : null;

  return screenShell({
    // A friend's page is a fullscreen view with a back arrow and their name in
    // the title; my own is a nav-level screen whose header IS the tab bar.
    profile: !rows && !linkBack,
    noNav: Boolean(rows),
    back: opts.back || linkBack,
    /* 🆕 …OR A DOWN ARROW, SINCE 2026-09-16. A friend's data screen is PULLED UP
     * over their profile now (Tim: *"similar to how the 'record' screen is
     * pulled up … then if the user clicks the arrow again, it brings them back
     * to the profile menu for that user"*), and `down` is the third slot in
     * `screenShell` for exactly that: it means "put this panel away" rather than
     * "go back", so it lands on that person's profile whatever route the reader
     * arrived by — a deep link and a reload included. ⚠️ Passed straight
     * through: this screen does not decide which of the two arrows it wears, the
     * door that opened it does, and `screenShell` prefers `back` when both are
     * given, so a caller supplying only `down` gets only `down`. */
    down: opts.down,
    title: rows ? subject : modeSwitch,
    top: rows ? el('div', {}, modeSwitch, top) : top,
    scroll: host,
  });
}

/* ---- draw the line chart at the pixel size of its container ---- */

let chartObserver = null;

// ⚠️ EXPORTED SINCE 2026-09-03 so a friend's graph is drawn by the same
// measured-SVG chart as yours, gridlines, markers, hover readout and all —
// rather than by a second, thinner chart that would have to be kept in step
// with this one forever. Rule 5's marker rule lives inside it.
/**
 * @param {string} [axisTitle]  what the y-axis measures, in the reader's unit —
 *   "lbs for 5 reps" (review 2026-09-24). Printed above the axis; see `lineChart`.
 */
export function fillChart(host, points, field, label, axisTitle = null, opts = {}) {
  let lastW = 0, lastH = 0;
  // 🆕 Motion 2 · Data: `opts.key` names the series. The line draws itself in
  // the FIRST time that series is shown this session, on its first draw only —
  // a resize or a rotation redraws it finished.
  let firstDraw = true;

  const draw = () => {
    const w = Math.round(host.clientWidth);
    const h = Math.round(host.clientHeight);
    if (w < 60 || h < 60) return;          // not laid out yet
    if (w === lastW && h === lastH) return; // nothing changed
    lastW = w; lastH = h;
    const svg = lineChart(points, field, w, h, label, axisTitle);
    setChildren(host, svg);
    const wasFirst = firstDraw;
    firstDraw = false;
    if (wasFirst && opts.key && motionAllowed() && host.isConnected && inViewport(svg)
      && firstShow(`line:${opts.key}`)) drawIn(svg);
  };

  // The observer is the reliable trigger — it fires once the element is in the
  // document and again on rotation or resize. The rAF just avoids a blank frame.
  if (chartObserver) chartObserver.disconnect();
  requestAnimationFrame(draw);
  if (typeof ResizeObserver !== 'undefined') {
    chartObserver = new ResizeObserver(draw);
    chartObserver.observe(host);
  }
}

/* ---- where every lift stands right now ---- */
//
// Both chart modes need the same thing recorded on two different days before
// they can draw anything, which left a new user staring at "Nothing to chart
// yet" while the app held every number they had entered. This is what fills
// that space instead: one row per exercise, best effort, how long ago.
//
// It is a list rather than a chart on purpose. There is no trend in a single
// recording, and drawing one would be inventing a shape out of one point —
// Rule 5, an inference must never look like a measurement.
/* ---- what KIND of number the "~max" is, in words ---- */
//
// 🚨 THE FLAGS COME FROM THE STORE; THIS ONLY TRANSLATES THEM (2026-09-13, plan §2.1).
// `currentBests()` and `normalizedSeries()` both now return `perSide`, `bodyIncluded`
// and `assist` beside every scored set, because the number they hand over is not always
// the number in the weight box: a dumbbell max is per hand, a pull-up's max includes the
// body that lifted it, and an assist machine's box holds the HELP. Until today the screen
// printed one figure for all three and a reader had no way to tell them apart — a
// 110 lb assisted pull-up read as though 110 lb had been on a stack.
//
// ⚠️ IT LABELS, IT DOES NOT COMPUTE. There is no second arithmetic here and there must
// not be: inventing a "stack weight" from the resistance would need the machine's gearing,
// which nobody has. The rule is Rule 5 in its narrow form — say what the number on the
// screen IS, and never produce one that is not already there.
//
// ⚠️ ASSIST IS TESTED FIRST because an assisted lift is ALSO `bodyIncluded`; the help is
// the more surprising half and the one that used to be scored backwards.
// Read defensively: a row built before these fields existed has none of them.
function estFlags(r) {
  if (!r) return '';
  if (r.assist) return 'the resistance you carried, not the weight on the stack';
  if (r.bodyIncluded) return 'body weight included';
  if (r.perSide) return 'per side';
  return '';
}

function bestsPane(bests, intro) {
  if (!bests || !bests.length) {
    return emptyState(
      'Nothing recorded yet',
      'Log a workout or record a benchmark and your numbers will appear here.',
      el('button', { class: 'btn primary', text: 'Record a benchmark', onClick: () => go('#/benchmark') }),
    );
  }

  /* ⚠️ THE EXPLANATIONS ARE COLLECTED AND SAID ONCE, UNDER THE LIST. Each row already
   * carries the short flag ("body weight included") that says what ITS number is; the
   * paragraph a reader needs in order to trust an assisted machine's figure — that the
   * box holds the help and the max is what was left to carry — is the same paragraph on
   * every such row, and repeating it twelve times would bury the list it explains.
   * Offered only when a row on THIS screen actually has the property. */
  const anyAssist = bests.some((b) => b.assist);
  const droppedRows = bests.filter((b) => Number(b.dropped) > 0).length;

  return el('div', { class: 'bests' },
    el('div', { class: 'field-help', text: intro }),
    el('div', { class: 'bests-list' },
      ...bests.map((b) => el('div', { class: 'best-row' },
        el('div', { class: 'best-main' },
          el('div', { class: 'best-name', text: b.name }),
          el('div', { class: 'best-sub' },
            b.muscle || '',
            b.muscle ? ' · ' : '',
            b.days === 0 ? 'today' : b.days === 1 ? 'yesterday' : `${b.days} days ago`,
            b.sessions > 1 ? ` · ${b.sessions} days recorded` : '',
            b.best.source === 'benchmark' ? ' · benchmarked' : '',
            /* The flag rides the SUB-LINE rather than the number column. `.best-nums`
             * is `flex: none`, so a phrase there widens it and squeezes the exercise
             * name out of `.best-main`; the sub-line is the flexible half and already
             * the row's list of qualifiers. */
            b.e1rm && estFlags(b) ? ` · ${estFlags(b)}` : '',
          ),
        ),
        el('div', { class: 'best-nums' },
          el('div', { class: 'best-set mono', text: bestSetText(b) }),
          // The estimated max is the comparable number across rep counts, and it
          // is explicitly labelled an estimate so it cannot be read as a lift
          // that was actually performed.
          //
          // ⚠️ ROUNDED IN THE READER'S UNIT (plan §2.7). `withUnit(Math.round(lb))`
          // rounded the pounds and converted afterwards, so 210.59 lb printed as
          // "95.7 kg" where the figure is 95.5 — a tenth of a kilo invented by the
          // order of two operations. An estimate has no decimals worth keeping;
          // `withUnitRounded` drops them where the number is read.
          b.e1rm
            ? el('div', { class: 'best-e1rm mono', text: `~${units.withUnitRounded(b.e1rm)} max` })
            : null,
        ),
      ))),
    // 🔄 words P1 (2026-09-27): shortened; the assisted-machine reading is WHY
    // the number goes up as the help comes down, so it sits behind the ?.
    el('div', { class: 'help-line' },
      el('span', { class: 'field-help', text:
        'Best effort per lift. "~max" is estimated from reps.'
        /* 🚨 D5, SAID RATHER THAN SILENT. A 25-rep burnout set used to produce the "~max"
         * on this list — 135 × 25 printed "~258 max" over a real 205 × 5. It is refused
         * now, and a reader who remembers logging that set is owed the reason: the sets
         * are still recorded, they are just not evidence of a maximum. */
        + (droppedRows
          ? ` Sets over ${MAX_EVIDENCE_REPS} reps are not used for a max — they measure `
            + `stamina more than strength. ${droppedRows === 1 ? 'One lift has' : `${droppedRows} lifts have`} `
            + 'sets left out that way.'
          : '') }),
      anyAssist
        ? helpDot('On an assisted machine the box holds the help, so the max shown is the '
          + 'resistance you carried — it goes UP as the help comes down.',
        { label: 'Why an assisted max goes up', title: 'Assisted machines' })
        : null),
  );
}

function bestSetText(b) {
  const s = b.best;
  /* 🚨 A BODY-WEIGHT LIFT'S BOX IS NOT ITS LOAD — 2026-09-13, plan §2.1. A plain pull-up
   * logs nothing in the weight field, so this printed "—" beside a real "~180 lbs max";
   * an assisted one logs the HELP, so it printed "70 lbs × 8" for a set that resisted
   * 110. `load` is the total the store scored the set at — the same number the rating
   * pipeline and the rep-normalised chart use — and the row's flag says in words that
   * the body is in it. Only when the store actually scored this set: `load` is null on a
   * row picked by eye, and then the logged number is all there is and is shown as such. */
  if (b.bodyIncluded && b.load > 0 && s.reps >= 1) {
    return `${units.fmtWeight(b.load)} × ${s.reps}`;
  }
  // loadType is a property of the EXERCISE, not of the set — reading it off the
  // set silently dropped "/side" from every dumbbell lift.
  if (s.weight > 0 && s.reps >= 1) {
    return `${units.fmtWeight(s.weight)}${b.loadType === 'per_side' ? '/side' : ''} × ${s.reps}`;
  }
  if (s.time > 0) return fmtTime(s.time) + (s.distance > 0 ? ` · ${trimNum(s.distance)} mi` : '');
  if (s.distance > 0) return `${trimNum(s.distance)} mi`;
  if (s.weight > 0) return units.fmtWeight(s.weight);
  return '—';
}

/* ---- one recording: the number, not a blank ---- */
//
// 🚨 A SINGLE RECORDING IS A MEASUREMENT, AND BOTH CHART BRANCHES USED TO THROW
// IT AWAY. "One recording so far" and "Only one data point" printed an empty
// pane while the app was holding the weight, the reps and the day it was lifted
// — the same fault bestsPane() was written for in 2026-08-17, surviving one
// level further in. docs/direction.md §3.1: *"something is always better than
// nothing"*, with the half Tim kept being *"have a way to be upfront about it"*.
//
// 🛑 STILL NO LINE, AND NO TREND THROUGH ONE POINT. Drawing a shape out of one
// reading invents the shape — Rule 5, an inference must never look like a
// measurement — so this is text, and it says so out loud rather than leaving
// the absence of a chart to imply it.
//
// ⚠️ THE ESTIMATE IS LABELLED THE WAY bestsPane() LABELS ONE: the tilde, the
// word estimate, and the set the model was fed named beside it. `estFrom` is
// required rather than optional for that reason — an estimated max whose input
// is not on the screen is indistinguishable from one the app made up.
//
// ⚠️ AND `source` IS NAMED ON IT. The caller has already picked one source and
// this number came from that source alone; saying which is what keeps it from
// reading as "your best, from everywhere" (Rule 4 / D14).
//
// ⚠️ `flags` AND `dropped` ARE OPTIONAL AND ARRIVE PRE-WORDED — 2026-09-13, plan
// §2.1/§2.2. `flags` says what KIND of number the max is (estFlags(): per side, body
// weight included, the resistance rather than the stack); `dropped` says how many sets
// the app refused to read a maximum from. Both are strings rather than data because
// the two callers know different amounts: the raw-field branch has no rep gate to
// report at all, and passing it a count it cannot have would invite a zero on screen.
function oneRecordingState({ setText, date, source, est, estFrom, flags = '', dropped = '' }) {
  return emptyState(
    'One recording so far',
    `${setText} on ${fmtDateShort(date)}, from ${SOURCE_LABEL[source].toLowerCase()}.`
      // ⚠️ ROUNDED IN THE READER'S UNIT, not in pounds and then converted — see the
      // note in bestsPane() and units.js `withUnitRounded`.
      + (est ? ` Estimated max ~${units.withUnitRounded(est)}${flags ? ` (${flags})` : ''}.` : ''),
    el('div', { class: 'field-help', text:
      (est ? `The "~" max is an estimate from ${estFrom}, not a weight you have lifted. ` : '')
      + (dropped ? `${dropped} ` : '')
      + "One point isn't a trend. Record it again another day." }),
  );
}

/* ---- a charted number, in the reader's own unit ---- */
//
// 🚨 THE BARS AND THE SUMMARY PRINTED RAW POUNDS TO A KILOGRAM READER — found
// 2026-09-13 while fixing the round-then-convert fault (plan §2.7), and it is the
// older and larger half of the same family. The line chart's axis was converted on
// 2026-09-06 with the note "nothing was wrong with the chart except the words down its
// left-hand side"; these two were missed in that pass. Every value on this screen is
// pounds (units.js: pounds are the only thing stored), so a reader on kg saw their
// bench start at 185 and finish at 205 while the set list, the muscle panel and the
// record screen all said 84 and 93.
//
// ⚠️ NEITHER SITE PRINTS A SUFFIX, WHICH IS WHY IT SURVIVED. There was no "lb" to be
// wrong — just a bare number under "Start", agreeing with nothing else in the app.
// `toDisplay` is a pure scale, so nothing about the bar lengths, the deltas or the
// percentages moves: those are ratios, and a ratio has no unit.
//
// ⚠️ WEIGHT ONLY. Reps are a count, miles are miles, and `fmtTime` owns seconds — a
// blanket conversion would have turned a 3-mile run into 1.36 of something.
const shownValue = (field, v) =>
  (field === 'weight' ? Math.round(units.toDisplay(v) * 100) / 100 : Math.round(v * 100) / 100);

/* ---- paired horizontal bars: where a lift started, where it is now ---- */

function barChart(rows, field, { sourcePerRow = true } = {}) {
  // A guard, not a screen anybody should reach: renderCompare() falls back to
  // bestsPane() when there is nothing to compare, because a list of where every
  // lift stands is worth more than a sentence about what to record next.
  if (!rows || !rows.length) {
    return emptyState('Nothing to compare yet',
      // ⚠️ RE-SHAPED, NOT HIDDEN — an empty state is an instruction, and an
      // instruction is WHAT. `emptyState()` takes a string in any case.
      'Record it on two different days to see it here.');
  }

  const max = Math.max(...rows.flatMap((r) => [r.start, r.now])) || 1;
  // Weights are whole numbers in the reader's unit, like every other estimate in
  // the app (`units.fmtRounded`) — the bars printed "374.45" and "+144.45".
  const fmt = (v) => (field === 'time' ? fmtTime(v)
    : field === 'weight' ? units.fmtRounded(v)
      : trimNum(shownValue(field, v)));
  const judged = field !== 'time';

  const bar = (kind, value, label, estimated) =>
    el('div', { class: 'bar-line' },
      el('span', { class: 'bar-tag', text: label }),
      el('div', { class: 'bar-track' },
        el('div', {
          class: 'bar ' + kind + (estimated ? ' est' : ''),
          style: `width:${Math.max(2, (value / max) * 100)}%`,
          // Motion 2 · Data: these bars grow on a spring (`growBars`), so the
          // route-level width fill in js/motion.js is told to leave them alone.
          dataset: { mSeen: '1' },
        })),
      el('span', { class: 'bar-val mono' + (estimated ? ' est' : ''), text: fmt(value) }),
    );

  return el('div', { class: 'bars' },
    rows.map((r) => {
      const cls = !judged || r.delta === 0 ? '' : r.delta > 0 ? ' up' : ' down';
      const sign = r.delta > 0 ? '+' : r.delta < 0 ? '−' : '';
      return el('div', { class: 'bar-row' },
        el('div', { class: 'bar-head' },
          el('span', { class: 'bar-name', text: r.name }),
          /* 🚨 WHICH SOURCE THIS ROW IS, ON THE ROW (Rule 4 / D14). Both bars in
           * a row are always from one source, and the list as a whole may hold
           * rows from either — so the fact has to travel with the row rather
           * than sit in one caption underneath the lot of them.
           *
           * ⚠️ IT WEARS `.bar-reps` RATHER THAN A CLASS OF ITS OWN. That class
           * is the head's small faint qualifier slot; a new one would be a
           * visual change nobody asked for, and this needs the styling that is
           * already there, not a new look. */
          r.source && sourcePerRow ? el('span', { class: 'bar-reps', text: SOURCE_LABEL[r.source] }) : null,
          r.atReps ? el('span', { class: 'bar-reps mono', text: `@${r.atReps} reps` }) : null,
          el('span', { class: 'bar-delta mono' + cls, text: `${sign}${fmt(Math.abs(r.delta))}${r.pct === null ? '' : ` · ${r.delta > 0 ? '+' : ''}${r.pct.toFixed(0)}%`}` }),
        ),
        bar('start', r.start, 'Start', r.startActual === false),
        bar('now', r.now, 'Now', r.nowActual === false),
      );
    }),
  );
}

/* ================================================================== *
 * Motion 2 · Data — 2026-09-25, docs/motion2-plan.md package D.
 *
 * Tim: *"Put professional level annimation and physics into this cite. Really
 * analyze all the design layouts and everything."*
 *
 * Each movement here answers "what just happened" (Rule 7): the pane came from
 * the tab beside it, the line is being drawn, the bars are being measured out,
 * the month you swiped to is where you went, the theme spread from the control
 * you touched. Springs are js/spring.js (the physics tier: 90% ≤250ms).
 *
 * 🚨 FIRST SHOW ONLY, PER PANE, PER SESSION. A chip tap, a window change or a
 * refresh repaints the same pane; that is not news and nothing replays. The
 * one exception is travel — a sub-tab slide or a month swipe says where you
 * went, every time you go.
 * 🛑 `motionAllowed()` (js/motion.js) gates every piece: reduced motion, jsdom
 * and an engine without WAAPI see the finished state and nothing inline.
 * ================================================================== */

const shownOnce = new Set();
/** True the first time `key` is asked about in this session, false after. */
export function firstShow(key) {
  if (shownOnce.has(key)) return false;
  shownOnce.add(key);
  return true;
}
/** Tests only: forget every first show, as a fresh app load would. */
export function __resetFirstShowForTest() { shownOnce.clear(); }

/** Is any part of `n` inside the window? */
function inViewport(n) {
  if (!n || !n.getBoundingClientRect) return false;
  const r = n.getBoundingClientRect();
  return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth
    && (r.width > 0 || r.height > 0);
}

/** Run `fn` in a fresh task once the current frame has been painted. */
function afterPaint(fn) {
  const later = () => setTimeout(fn, 0);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(later);
  else later();
}

/** Run `fn` on the first frame `node` is in the document (a view builds detached). */
function whenShown(node, fn, tries = 30) {
  const step = () => {
    if (node.isConnected) { fn(); return; }
    if (tries-- > 0) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * The indices of the points that are a new best — strictly above every point
 * before them. The first point is where the line starts, not a best.
 * @param {number[]} values
 * @returns {Set<number>}
 */
export function prIndices(values) {
  const out = new Set();
  let best = -Infinity;
  values.forEach((v, i) => {
    if (i > 0 && v > best) out.add(i);
    if (v > best) best = v;
  });
  return out;
}

/**
 * Which markers stay FULL SIZE on a chart too dense for them all — the measured
 * fault: 52 rings ~7px apart at 393px ran into one chain.
 *
 * 🔄 2026-09-25 (review): THE OTHERS ARE HIDDEN, NOT SHRUNK. Small rings between
 * full ones still overlapped in clusters on a phone (mixed sizes, measured), so
 * a marker whose CENTRE is within `gap` of a kept one is hidden (`pt-hid`). It
 * stays in the markup and the crosshair still snaps to it; each hidden point is
 * under a visible ring ≤`gap` px away, so the cluster still reads as measured.
 *
 * `keep` (the last point, the best of all) is always drawn. `prefer` (every
 * other new best) is placed next, then everything else, left to right — and a
 * point from either of those is drawn only if it is at least `gap` px from
 * every drawn marker already placed. Distance is 2-D when points are {x, y}
 * (a steep climb has room a flat run does not), x-only for plain numbers.
 * @param {Array<number|{x:number,y:number}>} xs    marker positions, by x
 * @param {Set<number>} keep    indices into xs that are always drawn
 * @param {number} gap
 * @param {Set<number>} [prefer]  indices placed before ordinary points
 * @returns {Set<number>} indices into xs that are drawn
 */
export function thinMarkers(xs, keep, gap, prefer = new Set()) {
  const full = new Set();
  const placed = [];
  const add = (i) => { full.add(i); placed.push(xs[i]); };
  const dist = (a, b) => (typeof a === 'number' ? Math.abs(a - b) : Math.hypot(a.x - b.x, a.y - b.y));
  const roomAt = (i) => placed.every((p) => dist(p, xs[i]) >= gap);
  [...keep].filter((i) => i >= 0 && i < xs.length).forEach(add);
  const byX = (a, b) => a - b;
  for (const i of [...prefer].filter((j) => j >= 0 && j < xs.length).sort(byX)) {
    if (!full.has(i) && roomAt(i)) add(i);
  }
  for (let i = 0; i < xs.length; i++) if (!full.has(i) && roomAt(i)) add(i);
  return full;
}

/** A grow with a SMALL overshoot (ζ≈0.77, ~3%): a bar measures out, lands, settles. */
const GROW = { k: 420, c: 31.5 };
const GROW_STEP = 28;

/**
 * Bars grow from their baseline, a short stagger apart, the first time `key` is
 * shown. `transform: scaleX` rather than width — no layout per frame — and the
 * inline style is cleared at rest so the CSS width is the only truth left.
 */
function growBars(root, sel, key) {
  if (!motionAllowed() || shownOnce.has(key)) return;
  const grow = (bars) => bars.forEach((b, i) => {
    b.classList.add('m2-growing');
    // Held at zero from this frame: a delayed spring writes nothing until it starts.
    b.style.transform = 'scaleX(0)';
    spring({
      from: 0, to: 1, preset: GROW, precision: 0.002, delay: Math.min(i, 12) * GROW_STEP,
      onUpdate: (v) => { b.style.transform = `scaleX(${Math.max(0, v).toFixed(4)})`; },
      onRest: () => { b.style.transform = ''; b.classList.remove('m2-growing'); },
    });
  });
  whenShown(root, () => {
    if (!motionAllowed() || !firstShow(key)) return;
    const all = [...root.querySelectorAll(sel)].slice(0, 30);
    /* 🔄 2026-09-25 (review round 4): NO LAYOUT READ IN THE SLIDE'S FIRST FRAME.
     * Asking each bar for its rect here forced the whole new pane to lay out
     * inside this callback (~77ms at 4× throttle, Volume). Every bar is held at
     * zero with writes only, and the browser's own intersection pass — run after
     * its layout — says which are on screen: those grow, the rest go back to
     * full width off screen and grow as they scroll in, as before. */
    if (typeof IntersectionObserver === 'function') {
      all.forEach((b) => { b.classList.add('m2-growing'); b.style.transform = 'scaleX(0)'; });
      const held = new Set(all);
      const io = new IntersectionObserver((entries) => {
        if (!root.isConnected) { io.disconnect(); return; }
        const arrived = [];
        for (const en of entries) {
          if (en.isIntersecting) { arrived.push(en.target); io.unobserve(en.target); held.delete(en.target); }
          else if (held.delete(en.target)) { en.target.style.transform = ''; en.target.classList.remove('m2-growing'); }
        }
        grow(arrived);
      }, { rootMargin: '0px 0px 24px 0px' });
      all.forEach((b) => io.observe(b));
      return;
    }
    grow(all.filter(inViewport));
    /* Bars below the fold (Volume's rows sit under the figure on a phone) grow
     * as they scroll in, once each, in the batches they arrive in. Until then
     * they are left alone at full width — off screen, nobody sees it. */
    const later = all.filter((b) => !inViewport(b));
    if (!later.length || typeof IntersectionObserver !== 'function') return;
    const io = new IntersectionObserver((entries) => {
      if (!root.isConnected) { io.disconnect(); return; }
      const arrived = entries.filter((e) => e.isIntersecting).map((e) => e.target);
      arrived.forEach((b) => io.unobserve(b));
      grow(arrived);
    }, { rootMargin: '0px 0px 24px 0px' });
    later.forEach((b) => io.observe(b));
  });
}

/** Slide a freshly painted pane in from the side it lives on (a sub-tab to the right comes from the right). */
/* 🔄 2026-09-25 (review): it starts at .7, not 0. From 0 the old pane was gone
 * and the new one invisible, so the first frame of every switch was an empty
 * screen (measured: opacity 0.00 on frame 1, 0.35 at 160ms). The slide says
 * where you went; the fade only softens its first frames. */
function slideIn(nodes, dir) {
  if (!motionAllowed() || !dir) return;
  for (const n of nodes) {
    if (!n || !n.isConnected) continue;
    n.classList.add('m2-sliding');
    const c = springTransform(n, { x: 0, opacity: 1 }, 'glide', { from: { x: 24 * dir, opacity: 0.7 } });
    c.done.then(() => n.classList.remove('m2-sliding'));
  }
}

/* ---- the calendar: Years fills its pane and lights up; Months swipes ---- */

/** How much taller than wide a Years square may be stretched to fill the pane. */
export const YEAR_ROW_CAP = 1.5;
const fitWatch = new WeakMap();

/**
 * 🆕 THE YEARS VIEW FILLS ITS PANE — Motion 2 · Data. The grid is width-bound
 * (53 square columns), so two years used the top half of a phone and of a laptop
 * and left the rest empty (measured, audit 2026-09-25). The ROWS stretch into the
 * spare height, up to `YEAR_ROW_CAP` × the square — never shrinking, so a long
 * history still scrolls exactly as before. Only where the calendar IS the pane
 * (the caller passes it); on Profile it sits under the avatar and keeps its size.
 */
function fitYears(host, pane) {
  const run = () => {
    if (!host.isConnected) { const ro = fitWatch.get(host); if (ro) ro.disconnect(); fitWatch.delete(host); return; }
    const grids = [...host.querySelectorAll('.yr-grid')];
    if (!grids.length) return;
    host.classList.remove('m2-yr-fit');
    grids.forEach((g) => { g.style.gridTemplateRows = ''; });
    // 🚨 LAYOUT SIZES, NEVER PAINTED ONES — review 2026-09-25. The squares light
    // up from `scale(.3)` (lightUpYears) and the screen itself can arrive on a
    // transform, so a getBoundingClientRect() taken in that frame read a 20px
    // square as 6px and set every row to 9px (measured at 1440, opened directly
    // or from Home). The computed width is the layout width whatever is drawn,
    // and the vertical gap is divided by the pane's own drawn/layout ratio.
    const cell = grids[0].querySelector('.yr-cell');
    // Through the node's own window: the jsdom tests have no global one.
    const view = cell && cell.ownerDocument.defaultView;
    const gcs = view && view.getComputedStyle ? (el) => view.getComputedStyle(el) : null;
    const w = gcs ? parseFloat(gcs(cell).width) : 0;
    if (!(w > 0) || !pane.offsetHeight) return;
    const paneBox = pane.getBoundingClientRect();
    const k = paneBox.height / pane.offsetHeight || 1;
    const padB = parseFloat(gcs(pane).paddingBottom) || 0;
    const lastYear = grids[grids.length - 1].closest('.yr') || grids[grids.length - 1];
    const free = (paneBox.bottom - lastYear.getBoundingClientRect().bottom) / k - padB - 2;
    if (free < 8) return;
    // Never below the square: stretching is the only thing this may do.
    const row = Math.max(w, Math.min(w * YEAR_ROW_CAP, w + free / (7 * grids.length)));
    host.classList.add('m2-yr-fit');
    grids.forEach((g) => { g.style.gridTemplateRows = `repeat(7, ${row.toFixed(2)}px)`; });
  };
  whenShown(host, run);
  if (typeof ResizeObserver !== 'undefined' && !fitWatch.has(host)) {
    // The pane's size AND the first grid's width: a grid can change width with
    // the pane unchanged (a scrollbar, a font arriving). Its HEIGHT is ours to
    // set, so a height-only change is ignored — that would loop.
    let last = '';
    const ro = new ResizeObserver(() => {
      const g = host.querySelector('.yr-grid');
      const size = `${pane.clientWidth}x${pane.clientHeight}|${g ? g.clientWidth : 0}`;
      if (size !== last) { last = size; run(); }
    });
    ro.observe(pane);
    const g0 = host.querySelector('.yr-grid');
    if (g0) ro.observe(g0);
    fitWatch.set(host, ro);
  }
}

/** Every year's trained squares light up in date order, once per session, ≤600ms in all. */
export const YEARS_LIGHT_MS = 600;
function lightUpYears(host, key) {
  if (!motionAllowed() || shownOnce.has(key)) return;
  whenShown(host, () => {
    if (!motionAllowed() || !firstShow(key)) return;
    const EACH = 150;
    for (const grid of host.querySelectorAll('.yr-grid')) {
      if (!inViewport(grid)) continue;
      const cells = [...grid.querySelectorAll('.yr-cell.on')];
      const n = cells.length;
      // DOM order is week by week, day by day — the order the days happened.
      cells.forEach((c, i) => {
        if (typeof c.animate !== 'function') return;
        c.animate([
          { opacity: 0, transform: 'scale(.3)' },
          { opacity: 1, transform: 'scale(1)' },
        ], {
          duration: EACH, delay: n > 1 ? (i / (n - 1)) * (YEARS_LIGHT_MS - EACH - 20) : 0,
          easing: 'cubic-bezier(.3, 1.4, .6, 1)', fill: 'backwards',
        });
      });
    }
  });
}

const swipeWired = new WeakSet();
/** Past this (finger travel + ~0.18s of its speed) a swipe changes month. */
const MONTH_SWIPE_PX = 60;

/** The month section beside `month` in the list: -1 earlier, +1 later. */
function monthBeside(month, dir) {
  let n = month;
  do { n = dir < 0 ? n.previousElementSibling : n.nextElementSibling; }
  while (n && !n.classList.contains('cal-month'));
  return n;
}

/**
 * 🆕 A SIDEWAYS SWIPE ON A MONTH GOES TO THE NEXT OR PREVIOUS ONE — Motion 2 ·
 * Data. The months stay one list you scroll (Tim's 2026-09-12 ask: land on this
 * month, scroll up for earlier ones); the swipe is a second way along it. The
 * grid follows the finger, rubber-bands at the first and last month, and on
 * release the finger's speed decides: left = the later month, right = the
 * earlier one. `touch-action: pan-y` on the grid leaves vertical scrolling to
 * the browser; a swipe never becomes a tap on a day.
 * 🔄 2026-09-25 (phone review): ONE MOTION. The release used to run three at
 * once — the pane gliding, the old grid springing back from +180px and the new
 * one entering from 40px — and mid-way the grids poked out past the month
 * header. Now the list lands on the new month in the release frame and only its
 * grid moves: it arrives from where the finger left the old one plus one grid
 * width (the pair, carried on), at the finger's speed, clipped to the month.
 */
function wireMonthSwipe(host) {
  if (swipeWired.has(host)) return;
  swipeWired.add(host);
  let g = null;
  host.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const grid = e.target.closest && e.target.closest('.cal-grid');
    if (!grid || !host.contains(grid)) return;
    g = { grid, id: e.pointerId, x0: e.clientX, y0: e.clientY, claimed: false, off: 0, vt: velocityTracker() };
    g.vt.add(e);
  });
  host.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.id) return;
    g.vt.add(e);
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (!g.claimed) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.2) { g = null; return; } // a scroll, not a swipe
      g.claimed = true;
      g.month = g.grid.closest('.cal-month');
      g.earlier = g.month && monthBeside(g.month, -1);
      g.later = g.month && monthBeside(g.month, 1);
      g.grid.classList.add('m2-dragging');
      if (g.month) g.month.classList.add('m2-cal-moving');
      try { g.grid.setPointerCapture(e.pointerId); } catch (_) { /* not capturable: fine */ }
    }
    const room = dx < 0 ? g.later : g.earlier;
    g.off = room ? dx : rubberBand(dx, 90);
    g.grid.style.transform = `translate3d(${g.off.toFixed(1)}px, 0, 0)`;
  });
  const end = (e) => {
    if (!g || e.pointerId !== g.id) return;
    const s = g;
    g = null;
    if (!s.claimed) return;
    // The click a drag leaves behind is not a tap on a day.
    const kill = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    host.addEventListener('click', kill, { capture: true, once: true });
    setTimeout(() => host.removeEventListener('click', kill, { capture: true }), 400);
    const { vx } = s.vt.get();
    const flung = s.off + vx * 0.18;
    const dir = e.type === 'pointercancel' ? 0 : flung < -MONTH_SWIPE_PX ? 1 : flung > MONTH_SWIPE_PX ? -1 : 0;
    const target = dir > 0 ? s.later : dir < 0 ? s.earlier : null;
    const settle = () => {
      s.grid.classList.remove('m2-dragging');
      if (s.month) s.month.classList.remove('m2-cal-moving');
    };
    if (!target) {
      springTransform(s.grid, { x: 0 }, 'glide', { from: { x: s.off }, velocity: { x: vx } }).done.then(settle);
      return;
    }
    // The old grid leaves with the scroll: it is put back at rest in the same
    // frame the list jumps, so it never springs anywhere on screen.
    springTransform(s.grid, { x: 0 }, 'glide', { from: { x: 0 } });
    settle();
    goToMonth(host, target, dir, { from: s.off, vx });
  };
  host.addEventListener('pointerup', end);
  host.addEventListener('pointercancel', end);
}

/** Glide the pane to `month` and bring it in from the side the swipe sent it. */
function goToMonth(host, month, dir, fling = {}) {
  const pane = host.closest('.pane-scroll');
  if (!pane) return;
  const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
  // Minus the stuck switch on phone Profile (see stuckCover): it put the month's
  // top at the pane's top, ~75px of its first week under the switch and heading.
  pane.scrollTop = Math.max(0, Math.min(max,
    pane.scrollTop + month.getBoundingClientRect().top - pane.getBoundingClientRect().top
      - stuckCover(host, pane)));
  const arriving = month.querySelector('.cal-grid') || month;
  const w = arriving.offsetWidth || pane.clientWidth;
  month.classList.add('m2-cal-moving');
  springTransform(arriving, { x: 0 }, 'glide', {
    from: { x: (fling.from || 0) + dir * w },
    velocity: { x: fling.vx || 0 },
  }).done.then(() => month.classList.remove('m2-cal-moving'));
}

/* ---- the line chart: draw-in, and a scrub dot that travels ---- */

let chartSeq = 0;

/**
 * Draw a chart's line in, left to right, with the area and markers revealed
 * under the pen. The line uses `pathLength="1"` and a dash offset, so no path
 * has to be measured before it can start; the area and the markers are clipped
 * to the pen's x, read off the real path each frame.
 */
function drawIn(svg) {
  const line = svg.querySelector('.series-line');
  const clip = svg.querySelector('.m2-clip-rect');
  if (!line || !clip || typeof line.getTotalLength !== 'function') return;
  let total = 0;
  try { total = line.getTotalLength(); } catch (_) { total = 0; }
  if (!(total > 0)) return;
  const revealed = [...svg.querySelectorAll('.series-area, .m2-pts')];
  line.setAttribute('pathLength', '1');
  line.style.strokeDasharray = '1 1';
  revealed.forEach((n) => n.setAttribute('clip-path', `url(#${clip.parentNode.id})`));
  svg.dataset.m2Drew = '1';
  const at = (p) => {
    line.style.strokeDashoffset = String(1 - p);
    let x = 0;
    try { x = line.getPointAtLength(Math.max(0, Math.min(1, p)) * total).x; } catch (_) { x = 0; }
    clip.setAttribute('width', (p >= 1 ? Number(svg.getAttribute('width')) : x + 1).toFixed(1));
  };
  spring({
    from: 0, to: 1, preset: 'glide', precision: 0.002,
    onUpdate: at,
    onRest: () => {
      line.removeAttribute('pathLength');
      line.style.strokeDasharray = '';
      line.style.strokeDashoffset = '';
      revealed.forEach((n) => n.removeAttribute('clip-path'));
    },
  });
}

/* ---- SVG line chart ---- */

/* 🆕 ROUND TICKS — review 2026-09-24. The gridlines were the data's range cut into
 * equal parts, so a squat chart read 143 · 174 · 206 · 238 · 269: five numbers
 * nobody loads on a bar. The step is now a 1 / 2 / 2.5 / 5 × 10ⁿ in the READER'S
 * unit, and the range is widened out to whole steps, so every line sits on a
 * round number. Time keeps the old split: its labels are clock times. */
/** The y-axis's unit for a plain chart of one field; null where the labels carry it. */
function axisUnit(field) {
  if (field === 'weight') return units.units();
  if (field === 'time') return null;
  return (FIELD_META[field] && FIELD_META[field].unit) || null;
}

export function niceStep(rough) {
  if (!(rough > 0) || !Number.isFinite(rough)) return 1;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const f = rough / mag;
  // NEAREST round step, not the next one up: rounding up doubled the empty band
  // under a squat line (a 143–269 range drew 100–300). lineChart() steps up
  // again itself if nearest gives too many lines.
  return (f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.5 ? 2.5 : f < 7.5 ? 5 : 10) * mag;
}

function lineChart(points, field, W = 360, H = 220, label = null, axisTitle = null) {
  // ⚠️ The top pad grows only when there is an axis title to hold.
  const padL = 44, padR = 12, padT = axisTitle ? 24 : 12, padB = 26;
  const iw = W - padL - padR, ih = H - padT - padB;

  const ts = points.map((p) => new Date(p.date + 'T00:00:00').getTime());
  const vs = points.map((p) => p.value);
  const tMin = Math.min(...ts), tMax = Math.max(...ts);
  let vMin = Math.min(...vs), vMax = Math.max(...vs);
  if (vMin === vMax) { vMin -= 1; vMax += 1; }
  const pad = (vMax - vMin) * 0.12;
  vMin -= pad; vMax += pad;
  if (field !== 'time' && vMin < 0) vMin = 0;
  // More gridlines when there is more height to fill.
  let steps = ih > 300 ? 5 : ih > 170 ? 4 : 3;
  // Round ticks, worked out in the unit the labels are printed in (see niceStep).
  const toShown = (v) => (field === 'weight' ? units.toDisplay(v) : v);
  const perShown = field === 'weight' ? (units.toDisplay(1000) / 1000) : 1;
  let niceGap = null;
  if (field !== 'time') {
    let shownStep = niceStep((toShown(vMax) - toShown(vMin)) / steps);
    let lo, hi;
    for (let guard = 0; guard < 4; guard++) {
      lo = Math.floor(toShown(vMin) / shownStep + 1e-9) * shownStep;
      hi = Math.ceil(toShown(vMax) / shownStep - 1e-9) * shownStep;
      // At most two lines more than the height asked for; otherwise the next round step.
      if ((hi - lo) / shownStep <= steps + 2) break;
      shownStep = niceStep(shownStep * 1.6);
    }
    vMin = lo / perShown;
    vMax = hi / perShown;
    steps = Math.max(1, Math.round((hi - lo) / shownStep));
    niceGap = shownStep;
  }

  // 🆕 2026-09-25: the dates are INSET from the plot's ends by a marker's width,
  // so the first and last rings sit wholly inside the gridlines — the last point
  // ("now", the biggest ring) was centred on the right edge, half outside it.
  const inX = 8;
  const x = (t) => padL + inX + (tMax === tMin ? (iw - 2 * inX) / 2 : ((t - tMin) / (tMax - tMin)) * (iw - 2 * inX));
  const y = (v) => padT + ih - ((v - vMin) / (vMax - vMin)) * ih;

  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('class', 'chart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label || `${FIELD_META[field].label} over time`);

  const mk = (tag, attrs, cls) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (cls) n.setAttribute('class', cls);
    return n;
  };
  const add = (tag, attrs, cls) => {
    const n = mk(tag, attrs, cls);
    svg.append(n);
    return n;
  };

  // (`steps` — how many gridlines — is decided above, beside the round-tick range.)

  // ⚠️ THE AXIS PRECISION FOLLOWS THE GAP BETWEEN GRIDLINES, not a fixed decimal
  // place. The old rule rounded every label to 0.1, which on a squat chart printed
  // 279.9 · 248.1 · 216.3 — a tenth of a pound on a barbell, which is a precision
  // nobody has and reads as a machine talking rather than a number. Rounding to
  // whole numbers unconditionally is the opposite mistake: a body-weight chart
  // spanning three pounds would print the same figure on two adjacent lines.
  //
  // Deriving it from the step keeps both from happening — every label is as
  // coarse as it can be while still being different from its neighbour.
  const gap = (vMax - vMin) / steps;

  /* 🚨 THE AXIS IS IN THE READER'S UNIT — 2026-09-06, and it was not before.
   * Every value on this chart is POUNDS, because that is the one thing this app
   * stores (units.js), and the labels printed it raw. A reader on kg saw their
   * bench charted as 205 while the set list, the muscle panel and the record
   * screen all said 93. **Nothing was wrong with the chart except the words
   * down its left-hand side**, which is the worst kind: the shape is right, so
   * there is nothing to notice.
   *
   * ⚠️ ONLY THE LABEL IS CONVERTED, NOT THE GEOMETRY, and that is exact rather
   * than a shortcut: pounds to kilograms is a pure scale with no offset, so
   * every gridline stays on the pixel it was already on and only its name
   * changes. Converting the plotted values would move nothing and risk the
   * scaling. */
  const asShown = (v) => (field === 'weight' ? units.toDisplay(v) : v);

  // ⚠️ Derived from the gap AS SHOWN. In kg the same span is 2.2x smaller, so a
  // step that earned whole numbers in pounds can need a decimal — and the old
  // derivation, run on pounds, would have printed two adjacent gridlines with
  // the same number on them.
  const shownGap = Math.abs(asShown(vMin + gap) - asShown(vMin));
  // A round step says exactly how many decimals it needs: 2.5 → 1, 0.25 → 2, 50 → 0.
  const stepDp = (s) => {
    const e = Math.floor(Math.log10(s));
    return Math.max(0, -e + (Math.abs(s / 10 ** e - 2.5) < 1e-9 ? 1 : 0));
  };
  const dp = niceGap ? stepDp(niceGap) : shownGap >= 5 ? 0 : shownGap >= 0.5 ? 1 : 2;

  for (let i = 0; i <= steps; i++) {
    const v = vMin + gap * i;
    const yy = y(v);
    add('line', { x1: padL, x2: W - padR, y1: yy, y2: yy }, 'grid-line');
    const t = add('text', { x: padL - 7, y: yy + 3.5, 'text-anchor': 'end' }, 'axis-text');
    t.textContent = field === 'time' ? fmtTime(v) : trimNum(Number(asShown(v).toFixed(dp)));
  }
  /* 🆕 WHAT THE NUMBERS ON THE LEFT ARE — review 2026-09-24. The ticks had no unit and
   * nothing said the line is the weight for N reps. Plain text above the axis, in
   * the tick labels' own style; no box (Rule 2). */
  if (axisTitle) {
    const at = add('text', { x: 4, y: 11, 'text-anchor': 'start' }, 'axis-text axis-title');
    at.textContent = axisTitle;
  }

  /* 🆕 A REAL GRADIENT UNDER THE LINE — Motion 2 · Data, 2026-09-25. The CSS mask
   * that faded the area (Polish section) is computed and not painted by WebKit, so
   * every iPhone saw a flat .09 wash. A <linearGradient> in the markup is painted
   * everywhere; its stops take their colour from the stylesheet (`.m2-stop-*`), so
   * the accent, both themes and every palette follow without a second copy here.
   * The clip rect is the draw-in's pen (`drawIn`); it clips nothing at rest. */
  const seq = ++chartSeq;
  const defs = add('defs', {});
  const grad = mk('linearGradient', { id: `m2g-${seq}`, x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(mk('stop', { offset: 0 }, 'm2-stop-top'), mk('stop', { offset: 1 }, 'm2-stop-bot'));
  const clipPath = mk('clipPath', { id: `m2c-${seq}` });
  clipPath.append(mk('rect', { x: 0, y: 0, width: 0, height: H }, 'm2-clip-rect'));
  defs.append(grad, clipPath);

  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(ts[i]).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  add('path', {
    d: `${d} L${x(ts[ts.length - 1]).toFixed(1)},${padT + ih} L${x(ts[0]).toFixed(1)},${padT + ih} Z`,
    style: `fill:url(#m2g-${seq})`,
  }, 'series-area m2-grad');
  add('path', { d }, 'series-line');

  // A marker means "you actually lifted this, at this rep count". Estimated
  // points are carried by the line alone and get no marker, so a glance
  // separates measurement from inference. `actual` is undefined on charts that
  // are not rep-normalised, where every point is a measurement.
  //
  // 🆕 THINNED WHEN DENSE — Motion 2 · Data. 52 rings ~7px apart at 393px ran into
  // one chain (measured). The last point, every new best and any marker with
  // ≥12px of room are drawn; the rest are hidden (`pt-hid`, see thinMarkers —
  // shrinking them still overlapped). A body-weight line has no "best" (direction is not judged
  // there, see renderBodyWeight), and nor does time, so neither keeps bests.
  const measured = [];
  points.forEach((p, i) => { if (p.actual !== false) measured.push(i); });
  const judgedBest = field !== 'time' && !label;
  const prs = judgedBest ? prIndices(points.map((p) => p.value)) : new Set();
  // Always: the last point, and (where bests are judged) the best of all.
  let top = -1;
  if (judgedBest) prs.forEach((i) => { if (top < 0 || points[i].value >= points[top].value) top = i; });
  const keep = new Set();
  const prefer = new Set();
  measured.forEach((pi, mi) => {
    if (pi === points.length - 1 || pi === top) keep.add(mi);
    else if (prs.has(pi)) prefer.add(mi);
  });
  // 12px centre to centre: two 4px rings with their 2.5px strokes need 10.5.
  const full = thinMarkers(measured.map((pi) => ({ x: x(ts[pi]), y: y(points[pi].value) })), keep, 12, prefer);
  const ptsG = add('g', {}, 'm2-pts');
  if (full.size < measured.length) svg.classList.add('m2-thinned');
  measured.forEach((i, mi) => {
    const p = points[i];
    const last = i === points.length - 1;
    const n = mk('circle', { cx: x(ts[i]).toFixed(1), cy: y(p.value).toFixed(1), r: last ? 5.5 : 4 },
      (last ? 'pt pt-last' : 'pt' + (p.source === 'benchmark' ? ' bench' : ''))
        + (full.has(mi) ? '' : ' pt-hid'));
    ptsG.append(n);
  });

  // Roughly one date label per 90px of width.
  // 🔄 2026-09-25: EVENLY SPACED IN TIME, not by session count. The x axis is
  // time (`x(t)` above), so labels picked every Nth session bunched where the
  // sessions did and left a gap where training paused. Now the first and last
  // sessions anchor the ends and the ones between sit at equal steps of time,
  // each naming the day it stands on.
  const maxLabels = Math.max(2, Math.min(points.length, Math.floor(iw / 90)));
  const isoOf = (t) => {
    const d = new Date(t);
    // Rounded to the nearest local midnight: a step between two midnights can
    // land at 13:00, and a label names a day.
    const r = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (d.getHours() >= 12 ? 1 : 0));
    return `${r.getFullYear()}-${String(r.getMonth() + 1).padStart(2, '0')}-${String(r.getDate()).padStart(2, '0')}`;
  };
  const span = tMax - tMin;
  const labels = span <= 0 || points.length <= 2
    ? [...new Set([0, points.length - 1])].map((i) => ({ t: ts[i], iso: points[i].date }))
    : Array.from({ length: maxLabels }, (_, k) => {
        if (k === 0) return { t: tMin, iso: points[ts.indexOf(tMin)].date };
        if (k === maxLabels - 1) return { t: tMax, iso: points[ts.indexOf(tMax)].date };
        const iso = isoOf(tMin + (span * k) / (maxLabels - 1));
        return { t: new Date(iso + 'T00:00:00').getTime(), iso };
      });
  labels.forEach(({ t: at, iso }, k) => {
    const t = add('text', {
      x: x(at).toFixed(1),
      y: H - 9,
      'text-anchor': labels.length > 1 && k === 0 ? 'start' : labels.length > 1 && k === labels.length - 1 ? 'end' : 'middle',
    }, 'axis-text');
    t.textContent = fmtDateShort(iso);
  });

  /* ---- hover crosshair ---- */
  // Reading a value off a line chart by eye is guesswork, and these numbers are
  // the whole point of the screen. Hovering snaps to the nearest point and says
  // exactly what it is.
  //
  // The readout is plain text with a ground-coloured halo (paint-order: stroke)
  // rather than a boxed tooltip — it stays legible over gridlines and the area
  // fill without violating Rule 2.
  const hoverG = mk('g', { visibility: 'hidden', 'pointer-events': 'none' }, 'hover');
  const hLine = mk('line', { y1: padT, y2: padT + ih }, 'hover-line');
  const hDot = mk('circle', { r: 5 }, 'hover-dot');
  const hVal = mk('text', { y: padT + 14 }, 'hover-val');
  const hDate = mk('text', { y: padT + 28 }, 'hover-date');
  hoverG.append(hLine, hDot, hVal, hDate);
  svg.append(hoverG);

  /* 🆕 THE DOT TRAVELS — Motion 2 · Data. It used to teleport from point to point
   * under a scrubbing finger; now it follows on a `snap` spring (90% in ~160ms),
   * keeping its speed when the finger changes direction, with the crosshair and
   * the readout riding along. The NUMBER changes at once — only the position
   * moves. Reduced motion: the spring lands on its target synchronously. */
  let cur = null;       // where the crosshair is drawn now, {x, y}
  let sx = null, sy = null;
  const place = () => {
    const px = cur.x, py = cur.y;
    hLine.setAttribute('x1', px.toFixed(1));
    hLine.setAttribute('x2', px.toFixed(1));
    hDot.setAttribute('cx', px.toFixed(1));
    hDot.setAttribute('cy', py.toFixed(1));
    // Keep the readout inside the plot instead of letting it clip at the edges.
    const anchor = px > W - padR - 64 ? 'end' : px < padL + 64 ? 'start' : 'middle';
    for (const t of [hVal, hDate]) {
      t.setAttribute('x', px.toFixed(1));
      t.setAttribute('text-anchor', anchor);
    }
  };
  const showAt = (i) => {
    const p = points[i];
    const px = x(ts[i]), py = y(p.value);
    const hidden = hoverG.getAttribute('visibility') !== 'visible';

    // An estimate keeps its dashed identity here too — never let an inference
    // read as a measurement (Rule 5).
    hDot.setAttribute('class', 'hover-dot' + (p.actual === false ? ' est' : ''));
    hVal.textContent = fmtField(field, Math.round(p.value * 10) / 10)
      + (p.actual === false ? '  est' : '');
    hDate.textContent = fmtDateShort(p.date);

    // Appearing: it starts where the finger is, not from wherever it was left.
    if (hidden || !cur || !motionAllowed()) {
      if (sx) sx.stop();
      if (sy) sy.stop();
      sx = null; sy = null;
      cur = { x: px, y: py };
      place();
    } else {
      if (!sx) {
        sx = spring({ from: cur.x, to: px, preset: 'snap', precision: 0.2, onUpdate: (v) => { cur.x = v; place(); } });
        sy = spring({ from: cur.y, to: py, preset: 'snap', precision: 0.2, onUpdate: (v) => { cur.y = v; place(); } });
      } else {
        sx.set(px);
        sy.set(py);
      }
    }
    hoverG.setAttribute('visibility', 'visible');
  };

  const nearest = (clientX) => {
    const r = svg.getBoundingClientRect();
    if (!r.width) return 0;
    const px = ((clientX - r.left) / r.width) * W;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < ts.length; i++) {
      const d = Math.abs(x(ts[i]) - px);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  // pointer* covers mouse, pen and touch in one path. Nothing is prevented, so
  // a finger dragging over the chart still scrolls the screen.
  svg.addEventListener('pointermove', (ev) => showAt(nearest(ev.clientX)));
  svg.addEventListener('pointerdown', (ev) => showAt(nearest(ev.clientX)));
  svg.addEventListener('pointerleave', () => hoverG.setAttribute('visibility', 'hidden'));
  svg.addEventListener('pointercancel', () => hoverG.setAttribute('visibility', 'hidden'));

  return svg;
}

/* ---- summary beside the graph ---- */

/* 🆕 `atReps` (screens SC-11, 2026-09-27): on the rep-normalised chart the
 * tiles read "Start · 5 reps" / "Now · 5 reps". Profile prints the 1RM (300)
 * beside a Graph "Now" of 245 — the weight for 5 reps (D11) — and without the
 * rep count on the tile the two read as a contradiction. The axis said it; the
 * tiles did not. D11 itself is unchanged. */
function summaryStats(points, field, judged = field !== 'time', whole = field === 'weight', atReps = null) {
  const first = points[0].value;
  const last = points[points.length - 1].value;
  const diff = last - first;
  const pct = first === 0 ? null : (diff / Math.abs(first)) * 100;

  // Direction is only good/bad when bigger is clearly better. Time is ambiguous
  // (a faster mile is better, a longer plank is better) so it stays neutral, and
  // callers can force neutral for anything else the app has no opinion on.
  const cls = !judged || diff === 0 ? '' : diff > 0 ? ' up' : ' down';
  const sign = diff > 0 ? '+' : '';
  // In the reader's unit — see the note above `shownValue`. `pct` is deliberately
  // computed from the stored values: a percentage is the same in either unit.
  // 🆕 Weights are whole numbers in the reader's unit, the rounding Bars uses
  // (`barChart`) — Start and Now printed "164.6" beside a Bars row saying 165.
  const fmt = (v) => (field === 'time' ? fmtTime(v)
    : whole ? units.fmtRounded(v)
      : trimNum(shownValue(field, v)));

  return el('div', { class: 'summary-grid' },
    stat(atReps ? `Start · ${atReps} reps` : 'Start', fmt(first), '', fmtDateShort(points[0].date)),
    stat(atReps ? `Now · ${atReps} reps` : 'Now', fmt(last), '', fmtDateShort(points[points.length - 1].date)),
    stat('Change', (diff > 0 ? '+' : diff < 0 ? '−' : '') + fmt(Math.abs(diff)), cls),
    stat('Change %', pct === null ? '—' : `${sign}${pct.toFixed(1)}%`, cls),
  );
}

function stat(label, value, cls = '', sub) {
  return el('div', { class: 'stat' },
    el('div', { class: 'stat-label', text: label }),
    // 🆕 2026-09-25 (phone review): STATIC, never counted up. motion.js counts
    // `.summary-grid .stat-value` from zero on arrival and on every change, so
    // picking a lift read "Start 0 → 165" — a glitch, not a reading. Marked
    // seen, which is motion.js's own "already handled" flag.
    el('div', { class: 'stat-value' + cls, text: value, 'data-m-seen': '1' }),
    sub ? el('div', { style: 'font-size:11.5px;color:var(--ink-faint)', text: sub }) : null,
  );
}

/* ================================================================== *
 * Settings
 * ================================================================== */

// What Settings says about where the data lives. It must never claim a backup
// exists when it doesn't — an anonymous account is one browser-clear from gone.
function describeAccount(state, configured) {
  // Checked before `configured`, because in the demo the answer has nothing to
  // do with whether cloud accounts are switched on: nothing here is being
  // stored anywhere at all, and both of the other answers would be false.
  if (state.mode === 'demo') {
    return {
      title: 'Demo account',
      sub: 'Nothing here is saved — not to this device, not to an account',
      dataHelp: 'Backup and Delete act on this demo only.',
    };
  }
  if (!configured) {
    return {
      title: 'This device only',
      sub: 'Cloud accounts not switched on',
      dataHelp: 'Stored on this device. Back up before clearing browser data.',
    };
  }
  if (state.mode === 'local') {
    // Naming the cause matters: "could not be reached" reads as a broken
    // account, and the usual cause is simply no connection.
    return state.offline
      ? {
          title: 'Offline',
          sub: 'Saving to this device — will sync when you reconnect',
          dataHelp: "Offline — saving here, uploads when you're back.",
        }
      : {
          title: 'Not connected',
          sub: 'Saving to this device — nothing is syncing',
          dataHelp: "Can't reach your account — saving here, uploads when it's back.",
        };
  }
  const u = state.user || {};
  if (u.isAnonymous) {
    return {
      title: 'No account yet',
      sub: 'Your data is not backed up — tap to secure it',
      dataHelp: 'Only in this browser. Add an account or download a backup.',
    };
  }
  return {
    title: u.email || 'Signed in',
    sub: 'Synced to your account',
    dataHelp: 'Syncs to your account and works offline.',
  };
}

/* ------------------------------------------------------------------ *
 * The cloud is running out of room
 *
 * ⚠️ SILENT UNTIL IT MATTERS, and that is the design. The UX review's fifth
 * finding was that the red "not backed up" dot is on from the first paint,
 * including on an empty account with nothing to lose — a permanent warning is
 * wallpaper within a week and stops being read at the moment it becomes true.
 * This returns nothing at all below CLOUD_WARN_AT.
 *
 * ⚠️ SINCE THE SHARDING MIGRATION IT IS UNLIKELY TO EVER FIRE, and that is the
 * point rather than a reason to delete it. `sessions` and `guestSessions` are
 * one document per row now and are not measured against the 1 MiB cap at all,
 * so the collection this warning was written for cannot reach it. What is left
 * under the cap is the small stuff — benchmarks, weigh-ins, programmes — and
 * the judgement that none of those grow without limit is a JUDGEMENT. This
 * exists so that being wrong about it is visible rather than silent, on
 * whichever collection is actually filling up, priced from that account's own
 * rows.
 *
 * ⚠️ IT NAMES A NUMBER OF RECORDS, NOT A PERCENTAGE ALONE. "84 % full" is not
 * an instruction. "About 170 more weigh-ins" is the same fact in the unit the
 * person actually thinks in, and it is derived from THEIR rows rather than from
 * a population average.
 * ------------------------------------------------------------------ */

// What one row of each collection is called out loud. The sharded collections
// are kept in the table even though the check no longer prices them: this is a
// naming table, and a name that costs nothing is cheaper than the bug where
// something is re-included upstream and the sentence reads "12 more records".
const ROW_NOUN = {
  sessions: ['workout record', 'workout records'],
  guestSessions: ['guest workout', 'guest workouts'],
  workouts: ['workout', 'workouts'],
  benchmarks: ['benchmark', 'benchmarks'],
  bodyWeight: ['weigh-in', 'weigh-ins'],
  customExercises: ['custom exercise', 'custom exercises'],
  systems: ['program', 'programs'],
  goals: ['goal', 'goals'],
  settings: ['setting', 'settings'],
};

// Exported for the tests, not for another screen. The only branch that matters
// is one nobody will see until it is already too late to design it, so it is
// driven directly rather than through a Settings render that cannot reach it —
// `cloudUsage()` returns null on every backend a test can stand up.
export function cloudFullWarning(usage) {
  if (!usage || usage.fraction < CLOUD_WARN_AT) return null;
  const [one, many] = ROW_NOUN[usage.collection] || ['record', 'records'];
  const left = usage.rowsLeft;

  // ⚠️ THE "FULL" BRANCH KEYS OFF ROOM FOR ONE MORE ROW, NOT OFF 100 %. The
  // stored document can never be over the cap — the write that put it there
  // would have been refused — so a `fraction >= 1` test describes a state
  // nothing can reach. What is reachable is sitting at 99 % with every new
  // save bouncing, and that is the state a user is actually in when they come
  // looking at this screen.
  const full = left === 0;

  return el('div', { class: 'storage-warning' },
    el('b', { text: full
      ? 'Your account has no room for new ' + many
      : 'Your account is running out of room' }),
    ' ',
    // 🔄 words P1 (2026-09-27): WHAT stays (full / how much room, and the one
    // thing to do); why a backup is the answer goes behind the ?.
    full
      ? 'New ones are being refused. Download a backup now.'
      : `Your ${many} use ${Math.round(usage.fraction * 100)} % — room for `
        + `${left === 1 ? `one more ${one}` : `about ${left} more`}. Download a backup.`,
    ' ',
    helpDot(full
      ? `Your ${many} have reached the size limit for one account. A backup holds everything `
        + 'and is not subject to this limit.'
      : `After that, new ${many} stop saving to your account. A backup means nothing depends on `
        + 'the cloud copy alone.',
    { label: 'Why download a backup', title: 'Account space' }),
  );
}

/**
 * A yes/no setting as a real switch — review 2026-09-24. Tim prefers a switch to a
 * button for on/off (design taste #7); as two chips, "Off" was a filled amber chip
 * and read like an active choice. The label and the switch share one row; the
 * label is the switch's accessible name, and `aria-checked` is its state.
 * Multi-choice settings (theme, colour, units) keep their chips.
 */
/* 🆕 A SAVE THAT FAILS PUTS THE KNOB BACK — overhaul 2026-09-27 (settings ST-2a).
 * The switch flips the moment it is tapped (nothing waits on a network), and
 * `onChange` may now return a promise. If that promise rejects, the knob springs
 * back to where it was: in the demo "Findable by name" used to toast an error
 * and stay OFF though nothing had changed — a control that lied. A plain return
 * (or a promise that resolves) keeps the new state, exactly as before.
 * `opts.help` puts a "?" beside the label (Rule 9: beside its text, says WHY). */
export function onOffSwitch(label, on, onChange, opts = {}) {
  const id = `sw-${label.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  const sw = el('button', {
    type: 'button', class: 'switch', role: 'switch', id,
    'aria-checked': String(Boolean(on)),
    onClick: () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      const set = (v) => { sw.setAttribute('aria-checked', String(v)); springKnob(sw.firstChild, v); };
      set(next);
      let result;
      try { result = onChange(next); } catch (err) { result = Promise.reject(err); }
      if (result && typeof result.then === 'function') {
        result.then(null, () => {
          // Only if nothing newer has been asked for since.
          if (sw.getAttribute('aria-checked') === String(next)) set(!next);
        });
      }
    },
  }, el('span', { class: 'switch-knob', 'aria-hidden': 'true' }));
  const name = el('label', { for: id, text: label });
  return el('div', { class: 'switch-row' },
    opts.help
      ? el('div', { class: 'help-line' }, name,
        helpDot(opts.help, { label: opts.helpLabel || `Why ${label.toLowerCase()}`, title: label }))
      : name,
    sw,
  );
}

/* 🆕 THE KNOB IS AN OBJECT — Motion 2 · Data. It crosses the track on a spring
 * with a touch of give (ζ≈0.7, ~1px past the end and back) and stretches along
 * the way it is travelling, in proportion to its speed, so it reads as a thing
 * thrown rather than a picture swapped. The CSS keeps the rest positions; this
 * writes the transform only while moving and hands back to the stylesheet at
 * rest. Reduced motion / jsdom: nothing inline, the CSS state is the answer. */
const KNOB_TRAVEL = 18;          // px, matches `.switch[aria-checked="true"] .switch-knob`
const KNOB_SPRING = { k: 600, c: 34 };
const knobs = new WeakMap();
function springKnob(knob, on) {
  if (!knob || !motionAllowed()) return;
  const prev = knobs.get(knob);
  const from = prev && prev.active ? prev.value : (on ? 0 : KNOB_TRAVEL);
  const velocity = prev && prev.active ? prev.velocity : 0;
  if (prev && prev.active) prev.stop();
  knob.classList.add('m2-knob');
  let ctl = null;
  ctl = spring({
    from, to: on ? KNOB_TRAVEL : 0, velocity, preset: KNOB_SPRING, precision: 0.05,
    onUpdate: (x) => {
      const v = ctl ? Math.abs(ctl.velocity) : 0;
      const s = Math.min(0.2, v / 1000);
      knob.style.transform = `translateX(${x.toFixed(2)}px) scale(${(1 + s).toFixed(3)}, ${(1 - s * 0.6).toFixed(3)})`;
    },
    onRest: () => {
      if (ctl && knobs.get(knob) !== ctl) return; // a newer throw owns the knob
      knob.style.transform = '';
      knob.classList.remove('m2-knob');
    },
  });
  knobs.set(knob, ctl);
}

/* 🆕 A THEME CHANGE SPREADS FROM THE CONTROL YOU TOUCHED — Motion 2 · Data. A
 * circle grows out of the tapped chip until it covers the screen, the new theme
 * inside it (`document.startViewTransition`, a real snapshot of both). Where
 * the engine has no View Transitions, or the reader asked for less motion, the
 * theme simply switches, as it always did. `m2-theme-vt` scopes the CSS to this
 * one transition so any other view transition in the app keeps its own. */
function revealTheme(apply, from) {
  const root = document.documentElement;
  if (!motionAllowed() || typeof document.startViewTransition !== 'function' || !from) { apply(); return; }
  const r = from.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const R = Math.hypot(Math.max(cx, window.innerWidth - cx), Math.max(cy, window.innerHeight - cy));
  root.classList.add('m2-theme-vt');
  let vt;
  try { vt = document.startViewTransition(apply); } catch (_) { root.classList.remove('m2-theme-vt'); apply(); return; }
  vt.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0px at ${cx}px ${cy}px)`, `circle(${R.toFixed(0)}px at ${cx}px ${cy}px)`] },
      { duration: 240, easing: 'cubic-bezier(.2, .7, .2, 1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
  vt.finished.finally(() => root.classList.remove('m2-theme-vt'));
}

/* 🆕 The choices the Weights rows offer (overhaul 2026-09-27, settings ST-4/ST-5).
 * ONE list, owned by units.js (the same lists `setWeightPrefs` validates
 * against), so Settings can never offer a value the engine then refuses.
 * The fallbacks only cover an older units.js. Values are in the unit shown. */
const STEP_OPTIONS = units.WEIGHT_STEP_OPTIONS || { lbs: [2.5, 5], kg: [1, 1.25, 2.5] };
const STEP_DEFAULT = units.DEFAULT_WEIGHT_STEP || { lbs: 5, kg: 2.5 };
const BAR_OPTIONS = units.BAR_OPTIONS || { lbs: [45, 35, 15], kg: [20, 15, 10] };
const PLATE_OPTIONS = units.PLATE_OPTIONS
  || { lbs: [55, 45, 35, 25, 10, 5, 2.5, 1.25], kg: [25, 20, 15, 10, 5, 2.5, 1.25, 0.5] };

export async function SettingsView() {
  // ⚠️ SLIMMED 2026-08-26 on Tim's instruction: the profile row, the backup /
  // restore card and Delete all data moved to the ACCOUNT screen (the profile
  // icon), where the person lives. Settings is how the app looks and reads;
  // the account is who you are and what you own. views-account.js
  // `personalSections()` is where all of it went.
  const [settings, accountState] = await Promise.all([
    store.getSettings(), auth.state(),
  ]);
  const accountLine = describeAccount(accountState, auth.configured());

  // 🆕 'auto' follows the phone (ST-10). app.js owns the live listener at boot;
  // here the choice is painted at once, resolved against the phone right now.
  const phoneTheme = () => (typeof window !== 'undefined' && window.matchMedia
    && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  function setTheme(theme, e) {
    const shown = theme === 'auto' ? phoneTheme() : theme;
    const was = document.documentElement.getAttribute('data-theme');
    // ⚠️ 'auto' ITSELF, not the phone's current answer. Writing the resolved
    // 'dark'/'light' here made app.js record a fixed choice, so Auto stopped
    // following the phone until a relaunch (review item 9). app.js's observer
    // resolves 'auto' in a microtask, before the next paint.
    const apply = () => document.documentElement.setAttribute('data-theme', theme);
    if (was === shown) apply();
    else revealTheme(apply, e.currentTarget || e.target);
    saveAndSeed({ theme });
    pressOnly(e);
  }

  // One pressed chip in a chip row — the button tapped, even if a child was hit.
  function pressOnly(e) {
    const chip = (e.target.closest && e.target.closest('.chip')) || e.target;
    chip.parentElement.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
    chip.setAttribute('aria-pressed', 'true');
  }

  // 🚨 EVERY WRITE GOES THROUGH store.saveSettings (the queue), and the weight
  // prefs are re-seeded from what was actually saved, so the stepper, warm-ups
  // and plate labels read the new step or plates on the very next render.
  // `setWeightPrefs` is the WEIGHTS builder's (units.js); guarded until it lands.
  function saveAndSeed(patch) {
    return store.saveSettings(patch).then((next) => {
      Object.assign(settings, patch);
      if (typeof units.setWeightPrefs === 'function') units.setWeightPrefs(next || settings);
      return next;
    });
  }

  // The colour direction — Tim liked all three options, so all three shipped
  // as a choice (2026-08-26). Applied instantly, like the theme; 'gold' is
  // the original and clears the attribute so bare :root rules apply.
  function setPalette(palette, e) {
    if (palette === 'gold') document.documentElement.removeAttribute('data-palette');
    else document.documentElement.setAttribute('data-palette', palette);
    saveAndSeed({ palette });
    pressOnly(e);
  }

  const PALETTES = [
    ['gold', 'Gold', '#D99A3E'],
    ['teal', 'Teal', '#3BC0AB'],
    ['indigo', 'Indigo', '#93A5FF'],
    ['ember', 'Ember', '#C98A2E'],
  ];
  const currentPalette = ['teal', 'indigo', 'ember'].includes(settings.palette)
    ? settings.palette : 'gold';

  // Changing this shows or hides a readout. It touches no stored number and no
  // rating: the levels are computed from percentiles either way.
  // 🔄 The three yes/no settings are switches since review 2026-09-24 (`onOffSwitch`),
  // which flips its own state, so these only save and say so.
  function setMoreDetails(on) {
    toast(on ? 'Showing percentiles' : 'Showing rankings only');
    return saveAndSeed({ moreDetails: on });
  }

  // Shows or hides the rest bar on the workout screen. Nothing stored changes;
  // a draft's old restStartedAt just stops being painted.
  function setRestTimer(on) {
    toast(on ? 'Rest timer on' : 'Rest timer off');
    return saveAndSeed({ restTimer: on });
  }

  /* 🔄 ~~Findable by name~~ and ~~Ask before adding group workouts~~ LEFT
   * SETTINGS ON 2026-09-27 (overhaul, settings ST-2b/ST-3): both are about what
   * other people may see or put in your account, and privacy lives in Account
   * (design taste #8). views-account.js "Who can see you" holds them now. */

  // Changing units re-labels the app; it does NOT touch a single stored number.
  // Everything is kept in pounds, so switching back and forth is lossless.
  function setUnits(u, e) {
    units.setUnits(u);
    pressOnly(e);
    toast(u === 'kg' ? 'Showing kilograms' : 'Showing pounds');
    // The steps and plates rows are per unit, so they redraw in the new one.
    paintWeights();
    return saveAndSeed({ units: u });
  }

  /* ---- 🆕 Weights: steps and plates (ST-4, ST-5) ----
   * Stored per unit, in that unit (`weightStep: {lbs, kg}`,
   * `plates: {lbs: {bar, have}, kg: {…}}`), and ALWAYS written whole: the store
   * merges one level deep, so saving `{plates: {kg: …}}` alone would wipe lbs.
   * Absent means today's behaviour — 5 lb / 2.5 kg, and plates.js's inventories. */
  const unitNow = () => (units.units() === 'kg' ? 'kg' : 'lbs');
  const stepFor = (u) => {
    const saved = settings.weightStep && Number(settings.weightStep[u]);
    return STEP_OPTIONS[u].includes(saved) ? saved : STEP_DEFAULT[u];
  };
  const platesFor = (u) => {
    const inv = u === 'kg' ? plates.KG_INVENTORY : plates.LB_INVENTORY;
    const def = (units.DEFAULT_PLATES && units.DEFAULT_PLATES[u]) || { bar: inv.bar, have: inv.plates };
    const saved = settings.plates && settings.plates[u];
    const bar = saved && BAR_OPTIONS[u].includes(Number(saved.bar)) ? Number(saved.bar) : def.bar;
    const have = saved && Array.isArray(saved.have)
      ? PLATE_OPTIONS[u].filter((p) => saved.have.map(Number).includes(p))
      : [...def.have];
    return { bar, have };
  };
  const bothPlates = () => ({ lbs: platesFor('lbs'), kg: platesFor('kg') });
  const platesText = (u) => {
    const p = platesFor(u);
    return `${trimNum(p.bar)} bar · ${p.have.length ? p.have.map(trimNum).join(' ') : 'none'}`;
  };

  function setStep(value, e) {
    const u = unitNow();
    pressOnly(e);
    return saveAndSeed({ weightStep: { lbs: stepFor('lbs'), kg: stepFor('kg'), [u]: value } });
  }

  function openPlatesSheet() {
    const u = unitNow();
    let draft = platesFor(u);
    const body = el('div', { class: 'plates-sheet' });
    const save = () => {
      const all = bothPlates();
      all[u] = { bar: draft.bar, have: [...draft.have] };
      settings.plates = all;      // the row repaints from what is being saved
      paintWeights();
      return saveAndSeed({ plates: all });
    };
    const draw = () => setChildren(body,
      el('div', { class: 'field' },
        el('div', { class: 'section-label', text: 'Bar' }),
        el('div', { class: 'chips' }, BAR_OPTIONS[u].map((b) => el('button', {
          class: 'chip', 'aria-pressed': String(draft.bar === b), text: `${trimNum(b)} ${u}`,
          onClick: () => { draft = { ...draft, bar: b }; draw(); save(); },
        })))),
      el('div', { class: 'field' },
        el('div', { class: 'help-line' },
          el('div', { class: 'section-label', text: 'Plates you have' }),
          helpDot('Plate labels and warm-ups only use plates you own.',
            { label: 'Why plates matter', title: 'Plates you have' })),
        plateChips()),
    );
    const plateChips = () => el('div', { class: 'chips' }, PLATE_OPTIONS[u].map((p) => el('button', {
      class: 'chip', 'aria-pressed': String(draft.have.includes(p)), text: trimNum(p),
      onClick: () => {
        const have = draft.have.includes(p) ? draft.have.filter((x) => x !== p) : [...draft.have, p];
        draft = { ...draft, have: PLATE_OPTIONS[u].filter((x) => have.includes(x)) };
        draw(); save();
      },
    })));
    draw();
    openSheet({ title: `Plates (${u})`, body });
  }

  // A switch whose key is ON by absence (`!== false`), saved through the queue.
  const onByAbsence = (key, word) => (on) => {
    toast(`${word} ${on ? 'on' : 'off'}`);
    return saveAndSeed({ [key]: on });
  };

  // 🆕 Glass effects (key `glass`, on by absence). app.js paints
  // `<html data-glass="off">` at boot; this paints it at once.
  function setGlass(on) {
    if (on) document.documentElement.removeAttribute('data-glass');
    else document.documentElement.setAttribute('data-glass', 'off');
    return saveAndSeed({ glass: on });
  }

  /* ---- 🆕 Compared to — a door to the muscle map's own sheet (ST-14) ----
   * ONE sheet and one stored value: this opens `openCompareSheet` from
   * views-muscles.js rather than a second copy. Its row says the preset. */
  const compareName = () => {
    const profile = { gender: settings.gender || null };
    if (matchesPreset(settings.compare, 'like-me', profile)) return 'Like me';
    if (matchesPreset(settings.compare, 'everyone', profile)) return 'Everyone';
    return 'Custom';
  };
  const compareValue = el('span', { class: 'set-value', text: compareName() });
  async function openCompare() {
    const opener = muscleViews.openCompareSheet;
    if (typeof opener !== 'function') { toast('Could not open that just now'); return; }
    let profile = { gender: settings.gender || null, compare: normalizeCompare(settings.compare) };
    try { const got = await muscleStrength(); if (got && got.profile) profile = got.profile; } catch (_) { /* the plain profile still works */ }
    opener(profile, (next) => {
      settings.compare = next;
      compareValue.textContent = compareName();
    });
  }

  // A one-line row that opens a sheet: label left, and on the right a chip that
  // shows the current value and opens the choices — the same shape as the chip
  // rows around it, so it needs no new style.
  const doorRow = (label, value, onClick) => el('div', { class: 'switch-row set-door' },
    el('label', { text: label }),
    el('button', {
      type: 'button', class: 'chip set-door-chip', 'aria-haspopup': 'dialog', onClick,
    }, value, el('span', { 'aria-hidden': 'true', text: ' ›' })),
  );

  // A one-line row of chips: label (and its ?) left, the chips right, and an
  // optional short note between them (Units' "Display only.").
  const chipRow = (label, chips, help, note = null) => el('div', { class: 'switch-row set-chips' },
    help || note ? el('div', { class: 'help-line' }, el('label', { text: label }), help, note)
      : el('label', { text: label }),
    el('div', { class: 'chips tight' }, chips),
  );

  const weightsHost = el('div', { class: 'set-rows' });
  function paintWeights() {
    const u = unitNow();
    setChildren(weightsHost,
      chipRow('Units', [
        el('button', { class: 'chip', 'aria-pressed': String(u !== 'kg'), text: 'lbs', onClick: (e) => setUnits('lbs', e) }),
        el('button', { class: 'chip', 'aria-pressed': String(u === 'kg'), text: 'kg', onClick: (e) => setUnits('kg', e) }),
      ], helpDot('Switching never changes anything you have recorded — weights are stored one way '
        + 'and only the label changes.', { label: 'Why switching is safe', title: 'Units' }),
      /* ⚠️ THE SAFETY HALF STAYS IN THE OPEN (Rule 9): it is a statement about
       * the reader's data. HOW that is true is behind the ?. On the row itself,
       * between the label and the chips, so it costs no line. */
      el('span', { class: 'field-help set-note', text: 'Display only.' })),
      chipRow('Weight steps', STEP_OPTIONS[u].map((s) => el('button', {
        class: 'chip', 'aria-pressed': String(stepFor(u) === s), text: trimNum(s),
        onClick: (e) => setStep(s, e),
      })), helpDot('Smaller steps let suggestions add weight when you own micro-plates.',
        { label: 'Why weight steps', title: 'Weight steps' })),
      doorRow('Plates', el('span', { class: 'set-value', text: platesText(u) }), openPlatesSheet),
    );
  }
  paintWeights();

  const group = (label, ...rows) => el('div', { class: 'field set-group' },
    el('div', { class: 'section-label', text: label }), ...rows);

  const tourRow = el('div', { class: 'switch-row set-chips' },
    el('div', { class: 'chips tight' },
      el('button', {
        class: 'chip', text: 'Take the tour',
        onClick: () => import('./tour.js').then((m) => m.startTour())
          .catch(() => toast('Could not open that just now')),
      }),
      el('button', {
        class: 'chip', text: 'Find me a program',
        onClick: () => import('./onboarding.js').then((m) => m.openOnboarding({}))
          .catch(() => toast('Could not open that just now')),
      }),
    ));

  /* 🔄 REGROUPED 2026-09-27 (overhaul, settings ST-11): Look · Weights ·
   * Workout · Data · Help, then one Account row. Every control is ONE line —
   * label left, control right — and the sentences that sat under each one went
   * behind its "?" (Tim: labels 1–3 words, the ? says WHY). Two lines stay in
   * the open because they are about the reader's data (Rule 9): Units "Display
   * only." and More details "Your ranking doesn't change." ≤70 visible words. */
  const theme = ['light', 'auto'].includes(settings.theme) ? settings.theme : 'dark';
  return screenShell({
    title: 'Settings',
    back: () => go('#/home'),
    scroll: [
      group('Look',
        chipRow('Theme', [['dark', 'Dark'], ['light', 'Light'], ['auto', 'Auto']].map(([key, name]) =>
          el('button', {
            class: 'chip', 'aria-pressed': String(theme === key), text: name,
            onClick: (e) => setTheme(key, e),
          })), helpDot('Auto follows your phone, dark at night and light by day.',
          { label: 'Why Auto', title: 'Theme' })),
        /* The chips' swatches say which colour is which; the ? says the one
         * thing they cannot — that this is not a second theme switch. */
        chipRow('Colour', PALETTES.map(([key, name, swatch]) =>
          el('button', {
            class: 'chip palette-chip',
            'aria-pressed': String(currentPalette === key),
            onClick: (e) => setPalette(key, e),
          },
            el('span', { class: 'palette-dot', style: `background:${swatch}` }),
            name)), helpDot('Works with both Dark and Light. Gold is the original; Teal and Indigo '
          + 'cool the app, Ember warms it.', { label: 'What each colour does', title: 'Colour' })),
        onOffSwitch('Glass effects', settings.glass !== false, setGlass,
          { help: 'Off makes bars and sheets solid.' }),
      ),

      group('Weights', weightsHost),

      group('Workout',
        onOffSwitch('Auto warm-ups', settings.autoWarmups !== false, onByAbsence('autoWarmups', 'Auto warm-ups'),
          { help: 'Adds warm-up sets before heavy lifts. Off: add them yourself.' }),
        onOffSwitch('Set hints', settings.setHints !== false, onByAbsence('setHints', 'Set hints'),
          { help: 'Off hides "% of max" and "to failure" captions. Typo warnings stay.' }),
        /* ⚠️ REST TIMER — OFF BY DEFAULT, Tim's own read of training
         * (2026-08-28): *"I don't love the rest timer personally."* Off means the
         * bar is absent from the workout screen; existing accounts are off by
         * ABSENCE too, deliberately. ST-16 (2026-09-27): the switch and default
         * are unchanged; its sentence moved behind the ?. */
        onOffSwitch('Rest timer', settings.restTimer === true, setRestTimer,
          { help: 'A rest clock at the bottom of the workout. Rest starts when you log a set.' }),
        onOffSwitch('Keep screen on', settings.keepAwake !== false, onByAbsence('keepAwake', 'Keep screen on'),
          { help: 'Stops the phone locking mid-workout, so no unlocking with chalky hands.' }),
      ),

      /* ⚠️ MORE DETAILS — OFF BY DEFAULT, and the default is the point.
       *
       * Tim, 2026-08-25: *"showing the percentile is a little harsh for some
       * people, so I think there should be a setting called 'more details' …
       * but the default is that it's turned off and just shows your ranking
       * (beginner, intermediate, etc.) and not any percentiles anywhere (even
       * though the rankings are still based on the percentiles and stuff)."*
       *
       * ⚠️ IT HIDES A READOUT, NOT A CALCULATION, and the help text says so.
       * Every level still comes from the same percentile it always did; this
       * decides whether the raw number is put in front of you. Hiding a number
       * that is still driving the answer would be dishonest if the app pretended
       * otherwise — so it does not.
       *
       * ⚠️ AND IT IS DELIBERATELY NOT A "SIMPLE MODE". It has one job today.
       * Rolling other things under it later is Tim's stated plan; naming it for
       * a scope it does not have yet would be a promise the switch cannot keep.
       */
      group('Data',
        // The ? sits beside its label, like every other row (review item 16).
        onOffSwitch('More details', settings.moreDetails === true, setMoreDetails, {
          help: 'The rankings are Beginner through Elite, and they are worked out from the same '
            + 'percentile whichever way this is set. It only decides how much of the working you '
            + 'see.',
          helpLabel: 'What more details actually changes',
        }),
        /* 🚨 "YOUR RANKING DOESN'T CHANGE" DOES NOT GO BEHIND THE ?, and that is
         * the whole reason this switch is honest. It changes what the reader
         * thinks the ranking IS — somebody who believes turning this off gives
         * them a gentler level has been misled by a setting. */
        el('div', { class: 'field-help', text: 'Adds the percentile. Your ranking doesn\'t change.' }),
        doorRow('Compared to', compareValue, openCompare),
      ),

      /* 🆕 HELP — moved here from Account (onboarding O-12): the tour's own last
       * stop says "Replay this tour from here". */
      group('Help', tourRow),

      /* 🔄 ~~THE GOALS ROW LIVED HERE~~ **IT IS ON PROFILE SINCE 2026-09-11**,
       * step 4 of the Data/Profile split (`direction.md` §4b, `progress.md` Open
       * work 29). The old comment is worth keeping because its argument is the
       * one that moved it: *"a route with no way in is deleted in every sense
       * that matters to a user"* — 2026-08-25 took Goals off the bottom bar for
       * the calendar and Settings was the way in it was given.
       *
       * 🚨 IT IS GONE FROM HERE RATHER THAN LEFT AS A SECOND DOOR, and that is
       * what makes this a move. `#/me` is a TAB; this row is three taps behind
       * an icon, on the screen Tim called crowded. Two doors would leave the app
       * with two answers to "where are my goals" and the worse one nearer the
       * top. `#/goals` still resolves for anything bookmarked. */
      // One pointer, not the details: profile, backup and delete moved to the
      // Account screen (2026-08-26, Tim). The row survives so somebody who has
      // always found them here is redirected rather than stranded.
      // 🔄 ST-12 (2026-09-27): "Account", no sub-line — the old sub was
      // migration wording from 2026-08-26.
      el('a', { class: 'row', href: '#/account' },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: 'Account' }),
        ),
        el('span', { class: 'row-chev' }, chevron()),
      ),

      // 🔄 W-9/W-22 (2026-09-27): no footer in the demo — the demo bar on every
      // screen already says nothing is saved. Real accounts keep theirs.
      accountState.mode === 'demo' ? null
        : el('div', { style: 'font-size:12.5px;color:var(--ink-faint);text-align:center;line-height:1.5' },
          'Fitness Tracker · ' + accountLine.sub.toLowerCase()),
    ],
  });
}

/* ================================================================== *
 * Volume — weekly sets per muscle group (2026-08-31)
 *
 * D3, and it has been called "the headline metric" since the first day of this
 * project: hypertrophy responds to hard sets per muscle per week. The app has
 * been able to compute it for a year — `weeklyVolume()` rates every programme
 * with it — and has only ever SHOWN it for one goal muscle on a screen most
 * people never open. This is that number, for every muscle, from what was
 * actually recorded rather than from what was planned.
 *
 * ⚠️ THE TIERS ARE NOT TARGETS, AND THE SCREEN HAS TO KEEP SAYING SO. They come
 * from Table 3 of Pelland et al. and describe what ANOTHER SET BUYS at that
 * volume — "lower efficiency" means each extra set does less, not that you are
 * doing too much. Rule 6: the app does not get an opinion it has not earned, and
 * "more is better up to a point and worse after it" is not a finding this
 * evidence supports. So nothing here is coloured good or bad, there is no target
 * line, and the one threshold drawn is the one the source states outright —
 * 4 sets a week, below which no detectable change is expected.
 *
 * ⚠️ AND IT COUNTS EVERY SET YOU LOGGED, WARM-UPS INCLUDED. That is the open UX
 * question this project records (Open work 0c) and it is Tim's call, not this
 * screen's: excluding light sets would also throw away back-off work, which is
 * often the hardest set of the session. Until he decides, the screen says what
 * it counts rather than quietly counting something else.
 * ================================================================== */

// Both survive leaving the screen, for the same reason `calMode` does: somebody
// reading three months of volume should not be dropped back to four weeks by a
// trip to the calendar.
let volDays = 28;
let volOpen = null;

const VOL_WINDOWS = [[28, '4 weeks'], [56, '8 weeks'], [84, '12 weeks']];

// One decimal, because half sets are the whole point of fractional counting —
// but never a bare "12.0", which reads as false precision on a count.
const fmtSets = (n) => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');

/**
 * One muscle's row under the figure.
 *
 * ⚠️ IT SELECTS, IT NO LONGER EXPANDS — changed when the body map arrived
 * (2026-09-01). The row used to open its own copy of the working; with the
 * figure above it that would be the same block on screen twice, which is the
 * fault Tim named on the set row (*"it doesn't have 2 places for the same
 * thing"*) arriving on a different screen. The working has one home now, in the
 * panel under the figure, and this row is one of the two ways to point at it.
 */
/* ⚠️ THE `perWeek` FLAG IS GONE FROM THIS FAMILY OF FUNCTIONS (2026-09-06), and
 * its absence is the point — see the block above `renderVolumePane`'s span line.
 * The row, the panel, the contributor list, the figure's colours and the legend
 * are all a RATE, unconditionally, because a flag threaded through five places
 * is five chances to print a window total under a weekly heading. */
function volRow(m, scale, open, onToggle) {
  const value = m.weeklySets;
  const none = value <= 0;

  /* 🔄 ONE LINE A ROW — screens SC-4, 2026-09-27. The row was three lines (name
   * and number, bar, then tier · days a week), so thirteen muscles ran ~730px
   * under the figure. The tier and the days a week are the WORKING, and the
   * working has one home: the panel a tap opens (`volDetail`). The row keeps
   * name · bar · number. A zero row still SAYS "Nothing logged" in the number's
   * place, because a blank would read as a missing figure (zero sets IS one).
   * The bar is painted from the same ramp as the figure and the key, so a row
   * and its muscle on the body are the same colour. */
  const shade = volumeShade(value);
  const btn = el('button', {
    class: 'vol-row' + (none ? ' is-none' : ''),
    'aria-pressed': String(open),
    dataset: { muscle: m.muscle },
    onClick: onToggle,
  },
    el('span', { class: 'vol-head' },
      el('span', { class: 'vol-name', text: m.muscle }),
      el('span', { class: 'vol-num' },
        none ? el('span', { class: 'vol-unit', text: 'Nothing logged' }) : el('b', { text: fmtSets(value) }),
        none ? null : el('span', { class: 'vol-unit', text: ' / wk' }),
      ),
    ),
    // Decorative: every number and every label above and below it is already
    // text, so the bar adds shape rather than meaning. A screen reader that
    // announced it would be reading the same figure twice.
    el('span', { class: 'vol-track', 'aria-hidden': 'true' },
      el('span', {
        class: 'vol-fill',
        style: `width:${Math.min(100, (value / scale) * 100).toFixed(2)}%;background:var(--vol-${shade.key})`,
      }),
      // The one threshold the source actually states; its label is once, above the list.
      el('span', { class: 'vol-med', style: `left:${Math.min(100, (4 / scale) * 100).toFixed(2)}%` }),
    ),
  );

  return el('div', { class: 'vol-item' }, btn);
}

/**
 * What is behind one muscle's number.
 *
 * ⚠️ THE CONTRIBUTORS ARE THE POINT OF THIS BLOCK. A weekly set count is a
 * derived figure built out of a fractional rule most people have never heard of,
 * and a derived figure nobody can check is one people either believe too much or
 * stop believing altogether. Naming the exercises and their halves makes it
 * checkable against the sessions they came from — the same argument the muscle
 * panel's "from … and … and …" line makes one screen over.
 */
function volDetail(m, weeks) {
  const hyp = hypertrophyTier(m.weeklySets);
  const str = strengthTier(m.weeklySets);
  // ⚠️ IN THE SAME UNIT AS THE NUMBER ABOVE THEM, which the first version got
  // wrong: the row said 21.8 a week and the list under it said 24, because the
  // store counts a window and the row divides by it. Parts that do not add up to
  // the whole in front of them are worse than no parts at all — the whole reason
  // this block exists is that somebody can check the figure.
  //
  // ⚠️ AND IT IS NO LONGER CONDITIONAL. It used to divide by the weeks only when
  // the rows were showing a rate; the rows always are now, so this always does.
  // The two halves of that pairing must move together or the block is quoting a
  // different quantity in the same column, which is the exact fault above.
  const shown = (sets) => fmtSets(sets / weeks);

  if (!m.contributors.length) {
    /* ⚠️ THE ZERO IS THE FACT; "that is the finding, not a gap" IS WHY.
     * A reader who has just tapped a muscle and been given nothing needs to
     * know the app looked and found nothing — that is WHAT, and it is one
     * sentence. The argument for why an empty answer is the point of the screen
     * is exactly the kind of reasoning Rule 9 puts one tap away. */
    // 🔄 words P1 (2026-09-27): the second line argued with the reader ("that is
    // the finding rather than a gap") and the first already states the finding.
    return el('div', { class: 'vol-detail' },
      el('div', { class: 'field-help', text:
        `Nothing in this window trained ${m.muscle}, directly or through another lift.` }),
    );
  }

  return el('div', { class: 'vol-detail' },
    // The published bands are bands of a WEEKLY dose, so they read against the
    // weekly figure and nothing else. That is now the only figure this screen
    // prints, which is why they are unconditional.
    el('div', { class: 'vol-tier' },
      // 🆕 SC-4: moved here from the row's old second line.
      el('div', { class: 'vol-tier-line' }, el('b', { text: 'Trained: ' }),
        m.daysTrained ? `${fmtSets(m.sessionsPerWeek)} days a week.` : 'never directly — only through other lifts.'),
      el('div', { class: 'vol-tier-line' }, el('b', { text: hyp.label + '. ' }), hyp.detail),
      el('div', { class: 'vol-tier-line' }, el('b', { text: 'For strength: ' }),
        `${str.label.toLowerCase()}. ${str.detail}`),
    ),
    el('div', { class: 'vol-contrib-head', text: 'Where those sets come from — a week' }),
    el('div', { class: 'vol-contrib' },
      ...m.contributors.map((c) => el('div', { class: 'vol-contrib-row' },
        el('span', { class: 'vol-contrib-name', text: c.name }),
        el('span', { class: 'vol-contrib-kind', text: c.kind === 'direct' ? 'direct' : 'half' }),
        el('span', { class: 'vol-contrib-sets', text: shown(c.sets) }),
      )),
    ),
  );
}

/**
 * The figure, coloured by how much work each muscle has been getting.
 *
 * Tim, 2026-09-01: *"the exact same human body display with the coloured muscle
 * groups (exact same picture), but instead coloured them by the number of sets
 * for that muscle group rather than strength."*
 *
 * 🚨 THE SAME `bodySvg()`, THE SAME ART, AND A DIFFERENT MEANING FOR THE COLOUR
 * — which is the thing to be careful about. Two screens now paint the same
 * drawing from two different scales, so everything that STATES what a colour
 * means has to be per-screen: the figure's own accessible label, every muscle's
 * label and title, and the legend under it. Nothing here may say "level".
 *
 * ⚠️ AND THIS MAP HAS NO GREY, WHICH THE STRENGTH ONE CANNOT MANAGE. Over there
 * a muscle with no published standard can never be ranked and is painted grey
 * beside "no data" in the legend — the complaint about abs. Here every muscle
 * has a number, because zero sets IS a number, so every muscle is painted and
 * the one thing this screen cannot do is fail to say something.
 */
/* 🚨 AND THE COLOURS ARE A RATE, WHICH THEY WERE NOT UNTIL 2026-09-06. Under a
 * fortnight this painted `totalSets` — a window total — against `volumeShade()`,
 * whose bands are weekly doses out of the literature. The legend's heading
 * changed to "Sets so far" and the band edges did not, so a nine-day beginner
 * with 21 recorded sets was painted the colour of somebody training hard. That
 * is the fault the key's own header comment describes, arriving through the
 * figure instead of through the chips. One unit, one scale, one key. */
function volumeFigure(data, selected, onPick, sex) {
  const byMuscle = new Map(data.muscles.map((m) => [m.muscle, m]));
  const levels = new Map();
  for (const muscle of MAPPED_MUSCLES) {
    const m = byMuscle.get(muscle);
    const sets = m ? m.weeklySets : 0;
    const shade = volumeShade(sets);
    levels.set(muscle, {
      levelKey: `vol-${shade.key}`,
      // Read out on tap and on hover. The number is the answer; the band is how
      // it is painted, and both are said in words because the colour cannot be
      // trusted to carry it on its own.
      label: `${fmtSets(sets)} sets a week`,
    });
  }
  return bodySvg(levels, selected, onPick, {
    label: 'Muscle groups coloured by how many sets a week each one is getting',
    sex,
  });
}

/**
 * ⚠️ THE KEY SAYS ITS UNIT, and that sentence is here because it was missing.
 * The bands are a RATE — sets a WEEK — and they are therefore the same bands at
 * every window: picking 12 weeks measures a longer stretch, it does not ask more
 * of you. The chips read "10–19" beside a control offering 4, 8 and 12 weeks,
 * and Tim read them as totals for the window and asked (correctly, on that
 * reading) why the ranges did not move with it. The numbers were right; the key
 * was not saying what it was counting.
 *
 * ⚠️ SO THE FIX IS THE LABEL, NOT THE THRESHOLDS. 4, 10 and 20 are weekly doses
 * out of the literature; scaling them by the window would compare somebody's
 * training against a target the research never states.
 */
function volumeLegend(selectedKey) {
  // ⚠️ Read in the direction the RAMP runs — none first, most last — while
  // VOLUME_SHADES is stored descending because that is the order its lookup
  // needs. A key printed against the scale backwards is a key nobody trusts.
  return el('div', { class: 'vol-legend', role: 'list' },
    // ⚠️ "Sets a week", never "Sets so far". The band edges below it are weekly
    // doses and cannot be relabelled without being recomputed; the heading used
    // to switch under a fortnight while they stayed put, which named the wrong
    // quantity over the right numbers.
    el('span', { class: 'vol-legend-unit', text: 'Sets a week' }),
    ...[...VOLUME_SHADES].reverse().map((s) => el('span', {
      class: 'vol-chip' + (s.key === selectedKey ? ' is-on' : ''), role: 'listitem',
    },
      el('i', { style: `background:var(--vol-${s.key})` }),
      s.label,
    )),
  );
}

/**
 * @param {object} [opts]
 * @param {object[]} [opts.rows]  ⚠️ SOMEBODY ELSE'S SESSIONS (2026-09-03). Tim
 *   asked that a friend's volume be readable the way your own is, and the honest
 *   way to do that is to render the SAME screen from their published rows rather
 *   than to write a second, thinner one that drifts. `weeklyVolumeByMuscle()`
 *   takes the rows; everything below here is unchanged.
 * @param {string} [opts.subject]  Whose training this is, for the sentences that
 *   name a person. Absent means yours.
 */
/**
 * A CALENDAR PANE — a friend's fifth tab, and since 2026-09-08 my own sixth.
 *
 * Tim, 2026-09-05: *"with the 'research' tab replaced with that user's
 * 'calendar' data."*
 *
 * 🔄 ~~TWO SUBJECTS, TWO DIFFERENT CALENDARS~~ — ONE CALENDAR SINCE 2026-09-10,
 * Tim: *"When you view a friend's data, you can see their calendar, but can't
 * select between months and years. Make it so you can."*
 *
 * ⚠️ THE SUPERSEDED ARGUMENT IS WORTH KEEPING, because it was right about the
 * hazard and wrong about the remedy. It read: *"Years exists to fit a whole
 * training history on one screen; a friend publishes their most recent sixty
 * sessions, so the squares would thin out and stop partway up the page — a
 * picture of what they SHARE, drawn as though it were a picture of what they
 * have DONE."* Every word of that is still true of the picture. What does not
 * follow is that the view had to be withheld: the same objection applies to
 * their Volume and Graph tabs, which ship with a sentence rather than a
 * refusal, and a screen that thins out and SAYS SO is not the same object as one
 * that thins out silently. See `ownCalendar` for the four things that differ on
 * their page and why each one is an honesty decision.
 *
 * 🛑 WHAT DID NOT SURVIVE THE REVERSAL: the "N days trained" figure. A count of
 * published days printed under the name of a training total is the one thing
 * here that could not be fixed by a caveat, because it is a number rather than
 * an impression — `publishedDaysLabel` in js/year-grid.js.
 *
 * ⚠️ AND THE CELLS STILL GO NOWHERE. `#/day/<iso>` is my own training for that
 * date and there is no equivalent screen for somebody else; their individual
 * workouts are already reachable from the feed and from Recent workouts. So a
 * cell states what they did and is inert, rather than going somewhere wrong.
 */
export async function renderCalendarPane(host, top, opts = {}) {
  const rows = opts.rows || null;
  const who = opts.subject || 'They';
  const activity = await activityByDate(rows);
  const today = todayISO();

  /* 🚨 ONE BUILDER FOR BOTH SUBJECTS. Same code the `#/calendar` route uses, so
   * Months, Years, the readout and the day links cannot differ between the three
   * doors into it — the whole reason the switch reaching a friend's page was a
   * three-line change rather than a second copy of it.
   *
   * ⚠️ `wireSegmented` IS CALLED HERE and it has to be. `screenShell` wires the
   * controls a screen was BUILT with; this control is built later, every time
   * somebody taps back onto this segment, so nothing else would ever see it and
   * the Months/Years pill would be the one segmented control in the app that
   * does not slide. It is idempotent — it marks the bar it has done — so the
   * first render, where the shell wires it too, still gets exactly one pill. */
  if (rows && !activity.size) {
    // Before the switch rather than after it: a Months/Years control over an
    // empty pane offers two ways to look at nothing.
    setChildren(top);
    setChildren(host, emptyState('Nothing recorded yet',
      `${who} has not published any sessions you can read.`));
    return;
  }

  const cal = ownCalendar(activity, today, rows ? { friend: true, who } : {});
  setChildren(top, cal.top);
  cal.paint(host);
  wireSegmented(top);
}

export async function renderVolumePane(host, top, opts = {}) {
  const rows = opts.rows || null;
  const who = opts.subject || null;
  let data = await weeklyVolumeByMuscle(volDays, null, rows);

  const reload = () => renderVolumePane(host, top, opts);
  setChildren(top,
    el('div', { class: 'control-row' },
      el('div', { class: 'chips tight' }, VOL_WINDOWS.map(([days, label]) =>
        el('button', {
          class: 'chip', 'aria-pressed': String(days === volDays), text: label,
          onClick: () => { volDays = days; volOpen = null; reload(); },
        }))),
    ),
  );

  if (!data) {
    setChildren(host, who
      ? emptyState('Nothing in this window',
        `${who} has not published a session in the last ${volDays} days. Try a longer window.`)
      : emptyState(
        'Nothing recorded in this window',
        // 🔄 words P1 (2026-09-27): the unit stays on screen; how a set is
        // counted is the WHY and goes behind emptyState's new ? (ui.js).
        'Weekly sets per muscle fill in as you train.',
        el('a', { class: 'btn primary', href: '#/start', text: 'Record a workout' }),
        { help: 'Every set counts — work through a compound counts half.' },
      ));
    return;
  }

  /* 🚨 A RATE EVEN UNDER A FORTNIGHT — changed 2026-09-06, and this is the note
   * to read before putting the refusal back.
   *
   * This screen used to check `data.enough` (a two-week span) and, below it,
   * print raw window totals under a ⚠️ line saying a weekly figure over a few
   * days is noise. The noise is real. The refusal was still the wrong answer:
   * `m.weeklySets` is computed either way, and "17 sets" is comparable to
   * nothing on the screen it is printed on — not to the 4 / 10 / 20 bands beside
   * it, not to the same muscle at a different window length, not to any figure
   * in the literature. It replaced an imprecise answer with an unanswerable one.
   * docs/direction.md §3.1, Tim: *"something is always better than nothing"*.
   *
   * ⚠️ THE HALF HE KEPT IS *"have a way to be upfront about it"*, and that is
   * two sentences below: the intro names the sessions and the span the rate was
   * measured over, and a short window carries a caveat saying what that does to
   * it. A labelled best-effort rate is not a measurement dressed as a settled
   * one (Rule 5) — what it must never do is print silently.
   *
   * 🚨 AND IT IS ONE UNIT FOR THE WHOLE SCREEN, which is why the `perWeek` flag
   * was deleted rather than pinned to true. The rows, the panel under the
   * figure, the contributor list inside it, the body map's colours and the
   * legend's bands all have to be the same quantity or the parts stop adding up
   * to the whole — the fault `volDetail()`'s header describes. A flag threaded
   * through five call sites is five chances to get that wrong; no flag is none. */
  /* 🆕 EVERY MUSCLE THE FIGURE PAINTS GETS A ROW — review 2026-09-24. The figure
   * walks MAPPED_MUSCLES and paints a missing one at zero; the list walked
   * `data.muscles`, which carries Neck only once somebody trains it — so Neck was
   * coloured on the body with no row under it. A zero row is a measurement here
   * (this screen's own rule: "zero sets IS a number"), so it is added, not skipped.
   * ⚠️ A copy, never a write into `data` — the store's rows stay the store's. */
  const listed = new Set(data.muscles.map((m) => m.muscle));
  data = {
    ...data,
    muscles: [...data.muscles, ...MAPPED_MUSCLES.filter((mu) => !listed.has(mu)).map((mu) => ({
      muscle: mu, weeklySets: 0, totalSets: 0, daysTrained: 0, sessionsPerWeek: 0, contributors: [],
    }))],
  };

  const biggest = Math.max(...data.muscles.map((m) => m.weeklySets), 0);
  // ⚠️ ONE SCALE FOR EVERY ROW, and it is the whole reason the bars are worth
  // drawing: the comparison people actually make on this screen is between their
  // own muscles. Rounded up to a multiple of 4 so the minimum-dose tick lands on
  // a sensible fraction of the track, and floored at 20 so a light week does not
  // draw four sets as a full-width bar.
  const scale = Math.max(20, Math.ceil(biggest / 4) * 4);

  /* ⚠️ THE LIST IS BUILT ONCE AND OPENING A ROW ONLY MOVES CLASSES. Rebuilding
   * it on every tap was the first version and it cannot animate: the replacement
   * node arrives already open, with nothing to move from. It also threw away the
   * bar-growth animation on every tap, which then read as the numbers changing
   * when nothing had. */
  const list = el('div', { class: 'vol-list' });

  /* 🚨 ONE SELECTION, THREE PLACES. Tapping a muscle on the figure and tapping
   * its row are the same act, and they had better not be able to disagree —
   * the figure's outline, the panel under it and the open row all read
   * `volOpen`. The first version had the figure keep its own `selected` (which
   * is what views-muscles.js does, where there is no list to keep in step), and
   * a muscle could be outlined on the body while a different row sat open. */
  const select = (muscle) => {
    volOpen = volOpen === muscle ? null : muscle;
    for (const b of list.querySelectorAll('.vol-row')) {
      b.setAttribute('aria-pressed', String(b.dataset.muscle === volOpen));
    }
    setSelected(figure, volOpen);
    drawPicked();
  };

  setChildren(list, ...data.muscles.map((m) => volRow(
    m, scale, volOpen === m.muscle, () => select(m.muscle),
  )));
  // Motion 2 · Data: the rows' bars measure out on the pane's first show only;
  // a window chip repaints them finished.
  growBars(list, '.vol-fill', `${who ? `them:${who}` : 'me'}|volume`);

  /* ⚠️ A PICK ON THE FIGURE BRINGS ITS DETAILS INTO VIEW — 2026-09-24. On a
   * 659px-tall phone the panel opened at y≈687, below the fold, and nothing
   * moved, so the tap looked like it did nothing. Only the figure does this: a
   * row opens where the finger already is. It waits for the slide-open to end
   * (the timer covers reduced motion, where no transition runs) and jumps
   * rather than glides when the reader asked for less motion. */
  const pickFromFigure = (muscle) => {
    select(muscle);
    if (!volOpen || typeof pickedWrap.scrollIntoView !== 'function') return;
    const still = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let done = false;
    const reveal = () => {
      if (done || !pickedWrap.isConnected || !pickedWrap.classList.contains('is-open')) return;
      done = true;
      pickedWrap.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    };
    pickedWrap.addEventListener('transitionend', reveal, { once: true });
    setTimeout(reveal, still ? 0 : 400);
  };
  const figure = volumeFigure(data, volOpen, pickFromFigure, opts.sex);
  const picked = el('div', { class: 'vol-picked' });
  // ⚠️ The panel is inside the collapsing wrapper the motion pass built, so
  // picking a muscle SLIDES the list down rather than jolting it. Same class,
  // same animation, one level up from where it started this morning.
  const pickedWrap = el('div', { class: 'vol-detail-wrap' + (volOpen ? ' is-open' : '') }, picked);
  const hint = el('div', { class: 'field-help vol-hint' });
  const legendHost = el('div', {});

  function drawPicked() {
    const m = volOpen ? data.muscles.find((x) => x.muscle === volOpen) : null;
    setChildren(legendHost, volumeLegend(m ? volumeShade(m.weeklySets).key : null));
    pickedWrap.classList.toggle('is-open', Boolean(m));
    hint.hidden = Boolean(m);
    hint.textContent = 'Tap a muscle for its exercises.';
    if (!m) return;
    setChildren(picked,
      el('div', { class: 'vol-picked-head' },
        el('span', { class: 'vol-picked-name', text: m.muscle }),
        el('span', { class: 'vol-picked-num' },
          fmtSets(m.weeklySets),
          el('span', { class: 'vol-unit', text: ' / wk' }),
        ),
      ),
      volDetail(m, data.weeks),
    );
  }
  drawPicked();

  // Rounded for the words only: `spanDays` can be fractional (store.js
  // stretches a short window by the mean gap), and `data.weeks` keeps the exact
  // value for the rate. Sweep 2026-10-16: it printed "13.333333333333334 days".
  const spanWhole = Math.round(data.spanDays);
  const span = `${spanWhole} ${spanWhole === 1 ? 'day' : 'days'}`;
  const sess = `${data.sessions} ${data.sessions === 1 ? 'session' : 'sessions'}`;

  setChildren(host,
    el('div', { class: 'vol-pane' },
      el('div', { class: 'vol-intro' },
        /* 🚨 THE SPAN IT WAS ACTUALLY MEASURED OVER IS IN THIS SENTENCE, and
         * that is what earns the rate below it. `data.spanDays` runs from the
         * FIRST session in the window to today, not from the window's own edge
         * — so somebody nine days into training reads "over the last 9 days"
         * under a chip saying 4 weeks, which is the truth about the measurement
         * rather than the truth about the control. */
        // 🔄 words W-16 (2026-09-27): "Sets a week per muscle" was said here AND
        // in the notes, and the key says "Sets a week" too. The facts that earn
        // the rate — how many sessions, over what span — are what stays.
        el('div', { class: 'vol-intro-main', text: `${who ? `${who}: ` : ''}${sess} · last ${span}` }),
        /* ⚠️ A FRIEND'S WINDOW IS NOT THEIR HISTORY, and the screen has to say
         * so. What they publish is their last sixty sessions, so a long window
         * over a busy account can be measuring a shorter stretch than it says.
         * Silence here would let this screen quietly claim to be the same
         * measurement as the one on their own phone. */
        /* ⚠️ WHAT IT IS COUNTED FROM STAYS; THE CONSEQUENCE FOR A BUSY ACCOUNT
         * GOES BEHIND THE ? (Rule 9). "Their most recent sixty sessions" is
         * what this number IS, and without it the reader thinks they are
         * looking at the same figure that friend sees on their own phone. Why a
         * long window can then measure a shorter stretch is the arithmetic. */
        who ? el('div', { class: 'help-line' },
          el('span', { class: 'field-help', text:
            'Their last sixty sessions may cover less than this window.' }),
          helpDot(`If ${who} trains a lot, a long window here may reach further back than what `
            + 'they share, so it can measure a shorter stretch than the chip says.',
          { label: 'Why a long window can measure less' })) : null,
        /* ⚠️ ONE LINE ABOVE THE FIGURE, AND ONLY WHEN IT IS EARNED. The sentence
         * that used to sit here — why weekly sets is the metric — moved to the
         * notes at the bottom: every pixel above the drawing is a pixel off the
         * drawing, and it was repeating what the line above it says.
         *
         * 🚨 THIS IS THE "UPFRONT ABOUT IT" HALF OF §3.1 AND IT IS NOT OPTIONAL.
         * The rate is still shown under a fortnight — see the block above
         * `biggest` — so the caveat is what stops a nine-day window reading as a
         * settled measurement. It states the span, states that the figures are
         * recorded sets stated per week, and states the consequence in the terms
         * that actually move it: one session. It does NOT say the number is
         * wrong, because it is not; it says how much it can move. */
        /* ⚠️ "Measured over N days", NOT "N days of history". `spanDays` runs
         * from the first session INSIDE this window to today, so somebody with a
         * year of training who took three weeks off has a short span and a long
         * history — and on a friend's page the document is only their last sixty
         * sessions either way. The span is a fact about the measurement; history
         * would be a claim about the person. */
        /* ⚠️ SHORTENED, NOT DROPPED (2026-09-07). The span and "not a settled
         * rate" are WHAT the number is and stay on the screen; the arithmetic
         * behind why one session moves it is WHY and went behind the ?. */
        data.enough ? null : el('div', { class: 'help-line'},
          el('span', { class: 'field-help', text:
            'Under two weeks — one session moves this a lot.' }),
          helpDot(`These are the sets you really recorded over ${span}, stated per week. `
            + 'A rate settles over a fortnight, so at this length one session more or less moves it '
            + 'a long way. It steadies as the window fills.',
          { label: 'Why this is not a settled rate' })),
      ),

      el('div', { class: 'vol-figure', style: `--body-ar:${bodyAspect(opts.sex).toFixed(4)}` }, figure),
      legendHost,
      /* 🆕 THE LIST BESIDE THE FIGURE ON A LAPTOP — layout pass 2026-09-25. At
       * 1440 the per-muscle list began 1,081px down, under the fold, with 250px
       * of empty width either side of the bodies. `.vol-side` is the column the
       * Muscles tab's panel is (same widths, same hairline), scrolling on its
       * own; on a phone it is `display: contents` and nothing moves. */
      el('div', { class: 'vol-side' },
      hint,
      pickedWrap,

      // 🆕 SC-4: the tick on every bar is labelled ONCE, here, rather than on
      // every row. Decorative for a screen reader: the notes line says it in words.
      el('div', { class: 'vol-tick-key field-help', 'aria-hidden': 'true' },
        el('span', { class: 'vol-tick-mark', text: '┃' }), ' 4 sets a week'),
      list,

      /* 🚨 FIVE PARAGRAPHS BECAME ONE LINE AND A "?" — 2026-09-07, Tim's ask.
       *
       * ⚠️ NOT ONE WORD OF THE CAVEATS WAS DELETED; they moved. What was on
       * screen was five stacked `.field-help` blocks totalling ~150 words under
       * a body map — the reader's own numbers were above a wall of prose that
       * explained them, and the prose was the same every visit while the
       * numbers were the thing that changed.
       *
       * The line that stays is the four facts a reader needs to READ the
       * screen: the unit, that marked warm-ups are out (since 2026-09-23 they
       * are stored apart; unmarked ones still count), that indirect work is halved,
       * and where the tick is. Everything behind the ? is WHY — why the bands
       * do not move with the window, why there is no target line, why warm-ups
       * cannot be separated, why Core is understated. That is the split the
       * helpDot header describes, and this screen is what it was written for. */
      el('div', { class: 'vol-notes' },
        el('div', { class: 'help-line'},
          el('span', { class: 'field-help', text:
            'Marked warm-ups left out, indirect work counts half, tick at 4.' }),
          helpDot(el('div', {},
            el('p', {}, el('b', { text: 'Always a rate. ' }),
              'Sets a week, so the bands are the same at every window — 12 weeks measures longer, '
              + 'it does not ask more of you.'),
            el('p', {}, el('b', { text: 'No target line. ' }),
              `The tick at 4 is where change starts being detectable. Above it the `
              + 'labels say what another set buys, not what you ought to do.'),
            el('p', {}, el('b', { text: 'Warm-ups. ' }),
              'Sets marked as warm-ups are left out. A warm-up logged as a normal set still counts — '
              + 'the app cannot tell it from a back-off set — so these run a little high if you log '
              + 'warm-ups that way.'),
            el('p', {}, el('b', { text: 'Half a set. ' }), INDIRECT_NOTE_WEEKLY),
            el('p', {}, el('b', { text: 'Core. ' }),
              'Understated for everyone — squats, deadlifts, carries and overhead work all train it '
              + 'and none of them log a set against it.'),
            data.clamped
              ? el('p', {}, el('b', { text: 'One big session. ' }),
                  `A day went past ${SESSION_CEILING} sets on one muscle. Nothing above that has `
                  + 'been measured, so the rest of that day was not counted.')
              : null,
          ), { label: 'How these numbers are counted', title: 'How this is counted' }),
        ),
      ),
      ),
    ));
}

/* ================================================================== *
 * Research — where the numbers come from (2026-08-28, Tim's ask)
 *
 * "I'm really curious about where some of our information is coming from and
 * how the site does its calculations, as well as displaying just useful
 * research on these topics." First exhibit: how average strength moves with
 * age, per muscle group — js/research-data.js carries the data and the full
 * sourcing argument (including why this is NOT drawn from Strength Level:
 * their by-age tables are one shared model wearing eleven names).
 *
 * ⚠️ EIGHT LINES, NOT ELEVEN, AND THE SCREEN SAYS WHY. Chest, Back and Traps
 * have no published per-group age curve — the study behind this chart has no
 * pressing, rowing or shrugging movement. Drawing them anyway would be
 * inventing data on the one screen that exists to show sources.
 * ================================================================== */

// Fixed slot order — identity follows the muscle, never the rank or filter
// state. These are the dataviz reference palette's eight categorical hues,
// validated (scripts run 2026-08-28) against this app's dark surfaces of all
// four palettes and the white light surface: CVD ΔE ≥ 8.4 adjacent, ≥ 3:1
// contrast on dark. Three hues sit under 3:1 on WHITE, which is why the table
// view and the labelled legend exist rather than being nice-to-haves.
const RESEARCH_SLOTS = ['Quads', 'Hamstrings', 'Glutes', 'Calves', 'Shoulders', 'Biceps', 'Triceps', 'Forearms'];

function researchChart({ series, ref, W, H, isolated, focusBand, onBandTap }) {
  const padL = 38, padR = 10, padT = 10, padB = 24;
  const iw = W - padL - padR, ih = H - padT - padB;
  const ages = series[0].points.map((p) => p.age);
  const aMin = ages[0], aMax = ages[ages.length - 1];
  const vMin = 55, vMax = 100;

  const x = (a) => padL + ((a - aMin) / (aMax - aMin)) * iw;
  const y = (v) => padT + ih - ((v - vMin) / (vMax - vMin)) * ih;

  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('class', 'chart research-chart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label',
    'Average strength by age as a percentage of each muscle group’s strongest age group');

  const mk = (tag, attrs, cls) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (cls) n.setAttribute('class', cls);
    svg.append(n);
    return n;
  };

  // Grid: horizontal only, recessive. Direct % labels on the axis.
  for (let v = 60; v <= 100; v += 10) {
    mk('line', { x1: padL, y1: y(v), x2: W - padR, y2: y(v) }, 'chart-grid');
    mk('text', { x: padL - 5, y: y(v) + 3.5, 'text-anchor': 'end' }, 'chart-tick').textContent = `${v}%`;
  }
  for (const a of ages) {
    mk('text', { x: x(a), y: H - 6, 'text-anchor': 'middle' }, 'chart-tick').textContent = String(a);
  }

  // The app's own grading curve — a REFERENCE, not a series: dashed, ink-
  // coloured, under the data lines.
  if (ref && ref.length) {
    mk('path', {
      d: ref.map((p, i) => `${i ? 'L' : 'M'}${x(p.age).toFixed(1)},${y(Math.max(vMin, p.pct)).toFixed(1)}`).join(' '),
      fill: 'none', 'stroke-dasharray': '5 4', 'stroke-width': 1.5,
    }, 'research-ref');
  }

  // Focused band guide, under the lines.
  if (focusBand != null) {
    mk('line', { x1: x(ages[focusBand]), y1: padT, x2: x(ages[focusBand]), y2: padT + ih }, 'research-guide');
  }

  series.forEach((s, si) => {
    const dim = isolated && isolated !== s.muscle;
    const g = mk('g', { opacity: dim ? 0.18 : 1 });
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.age).toFixed(1)},${y(p.pct).toFixed(1)}`).join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', `var(--rs-${si + 1})`);
    path.setAttribute('stroke-width', 2);
    path.setAttribute('stroke-linejoin', 'round');
    g.append(path);
    for (const p of s.points) {
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', x(p.age)); dot.setAttribute('cy', y(p.pct));
      dot.setAttribute('r', focusBand != null && ages[focusBand] === p.age ? 4 : 2.75);
      dot.setAttribute('fill', `var(--rs-${si + 1})`);
      // A 2px surface ring so overlapping markers separate (marks-and-anatomy).
      dot.setAttribute('stroke', 'var(--surface)');
      dot.setAttribute('stroke-width', 1.5);
      g.append(dot);
    }
    // Direct label at line end when isolated — with eight series the legend
    // carries identity; a label per line would be sixteen colliding words.
    if (isolated === s.muscle) {
      const last = s.points[s.points.length - 1];
      mk('text', { x: x(last.age) - 6, y: y(last.pct) - 8, 'text-anchor': 'end', fill: `var(--rs-${si + 1})` },
        'research-line-label').textContent = s.muscle;
    }
  });

  // Tap targets per age band — full column height, far bigger than the marks.
  ages.forEach((a, i) => {
    const half = iw / (ages.length - 1) / 2;
    const r = mk('rect', {
      x: Math.max(padL, x(a) - half), y: padT,
      width: half * 2, height: ih, fill: 'transparent',
    });
    r.style.cursor = 'pointer';
    r.addEventListener('click', () => onBandTap(i));
  });

  return svg;
}

/* ── THE BASICS (2026-08-30, Tim's ask) ───────────────────────────────────────
 *
 * "collect information to educate users on the basics of weightlifting and some
 * of the stuff science has confidently determined… before we put anything on
 * here, we need to be confident."
 *
 * `js/research-topics.js` holds the content, the sources and the rules it was
 * written under. This function only draws it — which is the point of the split:
 * the claims are testable without a DOM, and the word budgets are asserted in
 * `tests/data-layer.test.mjs`.
 *
 * ⚠️ COLLAPSED BY DEFAULT, AND THAT IS THE READABILITY DECISION. Eleven topics
 * open at once is a wall, and Tim's second constraint was that this stays
 * readable. A `<details>` is also the one disclosure widget that is keyboard
 * and screen-reader native without a line of code — the app has already shipped
 * a hand-rolled control that dropped off the accessibility tree once
 * (the set row, 2026-08-25).
 *
 * ⚠️ THE CONFIDENCE PILL CARRIES NO COLOUR. It says the word — "Strong
 * evidence" — and a `limited` one is drawn with a DASHED border, so the
 * strongest and the weakest claims on the page are separable in greyscale, in
 * a screenshot and to a colour-blind reader. Design Rule 5's general form, and
 * the specific fault the 2026-08-25 audit found when level names were painted
 * in the level's own colour (2.83:1 on a light ground).
 */
function confidencePill(level) {
  const c = CONFIDENCE[level] || CONFIDENCE.limited;
  return el('span', {
    class: `rt-conf rt-conf-${level}`,
    title: c.note,
  }, c.label);
}

function sourceLine(topic) {
  const srcs = topicSources(topic);
  return el('div', { class: 'rt-src' },
    el('b', { text: srcs.length === 1 ? 'Source: ' : 'Sources: ' }),
    ...srcs.flatMap((s, i) => [
      i ? ' · ' : null,
      // A source with no verified link is named rather than linked — a wrong
      // link on screen is worse than no link.
      s.url
        ? el('a', { class: 'text-link', href: s.url, target: '_blank', rel: 'noopener', text: s.label })
        : el('span', { text: s.label }),
      s.n ? el('span', { class: 'rt-src-n', text: ` (${s.n})` }) : null,
    ]),
  );
}

/* The disagreement badge.
 *
 * ⚠️ A BADGE RATHER THAN A SECTION, and that was the whole argument. A
 * "where sources disagree" section would hold a second copy of every topic in
 * it, so nothing would have one home and a reader would not know which was
 * canonical. As a flag on the topic itself there is one copy, one place, and
 * the filter chip below does the job the section would have done.
 *
 * It stays rare on purpose — a test caps it at half the topics, because a badge
 * most things carry is a badge that says nothing. */
function contestedBadge(topic) {
  if (!topic.contested) return null;
  const c = topic.contested;
  return el('span', { class: 'rt-contested', title: `${c.what} — ${c.verdict}` },
    'Sources disagree');
}

function topicBlock(topic) {
  return el('details', {
    class: 'rt-topic',
    dataset: {
      topic: topic.id,
      conf: topic.confidence,
      contested: topic.contested ? '1' : '0',
    },
  },
    el('summary', { class: 'rt-summary' },
      el('span', { class: 'rt-head' },
        el('span', { class: 'rt-q', text: topic.question }),
        /* THE HOOK. One sentence, in the collapsed row, so a closed list is
           worth reading rather than a column of headings.
           🚨 It may be as loud as it likes about WHAT the finding is and may
           never overstate HOW SURE anyone is — the confidence pill beside it is
           not decoration, and a hook that outruns it is the exact failure this
           tab exists to argue against. Asserted in tests/data-layer.test.mjs. */
        el('span', { class: 'rt-hook', text: topic.hook }),
      ),
      el('span', { class: 'rt-flags' },
        contestedBadge(topic),
        confidencePill(topic.confidence),
      ),
    ),
    el('div', { class: 'rt-body' },
      el('div', { class: 'rt-lead', text: topic.lead }),
      topic.contested
        ? el('div', { class: 'rt-verdict' },
          el('b', { text: 'Sources disagree. ' }),
          `${topic.contested.what}. `,
          el('span', { class: 'rt-verdict-call', text: topic.contested.verdict }))
        : null,
      el('p', { class: 'rt-answer', text: topic.answer }),
      el('ul', { class: 'rt-points' },
        ...topic.points.map((p) => el('li', {},
          p.myth ? el('b', { class: 'rt-myth', text: `${p.myth} ` }) : null,
          p.text)),
      ),
      el('p', { class: 'rt-caveat' },
        el('b', { text: 'The limit. ' }), topic.caveat),
      sourceLine(topic),
    ),
  );
}

/* Exposed for `tests/research-pane.test.mjs`.
 *
 * ⚠️ The filter chips are behaviour, and behaviour is what a data-layer test
 * cannot reach: every assertion there checks that something is PRESENT in a
 * data structure, and a filter that hides everything is a fully populated
 * structure drawn wrong. This is the only handle the pane needs to be testable,
 * and it is a read-only builder — nothing about it is a second way in for the
 * app itself. */
export function __researchTopicsPane() { return basicsSection(); }

function basicsSection() {
  return el('div', { class: 'rt-section' },
    el('h2', { class: 'research-title', text: 'The basics, and how sure anyone is' }),
    /* ⚠️ THE FRAMING SHRANK; THE TEACHING DID NOT — Tim, 2026-09-07: *"the
     * research section is extreamly wordy and while I do think we need to make
     * the descriptions in that section more clear, we should allow it to
     * describe that section sufficiently."* So this heading blurb is one line
     * and a ?, and the topics below it are untouched: their length is the
     * feature, and `tests/data-layer.test.mjs` already caps it at 45 words an
     * answer and 260 a topic. */
    el('div', { class: 'help-line research-sub' },
      el('span', { class: 'field-help', text:
        // Review 2026-09-24: it ended in the heading's own words; now it adds something.
        'What the research actually supports, rated by strength of evidence.' }),
      helpDot('Every topic says how much to believe it and links what it came from. Every one '
        + 'also names its own weak spot: a finding with nothing to admit usually has not been '
        + 'checked.', { label: 'How to read these' })),
    ...(() => {
      const list = topicList();
      const empty = el('div', { class: 'field-help rt-empty', hidden: true,
        text: 'Nothing matches those filters.' });
      // Built before the row so the filter can hold both and never query the DOM
      // for them — a filter that looks its own list up by class breaks the day
      // this section is drawn twice.
      return [topicFilters(list, empty), list, empty].filter(Boolean);
    })(),
  );
}

/**
 * The topic list, grouped into sections once there are enough topics to need it.
 *
 * ⚠️ THE THRESHOLD IS ABOUT THE LIST, NOT THE SECTION. The plan first said a
 * section appears at eight topics of its own, which read well until the content
 * arrived: "How to train" reached eight while three other sections held two or
 * three, so that rule would have drawn ONE header and left eleven topics loose
 * underneath it. A header over some of a list is worse than no header at all.
 *
 * So the whole list groups, or none of it does, and the line is drawn at 16 —
 * the point where scrolling an ungrouped list costs more than the headers do.
 * Below it the filter chips are the only structure, which is enough for eleven.
 */
function topicList() {
  const list = el('div', { class: 'rt-list' });
  if (TOPICS.length < 16) {
    setChildren(list, ...TOPICS.map(topicBlock));
    return list;
  }
  for (const key of SECTION_ORDER) {
    const inSection = TOPICS.filter((t) => t.section === key);
    if (!inSection.length) continue;
    list.append(el('div', { class: 'rt-group', dataset: { section: key } },
      el('h3', { class: 'rt-group-head', text: SECTIONS[key] }),
      ...inSection.map(topicBlock)));
  }
  return list;
}

/**
 * The filter row: confidence, and whether sources disagree.
 *
 * ⚠️ WHY FILTERS RATHER THAN A TREE — the long version is in
 * `docs/research-plan.md` §2, and the short version is that a tree forces one
 * axis. "How do I train chest" and "how many sets" are both real ways in, and a
 * hierarchy makes the reader pick the one the author happened to choose. A flat
 * list plus facets puts both one tap away from the same place.
 *
 * ⚠️ CONFIDENCE WAS ALREADY A FIELD AND DID NO WORK. It was printed on every
 * row and could not be acted on. Making it a filter is the cheapest way to let
 * somebody say "show me only what is actually settled" — which is the question
 * this tab is for.
 *
 * ⚠️ THE ROW HIDES ITSELF WHEN IT WOULD DO NOTHING. With no contested topics
 * the second chip never renders, and with fewer than three topics neither does
 * the first. A control that cannot change what you see is clutter on a 360px
 * screen, and this app already carries a note about a tab bar that had to
 * scroll because it held two jobs.
 *
 * Filtering is done by toggling a class on the list rather than rebuilding it,
 * so an open `<details>` stays open when the filter changes and nothing loses
 * scroll position.
 */
function topicFilters(list, empty) {
  if (TOPICS.length < 3) return null;

  const state = { conf: 'all', contested: false };
  const chips = [];

  const spec = [{ kind: 'conf', value: 'all', label: 'All' }];
  for (const c of CONFIDENCE_ORDER) {
    const n = TOPICS.filter((t) => t.confidence === c).length;
    // The count is on the chip because "Limited 1" tells you it is worth a tap
    // and "Limited 0" would not have been drawn at all.
    if (n) spec.push({ kind: 'conf', value: c, label: `${CONFIDENCE[c].label.split(' ')[0]} ${n}` });
  }
  if (TOPICS.some((t) => t.contested)) {
    spec.push({ kind: 'contested', value: 'contested', label: 'Sources disagree' });
  }
  if (spec.length < 3) return null;

  const paint = () => {
    for (const { node, kind, value } of chips) {
      const on = kind === 'conf' ? state.conf === value : state.contested;
      node.setAttribute('aria-pressed', on ? 'true' : 'false');
      node.classList.toggle('chip-on', on);
    }
    let shown = 0;
    for (const node of list.querySelectorAll('.rt-topic')) {
      const show = (state.conf === 'all' || node.dataset.conf === state.conf)
        && (!state.contested || node.dataset.contested === '1');
      node.hidden = !show;
      if (show) shown++;
    }
    // A section header over nothing is worse than no header, so a group whose
    // topics are all filtered out goes with them.
    for (const group of list.querySelectorAll('.rt-group')) {
      group.hidden = !group.querySelector('.rt-topic:not([hidden])');
    }
    // §3.1's rule: labelling survives, blank states do not.
    empty.hidden = shown > 0;
  };

  const row = el('div', { class: 'rt-filters', role: 'group', 'aria-label': 'Filter topics' });
  for (const s of spec) {
    const node = el('button', {
      class: 'chip rt-chip',
      type: 'button',
      // The chip's identity lives in the DOM as well as the closure so the pane
      // can be driven from a test without reading its labels, which are prose
      // and will change.
      dataset: { kind: s.kind, value: s.value },
      onClick: () => {
        if (s.kind === 'conf') state.conf = s.value;
        else state.contested = !state.contested;
        paint();
      },
    }, s.label);
    chips.push({ ...s, node });
    row.append(node);
  }
  paint();
  return row;
}

async function renderResearchPane(host, top) {
  setChildren(top);
  const profile = await store.getProfile();
  const gender = profile.gender === 'female' ? 'female' : 'male';
  const series = ageStrengthSeries(gender);
  const ages = series[0].points.map((p) => p.age);
  const ref = appGradingCurve(ageCoefficient, ages[0], ages[ages.length - 1]);

  // Fixed slot order regardless of object iteration details.
  series.sort((a, b) => RESEARCH_SLOTS.indexOf(a.muscle) - RESEARCH_SLOTS.indexOf(b.muscle));

  const state = { isolated: null, focusBand: null };

  const chartHost = el('div', { class: 'research-chart-host' });
  const readout = el('div', { class: 'research-readout', role: 'status' });
  const legend = el('div', { class: 'research-legend' });

  function drawChart() {
    const W = Math.max(300, Math.min(chartHost.clientWidth || 358, 720));
    setChildren(chartHost, researchChart({
      series, ref, W, H: 250,
      isolated: state.isolated, focusBand: state.focusBand,
      onBandTap: (i) => { state.focusBand = state.focusBand === i ? null : i; drawChart(); },
    }));
    renderReadout();
    renderLegend();
  }

  function renderReadout() {
    if (state.focusBand == null) {
      setChildren(readout, el('span', { class: 'research-readout-hint',
        text: 'Tap the chart or a muscle.' }));
      return;
    }
    const i = state.focusBand;
    const shown = state.isolated ? series.filter((s) => s.muscle === state.isolated) : series;
    setChildren(readout,
      el('b', { text: `Around age ${ages[i]}: ` }),
      el('span', {
        text: shown
          .map((s) => `${s.muscle} ${s.points[i].pct}%`)
          .join(' · '),
      }));
  }

  function renderLegend() {
    setChildren(legend,
      ...series.map((s, si) => el('button', {
        class: 'chip research-key',
        'aria-pressed': String(state.isolated === s.muscle),
        onClick: () => { state.isolated = state.isolated === s.muscle ? null : s.muscle; drawChart(); },
      },
        el('span', { class: 'rs-dot', style: `background:var(--rs-${si + 1})` }),
        s.muscle,
      )),
      el('span', { class: 'chip research-key research-key-ref' },
        el('span', { class: 'rs-dot rs-dot-ref' }),
        'App’s grading curve'),
    );
  }

  // The full numbers, for anyone the lines are too thin or too pale for —
  // and the relief the light-mode contrast WARN obligates.
  const table = el('details', { class: 'research-table' },
    el('summary', { text: 'Show as a table' }),
    el('div', { class: 'research-scroll' },
      el('table', {},
        el('thead', {}, el('tr', {},
          el('th', { text: 'Muscle group' }),
          ...ages.map((a) => el('th', { text: `~${a}` })))),
        el('tbody', {}, ...series.map((s) => el('tr', {},
          el('th', { text: s.muscle }),
          ...s.points.map((p) => el('td', { text: `${p.pct}%` }))))),
      )),
    el('div', { class: 'field-help', text:
      '100% is that muscle group’s strongest age group. Column headings are the average age '
      + 'of the people measured in each group.' }),
  );

  setChildren(host,
    el('div', { class: 'research-pane' },
      // The basics lead, because they answer questions somebody arrived with.
      // The age chart is the exhibit underneath them.
      basicsSection(),
      el('div', { class: 'rt-rule' }),
      el('h2', { class: 'research-title', text: 'How strength changes with age' }),
      el('div', { class: 'field-help research-sub', text:
        `Average ${gender === 'female' ? 'women’s' : 'men’s'} strength by age, each muscle group as a % of its own strongest `
        + 'age group — measured, not modelled, which is why the lines differ and why the axis '
        + `stops where the people do (${ages[0]} to ${ages[ages.length - 1]}).` }),
      chartHost,
      readout,
      legend,
      table,
      el('div', { class: 'research-notes' },
        el('p', {}, el('b', { text: 'What this is. ' }),
          `${AGE_SOURCE.n[gender]} healthy non-athletic ${gender === 'female' ? 'women' : 'men'} aged 15–83, every major `
          + 'muscle group measured on the same dynamometer. Each point is one age group’s measured '
          + 'average (peak turning force at the joint, not a one-rep max), plotted at that group’s '
          + 'average age. Groups of different people, not the same people ageing — so treat the '
          + 'shapes as the finding, not any single percent. ',
          el('a', { class: 'text-link', href: AGE_SOURCE.url, target: '_blank', rel: 'noopener', text: 'Harbo, Brincks & Andersen (2012)' }), '.'),
        el('p', {}, el('b', { text: `Why ${NOT_COVERED.join(', ').replace(/, ([^,]+)$/, ' and $1')} are missing. ` }),
          'No study measures pressing, rowing or shrugging strength across ages in a general '
          + 'population. This tab shows sources — inventing three curves to complete the set would '
          + 'be the opposite of its job.'),
        el('p', {}, el('b', { text: 'The dashed line ' }),
          // 🔄 2026-09-27 (E-4, MAP): the curve is Harbo's measured bands now, not McCulloch.
          'is what this app assumes: one combined age curve for every lift, from Harbo 2012’s '
          + 'measured bands above 40 and Foster’s junior coefficients below 23, used to place your '
          + 'lifts against people your own age. One curve for all muscles is a simplification — '
          + 'this chart is what the measured groups actually did.'),
        /* 🔄 BEHIND A "?" ON 2026-09-09, and it is the ONE paragraph on this tab
         * that qualifies. Tim carved this section out by name when he opened the
         * wordiness topic — *"the research section is extreamly wordy and while I
         * do think we need to make the descriptions in that section more clear,
         * we should allow it to describe that section sufficiently"* — so the
         * three paragraphs above it stay whole: they say what THIS chart is,
         * what it cannot cover, and what the dashed line on it assumes. That is
         * the tab describing itself, which is its entire job.
         *
         * 🚨 THIS ONE IS NOT ABOUT THIS CHART. It lists where the ratings, the
         * standards and the estimated 1RM on OTHER screens come from — the
         * 2026-09-07 finding exactly: the copy is not padded, it is mis-placed.
         * A reader looking at an age chart is not asking it. */
        el('div', { class: 'help-line' },
          el('div', { class: 'section-label', text: 'Where the app’s other numbers come from' }),
          helpDot(
            'Strength standards and lift-to-lift ratios: Strength Level’s published standards, '
            + 'derived at a fixed body weight. Estimated one-rep max: Marzagão’s 2026 formula. '
            + 'Muscle ratings: your recorded sets, converted through those ratios — every screen '
            + 'that shows a rating names the set it came from.',
            { label: 'Where the app’s other numbers come from', title: 'Sources' }))),
    ));

  drawChart();
  // Redraw once laid out — clientWidth is 0 until the pane is in the document.
  requestAnimationFrame(drawChart);
}
