// Set types — supersets, tri-sets and drop sets.
//
// docs/vision.md §1.5. Tim, 2026-08-17. Until now a workout was a flat list of
// exercises and a set was a flat list of numbers, so several of the programmes
// in preset-systems.js shipped with their structure removed — Dr. Mike's
// Floating Split most of all, and Chris Bumstead could not ship at all.
//
// ── THE TWO SHAPES, WHICH ARE NOT THE SAME SHAPE ─────────────────────────────
//
// This is the thing to understand before changing anything here. "Supersets,
// drop sets and tri-sets" sounds like three of one kind and is two of two:
//
//   GROUPING — a superset (2 exercises) or a tri-set (3) or a giant set (4+)
//   is a property of the SPACE BETWEEN exercises: do these back to back, rest
//   after the last one. Modelled as `group` on a workout exercise; adjacent
//   exercises sharing a group id are one block.
//
//   NESTING — a drop set is a property of a SINGLE SET: take it, strip the
//   weight, keep going. Modelled as `drops: [...]` INSIDE a recorded set,
//   never as extra rows in `sets`.
//
// ⚠️ The nesting is not a stylistic choice. `progress.md` §6 locks "drop sets
// and myo-reps count as ONE hard set — else volume totals inflate". Storing
// drops inside the set makes that true BY CONSTRUCTION: every existing
// analysis path counts `sets.length`, so it keeps counting one, and nobody has
// to remember the rule. Flattening drops into `sets` would have silently
// inflated every set count, every weekly volume figure and D3 when it lands.
//
// MYO-REPS were added a few hours after the rest (Tim, 2026-08-17) and cost
// almost nothing, exactly as predicted: they are the same nesting shape as a
// drop set, differing only in what changes between the mini-sets — the weight
// comes down for a drop, the clock runs for ten seconds for a myo-rep. One
// label, one rest hint, one default count.
//
// ⚠️ WHICH IS WHY THE STORED KEY IS `minis`, NOT `drops`. It shipped as
// `drops` for the few hours when drop sets were the only nesting type, and
// keeping that name would have meant every myo-rep set on disk claiming to be
// a list of drops — visible to anyone who exported their backup, and false.
// `minisOf()` still reads the old key so records written in that window keep
// working; nothing writes it any more.
//
// Pure: no DOM, no store. Same reason as e1rm.js and next-workout.js.

export const STRAIGHT = 'straight';
export const DROP = 'drop';
export const MYO = 'myo';

/** Is this a set type whose sets carry mini-sets inside them? */
export function isNested(setType) {
  return setType === DROP || setType === MYO;
}

/** What to call a block of N exercises done back to back. */
export function groupLabel(size) {
  if (size >= 4) return 'Giant set';
  if (size === 3) return 'Tri-set';
  return 'Superset';
}

/**
 * The mini-sets hanging off a recorded set, always an array.
 *
 * Drops for a drop set, match sets for a myo-rep. `set.drops` is read as a
 * fallback for records written in the few hours before myo-reps existed and
 * the key was renamed.
 */
export function minisOf(set) {
  if (Array.isArray(set && set.minis)) return set.minis;
  if (Array.isArray(set && set.drops)) return set.drops;
  return [];
}

/**
 * The fields an entry was recorded with: the library's, or — for an exercise
 * this account does not have (a friend's custom one from a group workout, a
 * deleted one) — read off its own sets. Assuming weight and reps there made a
 * timed set look empty, and saving the record then deleted it (2026-12-01).
 */
export function recordedFields(entry, ex) {
  if (ex && Array.isArray(ex.fields) && ex.fields.length) return ex.fields;
  const rows = allSetsOf(entry && entry.sets);
  const known = ['weight', 'reps', 'time', 'distance'].filter((f) => rows.some((s) => s[f] !== undefined));
  return known.length ? known : ['weight', 'reps'];
}

/**
 * Every row of an entry a maximum may be read off: each set, then the drops or
 * myo-rep minis hanging off it. The one iterator for the personal bests
 * (personal-bests.js re-exports it; its comment says why minis count) and the
 * Graph's walk in store.js (2026-10-17: the Graph skipped minis, so a best set
 * could be missing from the chart).
 */
export function allSetsOf(sets) {
  const out = [];
  for (const s of sets || []) {
    if (!s) continue;
    out.push(s);
    for (const m of minisOf(s)) if (m) out.push(m);
  }
  return out;
}

/**
 * HARD SETS — the number that volume is counted in.
 *
 * One drop set is one hard set no matter how many drops hang off it, and the
 * same goes for a myo-rep and its match sets — `progress.md` §6 names both.
 * This function exists so that rule lives in exactly one place with a test on
 * it, rather than being an emergent property of how the data happens to be
 * shaped.
 */
export function hardSetCount(sets) {
  return Array.isArray(sets) ? sets.length : 0;
}

/** Every mini-set actually performed, continuations included. Display only. */
export function miniSetCount(sets) {
  if (!Array.isArray(sets)) return 0;
  return sets.reduce((n, s) => n + 1 + minisOf(s).length, 0);
}

/** Default number of mini-sets, per type. Myo-reps are usually 3–5. */
const DEFAULT_MINIS = { [DROP]: 1, [MYO]: 3 };
const MAX_MINIS = 6;

/** How a workout exercise describes its own set type, in words. */
export function setTypeLabel(item) {
  const t = item && item.setType;
  if (!isNested(t)) return 'Straight sets';
  const n = plannedMinis(item);
  if (t === MYO) return `Myo-reps · ${n} mini-sets`;
  return n === 1 ? 'Drop set' : `Drop set · ${n} drops`;
}

/** What one mini-set is called on this exercise. */
export function miniLabel(setType, n) {
  if (setType === MYO) return n == null ? 'mini-set' : `Mini-set ${n}`;
  return n == null ? 'drop' : `Drop ${n}`;
}

/**
 * How many mini-sets each set of this exercise plans for.
 *
 * ⚠️ `drops` is read as a fallback for the same reason minisOf() reads it: the
 * old key was used on BOTH shapes, and this is the half minisOf() cannot cover.
 * On a recorded set `drops` was an array of mini-sets; on a workout exercise it
 * was this COUNT. Reading only `minis` meant a workout planned with four drops
 * came back as one — the default — so a backup taken in that window restored as
 * a different workout from the one that was saved, and it looked exactly like
 * the plan having always said one.
 *
 * `Number([{…}])` is NaN, so a mini-set array arriving here where a count
 * belongs falls to the default rather than through it.
 */
export function plannedMinis(item) {
  const t = item && item.setType;
  if (!isNested(t)) return 0;
  const n = Number(item.minis > 0 ? item.minis : item.drops);
  return n > 0 ? Math.min(n, MAX_MINIS) : DEFAULT_MINIS[t];
}

/** Clamp a user-chosen mini-set count into range. */
export function clampMinis(n) {
  return Math.max(1, Math.min(MAX_MINIS, Math.round(Number(n) || 1)));
}

/**
 * Renumber groups so the stored shape can never lie.
 *
 * Three things it fixes, all of which happen through ordinary use:
 *   · a group with one member left (delete the other, or move it away) is not
 *     a superset any more and must become null, or the runner would announce a
 *     one-exercise superset;
 *   · the same id appearing in two non-adjacent runs — reorder can do this —
 *     which would otherwise read as one impossible block;
 *   · ids left with holes in them after a delete.
 *
 * Called on every read and every mutation. Cheap, and the alternative is a
 * shape that is only correct if every caller remembers.
 */
export function normalizeGroups(exercises) {
  const list = (exercises || []).map((e) => ({ ...e }));

  // Split into contiguous runs of the same non-null group id.
  const runs = [];
  for (let i = 0; i < list.length; i++) {
    const g = list[i].group;
    const prev = runs[runs.length - 1];
    if (g != null && prev && prev.group === g && prev.end === i - 1) prev.end = i;
    else runs.push({ group: g == null ? null : g, start: i, end: i });
  }

  let next = 0;
  for (const run of runs) {
    const size = run.end - run.start + 1;
    // A run of one is not a group, whatever its id used to say.
    const id = run.group != null && size > 1 ? next++ : null;
    for (let i = run.start; i <= run.end; i++) {
      if (id == null) delete list[i].group;
      else list[i].group = id;
    }
  }
  return list;
}

/**
 * The list split into blocks — a block is one exercise, or a run of them done
 * back to back. This is the unit the runner walks and the builder brackets.
 */
export function blocksOf(exercises) {
  const list = normalizeGroups(exercises);
  const blocks = [];
  list.forEach((item, index) => {
    const last = blocks[blocks.length - 1];
    if (item.group != null && last && last.group === item.group) last.items.push({ item, index });
    else blocks.push({ group: item.group == null ? null : item.group, items: [{ item, index }] });
  });
  return blocks;
}

/** Are exercises i and i+1 done back to back? */
export function isLinked(exercises, i) {
  const list = normalizeGroups(exercises);
  const a = list[i];
  const b = list[i + 1];
  return Boolean(a && b && a.group != null && a.group === b.group);
}

/**
 * Join or split the boundary between exercises i and i+1.
 *
 * The control the user touches is the GAP, not either row, because that is
 * what the thing actually is — "no rest between these two". Joining onto an
 * existing block extends it (superset → tri-set) rather than making a second
 * block, and splitting in the middle of a tri-set leaves two runs which
 * normalizeGroups then renumbers, dissolving whichever side is left alone.
 */
export function toggleLink(exercises, i) {
  const list = normalizeGroups(exercises);
  if (i < 0 || i + 1 >= list.length) return list;

  if (isLinked(list, i)) {
    // Break the chain here: everything from i+1 rightwards in this block gets
    // a fresh id. normalizeGroups then dissolves any side of size one.
    const g = list[i].group;
    const fresh = 1000 + i;
    for (let k = i + 1; k < list.length && list[k].group === g; k++) list[k].group = fresh;
    return normalizeGroups(list);
  }

  // Join. ⚠️ Merge the WHOLE RUN on each side, not just the two exercises
  // either side of the boundary. Stamping the id on `list[i+1]` alone left the
  // rest of the right-hand block still carrying its old id, so joining two
  // adjacent supersets — [A0 B0 | C1 D1] — produced [A0 B0 C0 D1], and D was
  // then a group of one and got dissolved. Tapping "Superset with next"
  // between two supersets silently un-supersetted the last exercise.
  const runStart = (k) => {
    let a = k;
    while (a > 0 && list[a].group != null && list[a - 1].group === list[a].group) a--;
    return a;
  };
  const runEnd = (k) => {
    let b = k;
    while (b < list.length - 1 && list[b].group != null && list[b + 1].group === list[b].group) b++;
    return b;
  };

  const from = list[i].group != null ? runStart(i) : i;
  const to = list[i + 1].group != null ? runEnd(i + 1) : i + 1;
  const id = 1000 + i;
  for (let k = from; k <= to; k++) list[k].group = id;
  return normalizeGroups(list);
}

/**
 * Strip `group` from recorded entries whose block has fewer than two members
 * left, and renumber the rest.
 *
 * Both save paths drop entries with nothing recorded in them, and the edit form
 * lets an exercise be removed outright. Either can leave the survivor of a
 * superset still claiming to be in one — and the day view would then bracket a
 * single exercise and label it "Superset", which is a claim about what the user
 * did that is simply false.
 */
export function dropOrphanGroups(entries) {
  const counts = new Map();
  for (const e of entries || []) {
    if (e.group == null) continue;
    counts.set(e.group, (counts.get(e.group) || 0) + 1);
  }
  return (entries || []).map((e) => {
    if (e.group == null || counts.get(e.group) > 1) return e;
    const { group, ...rest } = e;
    return rest;
  });
}

/** Rounds in a block: one round is one set of each member. */
export function roundsIn(block) {
  return block.items.reduce((n, { item }) => Math.max(n, Number(item.sets) || 0), 0);
}

/**
 * The order the session runner walks.
 *
 * A solo exercise is ONE step showing all its sets, exactly as before. A block
 * is one step per (round, member): A set 1, B set 1, rest, A set 2, B set 2 …
 * which is what a superset actually is. Doing it any other way — all of A then
 * all of B — is not a superset at all, it is two exercises in a row, and that
 * is the mistake this feature exists to stop the app from making.
 *
 * A member planned for fewer sets than the block simply drops out of the later
 * rounds rather than holding everyone up.
 */
export function stepsFor(exercises) {
  const blocks = blocksOf(exercises);
  const steps = [];

  for (const block of blocks) {
    if (block.group == null) {
      steps.push({
        entryIndex: block.items[0].index,
        group: null, groupSize: 1, groupLabel: null,
        round: null, rounds: null, memberPos: 0,
        // A solo exercise rests after every set, which is what the timer
        // already did before groups existed.
        restsAfter: true,
        members: [block.items[0].index],
        roundMembers: [block.items[0].index],
      });
      continue;
    }

    const rounds = roundsIn(block);
    const members = block.items.map((it) => it.index);
    const label = groupLabel(block.items.length);

    for (let r = 0; r < rounds; r++) {
      const inRound = block.items.filter(({ item }) => (Number(item.sets) || 0) > r);
      // Who is actually in THIS round. A member planned for fewer sets has no
      // step here, so listing it in the banner would offer a button that
      // cannot go anywhere — which is what it did until the review caught it.
      const roundMembers = inRound.map(({ index }) => index);
      inRound.forEach(({ index }, pos) => {
        steps.push({
          entryIndex: index,
          group: block.group,
          groupSize: block.items.length,
          groupLabel: label,
          round: r,
          rounds,
          memberPos: pos,
          roundMembers,
          // ⚠️ THE POINT OF THE WHOLE FEATURE. Rest belongs at the END of a
          // round, not between the exercises inside it — "no rest between
          // these" is what a superset means, and a timer that started on every
          // logged number would be telling you the opposite.
          restsAfter: pos === inRound.length - 1,
          members,
        });
      });
    }
  }

  return steps;
}
