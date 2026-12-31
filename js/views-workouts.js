// Home, workout list, workout builder, exercise picker.

import { store, social, auth, DEFAULT_SETS, todayISO } from './store.js';
// Home feed (review 2026-09-24): comment times, and the picture of your own card.
import { commentAge } from './social.js';
import { sessionStats } from './session-stats.js';
import { suggestNext, describeSuggestion, estimateWorkoutMinutes } from './next-workout.js';
import {
  DROP, MYO, isNested, blocksOf, groupLabel, isLinked, toggleLink, normalizeGroups,
  setTypeLabel, plannedMinis, clampMinis,
} from './set-types.js';
import {
  TARGET_STEP, clampTarget, normalizeTargets, targetsApply, summariseTargets,
} from './set-targets.js';
import {
  parseRepText, expandRepSpec, normalizeRepSpec, summariseReps, repSpecToStored,
} from './set-reps.js';
// The workout checker — built and tested in 2026-09, shown since the 2026-09-24
// review. Its normal answer is `[]`, and then nothing is drawn at all.
import { lintWorkout, lintProgramme } from './template-lint.js';
import {
  MUSCLE_GROUPS, EQUIPMENT, makeCustomExercise, LOAD_HELP, BUILT_IN_EXERCISES,
  canStandIn, standInFor, searchExercises,
} from './exercises.js';
/* ⚠️ Statically imported, and it costs nothing: `store.js` above already pulls
 * muscle-evidence.js in through strength-observations.js, so this names a module
 * that is loaded either way. It is here for one job — the custom-exercise sheet
 * must not offer a stand-in that converts nothing (see standInOptions). */
import {
  WEEK, CYCLE, REST, MIN_CYCLE_DAYS, MAX_CYCLE_DAYS,
  newSchedule, normalizeSchedule, resizeSchedule, slotLabel, slotCount,
} from './schedule.js';
import { describeChange } from './preset-updates.js';
import { contributionsFor } from './muscle-evidence.js';
import { alternativesFor } from './exercise-families.js';
/* 🔄 THE CARD MOVED OUT ON 2026-09-27 — `js/workout-card.js`, because your own
 * workouts draw the same one now (Tim: *"make the list of workouts look like
 * the same style of the home page of your workouts from your friends"*). The
 * stat row, the five-exercise cap, the kind glyph, the empty case and the
 * minute format went with it; what stays in this file is the half that is about
 * a FRIEND. `sessionStats`/`setsLabel`/`ACTIVITY_NAMES` left with it and are
 * imported here no longer — they had no other caller. */
import { workoutCard, cardMeta } from './workout-card.js';
// 🆕 Motion 2 · Moments (package E): skeleton, pull to refresh, kudos roll.
import { feedSkeleton, pullToRefresh, kudosLabel, rollCount, kudosPop } from './workout-card.js';
import { staggerIn } from './motion.js';
import { liveDraft, staleDraft, workedSets, doneWords, allEntries } from './session-draft.js';
// Workout photos (2026-09-25) — the box, and the store's cached read.
import { photoBox } from './photo.js';
import { knownPhoto } from './store.js';
// Friends' group workouts are added on their own before Home counts offers.
import { applyOfferedWorkouts } from './views-social.js';

/* A built-in exercise by NAME, for the ready-made-system screens — those list
 * their exercises by name (`preset-systems.js` references them that way on
 * purpose, and a test asserts every one resolves), so there is no id to look up.
 *
 * ⚠️ Returns the FIRST match, and the one ambiguous name in the library is
 * "Cable Kickback" (Triceps and Glutes). No preset system uses it; if one ever
 * does, this picks the triceps one and the picture would be wrong. Worth
 * knowing rather than worth solving today — the exercise-image manifest is
 * keyed by id everywhere it can be. */
const byExerciseName = (name) =>
  BUILT_IN_EXERCISES.find((e) => e.name === name) || null;
// ⚠️ Statically imported, unlike the rest of the rating, and on purpose. These
// are the CAVEATS that travel with the numbers — what the strength score cannot
// see, and that "half a set" is a modelling choice — plus the exercise-order
// note in the builder. Behind a dynamic import they would be a caveat that can
// arrive late or not at all, which is the one failure mode a caveat may not
// have. Both modules are pure and dependency-free (optimal.js imports only
// volume-map.js), so this costs an import and nothing else.
import {
  STRENGTH_CAVEAT, STRENGTH_CAVEAT_SHORT, exerciseOrderNote,
} from './optimal.js';
import { INDIRECT_NOTE_RATING } from './volume-map.js';
import {
  setChildren, el, icon, iconBtn, chevron, toast, openSheet, confirmSheet, screenShell, goBack,
  emptyState, relativeDay, miniStepper, loadBadge, trimNum, exerciseLabel,
  personFace, helpDot, parkScreen, refreshRoute, fmtClock, fmtDateShort, friendlyError,
  oneAtATime,
} from './ui.js';

const go = (hash) => { location.hash = hash; };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const totalSets = (w) => w.exercises.reduce((n, e) => n + e.sets, 0);

/* Sets and the planned reps in one short string — 2026-09-24 review. "1 set"
 * on Nippard's bench hid the "3–5" stored with it. One rep target for every
 * set reads "3 × 8" / "1 × 3–5"; targets that differ per set are listed
 * ("8 / 8 / 6"), which says the count too. No reps stored: "3 sets", as before.
 * Takes a stored exercise (`reps` per set) or a preset's (`reps` for all). */
export function setsByReps(item) {
  const per = expandRepSpec(item.reps, item.sets);
  if (!per) return plural(item.sets, 'set');
  // 🆕 Wave 2: an AMRAP set ("5+", `plus: true`) keeps its "+" here too, so
  // "3 × 5+" and "5 / 5 / 5+" read the way the program wrote them.
  const words = per.map((r) => {
    const p = normalizeRepSpec(r);
    return p[0] === p[1] ? `${p[0]}${p.plus ? '+' : ''}` : `${p[0]}–${p[1]}`;
  });
  return new Set(words).size === 1 ? `${item.sets} × ${words[0]}` : words.join(' / ');
}

/* The workout checker's findings as short lines, or null when there are none —
 * which is the normal answer and draws nothing. `nameOf` prefixes a per-day
 * finding with its workout's name on a PROGRAMME screen, where "sets here"
 * would not say which day.
 *
 * 2026-09-24 wording pass: five or six lines on one program was too wordy. The
 * two most important show — a 'warn' before a 'note', otherwise in the
 * checker's order — and the rest fold into a small "N more" at the END, so
 * opening it only grows downward and nothing above it moves. */
const LINT_SHOWN = 2;
function lintBlock(findings, nameOf = null) {
  if (!findings || !findings.length) return null;
  const ranked = findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => ((b.f.severity === 'warn') - (a.f.severity === 'warn')) || a.i - b.i)
    .map((x) => x.f);
  const lines = ranked.map((f) => {
    const day = nameOf && f.workoutId ? nameOf(f.workoutId) : null;
    // "Chest · Chest: 15 sets" says the day twice; the muscle already names it.
    const prefix = day && !f.message.startsWith(day + ':') ? day + ' · ' : '';
    return el('div', {
      class: 'field-help lint-line' + (f.severity === 'warn' ? ' is-warn' : ''),
      text: prefix + f.message,
    });
  });
  const rest = lines.slice(LINT_SHOWN);
  return el('div', { class: 'lint-notes' },
    ...lines.slice(0, LINT_SHOWN),
    rest.length
      ? el('details', { class: 'tech-detail' },
          el('summary', { text: `${rest.length} more` }),
          el('div', { class: 'lint-notes' }, ...rest))
      : null);
}

/* ================================================================== *
 * Home
 * ================================================================== */

/**
 * HOME — a feed of what the people you train with have been doing.
 *
 * ⚠️ REBUILT 2026-08-25. Tim: *"I got inspiration off of Strava, and I want it
 * to be extremely similar to that… whenever any of your friends record a workout
 * then it shows up at the top of your feed, with their name, the date and time,
 * and location at the top of their box, then the title of their workout, and a
 * list of the exercises they did. Then at the bottom it will have a thumbs up
 * emoji on the left, a comment button in the middle, and a share button on the
 * right."*
 *
 * ⚠️ EVERYTHING THAT STARTED A WORKOUT HAS LEFT THIS SCREEN — *"so we don't
 * double dip."* The suggestion and "choose another workout" are on Record now.
 * That answers the UX review's sharpest finding from the other side, too:
 * *"nothing a user can see on Home ever grows."* A feed is nothing BUT growth.
 *
 * ⚠️ STRAVA'S ANATOMY, NOT STRAVA'S CHROME. He also said *"I don't want panels
 * on any page"*, and Strava's feed is literally elevated cards with drop
 * shadows. Both can be true: the ORDER and CONTENT of a card is copied exactly
 * — name, then date/time/location, then title, then what they did, then three
 * actions — while the separation stays this app's own hairline-and-space
 * (Rule 2). If he wants the boxes, it is one CSS rule.
 *
 * ⚠️ CHRONOLOGICAL, DELIBERATELY. Strava switched its default to a personalised
 * ranking and got a sustained backlash and a petition; it now ships "Latest
 * Activities" as a toggle. Newest first, no ranking, nothing hidden.
 *
 * ⚠️ ONE ENTRY PER FRIEND PER DAY IS **NOT** COLLAPSED, and that is a decision
 * rather than an omission — see feedEntries(). Strava is criticised for exactly
 * this and it is a cheap win, but collapsing means deciding what the merged card
 * is called, and two workouts in a day is a real thing that happened twice.
 *
 * ⚠️ NO LOCATION ANYWHERE YET, and the card says nothing rather than something
 * vague. Tim flagged it himself — *"we might need to work on location
 * services"* — and there is no geolocation in this app, nothing in the
 * published projection to carry it, and a privacy decision to take before there
 * is. Open work 0m.
 */
/* 🔄 2026-09-08 — THE YOU / FRIENDS SWITCH IS GONE, AND HOME IS BECOMING THE HUB.
 *
 * Tim: *"I want to get rid of the 'You' and 'Friends' tab in the home page …
 * Any details that don't go in any of the other main sections (data, workouts,
 * etc) go into the home page, so we want to make it really nice. It's going to
 * be the hub of all basic interaction. Side features or anything like that
 * should be placed there."*
 *
 * ⚠️ THE SWITCH WENT; THE SCREEN BEHIND IT DID NOT. The Friends list is still
 * `#/social`, reached from the Profile tab — where the followers and following
 * counts point straight at it, which is a better door than a switch that made
 * Home two screens wearing one name. What actually left Friends is the pair of
 * controls that were never about other people: your display name and who can see
 * your account, both now on the Account screen with the rest of the logistics.
 *
 * 🛑 AND WHAT HOME IS *FOR* IS NOW A STANDING BRIEF RATHER THAN A LAYOUT: it is
 * where anything that belongs to no other tab goes. Nothing was added here today
 * — he described the destination, not a feature — so resist filling it. */
export async function HomeView() {
  // 🆕 Motion 2: placeholder cards hold the feed's shape while it reads —
  // shown only if the read is slow enough to see (they fade in after 150ms).
  const body = el('div', { class: 'feed', 'aria-busy': 'true' }, ...feedSkeleton(3));

  const screen = screenShell({
    profile: true,
    title: 'Home',
    actions: [iconBtn('sliders', 'Settings', () => go('#/settings'))],
    scroll: body,
  });

  // Fetched AFTER the shell exists, so the tab paints immediately and the feed
  // fills in. Every friend is a separate network read; awaiting all of them
  // before showing anything would make the Home tab the slowest in the app,
  // which is the fault the 2026-08-22 read-cache pass was written to remove.
  const load = () => fillFeed(body).catch(() => {
    setChildren(body, emptyState('Could not load your feed',
      'Offline — this screen needs a connection.'));
  }).finally(() => body.removeAttribute('aria-busy'));
  load();
  // 🆕 Motion 2: pull down at the top (phones) reads the feed again, in place.
  pullToRefresh(screen.querySelector('.pane-scroll'), load);

  return screen;
}

/**
 * ⚠️ THE FEED IS OTHER PEOPLE ONLY, on Tim's instruction: *"for now, we won't
 * put any of the user's own workouts in this home section."* So an account with
 * no friends has an empty feed no matter how much its owner trains — which
 * means the empty state has to be a real screen and not a shrug. Strava's own
 * answer to a thin feed is a "find friends" push, and that is what this is.
 */
async function fillFeed(body) {
  let state;
  try { state = await social.state(); } catch (_) { state = { available: false }; }

  /* ⚠️ THE DEMO GETS A FEED, and it is the reason this branch exists at all.
   *
   * `social.state()` refuses in the demo — correctly, because `republish()`
   * must never push invented workouts at real people. But that refusal made the
   * single most important new screen in the app **unjudgeable in the one place
   * built for judging screens**: the demo account exists so every screen can be
   * looked at without logging anything, and Home would have shown an empty
   * state there forever, including to the accessibility audit, which drives the
   * demo.
   *
   * ⚠️ READING INVENTED FRIENDS IS NOT THE HAZARD. Publishing is, and publishing
   * stays refused — this reads a generated list out of demo.js and touches no
   * network, no storage and nobody's account.
   */
  if (state.reason === 'demo') {
    const { buildDemoFeed } = await import('./demo.js');
    setChildren(body, ...buildDemoFeed(todayISO()).map((e) => feedCard({ ...e, demo: true })));
    return;
  }

  /* 🔄 THE NEWCOMER PATH — review 2026-09-24. Signed out, "Find friends" used
   * to land on a Friends screen saying "Friends need a real account", which
   * Home never mentioned. Home now says it and goes straight to account setup.
   * Offline is its own answer: an account is not what is missing. */
  if (!state.available) {
    /* 🆕 I-14 (overhaul 2026-09-27): offline, Home shows the last feed it drew
     * for THIS account — at most FEED_CACHE_MAX cards, marked as old, reactions
     * off. Nothing cached, or cached for someone else: the old empty state. */
    const cached = state.reason === 'offline' ? await cachedFeedFor() : null;
    if (cached) {
      setChildren(body, offlineFeedLine(), ...cached.map(offlineFeedCard));
      return;
    }
    setChildren(body, state.reason === 'offline'
      ? emptyState('Not connected', 'Your feed needs a connection.',
          el('button', { class: 'btn', text: 'Try again', onClick: async () => {
            try { await auth.retry(); } catch (_) { /* the screen says so again */ }
            refreshRoute('#/home');
          } }))
      : emptyState('Friends need an account',
          'Set one up and your friends’ workouts show up here.',
          el('a', { class: 'btn primary', href: '#/account', text: 'Set up account' })));
    return;
  }
  if (!state.name) {
    // The Friends screen asks for the display name first, so it is the door.
    setChildren(body, emptyState('Your feed lives here',
      'Add someone you train with to see their workouts here.',
      el('a', { class: 'btn primary', href: '#/social', text: 'Add a friend' })));
    return;
  }

  /* ⚠️ THE SAME TWO CHECKS THE FRIENDS SCREEN RUNS, BEFORE THE LIST IS READ —
   * 2026-09-24. A request somebody accepted only became a friendship once you
   * opened Friends, so their workouts stayed off this feed until then; and a
   * friend who disconnected stayed on it. Failures change nothing, exactly as
   * they do over there. If either moved the list, the state is read again.
   *
   * 🆕 And what is WAITING for you there (review 2026-09-24) — requests,
   * workouts recorded for you, used invite links — read in the same breath,
   * so one line on Home can say so. Failures count as nothing waiting. */
  const [departed, joined, waiting] = await Promise.all([
    social.processDisconnects().catch(() => 0),
    social.processAcceptedRequests().catch(() => 0),
    waitingLine(),
  ]);
  if (departed > 0 || joined > 0) {
    try { state = await social.state(); } catch (_) { /* keep the list we had */ }
  }
  const lead = waiting ? [waiting] : [];

  if (!state.connections.length) {
    // ⚠️ Not "follow": friends are mutual. The button is Add a friend (search,
    // code or link), not the Friends list it used to open.
    setChildren(body, ...lead, emptyState('No friends yet',
      'Add someone you train with to see their workouts here.',
      el('a', { class: 'btn primary', href: '#/find', text: 'Add a friend' })));
    return;
  }

  // ⚠️ Promise.all, and a friend who fails is DROPPED rather than throwing.
  // One person's document being unreadable — they downgraded me, they are
  // mid-publish, the rules said no — must not blank the whole feed.
  const seen = await Promise.all(state.connections.map(async (c) => {
    try {
      const r = await social.friend(c.uid);
      return { conn: c, audience: r.audience, doc: r.doc };
    } catch (_) { return null; }
  }));

  const entries = feedEntries(seen.filter(Boolean));

  // Every friend's read failed: the connection dropped between the state read
  // and the list. Same answer as offline, if this account has a saved feed.
  if (!seen.some(Boolean)) {
    const cached = await cachedFeedFor(state.uid);
    if (cached) {
      setChildren(body, ...lead, offlineFeedLine(), ...cached.map(offlineFeedCard));
      return;
    }
  }
  if (entries.length) saveFeedCache(state, entries);

  if (!entries.length) {
    setChildren(body, ...lead, emptyState('Nothing from anyone yet',
      'Your friends’ workouts will appear here as they record them.'));
    return;
  }

  /* ---- reactions (Open work 0l, now wired) ----
   *
   * One list read per friend, in parallel, failures dropped the same way an
   * unreadable friend is — a missing count must never blank the feed. Names
   * for comment authors resolve through MY graph first (I named my friends),
   * then the name the sender published with, then 'Someone': a
   * friend-of-a-friend's comment is real and should not render as broken. */
  const names = new Map(state.connections.map((c) => [c.uid, c.name]));
  // A published profile name beats the stored graph name — the graph can hold
  // the accept-flow "Friend" placeholder (see healConnectionName in store.js).
  for (const s of seen) {
    if (s && s.doc && s.doc.profile && s.doc.profile.name) names.set(s.conn.uid, s.doc.profile.name);
  }
  names.set(state.uid, 'You');
  // Reactions are one read per FRIEND, and only for friends whose cards are
  // about to be drawn — a friend whose workouts are all below "Show more" costs
  // nothing until somebody asks for them.
  const reactionMaps = new Map();
  async function loadReactions(slice) {
    const need = [...new Set(slice.map((e) => e.uid))].filter((uid) => !reactionMaps.has(uid));
    await Promise.all(need.map(async (uid) => {
      try { reactionMaps.set(uid, await social.reactionsFor(uid)); }
      catch (_) { reactionMaps.set(uid, new Map()); }
    }));
  }

  const withRx = (e) => {
    const perSession = reactionMaps.get(e.uid) || new Map();
    const slot = (e.act.id && perSession.get(e.act.id))
      || { kudos: [], myKudosId: null, comments: [] };
    return { ...e, rx: { slot, myUid: state.uid, names } };
  };

  /* ⚠️ THIRTY CARDS AT A TIME — 2026-09-24. The feed drew every friend's whole
   * published history at once (up to 60 cards each), so a handful of friends was
   * hundreds of cards built before the first one could be read. Newest first
   * is unchanged; "Show more" draws the next thirty. */
  const PAGE = 30;
  let shown = 0;
  const more = el('button', { class: 'btn block', text: 'Show more', onClick: async () => {
    more.disabled = true;
    const slice = entries.slice(shown, shown + PAGE);
    await loadReactions(slice);
    shown += slice.length;
    const added = slice.map((e) => feedCard(withRx(e)));
    more.before(...added);
    staggerIn(added);   // 🆕 Motion 2: the new cards follow each other in
    more.disabled = false;
    if (shown >= entries.length) more.remove();
  } });

  const first = entries.slice(0, PAGE);
  // What landed on MY workouts — the receiving half. Without it a kudos
  // would be write-only and the feature would be pointless for the person it
  // exists to encourage.
  const [mineBlock] = await Promise.all([
    reactionsOnMine(state, names).catch(() => null),
    loadReactions(first),
  ]);
  shown = first.length;

  setChildren(body, ...lead, ...(mineBlock ? [mineBlock] : []), ...first.map((e) => feedCard(withRx(e))),
    ...(shown < entries.length ? [more] : []));
}

/* ---- I-14: the last feed, kept for offline (overhaul 2026-09-27) ----
 *
 * ⚠️ PER ACCOUNT, AND CHECKED AGAINST THE EMAIL. The cache is keyed by uid,
 * and offline there is no uid to ask for — only the last signed-in email
 * (store.js lastAccount). So the pointer says whose feed was last saved, and a
 * cache whose email is not that account's is ignored: signing out and in as
 * someone else must never show them the first person's friends.
 *
 * ⚠️ NEVER IN THE DEMO — fillFeed returns before any of this runs there.
 * Reactions are not kept (they go stale and cannot be sent offline), nor the
 * photo size, so an offline card never asks the network for a picture. */
export const FEED_CACHE_MAX = 20;
const FEED_CACHE_KEY = 'ftrack:v1:feedCache:';
const FEED_CACHE_LAST = 'ftrack:v1:feedCache:last';

export function saveFeedCache(state, entries) {
  try {
    if (!state || !state.uid) return;
    const email = (state.user && state.user.email) || null;
    const keep = entries.slice(0, FEED_CACHE_MAX).map((e) => {
      const { photo, ...act } = e.act || {};
      // A photo face can be big; the glyph stands in when it is.
      const avatar = typeof e.avatar === 'string' && e.avatar.length > 20000 ? null : (e.avatar || null);
      return { uid: e.uid, name: e.name, avatar, act };
    });
    localStorage.setItem(FEED_CACHE_KEY + state.uid,
      JSON.stringify({ email, at: Date.now(), entries: keep }));
    localStorage.setItem(FEED_CACHE_LAST, state.uid);
  } catch (_) { /* storage full or blocked — the feed still drew */ }
}

/** The saved entries for `uid` (or the last-saved account when offline), or null. */
export async function cachedFeedFor(uid = null) {
  try {
    const who = uid || localStorage.getItem(FEED_CACHE_LAST);
    if (!who) return null;
    const raw = localStorage.getItem(FEED_CACHE_KEY + who);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!uid) {
      // Offline: only trust it if it belongs to the account last signed in.
      let a = null;
      try { a = await auth.state(); } catch (_) { a = null; }
      const email = a && a.lastAccount && a.lastAccount.email;
      if (!email || !saved.email || email.toLowerCase() !== String(saved.email).toLowerCase()) return null;
    }
    const list = Array.isArray(saved.entries) ? saved.entries.filter((e) => e && e.act && e.act.date) : [];
    return list.length ? list.slice(0, FEED_CACHE_MAX) : null;
  } catch (_) { return null; }
}

function offlineFeedLine() {
  return el('div', { class: 'feed-offline' },
    el('span', { text: 'Offline — showing the last feed' }),
    el('button', { class: 'btn sm', type: 'button', text: 'Try again', onClick: async () => {
      try { await auth.retry(); } catch (_) { /* the line says so again */ }
      refreshRoute('#/home');
    } }));
}

/** A saved card: drawn exactly as online, with Kudos and Comment switched off. */
function offlineFeedCard(e) {
  const card = feedCard(e);
  card.querySelectorAll('.feed-actions .feed-act').forEach((b, i) => { if (i < 2) b.disabled = true; });
  return card;
}

/**
 * One line at the top of Home when something waits on the Friends screen —
 * "2 people asked to connect · 1 workout recorded for you". Null when nothing
 * does, which is the normal case and draws nothing. Review 2026-09-24: these
 * were only ever fetched on the Friends screen, so nobody knew to go there.
 */
async function waitingLine() {
  const [requests, offers, invites] = await Promise.all([
    social.requests().catch(() => []),
    // 2026-09-27: friends' group workouts are added first (unless Settings
    // says ask), so this counts only the ones still waiting for Add.
    applyOfferedWorkouts().then(() => social.handoffs()).catch(() => []),
    social.invites().catch(() => []),
  ]);
  const claims = (invites || []).filter((i) => i && i.claimedBy).length;
  const people = (n) => (n === 1 ? '1 person' : `${n} people`);
  const bits = [
    requests.length ? `${people(requests.length)} asked to connect` : null,
    offers.length ? `${plural(offers.length, 'workout')} recorded for you` : null,
    claims ? `${people(claims)} used your invite` : null,
  ].filter(Boolean);
  if (!bits.length) return null;
  return el('a', { class: 'feed-waiting', href: '#/social' },
    el('span', { class: 'feed-waiting-dot', 'aria-hidden': 'true' }),
    el('span', { text: bits.join(' · ') }),
    chevron());
}

/**
 * A quiet strip above the feed: who reacted to YOUR recent workouts.
 * One line per session, newest session first, capped at three.
 *
 * 🔄 EACH LINE IS A LINK SINCE 2026-09-27, on Tim's report: *"it's quite hard
 * to know which workout the user is referring to. To help with this, allow the
 * user to click on this notification that brings them straight to the workout
 * details inside the 'workouts' section inside the user's profile."*
 *
 * 🚨 IT GOES TO `#/me/workouts/<id>`, NOT `#/day/<date>`, and the difference is
 * the whole point of the change. A day can hold two sessions — it has happened
 * twice — so a date-addressed link answers "which workout did they mean" with
 * both of them. The session id is the only thing that names one.
 *
 * 🛑 AND IT IS NOT A NEW SCREEN. `views-social.js` refuses an owner-side twin of
 * the friend session screen on the grounds that two screens describing one
 * workout must agree forever; this lands on the card in your own list, which is
 * a list that already had to exist.
 */
async function reactionsOnMine(state, names) {
  const mine = await social.reactionsFor(state.uid);
  if (!mine.size) return null;
  const sessions = await store.getSessions();
  const byId = new Map(sessions.map((s) => [s.id, s]));

  const rows = [];
  for (const [sid, slot] of mine) {
    const s = byId.get(sid);
    if (!s) continue;                    // reaction to something since deleted
    if (!slot.kudos.length && !slot.comments.length) continue;
    rows.push({ s, slot, sid });
  }
  if (!rows.length) return null;
  /* ⚠️ NEWEST REACTION FIRST, not newest workout — 2026-09-24. Sorted by the
   * workout's date, a comment today on last month's session sat below three
   * newer sessions and never made the top three. A comment carries its time; a
   * kudos does not (groupReactions keeps only who gave it), so a kudos-only
   * session falls back to when the workout itself happened — the earliest the
   * kudos could have been. */
  const localDay = (iso) => { const [y, m, d] = String(iso || '').split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1).getTime() || 0; };
  const heardAt = ({ s, slot }) => Math.max(
    ...slot.comments.map((c) => Number(c.at) || 0),
    Date.parse(s.startedAt || '') || localDay(s.date),
  );
  rows.sort((a, b) => heardAt(b) - heardAt(a) || b.s.date.localeCompare(a.s.date));

  const who = (uid) => names.get(uid) || 'Someone';
  return el('div', { class: 'feed-mine' },
    el('div', { class: 'section-label', text: 'On your workouts' }),
    ...rows.slice(0, 3).map(({ s, slot, sid }) => {
      // Drawn icons, not 👍 💬 (review 2026-09-24), and each comment says when.
      const bits = [];
      if (slot.kudos.length) {
        bits.push(rxBit('thumb', slot.kudos.map(who).join(', ')));
      }
      for (const c of slot.comments.slice(-2)) {
        const age = commentAge(c.at);
        bits.push(rxBit('comment',
          `${c.fromName || who(c.from)}: “${c.text.length > 60 ? c.text.slice(0, 57) + '…' : c.text}”`,
          age));
      }
      /* ⚠️ AN `<a>`, NOT A ROW WITH AN onClick. The whole line is the target,
       * it is keyboard-reachable for free, and it survives the same
       * right-click/long-press the rest of the app's links do. */
      return el('a', {
        class: 'feed-mine-row',
        href: `#/me/workouts/${encodeURIComponent(sid)}`,
      },
        el('span', { class: 'feed-mine-what', text: `${s.workoutName || 'Workout'} · ${relativeDay(s.date)}` }),
        el('span', { class: 'feed-mine-who' }, ...bits),
      );
    }),
  );
}

/**
 * One reaction as an inline piece: a drawn icon, the words, and for a comment
 * how long ago it was said. Shared by the Home strip and your own card's foot
 * (views-me.js), so the two read the same.
 */
export function rxBit(glyph, words, age = '') {
  return el('span', { class: 'rx-bit' },
    icon(glyph, 14),
    el('span', { text: words }),
    age ? el('span', { class: 'rx-age', text: age }) : null);
}

/**
 * Flatten every friend's published activity into one list, newest first.
 *
 * ⚠️ SORTED ON THE DATE THE WORKOUT HAPPENED, not on when it was published.
 * Somebody logging Tuesday's session on Thursday belongs on Tuesday — the feed
 * is a record of training, and publishing is an implementation detail of how it
 * got here.
 */
function feedEntries(seen) {
  const out = [];
  for (const s of seen) {
    const acts = (s.doc && s.doc.activity) || [];
    const name = (s.doc && s.doc.profile && s.doc.profile.name) || s.conn.name || 'Friend';
    // Their photo comes from the same published document their name does, so a
    // friend on an old build — or one who has never added a photo — simply has
    // no `avatar` here and the card draws the glyph it always drew.
    const avatar = (s.doc && s.doc.profile && s.doc.profile.avatar) || null;
    for (const a of acts) {
      if (!a || !a.date) continue;
      out.push({ uid: s.conn.uid, name, avatar, act: a });
    }
  }
  // `startedAt` breaks ties within a day where it exists, so two of somebody's
  // sessions on one date do not shuffle between renders.
  return out.sort((x, y) =>
    y.act.date.localeCompare(x.act.date)
    || String(y.act.startedAt || '').localeCompare(String(x.act.startedAt || '')));
}

/**
 * One friend's workout, as a card.
 *
 * 🔄 THE MIDDLE OF IT LIVES IN `js/workout-card.js` SINCE 2026-09-27 — the
 * title, the description, the stat row and the exercise lines are identical to
 * the card your own workouts now draw on `#/me/workouts`, so they are built
 * once. What stays here is the half that is genuinely about a FRIEND: their
 * face and a link to their page at the top, and the Kudos/Comment/Share row at
 * the bottom, which is theirs to receive and yours to press.
 */
function feedCard(e) {
  const a = e.act;

  /* Tapping the card opens the workout — social-plan §13 step 3, and §12.14's
   * fifth difference ("the card is not a way in").
   *
   * ⚠️ WHERE IT GOES DEGRADES RATHER THAN DYING. A session published before the
   * projection carried ids has nothing to address, so the tap lands on the
   * friend's page — a real destination where the same session is one tap
   * further — instead of on a route that cannot resolve. A dead tap is the
   * failure this project keeps refusing to ship; a slightly less specific
   * destination is not. */
  const href = a.id
    ? `#/friend/${encodeURIComponent(e.uid)}/${encodeURIComponent(a.id)}`
    : `#/friend/${encodeURIComponent(e.uid)}`;

  return attachCardPhoto(workoutCard(a, {
    head: el('a', { class: 'feed-head', href: `#/friend/${encodeURIComponent(e.uid)}` },
      el('span', { class: 'feed-avatar' }, personFace(e.avatar, 19)),
      el('span', { class: 'feed-who' },
        el('span', { class: 'feed-name', text: e.name }),
        el('span', { class: 'feed-meta', text: cardMeta(a, fmtClock) }),
      ),
    ),
    href,
    foot: feedActions(e),
  }), a, e.uid);
}

/**
 * The workout's photo, as a box — or null when it has none (2026-09-25).
 *
 * `a.photo` is the `{w, h}` the session row / projection carries; the box is
 * drawn at that shape at once and the picture is read only when the box nears
 * the screen (js/photo.js photoBox), through the store's per-visit cache — so
 * a card with a photo costs one read, once, and a card without one costs none.
 * A picture already in the cache (just saved, or primed) shows even before the
 * size has reached the row.
 *
 * @param {object} a         card shape (projection, or sessionToCard + photo)
 * @param {string|null} ownerUid  whose workout; null = mine
 */
export function cardPhotoBox(a, ownerUid = null) {
  if (!a || !a.id) return null;
  const known = knownPhoto(a.id, ownerUid);
  if (!a.photo && !known) return null;
  return photoBox({
    size: a.photo || known,
    load: () => store.photoFor(a.id, ownerUid).then((r) => (r ? r.url : null)),
  });
}

/**
 * Put the photo on a card: full width, UNDER the stats and exercise lines and
 * above the actions — the order Hevy's workout screen uses (social-plan
 * §12.15), so the words you scan come first and the picture does not push
 * them down the feed. Inside the card's link, so tapping it opens the workout.
 */
export function attachCardPhoto(card, a, ownerUid = null) {
  const box = cardPhotoBox(a, ownerUid);
  if (box) (card.querySelector('.feed-open') || card).append(box);
  return card;
}

/**
 * ⚠️ KUDOS AND COMMENTS ARE REAL NOW (0l, closed 2026-08-26). A reaction is
 * one create-only document at users/{owner}/reactions/{id}; the rules let a
 * viewer of any published tier write one, prove `from` is the caller, and
 * allow no update path at all. See the reactions block in firestore.rules and
 * the header of the reactions section in js/social.js for why this narrow
 * foreign write is acceptable where widening a collection never was.
 *
 * The demo renders the same buttons and refuses with a sentence when pressed —
 * publishing invented reactions at real people is the same hazard as
 * publishing invented workouts, and reading is fine while writing is not.
 *
 * Share needs no backend: `navigator.share`, clipboard fallback.
 *
 * ⚠️ EXPORTED SINCE 2026-09-02 so the workout screen can carry the same row.
 * A second implementation over there would be two places that must agree about
 * an anchor that can be missing, a demo that must refuse, and an optimistic
 * update — the row is small and the rules around it are not.
 */
export function feedActions(e) {
  const row = el('div', { class: 'feed-actions' });
  const rx = e.rx || null;
  const slot = rx ? rx.slot : { kudos: [], myKudosId: null, comments: [] };

  const refuse = () => toast(e.demo
    ? 'The demo account cannot react to real people.'
    : 'Reactions need a signed-in account.');
  // Sessions published before the projection carried ids have nothing stable
  // to react TO. Old cards, increasingly rare — but a silent no-op is the
  // fault this project keeps refusing to ship, so it says why.
  const noAnchor = () => toast('This older workout can’t take reactions.');

  /* 🔄 OPTIMISTIC SINCE THE 2026-09-24 REVIEW. A tap waited for the save
   * before anything moved, so on cellular the button looked dead for a second.
   * The count and colour change at once and the icon pops; a failed save puts
   * both back and says why. `busy` still drops taps while one save is out, so
   * two quick taps cannot race each other to the server. */
  const setMine = (given) => {
    if (given) {
      slot.myKudosId = slot.myKudosId || 'mine';
      if (!slot.kudos.includes(rx.myUid)) slot.kudos.push(rx.myUid);
    } else {
      slot.myKudosId = null;
      slot.kudos = slot.kudos.filter((u) => u !== rx.myUid);
    }
  };
  let busy = false;
  async function onKudos() {
    if (!rx) { refuse(); return; }
    if (!e.act.id) { noAnchor(); return; }
    if (busy) return;
    busy = true;
    const had = Boolean(slot.myKudosId);
    const before = { id: slot.myKudosId, kudos: [...slot.kudos] };
    setMine(!had);
    paint(!had);
    try {
      const given = await social.toggleKudos(e.uid, e.act.id, had);
      // The server's answer wins if it ever disagrees with the guess.
      if (given !== !had) { setMine(given); paint(); }
    } catch (err) {
      slot.myKudosId = before.id;
      slot.kudos = before.kudos;
      paint();
      toast((err && err.message) || 'Could not send that.');
    } finally { busy = false; }
  }

  function onComment() {
    if (!rx) { refuse(); return; }
    if (!e.act.id) { noAnchor(); return; }
    openCommentsSheet(e, rx, () => paint());
  }

  let shownCount = slot.kudos.length;
  function paint(pop = false) {
    const mine = Boolean(slot.myKudosId);
    // 🆕 Motion 2: the thumb pops on a spring and the count rolls like an
    // odometer (js/workout-card.js). The words are exactly what they were.
    // `is-popping` stays as the CSS fallback pop; the spring takes over from it.
    const glyph = el('span', { class: 'feed-act-glyph' + (pop ? ' is-popping' : '') }, icon('thumb', 17));
    const label = kudosLabel(slot.kudos.length);
    const was = shownCount;
    shownCount = slot.kudos.length;
    setChildren(row,
      el('button', {
        class: 'feed-act' + (mine ? ' is-mine' : ''),
        'aria-pressed': mine ? 'true' : 'false',
        onClick: onKudos,
      }, glyph, label),
      el('button', { class: 'feed-act', onClick: onComment },
        el('span', { class: 'feed-act-glyph' }, icon('comment', 17)),
        'Comment' + (slot.comments.length ? ` · ${slot.comments.length}` : '')),
      el('button', { class: 'feed-act', onClick: () => shareActivity(e) },
        el('span', { class: 'feed-act-glyph' }, icon('share', 17)), 'Share'),
    );
    if (pop) {
      kudosPop(glyph);
      const n = label.querySelector('.kudos-n');
      // 0 → 1 rolls up out of an empty cell; a count going to 0 simply goes.
      if (n) rollCount(n, was > 0 ? was : '', shownCount);
    }
  }
  paint();
  return row;
}

/**
 * The foot buttons on YOUR OWN workout card (#/me/workouts) — review
 * 2026-09-24. Comment opens the same thread a friend sees, so you can reply
 * (firestore.rules lets the owner comment, and only comment — no kudos for
 * yourself). Share sends a picture of the workout, the one the friend
 * workout screen makes.
 *
 * @param {object} o
 *   a        the card shape (sessionToCard)
 *   me       your display name, for the picture
 *   rx       { slot, myUid, names } — null when there is no account to write with
 *   demo     true in the demo, which refuses with a sentence like the feed does
 *   onChanged called after a comment is added or deleted
 */
export function ownCardActions({ a, me, rx, demo = false, onChanged = () => {} }) {
  const row = el('div', { class: 'feed-actions' });
  const slot = rx ? rx.slot : { comments: [] };
  const onComment = () => {
    if (!rx) {
      toast(demo ? 'The demo account cannot comment.' : 'Comments need a signed-in account.');
      return;
    }
    if (!a.id) { toast('This workout has no id to hang a comment on.'); return; }
    openCommentsSheet({ uid: rx.myUid, name: me || 'You', act: a, own: true }, rx,
      () => { paint(); onChanged(); });
  };
  function paint() {
    setChildren(row,
      el('button', { class: 'feed-act', onClick: onComment },
        el('span', { class: 'feed-act-glyph' }, icon('comment', 17)),
        'Comment' + (slot.comments.length ? ` · ${slot.comments.length}` : '')),
      el('button', { class: 'feed-act', onClick: () => shareCardPicture(a, me || 'Me') },
        el('span', { class: 'feed-act-glyph' }, icon('share', 17)), 'Share'),
    );
  }
  paint();
  return row;
}

/* A picture of one workout card, through the same module the friend workout
 * screen uses (share-image.js). No weights on it — that module enforces it. */
async function shareCardPicture(a, who) {
  try {
    const stats = sessionStats(a.entries || []);
    const { shareWorkoutImage } = await import('./share-image.js');
    const r = await shareWorkoutImage({
      title: a.name || 'Workout', who, date: a.date, minutes: a.minutes || null,
      sets: stats.sets, note: a.note || null, location: a.location || null,
      exercises: stats.byExercise.map((x) => ({ name: x.name, sets: x.sets })),
    });
    if (r && r.downloaded) toast('Saved to your files.');
  } catch (err) {
    toast((err && err.message) || 'Could not make that picture.');
  }
}

/**
 * The comment thread on one feed card. Reads downward, oldest first; your own
 * comments carry a delete. The thread lives on the workout owner's account,
 * so everyone who can see the card sees the same conversation.
 */
function openCommentsSheet(e, rx, onChanged) {
  const slot = rx.slot;
  const list = el('div', { class: 'comment-list' });
  const input = el('textarea', {
    class: 'input', rows: '2',
    placeholder: e.own ? 'Write a reply' : `Say something about ${e.name}’s workout`,
    'aria-label': 'Your comment', maxlength: '500',
  });

  const who = (c) => (rx.names.get(c.from)) || c.fromName || 'Someone';

  function paintList() {
    setChildren(list,
      ...(slot.comments.length
        ? slot.comments.map((c) => el('div', { class: 'comment-row' },
            el('div', { class: 'comment-main' },
              el('span', { class: 'comment-who', text: who(c) }),
              el('span', { class: 'comment-text', text: c.text }),
              // When it was said — stored all along, shown since 2026-09-24.
              c.at ? el('span', { class: 'comment-age', text: commentAge(c.at) }) : null,
            ),
            c.mine && c.id ? iconBtn('trash', 'Delete your comment', async () => {
              try {
                await social.removeReaction(e.uid, c.id);
                slot.comments = slot.comments.filter((x) => x !== c);
                paintList(); onChanged();
              } catch (err) { toast((err && err.message) || 'Could not delete that.'); }
            }) : null,
          ))
        : [el('p', { class: 'field-help', style: 'margin:0', text:
            'No comments yet — yours would be the first.' })]),
    );
  }
  paintList();

  const send = el('button', { class: 'btn primary', text: 'Send', onClick: async () => {
    try {
      send.disabled = true;
      const r = await social.addComment(e.uid, e.act.id, input.value);
      slot.comments.push({
        id: r.id, from: rx.myUid, fromName: '', text: r.text,
        at: Date.now(), mine: true,
      });
      input.value = '';
      paintList(); onChanged();
    } catch (err) {
      toast((err && err.message) || 'Could not send that.');
    } finally { send.disabled = false; }
  } });

  openSheet({
    title: `${e.act.name || 'Workout'} — comments`,
    body: el('div', { class: 'comment-sheet' }, list, input),
    footer: el('div', { class: 'btn-row' }, send),
  });
}

async function shareActivity(e) {
  const names = (e.act.entries || []).map((x) => x && x.name).filter(Boolean);
  // The date the way the card writes an older one ("Sep 24"), not the raw
  // 2026-09-24. Not "Today": a shared line is read later, by somebody else.
  const text = `${e.name} did ${e.act.name || 'a workout'} on ${fmtDateShort(e.act.date)}`
    + (names.length ? ` — ${names.join(', ')}` : '');
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
    if (navigator.clipboard) { await navigator.clipboard.writeText(text); toast('Copied'); return; }
    toast('Sharing is not available in this browser');
  } catch (_) {
    // An abort is somebody changing their mind, not a failure. Reporting it as
    // one would make cancelling a share look like the app breaking.
  }
}

// ⚠️ `fmtClock()` LIVED HERE AND MOVED TO `ui.js` ON 2026-09-27, when your own
// workouts started drawing the same card. Two screens formatting the same clock
// is the drift the card extraction exists to remove.

// ⚠️ `sessionRow()` LIVED HERE AND IS GONE, 2026-08-25. It drew Home's "Recent
// activity" list of the user's OWN sessions, which the feed replaced on Tim's
// *"for now, we won't put any of the user's own workouts in this home section,
// but maybe in the future."* Deleted rather than left unreferenced, because a
// function nothing calls is a function nobody maintains and it would rot before
// "the future" arrived — git has it, and the Calendar tab is where your own
// training is read now.

/* ================================================================== *
 * Pick which workout to start
 * ================================================================== */

/**
 * RECORD — the middle tab, and the biggest target in the app.
 *
 * ⚠️ This is the old start picker with the benchmark action folded in, not a
 * new screen. Tim's five-tab redesign (2026-08-22) moved *"start a workout"*
 * and *"record a benchmark"* off Home and into one place, and the reason it
 * deserves the middle slot is **D4**: the logging loop is the single thing this
 * app beats a spreadsheet at. Until now it was two ordinary buttons partway
 * down Home.
 *
 * `tab: true` is the nav destination. `tab: false` is the old `#/start` deep
 * link, which still opens the same screen as a pushed page with a back button —
 * "Choose another workout" on Home has linked there for months and a hash
 * somebody bookmarked must not start 404ing because a tab bar was redesigned.
 */
/**
 * RECORD — the category chooser (Tim, 2026-08-26: *"when you open Record, it
 * should show you maybe a few options to categorize different types of
 * workouts, and one of them is weightlifting, which leads you to the current
 * page"*). The app stops assuming every workout is a barbell: lifting keeps
 * the full recorder, and running, swimming, cycling, climbing or anything
 * else gets a quick log that saves a real session — calendar, feed and
 * backups all see it. docs/activities-plan.md is the larger plan; lifting
 * stays the analytical core (the muscle map and ratings read lifts only).
 *
 * Weightlifting is FIRST and BIGGEST, and carries the next-in-rotation name,
 * because it is still the common case and the chooser must not slow the
 * mid-gym loop it sits in front of by more than the one tap Tim priced in.
 */
export async function RecordChooserView() {
  const [systems, workouts, sessions, exMap, settings] = await Promise.all([
    store.getSystems(), store.getWorkouts(), store.getSessions(),
    store.getExerciseMap().catch(() => null),
    store.getSettings().catch(() => null),
  ]);
  /* 🚨 SCOPED TO THE CURRENT PROGRAM, EXACTLY AS #/start IS — overhaul
   * 2026-09-27 (systems S-01). Measured: after switching to Upper/Lower, this
   * screen still said "Legs" (PPL) while #/start said "Lower A" — two answers
   * to one question, because this one was handed EVERY system. Same inputs
   * as StartPickerView now, so the two cannot disagree. */
  const current = await store.currentSystem({ systems, workouts, sessions }).catch(() => null);
  const mine = current ? workouts.filter((w) => w.systemId === current.id) : [];
  const next = current && mine.length && programInPlay(current, mine, settings, sessions)
    ? suggestNext({ systems: [current], workouts: mine, sessions, today: todayISO(), exMap })
    : null;
  /* 🆕 THE BIG BUTTON STARTS IT — overhaul 2026-09-27 (interaction I-9). It
   * already named the next workout in its caption and then only led to a list
   * with the same workout at the top: three taps for the app's one job. It is
   * now "▶ Legs" and starts it; "Resume Legs" when a workout is open (the
   * runner keeps the draft). "Other workout" opens the full list. No program:
   * "Weightlifting" → the list, as before. Adding a preset never makes it
   * current, so this only ever reads the rotation somebody chose. */
  const open = liveDraft(todayISO());
  // An open Empty workout matches no saved workout, so it is its own case:
  // "Resume workout" — offering the next program day instead ran into the
  // runner's "still open / Discard" (MISC-FIX w4).
  const openEmpty = Boolean(open && open.workoutId === EMPTY_ID);
  const openW = openEmpty
    ? { id: EMPTY_ID, name: 'workout' }
    : open && open.workoutId
      // A workout deleted while it is open still resumes (2026-12-01).
      ? workouts.find((w) => w.id === open.workoutId) || { id: open.workoutId, name: open.workoutName || 'workout' }
      : null;
  const target = openW || (next ? next.workout : null);

  const activity = (label, exerciseName) =>
    el('a', { class: 'row', href: exerciseName ? `#/activity/${encodeURIComponent(exerciseName)}` : '#/activity' },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title', text: label }),
      ),
      el('span', { class: 'row-chev' }, chevron()),
    );

  /* 🚨 IT COMES UP FROM THE BOTTOM AND THE ARROW PUTS IT BACK DOWN — 2026-09-09.
   *
   * Tim: *"To make the record section feel more like a button that actually
   * activates something, I want the screen to pull up the record section from the
   * bottom (which covers over the main section display). The only change is that
   * we'll add a down arrow in the upper left which will push the record section
   * back down, showing the main section display and automatically being selected
   * on 'home'."*
   *
   * ⚠️ IT IS STILL A ROUTE AND STILL A TAB. `#/record` resolves exactly as it
   * did, the tab bar stays visible under it, and nothing that links here — the
   * Profile tab's button, the session runner's back, a bookmark — knows anything
   * changed. What changed is how it ARRIVES; the rise is in app.js and the CSS.
   *
   * 🚨 THE ARROW GOES HOME, NOT BACK, AND THAT IS TIM'S INSTRUCTION RATHER THAN
   * AN OVERSIGHT. Rule 8 says a back arrow returns to the screen you were just
   * on; this is not one. *"showing the main section display and automatically
   * being selected on 'home'"* — a panel you put away leaves you at the top of
   * the app, not wherever you happened to be standing when you opened it. It is
   * `down`, a different slot in screenShell, so nobody later "fixes" it into a
   * back arrow.
   *
   * ⚠️ IT TAKES THE PROFILE BUTTON'S PLACE, and that corner may only hold one
   * thing (screenShell says why). The avatar is on every other tab.
   */
  return screenShell({
    down: () => {
      // The screen slides away over the one the router is drawing underneath it;
      // with no way to animate, this is a plain navigation and nothing is lost.
      parkScreen(document.querySelector('#app > .screen'), { falls: true });
      go('#/home');
    },
    title: 'Record',
    sub: 'What kind of training?',
    scroll: [
      ...(target
        ? [
            el('button', {
              class: 'btn primary lg block',
              onClick: () => go('#/session/' + target.id),
            }, icon('play'), openW ? `Resume ${target.name}` : target.name),
            el('div', { class: 'list' },
              el('a', { class: 'row', href: '#/start' },
                el('div', { class: 'row-main' },
                  el('div', { class: 'row-title', text: 'Other workout' })),
                el('span', { class: 'row-chev' }, chevron()))),
          ]
        : [
            el('button', {
              class: 'btn primary lg block',
              onClick: () => go('#/start'),
            }, icon('play'), 'Weightlifting'),
            el('div', { class: 'field-help', text: 'The full recorder' }),
          ]),
      ...unsavedRow(),

      // Words overhaul (W-17): the activities sentence went behind a ? beside
      // its own label — it is WHY they are not rated, not WHAT they are.
      el('div', { class: 'help-line' },
        el('div', { class: 'section-label', text: 'Or log an activity' }),
        helpDot('They go on your calendar and feed. Muscle ratings still come from lifting only.',
          { label: 'Are activities rated?', title: 'Activities' })),
      // `pick-grid`: two columns on a laptop (css), so a label and its chevron
      // are not 900px apart. A phone keeps the one column.
      el('div', { class: 'list pick-grid' },
        activity('Run', 'Running'),
        activity('Walk or hike', 'Walking'),
        activity('Swim', 'Swimming'),
        activity('Cycle', 'Outdoor Cycling'),
        activity('Climb', 'Rock Climbing'),
        activity('Something else', null),
      ),
    ],
    bottom: el('button', { class: 'btn block', onClick: () => go('#/benchmark') },
      icon('flag'), 'Record a benchmark'),
  });
}

/* ================================================================== *
 * A system opens and closes — the one mechanism, used by both screens
 * ================================================================== */

/* ┌──────────────────────────────────────────────────────────────────────────┐
 * │ THE CURRENT SYSTEM — 2026-09-19                                          │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * Tim: *"Instead of having the main workouts be the list of systems you use and
 * details inside each one, make the user pick a 'current system' and then the
 * main display inside the workouts [tab is] the details inside that system.
 * Then, at the top you can switch systems or add any new ones to your list …
 * Additionally, inside the weightlifting category in record, it will show you
 * just the workouts inside your current system, not the details of the other
 * ones."*
 *
 * 🚨 THIS REPLACES THE FOLDING SYSTEMS OF 2026-09-16, AND THAT CODE IS DELETED
 * RATHER THAN LEFT STANDING. `systemGroup()`, `closedOnWorkouts` and
 * `closedOnRecord` are gone. The fold existed to answer one question — *"I have
 * several programmes and I only run one of them, stop showing me the other
 * four"* — and a current system answers it properly rather than by hiding: the
 * screens now show one programme because the account SAYS which one, instead of
 * showing all of them and remembering which the reader swiped away. With one
 * system on screen there is nothing left to fold, so a memory of what is folded
 * would be a variable nothing reads. That is the `markFriendTrail()` lesson from
 * 2026-09-16 in the same file, one week later: a mechanism nobody reads reads as
 * load-bearing to the next person, who then writes around it.
 *
 * ⚠️ WHAT THE FOLD GOT RIGHT AND THIS KEEPS: everything arrives OPEN, because
 * Record is one tap from a workout in a gym (D4) and no fold, disclosure or
 * extra tap may sit on that path. The current system's workouts are rows, flat,
 * the moment the screen paints.
 *
 * ⚠️ AND THE 2026-08-25 LESSON SURVIVES INTACT — *"make the title of the workout
 * system more clear because that's the first thing that the user will try to
 * find."* The programme's name is still the most prominent thing above the
 * workouts on both screens. It is now the switch as well as the label, which is
 * the one honest place to put it: you arrive knowing which programme you are
 * running, and the thing you look for first is the thing you would change.
 */

/**
 * Switch which programme is current — and the only door to New and Explore.
 *
 * ⚠️ IT IS A SHEET RATHER THAN A SEGMENTED CONTROL OR A `<select>`. The list is
 * unbounded (nine ready-made systems exist and nothing stops somebody copying
 * all of them), each row wants two lines — name and what is in it — and a
 * `<select>` can show neither. The exercise picker, the swap sheet and the
 * set-type sheet are all this same shape already.
 *
 * ⚠️ SWITCHING WRITES AND THEN RE-RENDERS IN PLACE. `refreshRoute()` rather than
 * `go()`, because every caller is already on the screen that has to change —
 * `systemSwitcher()` on the Workouts tab and on Record, plus Record's own
 * empty-state button — and setting `location.hash` to the hash it already holds
 * fires no `hashchange`, so the screen would keep the old programme on it until
 * something else navigated.
 */
function openSystemSwitcher({ systems, workouts, currentId }) {
  const exploreCount = presetCountLine();
  const { close } = openSheet({
    title: 'Your programs',
    body: el('div', { class: 'list' },
      ...systems.map((sys) => {
        const mine = workouts.filter((w) => w.systemId === sys.id);
        const names = mine.map((w) => w.name);
        const isCurrent = sys.id === currentId;
        return el('button', {
          class: 'row' + (isCurrent ? ' is-current' : ''),
          'aria-current': isCurrent ? 'true' : null,
          onClick: async () => {
            close();
            // ⚠️ Writes even when it is already current. The alternative is a
            // row that does nothing when tapped, and "the one you are already
            // on" is exactly the row somebody taps to confirm they are on it.
            // It also PINS a derived answer, which is the one place turning a
            // guess into a decision is right: the person just said so.
            await store.setCurrentSystem(sys.id);
            refreshRoute();
          },
        },
          el('div', { class: 'row-main' },
            el('div', { class: 'row-title wrap', text: sys.name },
              isCurrent ? el('span', { class: 'tag', text: 'Current' }) : null),
            el('div', { class: 'row-sub wrap', text: names.length
              // The workout names, the same preview the systems list used to
              // carry. "3 workouts" says nothing you could not guess; "Push ·
              // Pull · Legs" is what tells you which programme this is.
              ? names.slice(0, 4).join(' · ') + (names.length > 4 ? ' · …' : '')
              : 'No workouts yet' }),
          ),
        );
      }),
      // Tim asked for both of these to live up here — *"at the top you can
      // switch systems or add any new ones to your list"* — so this sheet is
      // the whole of "manage my programmes" and the Workouts tab below it is
      // the whole of "the programme I am running".
      el('button', { class: 'row', onClick: () => { close(); go('#/system/new'); } },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: 'New program' }),
          el('div', { class: 'row-sub wrap', text: 'Build a program of your own' })),
        chevron()),
      // 🆕 Overhaul 2026-09-27 (systems S-04): the program builder was only
      // reachable from onboarding and Account. Same words as the Account row.
      // ⚠️ A closure, not `close` itself: the sheet is still being built here.
      findProgramRow(() => close()),
      el('button', { class: 'row', onClick: () => { close(); go('#/explore'); } },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: 'Explore ready-made programs' }),
          exploreCount),
        chevron()),
    ),
  });
}

/* The real count, never a typed "Nine" (systems S-05d) — the library grows.
 * Read lazily (preset-systems.js is 65 KB and the sheet must open at once);
 * the line fills in a beat later, in place, one line either way. */
function presetCountLine() {
  const line = el('div', { class: 'row-sub wrap', text: 'Browse and copy' });
  import('./preset-systems.js')
    .then((m) => { line.textContent = `${m.PRESET_SYSTEMS.length} to browse and copy`; })
    .catch(() => { /* the plain words stand */ });
  return line;
}

/** "Find me a program": the onboarding builder, from anywhere (S-04). */
function openProgramFinder() {
  import('./onboarding.js')
    .then((m) => m.openOnboarding({}))
    .catch(() => toast('Could not open that just now'));
}

function findProgramRow(close = null) {
  return el('button', { class: 'row', onClick: () => { if (close) close(); openProgramFinder(); } },
    el('div', { class: 'row-main' },
      el('div', { class: 'row-title', text: 'Find me a program' }),
      el('div', { class: 'row-sub wrap', text: 'A few questions, then a plan' })),
    chevron());
}

/**
 * The programme's name, at the top of both screens, as the control that changes
 * it.
 *
 * ⚠️ THE WORD "SWITCH" IS THERE RATHER THAN A BARE CHEVRON, and that is the
 * 2026-08-25 finding applied a second time. A chevron in this app means exactly
 * one thing — *go and look at that* — which is why the Record rows say "Start"
 * in words rather than wearing a play triangle. This row does neither of those
 * things: it opens a sheet over the screen you are on. Naming it is the only way
 * that is knowable before tapping it.
 *
 * ⚠️ WITH ONE SYSTEM IT IS A HEADING AND NOT A BUTTON. There is nothing to
 * switch to, and a control that opens a list of one is a control lying about
 * having options — the same call `systemGroup()` made for an empty system, and
 * the same reason. On the Workouts tab it stays a button even then, because the
 * sheet is also the only door to New and Explore; on Record it does not, because
 * Record is not where programmes are managed.
 */
function systemSwitcher({ system, systems, workouts, currentId, always = false }) {
  const many = systems.length > 1;
  const label = el('div', { class: 'row-main' },
    el('div', { class: 'row-title wrap', text: system.name }));

  if (!many && !always) return el('div', { class: 'sys-head' }, label);

  return el('button', {
    class: 'sys-head row',
    onClick: () => openSystemSwitcher({ systems, workouts, currentId }),
  },
    label,
    el('span', { class: 'row-switch' }, many ? 'Switch' : 'Programs', chevron()),
  );
}

/**
 * "The original changed" — the whole of what a copied programme says about the
 * ready-made one it came from. 2026-09-20, Tim's ask of 2026-09-19.
 *
 * 🛑 A LINE, NOT A DIALOGUE, AND NEVER A DEFAULT ACTION. It sits above the
 * programme, says how many things changed, and does nothing until it is tapped.
 * The refused design was a live link that rewrote the copy on deploy; a notice
 * that applied itself on open would be the same thing wearing a sentence.
 *
 * ⚠️ IT IS DRAWN WITH THE SAME HAIRLINE IDIOM AS `.preset-warning` AND IN THE
 * ACCENT RATHER THAN `--danger`. Nothing here is wrong: the original moved on,
 * which is news rather than a problem, and red would make every user who copied
 * a programme think they had broken something (Rule 2, Rule 6).
 */
function presetUpdateNotice(system, workouts, plan) {
  if (!plan) return null;
  const n = plan.changes.length;
  return el('button', {
    class: 'preset-update',
    onClick: () => openPresetUpdate({ system, workouts, plan }),
  },
    el('div', { class: 'preset-update-main' },
      el('div', { class: 'preset-update-title', text: n === 1
        ? 'The original of this program changed in 1 place'
        : `The original of this program changed in ${n} places` }),
      el('div', { class: 'preset-update-sub', text: plan.readyCount
        ? `${plural(plan.readyCount, 'change')} can be taken without touching anything you edited`
        : 'Review what is different' }),
    ),
    chevron(),
  );
}

/**
 * The review. Every change in words, what will happen to it, and one button.
 *
 * 🚨 THE THREE STATUSES ARE THE POINT OF THE WHOLE SCREEN and each is stated
 * rather than implied by an icon: 'ready' will be taken, 'edited' is the user's
 * own work and is left alone, 'manual' is something this app will not do to
 * somebody's training on their behalf — every removal, and everything at all on
 * a copy made before the stamps existed.
 */
function openPresetUpdate({ system, workouts, plan }) {
  const line = (c) => el('div', { class: 'update-row' },
    el('div', { class: 'update-what', text: describeChange(c) }),
    el('div', { class: 'update-status ' + c.status, text: {
      ready: 'Will be added',
      edited: 'You changed this — left alone',
      manual: 'Yours to do',
    }[c.status] }),
  );

  const { close } = openSheet({
    title: 'The original changed',
    body: el('div', { class: 'update-list' },
      /* The author's own summary first, where there is one. It is the only
       * sentence here written by a person rather than derived from comparing
       * two structures, and it is the one that says WHY. */
      ...plan.notes.map((n) => el('p', { class: 'update-note', text: n.summary })),
      !plan.stamped
        // Words overhaul (P3): 46 words → the fact, with the WHY behind the ?.
        ? el('div', { class: 'help-line update-note' },
            el('span', { text: 'Differences from today’s original. Some may be your own edits, so none are applied for you.' }),
            helpDot('You added this program before the app started recording which version you took, '
              + 'so these are simply the differences between your copy and the original today.',
              { label: 'Why none can be applied' }))
        : null,
      ...plan.changes.map(line),
    ),
    /* ⚠️ "KEEP MY VERSION" IS ALWAYS HERE — 2026-09-24. Until then the only way
     * the version moved was taking changes, so a notice with nothing that could
     * be taken (an unstamped copy, or only edited/manual rows) could never be
     * cleared and sat above the programme for ever. It stamps the version
     * forward and writes no workout — the same stamp `applyPresetUpdate()`
     * leaves, minus the writes. */
    footer: el('div', { class: 'btn-row' },
      el('button', {
        class: 'btn ghost',
        text: 'Keep my version',
        onClick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const fresh = (await store.getSystem(system.id)) || system;
            await store.saveSystem({ ...fresh, presetVersion: plan.toVersion });
            close();
            refreshRoute();
          } catch (err) {
            btn.disabled = false;
            toast('That could not be saved. ' + (err && err.message ? err.message : ''));
          }
        },
      }),
      plan.readyCount
      ? el('button', {
          class: 'btn primary',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              const done = await store.applyPresetUpdate(system.id);
              close();
              /* Numbers, not "Updated!". What was skipped is said out loud in
               * the same breath as what was taken — a count of changes applied
               * with the left-alone ones silently dropped would be the screen
               * quietly overstating what it had done. */
              toast(done.left
                ? `${plural(done.changed + done.created, 'workout')} updated · `
                  + `${done.left} left as you had it`
                : `${plural(done.changed + done.created, 'workout')} updated`);
              refreshRoute();
            } catch (err) {
              btn.disabled = false;
              toast('That could not be saved. ' + (err && err.message ? err.message : ''));
            }
          },
        }, `Take ${plural(plan.readyCount, 'change')}`)
      : null),
  });
}

/**
 * A system's own screen, drawn once for two doors.
 *
 * 🚨 ONE BODY OF CODE, because `#/workouts` IS a system screen now and
 * `#/system/<id>` still exists for every other one. Two copies of "what a
 * programme looks like" would drift the week after they were written, and this
 * project has the receipts: `ownCalendar()` was extracted for exactly this after
 * a friend's calendar turned out to be a second, thinner calendar, and
 * `profile-shape.js` for the same reason a week later. The plan boxes, the
 * workout rows, the New workout button, the notes and the rating are all here
 * and nowhere else.
 */
/* "By X · source" — the same line the Explore page draws, for a copy that
 * carries an author. Null for a programme somebody typed. */
function systemByline(system) {
  if (!system.author && !system.sourceUrl && !system.sourceName) return null;
  return el('div', { class: 'field-help' },
    'By ', el('b', { text: system.author || 'Unknown' }),
    system.sourceName || system.sourceUrl ? ' · ' : '',
    system.sourceUrl
      ? el('a', { class: 'text-link', href: system.sourceUrl, target: '_blank', rel: 'noopener noreferrer',
                  text: system.sourceName || 'Source' })
      : (system.sourceName || null),
  );
}

async function systemBody(system, workouts) {
  /* ⚠️ AWAITED HERE RATHER THAN LEFT TO FILL IN LATE, and it is cheap enough to
   * be: for a system the user typed there is no `presetId` and this returns
   * before reading anything, and for a copy already at the current version it
   * compares two integers. A notice that arrives after the screen has painted
   * would push the programme down under the reader's thumb (Rule 3). */
  const update = await store.presetUpdateFor(system, workouts).catch(() => null);
  /* 🆕 A COPY KEEPS ITS AUTHOR — 2026-09-24 review. `addPresetSystem()` has
   * stored author and source on every copy since 2026-09-20 and nothing drew
   * them, so a programme transcribed from somebody's videos read, once copied,
   * exactly like one you typed. The "Not official" warning comes from the
   * original (the copy does not store it); an original that is gone takes its
   * warning with it rather than the app guessing. */
  const preset = system.presetId
    ? await import('./preset-systems.js').then((m) => m.presetById(system.presetId)).catch(() => null)
    : null;
  const exMap = await store.getExerciseMap().catch(() => null);
  const nameById = new Map(workouts.map((w) => [w.id, w.name]));
  return [
    systemByline(system),
    presetUpdateNotice(system, workouts, update),
    // ⚠️ THE PLAN GOES ABOVE THE WORKOUTS, AND ONLY WHEN THERE IS ONE — Tim
    // asked for these boxes "at the top of the workout system", and a plan IS
    // the shape of the programme: it names every workout in the list underneath
    // it and puts each one on a day. A system with no plan is untouched.
    planBoxes(system.schedule, workouts),
    // The workouts FIRST. They are why anybody opens a programme, and on a
    // phone "first" is the only position that means anything.
    el('div', { class: 'section-label', text: workouts.length
      ? plural(workouts.length, 'workout') : 'Workouts' }),
    workouts.length
      /* 🆕 A START ON EVERY ROW — 2026-09-24 review. The row still opens the
       * workout's page (the chevron's promise); the pill beside it goes straight
       * into the runner, the same "Start ▶" the Record screen wears. Two sibling
       * buttons, never one inside the other. */
      ? el('div', { class: 'list' }, workouts.map((w) =>
          el('div', { class: 'row-split' },
            el('button', { class: 'row', onClick: () => go('#/workout/' + w.id) },
              el('div', { class: 'row-main' },
                el('div', { class: 'row-title', text: w.name }),
                el('div', { class: 'row-sub', text:
                  `${plural(w.exercises.length, 'exercise')} · ${plural(totalSets(w), 'set')}`
                  + (w.isBenchmark ? ' · benchmark' : '') }),
              ),
              chevron(),
            ),
            el('button', {
              class: 'row-go', 'aria-label': `Start ${w.name}`,
              onClick: () => go('#/session/' + w.id),
            }, el('span', { class: 'row-start' }, 'Start', icon('play', 12))),
          )))
      /* 🚨 IT NAMES THE PROGRAMME SINCE 2026-09-27, and the bug report is why.
       * This screen is drawn for the CURRENT programme on the Workouts tab and
       * for whichever one you opened on `#/system/<id>`, so an unnamed "this
       * system" is read as being about the last system the reader was thinking
       * about — which, right after adding a programme from Explore, is the copy
       * they just made rather than the one on screen. Tim read it as the copy
       * arriving empty. The copy was complete; the tab was showing something
       * else, and the sentence could not tell him which. */
      /* 🚨 A COPIED PROGRAMME THAT ARRIVED EMPTY GETS ITS WORKOUTS BACK, 2026-09-27.
       * Tim could not do his pull day: his copy of Nippard's PPL was made while
       * a rep prescription was stored in a shape Firestore refuses, so the
       * system row landed and its six workouts never did. "Add the days this
       * programme is made of" is the wrong instruction for that — the days
       * exist, in the original — so a copy says what happened and offers to
       * put them back where they belong. store.restorePresetWorkouts(). */
      : system.presetId
        ? emptyState(`${system.name} has no workouts in it`,
            'Its workouts never arrived when it was copied. Restore them from the original.',
            el('button', { class: 'btn primary', text: 'Restore its workouts',
              onClick: async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true;
                try {
                  const { written, skipped } = await store.restorePresetWorkouts(system.id);
                  toast(skipped
                    ? `${plural(written, 'workout')} restored — ${skipped} exercise(s) skipped`
                    : `${plural(written, 'workout')} restored`);
                  refreshRoute();
                } catch (err) {
                  btn.disabled = false;
                  toast('Could not restore them. ' + ((err && err.message) || ''));
                }
              } }))
        : emptyState(`${system.name} has no workouts yet`,
            'Add its days — Push, Pull, Legs, or your own.'),
    el('button', { class: 'btn block', onClick: () => go('#/workout/new/' + system.id) },
      icon('plus'), 'New workout'),
    // The workout checker over the whole programme — nothing when it finds nothing.
    exMap ? lintBlock(lintProgramme(workouts, exMap), (id) => nameById.get(id)) : null,
    ...(await programWords(system, workouts, preset)),
  ];
}

/* Is the laptop layout (the ≥1024px right-hand column, css "Workouts ≥1024") on? */
function wideLayout() {
  try { return Boolean(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches); }
  catch (_) { return false; }
}

/**
 * The programme's words: its warning, its notes and how it rates.
 *
 * 🔄 ON A PHONE THE NOTES AND THE RATING ARE ONE ROW — overhaul 2026-09-27
 * (interaction I-17). Measured: the Workouts tab scrolled 231px at 393×659, all
 * of it the notes paragraph and the rating block under the list, and a main
 * screen must fit (taste rule 1). They are one tap away now, in a sheet; the
 * list, New workout and the checker stay on the screen. On a laptop they keep
 * their right-hand column, where they always fitted.
 *
 * 🛑 THE UNOFFICIAL WARNING STAYS ON THE SCREEN either way — it says what the
 * programme IS, and attribution behind a tap is not attribution (warningBlock).
 */
async function programWords(system, workouts, preset) {
  // Below the workouts rather than above them: this screen is opened most days
  // to start one, and the warning was already read on Explore before adding.
  const warning = preset && preset.unofficial ? warningBlock(preset.warning || DEFAULT_PRESET_WARNING) : null;
  // The notes are the author's own words about the programme, so they read
  // here rather than only inside the form that happens to edit them.
  const notes = system.notes
    ? el('div', { class: 'preset-notes' },
        el('div', { class: 'section-label', text: 'Notes' }),
        // Paragraph breaks are real paragraphs, as on the programme's Explore page.
        ...String(system.notes).split(/\n{2,}/).map((para) => el('p', { text: para })))
    : null;
  const rating = await ownSystemRating(system.id, workouts, system);

  if (wideLayout()) return [sideColumn(warning, notes, rating)];
  if (!notes && !rating) return [warning];

  const label = notes && rating ? 'Notes and rating' : notes ? 'Notes' : 'How this program rates';
  const more = el('div', { class: 'list' },
    el('button', {
      class: 'row sys-more',
      onClick: () => openSheet({
        title: notes && rating ? system.name : label,
        body: el('div', { class: 'sys-more-body' }, notes, rating),
      }),
    },
      el('div', { class: 'row-main' }, el('div', { class: 'row-title', text: label })),
      chevron()));
  return [warning, more];
}

/* 🆕 THE PROGRAMME'S WORDS ARE ONE COLUMN — layout pass 2026-09-25. From 1024px
 * the workouts sit left and the warning, notes and rating right (css, Motion 2 ·
 * Layout), so the rating's numbers share the list's right edge and a 1024px
 * laptop no longer scrolls to reach "Indirect work counts half a set". On a
 * phone it is a column with the pane's own gap, and nothing moves. Nothing in
 * it → no column at all, so an empty one cannot leave a gap. */
/* The "Empty workout" row (S-03/O-18). The runner half — `#/session/new-empty`
 * opening with no template (views-session.js, SessionView('new-empty') via
 * app.js's `session` route) — landed in wave 2, so the row is on. */
export const EMPTY_WORKOUT = true;
// = views-session.js EMPTY_SESSION_ID. A literal, not an import: session-draft.js
// does not export it (yet), and importing the runner here would load it early.
const EMPTY_ID = 'new-empty';
export const EMPTY_WORKOUT_ROUTE = '#/session/' + EMPTY_ID;

/**
 * Is this program really the one being run? The store's currentSystem() falls
 * back to any program with workouts, so a preset only BROWSED (added, never
 * chosen, never trained) would get Record's one-tap Start — against "adding a
 * preset does not make it current" (MISC-FIX w4). Chosen, or trained, says yes.
 */
export function programInPlay(system, mine, settings, sessions) {
  if (!system) return false;
  if (settings && settings.currentSystemId === system.id) return true;
  const ids = new Set((mine || []).map((w) => w.id));
  return (sessions || []).some((s) => s && ids.has(s.workoutId));
}

function emptyWorkoutRow(isOpen = false) {
  if (!EMPTY_WORKOUT) return null;
  // `pick-grid` like the workout rows above it, so on a laptop its Start sits
  // in the same column as theirs.
  return el('div', { class: 'list pick-grid' },
    el('button', { class: 'row', onClick: () => go(EMPTY_WORKOUT_ROUTE) },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title', text: 'Empty workout' })),
      el('span', { class: 'row-start' }, isOpen ? 'Resume' : 'Start', icon('play', 12))));
}

function sideColumn(...parts) {
  const kids = parts.filter(Boolean);
  return kids.length ? el('div', { class: 'sys-side' }, ...kids) : null;
}

/**
 * 🆕 2026-12-01: a workout left open on an earlier day, with sets in it. Its
 * tap opens the runner's "was never saved" screen (Save, or Discard). Nothing
 * at all when there is none, which is nearly always.
 */
function unsavedRow() {
  const d = staleDraft(todayISO());
  if (!d) return [];
  return [
    el('div', { class: 'section-label', text: 'Not saved' }),
    el('div', { class: 'list' },
      el('button', { class: 'row', onClick: () => go('#/session/' + encodeURIComponent(d.workoutId)) },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: d.workoutName || 'Workout' }),
          el('div', { class: 'row-sub', text: `${fmtDateShort(d.date || d.startedOn)} · ${doneWords(allEntries(d))}` })),
        el('span', { class: 'row-chev' }, chevron()))),
  ];
}

export async function StartPickerView({ tab = false } = {}) {
  const [systems, workouts, sessions, exMap] = await Promise.all([
    store.getSystems(), store.getWorkouts(), store.getSessions(),
    store.getExerciseMap().catch(() => null),
  ]);

  /* ⚠️ THE SUGGESTION LIVES HERE NOW — Tim, 2026-08-25: *"all of the 'suggested
   * workout' and 'choose another workout' stuff [moves] to the Record section,
   * so we don't double dip."*
   *
   * It was Home's whole top half. Home is becoming a feed of what your friends
   * did, and a screen cannot be both a place you read and a place you act
   * without one of the two winning — which is the same argument that put Record
   * in the middle of the tab bar in the first place (D4).
   *
   * ⚠️ AND "CHOOSE ANOTHER WORKOUT" DIES RATHER THAN MOVES. On Home it was the
   * escape hatch from the suggestion, pointing at this screen. On this screen
   * the full list is already the thing underneath it, so the button would point
   * at what it is sitting on top of.
   *
   * This is a LOOKUP, not advice: the order came out of the user's own system.
   * It never refuses and never scolds, and the caption always says what it read.
   */
  /* 🔄 SCOPED TO THE CURRENT SYSTEM SINCE 2026-09-19 — Tim: *"inside the
   * weightlifting category in record, it will show you just the workouts inside
   * your current system, not the details of the other ones."*
   *
   * ⚠️ AND SCOPING THE INPUTS MADE THE SUGGESTION WORK IN A CASE IT USED TO
   * REFUSE. suggestNext() returns null when nothing has been recorded yet AND
   * more than one system exists, because *"guessing which programme somebody
   * meant to start is exactly the kind of confident-and-wrong the app is built
   * against"* — its own comment, and it was right while nobody had said. A
   * current system IS somebody saying. So a fresh account holding three copied
   * programmes now gets the first workout of the one it is running, where it
   * used to get nothing at all. Nothing in next-workout.js changed; it is handed
   * one system instead of all of them.
   */
  const current = await store.currentSystem({ systems, workouts, sessions });
  const mine = current ? workouts.filter((w) => w.systemId === current.id) : [];
  const next = current
    ? suggestNext({ systems: [current], workouts: mine, sessions, today: todayISO(), exMap })
    : null;

  // ⚠️ A CHEVRON USED TO SIT HERE AND IT WAS TELLING THE TRUTH ABOUT THE WRONG
  // THING. Tim, after his second gym session (2026-08-25): *"it's not clear that
  // by clicking on any of the workouts that you'll actually start a workout,
  // it's easy to assume that you'd just look into details about it."* He is
  // right, and the reason is that a chevron means exactly one thing everywhere
  // else in this app — go and look at that. Every other `.row` in the product
  // navigates to a detail screen; this one begins a session, which is the single
  // most consequential tap in the app (D4), and it was wearing the same clothes.
  //
  // The word, not just a glyph. "Start" is unambiguous in a way a play triangle
  // is not — a triangle could as easily mean "expand" — and this is the screen
  // where being certain matters most, because the cost of being wrong is
  // starting a session you did not mean to start mid-gym.
  // The time each workout takes (Tim, 2026-08-26): the median of ITS OWN
  // recorded durations once any exist — startedAt/finishedAt have been on
  // every session all along — and sets × 3 min before that. Rounded to 5,
  // and "~" carries the honesty either way.
  /* 🆕 THE WORKOUT ALREADY OPEN SAYS "RESUME" (2026-09-24, review picks). Its
   * tap resumes it — the runner keeps the draft — so "Start" was promising a
   * fresh session this row does not give. The same live rule the bar uses. */
  const open = liveDraft(todayISO());
  const openId = open ? open.workoutId : null;
  const row = (w) => {
    const est = estimateWorkoutMinutes(w, sessions);
    return el('button', { class: 'row', onClick: () => go('#/session/' + w.id) },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title', text: w.name }),
        el('div', { class: 'row-sub', text:
          `${plural(w.exercises.length, 'exercise')} · ${plural(totalSets(w), 'set')}`
          + (est ? ` · ~${est.minutes} min` : '') }),
      ),
      el('span', { class: 'row-start' }, w.id === openId ? 'Resume' : 'Start', icon('play', 12)),
    );
  };

  // ⚠️ THE SYSTEM NAME IS ALWAYS SHOWN NOW, INCLUDING WHEN THERE IS ONLY ONE.
  // This reverses a call made on 2026-08-22 — "a sole heading is decoration" —
  // on Tim's report from the gym: *"make the title of the workout system more
  // clear because that's the first thing that the user will try to find."*
  //
  // He is describing how the screen is actually used. You do not arrive here
  // hunting for "Push"; you arrive knowing which programme you are running and
  // look for it, then take the day off it. With one system that heading was not
  // decoration, it was the label on the thing you came for — and it was missing
  // entirely, which is worse than small.
  //
  // It is a real heading rather than `.section-label sub`, which is a 11.5px
  // grey caption. The old sub-label was quieter than the workout names beneath
  // it, so even with several systems the one thing being searched for was the
  // least prominent text in the group.
  // ⚠️ The suggestion is a BUTTON at the top of the list, not a card above it.
  // It is one of the workouts below, promoted — so it wears the same clothes,
  // and the sentence under it says what was read to choose it. A distinct
  // treatment would imply it came from somewhere else.
  // When the suggestion IS the open workout, it says so instead of offering it
  // as the next fresh start.
  const openSets = open && workedSets(open) ? doneWords(allEntries(open)) : '';
  const openEmpty = openId === EMPTY_ID;
  const suggestion = openEmpty
    ? [
        el('div', { class: 'section-label', text: 'Open now' }),
        el('button', {
          class: 'btn primary lg block',
          onClick: () => go(EMPTY_WORKOUT_ROUTE),
        }, icon('play'), 'Resume workout'),
        el('div', { class: 'field-help', text: openSets
          ? `${openSets}.`
          : 'Started, nothing done yet.' }),
      ]
    : next && next.workout.id === openId
    ? [
        el('div', { class: 'section-label', text: 'Open now' }),
        el('button', {
          class: 'btn primary lg block',
          onClick: () => go('#/session/' + next.workout.id),
        }, icon('play'), `Resume ${next.workout.name}`),
        el('div', { class: 'field-help', text: openSets
          ? `${openSets}.`
          : 'Started, nothing done yet.' }),
      ]
    : next
    ? [
        el('div', { class: 'section-label', text: 'Next in your rotation' }),
        el('button', {
          class: 'btn primary lg block',
          onClick: () => go('#/session/' + next.workout.id),
        }, icon('play'), next.workout.name),
        el('div', { class: 'field-help', text: describeSuggestion(next) }),
      ]
    : [];

  /* ⚠️ THE PROGRAMME'S NAME IS STILL THE MOST PROMINENT THING ABOVE THE ROWS,
   * and the 2026-08-25 reasoning that put it there is untouched: *"make the
   * title of the workout system more clear because that's the first thing that
   * the user will try to find."* You arrive knowing which programme you are
   * running and look for it, then take the day off it. What changed is that
   * there is now exactly one of them and the heading also switches which.
   *
   * ⚠️ IT IS A BUTTON HERE ONLY WHEN THERE IS SOMETHING TO SWITCH TO. `always`
   * is false, unlike the Workouts tab, so with a single programme this is a
   * plain heading rather than a control — a control opening a list of one is a
   * control lying about having options.
   *
   * ⚠️ THE ASYMMETRY WITH THE WORKOUTS TAB IS ABOUT THE ONE-SYSTEM CASE ONLY,
   * and an earlier version of this comment overstated it. With two or more
   * programmes Record's heading IS a button and the sheet it opens does carry
   * New system and Explore, exactly as the tab's does — the sheet is one thing
   * and it is not rebuilt per screen. What `always` buys is that a person with a
   * single programme is not handed a management door on the screen they open
   * mid-gym to start a workout (D4). Once they have two, they have already told
   * the app they manage programmes.
   */
  const scroll = current && mine.length
    ? [
        ...suggestion,
        el('div', { class: 'section-label', text: next ? 'Or start any workout' : 'Start a workout' }),
        systemSwitcher({ system: current, systems, workouts, currentId: current.id }),
        // Untouched: the same rows, in the same order, each still starting a
        // session and still carrying its `~N min`.
        // `pick-grid`: two columns on a laptop (css); one on a phone.
        el('div', { class: 'list pick-grid' }, mine.map(row)),
      ]
    : current
      /* ⚠️ THE CURRENT PROGRAMME IS EMPTY AND ANOTHER ONE MAY NOT BE. Before
       * scoping, this screen only ever showed nothing when the whole ACCOUNT
       * held no workouts, so "Nothing to run yet" was always true. It can now be
       * false in the one way that matters — the workouts are right there behind
       * the switcher — and an empty state that hides a full programme two taps
       * away would read as the app having lost it. */
      ? [
          emptyState(`${current.name} has no workouts yet`,
            systems.length > 1
              ? 'Add its days, or switch to another program.'
              : 'Add its days — Push, Pull, Legs, or your own.'),
          el('button', { class: 'btn primary block', onClick: () => go('#/workout/new/' + current.id) },
            icon('plus'), 'New workout'),
          systems.length > 1
            ? el('button', {
                class: 'btn block',
                onClick: () => openSystemSwitcher({ systems, workouts, currentId: current.id }),
              }, 'Switch program')
            : null,
        ]
      : [
          // ⚠️ On an empty account this screen must not be a dead end. The
          // first-run work (2026-08-21) got install-to-first-logged-set down to
          // five taps by making a ready-made programme the primary action, and a
          // brand-new user tapping the biggest button in the app lands HERE — so
          // it has to offer the same route rather than "build a workout first".
          emptyState('Nothing to run yet',
            'Pick a ready-made program, or build your own.',
            el('button', { class: 'btn primary', text: 'Pick a program', onClick: () => go('#/explore') })),
          el('button', { class: 'btn block', onClick: () => go('#/system/new') },
            icon('plus'), 'Build my own'),
        ];

  /* 🆕 Waiting 8 (2026-11-10, default built): BENCHMARK WORKOUTS FROM EVERY
   * PROGRAM. Scoping the list to the current program (2026-09-19) hid a
   * benchmark workout kept in another one, with no way to run it short of
   * switching programs. Those are listed here, each labelled with its program;
   * the current program's own are already in the list above, so never twice. */
  const sysName = new Map(systems.map((s) => [s.id, s.name]));
  const otherBench = workouts.filter((w) => w && w.isBenchmark && !(current && w.systemId === current.id));
  if (otherBench.length) {
    scroll.push(
      el('div', { class: 'section-label', text: 'Benchmark workouts' }),
      el('div', { class: 'list pick-grid' }, otherBench.map((w) => {
        const r = row(w);
        const sub = r.querySelector('.row-sub');
        const prog = sysName.get(w.systemId);
        if (sub && prog) sub.textContent = `${prog} · ${sub.textContent}`;
        return r;
      })),
    );
  }

  // 🆕 Overhaul 2026-09-27 (S-03/O-18): a session with no template, as the
  // LAST row — the list above stays the common case. Opens `#/session/new-empty`.
  const empty = emptyWorkoutRow(openEmpty);
  if (empty) scroll.push(empty);

  // A benchmark is a deliberate one-off test rather than a session, so it sits
  // apart from the list rather than in it — and it is pinned, because the list
  // above is the common case and this must not need scrolling past.
  const bottom = el('button', { class: 'btn block', onClick: () => go('#/benchmark') },
    icon('flag'), 'Record a benchmark');

  return screenShell({
    profile: tab,
    title: 'Record',
    sub: 'A workout or a one-off best',
    // Since 2026-08-26 the Record TAB is the category chooser and this whole
    // screen is the Weightlifting option behind it, so back goes there.
    back: tab ? null : () => go('#/record'),
    scroll,
    bottom,
  });
}

/* ================================================================== *
 * Workout systems
 * ================================================================== */

// A SYSTEM is a programme — a named group of workouts. "Push Pull Legs" holding
// a Push, a Pull and a Legs day. Tim, 2026-08-17: he wants several side by side,
// and later to be able to load somebody else's (docs/vision.md §1.3).
//
// 🔄 THE TAB IS ONE PROGRAMME SINCE 2026-09-19, NOT A LIST OF THEM — Tim:
// *"make the user pick a 'current system' and then the main display inside the
// workouts [tab is] the details inside that system."* ~~a list of systems, each
// unfolding to its workouts~~ It is the current system's own screen, drawn by
// the same `systemBody()` that `#/system/<id>` uses, with a switcher pinned
// above it. See the current-system block above for why the fold went with it.
//
// ⚠️ THE SWITCHER IS IN `top`, NOT IN `scroll`. It is the label on everything
// underneath it — which programme all of this belongs to — and a label that
// scrolls away leaves a screenful of workouts belonging to nothing. It is also
// how you leave, and the way out of a screen may not require scrolling to find.
export async function WorkoutsView() {
  const [systems, workouts] = await Promise.all([store.getSystems(), store.getWorkouts()]);
  const current = await store.currentSystem({ systems, workouts });

  if (!current) {
    return screenShell({
      profile: true,
      title: 'Workouts',
      top: [
        el('button', { class: 'btn primary block', onClick: () => go('#/system/new') },
          icon('plus'), 'New program'),
        // 🆕 S-04: the builder is a door on the empty state too.
        el('button', { class: 'btn block', onClick: () => openProgramFinder() },
          'Find me a program'),
        el('button', { class: 'btn block', onClick: () => go('#/explore') },
          icon('search'), 'Explore ready-made programs'),
      ],
      scroll: emptyState('No programs yet',
        'A program is a group of workouts, like Push Pull Legs. Build one or pick one.'),
    });
  }

  const mine = workouts.filter((w) => w.systemId === current.id);

  return screenShell({
    profile: true,
    title: 'Workouts',
    // ⚠️ The pencil is here as well as on `#/system/<id>`, because this IS that
    // screen for the current programme and a door that exists on one of two
    // identical screens is a door somebody cannot find from the one they use.
    actions: [iconBtn('edit', 'Edit this program', () => go('#/system/' + current.id + '/edit'))],
    top: [
      systemSwitcher({
        system: current, systems, workouts, currentId: current.id, always: true,
      }),
    ],
    scroll: await systemBody(current, mine),
  });
}

/* ================================================================== *
 * How one exercise's sets are structured
 * ================================================================== */

// Three types with a count is past what a cycling chip can carry, so this is a
// sheet: every option visible, each explained in one line, and the count only
// shown once it means something. The explanations matter more than the names —
// "myo-reps" is jargon and the whole point of D8 is to teach at the moment of
// use rather than expect somebody to already know.
const SET_TYPES = [
  { id: null, name: 'Straight sets', hint: 'Normal sets with a full rest between them.' },
  { id: DROP, name: 'Drop set',
    hint: 'Strip weight, keep going. One hard set.' },
  { id: MYO, name: 'Myo-reps',
    hint: 'Near failure, rest 10–15 s, mini-sets at the same weight. One hard set.' },
];

export function openSetTypeSheet(item, onChange) {
  const body = el('div', { class: 'list' });

  const draw = () => {
    setChildren(body, ...SET_TYPES.flatMap((t) => {
      const on = (item.setType || null) === t.id;
      const rows = [el('button', {
        class: 'row' + (on ? ' is-on' : ''),
        'aria-pressed': String(on),
        onClick: () => {
          if (t.id == null) { delete item.setType; delete item.minis; }
          else { item.setType = t.id; item.minis = plannedMinis({ setType: t.id }); }
          draw();
          onChange();
        },
      },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: t.name }),
          el('div', { class: 'row-sub wrap', text: t.hint }),
        ),
        on ? icon('check', 18) : null,
      )];

      // The count belongs under the type it counts, and nowhere at all when
      // the answer is "straight sets".
      if (on && t.id != null) {
        rows.push(el('div', { class: 'builder-controls set-type-count' },
          el('span', { class: 'builder-control-label',
            text: t.id === MYO ? 'Mini-sets' : 'Drops' }),
          miniStepper({
            value: plannedMinis(item), min: 1, max: 6,
            label: t.id === MYO ? 'mini-sets after each set' : 'drops after each set',
            onChange: (v) => { item.minis = clampMinis(v); draw(); onChange(); },
          }),
        ));
      }
      return rows;
    }));
  };
  draw();

  openSheet({ title: 'Set type', body });
}

/* ------------------------------------------------------------------ *
 * A percentage of your max, per set — 2026-09-18, Tim's ask
 *
 * ⚠️ A LOCAL PERCENT CONTROL RATHER THAN `miniStepper`, and it is not a
 * duplicate on purpose: that one counts whole things from 1 upwards (sets,
 * drops, mini-sets) and this one moves in 5 % steps between 30 and 100. Giving
 * the shared control a `step` option would have put a second meaning in it for
 * one caller — and `js/set-targets.js` owns the bounds, so both would then have
 * to agree about numbers only one of them can see.
 * ------------------------------------------------------------------ */
function percentRow(label, value, onChange) {
  let current = clampTarget(value);
  // ⚠️ `.mini-stepper`, `.mini-btn` and `.mini-value` VERBATIM — this control is
  // a different arithmetic wearing the shared one's clothes, and reusing the
  // classes is what keeps it from needing a stylesheet rule of its own.
  const out = el('span', { class: 'mini-value mono', text: `${current} %` });
  const nudge = (dir) => {
    const next = clampTarget(current + dir * TARGET_STEP);
    if (next === current) return;
    current = next;
    out.textContent = `${current} %`;
    onChange(current);
    if (navigator.vibrate) navigator.vibrate(6);
  };
  return el('div', { class: 'builder-controls' },
    el('span', { class: 'builder-control-label', text: label }),
    el('div', { class: 'mini-stepper', role: 'group', 'aria-label': `${label}, percent of your max` },
      el('button', {
        type: 'button', class: 'mini-btn', 'aria-label': `Lower ${label}`,
        onClick: () => nudge(-1),
      }, icon('minus')),
      out,
      el('button', {
        type: 'button', class: 'mini-btn', 'aria-label': `Raise ${label}`,
        onClick: () => nudge(1),
      }, icon('plus')),
    ),
  );
}

/**
 * Set, change or clear the per-set percentages for one planned exercise.
 *
 * 🚨 WHAT STAYS ON THE SCREEN IS WHAT THE NUMBER IS A PERCENTAGE **OF**
 * (Rule 9). Somebody setting 75 % has to know it is 75 % of their own best
 * recorded set on this lift and not of some estimate, because that changes what
 * the number means and whether they trust it. Behind the ? goes why it is that
 * rather than an estimate, and what happens when there is no max yet.
 */
export function openTargetSheet(item, ex, onChange) {
  const body = el('div', { class: 'list' });

  const draw = () => {
    const on = Array.isArray(item.targets) && item.targets.length > 0;
    const rows = [];

    rows.push(el('div', { class: 'help-line' },
      el('span', { class: 'section-label',
        text: '% of best set' }),
      helpDot(
        'It is your own best set on this exercise, converted to a one-rep max — not an '
        + 'estimate borrowed from your other lifts. That is why a lift you have never done '
        + 'here gets no weight: the app would be guessing, and this is a number you load a '
        + 'bar to. The weight is rounded down to the nearest real increment, so it lands at '
        + 'or just under the percentage rather than over it.',
        { title: 'Percent of what?' }),
    ));

    if (!on) {
      rows.push(el('button', {
        class: 'row',
        onClick: () => {
          item.targets = Array.from({ length: item.sets }, () => 75);
          draw();
          onChange();
        },
      },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: 'Target every set' }),
          el('div', { class: 'row-sub wrap',
            text: 'Starts every set at 75 %. Change any of them below.' }),
        ),
      ));
    } else {
      rows.push(percentRow('All sets', item.targets[0], (v) => {
        item.targets = item.targets.map(() => v);
        draw();
        onChange();
      }));

      // ⚠️ One row per PLANNED set, and the array is reconciled first — the set
      // count can have changed since the targets were written, and the sheet
      // must not offer a row for a set that no longer exists.
      item.targets = normalizeTargets(item.targets, item.sets) || [];
      item.targets.forEach((v, i) => {
        rows.push(percentRow(`Set ${i + 1}`, v, (nv) => {
          item.targets[i] = nv;
          onChange();
        }));
      });

      rows.push(el('button', {
        class: 'row',
        onClick: () => { delete item.targets; draw(); onChange(); },
      },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: 'No target' }),
          el('div', { class: 'row-sub wrap',
            text: 'Back to opening on last time’s numbers.' }),
        ),
      ));
    }

    setChildren(body, ...rows);
  };
  draw();

  openSheet({ title: ex ? ex.name : 'Weight per set', body });
}

/* ------------------------------------------------------------------ *
 * Reps per set — 2026-09-24 (review, second pass)
 *
 * The sibling of the % sheet above: an "All sets" field, then one per planned
 * set. Each takes "8" or "8–10" (parseRepText). A field that does not parse is
 * marked and changes nothing — the last good value stays. Stored as `{lo, hi}`
 * per set, never `[lo, hi]` (§0.22: Firestore refuses arrays in arrays).
 * ------------------------------------------------------------------ */
export function openRepsSheet(item, ex, onChange) {
  const body = el('div', { class: 'list' });
  // 🆕 Wave 2: "5+" (an as-many-as-you-can set) survives the round trip —
  // parseRepText reads it as `plus`, and both the save and the field keep it.
  const toStored = (pair) => repSpecToStored(pair);
  const shown = (spec) => {
    const p = normalizeRepSpec(spec);
    return p ? (p[0] === p[1] ? `${p[0]}${p.plus ? '+' : ''}` : `${p[0]}–${p[1]}`) : '';
  };

  const repField = (label, aria, value, onGood) => {
    const input = el('input', {
      class: 'input rep-input', type: 'text', inputmode: 'text', autocomplete: 'off',
      maxlength: '7', placeholder: '8 or 8–10', 'aria-label': aria, value,
      onInput: (e) => {
        const pair = parseRepText(e.target.value);
        e.target.setAttribute('aria-invalid', String(!pair && e.target.value.trim() !== ''));
        if (pair) onGood(pair);
      },
    });
    return el('div', { class: 'builder-controls rep-row' },
      el('span', { class: 'builder-control-label', text: label }), input);
  };

  const draw = () => {
    const per = expandRepSpec(item.reps, item.sets);
    const perSetInputs = [];
    const rows = [
      el('div', { class: 'section-label', text: 'Reps per set' }),
      repField('All sets', 'Reps, all sets', per ? shown(per[0]) : '', (pair) => {
        item.reps = Array.from({ length: item.sets }, () => toStored(pair));
        perSetInputs.forEach((i) => { i.value = shown(pair); i.removeAttribute('aria-invalid'); });
        onChange();
      }),
    ];
    for (let i = 0; i < item.sets; i++) {
      const row = repField(`Set ${i + 1}`, `Reps, set ${i + 1}`, per ? shown(per[i]) : '', (pair) => {
        // A per-set edit on an exercise with no reps yet fills the others
        // from it, since half a plan is refused (normalizeReps).
        const cur = expandRepSpec(item.reps, item.sets)
          || Array.from({ length: item.sets }, () => toStored(pair));
        cur[i] = toStored(pair);
        item.reps = cur;
        onChange();
      });
      perSetInputs.push(row.querySelector('input'));
      rows.push(row);
    }
    if (item.reps) {
      rows.push(el('button', {
        class: 'row',
        onClick: () => { delete item.reps; draw(); onChange(); },
      },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title', text: 'No rep target' }),
        ),
      ));
    }
    setChildren(body, ...rows);
  };
  draw();

  openSheet({ title: ex ? ex.name : 'Reps per set', body });
}

/* ================================================================== *
 * Explore ready-made systems
 * ================================================================== */

/* ------------------------------------------------------------------ *
 * Rule 9 on these screens — the "?" holds WHY, never WHAT
 *
 * Tim, 2026-09-08: "many details in the ready-made workout systems" are too
 * wordy. What was measured: 186 grey words under the Explore list, and the
 * rating block on a system's own screen was already down as ~350 unbroken ones
 * in August (see `.own-rating` in css/app.css). Identical on every visit, under
 * the only things that change — the nine programmes and their four numbers.
 *
 * ⚠️ `.own-rating`'s CSS comment says "nothing here is hidden or shortened,
 * because a disclosure is how a caveat stops being read". That was written on
 * 2026-08-21 and Rule 9 (2026-09-07) is the answer to it: a caveat behind a ?
 * is still stated, and what governs is whether it is WHAT or WHY. The gap that
 * comment asks for is still doing its job — these are still separate claims.
 *
 * 🚨 NOT ONE WORD WAS DELETED FOR BEING LONG, and the split here is stricter
 * than on any other screen because some of this prose is about SOMEBODY ELSE'S
 * WORK. What stays on the screen, always:
 *
 *   · that a programme was TRANSCRIBED rather than given to us, and by whom —
 *     attribution is never an explanation (see warningBlock below);
 *   · what each badge number measures, and that nothing real reaches 100 %;
 *   · that 3 sets of 20 and 3 sets of 5 get the same strength percentage —
 *     §3 "What the strength score cannot see" says so in words, because a
 *     `title` does nothing on a phone and a phone is where this is read;
 *   · that indirect work counts half a set.
 *
 * Behind the ?: where the number came from and why it is drawn that way.
 * ------------------------------------------------------------------ */

/* ~~splitCaveat()~~ — deleted 2026-09-27 (words W-4/W-5). It cut optimal.js's
 * caveats into a visible half and a ? half; both callers now show one short
 * line and put the WHOLE constant behind the ?, so the constant is still never
 * re-typed here (the lesson it carried) and nothing is split. */

/**
 * A block of prose as its sentences.
 *
 * ⚠️ "Dr." AND "Mr." ARE NOT THE END OF A SENTENCE, and both appear in these
 * strings — "These workouts are NOT Dr. Israetel's" and "a four-time Mr.
 * Olympia's programme". Breaking there would cut an attribution in half, which
 * is the one thing this file may not do.
 *
 * ⚠️ No lookbehind: Safari only learned it in 16.4 and an iPhone is the target.
 */
function sentencesOf(text) {
  const s = String(text || '');
  const out = [];
  const re = /[.!?]\s+/g;
  let start = 0;
  let m;
  while ((m = re.exec(s))) {
    const head = s.slice(start, m.index + 1).trim();
    if (/\b(?:Dr|Mr|Mrs|Ms|St)\.$/.test(head)) continue;
    out.push(head);
    start = m.index + m[0].length;
  }
  const tail = s.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * The two caveats that travel with EVERY rating, wherever one is drawn.
 *
 * Both are stated on the screen and both keep their full text one tap away.
 * The strength one keeps its concrete half visible on purpose — "3 sets of 20
 * and 3 sets of 5 get the same strength percentage" changes what the reader
 * thinks the number IS, so it is not allowed behind a dot; what moved is why
 * that matters and by how much. The half-a-set line follows the Volume screen,
 * which says "indirect work counts half" on the screen and keeps the modelling
 * argument behind its ?.
 */
/* 🔄 Words overhaul 2026-09-27 (W-4): 43 visible words became 9. The line still
 * says what the strength number IS (it counts sets and not load — the part
 * that changes what a reader thinks it means); the ? carries the WHOLE caveat,
 * not only its tail, so nothing of it is lost. */
const STRENGTH_SEEN = 'Strength % counts sets, not how heavy they are.';

function ratingCaveats() {
  return [
    el('div', { class: 'help-line' },
      el('span', { class: 'field-help', text: STRENGTH_SEEN }),
      helpDot(STRENGTH_CAVEAT, { label: 'Why the weight matters for strength' })),
    el('div', { class: 'help-line' },
      el('span', { class: 'field-help', text: 'Indirect work counts half a set.' }),
      helpDot(INDIRECT_NOTE_RATING,
        { label: 'Why indirect work counts half', title: 'Half a set' })),
  ];
}

/**
 * The rating beside a ready-made system.
 *
 * ⚠️ TWO numbers, never one, and never a bare "83 % optimal". A programme good
 * for growth is often not the one good for strength — the Golden Six is the
 * clearest case in the library — and a single blended figure would hide exactly
 * the trade somebody is choosing between. Tim ratified this on 2026-08-18.
 *
 * The scores are banded to 5 before they get here (js/optimal.js), because the
 * source models explain about a quarter of the variance and a sharper number
 * would be claiming a precision nobody has.
 */
function ratingBadge(rating) {
  if (!rating) return null;

  // Tim, 2026-08-19: the two percentages say how GOOD a programme is and say
  // nothing about what it costs, which is the first thing anybody wants before
  // they open it. Days and minutes are that cost, and they belong beside the
  // scores rather than only inside the system — "80 % strength" reads very
  // differently at 3 days a week than at 6.
  //
  // A 2x2 grid, not one row of four. Four cells side by side is ~180px, which
  // on a 390px phone leaves the system's NAME with about half the row — and
  // Rule 3 says the name is the content and the badge is the ornament.
  const days = rating.daysPerWeek > 0
    ? trimNum(Math.round(rating.daysPerWeek * 10) / 10)
    : null;
  const minutes = rating.minutesPerSession > 0 ? Math.round(rating.minutesPerSession) : null;

  const cell = (value, cap, title) => el('div', { class: 'rating-cell', title: title || null },
    el('div', { class: 'rating-num', text: value }),
    el('div', { class: 'rating-cap', text: cap }),
  );

  return el('div', { class: 'rating' },
    cell(rating.hypertrophy + '%', 'growth'),
    // ⚠️ The strength cell carries what it cannot see. A planned workout stores
    // a set count and no load, so 3x20 and 3x5 land on the same percentage —
    // and load is the single biggest thing there is for strength (SMD 0.60,
    // docs/research.md §6.13). A `title` alone does nothing on a phone, which is
    // why the same caveat is spelled out in full on the system screen and under
    // the Explore list rather than only here.
    cell(rating.strength + '%', 'strength', STRENGTH_CAVEAT_SHORT),
    days ? cell(days, 'days/wk', 'Training days a week') : null,
    minutes
      ? cell('~' + minutes, 'min', rating.minutesEstimated
          ? 'Estimated from the set count, at about 3 minutes a set including rest'
          : 'As stated by the program')
      : null,
  );
}

/* ~~`rateOwnSystems()`~~ — DELETED 2026-09-19 with the systems list it existed
 * for. It rated every one of the user's own programmes in ONE pass so that every
 * row of the Workouts tab could wear a `ratingBadge`. That tab shows one
 * programme now, so the batching has nothing left to batch: `ownSystemRating()`
 * already rates the one on screen.
 *
 * ⚠️ THE BADGE DID NOT GO ANYWHERE — `ownSystemRating()` renders a `ratingBadge`
 * inside `.own-rating` (see below), so the current programme still shows the same
 * four cells it showed on its row, with the explanation underneath that a row had
 * no space for. What was lost is a badge on the programmes you are NOT running.
 *
 * ⚠️ IT IS DELETED RATHER THAN KEPT FOR THE SWITCHER SHEET, and that was the
 * tempting call. A badge per programme would genuinely help somebody choose
 * between two — but this function awaits `optimal.js`, the exercise map, every
 * session and the declared-days lookup, and the sheet it would sit in opens on
 * the Record screen with a phone in one hand in a gym. A sheet that waits on
 * four reads before it can be shown is a tap that hangs on the one path D4 says
 * must not. Comparing programmes is what Explore is for, and it already rates
 * all nine.
 *
 * `ratingBadge()` survives, and it has exactly TWO callers: `ownSystemRating()`
 * below, and `ExploreView` — the Explore LIST. ⚠️ **Not `ExploreDetailView`**,
 * which renders no rating block at all; the badge you see on a ready-made
 * programme is on the row in the list, not on the screen behind it. Checked by
 * grep rather than remembered, because the first draft of this paragraph named
 * the detail screen and was wrong.
 */

/**
 * What each system says about how often it is meant to be trained.
 *
 * A system copied from a ready-made one now carries `daysPerWeek` itself. But
 * copies made BEFORE that fix do not, so anything with a `presetId` falls back
 * to looking it up — otherwise Tim's existing library keeps showing the old,
 * lower numbers and the fix appears not to have worked.
 */
async function declaredFor(systems) {
  const out = new Map();
  const needsLookup = systems.some((s) => s.presetId && !s.daysPerWeek);
  const presets = needsLookup
    ? (await import('./preset-systems.js')).PRESET_SYSTEMS
    : [];

  for (const sys of systems) {
    if (sys.daysPerWeek) {
      out.set(sys.id, { daysPerWeek: sys.daysPerWeek, cycleDays: sys.cycleDays, minutes: sys.minutes });
      continue;
    }
    const p = sys.presetId && presets.find((x) => x.id === sys.presetId);
    if (p) out.set(sys.id, { daysPerWeek: p.daysPerWeek, cycleDays: p.cycleDays, minutes: p.minutes });
  }
  return out;
}

/**
 * The rating for a system the user built themselves.
 *
 * The only thing a ready-made system has that this does not is a declared
 * days-per-week — so it is MEASURED from their own logged sessions instead
 * (js/optimal.js), and the caption says which of the two it used. A rating
 * computed from an assumption and one computed from ten sessions are not the
 * same claim and must not look alike.
 *
 * Returns null rather than an empty box when there is nothing to rate: an empty
 * system, or one whose exercises all fall outside what can be scored.
 */
async function ownSystemRating(systemId, workouts, systemRow) {
  if (!systemId || !workouts || !workouts.length) return null;

  const [{ rateUserSystem, explain }, exMap, sessions] = await Promise.all([
    import('./optimal.js'), store.getExerciseMap(), store.getSessions(),
  ]);

  const ids = new Set(workouts.map((w) => w.id));
  const sessionDates = sessions.filter((s) => ids.has(s.workoutId)).map((s) => s.date);

  const declared = (await declaredFor([systemRow || { id: systemId }])).get(systemId) || {};
  const rating = rateUserSystem(workouts, exMap, {
    sessionDates,
    todayISO: todayISO(),
    declaredDaysPerWeek: declared.daysPerWeek,
    cycleDays: declared.cycleDays,
    minutesPerSession: declared.minutes,
  });
  if (!rating || !(rating.raw.hypertrophy > 0)) return null;

  const under = rating.under;
  // ⚠️ THE SCORE AND ITS CEILING STAY ON THE SCREEN; THE ARITHMETIC BEHIND THE
  // CEILING DOES NOT. "Nothing real reaches 100 %" is what the percentage IS —
  // without it 55 % reads as a bad mark — while "42 hard sets per muscle every
  // week" is where that ceiling came from, which is WHY.
  /* 🔄 Words overhaul 2026-09-27 (W-5): the growth sentence under the badge
   * repeated the tile's own 55 % in fifteen more words. It is cut from the
   * screen and its whole text — "…of the most growth stimulus the research
   * supports. Nothing real reaches 100 %…" — is the ? beside the heading. */
  return el('div', { class: 'own-rating' },
    el('div', { class: 'own-rating-head' },
      el('div', { class: 'help-line' },
        el('div', { class: 'section-label', text: 'How this program rates' }),
        helpDot(explain(rating.hypertrophy), { label: 'What the percentages mean', title: 'How this program rates' })),
      ratingBadge(rating),
    ),
    // What the number is based on — measured, declared or assumed. WHAT, in
    // full: a rating computed from an assumption and one computed from ten
    // sessions are not the same claim and must not look alike.
    el('div', { class: 'field-help', text: rating.caption }),
    // Coverage in words, never folded into the score — "a good programme that
    // skips calves" should read as exactly that, and it is the most actionable
    // thing on the screen.
    // Wave 2 wording: the list stays on screen; why 4 is the line moved behind the ?.
    under.length
      ? el('div', { class: 'help-line' },
          el('span', { class: 'field-help', text: `Under 4 sets a week: ${under.join(', ')}.` }),
          helpDot('4 sets a week is the least that produces a measurable change.',
            { label: 'Why 4 sets' }))
      : el('div', { class: 'field-help', text:
          'Every muscle group gets at least the minimum effective dose.' }),
    // ⚠️ The two things these numbers do not know, on the screen where somebody
    // actually stops and reads them. D8: at the moment of use, never in a
    // manual. Both strings still come from the modules that own the constants
    // they are about, so neither can drift — see ratingCaveats(), which keeps
    // the fact on the screen and the reasoning one tap away.
    ...ratingCaveats(),
  );
}

/** Rate every preset once, so the list does not recompute per row. */
async function rateAllPresets(presets) {
  const [{ rateProgramme }, exMap] = await Promise.all([
    import('./optimal.js'), store.getExerciseMap(),
  ]);
  const byName = new Map([...exMap.values()].map((e) => [e.name, e]));
  const out = new Map();

  for (const p of presets) {
    const workouts = (p.workouts || []).map((w) => ({
      exercises: (w.exercises || []).map((i) => {
        const e = byName.get(i.name);
        return e ? { exerciseId: e.id, sets: Number(i.sets) || 3 } : null;
      }).filter(Boolean),
    }));
    if (!workouts.length) continue;
    out.set(p.id, rateProgramme(workouts, exMap, {
      daysPerWeek: p.daysPerWeek,
      minutesPerSession: p.minutes,
      // Bumstead's is an EIGHT-day cycle, not a week — it drifts across the
      // calendar on purpose, and counting it as a week would overstate every
      // number on his row by about a seventh.
      cycleDays: p.cycleDays || 0,
    }));
  }
  return out;
}

/* The first sentence of a preset's summary, for the Explore LIST (words W-6).
 * Display only — the preset text and its pinned hash are untouched, and the
 * whole summary is on the programme's own screen. */
function firstSentence(text) {
  const s = sentencesOf(text);
  let first = s.length ? s[0] : String(text || '');
  /* Word cap (2026-09-27): a first sentence over 15 words stops at its dash in
   * the list — what comes after is detail, and the programme's own screen still
   * has every word. */
  const count = first.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (count > 15 && first.includes(' — ')) first = first.slice(0, first.indexOf(' — ')).replace(/[,;:]$/, '') + '.';
  return first;
}

/* 🆕 2026-12-31: FILTER THE LIST by days a week, level and equipment. Options
 * come from the programs themselves, so a new one brings its own. Two lit in one
 * row mean either; rows add up. A program for "Any" level fits every level.
 * What is lit stays while the app is open, so a look at a program and back
 * lands on the same list. */
const exploreLit = { days: new Set(), level: new Set(), gear: new Set() };
const LEVELS = ['Beginner', 'Intermediate', 'Advanced'];
const GEAR = ['No equipment', 'Dumbbells', 'Full gym'];

function exploreFilter(presets, equipOf, rows) {
  const facts = presets.map((p) => ({ days: p.daysPerWeek, level: p.level, gear: equipOf(p) }));
  const has = (kind) => new Set(facts.map((f) => f[kind]).filter(Boolean));
  const [days, levels, gear] = [has('days'), has('level'), has('gear')];
  const options = [
    ...[...days].sort((a, b) => a - b).map((n) => ['days', n, plural(n, 'day')]),
    ...LEVELS.filter((l) => levels.has(l)).map((l) => ['level', l, l]),
    ...GEAR.filter((g) => gear.has(g)).map((g) => ['gear', g, g]),
  ];
  // The gear lit is what is THERE: a full gym has dumbbells, and anywhere will do
  // for a program that needs nothing.
  const enough = (g) => GEAR.includes(g) && [...exploreLit.gear].some((has) => GEAR.indexOf(has) >= GEAR.indexOf(g));
  const fits = (f) => Object.entries(exploreLit).every(([kind, lit]) => !lit.size || lit.has(f[kind])
    || (kind === 'level' && f.level === 'Any') || (kind === 'gear' && enough(f.gear)));
  const chips = options.map(([kind, value, text]) => ({
    kind, value,
    node: el('button', { type: 'button', class: 'chip', text, onClick: () => {
      const lit = exploreLit[kind];
      if (lit.has(value)) lit.delete(value); else lit.add(value);
      paint();
    } }),
  }));
  const none = el('div', { class: 'explore-none', role: 'status' }, emptyState('No program fits all of these', '',
    el('button', { type: 'button', class: 'btn small', text: 'Clear', onClick: () => {
      for (const lit of Object.values(exploreLit)) lit.clear();
      paint();
    } })));
  function paint() {
    for (const c of chips) c.node.setAttribute('aria-pressed', exploreLit[c.kind].has(c.value) ? 'true' : 'false');
    rows.forEach((r, i) => { r.hidden = !fits(facts[i]); });
    none.hidden = rows.some((r) => !r.hidden);
  }
  paint();
  const row = (kind, label) => el('div', { class: 'chips tight', role: 'group', 'aria-label': label },
    chips.filter((c) => c.kind === kind).map((c) => c.node));
  return {
    bar: el('div', { class: 'explore-filter' }, row('days', 'Days a week'), row('level', 'Level'), row('gear', 'Equipment')),
    none,
  };
}

export async function ExploreView() {
  const [presetMod, added] = await Promise.all([
    import('./preset-systems.js'), store.addedPresetIds(),
  ]);
  const { PRESET_SYSTEMS } = presetMod;
  /* 🆕 WHAT GEAR IT NEEDS (systems S-05c) — derived from each preset's own
   * exercises by preset-systems.js, never hand-typed here. Guarded: until that
   * helper exists the line simply goes without it. */
  const equipOf = typeof presetMod.presetEquipment === 'function'
    ? (p) => {
        try {
          const v = presetMod.presetEquipment(p);
          return typeof v === 'string' ? v || null : (v && typeof v.label === 'string' ? v.label : null);
        } catch (_) { return null; }
      }
    : () => null;
  const ratings = await rateAllPresets(PRESET_SYSTEMS);
  const rows = PRESET_SYSTEMS.map((p) =>
    el('button', { class: 'row row-rated', onClick: () => go('#/explore/' + p.id) },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title wrap' },
          p.name,
          added.has(p.id) ? el('span', { class: 'tag', text: 'Added' }) : null,
        ),
        // Whose it is, before anything else — but "follows X's method" and
        // "by X" are different claims and the list has to keep them apart.
        // ⚠️ Days and minutes used to be repeated here. They moved INTO the
        // badge on 2026-08-19, and repeating them in both places would be
        // noise taking width off the summary — which is the line that
        // actually tells you what the programme is.
        el('div', { class: 'row-sub wrap', text:
          [(p.author && p.author !== 'Fitness Tracker' ? p.author
            : p.basedOn ? `Follows ${p.basedOn.person}` : null),
           p.level, equipOf(p)].filter(Boolean).join(' · ') }),
        // The first sentence only (W-6); the whole summary is one tap in.
        el('div', { class: 'row-sub wrap', text: firstSentence(p.summary) }),
      ),
      ratingBadge(ratings.get(p.id)),
      chevron(),
    ));
  const filter = exploreFilter(PRESET_SYSTEMS, equipOf, rows);

  return screenShell({
    title: 'Ready-made programs',
    back: () => go('#/workouts'),
    scroll: [
      // ⚠️ ONE SENTENCE AT THE MOMENT OF THE WORD SWAP (UX review: "programme"
      // becomes "system" on the next tap, and the definition lived on a screen
      // the first-run path routes past). A stranger arrives here from "Pick a
      // programme"; the bridge is built where they are standing (D8).
      // ⚠️ THE WORD SWAP STAYS ON THE SCREEN. What went behind the ? is what
      // owning the copy lets you DO, which is a consequence of "copied" rather
      // than part of it.
      el('div', { class: 'help-line' },
        el('span', { class: 'field-help', text:
          'Adding one copies it into your programs.' }),
        helpDot('From then on it is yours: rename it, change the exercises, delete what you do '
          + 'not do.', { label: 'What happens when you add one' })),
      // ⚠️ WHAT THE NUMBERS MEAN, BEFORE THE NINE NUMBERS (UX review: "Explore
      // ranks nine programmes by a number it explains nine cards later"). The
      // caveats stay below; this is the line without which 55 % reads as a bad
      // mark, so both halves of it — what the percentage measures, and that
      // nothing real reaches 100 % — are WHAT and stay put.
      //
      // ⚠️ "Nothing real reaches 100 %" USED TO BE SAID TWICE, here in passing
      // and again in full under the list. It is said once now, here, where the
      // reader meets the first badge; the 42-sets arithmetic that was the rest
      // of that sentence is WHY and went behind this dot.
      /* 🔄 Words overhaul 2026-09-27 (W-6): 33 words became 7. What a badge
       * measures, that nothing real reaches 100 %, and the two assumptions
       * that sat under the list are all the ?, word for word. */
      el('div', { class: 'help-line' },
        // "Nothing real reaches 100 %" stays: without it 55 % reads as a bad mark.
        el('span', { class: 'field-help', text: 'Scores are % of the research maximum. Nothing real reaches 100 %.' }),
        helpDot('Each badge: how much of the growth and strength stimulus the research supports a '
          + 'program delivering, plus what it costs in days a week and minutes a session. '
          + '100 % would mean 42 hard sets per muscle every week. '
          + 'The percentages assume you train close to failure, and more days is not itself '
          + 'better for growth.',
          { label: 'What the scores mean', title: 'Scores' })),
      filter.bar,
      el('div', { class: 'list' }, rows),
      filter.none,
      // ⚠️ These two go under the list, not only in a tooltip. A `title` is
      // invisible on a phone, and this is where a stranger is comparing nine
      // strength percentages against each other — the exact moment the number's
      // blind spot matters most. Rule 9 splits each of them: the blind spot
      // itself on the screen, why it matters behind the ?.
      // (W-6, 2026-09-27: "N to choose from, with more to come." was cut, and
      // the failure/more-days assumptions moved into the ? above the list.)
      ...ratingCaveats(),
    ],
  });
}

/* ================================================================== *
 * One ready-made system, before you commit to it
 * ================================================================== */

/**
 * The red-ruled warning above a transcribed programme.
 *
 * 🛑 NOTHING HERE IS HIDDEN AND NOTHING HERE MAY BE. Every other block on these
 * screens gave its WHY to a "?"; this one did not, and the reason is that a
 * `warning` is not a caveat about a number — it is a statement about what the
 * programme IS. That it was transcribed from a published write-up rather than
 * handed to us, that Bumstead's rotation is an eight-day cycle and not a week,
 * that Israetel's is a cutting split, that the versions of Arnold's disagree:
 * a reader must not be able to mistake any of that for the author's own upload
 * WITHOUT TAPPING ANYTHING. Attribution behind a disclosure is not attribution.
 *
 * ⚠️ SO THE FIX HERE IS SHAPE, NOT DISCLOSURE — Rule 9's "re-shaping is as
 * often the fix as hiding". Up to seventy words arrived as one dense red
 * paragraph and left as a lead plus the things to know. The words are the
 * warning's own, unedited and in their own order; only the line breaks are new.
 *
 * ⚠️ THE LEAD IS TWO SENTENCES, NEVER ONE. All but one of these open with the
 * three words "Not official." and the claim only lands with the sentence after
 * it — and `tests/render.test.mjs` reads the first forty characters of the
 * warning as one string, which straddles that break.
 */
const DEFAULT_PRESET_WARNING = 'Not official. Transcribed from published write-ups of the free videos, '
  + 'not from the author or their paid program. Sets and reps are as reported — '
  + 'check the source before you trust a number.';

function warningBlock(text) {
  const parts = sentencesOf(text);
  if (parts.length <= 2) return el('div', { class: 'preset-warning' }, el('span', { text }));
  const lead = parts.slice(0, 2).join(' ');
  const rest = parts.slice(2);
  return el('div', { class: 'preset-warning' },
    el('div', { text: lead }),
    rest.length > 1
      // Three things in one paragraph are three things nobody counts — the same
      // reason the visibility sheet's sentence became `.vis-list`.
      ? el('ul', { class: 'vis-list' }, rest.map((s) => el('li', { text: s })))
      : el('div', { text: rest[0] }),
  );
}

export async function ExploreDetailView(id) {
  /* 🔄 `getSystems()` RATHER THAN `addedPresetIds()` SINCE 2026-09-27. The Set
   * answers "is it added" and nothing else; Remove needs the system's ID, and
   * "is it the one your Workouts tab is showing" needs the row. Both are on the
   * list this already had to read. */
  const [{ presetById, presetSetCount }, systems, workouts] = await Promise.all([
    import('./preset-systems.js'), store.getSystems(), store.getWorkouts(),
  ]);
  const preset = presetById(id);

  if (!preset) {
    return screenShell({
      title: 'Not found', back: () => go('#/explore'),
      scroll: emptyState('That program no longer exists', 'It may have been renamed or removed.'),
    });
  }

  const copies = systems.filter((s) => s.presetId === preset.id);
  const current = await store.currentSystem({ systems, workouts }).catch(() => null);

  /* 🚨 THE BUG TIM REPORTED ON 2026-09-27, AND IT WAS NEVER THE COPY.
   *
   * *"After I added it, it says there are no workouts in that system, even
   * though when I view it in the explore menu, it lists the workouts and all
   * their exercises and details."*
   *
   * The copy lands complete — six workouts, every exercise resolved, proved by
   * driving the real Add button. What he then looked at was the WORKOUTS TAB,
   * which renders the CURRENT programme, and adding deliberately does not make
   * a copy current (see the "Make this my current programme" button's own
   * comment). So he was reading a different, empty system and being told it had
   * no workouts — which reads as the copy having failed.
   *
   * 🛑 THE RULE IS NOT REVERSED. Copying a programme to look at it is still not
   * a statement that you are switching to it. What was missing is that nothing
   * SAID so at the moment it mattered, so the screen now says it and offers the
   * switch in one tap. */
  async function add() {
    try {
      const { skipped } = await store.addPresetSystem(preset);
      // 🔄 2026-09-24: no toast for a plain add — the panel's own "Added to
      // your systems" line is the receipt, and the toast only repeated it over
      // the text. A skipped exercise is news the panel does not say, so it stays.
      if (skipped) toast(`Added — ${skipped} exercise(s) skipped`);
      /* 🔄 IT NO LONGER NAVIGATES, and that is the other half of what he asked
       * for: *"it's very unclear when it's officially added."* The old version
       * toasted and called `go('#/system/<id>')` in the same breath, so the one
       * confirmation the feature had was destroyed by the screen change that
       * followed it. Staying put means the button itself is the receipt. */
      refreshRoute();
    } catch (err) {
      /* 🚨 A FAILED ADD USED TO BE SILENT AND COULD LEAVE HALF A PROGRAMME.
       * The system row is written first and the workouts follow one at a time
       * with no transaction, so a write refused partway — the zero-guard, a
       * rules denial, a full disk — left a real system holding some of its
       * days and told nobody, because the throw happened before the toast. */
      toast('That could not be added. ' + ((err && err.message) || ''));
      refreshRoute();
    }
  }

  function remove(copy) {
    const inside = workouts.filter((w) => w.systemId === copy.id).length;
    confirmSheet({
      title: `Remove ${copy.name}?`,
      message: inside
        ? `Deletes it and its ${plural(inside, 'workout')}. Recorded workouts stay in your history.`
        : 'It has no workouts in it.',
      confirmLabel: 'Remove',
      onConfirm: async () => {
        await store.deleteSystem(copy.id);
        toast('Removed from your programs');
        refreshRoute();
      },
    });
  }

  async function makeCurrent(copy) {
    await store.setCurrentSystem(copy.id);
    toast('Now your current program');
    refreshRoute();
  }

  /* What the foot of the screen says, in three states.
   *
   * ⚠️ TWO COPIES IS A FEATURE, NOT A MISTAKE — `addPresetSystem()` is
   * deliberately not idempotent and a data-layer test pins that deleting one
   * copy leaves the other alone. So "Remove from my systems" is only offered
   * when there is exactly ONE copy to mean; with two, the button would have to
   * pick one for you and there is no honest way to choose. */
  function foot() {
    if (!copies.length) {
      return [
        el('button', { class: 'btn primary block', text: 'Add to my programs', onClick: add }),
      ];
    }

    if (copies.length > 1) {
      return [
        el('div', { class: 'field-help', text:
          `Added — you have ${copies.length} separate copies of this in your programs.` }),
        el('button', { class: 'btn block', text: 'Open first copy',
          onClick: () => go('#/system/' + copies[0].id) }),
        el('button', { class: 'btn block', text: 'Add another copy', onClick: add }),
        el('div', { class: 'field-help', text:
          'Remove a copy from its own screen.' }),
      ];
    }

    /* 🔄 2026-09-24 review: THE PANEL STARTS THE FIRST WORKOUT. A stranger used
     * to need Add, "Open it", then a workout, then Start — and "Open it" landed
     * on a programme page with no Start at all. The loudest button is now the
     * one that begins training; switching programmes is second; everything
     * else (open, copy again, remove) moved down into the page, so the pinned
     * foot stops eating the screen. */
    const copy = copies[0];
    const isCurrent = Boolean(current && current.id === copy.id);
    const firstDay = workouts.find((w) => w.systemId === copy.id) || null;
    return [
      el('div', { class: 'added-note' }, icon('check', 16), 'Added to your programs'),
      firstDay
        ? el('button', { class: 'btn primary block', onClick: () => go('#/session/' + firstDay.id) },
            icon('play'), `Start ${firstDay.name}`)
        : null,
      isCurrent
        ? null
        : el('button', { class: 'btn block', text: 'Make it my current program',
            onClick: () => makeCurrent(copy) }),
    ];
  }

  /* The rest of what the Added panel used to pin, at the end of the page. */
  function addedTail() {
    if (copies.length !== 1) return null;
    const copy = copies[0];
    const isCurrent = Boolean(current && current.id === copy.id);
    return el('div', { class: 'added-more' },
      // 🚨 THE SENTENCE THAT WOULD HAVE SAVED THE 2026-09-27 BUG REPORT.
      el('div', { class: 'field-help', text: isCurrent
        ? 'It is your current program, so it is what your Workouts tab shows.'
        : `Your Workouts tab shows ${current ? current.name : 'your current program'}. `
          + 'This one will not appear there until you switch.' }),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', text: 'Open it', onClick: () => go('#/system/' + copy.id) }),
        el('button', { class: 'btn', text: 'Add another copy', onClick: add }),
      ),
      el('div', { class: 'field-help', text: 'Adding it again makes a second, separate copy.' }),
      el('div', { class: 'danger-zone' },
        el('button', { class: 'btn danger block', text: 'Remove from my programs',
          onClick: () => remove(copy) })),
    );
  }

  return screenShell({
    title: preset.name,
    back: () => go('#/explore'),
    scroll: [
      // NOT "sets a week". These workouts repeat — a 6-day PPL runs its three
      // workouts twice — so the total across the workouts is not a weekly
      // figure, and printing it as one would overstate or understate every
      // programme by a different factor.
      el('div', { class: 'field-help', text:
        `${preset.goal} · ${preset.daysPerWeek} days a week · ~${preset.minutes} min a `
        + `session · ${preset.level} · ${presetSetCount(preset)} sets across `
        + `${plural(preset.workouts.length, 'workout')}` }),

      // Who wrote it, always. A system from somewhere else must never look like
      // one the app wrote, and the link out is how someone checks it.
      el('div', { class: 'field-help' },
        'By ', el('b', { text: preset.author || 'Unknown' }),
        preset.sourceName ? ' · ' : '',
        preset.sourceUrl
          ? el('a', { class: 'text-link', href: preset.sourceUrl, target: '_blank', rel: 'noopener noreferrer',
                      text: preset.sourceName || 'Source' })
          : (preset.sourceName || null),
      ),

      // A system that FOLLOWS someone's published method is not a system BY
      // them, and the two must never render the same way. The byline above
      // stays truthful (it says who chose the exercises); this line is where
      // the credit goes.
      preset.basedOn
        ? el('div', { class: 'field-help' },
            'Follows ', el('b', { text: preset.basedOn.person }), '’s ',
            preset.basedOn.what || 'published method',
            '. The workouts below are not theirs.')
        : null,

      // Loud, not a footnote. Someone reading a programme attributed to a real
      // person has to know whether that person actually wrote what is on screen.
      // The default assumes a video transcription, which is true of exactly one
      // system here — anything else states its own case.
      preset.unofficial ? warningBlock(preset.warning || DEFAULT_PRESET_WARNING) : null,

      preset.notes
        ? el('div', { class: 'preset-notes' },
            // Paragraph breaks in the notes are real paragraphs, not one wall of text.
            ...preset.notes.split(/\n{2,}/).map((para) => el('p', { text: para })))
        : null,

      ...preset.workouts.flatMap((w) => [
        el('div', { class: 'section-label', text: w.name }),
        w.notes ? el('div', { class: 'field-help', text: w.notes }) : null,
        el('div', { class: 'list' }, w.exercises.map((e) =>
          el('div', { class: 'row static' },
            el('div', { class: 'row-main' },
              exerciseLabel({ exercise: byExerciseName(e.name), name: e.name,
                tag: 'div', className: 'row-title' }),
              e.notes ? el('div', { class: 'row-sub', text: e.notes }) : null,
            ),
            el('div', { class: 'row-meta mono', text: setsByReps(e) }),
          ))),
      ]),
      addedTail(),
    ],
    bottom: foot().filter(Boolean),
  });
}

/* ================================================================== *
 * One system: its workouts, and its name
 * ================================================================== */

/**
 * ⚠️ A SYSTEM HAS TWO SCREENS NOW, AND IT USED TO HAVE ONE.
 *
 * `#/system/<id>` opened the EDITOR: a name field and a notes box pinned above,
 * Save changes and Delete system pinned below, and the workouts somewhere under
 * the rating. Measured on a phone 2026-08-21 — 303px of an 852px screen was
 * permanently form, and **the first workout was 468px down a 445px pane**, so
 * the Push/Pull/Legs you opened the programme to reach was more than a full
 * screenful below the fold. A full-width *Delete system* sat in the thumb zone
 * the whole time.
 *
 * Tim chose the split on 2026-08-21: reading is the screen, editing is behind
 * the pencil. That is the pattern a calendar day already uses, so it is not a
 * new idea in this app — it is the one the Workouts tab had missed.
 *
 *   #/system/<id>        the programme: its workouts, then how it rates
 *   #/system/<id>/edit   the form: name, notes, Save, Delete
 *   #/system/new         the form, with nothing to read yet
 */
export async function SystemRouteView(param) {
  const [id, tail] = String(param || '').split('/');
  if (id === 'new' || tail === 'edit') return SystemEditorView(id);
  return SystemDetailView(id);
}

/**
 * The plan, as boxes — 2026-09-16, Tim: *"If the workout system does have this
 * daily planner then show it as boxes at the top of the workout system when you
 * click on it in the 'workouts' section."*
 *
 * Returns null when the system has no plan, which is the ordinary case and is
 * why every system that had no schedule yesterday looks exactly the same today.
 *
 * ⚠️ EVERY SLOT IS DRAWN, INCLUDING THE EMPTY ONES. A plan with Thursday missing
 * is not the same picture as a plan with six days in it: "Thu — Rest" is the
 * information, and a grid that silently skips its rest days makes a 6-day split
 * look like a 6-day WEEK. That is the whole of "rest days visibly empty rather
 * than missing".
 *
 * ⚠️ REST AND UNSET ARE DIFFERENT WORDS, on purpose. `Rest` is something the
 * user chose; `—` is a day nothing has been said about — including a day whose
 * workout was deleted out from under it (store.deleteWorkout empties the slot
 * rather than resting it). Printing "Rest" for both would be the app inventing a
 * rest day on somebody's behalf, which is Rule 6 in one word.
 *
 * ⚠️ A SLOT NAMING A WORKOUT THAT IS GONE READS AS UNSET RATHER THAN THROWING.
 * The store repairs the row on deletion, so this should not happen — but a
 * restored backup, a half-written row, or a plan written before that repair
 * existed can all still arrive here, and "a foreign key is only valid while the
 * rest of that set still exists" is a lesson this project has already paid for
 * once (dropOrphanGroups). Falling back is cheap; a blank screen is not.
 *
 * 🛑 NOTHING HERE ASKS WHAT DAY IT IS. The plan does not decide what the app
 * suggests next — Tim chose display-only — so there is no "today" ring, no "day
 * 3 of 4", and no verdict about whether the week was followed (Rule 6). The ?
 * says so, because a reader is entitled to assume the opposite.
 */
function planBoxes(schedule, workouts) {
  const plan = normalizeSchedule(schedule);
  if (!plan) return null;

  const nameById = new Map(workouts.map((w) => [w.id, w.name]));
  const heading = plan.kind === WEEK ? 'Weekly plan' : `${plan.slots.length}-day cycle`;

  return el('div', { class: 'plan' },
    el('div', { class: 'help-line' },
      el('div', { class: 'section-label', text: heading }),
      helpDot(
        'A note to yourself about how this program is meant to run. '
        + 'The app does not use it: Home and Record still offer whichever workout '
        + 'you have gone longest without doing, exactly as they did before, and '
        + 'nothing here checks whether you followed it.',
        { label: 'What does this plan do?', title: heading },
      ),
    ),
    el('div', { class: 'plan-grid' }, plan.slots.map((slot, i) => {
      const short = slotLabel(plan.kind, i);
      const long = slotLabel(plan.kind, i, true);
      const name = slot === REST ? null : nameById.get(slot) || null;
      const state = slot === REST ? 'Rest' : (name || '—');
      return el('div', {
        class: 'plan-day',
        /* ⚠️ `role="img"` WITH THE WHOLE BOX AS ONE PHRASE, which is exactly what
         * an inert `.cal-cell` in js/views-data.js already does — the same
         * problem, so not a second answer to it. The role makes the subtree
         * presentational, so the two spans need no aria-hidden of their own and
         * cannot drift out of step with the label.
         *
         * Read as two nodes, a grid says "Mon" and "Push" as unrelated things:
         * the adjacency IS the meaning and speech has no adjacency. And `—` is
         * not a word, so the empty day has to say so in words. */
        role: 'img',
        'aria-label': `${long}: ${slot === REST ? 'rest' : (name || 'nothing planned')}`,
      },
        el('span', { class: 'plan-dow', text: short }),
        el('span', {
          class: 'plan-slot' + (slot === REST ? ' is-rest' : (name ? '' : ' is-none')),
          text: state,
        }),
      );
    })),
    plan.kind === CYCLE
      ? el('div', { class: 'field-help', text: `Repeats every ${plural(plan.slots.length, 'day')}.` })
      : null,
  );
}

async function SystemDetailView(id) {
  const existing = await store.getSystem(id);
  if (!existing) {
    return screenShell({
      title: 'Not found', back: () => go('#/workouts'),
      scroll: emptyState('That program no longer exists', 'It may have been deleted.'),
    });
  }

  const workouts = await store.getWorkouts(id);
  const current = await store.currentSystem();
  const isCurrent = Boolean(current && current.id === id);

  return screenShell({
    title: existing.name,
    back: () => go('#/workouts'),
    // The pencil, not a "Settings" or a "…". It names the one thing it does.
    actions: [iconBtn('edit', 'Edit this program', () => go('#/system/' + id + '/edit'))],
    /* 🔄 THIS SCREEN IS THE WORKOUTS TAB FOR ONE PROGRAMME SINCE 2026-09-19, and
     * the two are drawn by the same `systemBody()` — see its header for why that
     * is not optional. What lives HERE and not there is this row: the tab always
     * shows the current programme, so only a programme reached some other way
     * can be asked to become one.
     *
     * ⚠️ IT IS IN `top`, NOT IN THE PANE, AND A TEST IS WHY. *"Show it as boxes
     * at the top of the workout system"* (2026-09-16) is pinned by an assertion
     * that the plan is the FIRST thing in `.pane-scroll`, and the first version
     * of this row put a button above it — quietly taking the position Tim asked
     * for. `top` is the pinned region above the pane, which is the same slot the
     * Workouts tab puts its switcher in, so both screens now carry "which
     * programme is this" in the same place and neither takes the plan's spot.
     *
     * 🛑 ADDING OR CREATING A SYSTEM DOES NOT MAKE IT CURRENT, and this button
     * is why it does not have to. Somebody browsing Explore and copying a
     * programme to look at it has not said they are switching to it, and
     * silently moving them off the plan they are running — changing what Record
     * offers, mid-week — is a change under them of exactly the kind this app
     * refuses everywhere else. The one exception is in `store.currentSystem()`:
     * with nothing chosen and nothing trained, the first programme with workouts
     * in it is derived rather than demanded.
     */
    top: isCurrent
      ? el('div', { class: 'field-help', text:
          'Your current program — Workouts and Record show it.' })
      : el('button', {
          class: 'btn block',
          onClick: async () => {
            await store.setCurrentSystem(id);
            toast('Now your current program');
            refreshRoute();
          },
        }, icon('check'), 'Make this current'),
    scroll: await systemBody(existing, workouts),
  });
}

async function SystemEditorView(id) {
  const isNew = id === 'new';
  const existing = isNew ? null : await store.getSystem(id);

  if (!isNew && !existing) {
    return screenShell({
      title: 'Not found', back: () => go('#/workouts'),
      scroll: emptyState('That program no longer exists', 'It may have been deleted.'),
    });
  }

  const workouts = isNew ? [] : await store.getWorkouts(id);
  const draft = existing ? { ...existing } : { id: null, name: '', notes: '' };

  const nameInput = el('input', {
    class: 'input', type: 'text', value: draft.name, maxlength: '60',
    placeholder: 'Push Pull Legs, Upper/Lower…',
    onInput: (e) => { draft.name = e.target.value; },
  });
  const notesInput = el('textarea', {
    class: 'input', rows: '2', maxlength: '300',
    placeholder: 'What is this program for? (optional)',
    onInput: (e) => { draft.notes = e.target.value; },
  });
  notesInput.value = draft.notes || '';

  /* ── The plan, and where it is edited ────────────────────────────────────
   * It goes on the FORM rather than on the screen the boxes are drawn on,
   * because that is the split Tim chose on 2026-08-21 and this is a second
   * chance to get it wrong the same way: `#/system/<id>` reads, the pencil
   * edits. A row of nine selects on the reading screen would rebuild exactly
   * the 468px-of-form problem the split was measured to fix.
   *
   * ⚠️ NOTHING PROMPTS FOR ONE. The kind starts at "No plan" and a system that
   * has never had one shows a single closed select — no nag, no empty week of
   * boxes waiting to be filled in, nothing on the reading screen at all. The
   * plan is optional and an optional thing that asks is not optional.
   *
   * ⚠️ A FRESH COPY, NOT THE ROW'S OWN. normalizeSchedule() allocates, so the
   * draft cannot write through into whatever the store handed back — the read
   * cache shares row objects between callers by design (§0.12) and an abandoned
   * edit that had already reached them would be a change nobody saved.
   */
  draft.schedule = normalizeSchedule(existing && existing.schedule);
  const planBody = el('div', { class: 'plan-edit' });
  /* ⚠️ TWO CONTAINERS, AND THE SECOND ONE IS WHY. Changing the KIND changes the
   * whole shape of this section, so it rebuilds everything; changing the LENGTH
   * changes only how many day rows there are. Rebuilding the section for a
   * length change would replace the +/− stepper the finger is on — the node
   * holding focus is destroyed, so a keyboard user gets exactly one press
   * before focus falls back to the body and a second press is impossible. The
   * rows live in their own box and only they are redrawn. */
  const planRows = el('div', { class: 'list' });

  function renderPlanEditor() {
    const plan = draft.schedule;
    const kindSelect = el('select', {
      class: 'input', 'aria-label': 'Kind of plan',
      onChange: (e) => {
        const v = e.target.value;
        draft.schedule = v ? newSchedule(v, v === CYCLE ? MIN_CYCLE_DAYS + 1 : undefined) : null;
        renderPlanEditor();
      },
    },
      el('option', { value: '', text: 'No plan' }),
      el('option', { value: WEEK, text: 'Days of the week' }),
      el('option', { value: CYCLE, text: 'Days of a cycle' }),
    );
    kindSelect.value = plan ? plan.kind : '';

    // Words overhaul (P3): one short line; what the plan does NOT do is the ?.
    const parts = [el('div', { class: 'field' },
      el('label', { text: 'Plan' }), kindSelect,
      el('div', { class: 'help-line' },
        el('span', { class: 'field-help', text: 'Optional · a week or a repeating cycle.' }),
        helpDot('Shown as boxes on this program. It doesn’t change what the app suggests next.',
          { label: 'What does the plan change?', title: 'Plan' })),
    )];

    if (plan && plan.kind === CYCLE) {
      // ⚠️ `.plan-len`, not the builder's `.builder-controls` — that one carries
      // `grid-area: ctl`, which means nothing outside the builder's own grid and
      // would be a dead declaration waiting to be read as load-bearing. The
      // LABEL's typography is shared, because it is the same kind of caption.
      parts.push(el('div', { class: 'plan-len' },
        el('span', { class: 'builder-control-label', text: 'Days in the cycle' }),
        miniStepper({
          value: plan.slots.length, min: MIN_CYCLE_DAYS, max: MAX_CYCLE_DAYS,
          // Singular: miniStepper builds "One more <label>" / "One fewer
          // <label>", and the buttons are what a screen reader actually lands on.
          label: 'day in the cycle',
          onChange: (v) => {
            // 🚨 `draft.schedule`, NOT the `plan` this closure was built with.
            // resizeSchedule() returns a NEW object, and this handler outlives
            // several of them — it is created once and pressed many times. Read
            // from the captured one and every press after the first resizes the
            // plan as it was when the section was drawn, so growing from three
            // days to five and back to four silently threw away everything typed
            // in between. Caught by driving the stepper twice; one press looked
            // perfect.
            draft.schedule = resizeSchedule(draft.schedule, slotCount(CYCLE, v));
            // ⚠️ Shortening throws the tail away and does not remember it. See
            // resizeSchedule() — a plan that quietly disagrees with its own
            // boxes is worse than one that lost a day you can retype.
            renderPlanRows();
          },
        }),
      ));
    }

    if (plan) {
      parts.push(!workouts.length
        ? el('div', { class: 'field-help', text:
            'No workouts yet, so every day is Rest.' })
        : null);
      parts.push(planRows);
    }

    setChildren(planBody, ...parts.filter(Boolean));
    renderPlanRows();
  }

  function renderPlanRows() {
    const plan = draft.schedule;
    if (!plan) { setChildren(planRows); return; }
    setChildren(planRows, ...plan.slots.map((slot, i) => {
      const sel = el('select', {
        class: 'input',
        'aria-label': slotLabel(plan.kind, i, true),
        onChange: (e) => { plan.slots[i] = e.target.value || null; },
      },
        // ⚠️ THREE CHOICES, NOT TWO. "Rest" and "Nothing planned" are separate
        // options for the same reason the boxes print two different words for
        // them: one is a decision, the other is the absence of one.
        el('option', { value: '', text: 'Nothing planned' }),
        el('option', { value: REST, text: 'Rest' }),
        ...workouts.map((w) => el('option', { value: w.id, text: w.name })),
      );
      // Set after building: a value matching no option is ignored by the DOM and
      // the select falls back to its first, which is the honest outcome for a
      // slot naming a workout that has since been deleted. The slot is corrected
      // to match, so saving cannot write the dangling id back.
      sel.value = slot || '';
      if (slot && sel.value !== slot) plan.slots[i] = null;
      return el('div', { class: 'plan-row' },
        el('span', { class: 'plan-row-day', text: slotLabel(plan.kind, i) }),
        sel,
      );
    }));
  }
  if (!isNew) renderPlanEditor();

  async function save() {
    if (!draft.name.trim()) { toast('Give your program a name first'); nameInput.focus(); return; }
    // A failed save used to reject unseen (sweep 2026-10-16): say so, stay put.
    let saved;
    try {
      saved = await store.saveSystem({ ...draft, name: draft.name.trim() });
    } catch (err) {
      toast(friendlyError(err, 'That program could not be saved.'), { error: true });
      return;
    }
    toast(isNew ? 'Program created' : 'Program saved');
    // Both cases now land on the system itself. Saving an EXISTING one used to
    // drop you back on the top-level list, which was the right escape from a
    // screen that was only a form; from an editor reached by a pencil it throws
    // away the place you were reading and makes you walk back in.
    go('#/system/' + (saved.id || id));
  }

  function remove() {
    confirmSheet({
      title: 'Delete this program?',
      message: workouts.length
        ? `Deletes it and its ${plural(workouts.length, 'workout')}. Recorded workouts stay in your history.`
        : 'It has no workouts in it.',
      onConfirm: async () => { await store.deleteSystem(draft.id); toast('Program deleted'); go('#/workouts'); },
    });
  }

  // 🆕 I-6: what the form held when it opened, to tell an edit from a look.
  const snapshot = () => JSON.stringify([draft.name, draft.notes || '', draft.schedule || null]);
  const opened = snapshot();

  // The form is the whole screen now, so it lives in the scroll rather than
  // being pinned above a list it no longer shares the screen with. Only Save is
  // pinned — Delete moves into a danger zone at the bottom of the scroll, where
  // you have to travel to reach it, rather than sitting under the thumb of
  // somebody who came here to rename something.
  const screen = screenShell({
    title: isNew ? 'New program' : 'Edit program',
    // backExact: the ask comes FIRST, then the same history back (Rule 8).
    backExact: true,
    back: () => confirmLeave(() => snapshot() !== opened,
      () => goBack(() => go(isNew ? '#/workouts' : '#/system/' + id))),
    scroll: [
      el('div', { class: 'field' }, el('label', { text: 'Program name' }), nameInput),
      el('div', { class: 'field' }, el('label', { text: 'Notes' }), notesInput),
      // Below the name and the notes, above the danger zone. A plan is a thing
      // about the programme rather than a thing that identifies it, and it must
      // not sit between somebody and the Delete they came here for.
      isNew ? null : planBody,
      isNew
        ? el('div', { class: 'field-help', text: 'Name it first, then you can add workouts to it.' })
        : el('div', { class: 'danger-zone' },
            el('button', { class: 'btn danger block', text: 'Delete program', onClick: remove }),
            el('div', { class: 'field-help', text: workouts.length
              ? `Deletes it and its ${plural(workouts.length, 'workout')}. Recorded ones stay.`
              : 'It has no workouts in it.' }),
          ),
    ],
    bottom: el('button', {
      class: 'btn primary block', text: isNew ? 'Create program' : 'Save changes', onClick: oneAtATime(save),
    }),
  });
  guardUnload(screen, () => snapshot() !== opened);
  return screen;
}

/* ==========================================================================
   "DISCARD CHANGES?" — overhaul 2026-09-27 (interaction I-6).
   Measured: change a name → Back → no prompt, the edit was lost, on both
   editors; the edge swipe presses the same back button, so it lost them too.
   Each editor snapshots its form on open; its back asks only when something
   differs. Unchanged → back leaves at once, exactly as before. Tab taps and
   the OS back are not intercepted (rare in an editor, which has no tab bar).
   🚨 `backExact: true` IS LOAD-BEARING: without it screenShell's arrow goes
   back through history and only calls `back` when there is none — so in a
   real browser the question was never asked (measured in WebKit; jsdom has no
   history position and hid it). The leave itself is still `goBack`.
   ========================================================================== */
function confirmLeave(isDirty, leave) {
  if (!isDirty()) { leave(); return; }
  confirmSheet({
    title: 'Discard changes?',
    message: 'Your changes here aren’t saved.',
    confirmLabel: 'Discard',
    onConfirm: leave,
  });
}

/** Closing the tab or reloading with unsaved edits asks the browser's own question. */
function guardUnload(screen, isDirty) {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  const onUnload = (e) => {
    // The editor was left: this listener has nothing to guard any more.
    if (!screen.isConnected) { window.removeEventListener('beforeunload', onUnload); return; }
    if (isDirty()) { e.preventDefault(); e.returnValue = ''; }
  };
  window.addEventListener('beforeunload', onUnload);
}

/* ================================================================== *
 * Workout builder
 * ================================================================== */

/**
 * ⚠️ A WORKOUT HAS TWO SCREENS NOW, for the same reason a system does, and the
 * cost here was higher. `#/workout/<id>` opened the BUILDER, so tapping "Push"
 * inside your programme handed you a name field, a benchmark toggle, an editable
 * exercise list and a *Delete workout* — and **no way to start it**. The only
 * routes into a session were Home's next-workout button and `#/start`, so the
 * obvious path (Workouts → my programme → the day I am about to do) was the one
 * path that could not begin it. Measured on a phone 2026-08-21: *Add exercise*
 * sat ~500px below the fold and the last exercise row was cut in half by the
 * pinned Save/Delete.
 *
 *   #/workout/<id>            what this workout is, and Start it
 *   #/workout/<id>/edit       the builder
 *   #/workout/new/<systemId>  the builder, empty — a new workout has to know
 *                             which system it joins and there is no sensible
 *                             way to ask afterwards
 */
export async function WorkoutRouteView(param) {
  const [id, tail] = String(param || '').split('/');
  if (id === 'new' || tail === 'edit') return WorkoutBuilderView(param);
  return WorkoutDetailView(id);
}

async function WorkoutDetailView(id) {
  const [exMap, workout] = await Promise.all([store.getExerciseMap(), store.getWorkout(id)]);

  if (!workout) {
    return screenShell({
      title: 'Not found', back: () => go('#/workouts'),
      scroll: emptyState('That workout no longer exists', 'It may have been deleted.'),
    });
  }

  const home = workout.systemId ? '#/system/' + workout.systemId : '#/workouts';

  // Read from the same block walk the builder and the runner use, so a superset
  // reads as a superset here rather than as three unrelated exercises.
  const blocks = blocksOf(workout.exercises);

  const exerciseRow = (item) => {
    const ex = exMap.get(item.exerciseId);
    return el('div', { class: 'row static' },
      el('div', { class: 'row-main' },
        exerciseLabel({ exercise: ex, name: ex ? ex.name : 'Unknown exercise',
          tag: 'div', className: 'row-title' }),
        el('div', { class: 'row-sub wrap', text:
          [ex ? ex.muscle : null, ex ? ex.equipment : null,
           // setTypeLabel() already carries the count, and it says "Straight
           // sets" for the ordinary case — which is every row on most workouts
           // and is not worth a line.
           isNested(item.setType) ? setTypeLabel(item) : null,
          ].filter(Boolean).join(' · ') }),
        // 🔄 2026-09-24: the note sits under ITS exercise, as on the Explore
        // page — it used to pile up with every other note at the foot.
        item.notes ? el('div', { class: 'row-sub wrap', text: item.notes }) : null,
      ),
      el('div', { class: 'row-meta', text: setsByReps(item) }),
    );
  };

  return screenShell({
    title: workout.name,
    sub: `${plural(workout.exercises.length, 'exercise')} · ${plural(totalSets(workout), 'set')}`,
    back: () => go(home),
    actions: [iconBtn('edit', 'Edit this workout', () => go('#/workout/' + id + '/edit'))],
    scroll: [
      workout.isBenchmark
        ? el('div', { class: 'field-help', text:
            'Benchmark workout · saves each exercise’s best set as a benchmark.' })
        : null,
      // ⚠️ blocksOf() yields `{ item, index }` WRAPPERS, not the exercises —
      // the builder needs the index to write back through. Mapping the wrapper
      // straight into a row renders "Unknown exercise · undefined sets" for
      // every line, which is what the first version of this screen did.
      ...blocks.map((b) => (b.items.length > 1
        // A joined block keeps its bracket and its name, the same way the
        // builder and the runner draw it.
        ? el('div', { class: 'builder-group' },
            el('div', { class: 'builder-group-head' },
              el('div', { class: 'builder-group-label', text: groupLabel(b.items.length) })),
            el('div', { class: 'list' }, b.items.map((w) => exerciseRow(w.item))))
        : el('div', { class: 'list' }, b.items.map((w) => exerciseRow(w.item))))),
    ],
    // The reason this screen exists. A workout you are looking at is nearly
    // always one you are about to do.
    bottom: el('button', {
      class: 'btn primary block lg', onClick: () => go('#/session/' + id),
    }, icon('play'), 'Start workout'),
  });
}

export async function WorkoutBuilderView(param) {
  const [id, newSystemId] = String(param || '').split('/');
  const isNew = id === 'new';
  const exMap = await store.getExerciseMap();
  const existing = isNew ? null : await store.getWorkout(id);

  if (!isNew && !existing) {
    return screenShell({
      title: 'Not found', back: () => go('#/workouts'),
      scroll: emptyState('That workout no longer exists', 'It may have been deleted.'),
    });
  }

  const draft = existing
    ? { ...existing, exercises: existing.exercises.map((e) => ({ ...e })) }
    : { id: null, name: '', exercises: [], systemId: newSystemId || null };

  // Where "back" and "save" return to. A workout is always inside a system, so
  // leaving one should land on that system rather than on the top-level list.
  const home = draft.systemId ? '#/system/' + draft.systemId : '#/workouts';

  const nameInput = el('input', {
    class: 'input', type: 'text', value: draft.name, maxlength: '60',
    placeholder: 'Push, Legs, Upper Body…',
    onInput: (e) => { draft.name = e.target.value; },
  });

  // A benchmark workout turns every exercise it records into a benchmark for
  // that day. Off by default: a benchmark is meant to be a deliberate test, and
  // making every workout one would empty the word of meaning.
  // Words overhaul (W-25): one string for both states — the chip already says
  // which one is on.
  const benchToggle = el('button', {
    class: 'chip', 'aria-pressed': String(Boolean(draft.isBenchmark)),
    text: draft.isBenchmark ? 'Benchmark workout' : 'Normal workout',
    onClick: () => {
      draft.isBenchmark = !draft.isBenchmark;
      benchToggle.setAttribute('aria-pressed', String(draft.isBenchmark));
      benchToggle.textContent = draft.isBenchmark ? 'Benchmark workout' : 'Normal workout';
    },
  });
  const benchHelp = el('div', { class: 'field-help', text: 'Saves each exercise’s best set as a benchmark.' });

  const listWrap = el('div', { class: 'list' });
  const countLabel = el('div', { class: 'section-label' });

  // ⚠️ THE ONE OPINION THIS SCREEN HOLDS, and Design Rule 6 is the reason it is
  // allowed to. ACSM's 2026 position stand grades exercise ORDER at 88 %
  // quality of evidence — the highest of anything in it, and better than the
  // dose-response models the whole rating is built on. The app already knows
  // the order and has never said anything about it (docs/research.md §6.16.1).
  //
  // It is a NOTE and nothing more: it never blocks a save, never reorders
  // anything, never moves a score, and its last sentence says outright that
  // leaving the order alone is a legitimate answer. The sentence is built in
  // js/optimal.js so it cannot drift from the rule that decides when to show it.
  const orderNote = el('div', { class: 'field-help' });

  function renderOrderNote() {
    const note = exerciseOrderNote(draft.exercises, exMap);
    orderNote.textContent = note ? note.text : '';
    orderNote.hidden = !note;
    renderLint();
  }

  // 🆕 2026-09-24: the workout checker, right under the order note. It says
  // something only when it finds something, and never blocks a save.
  const lintNotes = el('div', { class: 'lint-notes' });
  function renderLint() {
    const block = lintBlock(lintWorkout(draft, exMap));
    setChildren(lintNotes, ...(block ? [...block.childNodes] : []));
    lintNotes.hidden = !block;
  }

  function renderList() {
    countLabel.textContent = draft.exercises.length
      ? `Exercises · ${plural(totalSets(draft), 'set')} total`
      : 'Exercises';

    renderOrderNote();
    listWrap.replaceChildren();

    if (!draft.exercises.length) {
      listWrap.append(emptyState('No exercises yet',
        'Add exercises below. They run in this order.'));
      return;
    }

    // Blocks, so a superset can be bracketed as one thing. The bracket is a
    // hairline down the left and a label — never a bordered card (Rule 2).
    //
    // ⚠️ blocksOf() returns COPIES (normalizeGroups maps over the list), so the
    // `item` inside a block is not the object in `draft.exercises`. Every
    // handler below has to reach back through the index or it writes into a
    // throwaway and the control silently does nothing — which is exactly what
    // the set-type chip, the sets stepper and the notes box all did until a
    // browser click showed it. Blocks are for LAYOUT; the draft is the truth.
    const blocks = blocksOf(draft.exercises);

    for (const block of blocks) {
      const grouped = block.group != null;
      const wrap = el('div', { class: grouped ? 'builder-group' : 'builder-plain' });
      // Link controls that belong OUTSIDE this block's bracket — see below.
      const trailing = [];

      if (grouped) {
        wrap.append(el('div', { class: 'builder-group-head' },
          el('span', { class: 'builder-group-label', text: groupLabel(block.items.length) }),
          el('span', { class: 'builder-group-hint', text: 'done back to back · rest after the last one' }),
        ));
      }

      block.items.forEach(({ index: i }) => {
        const item = draft.exercises[i];   // the REAL one — see the note above
        const ex = exMap.get(item.exerciseId);
        const name = ex ? ex.name : 'Unknown exercise';
        const nested = isNested(item.setType);

        wrap.append(el('div', { class: 'builder-item' },
          el('div', { class: 'builder-main' },
            el('div', { class: 'row-title', text: name }),
            el('div', { class: 'row-sub', text: ex ? `${ex.muscle} · ${ex.equipment}` : 'Missing from library' }),
          ),
          el('div', { class: 'move-btns' },
            el('button', { type: 'button', 'aria-label': 'Move up', disabled: i === 0, onClick: () => move(i, -1) }, icon('up')),
            el('button', { type: 'button', 'aria-label': 'Move down', disabled: i === draft.exercises.length - 1, onClick: () => move(i, 1) }, icon('down')),
          ),
          iconBtn('trash', `Remove ${name}`, () => {
            draft.exercises.splice(i, 1);
            draft.exercises = normalizeGroups(draft.exercises);
            renderList();
          }),

          el('div', { class: 'builder-controls' },
            el('span', { class: 'builder-control-label', text: 'Sets' }),
            miniStepper({
              value: item.sets, min: 1, max: 20,
              label: 'planned sets',
              onChange: (v) => {
                item.sets = v;
                countLabel.textContent = `Exercises · ${plural(totalSets(draft), 'set')} total`;
                renderLint();
              },
            }),
            ex && ex.loadType ? loadBadge(ex.loadType) : null,

            // This was a one-tap cycle while there were two states. At THREE
            // types plus a count it stopped being a shortcut — you would have
            // tapped up to seven times to get back where you started — so it
            // opens a sheet where every option is visible at once.
            el('button', {
              type: 'button',
              class: 'chip set-type' + (nested ? ' is-on' : ''),
              'aria-pressed': String(nested),
              text: setTypeLabel(item),
              onClick: () => openSetTypeSheet(item, renderList),
            }),

            /* The weight prescription, and it is absent rather than disabled on
             * an exercise it cannot mean anything for — a percentage of a max
             * needs a weight field to put the answer in. `targetsApply()` owns
             * that test so this screen and the runner cannot disagree about it. */
            ex && targetsApply(ex) ? el('button', {
              type: 'button',
              class: 'chip set-target' + (item.targets ? ' is-on' : ''),
              'aria-pressed': String(Boolean(item.targets)),
              text: summariseTargets(item.targets) || '% of max',
              onClick: () => openTargetSheet(item, ex, renderList),
            }) : null,

            // 🆕 2026-09-24: how many reps, stored `{lo, hi}` per set (§0.22).
            el('button', {
              type: 'button',
              class: 'chip set-reps' + (item.reps ? ' is-on' : ''),
              'aria-pressed': String(Boolean(item.reps)),
              text: summariseReps(item.reps) || 'Reps',
              onClick: () => openRepsSheet(item, ex, renderList),
            }),
          ),

          el('textarea', {
            class: 'builder-note',
            rows: '1',
            maxlength: '200',
            placeholder: 'Notes — cues, seat height, rest, anything',
            value: item.notes || '',
            onInput: (e) => { item.notes = e.target.value; },
          }),
        ));

        // The link control belongs in the GAP, because that is what a superset
        // is — an instruction about the space between two exercises, not a
        // property of either one. Rendering it on a row would force the reader
        // to work out which of its neighbours it meant.
        if (i < draft.exercises.length - 1) {
          const linked = isLinked(draft.exercises, i);
          const gap = el('div', { class: 'link-gap' + (linked ? ' is-linked' : '') },
            el('button', {
              type: 'button',
              class: 'link-btn',
              'aria-pressed': String(linked),
              onClick: () => {
                draft.exercises = toggleLink(draft.exercises, i);
                renderList();
              },
            }, icon(linked ? 'link' : 'link-off', 15),
              linked ? 'No rest — tap to separate' : 'Superset with next'),
          );
          // The gap after a block's LAST member is the boundary out of the
          // block, so it goes outside the bracket. Inside, the accent rule ran
          // past it and "Superset with next" read as part of the superset it
          // was offering to join, which is the opposite of what it does.
          if (linked) wrap.append(gap); else trailing.push(gap);
        }
      });

      listWrap.append(wrap, ...trailing);
    }
  }

  function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= draft.exercises.length) return;
    [draft.exercises[i], draft.exercises[j]] = [draft.exercises[j], draft.exercises[i]];
    // Moving an exercise out of a superset has to dissolve it if that leaves
    // one member behind — a one-exercise superset is not a thing.
    draft.exercises = normalizeGroups(draft.exercises);
    renderList();
  }

  renderList();

  async function save() {
    if (!draft.name.trim()) { toast('Give your workout a name first'); nameInput.focus(); return; }
    if (!draft.exercises.length) { toast('Add at least one exercise'); return; }
    // A failed save used to reject unseen (sweep 2026-10-16): say so, stay put.
    let saved;
    try {
      saved = await store.saveWorkout({ ...draft, name: draft.name.trim() });
    } catch (err) {
      toast(friendlyError(err, 'That workout could not be saved.'), { error: true });
      return;
    }
    toast(isNew ? 'Workout created' : 'Workout saved');
    // Editing returns to the workout you were reading; creating returns to the
    // system, which is where the "New workout" button is and therefore where
    // somebody building a programme is most likely going next.
    go(isNew ? home : '#/workout/' + (saved && saved.id ? saved.id : id));
  }

  function remove() {
    confirmSheet({
      title: 'Delete this workout?',
      message: 'Recorded workouts stay in your history.',
      onConfirm: async () => { await store.deleteWorkout(draft.id); toast('Workout deleted'); go(home); },
    });
  }

  // 🆕 I-6: the form as it opened (see confirmLeave).
  const snapshot = () => JSON.stringify([draft.name, Boolean(draft.isBenchmark), draft.exercises]);
  const opened = snapshot();

  // ⚠️ THE NAME FIELD CAME OUT OF `top`. Pinned, it cost 86px of every phone
  // screen for a field you touch once in the life of a workout, and it pushed
  // "Add exercise" — the thing this screen is FOR — about 500px below the fold.
  // In the scroll it costs that space once, at the top, where you are anyway.
  //
  // Delete came out of `bottom` for the harder reason: pinned, it is a
  // destructive control permanently under the thumb of somebody who is
  // rearranging exercises. It now sits past the end of the list, which is a
  // journey rather than a slip.
  const screen = screenShell({
    title: isNew ? 'New workout' : 'Edit workout',
    backExact: true,
    back: () => confirmLeave(() => snapshot() !== opened,
      () => goBack(() => go(isNew ? home : '#/workout/' + id))),
    scroll: [
      el('div', { class: 'field' }, el('label', { text: 'Workout name' }), nameInput),
      el('div', { class: 'field' },
        el('label', { text: 'Kind' }),
        el('div', { class: 'chips' }, benchToggle),
        benchHelp,
      ),
      countLabel,
      listWrap,
      orderNote,
      lintNotes,
      el('button', {
        class: 'btn block',
        onClick: () => openExercisePicker({
          exMap,
          onPick: (ex) => {
            if (draft.exercises.some((e) => e.exerciseId === ex.id)) { toast('Already in this workout'); return false; }
            draft.exercises.push({ exerciseId: ex.id, sets: DEFAULT_SETS, notes: '' });
            renderList();
            return true;
          },
        }),
      }, icon('plus'), 'Add exercise'),
      isNew ? null : el('div', { class: 'danger-zone' },
        el('button', { class: 'btn danger block', text: 'Delete workout', onClick: remove }),
        el('div', { class: 'field-help', text: 'Recorded workouts stay in your history.' }),
      ),
    ],
    bottom: el('button', {
      class: 'btn primary block', text: isNew ? 'Create workout' : 'Save changes', onClick: oneAtATime(save),
    }),
  });
  guardUnload(screen, () => snapshot() !== opened);
  return screen;
}

/* ================================================================== *
 * Swap sheet — a few alternatives first, the whole library one tap down
 *
 * Tim, 2026-08-30: "when the user clicks on 'swap' it will show them a few
 * alternative exercises that will achieve the same or similar result…
 * Underneath this list of alternative exercises, put a button that brings them
 * to the full list of exercises we currently have displayed under swap."
 *
 * ⚠️ THE FULL LIST IS NOT REPLACED, IT IS DEMOTED. Swapping is done mid-set,
 * one-handed, usually because a machine is taken — and the old sheet answered
 * that with a search box over 275 exercises and sixteen filter chips. Five rows
 * answer it in one tap. But a shortlist that cannot be escaped is worse than no
 * shortlist: the button underneath goes to exactly the sheet that was there
 * before, unchanged.
 *
 * ⚠️ AND IT SAYS WHICH KIND OF LIST IT IS. `alternativesFor` returns
 * `reason: 'family'` when these are the same movement and `'muscle'` when the
 * exercise has no family and these merely train the same thing. Those are
 * different promises; showing both under one heading would make the weaker one
 * borrow the stronger one's credibility, which is Design Rule 5's general form.
 * ================================================================== */
export async function openSwapPicker({ exMap, current, inSession = [], onPick }) {
  const all = exMap ? [...exMap.values()] : await store.getExercises();
  const { reason, familyLabel, items } = alternativesFor(current, all, { inSession });

  const pick = (ex) => { close(); onPick(ex); };

  const rows = items.map(({ exercise: ex, inSession: dup }) => el('button', {
    class: 'row',
    onClick: () => pick(ex),
  },
    el('div', { class: 'row-main' },
      exerciseLabel({ exercise: ex, tag: 'div', className: 'row-title', inControl: true }),
      el('div', { class: 'row-sub' },
        `${ex.muscle} · ${ex.equipment}${ex.isCustom ? ' · custom' : ''}`
        // ⚠️ MARKED, NEVER HIDDEN. Swapping to something already in today's
        // session is a real move — swap away when the machine is taken, swap
        // back when it frees up, which is the case the runner's split path
        // exists for. Filtering it out would silently remove the right answer.
        + (dup ? ' · already in this workout' : '')),
    ),
    ex.loadType ? loadBadge(ex.loadType) : null,
    chevron(),
  ));

  /* ⚠️ THE LEAD ONLY PROMISES WHAT THE LIST ACTUALLY DELIVERS. It read "Same
   * movement, different equipment" unconditionally until a screenshot caught a
   * deadlift offering four barbell deadlifts under it — every one a correct
   * alternative, and the sentence above them false. Some families are
   * single-equipment by nature (the deadlifts, the Olympic lifts), and a
   * caption that overclaims on those teaches the reader to stop believing the
   * ones where it is true. Design Rule 5's general form. */
  const spreadsEquipment = items.some((i) => i.exercise.equipment !== current.equipment);
  const body = [
    el('div', { class: 'field-help swap-lead', text: reason === 'family'
      ? (spreadsEquipment ? 'Same movement, different equipment' : 'Other ways to do this movement')
        + (familyLabel ? ` — ${familyLabel.toLowerCase()}.` : '.')
      : `Nothing in the library does the same movement, so these are other ${current.muscle} exercises.` }),
    rows.length ? el('div', { class: 'search-results' }, ...rows) : null,
    // Underneath the alternatives, exactly as asked. `.block` so it reads as
    // the way onward rather than as a sixth alternative.
    el('button', {
      class: 'btn block swap-all', onClick: () => {
        close();
        openExercisePicker({ exMap, title: 'Swap this exercise', closeOnPick: true, onPick });
      },
    }, `Show all ${all.length} exercises`),
  ];

  const { close } = openSheet({
    title: current ? `Swap ${current.name}` : 'Swap this exercise',
    body,
  });
}

/* ================================================================== *
 * Exercise picker sheet
 * ================================================================== */

/**
 * @param closeOnPick  ⚠️ Adding exercises to a workout is a REPEATED action, so
 *   the sheet stays open and ticks each row as it goes. Swapping one is a SINGLE
 *   action — you are mid-set, you wanted a different machine, and leaving the
 *   sheet over the screen would mean the next thing you do is dismiss it.
 */
export async function openExercisePicker({ exMap, onPick, title = 'Add exercise', closeOnPick = false }) {
  const all = exMap ? [...exMap.values()] : await store.getExercises();
  let filterMuscle = null;
  let query = '';

  const results = el('div', { class: 'search-results' });

  const search = el('input', {
    class: 'input', type: 'search', placeholder: `Search ${all.length} exercises…`,
    autocomplete: 'off',
    onInput: (e) => { query = e.target.value.trim().toLowerCase(); render(); },
  });

  // ⚠️ ONE SCROLLING ROW, not four wrapped ones. Sixteen muscle groups wrapped
  // to 142px of a phone screen — between the search box and the results, which
  // are the only two things anybody opens this sheet for. With the keyboard up
  // that left THREE of 272 exercises visible, measured 2026-08-21. A row you
  // swipe costs 36px and puts the first five groups on screen, which is where
  // the common ones already are.
  const chipRow = el('div', { class: 'chips chips-scroll' },
    el('button', { class: 'chip', 'aria-pressed': 'true', text: 'All', onClick: (e) => setMuscle(null, e.target) }),
    MUSCLE_GROUPS.map((m) =>
      el('button', { class: 'chip', 'aria-pressed': 'false', text: m, onClick: (e) => setMuscle(m, e.target) })),
  );

  function setMuscle(m, btn) {
    filterMuscle = m;
    chipRow.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
    btn.setAttribute('aria-pressed', 'true');
    render();
  }

  function render() {
    let list = all;
    if (filterMuscle) list = list.filter((e) => e.muscle === filterMuscle);
    // Every word, any order, everyday spellings, word-start matches first.
    if (query) list = searchExercises(list, query);
    list = list.slice(0, 150);

    results.replaceChildren();

    if (!list.length) {
      results.append(emptyState('No exercise matches that',
        query ? `Nothing found for “${query}”. You can create it as a custom exercise instead.` : 'Try a different filter.'));
      return;
    }

    list.forEach((ex) => {
      const btn = el('button', { class: 'row', onClick: () => {
        const ok = onPick(ex);
        if (ok === false) return;
        if (closeOnPick) { close(); return; }
        btn.style.borderColor = 'var(--good)';
        btn.querySelector('.row-chev').replaceChildren(icon('check'));
      } },
        el('div', { class: 'row-main' },
          exerciseLabel({ exercise: ex, tag: 'div', className: 'row-title', inControl: true }),
          /* ⚠️ THE MATCH IS NAMED HERE TOO — Rule 5, and the reason is that this
           * row is where somebody meets a custom exercise made months ago. The
           * creator sheet said what a match does once, to the person making it;
           * this says it every time, to whoever is picking it. */
          el('div', { class: 'row-sub' },
            `${ex.muscle} · ${ex.equipment}${ex.isCustom ? ' · custom' : ''}`
            + (ex.isCustom && standInFor(ex) ? ` · rated as ${standInFor(ex).name}` : ''),
          ),
        ),
        ex.loadType ? loadBadge(ex.loadType) : null,
        chevron(),
      );
      results.append(btn);
    });
  }

  render();

  const { close } = openSheet({
    title,
    body: [search, chipRow, results],
    footer: el('div', { class: 'btn-row' },
      // The new exercise joins the map the calling screen holds, so its row is
      // not "Unknown exercise" and its own fields are used (sweep 2026-10-16).
      el('button', { class: 'btn ghost', text: 'Create custom', onClick: () => {
        close();
        openCustomExerciseSheet((ex) => {
          if (exMap && typeof exMap.set === 'function' && ex && ex.id) exMap.set(ex.id, ex);
          return onPick(ex);
        });
      } }),
      el('button', { class: 'btn primary', text: 'Done', onClick: () => close() }),
    ),
  });

  setTimeout(() => search.focus(), 120);
}

/* ================================================================== *
 * Custom exercise creator
 * ================================================================== */

/* The library exercises somebody may point a custom one at, grouped by muscle.
 *
 * ⚠️ TWO FILTERS, AND THE SECOND ONE IS THE INTERESTING ONE. `canStandIn()`
 * removes what a custom exercise's logged number cannot mean — bodyweight and
 * assisted work, whose ratios convert a resistance derived from a weigh-in.
 * `contributionsFor()` removes what has no ratio at all: Machine Dip, Wrist
 * Roller, the exercises the library deliberately refuses to convert. Offering
 * one of those would let somebody make a match, be told nothing was wrong, and
 * still get no rating — a dead end the app knew about before they picked it.
 *
 * Built once, lazily, so opening any other sheet does not pay for it. Grouped
 * with <optgroup> rather than a flat 250-row list, and by MUSCLE_GROUPS order so
 * it reads in the same order as the dropdown three rows above it. */
let standInOptionCache = null;
function standInOptions() {
  if (standInOptionCache) return standInOptionCache;
  const byMuscle = new Map();
  for (const e of BUILT_IN_EXERCISES) {
    if (!canStandIn(e) || !contributionsFor(e).length) continue;
    if (!byMuscle.has(e.muscle)) byMuscle.set(e.muscle, []);
    byMuscle.get(e.muscle).push(e);
  }
  const order = [...MUSCLE_GROUPS.filter((m) => byMuscle.has(m)),
    ...[...byMuscle.keys()].filter((m) => !MUSCLE_GROUPS.includes(m))];
  standInOptionCache = order.map((m) => el('optgroup', { label: m },
    byMuscle.get(m).map((e) => el('option', { value: e.id, text: e.name }))));
  return standInOptionCache;
}

export function openCustomExerciseSheet(onPick) {
  const name = el('input', { class: 'input', type: 'text', placeholder: 'Exercise name', maxlength: '60' });
  const muscle = el('select', { class: 'input' }, MUSCLE_GROUPS.map((m) => el('option', { value: m, text: m })));
  const equip = el('select', { class: 'input' }, EQUIPMENT.map((m) => el('option', { value: m, text: m })));
  /* ⚠️ "None" IS THE FIRST OPTION AND THE DEFAULT, because leaving it alone has
   * to be the thing that happens when somebody does not read the field. The
   * whole 2026-08-31 decision rests on a custom exercise rating nothing unless
   * a person deliberately said what it was. */
  const standIn = el('select', { class: 'input' },
    el('option', { value: '', text: 'None' }),
    standInOptions());
  // The cached <option> nodes keep their selected state between sheets, so the
  // last sheet's pick would carry over; "None" is the default every time.
  standIn.value = '';

  const chosen = new Set(['weight', 'reps']);
  let loadType = 'total';

  const help = el('div', { class: 'field-help', text: LOAD_HELP[loadType] });

  const loadField = el('div', { class: 'field' },
    el('label', { text: 'Weight counted as' }),
    el('div', { class: 'chips' },
      ['total', 'per_side'].map((lt) =>
        el('button', {
          class: 'chip', 'aria-pressed': String(lt === loadType),
          text: lt === 'total' ? 'Total load' : 'Per side',
          onClick: (e) => {
            loadType = lt;
            e.target.parentElement.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
            e.target.setAttribute('aria-pressed', 'true');
            help.textContent = LOAD_HELP[loadType];
          },
        })),
    ),
    help,
  );

  function syncLoadVisibility() {
    loadField.style.display = chosen.has('weight') ? '' : 'none';
  }

  const fieldChips = el('div', { class: 'chips' },
    ['weight', 'reps', 'time', 'distance'].map((f) =>
      el('button', {
        class: 'chip',
        'aria-pressed': String(chosen.has(f)),
        text: f[0].toUpperCase() + f.slice(1),
        onClick: (e) => {
          if (chosen.has(f)) chosen.delete(f); else chosen.add(f);
          e.target.setAttribute('aria-pressed', String(chosen.has(f)));
          syncLoadVisibility();
        },
      })),
  );

  syncLoadVisibility();

  const { close } = openSheet({
    title: 'Create custom exercise',
    body: [
      el('div', { class: 'field' }, el('label', { text: 'Name' }), name),
      el('div', { class: 'field' }, el('label', { text: 'Muscle group' }), muscle),
      el('div', { class: 'field' }, el('label', { text: 'Equipment' }), equip),
      /* ⚠️ SAID BEFORE IT IS CREATED, not discovered afterwards on the muscle
       * map. Until 2026-08-31 a custom exercise DID set a strength level, off a
       * ratio guessed from the equipment dropdown above — one 60 lb × 10 set on
       * a made-up "Dip Machine" rated a beginner's triceps Advanced. It no
       * longer does, and this is the sentence that stops the absence reading as
       * a bug when somebody later wonders why their custom lift moved nothing.
       * js/muscle-evidence.js's CUSTOM_RATIO header has the whole argument.
       *
       * ⚠️ REWORDED 2026-09-05, because "they do not set a strength level" is no
       * longer true without a condition on it. The condition is the field below,
       * and the ORDER matters: this paragraph says what a custom exercise does,
       * and the control that changes it sits directly underneath. Reversing them
       * would make the field look like a required step. */
      el('div', { class: 'field-help', text:
        'Logged, charted and counted in volume. Pick a match below to rate strength.' }),
      el('div', { class: 'field' },
        el('label', { text: 'Closest library exercise' }),
        standIn,
        el('div', { class: 'field-help', text:
          'Optional. Your sets rate through it, marked as a match.' }),
      ),
      el('div', { class: 'field' },
        el('label', { text: 'What to track' }),
        fieldChips,
        el('div', { class: 'field-help', text: 'These become the steppers you see during a workout.' }),
      ),
      loadField,
    ],
    footer: el('button', {
      class: 'btn primary block',
      text: 'Create exercise',
      onClick: oneAtATime(async () => {
        if (!name.value.trim()) { toast('Give the exercise a name'); name.focus(); return; }
        if (!chosen.size) { toast('Pick at least one thing to track'); return; }
        const ex = makeCustomExercise({
          name: name.value,
          muscle: muscle.value,
          equipment: equip.value,
          fields: ['weight', 'reps', 'time', 'distance'].filter((f) => chosen.has(f)),
          loadType,
          // Empty string when "None" is selected; makeCustomExercise() resolves
          // it and stores null unless it names an eligible library row.
          standInId: standIn.value || null,
        });
        try { await store.addCustomExercise(ex); } catch (err) {
          toast(friendlyError(err, 'That exercise could not be saved.'), { error: true });
          return;
        }
        close();
        toast(`“${ex.name}” created`);
        if (onPick) onPick(ex);
      }),
    }),
  });

  setTimeout(() => name.focus(), 120);
}
