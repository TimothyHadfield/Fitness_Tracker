// Data layer.
//
// Everything the app reads/writes goes through `store`. The API is async from day one so a
// remote backend can replace the local one without touching any view code.
//
// Current backend: LocalBackend (browser localStorage).
// To switch to Firebase: fill in js/firebase-config.js and set BACKEND = 'firebase' below.
// See docs/firebase-setup.md.

import { BUILT_IN_EXERCISES, bodyWeightFractionFor } from './exercises.js';
// ⚠️ NO `e1rm` IMPORT, AND THAT IS DELIBERATE — 2026-09-13, docs/strength-accuracy-plan.md
// §2.1. Three functions in this file (currentBests, pickBenchmarkSet,
// normalizedSeries) used to call e1rm() on the number typed into the box, so an
// assisted pull-up with MORE help scored higher, a weighted pull-up was scored
// on the plate alone, and a 25-rep burnout set beat a real 205×5. Every logged
// set now becomes a maximum through setE1rm() in js/set-e1rm.js, with the
// weigh-in of the set's own date, and D5 (nothing above MAX_EVIDENCE_REPS) is
// enforced there. isRankableSet is imported only to COUNT what was dropped, so
// a caption can say so.
import {
  normalizeWeight, modalReps, canNormalize, clampReps, bodyWeightOn, isRankableSet,
} from './e1rm.js';
import { setE1rm, shownMax } from './set-e1rm.js';
import { normalizeGroups, plannedMinis, isNested, allSetsOf, recordedFields } from './set-types.js';
import { normalizeTargets } from './set-targets.js';
import { normalizeReps, expandRepSpec } from './set-reps.js';
import { normalizeSchedule, pruneSchedule } from './schedule.js';
import { presetVersionOf, presetUpdatePlan, applyPresetPlan } from './preset-updates.js';
import { recordedSetCount } from './session-stats.js';
import { IS_CONFIGURED } from './firebase-config.js';
// Workout photos (2026-09-25) — the validators only; see the photos section.
import { safePhoto, safePhotoSize } from './photo.js';

const BACKEND = 'auto'; // 'auto' | 'local' | 'firebase'
const NS = 'ftrack:v1:';

// ⚠️ Adding a collection here also requires adding it to knownCollection() in
// firestore.rules and redeploying, or every cloud write to it is denied.
const COLLECTIONS = ['customExercises', 'workouts', 'sessions', 'benchmarks', 'settings', 'bodyWeight', 'systems', 'goals', 'guestSessions', 'people'];

/* ------------------------------------------------------------------ *
 * Local backend
 * ------------------------------------------------------------------ */

const LocalBackend = {
  async read(collection) {
    try {
      const raw = localStorage.getItem(NS + collection);
      return raw ? JSON.parse(raw) : [];
    } catch (err) {
      console.error('Failed to read ' + collection, err);
      return [];
    }
  },

  async write(collection, rows) {
    try {
      localStorage.setItem(NS + collection, JSON.stringify(rows));
      return true;
    } catch (err) {
      console.error('Failed to write ' + collection, err);
      throw new Error('Could not save. Your browser storage may be full.');
    }
  },
};

/* ------------------------------------------------------------------ *
 * Demo backend — a year of invented training, in memory only
 *
 * ⚠️ THE POINT OF THIS BACKEND IS WHAT IT CANNOT DO. It holds a Map. It has no
 * path to localStorage and no path to Firestore, so while the demo is on there
 * is no sequence of taps — editing a workout, deleting a system, importing a
 * backup, clearing all data — that can reach anybody's real records. That is a
 * stronger guarantee than writing demo rows to a separate namespace and tidying
 * up afterwards, because there is no tidying step left to fail.
 *
 * It is seeded on first read and reseeded on every page load, which is exactly
 * what Tim asked for: edit whatever you like, and it is back to the default the
 * next time you come in.
 * ------------------------------------------------------------------ */

const MemoryBackend = {
  rows: new Map(),
  // ⚠️ A PROMISE, NOT A BOOLEAN, and this is the third time this project has
  // met that distinction — see `ensureSystems()` in §4 of progress.md.
  //
  // A boolean set before an `await` marks the work as DONE at the moment it
  // STARTS. Every concurrent caller then skips the wait and reads rows that are
  // not there yet. `muscleStrength()` does exactly that: one `Promise.all` over
  // profile, benchmarks, sessions and exercises, four reads racing a seed that
  // has only just begun. The result was that entering the demo could show the
  // muscle map asking for a body weight on an account holding 53 weigh-ins —
  // then correcting itself on the next render, which is the signature of this
  // bug and the reason it survives casual testing.
  //
  // Holding the promise makes every caller await the same seed, whether they
  // are first or fifth. Caught 2026-08-19.
  seeding: null,

  async seed() {
    if (this.seeding) return this.seeding;
    this.seeding = (async () => {
    const [{ buildDemoData }, current] = await Promise.all([
      import('./demo.js'),
      // The real settings, read straight off this device rather than through
      // the store — `active()` is mid-flight at this point and asking it would
      // deadlock. Only two fields are taken, and both for the same reason:
      // a demo that flips somebody from kg to lbs or light to dark reads as
      // the app breaking rather than as a demo starting.
      LocalBackend.read('settings').then((r) => r[0] || {}).catch(() => ({})),
    ]);
    const data = buildDemoData({
      today: todayISO(),
      units: current.units === 'kg' ? 'kg' : 'lbs',
      // 'auto' (wave 1's follow-the-phone theme) carries too; before wave 2
      // it fell through to 'dark' and a light-phone Auto user flipped to dark.
      theme: current.theme === 'light' || current.theme === 'auto' ? current.theme : 'dark',
      // Same reasoning as units and theme: a demo that flips somebody's
      // colour palette reads as the app breaking, not as a demo starting.
      palette: ['teal', 'indigo', 'ember'].includes(current.palette) ? current.palette : 'gold',
      // And the glass switch (design V-6): off stays off. Absent = on.
      glass: current.glass !== false,
    });
    for (const c of COLLECTIONS) this.rows.set(c, data[c] ? structuredClone(data[c]) : []);
    })();
    // A failed seed must not latch. Leaving a rejected promise here would make
    // every later read reject too, turning one transient import failure into a
    // permanently broken demo.
    this.seeding.catch(() => { this.seeding = null; });
    return this.seeding;
  },

  async read(collection) {
    await this.seed();
    return structuredClone(this.rows.get(collection) || []);
  },

  async write(collection, rows) {
    await this.seed();
    this.rows.set(collection, structuredClone(rows || []));
    return true;
  },
};

/* ------------------------------------------------------------------ *
 * Firebase backend — loaded lazily, only when switched on
 * ------------------------------------------------------------------ */

// 'auto' means: use the cloud the moment real keys are pasted into
// js/firebase-config.js, and stay on this device until then. Nothing else has
// to change to switch over.
const wantRemote = () => BACKEND === 'firebase' || (BACKEND === 'auto' && IS_CONFIGURED);

let activePromise = null;
let remoteImpl = null;
let remoteFailure = null;
/** Tests only: stand in for the cloud backend (tests/defaults-1110, sign-out). */
export function __setRemoteForTest(impl) { remoteImpl = impl; }

async function active() {
  if (activePromise) return activePromise;

  activePromise = (async () => {
    // ⚠️ FIRST, before anything else and before any cloud connection. The demo
    // must be incapable of reading or writing a real record, so it short-
    // circuits above the branch that would reach for Firestore rather than
    // being layered on top of it.
    if (demo.active()) return MemoryBackend;
    if (!wantRemote()) return LocalBackend;
    try {
      const mod = await import('./firebase-backend.js');
      await mod.FirebaseBackend.ready();
      remoteImpl = mod.FirebaseBackend;
      remoteFailure = null;
      await adoptLocalData(mod);
      await carryStrandedWrites(mod);
      watchAccount(remoteImpl);
      return remoteImpl;
    } catch (err) {
      // Losing the cloud must never stop someone logging a set mid-workout.
      // Fall back to this device and surface it in Settings instead of failing.
      console.error('Cloud backend unavailable — using this device only.', err);
      remoteFailure = err;
      return LocalBackend;
    }
  })();

  return activePromise;
}

// The day the cloud is switched on, everyone who has been logging locally would
// otherwise open the app to a brand-new empty account and conclude their history
// was destroyed. So on the FIRST successful cloud connection, if the account is
// empty and this device is not, carry the data up automatically.
//
// Deliberately narrow, because silent data movement is worth being paranoid
// about: it only runs when every cloud collection is empty, so it cannot
// overwrite anything, and a marker stops it ever running twice. Failure is
// swallowed — the manual "Upload from this device" button in Account remains,
// and a failed migration must not stop the app loading.
const ADOPTED_KEY = NS + 'adoptedIntoCloud';

async function adoptLocalData(mod) {
  try {
    if (localStorage.getItem(ADOPTED_KEY)) return;

    const localCounts = await Promise.all(COLLECTIONS.map((c) => LocalBackend.read(c)));
    const hasLocal = localCounts.some((rows, i) => COLLECTIONS[i] !== 'settings' && rows.length);
    if (!hasLocal) { localStorage.setItem(ADOPTED_KEY, 'nothing-to-adopt'); return; }

    const remote = await Promise.all(COLLECTIONS.map((c) => mod.FirebaseBackend.read(c)));
    const cloudEmpty = remote.every((rows, i) => COLLECTIONS[i] === 'settings' || !rows.length);
    if (!cloudEmpty) { localStorage.setItem(ADOPTED_KEY, 'cloud-already-had-data'); return; }

    for (let i = 0; i < COLLECTIONS.length; i++) {
      if (localCounts[i].length) await mod.FirebaseBackend.write(COLLECTIONS[i], localCounts[i]);
    }
    localStorage.setItem(ADOPTED_KEY, new Date().toISOString());
    console.info('Local data carried into your new cloud account.');
  } catch (err) {
    console.error('Could not carry local data into the cloud automatically.', err);
  }
}

/* 🆕 R-1b — WRITES MADE WHILE THE CLOUD WAS UNREACHABLE — 2026-09-27.
 *
 * A signed-in person whose cold start could not reach the cloud falls back to
 * this device (D13, kept). Until now those rows stayed there for good:
 * `adoptLocalData` had already set its marker and `absorbThisDevice` runs only
 * on account creation, so "saved on this device and will sync later" was
 * false. Now every such write sets STRANDED_KEY, and the next successful
 * cloud connection merges each local collection into the cloud.
 *
 * ⚠️ THE SAME `mergeRows` AS `absorbThisDevice`: keyed by id, the newer copy
 * wins. The only rows it removes are ones deleted offline (wave 4), one per
 * write, and never from a wipe or restore. Settings merge field by field.
 *
 * ⚠️ SAME ACCOUNT ONLY. The flag records the uid last connected on this
 * device; if a different account connects, nothing is merged into it.
 *
 * Only the rows written while stranded are carried (by id, see markStranded),
 * and only those the cloud took leave this device; older local rows and copies
 * that lost to a newer cloud edit stay. The flag is cleared only when every collection
 * merged; a failure leaves it and the rows for the next connect.
 * Failure is swallowed: this must never stop the app loading.
 */
const STRANDED_KEY = NS + 'strandedWrites';
const LAST_UID_KEY = NS + 'lastCloudUid';

/* 🚨 2026-12-31 (code review): THE LABEL WAS OFTEN THE WRONG ACCOUNT.
 * LAST_UID_KEY was written only when the app STARTED with a connection. Sign in,
 * then log a workout offline, and it was labelled with the guest before; it never
 * went up, and every later offline workout joined the same label. With two people
 * on one phone, one's workout could go to the other. Now every change of account
 * is written down (watchAccount), and each account has its own label.
 *
 * WHAT HAPPENS TO WORKOUTS ALREADY WAITING ON A PHONE (labels with no `v: 2`):
 *   - Label = the account connecting now, and no other account has connected
 *     since it was written: carried up, once, by id, exactly as before. That is
 *     provable: a label still equal to LAST_UID_KEY has seen no other start,
 *     and offline work is always followed by a start as whoever wrote it.
 *   - Anything else: the label may name a guest, or another person, and nothing
 *     on the phone tells which. It is given to NOBODY. The rows and the label
 *     stay on the phone (`strandedWrites:unsure:…`), out of the way of new work.
 *   - Saving such a row again puts it under the account signed in then.
 * SURE_KEY says LAST_UID_KEY was written by this rule, not by an older build. */
const SURE_KEY = NS + 'lastCloudUidSure';
const readJSON = (key) => {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v && typeof v === 'object' ? v : null; } catch (_) { return null; }
};

/** `null` = nobody is signed in. */
function rememberUid(uid) {
  try {
    localStorage.removeItem(SURE_KEY);   // if the next line fails, nothing claims to be sure
    localStorage.setItem(LAST_UID_KEY, uid || '');
    localStorage.setItem(SURE_KEY, uid || '');
  } catch (_) { /* storage full */ }
}
const watched = new WeakSet();
function watchAccount(impl) {
  if (!impl || typeof impl.onUserChange !== 'function' || watched.has(impl)) return;
  watched.add(impl);
  impl.onUserChange(() => {
    // Nobody for a moment (dropped by the server, a guest on its way) is not a
    // new owner; signing out on purpose says so itself (auth.signOut).
    const uid = accountNow();
    if (uid) rememberUid(uid);
  });
}

/** The signed-in uid, `null` for nobody, `undefined` when there is no cloud to ask. */
function accountNow() {
  try { return remoteImpl && remoteImpl.currentUid ? remoteImpl.currentUid() : undefined; } catch (_) { return undefined; }
}
/** Throws when the account is no longer the one a save began in. */
function stillAccount(by) {
  const now = accountNow();
  if (by !== undefined && now !== undefined && now !== by) throw new Error('Account changed, not saved.');
}

/** Labels set aside: every one but the current STRANDED_KEY. */
function parkedKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STRANDED_KEY + ':')) out.push(k);
    }
  } catch (_) { /* no list of keys: nothing set aside to see */ }
  return out;
}
/** Set the current label aside, whole. */
function parkLabel(flag) {
  const raw = localStorage.getItem(STRANDED_KEY);
  const key = `${STRANDED_KEY}:${flag.v === 2 ? flag.uid || 'nobody' : 'unsure'}:${flag.at || ''}:${Math.random().toString(36).slice(2, 7)}`;
  localStorage.removeItem(STRANDED_KEY);   // first, so a full phone has room for it
  try { localStorage.setItem(key, raw); } catch (err) { localStorage.setItem(STRANDED_KEY, raw); throw err; }
}
/** A row belongs to whoever saved it last, so it leaves every other label. */
function claimRows(collection, ids, fields) {
  for (const key of parkedKeys()) {
    const flag = readJSON(key);
    if (!flag) continue;
    const had = JSON.stringify(flag);
    if (collection === 'settings') {
      for (const f of fields || []) if (flag.fields) delete flag.fields[f];
    } else {
      const mine = new Set(ids.map(String));
      if (flag.ids && flag.ids[collection]) {
        flag.ids[collection] = flag.ids[collection].filter((id) => !mine.has(String(id)));
        if (!flag.ids[collection].length) delete flag.ids[collection];
      }
      for (const id of ids) if (flag.deleted && flag.deleted[collection]) delete flag.deleted[collection][id];
    }
    const holds = Object.keys(flag.ids || {}).length || Object.values(flag.deleted || {}).some((d) => Object.keys(d).length);
    if (!holds) localStorage.removeItem(key);
    else if (JSON.stringify(flag) !== had) localStorage.setItem(key, JSON.stringify(flag));
  }
}

/* 🚨 ONLY THE ROWS WRITTEN WHILE STRANDED, BY ID. This device can still hold
 * rows from long before (adoptLocalData copies up and leaves the originals),
 * and merging the whole collection would bring back anything deleted in the
 * cloud since. So each degraded write records the ids it added or changed,
 * and only those rows are carried up. */
/* 🚨 WAVE 4 (2026-09-27): EDITS, DELETES AND SETTINGS FIELDS TOO. The first
 * version carried only added/changed ids, so an offline delete came back, and
 * an edited row lost to the cloud's copy (no `updatedAt`, a tie, cloud wins).
 * The flag now also holds:
 *   deleted[c]   { id: when }   rows removed offline; applied unless the cloud
 *                               copy was edited after that moment
 *   fields       { key: when }  settings fields changed offline; each wins over
 *                               the cloud row unless the cloud row is newer
 * tests/stranded-w4.test.mjs holds the reproductions. */
function markStranded(collection, ids, change = {}) {
  try {
    const last = localStorage.getItem(LAST_UID_KEY);
    const uid = last || null;
    const sure = last !== null && localStorage.getItem(SURE_KEY) === last;
    let flag = readJSON(STRANDED_KEY);
    // Somebody else's, or an older build's: it is not added to.
    if (flag && ((flag.uid || null) !== uid || (flag.v === 2) !== sure)) { parkLabel(flag); flag = null; }
    if (!flag) flag = { at: new Date().toISOString(), uid, ids: {}, ...(sure ? { v: 2 } : {}) };
    claimRows(collection, [...ids, ...(change.deleted || [])], change.fields);
    if (!flag.ids || typeof flag.ids !== 'object') flag.ids = {};
    const at = new Date().toISOString();
    const known = new Set(flag.ids[collection] || []);
    for (const id of ids) known.add(id);
    flag.ids[collection] = [...known];
    const deleted = { ...((flag.deleted && flag.deleted[collection]) || {}) };
    // A row written again (an undo, a re-add) is no longer deleted.
    for (const id of ids) delete deleted[id];
    for (const id of change.deleted || []) deleted[id] = at;
    if (Object.keys(deleted).length) flag.deleted = { ...(flag.deleted || {}), [collection]: deleted };
    else if (flag.deleted) delete flag.deleted[collection];
    if (change.fields && change.fields.length) {
      flag.fields = { ...(flag.fields || {}) };
      for (const k of change.fields) flag.fields[k] = at;
    }
    localStorage.setItem(STRANDED_KEY, JSON.stringify(flag));
  } catch (_) { /* storage full: the rows themselves are what matters */ }
}

/** Ids in `before` that `rows` no longer holds. */
function removedIds(before, rows) {
  const now = new Set();
  for (const r of Array.isArray(rows) ? rows : []) if (r && r.id != null) now.add(r.id);
  const out = [];
  for (const r of Array.isArray(before) ? before : []) if (r && r.id != null && !now.has(r.id)) out.push(r.id);
  return out;
}

/** Settings keys whose value differs between two rows (id/updatedAt aside). */
function changedFields(a, b) {
  const x = a || {}, y = b || {};
  const out = [];
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (k === 'id' || k === 'updatedAt') continue;
    let same = false;
    try { same = JSON.stringify(x[k]) === JSON.stringify(y[k]); } catch (_) { same = false; }
    if (!same) out.push(k);
  }
  return out;
}

/**
 * Every changed row gets a fresh `updatedAt` unless its caller already moved
 * it. The safety net under the explicit stamps in the save paths: without it
 * an edited row ties with the cloud copy and the cloud wins (wave 4).
 */
function stampChanged(before, rows) {
  if (!Array.isArray(rows)) return rows;
  const prev = new Map();
  for (const r of Array.isArray(before) ? before : []) if (r && r.id != null) prev.set(r.id, r);
  const changed = new Set(changedIds(before, rows));
  if (!changed.size) return rows;
  const now = new Date().toISOString();
  return rows.map((r) => {
    if (!r || r.id == null || !changed.has(r.id)) return r;
    const p = prev.get(r.id);
    if (r.updatedAt && (!p || r.updatedAt !== p.updatedAt)) return r;   // caller stamped it
    return { ...r, updatedAt: now };
  });
}

/* How many rows one offline write may remove and still be carried to the
 * cloud as deletes. A session delete removes one session and its handful of
 * derived benchmarks; a bigger removal is treated like a wipe and not carried,
 * because nothing could snapshot the cloud first. */
const CARRY_DELETE_MAX = 20;
/** True while clearAll() runs; its deletes are never carried (see above). */
let wiping = false;

/** Ids in `rows` that are new or different from `before` (both row lists). */
function changedIds(before, rows) {
  const prev = new Map();
  for (const r of Array.isArray(before) ? before : []) if (r && r.id != null) prev.set(r.id, r);
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.id == null) continue;
    const p = prev.get(r.id);
    let same = false;
    try { same = Boolean(p) && JSON.stringify(p) === JSON.stringify(r); } catch (_) { same = false; }
    if (!same) out.push(r.id);
  }
  return out;
}

/**
 * The merge itself, with everything it touches passed in so a test can drive
 * it with a fake cloud. Exported for tests/store-overhaul.test.mjs.
 *
 * @param {object} remote  { read(c), write(c, rows) } — the cloud backend
 * @param {object} opts    { uid, mergeRows, storage, readLocal(c), key? } — `key`
 *                         is the label to work through, the current one if left out
 * @returns {Promise<{merged: string[], failed: string[], skipped?: string}>}
 */
export async function absorbStrandedWrites(remote, opts) {
  const storage = opts.storage;
  const key = opts.key || STRANDED_KEY;
  const raw = storage.getItem(key);
  if (!raw) return { merged: [], failed: [] };
  let flag = {};
  try { flag = JSON.parse(raw) || {}; } catch (_) { flag = {}; }
  if (flag.uid && opts.uid && flag.uid !== opts.uid) {
    // Someone else's session is connecting now; these rows are not theirs.
    return { merged: [], failed: [], skipped: 'other-account' };
  }
  const merged = [], failed = [];
  const ids = flag.ids && typeof flag.ids === 'object' ? flag.ids : {};
  const deletedAll = flag.deleted && typeof flag.deleted === 'object' ? flag.deleted : {};
  const rowTime = (r) => Date.parse((r && (r.updatedAt || r.createdAt)) || '');
  const json = (r) => { try { return JSON.stringify(r); } catch (_) { return null; } };
  for (const c of COLLECTIONS) {
    try {
      const wanted = new Set(Array.isArray(ids[c]) ? ids[c] : []);
      const gone = new Map(Object.entries(deletedAll[c] && typeof deletedAll[c] === 'object' ? deletedAll[c] : {}));
      if (!wanted.size && !gone.size) continue;
      const read = await opts.readLocal(c);
      const all = Array.isArray(read) ? read : [];
      const local = all.filter((r) => r && wanted.has(r.id));
      // Still on this device means it was put back: not a delete.
      for (const r of all) if (r && r.id != null) gone.delete(String(r.id));

      if (c === 'settings') {
        // ⚠️ NOT in inSettingsQueue, deliberately. This runs inside active(),
        // and every other settings read-modify-write awaits active() before it
        // touches a backend, so none can interleave. Queueing here would
        // deadlock when a saveSettings is the first backend call of a page
        // load: its job waits on active(), active() waits on this job.
        const row = local[0];
        if (row) {
          const cloudRow = (await remote.read(c))[0];
          if (!cloudRow && flag.v === 2 && flag.fields) {
            // The phone's row can hold another person's details too (2026-12-31):
            // only what this account changed goes up.
            const own = { id: 'settings', updatedAt: new Date().toISOString() };
            for (const k of Object.keys(flag.fields)) if (row[k] !== undefined) own[k] = row[k];
            await remote.write(c, [own]);
          } else if (!cloudRow) {
            await remote.write(c, [row]);
          } else {
            // Field by field: a field changed offline wins unless the cloud row
            // changed after it. An old flag without `fields` falls back to every
            // field on the device row, timed at the flag.
            const fields = flag.fields && typeof flag.fields === 'object' ? flag.fields : null;
            const keys = fields ? Object.keys(fields) : Object.keys(row).filter((k) => k !== 'id' && k !== 'updatedAt');
            const cloudAt = Date.parse(cloudRow.updatedAt || '');
            const next = { ...cloudRow };
            let changed = false;
            for (const k of keys) {
              const at = Date.parse((fields && fields[k]) || flag.at || row.updatedAt || '');
              if (Number.isFinite(cloudAt) && !(at > cloudAt)) continue;
              if (Object.prototype.hasOwnProperty.call(row, k)) {
                if (json(next[k]) !== json(row[k])) { next[k] = row[k]; changed = true; }
              } else if (Object.prototype.hasOwnProperty.call(next, k)) {
                delete next[k]; changed = true;
              }
            }
            if (changed) {
              next.updatedAt = new Date().toISOString();
              await remote.write(c, [next]);
            }
          }
        }
        // The device keeps its settings row either way: it is what this
        // device shows the next time it is offline.
      } else {
        const cloud = await remote.read(c);
        let next = cloud.slice();
        if (local.length) {
          next = opts.mergeRows(cloud, local);
          // Add-only: never shorter than what the cloud holds, never empty. A
          // merge that would shrink it (cloud rows without ids) is refused and
          // the local copy kept for a later try.
          if (!next.length || next.length < cloud.length) throw new Error('merge would shrink ' + c);
          if (!sameRows(next, cloud)) await remote.write(c, next);
        }
        // Offline deletes, ONE ROW PER WRITE so the sharded backend's
        // mass-delete guard is never approached. A row edited elsewhere after
        // the delete is kept: that keeps somebody's work (same rule as R-14).
        for (const [id, at] of gone) {
          const row = next.find((r) => r && String(r.id) === id);
          if (!row) continue;
          if (rowTime(row) > Date.parse(at)) continue;
          next = next.filter((r) => r !== row);
          // Named: the cloud backend deletes only ids it is told (2026-10-17).
          await remote.write(c, next, { deletes: [row.id] });
        }
        // Only rows the cloud now holds exactly leave this device. A copy that
        // lost to a newer cloud edit stays here; nothing is deleted unseen.
        const took = new Set(local
          .filter((l) => { const n = next.find((r) => r && r.id === l.id); return n && json(n) === json(l); })
          .map((l) => l.id));
        const left = all.filter((r) => !(r && took.has(r.id)));
        if (left.length) storage.setItem(NS + c, JSON.stringify(left));
        else storage.removeItem(NS + c);
      }
      // Done with this collection: a later retry must not redo it.
      if (flag.ids) delete flag.ids[c];
      if (flag.deleted) delete flag.deleted[c];
      if (c === 'settings') delete flag.fields;
      merged.push(c);
    } catch (err) {
      failed.push(c);
      console.error('Could not carry offline ' + c + ' into your account.', err);
    }
  }
  if (!failed.length) storage.removeItem(key);
  else {
    // Part of it is in this account now, so the rest is this account's too.
    if (!flag.uid && opts.uid) flag.uid = opts.uid;
    try { storage.setItem(key, JSON.stringify(flag)); } catch (_) { /* keeps the old flag */ }
  }
  return { merged, failed };
}

/** An older build's label: made sure of, or set aside (see SURE_KEY). */
function settleOldLabel(uid) {
  const flag = readJSON(STRANDED_KEY);
  if (!flag || flag.v === 2 || !uid) return;
  const last = localStorage.getItem(LAST_UID_KEY) || null;
  if ((!flag.uid || flag.uid === uid) && (!last || last === uid)) {
    localStorage.setItem(STRANDED_KEY, JSON.stringify({ ...flag, uid, v: 2 }));
  } else parkLabel(flag);
}

async function carryStrandedWrites(mod) {
  try {
    const impl = mod.FirebaseBackend;
    const user = impl.currentUser && impl.currentUser();
    const uid = user && user.uid ? user.uid : null;
    settleOldLabel(uid);
    // Read from one account and written to the same one, or not at all.
    const same = () => { if (impl.currentUid && impl.currentUid() !== uid) throw new Error('Account changed, not carried.'); };
    const remote = {
      read: async (c) => { same(); const rows = await impl.read(c); same(); return rows; },
      write: async (c, rows, o) => { same(); return impl.write(c, rows, o); },
    };
    for (const key of [STRANDED_KEY, ...parkedKeys()]) {
      const flag = readJSON(key);
      if (!flag || flag.v !== 2 || (flag.uid && flag.uid !== uid)) continue;
      const out = await absorbStrandedWrites(remote, {
        uid, mergeRows: mod.mergeRows, storage: localStorage, key,
        readLocal: (c) => LocalBackend.read(c),
      });
      if (out.merged.length) {
        // A "Try again" (auth.retry) can land here with the cache still
        // holding this device's rows; the cloud is the truth from now on.
        clearReadCache();
        console.info('Offline changes carried into your account:', out.merged.join(', '));
      }
    }
    if (uid && (!impl.currentUid || impl.currentUid() === uid)) rememberUid(uid);
  } catch (err) {
    console.error('Could not carry offline changes into your account.', err);
  }
}

/* 🚨 EVERY READ-MODIFY-WRITE OF THE SETTINGS ROW RUNS ONE AT A TIME — 2026-09-27.
 * The row is one document; two overlapping merges each start from the same old
 * copy and the later write drops the earlier one's field (Wesley's gender). A
 * promise chain per tab: each job starts after the previous one SETTLES, and a
 * rejection goes to its own caller without jamming the queue. Nothing queued
 * may call saveSettings itself, or it would wait on itself forever. */
/* 🚨 2026-10-17 (data-safety audit): THE SAME QUEUE FOR EVERY COLLECTION. Two
 * overlapping saveSession()s (Save workout while a group workout auto-applies)
 * each read the list without the other's row, and the later write took the
 * earlier one's new workout out of the cloud. Every read-modify-write in this
 * store now runs through inQueue() for the collections it touches; a job that
 * touches several waits for all of them, taken at once, so two jobs can never
 * hold one each and wait on each other. Never call a queued function from
 * inside a job on the same collection (it would wait on itself). */
const queueTails = new Map();
/* 🚨 2026-12-31 (code review): ONE ACCOUNT PER JOB. A save that read one
 * person's rows and wrote them after a sign-in landed in the next person's
 * account. `by` is the account the job was asked for in; the job passes it to
 * every backend.write, which refuses if it has changed since. */
function inQueue(collections, job, by = accountNow()) {
  const names = Array.isArray(collections) ? collections : [collections];
  const before = names.map((c) => queueTails.get(c) || Promise.resolve());
  const run = Promise.all(before).then(async () => {
    if (by === undefined) { await active(); by = accountNow(); }   // the first save of a visit
    stillAccount(by);
    return job(by);
  });
  const settled = run.catch(() => {});
  for (const c of names) queueTails.set(c, settled);
  return run;
}
function inSettingsQueue(job) { return inQueue(['settings'], job); }

/** Saves made of several jobs, still running (saveSession, deleteSession). */
let savesOpen = 0;
/** Resolves once every save asked for so far has finished, well or badly. */
async function savesSettled() {
  for (;;) {
    const tails = [...queueTails.values()];
    await Promise.all(tails);
    await new Promise((r) => { setTimeout(r, savesOpen ? 25 : 0); });
    if (!savesOpen && [...queueTails.values()].every((t, i) => t === tails[i])) return;
  }
}

/**
 * One read-modify-write of one collection, queued. `change(rows)` gets a copy
 * of the list just read and returns the new list (or undefined to write
 * nothing). Deletes are the ids the read held that the new list left out —
 * named, never inferred by the backend.
 */
function rmw(collection, change, opts) {
  return inQueue([collection], async (by) => {
    const rows = await backend.read(collection);
    const next = await change(rows.slice());
    if (next === undefined) return undefined;
    await backend.write(collection, next, { ...(opts || {}), from: rows, by });
    return next;
  }, opts && opts.by);
}

/**
 * The same job at the other moment: somebody has just CREATED an account, and
 * anything logged on this device is theirs.
 *
 * ⚠️ THIS REPLACED A BUTTON — Tim, 2026-09-08: *"there should be no button for
 * it."* The Account screen used to carry a card counting the rows still sitting
 * in this browser and a control to send them up, which made the person do the
 * app's filing. `adoptLocalData()` above could not cover it: it runs on a first
 * cloud CONNECTION and refuses unless the account is completely empty, so an
 * account that had ever held a single row was left with the button forever.
 *
 * ⚠️ MERGE, NEVER REPLACE. `mergeRows` keys by id and keeps whichever copy is
 * newer, so this can only ever ADD to the account — running it twice changes
 * nothing, and there is no ordering in which it can lose a row the cloud
 * already had.
 *
 * ⚠️ FAILURE IS SWALLOWED, DELIBERATELY. The account has already been created
 * by the time this runs; throwing here would report a successful sign-up as a
 * failure, and the local rows are still on the device either way.
 */
async function absorbThisDevice() {
  try {
    const impl = remoteImpl;
    if (!impl) return;                       // local mode: nothing to upload into
    const { mergeRows } = await import('./firebase-backend.js');
    const me = accountNow();
    // 🚨 2026-12-31: what waits here for another account is not this person's.
    const others = [STRANDED_KEY, ...parkedKeys()].map((k) => [k, readJSON(k)])
      .filter(([k, f]) => f && ((f.uid && f.uid !== me) || k.startsWith(STRANDED_KEY + ':unsure:')))
      .map(([, f]) => f.ids || {});
    for (const c of COLLECTIONS) {
      const theirs = new Set(others.flatMap((ids) => ids[c] || []));
      const local = (await LocalBackend.read(c)).filter((r) => !(r && theirs.has(r.id)));
      if (!local.length) continue;
      stillAccount(me);
      // Settings is a single row and not worth fighting over — an existing
      // cloud preference wins, because it reflects a device already signed in.
      // ⚠️ So an existing cloud row is LEFT ALONE, not written back (2026-09-27):
      // writing back what was just read is a read-modify-write that can erase
      // a saveSettings landing in between. In the settings queue for the same
      // reason. See saveSettings.
      if (c === 'settings') {
        await inSettingsQueue(async () => {
          if (!(await impl.read(c)).length) await impl.write(c, local);
        });
        continue;
      }
      const remote = await impl.read(c);
      stillAccount(me);
      await impl.write(c, mergeRows(remote, local));
    }
    // The rows just changed underneath every getter, and the sign-up that
    // triggered this has already cleared and possibly refilled the cache.
    clearReadCache();
  } catch (err) {
    console.error('Could not carry this device’s data into the new account.', err);
  }
}

const backend = {
  async read(collection) { return (await active()).read(collection); },
  async write(collection, rows, opts) {
    /* ⚠️ THE ZERO-GUARD — 2026-08-28, after Tim's calendar came up empty.
     *
     * "This can never happen. You need to make it extremely difficult to
     * erase data from people's accounts." This is the store-side half of that
     * (the sharded backend has its own mass-delete guard): NO ordinary write
     * may take a collection the cache knows is substantial down to nothing.
     * Every legitimate emptier — Clear all, Restore from backup — declares
     * itself wholesale and snapshots to the cloud first. Anything else
     * writing [] over real rows is a bug by definition: a stale read, a
     * failed merge, an exception that left a list half-built. Refusing costs
     * a correct caller nothing, because there are no correct callers.
     *
     * ⚠️ Judged against the CACHE, not a fresh read — the guard must not add
     * a round trip to every write. A cold cache means no opinion, and the
     * sharded backend's memo-fill covers the collections where emptiness
     * costs the most.
     */
    const known = readCache.get(collection);
    if (!(opts && opts.wholesale)
        && (!rows || rows.length === 0)
        && known && known.length >= 5) {
      throw new Error(
        `Refusing to overwrite ${known.length} ${collection} rows with an empty list. `
        + 'Clearing a collection must go through the wholesale path.');
    }

    /* Bumped BEFORE the await, not after, and that is the whole point: a
     * revalidation issued while this write is in flight must be discarded when
     * it resolves, and it can only know that if the generation has already
     * moved. See writeGeneration. */
    bumpGeneration(collection);
    const epoch = cacheEpoch;
    // `by` = the account this was asked for in (see inQueue).
    let by;
    if (opts && 'by' in opts) { const { by: b, ...rest } = opts; by = b; opts = rest; }
    // `from` = the rows this caller read before changing them. The backend is
    // told which ids to delete; it never works that out for itself (2026-10-17).
    if (opts && Array.isArray(opts.from)) {
      const { from, ...rest } = opts;
      opts = { ...rest, deletes: removedIds(from, rows) };
    }
    const impl = await active();
    const stranded = impl === LocalBackend && wantRemote();
    const before = stranded ? await LocalBackend.read(collection) : null;
    // Offline, every changed row carries a fresh updatedAt, or it ties with the
    // cloud copy on reconnect and loses (wave 4).
    if (stranded) rows = stampChanged(before, rows);
    stillAccount(by);
    const okay = await impl.write(collection, rows, opts);
    // Meant for the cloud but landed on this device: carry it up on the next
    // connection (R-1b, absorbStrandedWrites). Only after the write succeeded.
    if (stranded) {
      const ids = changedIds(before, rows);
      // Deletes are carried too, except from a wipe or a restore (nothing
      // could snapshot the cloud first) or an outsized removal.
      let deleted = removedIds(before, rows);
      if ((opts && opts.replace) || wiping || deleted.length > CARRY_DELETE_MAX) deleted = [];
      const fields = collection === 'settings' ? changedFields(before && before[0], rows && rows[0]) : [];
      if (ids.length || deleted.length) markStranded(collection, ids, { deleted, fields });
    }
    // We have just decided what this collection contains, so the cache is not
    // guessing — it is recording. Set AFTER the await: a write that threw has
    // changed nothing, and caching what we hoped to store would be a lie the
    // rest of the session reads back as fact.
    // Not if the cache changed hands meanwhile: these are the last account's rows.
    if (epoch === cacheEpoch) {
      readCache.set(collection, (rows || []).slice());
      lastRead.set(collection, Date.now());
    }
    // Fire-and-forget: keep the rolling cloud backup fresh. Never awaited and
    // never allowed to fail a save — a backup is worthless if taking it can
    // cost somebody the workout they just recorded.
    maybeRollCloudBackup().catch(() => {});
    return okay;
  },
};

/* ------------------------------------------------------------------ *
 * CLOUD BACKUPS — users/{uid}/backups/*, 2026-08-28.
 *
 * ⚠️ WHY THIS EXISTS: on 2026-08-26 the sharding migration emptied the
 * whole-list sessions document on Tim's account and his calendar came up
 * blank. His instruction afterwards is the specification: "make it extremely
 * difficult to erase data from people's accounts, and even if you do, there's
 * some backup saved." The guards above are the first half; this is the second
 * — copies that exist BEFORE anything goes wrong, in the user's own account,
 * owner-only under the same rules discipline as everything else.
 *
 * Two kinds, one shape ({collection, part, rows, reason, at}):
 *
 *   rolling-{weekday}-{collection}   A 7-day ring. Refreshed at most once per
 *                                    20 hours, by overwrite, so it prunes
 *                                    itself — up to a week of daily copies of
 *                                    every collection, forever, ~9 small doc
 *                                    writes a day at most.
 *   snap-{stamp}-{collection}        Taken immediately before the two flows
 *                                    allowed to wipe wholesale (Clear all,
 *                                    Restore from backup). Immutable — the
 *                                    rules deny update on snap ids.
 *
 * ⚠️ NEVER AWAITED ON A SAVE PATH and never allowed to throw out of it — a
 * backup that can fail somebody's save is a backup that costs training data
 * to protect training data. The pre-wipe snapshot IS awaited, because there
 * the whole point is happening-before.
 *
 * Rows are chunked at 250 per part so no backup document can approach the
 * 1 MiB cap even after the source collection sharded past it.
 * ------------------------------------------------------------------ */

const ROLL_KEY = NS + 'lastCloudRollBackup';
const ROLL_EVERY_MS = 20 * 3600 * 1000;
const BACKUP_CHUNK = 250;

async function writeCloudBackup(idPrefix, reason) {
  const impl = await active();
  if (!remoteImpl || impl !== remoteImpl || !impl.writeBackup) return false;
  const at = new Date().toISOString();
  for (const collection of COLLECTIONS) {
    const rows = await impl.read(collection);
    for (let part = 0; part * BACKUP_CHUNK < Math.max(1, rows.length); part++) {
      const chunk = rows.slice(part * BACKUP_CHUNK, (part + 1) * BACKUP_CHUNK);
      const id = `${idPrefix}-${collection}` + (part ? `-p${part}` : '');
      await impl.writeBackup(id, { collection, part, rows: chunk, reason, at });
    }
  }
  return true;
}

/** The rolling ring. Cheap enough to call after every write; throttles itself. */
async function maybeRollCloudBackup() {
  const last = Number(localStorage.getItem(ROLL_KEY) || 0);
  if (Date.now() - last < ROLL_EVERY_MS) return;
  const impl = await active();
  if (!remoteImpl || impl !== remoteImpl) return;
  // Stamp FIRST: several writes land in a burst when a workout finishes, and
  // each would otherwise start its own sweep. Losing one sweep to a failure
  // costs at most 20 hours of freshness on a copy that is one of seven.
  localStorage.setItem(ROLL_KEY, String(Date.now()));
  await writeCloudBackup(`rolling-${new Date().getDay()}`, 'rolling');
}

/**
 * The pre-wipe snapshot. AWAITED by its two callers, and a failure ABORTS the
 * wipe: cancelling a Clear-all because the safety copy could not be taken is
 * an inconvenience; proceeding without one is how a mistake becomes permanent.
 */
async function snapshotBeforeWipe(reason) {
  const impl = await active();
  if (!remoteImpl || impl !== remoteImpl) return;   // local/demo: nothing cloud to protect
  await writeCloudBackup(`snap-${Date.now().toString(36)}`, reason);
}

/* ------------------------------------------------------------------ *
 * HOW FULL THE CLOUD IS — the 1 MiB ceiling, measured rather than assumed
 *
 * ⚠️ THIS EXISTS BECAUSE THE PROJECT'S OWN ESTIMATE OF IT HAS NOW BEEN WRONG
 * TWICE, IN THE SAME DIRECTION. `docs/firebase-setup.md` claimed ~300 bytes a
 * session and about 3,000 workouts until 2026-08-24, when a real serialisation
 * put it at ~1,100 and the ceiling at ~950. That correction measured
 * `JSON.stringify` length — and Firestore does not charge JSON length. On this
 * app's own data the true cost is **1.66× the JSON**, so the ceiling is nearer
 * **520 sessions, about two and a half years at four a week**, not four and a
 * half. A constant nobody can check drifts twice; a function that reads the
 * account's actual rows cannot. The number below is this account's, not a
 * population's.
 *
 * ⚠️ WHERE THE 1.66× COMES FROM, because it is not a fudge factor. Firestore
 * charges a flat 32 bytes for every MAP and 8 for every NUMBER, however short
 * they look written down. One recorded set — `{"weight":205,"reps":6}` — is 23
 * bytes of JSON and **60 to Firestore**. A session is ~17 of those plus an
 * entry map each, and `entries` is 88 % of the collection, so the overhead is
 * the document rather than a rounding error on it. A check built on JSON bytes
 * would UNDER-count and fire after the thing it was warning about. These are
 * the published rules (Firestore → Usage and limits → Storage size):
 *
 *     string      UTF-8 bytes + 1        array    sum of its values
 *     number      8                      map      sum of keys+values, + 32
 *     boolean     1                      doc      name + fields + 32
 *     null        1                      name     each segment + 1, + 16
 *
 * ⚠️ NEVER VERIFIED AGAINST A REAL REJECTION, and it must not be described as
 * if it were. Confirming it means writing a megabyte to the live project and
 * watching it fail, which is not worth doing to Tim's account. It is the
 * published arithmetic, applied honestly, and it errs high — see the uid note.
 * ------------------------------------------------------------------ */

// Firestore's hard per-document cap. Not a tuning knob.
export const FIRESTORE_DOC_LIMIT = 1048576;

// Warn from here up. Chosen for RUNWAY rather than for tidiness: the remaining
// fifth of a megabyte is about 100 sessions, or six months at four a week,
// which is long enough to do the document-per-session migration calmly. A
// warning that leaves no time to act is just an accusation.
export const CLOUD_WARN_AT = 0.8;

const ENC = new TextEncoder();
// A field name and a string value are charged the same way: UTF-8 bytes + 1.
const fsString = (s) => ENC.encode(s).length + 1;

/** Bytes Firestore charges for one value. Exported for the tests. */
export function firestoreValueBytes(v) {
  if (v === null || v === undefined) return 1;
  switch (typeof v) {
    case 'boolean': return 1;
    case 'number': return 8;
    case 'string': return fsString(v);
    default: break;
  }
  if (Array.isArray(v)) {
    let n = 0;
    for (const x of v) n += firestoreValueBytes(x);
    return n;   // ⚠️ no +32 — an array pays for its contents and nothing else
  }
  if (v instanceof Date) return 8;               // stored as a timestamp
  let n = 32;
  for (const k of Object.keys(v)) {
    // `undefined` never reaches Firestore — the SDK refuses it outright — so
    // counting it would price a field that cannot exist.
    if (v[k] === undefined) continue;
    n += fsString(k) + firestoreValueBytes(v[k]);
  }
  return n;
}

/**
 * Bytes the document at `users/{uid}/collections/{name}` would occupy, given
 * the rows the backend is about to write into it. The shape is fixed by
 * `FirebaseBackend.write`: `{ rows, updatedAt }`.
 *
 * ⚠️ The uid is assumed to be a standard 28-character Firebase one rather than
 * read off the live user, and that is deliberate: it keeps this function pure
 * and testable, and the whole document NAME is ~60 bytes against a 1,048,576
 * budget. Getting it exactly right would be precision theatre.
 */
export function firestoreDocBytes(collection, rows) {
  const segments = ['users', 'x'.repeat(28), 'collections', String(collection)];
  const name = segments.reduce((n, s) => n + ENC.encode(s).length + 1, 0) + 16;
  return name + 32
    + fsString('rows') + firestoreValueBytes(rows || [])
    + fsString('updatedAt') + 8;
}

/* ------------------------------------------------------------------ *
 * THE READ CACHE — why tapping a nav tab used to wait for the network
 *
 * ⚠️ Measured 2026-08-22, after Tim reported the nav bar feeling laggy on his
 * iPhone on good signal. Building a screen is NOT the cost: at 4× CPU
 * throttling every tab renders in 11–72 ms. What each tab did was ask the
 * backend for whole collections it had already been given:
 *
 *     Workouts  5 reads     Calendar  2 reads
 *     Data      4 reads     Goals     7 reads
 *
 * and `sessions` was re-fetched by four of the six. On Firestore every one of
 * those is a `getDoc`, and a `getDoc` waits for the SERVER even with offline
 * persistence enabled — the local copy is a fallback for being offline, not a
 * fast path. So a tab tap cost one round trip per collection, serially in
 * places: about 400 ms on good wifi and over a second on cellular, for data
 * already sitting in the page. **It was never Firebase being slow, and never
 * the phone. It was asking the same questions again.**
 *
 * ⚠️ THE CACHE IS ONLY FOR READ-ONLY GETTERS, AND THAT IS THE SAFETY ARGUMENT.
 * This store does read-modify-write everywhere: read a collection, change one
 * row, write the whole thing back. Serving one of THOSE reads from a cache
 * would mean a second device's change is invisible when the list is written
 * back — and the write would erase it. Mutations therefore keep calling
 * `backend.read` directly and are exactly as safe as they were before this
 * existed. `saveSettings` was the single exception, reading through a getter
 * before writing, and it now reads fresh.
 *
 * ⚠️ REVALIDATION IS SILENT AND NEVER RE-RENDERS. A background refresh keeps
 * the NEXT navigation correct; nothing repaints under a thumb. That is the same
 * call sw.js makes about a new deploy, for the same reason — being briefly out
 * of date is a small cost, and a screen rearranging itself mid-tap is not.
 * ------------------------------------------------------------------ */

const readCache = new Map();
const lastRead = new Map();
const revalidating = new Set();

/* 🚨 HOW MANY TIMES THIS COLLECTION HAS BEEN WRITTEN — 2026-09-27.
 *
 * A background revalidation reads the server, then writes what it got into the
 * cache. If a WRITE lands between the read being issued and it resolving, the
 * revalidation's rows are older than the cache it is about to overwrite, and it
 * overwrites it anyway. The result is the app forgetting something it just did.
 *
 * Tim hit the shape of this on 2026-09-27: a programme copied from Explore
 * showing zero workouts. (His actual cause was a rejected write — Firestore
 * refuses nested arrays, js/set-reps.js — but this race produces the identical
 * screen and would have survived that fix.) The window is wide on a phone:
 * `addPresetSystem()` is fourteen round trips, and a revalidation issued when
 * the Explore screen rendered can easily resolve in the middle of them.
 *
 * ⚠️ IT WAS INVISIBLE LOCALLY. `LocalBackend.read` resolves on the next
 * microtask, so the window is effectively zero; on Firestore it is seconds.
 * That asymmetry is why no test could have caught it.
 */
const writeGeneration = new Map();
const bumpGeneration = (collection) =>
  writeGeneration.set(collection, (writeGeneration.get(collection) || 0) + 1);

// Long enough that a burst of tab switching costs nothing, short enough that a
// change made on another device shows up within a minute of ordinary use.
const REVALIDATE_MS = 30000;

/* 🚨 WHOSE CACHE THIS IS, COUNTED — 2026-09-28 (sign-in review). A read issued
 * before a sign-in, sign-out or account switch can resolve AFTER the cache was
 * cleared, and used to write the previous account's rows back into it. Every
 * read notes the epoch it started in and keeps its rows only if it is unchanged. */
let cacheEpoch = 0;

/** Drop everything. Anything that changes WHOSE data this is must call it. */
export function clearReadCache() {
  cacheEpoch++;
  readCache.clear();
  lastRead.clear();
  // ⚠️ The social cache goes with it, wired HERE rather than at each call site,
  // for the reason onChange() already gives about itself: a second thing that
  // has to be remembered separately is a thing that gets forgotten, and the way
  // it would fail is one account being shown the previous account's friends.
  clearSocialCache();
  // Workout photos too — "me" means a different person after a sign-in.
  photoCache.clear();
  photoKnown.clear();
}

/**
 * Fetch every collection once, in PARALLEL, so the first tap on any tab is
 * already warm.
 *
 * ⚠️ The saving is the shape of the waiting, not the number of bytes. Left to
 * the screens, these reads happen a few at a time, per screen, and some of them
 * are serialised behind each other — the Goals tab alone asked for seven. Done
 * here they are one `Promise.all`, so the whole app costs ONE round trip of
 * latency instead of one per collection per visit.
 *
 * ⚠️ Fire-and-forget, and failure is silent. It is called after the first
 * screen is already on the page, so nothing waits for it, and a cold start in a
 * gym with no signal must not produce an error about an optimisation (D6). Any
 * collection it misses is simply read the old way when a screen asks.
 */
export function warmReadCache() {
  // Resolves once the idle strength warm-up behind it has run too (app.js
  // warms the screens' own modules after it, never alongside).
  return Promise.all(COLLECTIONS.map((c) => readCached(c).catch(() => null)))
    .then(() => warmStrengthWhenIdle())
    .catch(() => undefined);
}

async function readCached(collection) {
  if (readCache.has(collection)) {
    maybeRevalidate(collection);
    // ⚠️ A COPY of the array, every time. Callers sort and filter these rows —
    // `getSessions()` sorts on the way out — and an in-place sort of the cached
    // array would quietly reorder what everybody else is about to be handed.
    // The row objects themselves are shared, which is what the store has always
    // done; it is the list that is now long-lived.
    return readCache.get(collection).slice();
  }
  const epoch = cacheEpoch;
  const rows = await backend.read(collection);
  if (epoch !== cacheEpoch) return rows;   // another account's read; never cache it
  readCache.set(collection, rows.slice());
  lastRead.set(collection, Date.now());
  return rows;
}

/** Same rows, same order, same content? Cheap length test first; any doubt is "no". */
function sameRows(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; }
}

function maybeRevalidate(collection) {
  if (revalidating.has(collection)) return;
  if (Date.now() - (lastRead.get(collection) || 0) < REVALIDATE_MS) return;
  revalidating.add(collection);
  // The generation as it was when this read was ISSUED. See writeGeneration.
  const issuedAt = writeGeneration.get(collection) || 0;
  const epoch = cacheEpoch;
  backend.read(collection)
    .then((rows) => {
      if (epoch !== cacheEpoch) return;   // the account changed mid-read
      /* 🚨 A WRITE LANDED WHILE THIS READ WAS IN FLIGHT, so these rows are
       * older than what is in the cache and must be thrown away. `write()` has
       * already put the authoritative list there — it does not guess, it
       * records what it just stored.
       *
       * 🛑 AND `lastRead` IS DELIBERATELY NOT BUMPED HERE. Bumping it on a
       * discarded read would suppress the next revalidation for another thirty
       * seconds, which is exactly what turned a momentary stale cache into a
       * screen that stayed wrong. Leaving it alone means the next getter
       * re-checks immediately. */
      if ((writeGeneration.get(collection) || 0) !== issuedAt) return;
      /* 🆕 2026-09-25 (review round 4): NOTHING CHANGED, SO THE CACHE KEEPS ITS
       * OWN ARRAY. The strength memos below are keyed on these arrays by
       * identity; replacing them with an identical fresh read every 30 seconds
       * threw a correct answer away and cost Profile a ~500ms recompute (4×
       * throttle) on its next open. Equal content is the same rows, so keeping
       * the old ones changes nothing anybody reads. */
      const known = readCache.get(collection);
      if (!sameRows(known, rows)) readCache.set(collection, rows.slice());
      lastRead.set(collection, Date.now());
    })
    // ⚠️ Silent. This runs while somebody is using the app, very often in a gym
    // with no signal, and a failed refresh is the absence of news rather than an
    // error (D6). The cached rows stay exactly as they were.
    .catch(() => {})
    .finally(() => revalidating.delete(collection));
}

/* ------------------------------------------------------------------ *
 * The demo switch
 *
 * ⚠️ sessionStorage, NOT localStorage, and that is the safety decision rather
 * than a convenience. Per-tab means the demo cannot follow somebody into a new
 * tab and cannot survive closing the browser — so there is no state in which a
 * person opens the app tomorrow, sees a year of training they did not do, and
 * concludes their own history is gone. That failure would be far worse than the
 * feature is valuable.
 *
 * Entering and leaving both RELOAD. The store caches its chosen backend in
 * `activePromise`, `ensureSystems()` is single-flight, and units are seeded once
 * at boot — swapping the data underneath all of that in place is a much larger
 * surface than starting clean, for a transition that happens twice a session.
 * ------------------------------------------------------------------ */

const DEMO_FLAG = NS + 'demo';

export const demo = {
  active() {
    try {
      return typeof sessionStorage !== 'undefined' && Boolean(sessionStorage.getItem(DEMO_FLAG));
    } catch (_) {
      // Access can throw in some private-browsing modes. "No demo" is the right
      // answer there: the feature is optional and the app is not.
      return false;
    }
  },

  available() {
    try {
      return typeof sessionStorage !== 'undefined';
    } catch (_) { return false; }
  },

  enter() {
    try { sessionStorage.setItem(DEMO_FLAG, '1'); } catch (_) { return false; }
    location.reload();
    return true;
  },

  exit() {
    try { sessionStorage.removeItem(DEMO_FLAG); } catch (_) { /* leaving anyway */ }
    location.reload();
  },
};

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

export function uid(prefix = 'id') {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

export function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

/** A day picked in a date box, never later than today: `max` only greys days
 * out, it does not stop one being typed (2026-12-01). Blank → `fallback`. */
export function pickedDay(value, fallback = todayISO()) {
  const today = todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return fallback;
  return value > today ? today : value;
}

/** A timestamp's LOCAL day (YYYY-MM-DD). Slicing an ISO string gives the UTC
 * day, so an evening in Utah read as tomorrow (sweep 2026-10-16). A bare day
 * passes through. */
export function localDayOf(iso) {
  const s = String(iso || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/**
 * 🆕 R-2/R-3 (2026-09-27): ask the browser to keep this site's storage.
 * Safari evicts script-written storage from sites unused for 7 days unless
 * they are home-screen apps; a granted persist() also protects the draft and
 * the offline copy from eviction under storage pressure. Called once at boot
 * by app.js. Resolves true/false, never throws, asks only once per page.
 */
let persistAsked = null;
export function persistStorage() {
  if (persistAsked) return persistAsked;
  persistAsked = (async () => {
    try {
      const s = typeof navigator !== 'undefined' ? navigator.storage : null;
      if (!s || typeof s.persist !== 'function') return false;
      if (typeof s.persisted === 'function' && await s.persisted()) return true;
      return Boolean(await s.persist());
    } catch (_) { return false; }
  })();
  return persistAsked;
}

/**
 * A session row as it is stored. The row is otherwise kept as given (it always
 * has been); this only pins the fields with a fixed type.
 *   `deload` — 🆕 2026-09-27: a deliberate light week. Kept as `true` only;
 *   anything else is removed, so a stray "false"/0 never reads as a deload.
 */
export function normalizeSession(s) {
  if (!s || typeof s !== 'object') return s;
  const out = { ...s };
  if (out.deload === true) out.deload = true;
  else delete out.deload;
  return out;
}

function upsert(rows, row) {
  const i = rows.findIndex((r) => r.id === row.id);
  if (i === -1) rows.push(row);
  else rows[i] = row;
  return rows;
}

/* ------------------------------------------------------------------ *
 * ⚠️ ONE SESSION CAN HOLD THE SAME EXERCISE TWICE, AND FOUR READERS
 * ASSUMED IT COULD NOT (fixed 2026-08-28).
 *
 * Every one of them did `entries.find(e => e.exerciseId === id)` and stopped
 * at the first hit, so the second entry's sets were silently invisible — not
 * dropped from storage, just never read. The workout EDITOR refuses a
 * duplicate ("Already in this workout"), which is why this looked safe; the
 * RUNNER does not, because the exercise swap splits:
 *
 *     swap Leg Press → Hack Squat with two sets already logged
 *       → [Leg Press (2 sets), Hack Squat (rest)]
 *     swap Hack Squat → Leg Press when that machine frees up
 *       → [Leg Press (2 sets), Hack Squat (n sets), Leg Press (rest)]
 *
 * — which is an ordinary thing to do in a busy gym, and exactly the
 * improvisation the swap was built for on 2026-08-24.
 *
 * The damage was quiet and ran in the flattering-to-nobody direction: the
 * chart's best set for that day, the modal rep count, and the pre-fill for
 * next time all read the FIRST entry, which after a swap-back is the
 * abandoned stub rather than the work that was actually finished.
 *
 * ⚠️ `muscleStrength()` was never affected — it walks every entry in order,
 * because it has to for the fatigue discount. That is the shape the rest of
 * these readers should have had.
 * ------------------------------------------------------------------ */

/** Every entry in `session` for this exercise, in the order performed. */
function entriesFor(session, exerciseId) {
  return (session.entries || []).filter((e) => e.exerciseId === exerciseId);
}

/**
 * The LAST entry in `session` that logged sets for this exercise.
 *
 * ⚠️ Last rather than first, and that is the whole point of the helper. These
 * callers want "what did you do on this lift last time" to pre-fill the next
 * session, and after a swap-back the first entry is the two sets you gave up
 * on. The last one is the work you finished.
 *
 * ⚠️ `js/progression.js` carries a copy of this, deliberately — see the note
 * there. Change one, change both.
 */
function lastLoggedEntry(session, exerciseId) {
  const hits = entriesFor(session, exerciseId).filter((e) => e.sets && e.sets.length);
  return hits.length ? hits[hits.length - 1] : null;
}

export const DEFAULT_SETS = 3;

/* ------------------------------------------------------------------ *
 * Benchmark workouts
 *
 * A workout can be marked as a benchmark, and then every exercise it records
 * becomes a benchmark for that day. The session is still saved as a session —
 * you did do the workout — and the benchmark rows are DERIVED from it, tagged
 * with sourceSessionId and rebuilt on every save. That is what lets the date be
 * edited later without stranding a benchmark on the old day.
 * ------------------------------------------------------------------ */

/**
 * Which of an exercise's sets is *the* benchmark.
 *
 * A benchmark is one performance, so a workout's several sets have to reduce to
 * one. Where the app can already rank a lift it uses the same measure it ranks
 * with — estimated 1RM — so the benchmark agrees with the muscle map rather
 * than being a second opinion.
 *
 * ⚠️ The honest limitation is time. Longer is better for a plank; FASTER is
 * better for a mile. A distance-and-time exercise is resolved by taking the
 * furthest set and breaking ties on the fastest time, which gets a fixed-
 * distance run right. A time-ONLY exercise assumes longer is better, which is
 * right for a hold and wrong for a sprint — record those by hand.
 *
 * ⚠️ THE SET IS SCORED THE WAY THE RATING SCORES IT — 2026-09-13, plan §2.1.
 * `opts.exercise` and `opts.bodyWeight` (the weigh-in of the SESSION'S date, in
 * pounds) go to setE1rm(), so an assisted pull-up ranks on body weight MINUS
 * the help, a weighted one on body weight PLUS the plate, and a dumbbell on
 * both hands. Before this it was e1rm(box number, reps): 70 lb of help beat
 * 30 lb of help, and a +25 pull-up was a 25 lb lift. A set above 15 reps scores
 * nothing (D5) — the benchmark row it would have made was the burnout set.
 *
 * ⚠️ WHAT IS STORED DOES NOT CHANGE: the set as typed. A benchmark row carries
 * the box number, and every reader of one already knows what the box number
 * means for that exercise (the load convention lives in the reader, in
 * js/set-e1rm.js). Storing a total here would be a second convention on disk.
 *
 * When NOTHING can be scored — every set over 15 reps, or a body-weight lift
 * with no weigh-in on record — the tie-break is what a person would pick by
 * eye: less help on an assist machine, otherwise more weight, then more reps.
 * Old sets still get a benchmark; they just are not ranked by a formula that
 * cannot honestly rank them.
 *
 * @param {object} [opts] { exercise, bodyWeight, bodyWeightQuality }
 */
export function pickBenchmarkSet(sets, fields, opts) {
  const usable = (sets || []).filter((s) => s && Object.values(s).some((v) => Number(v) > 0));
  if (!usable.length) return null;
  const has = (f) => fields && fields.includes(f);
  const num = (s, f) => Number(s[f]) || 0;
  const exercise = opts && opts.exercise ? opts.exercise : null;
  const bwOpts = opts && Number(opts.bodyWeight) > 0
    ? { bodyWeight: Number(opts.bodyWeight), bodyWeightQuality: opts.bodyWeightQuality }
    : undefined;
  const spec = bodyWeightFractionFor(exercise);

  const rank = (s) => {
    if (has('weight') && has('reps')) {
      const r = setE1rm(exercise, num(s, 'weight'), num(s, 'reps'), bwOpts);
      return r ? r.e1rm : 0;
    }
    if (has('distance')) return num(s, 'distance');
    if (has('reps')) return num(s, 'reps');
    if (has('time')) return num(s, 'time');
    return 0;
  };
  // Only consulted between two sets neither of which could be scored. Less
  // help is the harder set on an assist machine; everywhere else more weight
  // is, and at equal weight more reps.
  const byEye = (s, b) => {
    const ws = num(s, 'weight'), wb = num(b, 'weight');
    if (ws !== wb) return spec && spec.assist ? ws < wb : ws > wb;
    return num(s, 'reps') > num(b, 'reps');
  };

  let best = usable[0];
  for (const s of usable.slice(1)) {
    const d = rank(s) - rank(best);
    if (d > 0) { best = s; continue; }
    if (d !== 0) continue;
    // Same distance, quicker time wins — that is a faster mile, not a longer one.
    if (has('distance') && has('time')
        && num(s, 'time') > 0 && (num(best, 'time') === 0 || num(s, 'time') < num(best, 'time'))) {
      best = s;
      continue;
    }
    if (has('weight') && has('reps') && rank(s) === 0 && byEye(s, best)) best = s;
  }
  return { ...best };
}

async function dropSessionBenchmarks(sessionId, by) {
  // ⚠️ `wholesale`: every benchmark can come from one session, so deleting that
  // session legitimately empties the collection. The filter ran over rows read
  // in this same call, which is the invariant the zero-guard exists to protect.
  await rmw('benchmarks', (rows) => {
    const kept = rows.filter((r) => r.sourceSessionId !== sessionId);
    return kept.length !== rows.length ? kept : undefined;
  }, { wholesale: true, by });
}

async function syncSessionBenchmarks(session, asked) {
  // Read through the cache BEFORE taking the queue: these are not the
  // collection being written, and a getter inside a queued job could wait on
  // a queue of its own.
  const [exMap, bodyWeights] = session.isBenchmark
    ? await Promise.all([store.getExerciseMap(), store.getBodyWeights()])
    : [null, null];
  return inQueue(['benchmarks'], async (by) => {
  const rows = await backend.read('benchmarks');
  const kept = rows.filter((r) => r.sourceSessionId !== session.id);

  const made = [];
  if (session.isBenchmark) {
    // The weigh-in of the SESSION'S day, never today's — the same rule the
    // rating walk keeps (strength-observations.js), so the set this picks is
    // the set the map would have picked. Read through the cache: weigh-ins are
    // not the collection being written here.
    const bw = bodyWeightOn(bodyWeights, session.date);
    // One exercise can be in a session twice (a swap and a swap back), and the
    // row id below is per exercise: read all its sets together, or two rows
    // share one id and the later, possibly lighter one wins (2026-12-01).
    const byExercise = new Map();
    for (const entry of session.entries || []) {
      const had = byExercise.get(entry.exerciseId);
      byExercise.set(entry.exerciseId, had
        ? { ...had, sets: [...(had.sets || []), ...(entry.sets || [])] } : entry);
    }
    for (const entry of byExercise.values()) {
      const ex = exMap.get(entry.exerciseId);
      const fields = recordedFields(entry, ex);
      const values = pickBenchmarkSet(entry.sets, fields, {
        exercise: ex || null,
        bodyWeight: bw ? bw.weight : null,
        bodyWeightQuality: bw ? bw.quality : null,
      });
      if (!values) continue;
      made.push({
        // Deterministic, so re-saving updates the same row instead of piling up
        // a new benchmark every time a past workout is edited.
        id: `bmk-${session.id}-${entry.exerciseId}`,
        date: session.date,
        exerciseId: entry.exerciseId,
        exerciseName: entry.exerciseName,
        values,
        sourceSessionId: session.id,
        createdAt: new Date().toISOString(),
      });
    }
  }

  if (kept.length !== rows.length || made.length) {
    // ⚠️ `wholesale` for the same reason dropSessionBenchmarks gives: re-saving
    // the session every benchmark came from, with its flag now off, produces a
    // legitimately empty list from rows read in this same call.
    await backend.write('benchmarks', [...kept, ...made], { wholesale: true, from: rows, by });
  }
  }, asked);
}

// A SYSTEM is a named group of workouts — a programme. "Push Pull Legs" holding
// a Push, a Pull and a Legs workout; "Upper/Lower" holding two. Added 2026-08-17
// because Tim wants several programmes side by side and, later, to be able to
// load somebody else's (docs/vision.md §1.3).
//
// A workout belongs to exactly ONE system. Sharing one workout between two
// programmes sounds useful and is not: editing it in one place would silently
// change the other, and "did my Push day just change because I imported a
// celebrity programme?" is not a question this app should ever raise.
const DEFAULT_SYSTEM_NAME = 'My Workouts';

// In-flight migration, shared by concurrent callers. See ensureSystems().
let systemsMigration = null;

/**
 * ⚠️ THIS ONE SPREADS, AND normalizeWorkout() BELOW DOES NOT — the difference is
 * worth knowing before adding a field to either. A workout's EXERCISES are
 * rebuilt name by name, so a field not listed there is lost on every read; a
 * system's own row is spread whole, so `presetId`, `daysPerWeek` and the rest
 * ride along without being named. Checked before the schedule was added, because
 * a saved plan silently vanishing on read is exactly the failure the warning on
 * normalizeWorkout() describes.
 *
 * `schedule` is nonetheless named here, for the opposite reason: not to KEEP it,
 * but to be able to throw it away. The spread would happily carry a half-written
 * plan, a plan of some third kind, or eleven slots on a seven-day week straight
 * into the view. Destructuring it out and putting back only what
 * normalizeSchedule() accepts means a malformed plan reaches nothing — and
 * `absent` is the shape for "no plan", so a system without one is spread exactly
 * as it was and no screen changes (2026-09-16).
 */
export function normalizeSystem(sys) {
  if (!sys) return sys;
  const { schedule, ...rest } = sys;
  const plan = normalizeSchedule(schedule);
  return {
    ...rest,
    name: (sys.name || '').trim() || 'Untitled program',
    notes: sys.notes || '',
    ...(plan ? { schedule: plan } : {}),
  };
}

/* 🆕 2026-09-27: a rep spec `{lo, hi, plus}` — `plus: true` is "or more" (an
 * AMRAP last set, "5+"). js/set-reps.js owns the shape; this only makes sure
 * the flag survives every read and write here even where normalizeReps()
 * rebuilds the spec from `lo`/`hi`. Padding repeats the last source spec's
 * flag, the same rule normalizeReps pads by. Only `true` is ever written. */
function keepRepPlus(reps, source) {
  if (!Array.isArray(reps) || !Array.isArray(source) || !source.length) return reps;
  return reps.map((spec, i) => {
    const src = source[Math.min(i, source.length - 1)];
    const plus = Boolean(src && typeof src === 'object' && !Array.isArray(src) && src.plus === true);
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return spec;
    const { plus: _drop, ...rest } = spec;
    return plus || spec.plus === true ? { ...rest, plus: true } : rest;
  });
}

// Workouts used to be a bare list of exercise ids. They now carry a planned set
// count and notes per exercise, so older saved workouts are upgraded on read.
export function normalizeWorkout(w) {
  if (!w) return w;
  if (Array.isArray(w.exercises) && w.exercises.length) {
    return {
      ...w,
      isBenchmark: Boolean(w.isBenchmark),
      // ⚠️ This function REBUILDS each exercise field by field rather than
      // spreading it, so anything not named here is silently dropped on every
      // read and write. `group`, `setType` and `drops` (set-types.js) have to
      // be listed or supersets and drop sets would survive exactly until the
      // workout was next loaded. Add a field to the exercise shape, add it here.
      exercises: normalizeGroups(w.exercises.map((e) => {
        const sets = Number(e.sets) > 0 ? Number(e.sets) : DEFAULT_SETS;
        /* ⚠️ RECONCILED AGAINST `sets` ON EVERY READ, not just when the builder
         * writes it. The set count and the percentages are two fields that have
         * to agree, and the only place they cannot drift apart is here — a
         * workout edited on an old build, a restored backup, or a copied
         * programme all arrive through this function. `normalizeTargets` pads
         * and truncates; it returns null for anything it will not vouch for,
         * and null is the default every workout in the app already has. */
        const targets = normalizeTargets(e.targets, sets);
        /* ⚠️ RECONCILED AGAINST `sets` EXACTLY LIKE `targets`, and by the same
         * rules (pad by repeating the last, truncate from the end, drop the
         * whole prescription rather than default a row). Two fields that both
         * have to agree with the set count, reconciled in the one place every
         * read passes through. js/set-reps.js */
        const reps = keepRepPlus(normalizeReps(e.reps, sets), e.reps);
        return {
          exerciseId: e.exerciseId,
          sets,
          notes: e.notes || '',
          ...(targets ? { targets } : {}),
          ...(reps ? { reps } : {}),
          /* ⚠️ `origin` IS THE THIRD FIELD THIS WARNING HAS CAUGHT, and it is
           * the one that would have failed most quietly (2026-09-20). It is
           * what an exercise ARRIVED as when a ready-made programme was copied
           * — the only thing that can tell "the original changed" apart from
           * "you changed it" (js/preset-updates.js). Dropped on read, the
           * update notice would still appear and would then decide every
           * exercise had been edited, so it would offer to change nothing and
           * look like a bug in the comparison rather than a lost field. */
          /* ⚠️ `origin.reps` CARRIES THE SAME SHAPE AND HAD THE SAME BUG.
           * It is a second copy of the prescription as it ARRIVED, so it was a
           * second array-of-arrays in the same document — and a document is
           * rejected whole. Converted here rather than at the one call site
           * that builds it, because `origin` also arrives from rows written
           * before today and from restored backups. js/set-reps.js. */
          ...(e.origin
            ? { origin: Array.isArray(e.origin.reps)
                ? { ...e.origin, reps: normalizeReps(e.origin.reps, e.origin.sets || sets) || undefined }
                : e.origin }
            : {}),
          ...(isNested(e.setType) ? { setType: e.setType, minis: plannedMinis(e) } : {}),
          ...(e.group == null ? {} : { group: e.group }),
        };
      })),
    };
  }
  const ids = Array.isArray(w.exerciseIds) ? w.exerciseIds : [];
  return {
    ...w,
    isBenchmark: Boolean(w.isBenchmark),
    exercises: ids.map((id) => ({ exerciseId: id, sets: DEFAULT_SETS, notes: '' })),
  };
}

/* ------------------------------------------------------------------ *
 * Workout photos — 2026-09-25, docs/onboarding-plan.md part C
 *
 * One picture per session, kept OUT of the session row: the row carries only
 * `photo: {w, h}` (js/photo.js says why), and the picture lives wherever this
 * account's data lives —
 *
 *   cloud  users/{uid}/photos/{sessionId}, readable by exactly the people who
 *          can read the published workout (firestore.rules, `photos`)
 *   local  this browser's IndexedDB. ⚠️ NOT localStorage: at ~200 KB a photo,
 *          two dozen of them would fill the ~5 MB localStorage holds, and a
 *          full localStorage is the one thing that can lose a workout at
 *          Finish (views-session.js finish()).
 *   demo   a Map, gone on reload like the rest of the demo. Nothing uploaded.
 *
 * Reads are cached in memory per page load, keyed by owner and session, so a
 * card scrolled past twice costs one read.
 * ------------------------------------------------------------------ */

const photoCache = new Map();     // 'owner/sid' -> Promise<{url,w,h}|null>
const photoKnown = new Map();     // 'owner/sid' -> {url,w,h}   (resolved, non-null)
const demoPhotos = new Map();     // 'owner/sid' -> {url,w,h}
const localPhotoFallback = new Map();
const photoKey = (sid, owner) => `${owner || 'me'}/${sid}`;

let photoDbPromise = null;
function photoDb() {
  if (photoDbPromise) return photoDbPromise;
  photoDbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) { resolve(null); return; }
      const req = indexedDB.open('ftrack-photos', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('photos');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (_) { resolve(null); }
  });
  return photoDbPromise;
}

/* ⚠️ WITHOUT IndexedDB (a locked-down private window, Node) the photo is held
 * in memory and is gone on reload. The workout itself is unaffected. */
const localPhotos = {
  async run(mode, fn) {
    const db = await photoDb();
    if (!db) return undefined;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', mode);
      const req = fn(tx.objectStore('photos'));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error || new Error('Could not save the photo on this device.'));
      tx.onabort = () => reject(tx.error || new Error('Could not save the photo on this device.'));
    });
  },
  async get(sid) {
    const db = await photoDb();
    if (!db) return localPhotoFallback.get(sid) || null;
    return (await this.run('readonly', (s) => s.get(sid))) || null;
  },
  async put(sid, rec) {
    const db = await photoDb();
    if (!db) { localPhotoFallback.set(sid, rec); return; }
    await this.run('readwrite', (s) => s.put(rec, sid));
  },
  async del(sid) {
    const db = await photoDb();
    if (!db) { localPhotoFallback.delete(sid); return; }
    await this.run('readwrite', (s) => s.delete(sid));
  },
  async keys() {
    const db = await photoDb();
    if (!db) return [...localPhotoFallback.keys()];
    return (await this.run('readonly', (s) => s.getAllKeys())) || [];
  },
};

/* 🔒 2026-10-17 (data-safety audit): Clear all and Restore replace every
 * session, but the pictures live apart from them (users/{uid}/photos/*, this
 * device's IndexedDB), and a friend could still open one by id. Every picture
 * whose workout is no longer in the account goes. Best-effort: the wipe or the
 * restore has already happened and must not be reported as failed over this. */
async function dropOrphanPhotos(keepIds) {
  const keep = new Set((keepIds || []).map(String));
  try {
    const impl = await active();
    if (impl === MemoryBackend) {
      for (const k of [...demoPhotos.keys()]) {
        if (k.startsWith('me/') && !keep.has(k.slice(3))) demoPhotos.delete(k);
      }
    } else {
      for (const sid of await localPhotos.keys().catch(() => [])) {
        if (!keep.has(String(sid))) await localPhotos.del(sid).catch(() => {});
      }
      if (impl !== LocalBackend && impl.deletePhotosExcept) await impl.deletePhotosExcept(keep);
    }
  } catch (err) {
    console.warn('Some workout photos could not be removed.', err);
  }
  photoCache.clear();
  photoKnown.clear();
}

/** After Clear all / Restore: republish the friends/public copy (the boot heal
 * only looks for a copy OLDER than the data, which a wipe never produces) and
 * drop orphaned photos. Never throws. */
async function afterWholesale(keepSessionIds) {
  const work = (async () => {
    if (remoteImpl && !demo.active()) {
      try { await republish(); } catch (err) { console.warn('Could not refresh what friends see.', err); }
    }
    await dropOrphanPhotos(keepSessionIds.filter(Boolean));
  })();
  // With no signal Firestore keeps these writes queued on its own; the screen
  // is not held for longer than this waiting for an answer.
  let timer = null;
  await Promise.race([work, new Promise((r) => { timer = setTimeout(r, 10000); })]);
  clearTimeout(timer);
}

/** A stored/received record → `{url, w, h}` or null. Both ends validate. */
function cleanPhoto(rec) {
  if (!rec) return null;
  const url = safePhoto(rec.url || rec.image);
  const size = safePhotoSize(rec);
  return url && size ? { url, ...size } : null;
}

/**
 * Put a picture in the read cache without a read — for a screen that already
 * holds it (the one just picked). Also how a screenshot script shows a photo
 * on a demo friend's card, since the demo cannot upload anything.
 */
export function primePhoto(sessionId, ownerUid, rec) {
  const clean = cleanPhoto(rec);
  if (!sessionId || !clean) return null;
  const key = photoKey(sessionId, ownerUid);
  photoKnown.set(key, clean);
  photoCache.set(key, Promise.resolve(clean));
  if (demo.active() && ownerUid) demoPhotos.set(key, clean);
  return clean;
}

/** The cached picture, if one has already arrived — synchronous, no read. */
export function knownPhoto(sessionId, ownerUid = null) {
  return photoKnown.get(photoKey(sessionId, ownerUid)) || null;
}

/* ------------------------------------------------------------------ *
 * Public API
 * ------------------------------------------------------------------ */

export const store = {
  /* --- exercises --- */

  async getExercises() {
    const custom = await readCached('customExercises');
    return [...BUILT_IN_EXERCISES, ...custom];
  },

  async getExerciseMap() {
    const all = await this.getExercises();
    return new Map(all.map((e) => [e.id, e]));
  },

  async addCustomExercise(ex) {
    await rmw('customExercises', (rows) => [...rows, ex]);
    return ex;
  },

  async deleteCustomExercise(id) {
    await rmw('customExercises', (rows) => rows.filter((r) => r.id !== id));
  },

  /* --- workout systems --- */

  // Every workout must end up in a system, including the ones saved before
  // systems existed. This is the migration, and it is idempotent: it only
  // writes when it finds a workout without a systemId, which after the first
  // run is never. Done here rather than on read of a single workout so that a
  // half-migrated state cannot exist.
  // ⚠️ SINGLE-FLIGHT, and that is not an optimisation. Read-modify-write on two
  // collections is not atomic, so two callers running this at once each read
  // "no systems", each created one, and the second write clobbered the first —
  // leaving the systems list pointing at a row that no longer existed and every
  // workout stamped with a dead id. It presented as an empty system list and a
  // "Not found" the moment you tapped it. Concurrent callers now share one run.
  //
  // WorkoutsView asking for systems and workouts in the same Promise.all is
  // exactly that case, and is a completely reasonable thing for a view to do.
  ensureSystems() {
    if (systemsMigration) return systemsMigration;
    systemsMigration = (async () => {
      // ⚠️ THE CHECK READS THROUGH THE CACHE; THE FIX-UP DOES NOT.
      //
      // This runs on every getSystems() and every getWorkouts(), and it used to
      // cost TWO backend reads each time to re-answer a question that is
      // settled for good on almost every account — on Firestore that is two
      // network round trips on the Workouts tab, every visit. Measured
      // 2026-08-22 while working out why the nav bar felt laggy.
      //
      // ⚠️ A LATCH WAS THE WRONG FIX and the tests said so immediately. "No
      // orphans, so never check again" is true of a running app and false of
      // anything that can put old-shape rows back underneath it — a restored
      // backup, a different account, a test seeding localStorage directly. The
      // cache is the honest version of the same saving: it makes the check
      // cheap without ever claiming the answer cannot change.
      const [systems, workouts] = await Promise.all([
        readCached('systems'), readCached('workouts'),
      ]);
      if (!workouts.some((w) => !w.systemId)) return systems.map(normalizeSystem);

      // ⚠️ From here it is a READ-MODIFY-WRITE, so it re-reads the real thing.
      // Rewriting a whole collection from a cached copy is how a change made
      // somewhere else gets erased. Queued with every other systems/workouts
      // mutation (2026-10-17).
      return inQueue(['systems', 'workouts'], async (by) => {
      const [freshSystems, freshWorkouts] = await Promise.all([
        backend.read('systems'), backend.read('workouts'),
      ]);
      if (!freshWorkouts.some((w) => !w.systemId)) return freshSystems.map(normalizeSystem);
      const systemsRows = freshSystems;

      // ⚠️ Never a programme copied from Explore (2026-09-23): an orphan is the user's own
      // workout, and filing it into somebody else's split is a change nobody asked for.
      let home = systemsRows.find((s) => !s.presetId);
      if (!home) {
        const now = new Date().toISOString();
        home = { id: uid('sys'), name: DEFAULT_SYSTEM_NAME, notes: '', createdAt: now, updatedAt: now };
        systemsRows.push(home);
        await backend.write('systems', systemsRows, { by });
      }

      /* 🚨 RE-READ IMMEDIATELY BEFORE THE WRITE, 2026-09-27 — this used to
       * stamp a list captured several awaits ago and write the WHOLE collection
       * back from it.
       *
       * That is a lost update, and the rows it loses are rows nobody here ever
       * looked at. `addPresetSystem()` is fourteen sequential round trips on
       * Firestore, and this function runs on every `getWorkouts()` and every
       * `getSystems()` — including the ones a re-render fires. So a fix-up that
       * began before a programme was copied could finish after it and replace
       * six freshly-written workouts with a snapshot that predates them.
       *
       * 🛑 NEITHER GUARD CATCHES IT: the zero-guard in `write()` only refuses an
       * EMPTY list, and the mass-delete guard is in the sharded backend, which
       * `workouts` does not use. A write that silently drops six rows out of
       * many is invisible to both.
       *
       * Re-reading here does not make it atomic — nothing in this store is —
       * but it narrows the window from "the whole of an add" to two adjacent
       * statements, and it means the list written back contains whatever else
       * landed in the meantime. */
      const workoutsRows = await backend.read('workouts');
      const orphans = workoutsRows.filter((w) => !w.systemId);
      if (!orphans.length) return systemsRows.map(normalizeSystem);
      for (const w of orphans) w.systemId = home.id;
      await backend.write('workouts', workoutsRows, { by });
      return systemsRows.map(normalizeSystem);
      });
    })();
    // Cleared once settled, so a later call re-checks. After the first run there
    // are no orphans left, so re-checking costs two reads and writes nothing.
    systemsMigration.finally(() => { systemsMigration = null; });
    return systemsMigration;
  },

  async getSystems() {
    const systems = await this.ensureSystems();
    return systems.sort((a, b) => a.name.localeCompare(b.name));
  },

  async getSystem(id) {
    const rows = await this.ensureSystems();
    const row = rows.find((r) => r.id === id);
    return row ? normalizeSystem(row) : null;
  },

  /* ── WHICH PROGRAMME AM I RUNNING ────────────────────────────────────────
   * 2026-09-19, Tim: *"make the user pick a 'current system' and then the main
   * display inside the workouts [tab is] the details inside that system … inside
   * the weightlifting category in record, it will show you just the workouts
   * inside your current system, not the details of the other ones."*
   *
   * 🚨 IT IS DERIVED WHEN IT HAS NOT BEEN CHOSEN, AND THAT IS THE WHOLE
   * DIFFICULTY OF THE FEATURE. Every account that exists today has no
   * `currentSystemId`, so a screen that demanded a pick before it showed
   * anything would put a wall in front of everybody's existing programme on the
   * first load after this deploys — which is D8 and D9 in one move, and exactly
   * the shape the first-run work spent 2026-08-21 taking out. An explicit choice
   * wins; with none, the app READS one out of the training rather than asking.
   *
   * ⚠️ DERIVING IS NOT CHOOSING, SO THIS NEVER WRITES THE POINTER. A guess saved
   * on read is indistinguishable from a decision a week later, and whichever
   * screen happened to open first would have pinned it. `setCurrentSystem()` is
   * the only thing in this store that writes the field — including
   * `deleteSystem()`, which clears it through that function rather than reaching
   * for `saveSettings` itself, so this sentence stays true as written.
   *
   * ⚠️ A DANGLING ID FALLS THROUGH RATHER THAN THROWING. deleteSystem() clears
   * the pointer, so this should not normally happen — but a restored backup and
   * a second device that deleted the system are both real, and "a foreign key is
   * only valid while the rest of that set still exists" is a lesson this project
   * has already paid for once (dropOrphanGroups).
   *
   * `pre` lets a caller that has already loaded these hand them over. Record
   * reads all three anyway, and re-reading them here would be three collection
   * reads to answer a question the screen has the answer to in its hand.
   */
  async currentSystem(pre = {}) {
    const systems = pre.systems || await this.getSystems();
    if (!systems.length) return null;

    const settings = await this.getSettings();
    const chosen = systems.find((s) => s.id === settings.currentSystemId);
    if (chosen) return chosen;

    /* No choice on record. The most recent thing actually TRAINED is the best
     * answer available, and it is the same one suggestNext() reaches for — so
     * the tab, the Record picker and the rotation cannot disagree about which
     * programme is in play while nobody has said. */
    const workouts = pre.workouts || await this.getWorkouts();
    const sessions = pre.sessions || await this.getSessions();
    const byId = new Map(workouts.map((w) => [w.id, w]));
    const ordered = [...sessions]
      .filter((s) => s && s.date)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    for (const s of ordered) {
      const w = byId.get(s.workoutId);
      const sys = w && systems.find((x) => x.id === w.systemId);
      if (sys) return sys;
    }

    /* Nothing trained yet. A programme with workouts in it beats an empty one:
     * landing somebody on the migrated "My Workouts" holding nothing, while the
     * Push Pull Legs they just copied sits one tap away behind a switcher, is
     * the worst of the guesses available here. */
    return systems.find((s) => workouts.some((w) => w.systemId === s.id)) || systems[0];
  },

  // The only writer of the pointer. `null` puts the account back on the derived
  // answer rather than on no programme at all — there is no "no current system"
  // state to be in while any system exists, and inventing one would give every
  // screen a blank to render that the data does not have.
  async setCurrentSystem(id) {
    return this.saveSettings({ currentSystemId: id || null });
  },

  async saveSystem(sys) {
    const row = { ...normalizeSystem(sys), updatedAt: new Date().toISOString() };
    if (!row.id) row.id = uid('sys');
    if (!row.createdAt) row.createdAt = row.updatedAt;
    await rmw('systems', (rows) => upsert(rows, row));
    return row;
  },

  // Deleting a system deletes the workouts inside it — they belong to it and
  // there is nowhere else for them to live. Sessions already RECORDED are not
  // touched: history is a record of what happened and does not become untrue
  // because the plan behind it was thrown away.
  async deleteSystem(id) {
    await inQueue(['systems', 'workouts'], async (by) => {
      const [systems, workouts] = await Promise.all([
        backend.read('systems'), backend.read('workouts'),
      ]);
      // ⚠️ `wholesale`: deleting the only system legitimately empties `workouts`,
      // and the zero-guard would otherwise refuse a flow the user just confirmed
      // on a screen that names what it deletes. The rows really were read first.
      await backend.write('workouts', workouts.filter((w) => w.systemId !== id),
        { wholesale: true, from: workouts, by });
      await backend.write('systems', systems.filter((r) => r.id !== id),
        { wholesale: true, from: systems, by });
    });

    /* ⚠️ The current-system pointer goes with it. currentSystem() tolerates a
     * dangling id and falls back, so this is not a guard against a crash — it is
     * that a pointer at something deleted is a fact which stopped being true.
     * Left in place, the fallback silently owns the answer while a stale id sits
     * in `settings` looking authoritative, and the next person to read the row
     * has no way to tell a real choice from a dead one.
     *
     * ⚠️ THROUGH `setCurrentSystem()`, NOT `saveSettings()` DIRECTLY, and that is
     * the point rather than a style preference: currentSystem()'s header claims
     * one writer, and a second one here would make that claim false the day it
     * was written. It is also what makes the `null` branch of setCurrentSystem
     * reachable — a branch nothing can reach is a branch nothing tests. */
    const settings = await backend.read('settings').then((r) => r[0] || {});
    if (settings.currentSystemId === id) await this.setCurrentSystem(null);
  },

  /**
   * Copy a ready-made system into this account.
   *
   * A COPY, not a reference. Once added it is the user's: they can rename it,
   * change the exercises, delete a workout. The alternative — keeping it linked
   * to the original — means their programme could change under them when the
   * app updates, which is exactly the surprise a training plan must never spring.
   *
   * `presetId` is kept so the browse screen can say "already added", and so a
   * future update could offer a fresh copy rather than silently rewriting one.
   *
   * Exercises are matched BY NAME. Anything that does not resolve is skipped
   * rather than written as a dangling id, and the count of what was skipped is
   * returned so the caller can be honest about it. In practice a test asserts
   * every preset name resolves, so this is a belt-and-braces path.
   */
  async addPresetSystem(preset) {
    if (!preset || !Array.isArray(preset.workouts)) throw new Error('Not a system');
    const exMap = await this.getExerciseMap();
    const byName = new Map([...exMap.values()].map((e) => [e.name, e]));

    const system = await this.saveSystem({
      name: preset.name,
      notes: preset.notes || preset.summary || '',
      presetId: preset.id,
      /* 🆕 WHICH VERSION OF IT THEY TOOK — 2026-09-20, and it is what makes
       * "the original changed" answerable at all. A copy that knows it came
       * from version 2 can be told version 3 exists; a copy that does not know
       * can only be shown a content comparison it cannot vouch for, which is
       * the weaker path js/preset-updates.js falls back to for every copy made
       * before today. */
      presetVersion: presetVersionOf(preset),
      author: preset.author || null,
      sourceName: preset.sourceName || null,
      sourceUrl: preset.sourceUrl || null,
      // ⚠️ HOW OFTEN IT IS MEANT TO BE TRAINED HAS TO COME WITH IT.
      // Without these three the copy rates DIFFERENTLY from the original the
      // moment it lands in your library — Push Pull Legs is three workouts
      // trained six days a week, so dropping `daysPerWeek` made the copy look
      // like a three-day programme and score well below the version on the
      // Explore screen. Tim spotted exactly that. The rating is only allowed to
      // change once there is real history saying it should.
      daysPerWeek: preset.daysPerWeek || null,
      cycleDays: preset.cycleDays || null,
      minutes: preset.minutes || null,
    });

    const { skipped } = await this.copyPresetWorkouts(preset, system.id);

    /* 🆕 THE PLAN COMES WITH IT — 2026-09-24. Its slots name workouts by preset
     * `key`, so it can only be written once the copies exist and have ids. A
     * key whose workout was skipped becomes an empty slot, never a dangling id.
     * Display-only, like every plan. */
    const { presetPlan } = await import('./preset-systems.js');
    const plan = presetPlan(preset);
    if (plan) {
      const idByKey = new Map((await this.getWorkouts(system.id))
        .filter((w) => w.presetKey).map((w) => [w.presetKey, w.id]));
      const slots = plan.slots.map((s) => (s === 'rest' ? 'rest' : idByKey.get(s) || null));
      return { system: await this.saveSystem({ ...system, schedule: { kind: plan.kind, slots } }), skipped };
    }
    return { system, skipped };
  },

  /**
   * A ready-made programme's workouts, written into one of this account's
   * systems. Shared by adding a programme and by restoring one whose workouts
   * never arrived — one loop, so the two cannot disagree about what a copied
   * exercise carries (the loop below names every field by hand, and a second
   * copy of it would be a second place to forget one).
   */
  async copyPresetWorkouts(preset, systemId) {
    const exMap = await this.getExerciseMap();
    const byName = new Map([...exMap.values()].map((e) => [e.name, e]));
    let skipped = 0;
    let written = 0;
    let order = 0;
    for (const w of preset.workouts) {
      const exercises = [];
      for (const item of w.exercises || []) {
        const ex = byName.get(item.name);
        if (!ex) { skipped++; continue; }
        const sets = Number(item.sets) > 0 ? Number(item.sets) : DEFAULT_SETS;
        const targets = normalizeTargets(item.targets, sets);
        /* ⚠️ THE SECOND PLACE `reps` HAS TO BE NAMED, for the same reason the
         * line above it exists: this loop rebuilds each exercise field by
         * field, so a rep prescription on a preset would be dropped in silence
         * on the way into somebody's account and the programme would arrive
         * looking as though its author never said how many reps to do — which
         * is, for Nippard's, almost the whole of what he did say. */
        const reps = expandRepSpec(item.reps, sets);
        exercises.push({
          exerciseId: ex.id,
          sets,
          notes: item.notes || '',
          // A preset that says "supersetted with the next one" has to arrive
          // that way, or copying somebody's programme quietly flattens it —
          // which is the whole complaint docs/vision.md §1.5 was written about.
          ...(isNested(item.setType) ? { setType: item.setType, minis: plannedMinis(item) } : {}),
          ...(item.group == null ? {} : { group: item.group }),
          /* ⚠️ THE SECOND PLACE `targets` HAS TO BE NAMED, and this loop is the
           * same trap normalizeWorkout() carries: it rebuilds each exercise
           * field by field, so a prescription on a preset would be dropped in
           * silence on the way into somebody's account and the workout would
           * arrive looking as though it never had one. Reconciled against the
           * set count here too, because `sets` above can fall back to
           * DEFAULT_SETS and a list that no longer matches it is exactly what
           * normalizeTargets() refuses. */
          ...(targets ? { targets } : {}),
          ...(reps ? { reps } : {}),
          /* 🆕 WHAT IT ARRIVED AS — 2026-09-20. Three fields written twice, on
           * purpose: `origin` is never read by any screen and exists only so
           * that a later version of the original can be compared against what
           * this row was on the day it was copied, rather than against what the
           * user has since made of it. Without it the two are indistinguishable
           * and the only safe update is no update. js/preset-updates.js. */
          origin: {
            sets, notes: item.notes || '',
            ...(targets ? { targets } : {}),
            ...(reps ? { reps } : {}),
          },
        });
      }
      if (!exercises.length) continue;
      // ⚠️ `order` is what stops a programme arriving shuffled. Workouts sort by
      // name otherwise, which is harmless for a list somebody typed themselves
      // and wrong for a programme: Thurston's week came out Arms, Back, Chest,
      // Conditioning, Legs, Shoulders, and "Upper A, Lower A, Upper B, Lower B"
      // came out with both Lowers first — reversing the two things the notes
      // tell you to alternate. Caught by driving the real Add button.
      /* 🆕 `presetKey` — 2026-09-20. WHICH workout of the original this is, by a
       * key rather than by its name, so that renaming a workout in a preset
       * does not orphan every copy of it already in somebody's account. It
       * rides through normalizeWorkout() on the top-level spread rather than
       * being named there, which is the difference that function's own header
       * describes: the workout row spreads, its EXERCISES are rebuilt. */
      await this.saveWorkout({
        name: w.name, systemId, exercises, order: order++,
        ...(w.key ? { presetKey: w.key } : {}),
      });
      written++;
    }

    return { skipped, written };
  },

  /**
   * Put a copied programme's workouts back, when the copy arrived without them.
   *
   * 🚨 WHY THIS EXISTS — Tim, 2026-09-27, after a real pull day: *"The jeff
   * nippard ultimate ppl workout still doesn't have any workouts inside of it
   * … I have it as my main and couldn't do my pull workout because of it."*
   * Until that day a rep prescription was stored as an array of arrays, which
   * Firestore refuses, so every cloud copy of a programme with prescriptions
   * landed its system row and none of its workouts (js/set-reps.js). Fixing the
   * shape made NEW copies work and did nothing for the ones already sitting
   * empty in people's accounts — including his, set as current.
   *
   * ⚠️ IT REFILLS THE SAME SYSTEM rather than making a new one, because that
   * row is what he chose: it is his current programme, and a fresh copy would
   * leave a dead namesake behind and move him off it.
   *
   * 🛑 IT REFUSES IF THE PROGRAMME HAS ANY WORKOUTS, and it asks the BACKEND,
   * not the cache. The whole danger of a restore is a second copy of every
   * workout, and a stale cache reading zero while the server holds six is
   * exactly the failure `writeGeneration` exists for — so this is the one
   * question in the store that must never be answered from memory.
   */
  async restorePresetWorkouts(systemId) {
    const system = await this.getSystem(systemId);
    if (!system || !system.presetId) {
      throw new Error('This program was not copied from a ready-made one.');
    }
    const inside = (await backend.read('workouts')).filter((w) => w.systemId === systemId);
    if (inside.length) throw new Error('This program already has workouts in it.');
    const { presetById } = await import('./preset-systems.js');
    const preset = presetById(system.presetId);
    if (!preset) throw new Error('The ready-made program it came from no longer exists.');
    return this.copyPresetWorkouts(preset, systemId);
  },

  /**
   * Has the ready-made programme this system was copied from changed since?
   *
   * Returns null — meaning "nothing to say" — for every system the user typed
   * themselves, and for every copy already at the current version. That null is
   * the common case by a long way and it is why this is cheap enough to run on
   * the Workouts tab: a stamped copy is answered by comparing two integers.
   *
   * ⚠️ THE PRESETS ARE IMPORTED LAZILY, as they are everywhere else in this
   * file's callers — `preset-systems.js` is a large data module and the Workouts
   * tab should not pay for it on a system that has no `presetId` at all.
   */
  async presetUpdateFor(system, workouts) {
    if (!system || !system.presetId) return null;
    const { presetById } = await import('./preset-systems.js');
    const preset = presetById(system.presetId);
    if (!preset) return null;
    const rows = workouts || await this.getWorkouts();
    const exMap = await this.getExerciseMap();
    const byName = new Map([...exMap.values()].map((e) => [e.name, e]));
    return presetUpdatePlan({ preset, system, workouts: rows, byName });
  },

  /**
   * Take the safe half of an update.
   *
   * 🛑 ONLY the rows the plan marked 'ready' — an exercise the user has edited
   * is left exactly as it is, and nothing is ever deleted. What that means in
   * practice is that pressing this button can add and can raise, and can never
   * lose you anything, which is the property that makes it safe to offer at all.
   *
   * Returns what was done, so the screen can say it in numbers rather than
   * claiming success in general terms.
   */
  async applyPresetUpdate(systemId) {
    const [systems, allWorkouts] = await Promise.all([this.getSystems(), this.getWorkouts()]);
    const system = systems.find((s) => s.id === systemId);
    if (!system) throw new Error('No such program');
    const plan = await this.presetUpdateFor(system, allWorkouts);
    if (!plan) return { changed: 0, created: 0, left: 0 };

    const { presetById } = await import('./preset-systems.js');
    const preset = presetById(system.presetId);
    const exMap = await this.getExerciseMap();
    const byName = new Map([...exMap.values()].map((e) => [e.name, e]));
    const { workouts, creates } = applyPresetPlan({ plan, preset, workouts: allWorkouts, byName });

    for (const row of workouts) await this.saveWorkout(row);

    /* ⚠️ A NEW WORKOUT GOES ON THE END, and `order` is why it has to be said:
     * a copied programme carries the position the author gave each workout, and
     * a row saved without one sorts alphabetically among rows that do not. The
     * highest order already in the system plus one keeps the programme in the
     * shape it arrived in. */
    let order = allWorkouts
      .filter((w) => w.systemId === system.id)
      .reduce((max, w) => Math.max(max, Number(w.order) || 0), 0);
    for (const w of creates) {
      await this.saveWorkout({ ...w, systemId: system.id, order: ++order });
    }

    /* 🚨 THE VERSION IS STAMPED FORWARD EVEN THOUGH SOME ROWS WERE LEFT ALONE,
     * and that is deliberate rather than an oversight. The alternative — hold
     * the old version until every last change is taken — means somebody who has
     * edited one exercise is asked about the same update on every visit, for
     * ever, with no way to say "I have seen this". The user was shown what was
     * skipped and why at the moment it was skipped; re-asking is nagging, not
     * honesty. Their edited rows still carry their old `origin`, so a LATER
     * version can still tell what they changed. */
    await this.saveSystem({ ...system, presetVersion: plan.toVersion });

    return {
      changed: workouts.length,
      created: creates.length,
      left: plan.changes.filter((c) => c.status !== 'ready').length,
    };
  },

  // Which ready-made systems this account already holds a copy of.
  async addedPresetIds() {
    const rows = await backend.read('systems');
    return new Set(rows.map((r) => r.presetId).filter(Boolean));
  },

  /* --- workout templates --- */

  /**
   * Workouts, in the order they should be READ rather than the order they were
   * written.
   *
   * A workout copied from a ready-made system carries an `order` — the position
   * it had in the programme, which is information the author put there and
   * alphabetising throws away. A workout the user typed has none, because there
   * is no meaningful order to a list you wrote yourself, and those stay
   * alphabetical so they are findable.
   *
   * Ordered ones come first. That is deliberate: add your own workout to a
   * copied programme and it lands at the end, rather than wedging itself into
   * the middle of somebody's split because of its initial letter.
   */
  async getWorkouts(systemId) {
    await this.ensureSystems();
    const rows = await readCached('workouts');
    const all = rows.map(normalizeWorkout).sort((a, b) => {
      const ao = Number.isFinite(a.order) ? a.order : Infinity;
      const bo = Number.isFinite(b.order) ? b.order : Infinity;
      return ao !== bo ? ao - bo : a.name.localeCompare(b.name);
    });
    return systemId ? all.filter((w) => w.systemId === systemId) : all;
  },

  async getWorkout(id) {
    const rows = await readCached('workouts');
    const row = rows.find((r) => r.id === id);
    return row ? normalizeWorkout(row) : null;
  },

  async saveWorkout(workout) {
    const row = { ...normalizeWorkout(workout), updatedAt: new Date().toISOString() };
    delete row.exerciseIds; // superseded by `exercises`
    if (!row.id) row.id = uid('w');
    if (!row.createdAt) row.createdAt = row.updatedAt;
    await rmw('workouts', (rows) => upsert(rows, row));
    return row;
  },

  /**
   * ⚠️ AND IT EMPTIES ANY PLAN SLOT THAT NAMED IT — 2026-09-16.
   *
   * A system's schedule holds workout IDs, and this is the one call that can
   * make one of them dangle. It is the same lesson dropOrphanGroups() paid for
   * in js/set-types.js: a foreign key into a set of rows is only valid while the
   * rest of that set still exists, and nothing else in this store was going to
   * notice. Repaired at the point of damage rather than patched over on read,
   * because a plan that still names a deleted workout is wrong on disk, not just
   * wrong on screen — a backup taken afterwards would carry the dangling id.
   *
   * ⚠️ EMPTIED, NOT RESTED. See the note on REST in js/schedule.js: the user
   * planned something there and it is gone, which is not them choosing a rest
   * day. The boxes draw it as unset and they can say what they meant.
   *
   * ⚠️ Reads fresh, per §0.12 — this is a mutation doing read-modify-write on
   * two collections, and a cached copy of `systems` would put back whatever was
   * saved elsewhere since. Systems are only written when a slot actually
   * changed, so the ordinary delete still costs one write.
   *
   * 🛑 deleteSystem() needs none of this: it takes the schedule down with the
   * row that holds it, and D22 means no OTHER system's plan could name a workout
   * that lived in this one.
   */
  async deleteWorkout(id) {
    return inQueue(['systems', 'workouts'], async (by) => {
    const [rows, systems] = await Promise.all([
      backend.read('workouts'), backend.read('systems'),
    ]);
    const left = rows.filter((r) => r.id !== id);
    await backend.write('workouts', left, { from: rows, by });

    const live = new Set(left.map((r) => r.id));
    let touched = false;
    const repaired = systems.map((s) => {
      if (!s || !s.schedule) return s;
      const { schedule, dropped } = pruneSchedule(s.schedule, live);
      if (!dropped) return s;
      touched = true;
      return { ...s, schedule, updatedAt: new Date().toISOString() };
    });
    if (touched) await backend.write('systems', repaired, { from: systems, by });
    });
  },

  /* --- completed sessions --- */

  async getSessions() {
    const rows = await readCached('sessions');
    return rows.sort((a, b) => b.date.localeCompare(a.date));
  },

  async getSession(id) {
    const rows = await readCached('sessions');
    return rows.find((r) => r.id === id) || null;
  },

  async saveSession(session) {
    const row = normalizeSession({ ...session });
    if (!row.id) row.id = uid('s');
    // updatedAt on every save (wave 4): an edit must beat the older copy on
    // another device or in the cloud, and createdAt never moves.
    row.updatedAt = new Date().toISOString();
    if (!row.createdAt) row.createdAt = row.updatedAt;
    const by = accountNow();
    savesOpen++;
    try {
      // Queued (2026-10-17): see inQueue() for the workout this used to lose.
      await rmw('sessions', (rows) => upsert(rows, row), { by });
      // Benchmarks derived from this session are rebuilt from scratch every save,
      // so editing the date, changing a set or clearing the flag can never leave a
      // stale benchmark behind pointing at a day the workout is no longer on.
      await syncSessionBenchmarks(row, by);
    } finally { savesOpen--; }
    // Friends' copies follow the data — see schedulePublish() for the Autumn
    // incident that made this line exist.
    schedulePublish();
    return row;
  },

  /** How many cloud writes are saved on this phone but not yet uploaded (no
   * signal). 0 off the cloud. See commitOrQueue() in firebase-backend.js. */
  queuedWrites() {
    try { return remoteImpl && remoteImpl.queuedWrites ? remoteImpl.queuedWrites() : 0; }
    catch (_) { return 0; }
  },

  async deleteSession(id) {
    const by = accountNow();
    savesOpen++;
    try {
      await rmw('sessions', (rows) => rows.filter((r) => r.id !== id), { by });
      await dropSessionBenchmarks(id, by);
      // Its photo goes with it (2026-09-25). Best-effort: the workout is already
      // gone, and a photo that failed to delete is unreachable from any card.
      await this.deletePhoto(id).catch(() => {});
    } finally { savesOpen--; }
    schedulePublish();
  },

  /* --- workout photos (see "Workout photos" above the store) --- */

  /**
   * Store the one picture for one of MY sessions. `photo` is `{url, w, h}` as
   * js/photo.js shrinkPhoto() returns it. The session row's `photo: {w, h}` is
   * the caller's to write — this stores the picture only.
   */
  async savePhoto(sessionId, photo) {
    const rec = cleanPhoto(photo);
    if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 80 || !rec) {
      throw new Error('That photo cannot be saved.');
    }
    const key = photoKey(sessionId, null);
    const impl = await active();
    if (impl === MemoryBackend) demoPhotos.set(key, rec);
    else if (impl === LocalBackend) await localPhotos.put(sessionId, rec);
    else await impl.writePhoto(sessionId, { image: rec.url, w: rec.w, h: rec.h });
    photoKnown.set(key, rec);
    photoCache.set(key, Promise.resolve(rec));
    return rec;
  },

  /**
   * The picture for a session, or null. `ownerUid` null means mine. Cached per
   * page load; a refused or missing read is null, never an error.
   */
  photoFor(sessionId, ownerUid = null) {
    if (!sessionId) return Promise.resolve(null);
    const key = photoKey(sessionId, ownerUid);
    if (photoCache.has(key)) return photoCache.get(key);
    const p = (async () => {
      const impl = await active();
      let rec = null;
      if (impl === MemoryBackend) {
        rec = demoPhotos.get(key) || null;
      } else if (impl === LocalBackend) {
        // No cloud: only my own pictures exist on this device.
        if (!ownerUid) rec = await localPhotos.get(sessionId);
      } else {
        const owner = ownerUid || impl.currentUid();
        if (owner) rec = await impl.readPhoto(owner, sessionId);
        // A photo taken while this account was on this device only (before
        // sign-up, or while the cloud was unreachable) is still here.
        if (!rec && !ownerUid) rec = await localPhotos.get(sessionId).catch(() => null);
      }
      const clean = cleanPhoto(rec);
      if (clean) photoKnown.set(key, clean);
      return clean;
    })().catch(() => null);
    photoCache.set(key, p);
    // A failed read is not remembered as "no photo" for the whole visit.
    p.then((v) => { if (!v && photoCache.get(key) === p) photoCache.delete(key); });
    return p;
  },

  /** Remove the picture for one of MY sessions. Missing is fine. */
  async deletePhoto(sessionId) {
    if (!sessionId) return;
    const key = photoKey(sessionId, null);
    photoKnown.delete(key);
    photoCache.set(key, Promise.resolve(null));
    const impl = await active();
    if (impl === MemoryBackend) { demoPhotos.delete(key); return; }
    await localPhotos.del(sessionId).catch(() => {});
    if (impl !== LocalBackend) await impl.deletePhoto(sessionId);
  },

  /* --- guest sessions ---
   *
   * A GUEST is a name with no account — Tim's friend who could not sign in.
   * The recorder's phone runs the workout for both of them, and the guest's
   * half is saved HERE, in the recorder's own data (Open work 0e, guest half).
   *
   * ⚠️ A SEPARATE COLLECTION, not a flag on `sessions`, and that is the
   * load-bearing choice. Everything that reads sessions — the muscle map, the
   * charts, weekly volume, the published social projection, progression —
   * would need a filter it could forget, and one forgotten filter counts a
   * guest's training as the owner's, publishes it to the owner's friends, and
   * moves the owner's suggestions. A collection nothing else reads cannot be
   * mis-counted by code that has never heard of it.
   *
   * Rows are session-shaped plus `guestName`, so historyFor() and the day
   * view can read them with the machinery sessions already have. No
   * isBenchmark and no derived benchmarks: a benchmark is a claim filed into
   * the OWNER's history, and none of this is the owner's training.
   */

  async getGuestSessions() {
    const rows = await readCached('guestSessions');
    return rows.sort((a, b) => b.date.localeCompare(a.date));
  },

  async saveGuestSession(session) {
    const row = { ...session };
    if (!row.id) row.id = uid('g');
    row.updatedAt = new Date().toISOString();
    if (!row.createdAt) row.createdAt = row.updatedAt;
    await rmw('guestSessions', (rows) => upsert(rows, row));
    return row;
  },

  async deleteGuestSession(id) {
    await rmw('guestSessions', (rows) => rows.filter((r) => r.id !== id));
  },

  /* --- people: the roster you record for ---
   *
   * Tim, 2026-08-29: *"if you do create a new person to your account, save them
   * as an identity so you don't have to recreate the same person over and over
   * again each time you add them to a workout."*
   *
   * ⚠️ THIS HOLDS INVENTED PEOPLE ONLY — the training partner with no account.
   * A FRIEND is never copied in here: they come live off the friends list every
   * time, because a saved copy of somebody's name is a copy that goes stale the
   * day they rename themselves, and their uid already identifies them perfectly.
   * Two sources in the picker is the honest shape; one source with a stale half
   * is not.
   *
   * ⚠️ AN IDENTITY IS NOT A RECORD OF TRAINING. Deleting a person deletes the
   * name off the roster and NOTHING else — every session recorded for them stays
   * in `guestSessions` and on the calendar, because it is a record of work that
   * was really done and does not become untrue when the label is thrown away.
   * Same argument D22 makes about deleting a system.
   *
   * Person  id, name, createdAt, lastUsedAt
   */

  /** Most recently recorded-for first, so the picker's top row is the likely one. */
  async getPeople() {
    const rows = await readCached('people');
    return rows.slice().sort((a, b) =>
      String(b.lastUsedAt || b.createdAt || '').localeCompare(String(a.lastUsedAt || a.createdAt || '')));
  },

  /**
   * ⚠️ IDEMPOTENT BY NAME when no id is given — adding "Alex" twice returns the
   * SAME identity rather than a second one.
   *
   * The guard lives here rather than at the call site on purpose. A
   * check-then-create in the view fixes today's caller and nothing about the
   * next one, and the failure it prevents is not loud: two "Alex" rows in the
   * picker, each holding half his training, with no way to tell them apart.
   * The same argument associateLabels() makes about guarding at call sites.
   *
   * Renaming is still possible — pass the id, and the name goes wherever you
   * put it.
   */
  async savePerson(person) {
    const row = { ...person };
    row.name = String(row.name || '').trim().slice(0, 40);
    if (!row.name) throw new Error('Give them a name first.');
    let found = null;
    await rmw('people', (rows) => {
      if (!row.id) {
        const key = row.name.toLowerCase();
        found = rows.find((r) => String(r.name || '').trim().toLowerCase() === key) || null;
        if (found) return undefined;
        row.id = uid('p');
      }
      row.updatedAt = new Date().toISOString();
      if (!row.createdAt) row.createdAt = row.updatedAt;
      return upsert(rows, row);
    });
    return found || row;
  },

  /**
   * Stamp everybody who was in a session, in ONE read-modify-write.
   *
   * ⚠️ One write, not one per person, and that is not tidiness: finish() calls
   * this with everybody in the workout, and a loop over savePerson() would be N
   * full reads and writes of the collection with N chances to be interrupted
   * half-way. The same argument importRows() makes.
   */
  async touchPeople(ids, at) {
    const want = new Set((Array.isArray(ids) ? ids : []).filter(Boolean));
    if (!want.size) return 0;
    const stamp = at || new Date().toISOString();
    let hit = 0;
    await rmw('people', (rows) => {
      const next = rows.map((r) => {
        if (!want.has(r.id)) return r;
        hit++;
        return { ...r, lastUsedAt: stamp, updatedAt: new Date().toISOString() };
      });
      return hit ? next : undefined;
    });
    return hit;
  },

  /** Forget the name. Never the training — see the note above. */
  async deletePerson(id) {
    await rmw('people', (rows) => rows.filter((r) => r.id !== id));
  },

  /* --- benchmarks --- */

  /**
   * Every set of every exercise a benchmark workout records, reduced to the one
   * that counts. See pickBenchmarkSet for how "counts" is decided.
   */
  async getBenchmarks() {
    const rows = await readCached('benchmarks');
    return rows.sort((a, b) => b.date.localeCompare(a.date));
  },

  async saveBenchmark(mark) {
    const row = { ...mark };
    if (!row.id) row.id = uid('b');
    row.updatedAt = new Date().toISOString();
    if (!row.createdAt) row.createdAt = row.updatedAt;
    await rmw('benchmarks', (rows) => upsert(rows, row));
    schedulePublish();
    return row;
  },

  async deleteBenchmark(id) {
    await rmw('benchmarks', (rows) => rows.filter((r) => r.id !== id));
    schedulePublish();
  },

  /* --- prefill: what did they do last time for this exercise? --- */

  /** Derived rows carry the session that made them; a user-entered one doesn't. */
  async benchmarksFromSession(sessionId) {
    const rows = await backend.read('benchmarks');
    return rows.filter((r) => r.sourceSessionId === sessionId);
  },

  // Looks first within the same workout template, then falls back to any session.
  async lastSetsFor(workoutId, exerciseId) {
    const sessions = await this.getSessions(); // newest first
    const scan = (filterFn) => {
      for (const s of sessions) {
        if (!filterFn(s)) continue;
        const entry = lastLoggedEntry(s, exerciseId);
        if (entry) return entry.sets;
      }
      return null;
    };
    return scan((s) => s.workoutId === workoutId) || scan(() => true);
  },

  /* --- goals --- */

  // docs/goals-plan.md. A goal is a target LEVEL for one muscle over twelve
  // weeks, with the target weight frozen at the moment it was set — see
  // buildGoal() in js/goals.js for why recomputing it would be wrong.
  //
  // ⚠️ ONE ACTIVE GOAL AT A TIME, and that is a product decision rather than a
  // storage one. Every requirement on the goal screen — sets, sessions, minutes,
  // protein — is stated for THE goal. Two at once and "how many sets do I need"
  // has two answers, which is exactly the kind of ambiguity this screen exists
  // to remove. Old goals are kept rather than deleted: whether a target was hit
  // is the most useful thing a person can know when setting the next one.
  async getGoals() {
    const rows = await readCached('goals');
    return rows
      .filter((g) => g && g.id && g.muscle)
      .sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || '')));
  },

  async activeGoal() {
    const rows = await this.getGoals();
    return rows.find((g) => g.status === 'active') || null;
  },

  // Setting a goal ends whichever one was running. It is never a silent
  // replacement — the view asks first — but the store guarantees the invariant
  // rather than trusting every caller to remember it.
  async setGoal(goal) {
    const now = new Date().toISOString();
    const row = {
      ...goal,
      id: goal.id || uid('goal'),
      status: 'active',
      createdAt: goal.createdAt || now,
      updatedAt: now,
    };
    await rmw('goals', (rows) => {
      const others = rows.map((g) => (g.id === row.id || g.status !== 'active'
        ? g
        : { ...g, status: 'ended', endedAt: now, endedReason: 'replaced', updatedAt: now }));
      return upsert(others, row);
    });
    return row;
  },

  async endGoal(id, reason = 'ended') {
    const now = new Date().toISOString();
    await rmw('goals', (rows) => rows.map((g) => (g.id === id
      ? { ...g, status: 'ended', endedAt: now, endedReason: reason, updatedAt: now }
      : g)));
  },

  async deleteGoal(id) {
    await rmw('goals', (rows) => rows.filter((g) => g.id !== id));
  },

  /* --- settings --- */

  async getSettings() {
    const rows = await readCached('settings');
    return rows[0] || { id: 'settings', units: 'lbs', theme: 'dark' };
  },

  async saveSettings(patch) {
    // ⚠️ NOT this.getSettings(). This is a read-modify-write: it reads the row,
    // merges a patch into it and writes the whole thing back, so a cached copy
    // could silently drop a field changed on another device. Every other
    // mutation in this store already reads straight from the backend; this was
    // the only one going through a cached getter.
    //
    // 🚨 AND ONE AT A TIME — 2026-09-27, after Wesley's gender vanished (a
    // saveProfile followed by a saveSettings; read-back had no gender). Two of
    // these in flight at once both read the same old row, and whichever lands
    // last writes its stale copy over the other's field. The app fires plenty
    // in the background (the first publish's `sharedTiersCleared`, onboarding's
    // `onboardedAt`, theme/units/leverage toggles), so an overlap is ordinary on
    // Firestore's latency and invisible on LocalBackend's.
    // tests/settings-race.test.mjs holds the reproduction.
    return inSettingsQueue(async (by) => {
      const current = await backend.read('settings').then((r) => r[0] || {});
      // updatedAt (wave 4): lets an offline change be weighed against the
      // cloud row field by field on reconnect (absorbStrandedWrites).
      const next = { ...current, ...patch, id: 'settings', updatedAt: new Date().toISOString() };
      await backend.write('settings', [next], { by });
      return next;
    });
  },

  /* --- how full the cloud is --- */

  /**
   * The fullest of this account's cloud documents, against Firestore's 1 MiB
   * cap. `null` when the answer would be about somebody else's storage.
   *
   * ⚠️ NULL UNLESS THE DATA REALLY IS IN FIRESTORE. On this device the limit is
   * localStorage's, which is a different size and a different failure; in the
   * demo there is no limit at all because there is no storage. Quoting a
   * Firestore ceiling on either would be a confident number about the wrong
   * thing — the fault this file keeps meeting from other directions.
   *
   * ⚠️ EVERY COLLECTION, NOT JUST `sessions`. Sessions is the one that grows
   * forever and it is what the doc and the review both talk about, but hard-
   * coding that makes the check silently wrong the day something else does. It
   * costs nothing to ask all eight and report the worst.
   *
   * ⚠️ EXCEPT THE SHARDED ONES, SINCE THE MIGRATION. `sessions` and
   * `guestSessions` are one document per row now, so they are not measured
   * against this cap at all — a single session is ~2,000 bytes against a
   * 1,048,576 byte document and the collection above it has no cap. Pricing
   * them here would keep warning about a document that has been emptied, which
   * is the exact failure mode this function was written to end: a number that
   * has gone stale and nobody can check.
   *
   * ⚠️ THE OTHERS ARE STILL WATCHED, AND THAT IS THE POINT OF NOT DELETING
   * THIS. The judgement that only two collections grow without limit is a
   * judgement. If it is wrong — if benchmarks or bodyWeight climb faster than
   * anyone expects — this still fires, on the collection that is actually
   * filling up, with that account's own numbers.
   *
   * Reads go through the cache, so after the boot warm this is free and touches
   * the network not at all. It is a read-only getter, which is the only kind the
   * cache is allowed to serve.
   *
   * @returns {Promise<null|{collection, rows, bytes, limit, fraction,
   *                         bytesPerRow, rowsLeft}>}
   */
  async cloudUsage() {
    const impl = await active();
    if (!remoteImpl || impl !== remoteImpl) return null;

    // ⚠️ ONE Promise.all, NOT a loop with an await in it. On a cold Settings
    // open the cache can still be empty, and eight sequential `readCached`
    // calls would be eight serialised round trips — precisely the shape of the
    // lag Tim reported on 2026-08-22, reintroduced by an optimisation's own
    // status readout.
    const { SHARDED_COLLECTIONS } = await import('./firebase-backend.js');
    const capped = COLLECTIONS.filter((c) => !SHARDED_COLLECTIONS.includes(c));
    const all = await Promise.all(capped.map((c) => readCached(c)));

    let worst = null;
    for (let i = 0; i < capped.length; i++) {
      const bytes = firestoreDocBytes(capped[i], all[i]);
      if (!worst || bytes > worst.bytes) {
        worst = { collection: capped[i], rows: all[i].length, bytes };
      }
    }
    if (!worst) return null;

    // ⚠️ Per-row cost comes from THIS account, not from the ~1,100 bytes the
    // docs record. That figure is a population average over somebody else's
    // sessions, and the last population average this project trusted was out by
    // 3×. Somebody logging twelve exercises a session has bigger rows than
    // somebody logging four, and the runway they are told about should be
    // theirs.
    const bytesPerRow = worst.rows ? worst.bytes / worst.rows : null;
    const left = FIRESTORE_DOC_LIMIT - worst.bytes;
    return {
      collection: worst.collection,
      rows: worst.rows,
      bytes: worst.bytes,
      limit: FIRESTORE_DOC_LIMIT,
      fraction: worst.bytes / FIRESTORE_DOC_LIMIT,
      bytesPerRow,
      rowsLeft: bytesPerRow ? Math.max(0, Math.floor(left / bytesPerRow)) : null,
    };
  },

  /* --- data portability (P6: permanence) --- */

  async exportAll() {
    const out = { exportedAt: new Date().toISOString(), version: 1 };
    for (const c of COLLECTIONS) out[c] = await backend.read(c);
    return out;
  },

  /**
   * Read a backup file and say what is in it, WITHOUT writing anything.
   *
   * ⚠️ SEPARATED FROM importAll() SO THE USER CAN BE ASKED FIRST. Restoring
   * replaces everything, and until 2026-08-24 it did that with no confirmation
   * while "Delete all data" two lines below it had one. You cannot confirm what
   * you have not been told, so the sheet needs the counts before the write.
   *
   * @returns { counts: {collection: n}, total }
   * @throws with a sentence naming what is wrong, never a generic apology.
   */
  inspectBackup(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('That file is not a backup.');
    }
    const known = COLLECTIONS.filter((c) => data[c] !== undefined);
    if (!known.length) {
      // ⚠️ `{foo:1}` used to import "successfully" and toast "Backup restored"
      // having restored nothing at all. A restore that silently does nothing is
      // worse than one that fails, because the user walks away believing their
      // training is back.
      throw new Error('That file has no workout data in it — it may not be a backup from this app.');
    }
    // ⚠️ EVERY ROW IS CHECKED BEFORE ANY ROW IS WRITTEN, and that ordering is
    // the fix. A half-import used to be reachable: `{sessions:[{id:'s1'}]}`
    // stored fine and then `getSessions()` threw on `b.date.localeCompare`,
    // taking out Home, Workouts, Calendar, Data, Muscles and Goals through the
    // router's catch. Settings still rendered, so it was recoverable rather
    // than bricked — but only by deleting everything.
    const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
    // Only the fields whose absence actually CRASHES a screen. This is a
    // gatekeeper, not a schema: rejecting a backup for a missing optional field
    // would lock people out of their own data over nothing.
    const REQUIRED = {
      sessions: (r) => (isDate(r.date) ? null : 'a session with no usable date'),
      // Same exposure as sessions: getGuestSessions() sorts on the date, so a
      // dateless row would crash the read for every screen that asks.
      guestSessions: (r) => (isDate(r.date) ? null : 'a guest record with no usable date'),
      benchmarks: (r) => (isDate(r.date) ? null : 'a benchmark with no usable date'),
      bodyWeight: (r) => (isDate(r.date) && typeof r.weight === 'number' && r.weight > 0
        ? null : 'a weigh-in with no usable date or weight'),
      workouts: (r) => (r.exercises === undefined || Array.isArray(r.exercises)
        ? null : 'a workout whose exercise list is not a list'),
    };
    const counts = {};
    for (const c of known) {
      const rows = data[c];
      if (!Array.isArray(rows)) {
        throw new Error(`That backup's ${c} is not a list, so it cannot be restored.`);
      }
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          throw new Error(`That backup has a damaged ${c} entry (number ${i + 1}), so nothing was restored.`);
        }
        if (typeof r.id !== 'string' || !r.id) {
          throw new Error(`That backup has a ${c} entry with no id (number ${i + 1}), so nothing was restored.`);
        }
        const problem = REQUIRED[c] && REQUIRED[c](r);
        if (problem) {
          throw new Error(`That backup contains ${problem} (number ${i + 1}), so nothing was restored.`);
        }
      }
      counts[c] = rows.length;
    }
    return { counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
  },

  async importAll(data) {
    // Throws before a single byte is written if anything is wrong.
    const summary = this.inspectBackup(data);

    // ⚠️ EVERY COLLECTION IS REPLACED, INCLUDING THE ONES THE FILE DOES NOT
    // CARRY, and that is a deliberate change from the merge this used to do.
    //
    // A backup is a SNAPSHOT of a whole account — exportAll() writes every
    // collection — so "restore" means "put me back in that state". The old
    // merge left collections the file did not mention untouched, and the result
    // was a class of bug the rest of this codebase already knows by name: a
    // foreign key is only valid while the rest of that set still exists.
    // Restoring a pre-systems backup kept the CURRENT systems, so a restored
    // workout could point at a system that was never in the file — returned by
    // getWorkouts(), rendered by no system screen, and never adopted by
    // ensureSystems(), which only looks for workouts with NO systemId rather
    // than a dead one. The workout was on disk and invisible forever.
    //
    // Replacing wholesale cannot produce that: a pre-systems backup clears
    // systems too, its workouts have no systemId, and ensureSystems() adopts
    // them on the next read, which is exactly what that migration is for.
    // ⚠️ SNAPSHOT FIRST (2026-08-28): a restore REPLACES every collection, so
    // what stands right now is about to stop existing anywhere. The snapshot
    // makes "I restored the wrong file" recoverable; a failure aborts the
    // restore before a single collection has been touched.
    const asked = accountNow();   // the account the snapshot is of
    await snapshotBeforeWipe('pre-restore');
    // `replace`: the cloud's whole-list collections otherwise MERGE a write
    // with what other devices saved (R-14); a restore means "exactly this".
    await inQueue(COLLECTIONS, async (by) => {
      for (const c of COLLECTIONS) {
        await backend.write(c, Array.isArray(data[c]) ? data[c] : [], { wholesale: true, replace: true, by });
      }
    }, asked);
    // ⚠️ A restored backup is the ONE way old-shape workouts — the ones with no
    // systemId — can come back after the migration has already run and latched
    // itself off. Clearing it makes the next read re-check. The cache is
    // cleared with it: every collection has just been replaced wholesale.
    clearReadCache();
    // 🔒 2026-10-17: friends see the restored account, not the one before it,
    // and photos of workouts the backup does not hold go.
    await afterWholesale((Array.isArray(data.sessions) ? data.sessions : []).map((s) => s && s.id));
    return summary;
  },

  /* --- profile + body weight --- */

  // Body weight is stored as a DATED SERIES rather than one number on the
  // profile. It is needed as a single current value for strength standards, but
  // storing only that would throw away the trend line Tier 1 wants — and it
  // would be a migration later. One row per weigh-in costs nothing now.
  async getBodyWeights() {
    const rows = await readCached('bodyWeight');
    return rows
      .filter((r) => r && typeof r.weight === 'number' && r.weight > 0 && r.date)
      .sort((a, b) => a.date.localeCompare(b.date));
  },

  async logBodyWeight(weight, date) {
    const w = Number(weight);
    if (!(w > 0)) throw new Error('Enter a weight.');
    if (w > MAX_BODY_LB) throw new Error('That weight is too high.');
    const day = date || todayISO();
    let row = null;
    await rmw('bodyWeight', (rows) => {
      // One weigh-in per day; a second on the same day replaces the first rather
      // than making the trend jagged with intra-day noise.
      const existing = rows.find((r) => r.date === day);
      row = existing
        ? { ...existing, weight: w, updatedAt: new Date().toISOString() }
        : { id: uid('bw'), date: day, weight: w, createdAt: new Date().toISOString() };
      return upsert(rows, row);
    });
    // Body weight is published when sharing allows it — same rule as sessions.
    schedulePublish();
    return row;
  },

  async deleteBodyWeight(id) {
    await rmw('bodyWeight', (rows) => rows.filter((r) => r.id !== id));
    schedulePublish();
  },

  /* --- importing a file from another app (js/import-file.js) --- */

  /**
   * Write a whole batch in ONE read-modify-write.
   *
   * ⚠️ NOT A LOOP OVER saveSession(), and the reason is not tidiness. Every
   * single-row mutation in this store reads the whole collection, changes one
   * row and writes the whole collection back — so importing 200 activities
   * through them would be 200 full reads and 200 full writes of a document
   * that can be most of a megabyte, with 200 chances to be interrupted
   * half-way. One read, one merge, one write is also the only version that is
   * atomic from the reader's point of view.
   *
   * ⚠️ THE MERGE KEY DIFFERS BY COLLECTION AND HAS TO. Sessions upsert by the
   * deterministic import id, so re-importing an overlapping export updates the
   * same rows instead of duplicating a month of training. Weigh-ins upsert by
   * DATE, because this store has always kept one per day (a second reading on
   * a Tuesday replaces the first rather than making the trend jagged) and an
   * import must not be the one thing that breaks that rule.
   */
  async importRows(collection, rows) {
    if (!COLLECTIONS.includes(collection)) {
      throw new Error(`Cannot import into ${collection}.`);
    }
    const incoming = Array.isArray(rows) ? rows.filter(Boolean) : [];
    if (!incoming.length) return { added: 0, replaced: 0 };

    const byDate = collection === 'bodyWeight';
    const keyOf = (r) => (byDate ? r.date : r.id);
    let added = 0;
    let replaced = 0;
    await rmw(collection, (existing) => {
    const index = new Map(existing.map((r) => [keyOf(r), r]));
    for (const row of incoming) {
      const key = keyOf(row);
      if (key === undefined || key === null || key === '') continue;
      const prior = index.get(key);
      if (prior) {
        replaced++;
        // Keep the row's original identity and creation time. An import that
        // renumbered an existing weigh-in would orphan anything pointing at it.
        index.set(key, { ...prior, ...row, id: prior.id, createdAt: prior.createdAt || row.createdAt });
      } else {
        added++;
        // 🔒 2026-12-29 (Tim): AN IMPORTED WORKOUT IS PRIVATE. The flag goes on
        // new rows only, so one that friends can already see stays as it is.
        // buildProjection() in social.js is what reads it.
        index.set(key, {
          ...row,
          createdAt: row.createdAt || new Date().toISOString(),
          ...(collection === 'sessions' ? { private: true } : {}),
        });
      }
    }
    return [...index.values()];
    });
    // One publish for the whole batch: weigh-ins and the rating may be shared.
    // The imported workouts themselves are not (see `private` above).
    schedulePublish();
    return { added, replaced };
  },

  async latestBodyWeight() {
    const rows = await this.getBodyWeights();
    return rows.length ? rows[rows.length - 1] : null;
  },

  // Everything the strength map needs about the person, in one call.
  async getProfile() {
    const [settings, latest] = await Promise.all([this.getSettings(), this.latestBodyWeight()]);
    return {
      gender: settings.gender || null,          // 'male' | 'female' | null
      birthYear: settings.birthYear || null,
      age: ageFromBirthYear(settings.birthYear),
      bodyWeight: latest ? latest.weight : null,
      bodyWeightDate: latest ? latest.date : null,
      units: settings.units || 'lbs',
      // Who the body map compares you against. A view preference, but it lives
      // in settings so it survives a reload and follows the account — someone
      // who has chosen to be ranked against everyone should not find it reset
      // the next morning. Shape is validated in strength-standards.js, so a
      // stale or hand-edited value degrades to the default rather than throwing.
      compare: settings.compare || null,
      missing: [
        !settings.gender && 'gender',
        !latest && 'body weight',
      ].filter(Boolean),
    };
  },

  async saveProfile({ gender, birthYear }) {
    const patch = {};
    if (gender !== undefined) patch.gender = gender || null;
    if (birthYear !== undefined) {
      const y = Number(birthYear);
      // Only a year that gives an age: one that is kept and then ignored looks accepted.
      patch.birthYear = ageFromBirthYear(y) ? Math.round(y) : null;
    }
    const saved = await this.saveSettings(patch);
    /* ⚠️ FRIENDS' COPIES FOLLOW BODY DETAILS TOO — 2026-09-26. Gender decides the
     * published muscle map (without it the map is published as assumed male and
     * says so — 2026-09-27; it was refused before that) and gender and
     * age are published fields, but only a workout or a weigh-in republished — so
     * somebody who filled in Body details kept a mapless friends document until
     * their next workout (Tim, comparing with Autumn). */
    schedulePublish();
    return saved;
  },

  /**
   * 🆕 R-1c (2026-09-27): is this a cloud account running on this device's
   * copy because the cloud could not be reached? The screens use it to say
   * "showing only what's on this phone" instead of "No programs yet". The same
   * test as `auth.state().degraded`, without building the rest of the state.
   */
  async isDegraded() {
    const impl = await active();
    return impl === LocalBackend && wantRemote();
  },

  /**
   * 🆕 2026-09-27 (overhaul): the "Update <Workout> with today's changes" action.
   * `exercises` is today's list, in today's order, each `{exerciseId,
   * swappedFrom?, sets?}`. Only WHICH exercises the workout holds changes:
   *   - kept    (already in the workout) keep every planned field as it was —
   *             sets, reps, targets, notes, group, origin;
   *   - swapped (`swappedFrom` names one it held) take over that one's plan
   *             under the new exercise id;
   *   - added   get `sets` if given, else DEFAULT_SETS, and nothing else;
   *   - removed are the workout's exercises today's list no longer has.
   * Repeats of one exercise are matched one for one, in order. Reads fresh,
   * like every mutation here. Returns the saved workout, or null if there is
   * no such workout or the list would leave it empty.
   */
  async updateWorkoutExercises(workoutId, exercises) {
    const list = (Array.isArray(exercises) ? exercises : [])
      .filter((e) => e && e.exerciseId != null);
    if (!workoutId || !list.length) return null;
    const by = accountNow();
    const rows = await backend.read('workouts');
    stillAccount(by);
    const raw = rows.find((r) => r && r.id === workoutId);
    if (!raw) return null;
    const current = normalizeWorkout(raw);
    // exerciseId -> planned entries not yet claimed, in workout order.
    const pool = new Map();
    for (const e of current.exercises || []) {
      if (!pool.has(e.exerciseId)) pool.set(e.exerciseId, []);
      pool.get(e.exerciseId).push(e);
    }
    const claim = (id) => {
      const left = pool.get(id);
      return left && left.length ? left.shift() : null;
    };
    const next = [];
    // Kept ones first claim their own plan, so a swap never steals it.
    const kept = list.map((e) => claim(e.exerciseId));
    list.forEach((e, i) => {
      if (kept[i]) { next.push(kept[i]); return; }
      const from = e.swappedFrom != null ? claim(e.swappedFrom) : null;
      if (from) { next.push({ ...from, exerciseId: e.exerciseId }); return; }
      const sets = Number(e.sets) > 0 ? Math.floor(Number(e.sets)) : DEFAULT_SETS;
      next.push({ exerciseId: e.exerciseId, sets, notes: '' });
    });
    return this.saveWorkout({ ...raw, exercises: next });
  },

  async clearAll() {
    // ⚠️ SNAPSHOT FIRST, AND A FAILED SNAPSHOT ABORTS THE CLEAR (2026-08-28).
    // Clearing without the safety copy is how a mis-tap becomes permanent;
    // aborting costs a retry. On the local and demo backends this is a no-op —
    // there is no cloud copy to protect.
    const asked = accountNow();   // the account the snapshot is of
    await snapshotBeforeWipe('pre-clear');
    // No `replace` here (R-14): the snapshot above has just read every
    // collection, so the cloud merge removes exactly the rows it saw. Only a
    // row another device adds during the clear survives it.
    // `wiping`: an offline Clear all stays on this device, never carried to
    // the cloud as deletes (no snapshot is possible offline). See backend.write.
    // Queued behind every save in flight (2026-10-17), so none lands after it.
    await inQueue(COLLECTIONS, async (by) => {
      wiping = true;
      try {
        for (const c of COLLECTIONS) await backend.write(c, [], { wholesale: true, by });
      } finally { wiping = false; }
    }, asked);
    // 🔒 2026-10-17: what friends (or the public) can read goes with it — the
    // published copy is rebuilt from the now-empty account, and the photos go.
    await afterWholesale([]);
  },
};

// The heaviest body weight that can be typed in, in pounds: the same limit an
// imported file has (import-file.js). Weigh-ins already saved are left alone.
export const MAX_BODY_LB = 800;

/** Said when a body weight is past it, in the unit it was typed in. */
export function bodyWeightHelp(unit) {
  return `Enter a weight up to ${unit === 'kg' ? `${Math.floor(MAX_BODY_LB / 2.2046226218)} kg` : `${MAX_BODY_LB} lbs`}`;
}

/** Said when a birth year gives no age (the limits in `ageFromBirthYear()`). */
export function birthYearHelp() {
  const y = new Date().getFullYear();
  return `Enter a birth year from ${y - 120} to ${y - 5}`;
}

// Birth year is stored, never age. Age would silently go stale — someone who
// entered 34 stays 34 forever and quietly drifts into the wrong comparison band.
export function ageFromBirthYear(year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900) return null;
  const age = new Date().getFullYear() - y;
  return age >= 5 && age <= 120 ? age : null;
}

/* ------------------------------------------------------------------ *
 * Accounts
 *
 * A thin facade so views never import the Firebase module directly. Every
 * method is safe to call when the cloud is off — it just reports "local".
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * Knowing WHY the cloud is unreachable
 *
 * "Your account could not be reached" is true of a dead server, a blocked
 * domain and a phone with no signal alike, and only one of those is worth
 * worrying about. navigator.onLine is a weak signal — false is reliable, true
 * only means "there is an interface", so it is used to explain a failure that
 * has already happened, never to predict one.
 * ------------------------------------------------------------------ */

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Actually ask the network, rather than trusting navigator.onLine.
 *
 * onLine === false is reliable. onLine === true is nearly worthless: it means
 * an interface exists, so a captive portal, a hotel wi-fi that never finished
 * logging in, or a dead upstream all report "online" while nothing can load.
 * Those are the cases most likely to send someone hunting for a bug in the app.
 *
 * The request is same-origin and cache-busted so the service worker cannot
 * answer it out of cache — a success here really does mean the network replied.
 */
export async function probeOffline(timeoutMs = 4000) {
  if (isOffline()) return true;
  if (typeof fetch !== 'function') return false;
  try {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    await fetch(`./manifest.webmanifest?connectivity=${Date.now()}`, {
      cache: 'no-store',
      signal: ctl ? ctl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    return false;
  } catch (_) {
    return true;
  }
}

/** Wait for `work`, but no longer than `ms`, and never fail because of it. */
async function atMost(ms, work) {
  let timer = null;
  await Promise.race([
    Promise.resolve(work).catch(() => {}),
    new Promise((r) => { timer = setTimeout(r, ms); }),
  ]);
  clearTimeout(timer);
}

const LAST_ACCOUNT_KEY = NS + 'lastAccount';

function rememberAccount(user) {
  try {
    if (user && !user.isAnonymous && user.email) {
      localStorage.setItem(LAST_ACCOUNT_KEY, JSON.stringify({ email: user.email }));
    } else if (user && user.isAnonymous) {
      // An anonymous session is not an account to be reminded of.
      localStorage.removeItem(LAST_ACCOUNT_KEY);
    }
  } catch (_) { /* storage full or blocked — this is a nicety, not data */ }
}

function lastKnownAccount() {
  try {
    const raw = localStorage.getItem(LAST_ACCOUNT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

export function forgetLastAccount() {
  try { localStorage.removeItem(LAST_ACCOUNT_KEY); } catch (_) {}
}

function requireRemote() {
  if (!remoteImpl) {
    throw new Error(remoteFailure
      ? 'Not connected to your account right now. Check your connection and try again.'
      : 'Cloud accounts are not switched on yet.');
  }
  return remoteImpl;
}

export const auth = {
  // Is the cloud even meant to be on? False until real keys are pasted in.
  configured: () => wantRemote(),

  // Where the data actually lives right now, after any fallback.
  async state() {
    const impl = await active();

    // ⚠️ THE DEMO IS A THIRD BACKEND, AND THIS FUNCTION USED TO KNOW OF TWO.
    // The test below was `impl === LocalBackend`, so MemoryBackend — which is
    // neither that nor the remote one — fell through to the cloud branch and
    // called `impl.currentUser()`, a method it has never had. Settings threw
    // "impl.currentUser is not a function" for the whole of the demo's life and
    // nothing else did, because `AccountView` and `social.state()` both check
    // `demo.active()` themselves before they get here. Found 2026-08-21, on the
    // first pass over the app at phone size.
    //
    // Handled HERE rather than by adding a third `demo.active()` guard at the
    // call site, for the reason associateLabels() gives: guarding at the call
    // sites fixes today's callers and nothing about the next one, and the next
    // one will be written by somebody who has never met MemoryBackend.
    //
    // The mode is its own value rather than 'local'. A demo session is not
    // saving to this device either — it is saving nowhere — and "your data is
    // on this device" is a false claim to put in front of somebody whose data
    // is about to vanish on reload.
    if (impl === MemoryBackend) {
      return {
        mode: 'demo', user: null, degraded: false, error: null,
        offline: false, lastAccount: lastKnownAccount(),
      };
    }

    if (impl === LocalBackend) {
      return {
        mode: 'local',
        user: null,
        // Configured but not connected means something failed — the user is
        // still logging fine, but nothing is syncing. Say so plainly.
        degraded: wantRemote(),
        error: remoteFailure ? remoteFailure.message : null,
        // WHY it is not connected, which the UI got wrong: a dropped connection
        // was reported as "your account could not be reached", which reads as a
        // problem with the account. Tim hit this, concluded the app was broken,
        // and was simply offline.
        offline: isOffline(),
        // Who was signed in last time the cloud WAS reachable. Without this an
        // offline session looks like being logged out, which is alarming and
        // untrue — nothing has been signed out, the app just cannot ask.
        lastAccount: lastKnownAccount(),
      };
    }
    rememberAccount(impl.currentUser());
    return { mode: 'cloud', user: impl.currentUser(), degraded: false, error: null,
             offline: false, lastAccount: lastKnownAccount() };
  },

  // A real retry, rather than location.reload(). The first connection attempt is
  // memoised in activePromise, so without clearing it every "Try again" replayed
  // the same cached failure.
  async retry() {
    activePromise = null;
    remoteImpl = null;
    remoteFailure = null;
    return this.state();
  },

  /**
   * ⚠️ THE CACHE IS DROPPED ON EVERY IDENTITY CHANGE, and this is the hook that
   * guarantees it.
   *
   * The read cache is keyed by collection and NOT by account, because the store
   * only ever serves one account at a time — but sign-in, sign-out, an
   * anonymous account being upgraded and an account being deleted all change
   * WHOSE rows those are. Clearing here rather than at each call site is the
   * same argument `associateLabels()` makes: this fixes today's transitions and
   * the next one somebody adds, and forgetting looks exactly like remembering.
   *
   * It runs BEFORE the app's own handler, so nothing downstream can read a
   * previous account's rows out of the cache.
   */
  onChange(fn) {
    if (!remoteImpl) return () => {};
    return remoteImpl.onUserChange((...args) => {
      clearReadCache();
      return fn(...args);
    });
  },

  /* ⚠️ CREATING AN ACCOUNT CARRIES THIS DEVICE UP WITH IT — 2026-09-08, Tim:
   * *"When a user creates an account if they already have items uploaded to an
   * empty page that they're using then that information should automatically
   * upload to their account. there should be no button for it."*
   *
   * 🚨 THE CONDITION IS **CREATED**, NEVER **SIGNED IN**, and that is the whole
   * safety argument. Somebody making an account is turning the session they
   * have been using into a permanent one, so this device's rows are theirs by
   * definition. Somebody signing IN is reaching an account that already has a
   * history, on a device that may not be theirs at all — merging a stray
   * browser into it would be the opposite of what they asked for, and
   * `SignInView` says as much before they tap.
   *
   * ⚠️ Most people never come near this: an anonymous account is already a
   * CLOUD account (D12), so linking it preserves the uid and the data comes
   * with it for free. What this covers is rows written by LocalBackend —
   * logged while the cloud was unreachable, or before it was configured — which
   * `adoptLocalData()` only ever carried up on a first connection into an
   * empty account. Those were the leftovers the old "Upload from this device"
   * button existed to sweep up by hand. */
  async signUpEmail(email, password) {
    // Both branches of the backend's signUpEmail create an account: it links
    // an anonymous session, or it makes a new user outright.
    const out = await requireRemote().signUpEmail(email, password);
    await absorbThisDevice();
    return out;
  },
  async signInEmail(email, password) {
    await atMost(8000, savesSettled());   // a guest's last save lands in the guest account
    return requireRemote().signInEmail(email, password);
  },
  async signInGoogle(opts) {
    const res = await requireRemote().signInGoogle(opts);
    if (res && res.status === 'signed-in' && res.created) await absorbThisDevice();
    return res;
  },
  async sendPasswordReset(email) { return requireRemote().sendPasswordReset(email); },
  async signOut() {
    // 🔒 A delete from a moment ago reaches friends' copies first: this account
    // may never open on this phone again. Not waited on for long (no signal).
    // And the saves before it, or they would find the account gone.
    await atMost(8000, savesSettled());
    await atMost(8000, publishNow());
    forgetLastAccount();
    clearReadCache();
    let out;
    try { out = await requireRemote().signOut(); } finally { if (accountNow() === null) rememberUid(null); }
    // 🆕 2026-11-10 (Waiting si-a, default built): the unfinished workout's
    // draft goes too. On a shared phone the next person must not open the
    // runner on someone else's sets. After the sign-out, so a failed one keeps
    // it. Imported lazily: session-draft.js imports this module.
    try { (await import('./session-draft.js')).clearDraft(); } catch (_) { /* nothing to clear */ }
    return out;
  },
  async changePassword(currentPassword, newPassword) {
    return requireRemote().changePassword(currentPassword, newPassword);
  },
  // ⚠️ The directory row goes FIRST, and it is the one piece of this account
  // that lives outside users/{uid} — so deleting the account without it would
  // leave the name and uid of a person who no longer exists in a collection the
  // whole signed-in world can list. Best-effort: a failure here must not stop
  // somebody deleting their account.
  //
  // 🚨 AND `COLLECTIONS` IS HANDED DOWN RATHER THAN COPIED — 2026-09-10. The
  // backend used to keep its own hand-typed list of what to clear, and it held
  // FIVE of these ten names: bodyWeight, systems, goals, people and
  // guestSessions were never touched, so "Delete everything permanently" left
  // every weigh-in, programme, goal, saved person and guest workout in
  // Firestore. This module owns the list; anything that clears an account reads
  // it from here, and `tests/data-layer.test.mjs` asserts the purge covers
  // every entry. Same fault, same fix, as COLLECTIONS vs knownCollection().
  async deleteAccount(currentPassword) {
    const impl = requireRemote();
    // Identity FIRST (Google has no password): nothing is removed unless it passes.
    await impl.confirmIdentity(currentPassword);
    await impl.removeDirectory().catch(() => {});
    let out;
    try { out = await impl.deleteAccount(currentPassword, COLLECTIONS); } finally { if (accountNow() === null) rememberUid(null); }
    // The unfinished workout goes with the account, as on sign-out (2026-12-01).
    try { (await import('./session-draft.js')).clearDraft(); } catch (_) { /* nothing to clear */ }
    return out;
  },

  // Anything still sitting in this browser's local storage — data logged before
  // the cloud was switched on, or while it was unreachable.
  //
  // ⚠️ ONE CALLER LEFT, AND IT IS A WARNING RATHER THAN AN OFFER. Creating an
  // account absorbs these rows without being asked (`absorbThisDevice`), so the
  // only screen that still counts them is the one where they are about to be
  // left behind: signing in to an account that already exists.
  /** The real account Firebase signed out from under this person, or null. */
  async droppedAccount() {
    if (!remoteImpl) return null;
    const mod = await import('./firebase-backend.js');
    return mod.droppedAccount();
  },

  /* 🚨 WHAT A GUEST WOULD LEAVE BEHIND BY SIGNING IN — 2026-09-28 (sign-in
   * review). localRowCounts() alone sees only rows kept on this device while the
   * cloud was away; a guest's workouts live in their anonymous CLOUD account, so
   * the "Before you sign in" warning counted 0 and never showed. Counts both. */
  async guestRowCounts() {
    const out = await this.localRowCounts();
    const st = await this.state();
    if (st.mode !== 'cloud' || !st.user || !st.user.isAnonymous) return out;
    for (const c of ['sessions', 'bodyWeight', 'goals']) {
      const rows = await readCached(c).catch(() => []);
      if (rows.length) out[c] = Math.max(out[c] || 0, rows.length);
    }
    return out;
  },

  async localRowCounts() {
    const out = {};
    for (const c of COLLECTIONS) {
      const rows = await LocalBackend.read(c);
      if (rows.length && c !== 'settings') out[c] = rows.length;
    }
    return out;
  },

  // Wipe the local copy after a successful upload, so one device stops being a
  // second source of truth. Never called automatically.
  async clearLocalData() {
    for (const c of COLLECTIONS) await LocalBackend.write(c, []);
  },
};

/* ------------------------------------------------------------------ *
 * Social
 *
 * docs/social-plan.md. A thin facade, in the same spirit as `auth` above:
 * every method is safe to call when the cloud is off, and reports why rather
 * than throwing something the UI has to interpret.
 *
 * ⚠️ Nothing here reads or writes another person's PRIVATE data, and nothing
 * can — the rules refuse it. Sharing works by publishing a derived copy
 * (js/social.js), and these methods are the plumbing that keeps those copies in
 * step with the graph. The single rule to hold on to while editing: ANY change
 * to who-sees-what must be followed by a republish, or the stored copy keeps
 * answering the old question.
 * ------------------------------------------------------------------ */

async function socialMod() { return import('./social.js'); }

/* ⚠️ PUBLISH FOLLOWS THE DATA NOW, NOT JUST THE GRAPH — 2026-08-28.
 *
 * republish() was called by every social mutator and by nothing that records
 * training. social.publish() even shipped with the comment "after logging a
 * workout, say" — and nothing ever called it. So every published copy froze
 * at its owner's last SOCIAL action: Autumn connected with Tim, recorded a
 * session three hours later, and her published muscle map stayed the empty
 * pre-training snapshot from the moment of connection. Tim reported it as
 * her data being lost. Nothing was lost; nothing was ever re-shared.
 *
 * schedulePublish() is called after every mutation of published data. It is
 * DEBOUNCED (finishing a workout saves owner + benchmarks + guests in a
 * burst), FIRE-AND-FORGET (a failed publish must never fail a save), and
 * INERT off the cloud (no remote backend — tests, local mode — means nothing
 * is published to stale). The demo cannot reach it: republish() throws its
 * own refusal, which the catch below swallows.
 */
let publishTimer = null;
function schedulePublish() {
  markPublishDue();
  if (!remoteImpl) return;
  if (publishTimer) return;
  publishTimer = setTimeout(() => {
    publishTimer = null;
    republish().catch(() => {});
  }, 2500);
  if (!publishOnHide && typeof document !== 'undefined' && document.addEventListener) {
    publishOnHide = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') publishNow().catch(() => {});
    });
  }
}

/* 🔒 A CHANGE THAT OTHERS HAVE NOT SEEN YET IS WRITTEN DOWN — 2026-12-31 (code
 * review). The 2.5 s above lives only in memory: delete a workout, close the
 * app, and friends or the public kept seeing it. So the phone keeps a note per
 * account until a publish has gone all the way through, and healStalePublish()
 * acts on it at the next start. `''` is an account not known yet (offline). */
const PUBLISH_DUE_KEY = NS + 'publishDue';
let publishOnHide = false;

function readPublishDue() {
  try {
    const v = JSON.parse(localStorage.getItem(PUBLISH_DUE_KEY) || 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
}
function writePublishDue(due) {
  try {
    if (Object.keys(due).length) localStorage.setItem(PUBLISH_DUE_KEY, JSON.stringify(due));
    else localStorage.removeItem(PUBLISH_DUE_KEY);
  } catch (_) { /* storage full: the timer still runs */ }
}
function markPublishDue() {
  if (demo.active() || !wantRemote()) return;
  let who = '';
  try { who = (remoteImpl ? remoteImpl.currentUid() : localStorage.getItem(LAST_UID_KEY)) || ''; } catch (_) { who = ''; }
  writePublishDue({ ...readPublishDue(), [who]: Date.now() + '-' + Math.random().toString(36).slice(2) });
}

/** Run a waiting publish now instead of when its timer fires. */
async function publishNow() {
  if (!publishTimer) return;
  clearTimeout(publishTimer);
  publishTimer = null;
  await republish();
}

/* ⚠️ THE THREE LEGACY TIER DOCUMENTS — deleted on the first publish after
 * 2026-09-03. Nothing reads them any more (PROBE_ORDER is friends/public), and a
 * document nobody reads that still lists viewers is the exact shape of an access
 * grant nobody can see. Deleting is idempotent and costs three writes ONCE per
 * account, guarded by a settings flag so it is not three writes per publish. */
const LEGACY_TIERS = ['light', 'mid', 'full'];

// Both documents are rewritten on every publish, and an audience with nobody in
// it is DELETED rather than left behind. Leaving a stale document with an old
// viewers list would keep somebody's access alive after they were removed from
// it, which is the one thing revocation has to be.
async function republish() {
  // ⚠️ THE GUARD THAT MATTERS, and it is here at the write rather than on the
  // screen. This function builds a friend-visible projection out of
  // store.getSessions() — which under the demo is INVENTED data — and writes it
  // to the real Firestore for real friends to read. Every social mutator ends
  // in a republish, so refusing here closes the whole leak in one place instead
  // of relying on every future caller to remember. social.state() also reports
  // the demo as unavailable, but that is the polite half; this is the seal.
  if (demo.active()) throw new Error('Social is off while you are in the demo account.');
  const impl = requireRemote();
  // The notes this publish answers; one written while it runs stays.
  const due = readPublishDue();
  // 🔒 Built from one account and written to the same one: a sign-out half-way
  // must not put these workouts in the next person's public copy.
  const me = impl.currentUid();
  const sameAccount = () => {
    if (impl.currentUid() !== me) throw new Error('Account changed, not shared.');
  };
  const S = await socialMod();
  const graph = await readGraphFresh(impl);
  const settings = await store.getSettings();

  const [sessions, benchmarks, bodyWeights] = await Promise.all([
    store.getSessions(), store.getBenchmarks(), store.getBodyWeights(),
  ]);

  let strength = null;
  try {
    strength = await buildStrengthShare();
  } catch (err) {
    // A body map that cannot be computed must not stop the rest publishing.
    console.warn('Muscle map not included in this publish.', err);
  }

  /* ⚠️ THE SAME SHAPE AS buildStrengthShare() ABOVE, AND FOR THE SAME REASON
   * (2026-09-16). getProfile() reads the settings row and the weigh-in
   * collection; either can fail, and a profile that cannot be read must not stop
   * the sessions, the benchmarks and the map from publishing. `{}` then makes
   * gender and age ABSENT from this publish rather than wrong — social.js
   * treats missing exactly as "not told", which is what it is.
   *
   * 🚨 ONLY TWO FIELDS ARE FORWARDED. getProfile() also returns `bodyWeight` and
   * `bodyWeightDate` — the most personal number the app stores, sitting in the
   * same object as the two Tim asked to publish — so they are named one at a
   * time here rather than spread. Body weight reaches the projection by ONE
   * route only, `bodyWeights` below, which is gated on the opt-in and on the
   * audience; assertAudienceClean() refuses a `profile` carrying anything else. */
  let mine = {};
  try {
    mine = await store.getProfile();
  } catch (err) {
    console.warn('Profile not included in this publish.', err);
  }

  const viewers = S.allViewers(graph);
  // ⚠️ THE SAME PEOPLE AS `viewers`, IN THE OTHER SHAPE — uids for the rule to
  // check, uid-and-name rows for a screen to render. Derived beside it and from
  // the same graph so the two lists cannot drift into disagreeing about who a
  // friend is; buildProjection re-whitelists the rows to {uid, name} on top.
  const connections = S.normalizeGraph(graph).connections;
  const wantPublic = S.isPublicAccount(settings.visibility);
  const publishedAt = new Date().toISOString();

  const build = (audience) => S.buildProjection({
    audience,
    viewers,
    // ⚠️ The photo rides with the name, and social.js decides whether it is
    // publishable at all — this passes the stored value through rather than
    // testing it here, so there is exactly one rule about what a published
    // face may be (2026-08-31, Tim's report that friends only ever saw the
    // blank humanoid).
    profile: {
      name: settings.displayName || '',
      avatar: settings.avatar,
      // ⚠️ THE AGE, NOT THE BIRTH YEAR. getProfile() derives it from
      // `birthYear` on every read because a stored age goes stale in silence
      // (see ageFromBirthYear() above), and a birth year is the more
      // identifying of the two to hand to a stranger. What is published here
      // is therefore a snapshot that drifts by up to a year between
      // republishes; social.js safeAge() carries the full trade-off.
      gender: mine.gender,
      age: mine.age,
    },
    // The friends list, so a friend's page can open a friend's friends. 🚨 It
    // goes into BOTH documents, which means a public account's connections are
    // readable by anybody signed in — the decision, and the one-line way to
    // narrow it again, are written out in js/social.js above buildProjection.
    connections,
    sessions, benchmarks, strength, bodyWeights,
    shareBodyWeight: Boolean(settings.shareBodyWeight),
    publishedAt,
  });

  // ⚠️ THE PUBLIC DOCUMENT IS WRITTEN FIRST AND DELETED LAST, deliberately. Of
  // the two orders, this is the one where a half-finished publish leaves LESS
  // visible rather than more: going public, the friends document is stale for a
  // moment; going private, the public copy is gone before anything else changes.
  sameAccount();
  if (wantPublic) {
    await impl.publishShared(S.PUBLIC, build(S.PUBLIC));
    sameAccount();
  }
  if (viewers.length) {
    await impl.publishShared(S.FRIENDS, build(S.FRIENDS));
  } else {
    await impl.unpublishShared(S.FRIENDS).catch(() => {});
  }
  sameAccount();
  if (!wantPublic) {
    await impl.unpublishShared(S.PUBLIC).catch(() => {});
  }
  const left = readPublishDue();
  for (const who of ['', me || '']) if (left[who] === due[who]) delete left[who];
  writePublishDue(left);

  // The one-off cleanup of the tier documents. After the flag is set this costs
  // nothing; before it, it is what actually revokes the old grants.
  if (settings.sharedTiersCleared !== true) {
    for (const tier of LEGACY_TIERS) await impl.unpublishShared(tier).catch(() => {});
    await store.saveSettings({ sharedTiersCleared: true });
  }
  return true;
}

function normalizeSocialGraph(raw) {
  return raw && Array.isArray(raw.connections) ? raw : { connections: [] };
}

/* ------------------------------------------------------------------ *
 * The social read cache
 *
 * ⚠️ THE SAME CONTRACT AS THE COLLECTION CACHE ABOVE, for the same reason and
 * with the same one rule: READ-ONLY PATHS ONLY. Every mutation here
 * (setTier, remove, addConnection) is a read-modify-write of one document, so
 * serving those reads from memory would write a stale connection list back over
 * whatever another device changed. They call readGraphFresh() and say so.
 *
 * Tim, 2026-08-26, on an iPhone: *"whenever I click on friends in the home menu,
 * it has a long delay and lag to it that's alarming."* The Friends screen was
 * the last one in the app still paying the network on every single visit — the
 * 2026-08-22 cache covered the local collections and stopped at the cloud edge.
 * Opening it cost a graph read plus TWO identical invite list queries, awaited
 * one after another before a single pixel changed.
 * ------------------------------------------------------------------ */

const socialCache = new Map();      // key -> value
const socialReadAt = new Map();     // key -> ms
const socialRevalidating = new Set();

export function clearSocialCache() {
  socialCache.clear();
  socialReadAt.clear();
}

/**
 * Cached read with a silent background refresh, exactly like readCached():
 * nothing repaints under a thumb, the NEXT visit is the correct one, and a
 * failed refresh is the absence of news rather than an error (D6).
 */
async function socialCached(key, read) {
  if (socialCache.has(key)) {
    if (!socialRevalidating.has(key)
        && Date.now() - (socialReadAt.get(key) || 0) >= REVALIDATE_MS) {
      socialRevalidating.add(key);
      read()
        .then((fresh) => { socialCache.set(key, fresh); socialReadAt.set(key, Date.now()); })
        .catch(() => {})
        .finally(() => socialRevalidating.delete(key));
    }
    return socialCache.get(key);
  }
  const value = await read();
  socialCache.set(key, value);
  socialReadAt.set(key, Date.now());
  return value;
}

/** The graph as the screens read it — cached, and handed out as a copy. */
async function readGraphCached(impl) {
  const graph = await socialCached('graph',
    async () => normalizeSocialGraph(await impl.readGraph({ toShow: true })));
  // A copy, for the reason readCached() hands out a copy: callers filter and
  // sort these rows, and the cached object is now long-lived. ⚠️ `pending` is
  // copied too — processAcceptedRequests() filters it, and filtering the cached
  // array in place would leave the next reader short a pending request.
  return {
    ...graph,
    connections: graph.connections.map((c) => ({ ...c })),
    pending: (graph.pending || []).map((p) => ({ ...p })),
  };
}

// The one auto-apply of group workouts in flight (social.autoApplyHandoffs).
let handoffApplying = null;

/** What every mutation uses. Never cached, and it drops the cache behind it. */
async function readGraphFresh(impl) {
  const graph = normalizeSocialGraph(await impl.readGraph());
  socialCache.set('graph', graph);
  socialReadAt.set('graph', Date.now());
  return graph;
}

/** A write invalidates what a read would otherwise keep serving. */
function socialWrote() {
  socialCache.delete('graph');
  socialCache.delete('invites');
  socialReadAt.delete('graph');
  socialReadAt.delete('invites');
}

/* ------------------------------------------------------------------ *
 * NOTES TO THE DEVELOPER — 2026-09-04, and deliberately temporary
 * ------------------------------------------------------------------ *
 *
 * Tim: *"adding a temporary section to the app that allows the user to write a
 * note or idea straight to the developer (me)… make my account a developer
 * account where I can read all these notes or ideas straight on the app."*
 *
 * ⚠️ IT IS CLOUD-ONLY AND SAYS SO. There is no local fallback and there should
 * not be: a note queued on one device and never sent is worse than a refusal,
 * because the sender believes they were heard. D13's fallback exists so TRAINING
 * survives a bad connection; a note is not training.
 */
export const feedback = {
  /**
   * Can a note be sent, and if not, exactly why — the same three-refusal shape
   * `social.state()` uses, for the same reason: each one has a different next
   * step and a single boolean would lose which.
   */
  async state() {
    // The demo first. Its user is invented, so a note from it would arrive with
    // a uid that belongs to nobody — and it would be a REAL write out of an
    // account whose whole promise is that nothing it does leaves the tab.
    if (demo.active()) return { available: false, reason: 'demo', developer: false };
    const a = await auth.state();
    if (a.mode !== 'cloud') {
      return { available: false, reason: a.offline ? 'offline' : 'local', developer: false };
    }
    /* ⚠️ `isAnonymous`, NOT `anonymous`, AND THE WRONG ONE READ AS WORKING.
     * The first version of this guard tested `a.user.anonymous`, which is
     * always undefined — so the check never fired, an anonymous account was
     * offered the form, and its note would have arrived from a browser profile
     * that will be lost with nobody to reply to. `social.state()` twenty lines
     * below gets this right and was the thing to copy. **jsdom did not catch
     * it because the test mocked the same wrong field name** — a test written
     * against the implementation rather than against the store. Found by
     * driving the real app against the real project. */
    if (!a.user || a.user.isAnonymous) {
      return { available: false, reason: 'anonymous', developer: false };
    }
    const { isDeveloper } = await import('./feedback.js');
    return { available: true, reason: null, developer: isDeveloper(a.user.uid) };
  },

  /** Send one. Returns the note's id, or throws with something sayable. */
  async send(text) {
    const st = await this.state();
    if (!st.available) throw new Error(FEEDBACK_REFUSALS[st.reason] || 'Notes are unavailable.');

    const [{ buildNote }, settings] = await Promise.all([
      import('./feedback.js'), store.getSettings(),
    ]);
    const a = await auth.state();
    const built = buildNote({
      text,
      uid: a.user.uid,
      name: settings.displayName || a.user.name || '',
      now: new Date().toISOString(),
      // What they were running it on — see the note in feedback.js for why
      // this is the device rather than an app version.
      platform: typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '',
    });
    if (!built.ok) throw new Error(built.reason);
    return (await active()).sendNote(built.note);
  },

  /**
   * Every note, newest first. Refused by the rules for anybody but Tim.
   *
   * ⚠️ NOT CACHED. The read cache exists for collections a screen asks for on
   * every render; this is one screen opened deliberately, and a stale inbox is
   * the one thing an inbox must not be.
   */
  async list() {
    const st = await this.state();
    if (!st.available || !st.developer) return [];
    const { sortNotes } = await import('./feedback.js');
    return sortNotes(await (await active()).listNotes());
  },

  async remove(id) {
    const st = await this.state();
    if (!st.available || !st.developer) return false;
    await (await active()).deleteNote(id);
    return true;
  },
};

// One sentence per refusal, and each names the thing to do about it.
const FEEDBACK_REFUSALS = {
  demo: 'The demo account cannot send a note — leave the demo first.',
  offline: 'No connection. Notes are sent straight away rather than queued, so try again when you are back online.',
  local: 'Sending a note needs an account.',
  anonymous: 'Sending a note needs a real account, so there is somebody to reply to.',
};

export const social = {
  /**
   * Can this account be social at all, and if not, exactly why.
   *
   * Three refusals, each with a different next step, which is why they are
   * three values and not one boolean: no cloud configured, cloud unreachable
   * right now, and signed in anonymously (D25 — an anonymous uid is a browser
   * profile that will eventually be lost, so a connection to one is a
   * connection to nobody).
   */
  async state() {
    // Checked before the account, because the reason a demo user cannot be
    // social has nothing to do with their account and telling them to sign in
    // would be a wrong answer to the right question.
    if (demo.active()) return { available: false, reason: 'demo', user: null };
    const a = await auth.state();
    if (a.mode !== 'cloud') {
      return { available: false, reason: a.degraded ? 'offline' : 'local', user: null };
    }
    if (!a.user || a.user.isAnonymous) {
      return { available: false, reason: 'anonymous', user: a.user };
    }
    const impl = requireRemote();
    // ⚠️ In parallel. These are three independent reads and the graph is the
    // only one that touches the network; awaiting them in a row was costing the
    // Friends tab a round trip it never needed.
    const [settings, graph, S] = await Promise.all([
      store.getSettings(), readGraphCached(impl), socialMod(),
    ]);
    return {
      available: true,
      reason: null,
      user: a.user,
      uid: impl.currentUid(),
      name: settings.displayName || '',
      shareBodyWeight: Boolean(settings.shareBodyWeight),
      // 'private' | 'public' — the whole of who may see this account since
      // 2026-09-03. Unknown stored values degrade to private in social.js.
      visibility: S.normalizeVisibility(settings.visibility),
      connections: S.normalizeGraph(graph).connections,
    };
  },

  async setDisplayName(name) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Choose a name your friends will recognise.');
    await store.saveSettings({ displayName: clean });
    // The name is inside every projection, so changing it has to rewrite them.
    await republish().catch((err) => console.warn('Could not republish after rename.', err));
    // ⚠️ And the directory row, or somebody who renamed themselves stays
    // findable under the old name forever. Fire-and-forget: being findable is a
    // nicety and must never be the reason a rename fails.
    this.syncDirectory().catch(() => {});
    return clean;
  },

  async setShareBodyWeight(on) {
    await store.saveSettings({ shareBodyWeight: Boolean(on) });
    await republish();
  },

  /**
   * Private or public — 2026-09-03, and it replaced the per-person tiers.
   *
   * ⚠️ GOING PRIVATE HAS TO DELETE THE PUBLIC DOCUMENT, not merely stop writing
   * it, and republish() is where that happens. A setting that changes what is
   * published without changing what is ALREADY published is the fault that froze
   * Autumn's muscle map in 2026-08-28 — except this version would leave a whole
   * account readable by strangers after its owner switched them off.
   */
  async setVisibility(value) {
    const S = await socialMod();
    const next = S.normalizeVisibility(value);
    await store.saveSettings({ visibility: next });
    await republish();
    return next;
  },

  /**
   * Disconnect from somebody — ⚠️ NOW MUTUAL, as of 2026-08-27 (Open work 0j).
   *
   * Two halves, and they are not the same KIND of thing, which is why the
   * sheet has to describe both:
   *
   * 1. **My side, immediately.** They come out of my graph and I republish, so
   *    they lose access to my training on the next read. This half has always
   *    worked.
   * 2. **Their side, eventually.** I cannot take myself out of the `viewers`
   *    list inside THEIR published document — that is the document holding
   *    everything all their friends can see, and write permission on it is the
   *    one thing this whole design exists to avoid granting. So I leave a note
   *    under their uid saying I have gone, and their client acts on it the next
   *    time it runs. Until then I am still in their viewers list.
   *
   * ⚠️ THE SECOND HALF IS BEST-EFFORT AND MUST NOT BLOCK THE FIRST. If the
   * note cannot be written — they deleted their account, the rules refused,
   * there is no signal — disconnecting must still work. A failure to tell
   * somebody you left is not a reason to stay connected to them.
   */
  async remove(uid) {
    const impl = requireRemote();
    const graph = await readGraphFresh(impl);
    graph.connections = graph.connections.filter((c) => c.uid !== uid);
    await impl.writeGraph(graph);
    socialWrote();
    // Republish FIRST-class: this is what actually cuts their access, because
    // the viewers list lives inside the document they were reading.
    await republish();
    let told = false;
    try {
      await impl.announceDisconnect(uid);
      told = true;
    } catch (_) { /* best effort — see above */ }
    return { removed: true, told };
  },

  /**
   * Act on the notes other people left saying they have disconnected.
   *
   * ⚠️ Called on the Friends screen rather than on a timer, because that is
   * where somebody would notice the result, and because a background job that
   * republishes is a background job that can surprise you. Republishing is what
   * actually removes them from `viewers`; the note is only the message.
   *
   * ⚠️ The note is deleted only AFTER the republish succeeds. Deleting first
   * would lose the instruction if the republish then failed, and the leaver
   * would stay in the viewers list with nothing left to say so.
   */
  async processDisconnects() {
    const impl = requireRemote();
    let notes = [];
    try { notes = await impl.listDisconnects(impl.currentUid()); } catch (_) { return 0; }
    if (!notes.length) return 0;

    const graph = await readGraphFresh(impl);
    const leaving = new Set(notes.map((n) => n.id).filter(Boolean));
    const before = graph.connections.length;
    graph.connections = graph.connections.filter((c) => !leaving.has(c.uid));

    if (graph.connections.length !== before) {
      await impl.writeGraph(graph);
      socialWrote();
      await republish();
    }
    for (const note of notes) {
      await impl.clearDisconnect(impl.currentUid(), note.id).catch(() => {});
    }
    return before - graph.connections.length;
  },

  async addConnection(uid, name) {
    const impl = requireRemote();
    const graph = await readGraphFresh(impl);
    if (!graph.connections.some((c) => c.uid === uid)) {
      graph.connections.push({
        uid,
        name: String(name || '').slice(0, 60),
        since: todayISO(),
      });
      await impl.writeGraph(graph);
      socialWrote();
      await republish();
    }
    return true;
  },

  /* --- invites --- */

  async createInvite() {
    const impl = requireRemote();
    const S = await socialMod();
    const token = S.newInviteToken((n) => crypto.getRandomValues(new Uint8Array(n)));
    const createdAt = new Date().toISOString();
    await impl.createInvite(token, {
      token,
      createdAt,
      expiresAt: new Date(Date.parse(S.inviteExpiry(createdAt))),
    });
    socialWrote();
    return { token, link: S.inviteLink(location.href, impl.currentUid(), token) };
  },

  async invites() {
    const impl = requireRemote();
    const rows = await socialCached('invites', async () => {
      const list = await impl.listInvites();
      return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    });
    // A copy: the Friends screen partitions this into claimed and unclaimed.
    return rows.map((r) => ({ ...r }));
  },

  async revokeInvite(token) {
    const done = await requireRemote().deleteInvite(token);
    socialWrote();
    return done;
  },

  /**
   * Somebody opened my link and claimed it — turn that into a connection.
   *
   * The claim is the other person telling me who they are; this is me agreeing.
   * Deliberately two steps: a link can be forwarded, so the person who opens it
   * is not always the person it was sent to, and the owner should see a name
   * before anything is shared.
   */
  async acceptClaim(token) {
    const impl = requireRemote();
    const rows = await impl.listInvites();
    const row = rows.find((r) => r.token === token || r.id === token);
    if (!row || !row.claimedBy) throw new Error('That invite has not been used yet.');
    await this.addConnection(row.claimedBy, row.claimedName);
    await impl.deleteInvite(row.id || row.token).catch(() => {});
    socialWrote();
    return true;
  },

  /** The other side: I opened somebody's link. */
  async openInvite(ownerUid, token) {
    const impl = requireRemote();
    const S = await socialMod();
    const row = await impl.readInvite(ownerUid, token);
    return { invite: row, state: S.inviteState(row, new Date().toISOString()) };
  },

  async acceptInvite(ownerUid, token, ownerName) {
    const impl = requireRemote();
    const settings = await store.getSettings();
    if (!settings.displayName) throw new Error('Choose your display name first.');
    await impl.claimInvite(ownerUid, token, {
      claimedBy: impl.currentUid(),
      claimedName: settings.displayName,
      claimedAt: new Date().toISOString(),
    });
    // They now know about me; this is me adding them, so the connection is
    // mutual from my side immediately rather than waiting on their next visit.
    await this.addConnection(ownerUid, ownerName || 'Friend');
    return true;
  },

  /* --- finding people, and asking to connect (2026-08-29) ---
   *
   * 🚨 The directory reverses a decision this project made deliberately. The
   * whole argument, and Tim's instruction, are in the "Finding people by name"
   * header of js/social.js and above the `directory` block in firestore.rules.
   * Read one of them before changing anything here.
   */

  /**
   * Am I findable? Opt-OUT, defaulting to on.
   *
   * ⚠️ It is a courtesy, not a protection, and the rules say so: a client can
   * always write its own directory row, so this cannot be enforced server-side.
   * Describing it as a privacy control would be the same class of overclaim the
   * disconnect sheet shipped with in 2026-08-24.
   */
  async listed() {
    const settings = await store.getSettings();
    return settings.listedInDirectory !== false;
  },

  async setListed(on) {
    const impl = requireRemote();
    await store.saveSettings({ listedInDirectory: Boolean(on) });
    if (on) {
      const settings = await store.getSettings();
      if (settings.displayName) await impl.writeDirectory(settings.displayName);
    } else {
      await impl.removeDirectory();
    }
    return Boolean(on);
  },

  /**
   * Put my name in the directory, or take it out.
   *
   * ⚠️ FIRE-AND-FORGET AT EVERY CALL SITE. Being findable is a nicety; failing
   * to write a directory row must never stop somebody renaming themselves or
   * signing in. Same discipline as schedulePublish().
   */
  async syncDirectory() {
    if (demo.active()) return false;
    const impl = requireRemote();
    const settings = await store.getSettings();
    if (settings.listedInDirectory === false || !settings.displayName) {
      await impl.removeDirectory();
      return false;
    }
    await impl.writeDirectory(settings.displayName);
    return true;
  },

  /**
   * People whose name matches, minus everybody already connected or asked.
   *
   * ⚠️ Each row is annotated rather than filtered out, because "you are already
   * friends" and "no such person" are completely different answers and a search
   * that silently drops the person you were looking for is the worse of the
   * two. `state` is one of: 'none' | 'connected' | 'asked'.
   */
  async searchPeople(query) {
    const impl = requireRemote();
    const S = await socialMod();
    if (!S.searchKey(query)) return [];
    const [rows, graph] = await Promise.all([
      socialCached('directory', () => impl.searchDirectory()),
      readGraphCached(impl),
    ]);
    const g = S.normalizeGraph(graph);
    const connected = new Set(g.connections.map((c) => c.uid));
    const asked = new Set(g.pending.map((p) => p.uid));
    return S.rankMatches(rows, query).map((r) => ({
      uid: r.uid,
      name: r.name,
      state: connected.has(r.uid) ? 'connected' : asked.has(r.uid) ? 'asked' : 'none',
    }));
  },

  /** One person by uid — what a QR code or a shared link lands on. */
  async personByUid(uid) {
    const impl = requireRemote();
    const S = await socialMod();
    const [rows, graph] = await Promise.all([
      socialCached('directory', () => impl.searchDirectory()),
      readGraphCached(impl),
    ]);
    const row = (rows || []).find((r) => r.uid === uid);
    if (!row) return null;
    const g = S.normalizeGraph(graph);
    return {
      uid: row.uid,
      name: row.name,
      state: g.connections.some((c) => c.uid === uid) ? 'connected'
        : g.pending.some((p) => p.uid === uid) ? 'asked' : 'none',
    };
  },

  /**
   * Ask somebody to connect.
   *
   * ⚠️ MY GRAPH IS NOT WIDENED HERE — they go on `pending`, not `connections`.
   * Adding them outright would put them in my `viewers` list, which is me
   * publishing my training to somebody who has not agreed to anything, and it
   * would show them on my friends list as a friend before they were one. A
   * request is a message; the friendship starts when they say yes.
   */
  async sendRequest(uid, name) {
    if (demo.active()) throw new Error('The demo account cannot add real people.');
    const impl = requireRemote();
    const S = await socialMod();
    const settings = await store.getSettings();
    if (!settings.displayName) throw new Error('Choose your display name first.');
    if (uid === impl.currentUid()) throw new Error('That is you.');

    const graph = await readGraphFresh(impl);
    const g = S.normalizeGraph(graph);
    if (g.connections.some((c) => c.uid === uid)) throw new Error('You are already connected.');

    await impl.sendRequest(uid, settings.displayName);
    if (!g.pending.some((p) => p.uid === uid)) {
      g.pending.push({ uid, name: String(name || '').slice(0, 60), at: todayISO() });
    }
    await impl.writeGraph(g);
    socialWrote();
    return true;
  },

  /** Take back one I sent, before they answer it. */
  async withdrawRequest(uid) {
    const impl = requireRemote();
    const S = await socialMod();
    // Their copy first: dropping it from my list while it still sits in their
    // account is the state where they can accept something I think I cancelled.
    await impl.deleteRequest(uid, impl.currentUid());
    const g = S.normalizeGraph(await readGraphFresh(impl));
    g.pending = g.pending.filter((p) => p.uid !== uid);
    await impl.writeGraph(g);
    socialWrote();
    return true;
  },

  /** Who has asked to connect with me. */
  async requests() {
    if (demo.active()) return [];
    const impl = requireRemote();
    const S = await socialMod();
    const rows = await impl.listRequests(impl.currentUid());
    return rows.map((r) => S.readableRequest(r)).filter(Boolean);
  },

  /**
   * Say yes.
   *
   * ⚠️ THIS NEEDS NO WRITE INTO THEIR ACCOUNT, and that is the nicest property
   * of the design. Adding them to my graph republishes with them in `viewers`,
   * which makes my shared document readable to them under the rule that has
   * existed since 2026-08-18 — so their client learns they were accepted by an
   * existing read succeeding. No "accepted" flag, no reverse tombstone, no new
   * permission. ⚠️ It is EVENTUAL on their side, like mutual disconnect, and
   * the screen says so.
   *
   * The request is deleted only AFTER the connection is written, for the same
   * reason the handoff is: the other order loses the offer if the write fails.
   */
  async acceptRequest(uid, name) {
    const impl = requireRemote();
    await this.addConnection(uid, name);
    await impl.deleteRequest(impl.currentUid(), uid).catch(() => {});
    socialWrote();
    return true;
  },

  /** Say no. Nothing is written to my graph, and they are not told. */
  async declineRequest(uid) {
    const impl = requireRemote();
    await impl.deleteRequest(impl.currentUid(), uid);
    socialWrote();
    return true;
  },

  /**
   * Turn any of my accepted requests into connections.
   *
   * ⚠️ THE PROBE *IS* THE NOTIFICATION. For each person I have asked, try to
   * read what they share. A refusal means they have not accepted (or have
   * declined, which is indistinguishable and deliberately so — nobody is told
   * they were turned down). A document coming back means I am in their viewers
   * list, which only their own accept could have put me in.
   *
   * ⚠️ ONLY PEOPLE I ASKED ARE PROBED, and that is the access control: nothing
   * anybody else writes anywhere can add them to my friends list. Run on the
   * Friends screen rather than on a timer, for the same reason disconnects are
   * — that is where somebody would notice the result, and a background job that
   * republishes is a background job that can surprise you.
   */
  async processAcceptedRequests() {
    if (demo.active()) return 0;
    const impl = requireRemote();
    const S = await socialMod();
    const g = S.normalizeGraph(await readGraphCached(impl));
    if (!g.pending.length) return 0;

    /* 🚨 THE FRIENDS DOCUMENT, NOT ANY DOCUMENT — and getting this wrong on
     * 2026-09-03 would have added strangers to people's friends lists.
     *
     * The probe IS the notification: a document coming back means I am in their
     * viewers list, which only their own accept could have put me in. That was
     * airtight while every published document was gated on `viewers` — and it
     * stopped being airtight the moment a PUBLIC account existed, because its
     * public document answers everybody. Somebody I asked, who never replied,
     * whose account happens to be public, would have been silently promoted to
     * an accepted friend on the next visit to this screen.
     *
     * So the test is the audience, not the answer. Only `friends` proves it. */
    const answers = await Promise.all(g.pending.map((p) =>
      this.friend(p.uid)
        /* ⚠️ A LEGACY DOCUMENT IS ALSO PROOF, and for the same reason the
         * friends document is: every tier document was gated on its own
         * `viewers` list, and there was no public tier for anybody to read
         * without being on one. Excluding them would leave a request accepted
         * just before the change unrecognised until the accepter opened the app
         * — which is the exact class of stall this whole fallback exists for. */
        .then((r) => (r && r.doc && (r.legacy || r.audience === S.FRIENDS) ? p : null))
        .catch(() => null)));
    const accepted = answers.filter(Boolean);
    if (!accepted.length) return 0;

    // One read-modify-write for the lot: this runs on a screen paint, and N
    // separate graph writes is N chances to clobber each other.
    const fresh = S.normalizeGraph(await readGraphFresh(impl));
    for (const p of accepted) {
      if (fresh.connections.some((c) => c.uid === p.uid)) continue;
      fresh.connections.push({
        uid: p.uid,
        // Their published name beats the one I typed when I searched.
        name: String(p.name || '').slice(0, 60),
        since: todayISO(),
      });
    }
    const done = new Set(accepted.map((p) => p.uid));
    fresh.pending = fresh.pending.filter((p) => !done.has(p.uid));
    await impl.writeGraph(fresh);
    socialWrote();
    await republish().catch(() => {});
    return accepted.length;
  },

  /* --- reading a friend --- */

  /**
   * What one person has shared with me — a friend, or anybody public.
   *
   * ⚠️ IT IS NOT ONLY FRIENDS ANY MORE (2026-09-03) and the name is kept because
   * forty call sites use it. Two documents are tried at once: `friends`, which
   * answers if they have accepted me, and `public`, which answers if their
   * account is public. A refusal is the normal answer for the one that is not
   * mine to read, never an error.
   *
   * ⚠️ BOTH AT ONCE, not friends-then-public. The serial version spends a whole
   * network round trip on the refusal, and the feed multiplies that by every
   * friend. Precedence is applied to the ANSWERS instead — friends wins where
   * both come back, because that document is the one with body weight in it.
   */
  async friend(uid) {
    const impl = requireRemote();
    const S = await socialMod();
    const docs = await Promise.all(
      S.PROBE_ORDER.map((audience) => impl.readShared(uid, audience).catch(() => null)));
    for (let i = 0; i < S.PROBE_ORDER.length; i++) {
      if (docs[i]) return { audience: S.PROBE_ORDER[i], doc: docs[i], legacy: false };
    }

    /* 🚨 AND THEN THE TIER DOCUMENTS, for a friend who has not opened the app
     * since 2026-09-03. See the header above LEGACY_AUDIENCES in social.js: each
     * account migrates its own documents on its own device, so between one
     * person updating and the other opening the app, THIS is the only thing
     * standing between them and their friend vanishing from every screen.
     *
     * ⚠️ SECOND, NEVER FIRST, and only when the new documents are absent — a
     * migrated account must never be read through its old copy, which is stale
     * by definition and may list viewers it no longer has.
     *
     * ⚠️ The reads are serial-in-parallel like the pair above, and a refusal is
     * not billed, so the cost of this for a MIGRATED friend is zero: the loop
     * above returns before it is reached. */
    const legacy = await Promise.all(
      S.LEGACY_AUDIENCES.map((tier) => impl.readShared(uid, tier).catch(() => null)));
    for (let i = 0; i < S.LEGACY_AUDIENCES.length; i++) {
      if (legacy[i]) return { audience: S.LEGACY_AUDIENCES[i], doc: legacy[i], legacy: true };
    }
    return { audience: null, doc: null, legacy: false };
  },

  /* --- reactions: kudos + comments (Open work 0l) --- */

  /**
   * Everything reacted onto one person's workouts, grouped per session.
   * Works for a friend's uid (the feed's counts) and for your own (what
   * landed on YOUR workouts — the receiving half, without which kudos would
   * be write-only and pointless).
   */
  async reactionsFor(ownerUid) {
    if (demo.active()) return new Map();
    const impl = requireRemote();
    const S = await socialMod();
    const rows = await impl.listReactions(ownerUid);
    return S.groupReactions(rows, impl.currentUid());
  },

  /** Toggle my kudos on a friend's session. Returns true if it is now given. */
  async toggleKudos(ownerUid, sessionId, hasIt) {
    if (demo.active()) throw new Error('The demo account cannot react to real people.');
    const impl = requireRemote();
    const S = await socialMod();
    const me = impl.currentUid();
    if (!me) throw new Error('Not signed in.');
    const id = S.kudosId(sessionId, me);
    if (hasIt) {
      await impl.deleteReaction(ownerUid, id);
      return false;
    }
    const settings = await store.getSettings();
    await impl.writeReaction(ownerUid, id, {
      kind: S.KUDOS,
      sessionId,
      from: me,
      fromName: String(settings.displayName || '').slice(0, 60),
      text: '',
    });
    return true;
  },

  async addComment(ownerUid, sessionId, text) {
    if (demo.active()) throw new Error('The demo account cannot react to real people.');
    const impl = requireRemote();
    const S = await socialMod();
    const me = impl.currentUid();
    if (!me) throw new Error('Not signed in.');
    const clean = S.cleanCommentText(text);
    const settings = await store.getSettings();
    const id = S.commentId(sessionId, me, Date.now().toString(36));
    await impl.writeReaction(ownerUid, id, {
      kind: S.COMMENT,
      sessionId,
      from: me,
      fromName: String(settings.displayName || '').slice(0, 60),
      text: clean,
    });
    return { id, text: clean };
  },

  /** Sender takes back their own; owner moderates their workouts' thread. */
  async removeReaction(ownerUid, reactionId) {
    if (demo.active()) throw new Error('The demo account cannot react to real people.');
    return requireRemote().deleteReaction(ownerUid, reactionId);
  },

  /**
   * Repair a connection's stored display name from what they publish.
   *
   * ⚠️ WHY A PLACEHOLDER CAN BE STORED AT ALL: accepting somebody's invite
   * happens BEFORE they have accepted you back, so their published profile is
   * not readable yet and the graph stores 'Friend'. Their real name becomes
   * readable the moment they accept — but nothing ever went back to fix the
   * stored row, so Tim's friend showed as "Friend" in every list while her
   * own page (which reads the published doc) showed "Autumn Dossey". Found
   * by Tim, 2026-08-26. Screens that show a placeholder call this; it
   * persists the published name so every other screen is right from then on.
   * A real stored name is never overwritten — you may have renamed them
   * deliberately, and their published name is theirs to change, not to
   * impose.
   */
  async healConnectionName(uid) {
    const impl = requireRemote();
    const graph = await readGraphFresh(impl);
    const row = graph.connections.find((c) => c.uid === uid);
    if (!row) return null;
    if (row.name && row.name !== 'Friend') return row.name;
    const { doc } = await this.friend(uid);
    const published = doc && doc.profile && typeof doc.profile.name === 'string'
      ? doc.profile.name.trim().slice(0, 60) : '';
    if (!published) return row.name || null;
    row.name = published;
    // No republish: viewers derive from uid and tier, and the name is a
    // local label — nothing another account can read changed.
    await impl.writeGraph(graph);
    socialWrote();
    return published;
  },

  /* --- handoffs: giving a friend the session you recorded for them ---
   *
   * Open work 0e's friend half. ⚠️ TIM'S DECISION IS THE SHAPE: *"the data is
   * saved to each user's specific account"* — by THEM accepting it. A direct
   * write would need permission on their `sessions` document, which holds
   * every session they have ever recorded, and there is no narrower grant to
   * make. So the recorder OFFERS and the recipient's own client accepts, which
   * also means they see what was logged in their name before it lands.
   */

  /**
   * Offer a guest session to the friend it was recorded for.
   *
   * ⚠️ The id is DETERMINISTIC on the guest session, so offering twice is one
   * offer rather than two. The same argument the kudos id makes, and it matters
   * more here: a duplicated offer accepted twice is a duplicated workout.
   */
  async offerSession(uid, session, guestName) {
    const impl = requireRemote();
    const settings = await store.getSettings();
    const clean = {
      // Only the keys the rules allow, and only the ones a session needs. The
      // guest row's own id is deliberately NOT reused — see acceptHandoff().
      date: session.date,
      workoutName: String(session.workoutName || guestName || 'Workout').slice(0, 80),
      entries: Array.isArray(session.entries) ? session.entries : [],
    };
    if (session.workoutId) clean.workoutId = session.workoutId;
    if (session.startedAt) clean.startedAt = session.startedAt;
    if (session.finishedAt) clean.finishedAt = session.finishedAt;
    if (session.location) clean.location = session.location;

    await impl.writeHandoff(uid, `h_${session.id}`, {
      from: impl.currentUid(),
      fromName: String(settings.displayName || '').slice(0, 60),
      session: clean,
    });
    return true;
  },

  /** What has been offered to me, newest first. */
  async handoffs() {
    const impl = requireRemote();
    const rows = await impl.listHandoffs(impl.currentUid());
    return rows.sort((a, b) => instantOf(b.at) - instantOf(a.at));
  },

  /**
   * Accept one: write it into MY OWN sessions, then clear the offer.
   *
   * ⚠️ THIS IS THE RECIPIENT'S OWN CLIENT WRITING TO THEIR OWN ACCOUNT, under
   * the owner-only rules that have not changed. Nothing about accepting needs a
   * foreign permission — which is the entire reason the feature has this shape.
   *
   * ⚠️ NOT the sender's id. The sender's id belongs to a row in THEIR
   * guestSessions, and reusing it would tie two people's records together by a
   * key neither of them controls — so deleting one would look like it should
   * affect the other. The offer is a message, not a shared object.
   *
   * 🔄 BUT DERIVED FROM THE OFFER'S ID since 2026-09-27 (group workouts now
   * apply on their own — see autoApplyHandoffs). Two appliers racing — two
   * tabs, a phone and a laptop, an auto-apply and a tap on Add — can each read
   * the offer before either deletes it. With a random id that was two copies
   * of one workout; with `s-<offer id>` the second save is an upsert of the
   * same row, and a row already saved is not written again.
   *
   * ⚠️ And the offer is deleted only after the session is safely saved. The
   * other order loses somebody's training if the save fails.
   */
  async acceptHandoff(id, known = null) {
    const impl = requireRemote();
    const row = known && known.id === id ? known
      : (await impl.listHandoffs(impl.currentUid())).find((r) => r.id === id);
    if (!row || !row.session) throw new Error('That workout is no longer here.');

    const sid = `s-${id}`;
    const existing = (await backend.read('sessions')).find((s) => s && s.id === sid);
    const saved = existing || await store.saveSession({
      ...row.session,
      id: sid,
      acceptedFrom: row.from || null,
    });
    await impl.deleteHandoff(impl.currentUid(), id).catch(() => {});
    // It is my training now, so my friends should see it like any other.
    await republish().catch(() => {});
    return saved;
  },

  /**
   * 🆕 GROUP WORKOUTS APPLY ON THEIR OWN — Tim, 2026-09-27: *"change the group
   * workouts so it automatically applies to the friend's workout system, and
   * they don't need to accept it, however, also make a setting (that is off by
   * default) that makes it so the user does have to accept the workout before
   * it is automatically applied to their system."*
   *
   * ⚠️ STILL THE RECIPIENT'S OWN CLIENT, through acceptHandoff() — the sender
   * cannot write my sessions (owner-only rules, unchanged), so "automatic"
   * means my app accepts every waiting offer for me when it next looks: boot,
   * sign-in, coming back to the foreground, and whenever Home or Friends reads
   * the offers. Same saved shape, same delete, same republish as tapping Add.
   *
   * ⚠️ FRIENDS ONLY. An offer from somebody no longer on my friends list is
   * left where it is, for me to Add or turn down by hand on the Friends screen
   * — dropping it would lose a workout logged in good faith, and applying it
   * would let an ex-friend keep writing into my training.
   *
   * `askBeforeGroupWorkouts` (Settings, off by default) turns all of this off:
   * every offer waits for Add, exactly as before. Offers sent before this
   * shipped follow the same setting.
   *
   * Returns the offers THIS call applied (the caller says so on screen); a
   * call that joins one already running gets [], so the notice shows once.
   * Never throws.
   */
  async autoApplyHandoffs() {
    if (handoffApplying) { await handoffApplying.catch(() => {}); return []; }
    handoffApplying = (async () => {
      if (demo.active()) return [];
      const impl = requireRemote();
      if (!impl.currentUid()) return [];
      const settings = await store.getSettings();
      if (settings.askBeforeGroupWorkouts === true) return [];
      const rows = await impl.listHandoffs(impl.currentUid());
      if (!rows.length) return [];
      const S = await socialMod();
      const graph = S.normalizeGraph(await readGraphCached(impl));
      const friends = new Set(graph.connections.map((c) => c.uid));
      const applied = [];
      for (const row of rows) {
        if (!row || !row.session || !row.from || !friends.has(row.from)) continue;
        try {
          const saved = await this.acceptHandoff(row.id, row);
          applied.push({ id: row.id, fromName: row.fromName || '', session: saved });
        } catch (_) { /* left waiting; the next look tries again */ }
      }
      return applied;
    })();
    try { return await handoffApplying; }
    catch (_) { return []; }
    finally { handoffApplying = null; }
  },

  /** Turn one down. Nothing is written to my training. */
  async declineHandoff(id) {
    const impl = requireRemote();
    await impl.deleteHandoff(impl.currentUid(), id);
    return true;
  },

  /** Take back one I sent, before they act on it. */
  async retractHandoff(uid, sessionId) {
    const impl = requireRemote();
    await impl.deleteHandoff(uid, `h_${sessionId}`);
    return true;
  },

  /** Force every projection to be rebuilt — after logging a workout, say. */
  async publish() { return republish(); },

  /**
   * ⚠️ THE BOOT HEAL — republish if what this account has PUBLISHED is older
   * than what it has RECORDED. schedulePublish() keeps projections fresh from
   * now on; this repairs every account that recorded training BEFORE that
   * wiring existed (Autumn's published muscle map was a frozen pre-training
   * snapshot for exactly this reason), and any future publish that failed
   * mid-flight. Self-throttling by nature: when nothing is stale it reads and
   * writes nothing.
   *
   * Fire-and-forget from boot. Returns false rather than throwing everywhere
   * — local mode, demo, offline, no connections — because a heal is an
   * opportunistic repair, not a feature anything waits on.
   */
  async healStalePublish() {
    try {
      if (demo.active()) return false;
      const impl = requireRemote();
      const [graph, settings, S] = await Promise.all([
        readGraphFresh(impl), store.getSettings(), socialMod(),
      ]);
      // ⚠️ A PUBLIC ACCOUNT WITH NO FRIENDS STILL HAS SOMETHING TO KEEP FRESH
      // (2026-09-03). This used to return early on an empty graph, which was
      // right when the only readers were connections; a public document read by
      // strangers is exactly as stale-able and nobody is on the list.
      const wantPublic = S.isPublicAccount(settings.visibility);
      if (!graph.connections.length && !wantPublic) return false;

      // 🔒 2026-12-31: a change whose publish never finished (see markPublishDue).
      const due = readPublishDue();
      if (due[impl.currentUid() || ''] || due['']) {
        await republish();
        return true;
      }

      let newest = null;
      const publishedIds = [];
      const present = new Set();
      // 2026-09-16 — see the block below the loop. Set when a document that IS
      // published was written before `connections` existed.
      let preConnections = false;
      // 2026-09-26 — see the block below the loop. A live document with no map.
      let mapless = false;
      // 2026-09-27 — the `assumed` list of each live document that has a map.
      const publishedAssumed = [];
      // ⚠️ The legacy tier documents are read too, and on purpose: an account
      // that has not published since the model changed has its newest timestamp
      // in one of them, and skipping them would make every such account look
      // "never published" and republish on every single boot.
      for (const audience of [...S.AUDIENCES, ...LEGACY_TIERS]) {
        const d = await impl.readShared(impl.currentUid(), audience).catch(() => null);
        if (!d) continue;
        present.add(audience);
        // Only the two live audiences are asked the shape question. A legacy
        // tier document has never had `connections` and never will — it is
        // deleted on the next publish, and `sharedTiersCleared` below is what
        // makes that publish happen.
        if (S.AUDIENCES.includes(audience) && !Array.isArray(d.connections)) preConnections = true;
        if (S.AUDIENCES.includes(audience) && Array.isArray(d.activity)) {
          for (const a of d.activity) if (a && a.id != null) publishedIds.push(a.id);
        }
        if (S.AUDIENCES.includes(audience)
            && !(d.strength && Array.isArray(d.strength.muscles) && d.strength.muscles.length)) {
          mapless = true;
        } else if (S.AUDIENCES.includes(audience)) {
          // 2026-09-27: what this map was ranked on — see the block below the loop.
          publishedAssumed.push(Array.isArray(d.strength.assumed) ? [...d.strength.assumed].sort().join('|') : '');
        }
        if (typeof d.publishedAt === 'string'
            && (!newest || Date.parse(d.publishedAt) > Date.parse(newest))) {
          newest = d.publishedAt;
        }
      }

      /* 🚨 WHAT IS PUBLISHED MUST MATCH WHAT THE SETTING SAYS, and this check is
       * what makes a change to the DEFAULT reach accounts that already exist.
       *
       * Tim, 2026-09-03, hours after the setting shipped: *"Change this now so
       * everyone's information is public."* Flipping the default only changes
       * what `normalizeVisibility()` computes — every account that had already
       * published carried on with exactly the documents it had, because nothing
       * writes on a boot where no training changed. An account would have read
       * as public on its own Friends screen while publishing nothing a stranger
       * could open, which is the worst of both: a setting that says one thing
       * and a database that does another.
       *
       * ⚠️ IT IS A COMPARISON, NOT A ONE-OFF FLAG. A migration flag would fire
       * once and be spent; this asks "is the public document there when it
       * should be, and gone when it should not be?" on every boot, so it also
       * repairs a publish that half-failed and a setting changed on another
       * device. It costs nothing when the answer is yes — the documents were
       * already read for the timestamp above. */
      const hasPublic = present.has(S.PUBLIC);
      const wantFriends = graph.connections.length > 0;
      if (wantPublic !== hasPublic || (wantFriends && !present.has(S.FRIENDS))) {
        await republish();
        return true;
      }
      /* 🚨 AND SO IS A DOCUMENT WRITTEN BEFORE A FIELD EXISTED — 2026-09-16, the
       * publish that carries `profile.gender`, `profile.age` and `connections`.
       *
       * ⚠️ EVERY ACCOUNT HAS A PUBLISHED DOCUMENT WITHOUT THEM, and nothing
       * else here would ever notice: the timestamp comparison below asks whether
       * training is newer than the last publish, and for somebody who has not
       * trained since, the answer is no, forever. Their friends would see a
       * profile page with no age, no sex and — worse — an EMPTY friends list
       * that is indistinguishable from having no friends. That is the exact
       * shape of the 2026-08-28 incident: nothing lost, nothing re-shared.
       *
       * ⚠️ IT IS A COMPARISON, NOT A ONE-OFF FLAG, for the reason spelled out
       * in the block above: a flag fires once and is spent, where this asks
       * "does what is published have the shape this build writes?" on every
       * boot, so it also repairs a publish that half-failed and an account that
       * has been rolled back and forward. `connections` is the marker because it
       * is ALWAYS written — `[]` for somebody with no friends — where gender and
       * age are legitimately absent on an account that never filled the profile
       * in, and a marker that is allowed to be missing cannot mark anything.
       *
       * It costs no reads: the documents were already fetched for the timestamp
       * above. Once every account has republished, this is permanently false and
       * can be deleted along with the reader's handling of a missing list. */
      if (preConnections) {
        await republish();
        return true;
      }
      // 🚨 AND THE MIGRATION ITSELF IS A REASON TO REPUBLISH. An account whose
      // last publish predates 2026-09-03 has three tier documents and neither of
      // the two a reader now looks for — so its friends see nothing at all until
      // it publishes again. `sharedTiersCleared` is set by that publish and is
      // therefore the flag for "this account has been through the change".
      if (settings.sharedTiersCleared !== true) {
        await republish();
        return true;
      }
      /* 🚨 AND SO IS A DOCUMENT WITH NO MAP THAT COULD NOW HAVE ONE — 2026-09-26.
       * Tim: *"When I compare my body with Autumn, it says 'nothing to compare
       * yet'… even though she has 11 workouts."* A map was refused while gender
       * or a weigh-in was missing, and filling those in used to republish nothing,
       * so the friends copy stayed mapless until the next workout. The timestamp
       * test below cannot see that: no workout is newer than the document.
       * 🔄 2026-09-27: the refusal is gone, so this is also what heals a mapless
       * document an OLDER build left behind, the first boot on this one.
       *
       * ⚠️ ONLY WHEN THE MAP WOULD NOW BUILD, so a document that is mapless for
       * a reason still true (nothing rateable) is not rewritten on
       * every boot. The build is paid only on a mapless document. */
      if (mapless && await buildStrengthShare().catch(() => null)) {
        await republish();
        return true;
      }
      /* 🚨 AND SO IS A MAP RANKED ON AN ASSUMPTION THE PROFILE NO LONGER NEEDS
       * (or newly needs) — 2026-09-27. Since then an incomplete profile publishes
       * its map on a stated assumption (`strength.assumed`); once the gender or a
       * weigh-in lands without a publish (another device, an older build), the
       * friend's copy would keep saying "Assumed male" for good. Compared against
       * the SAME function the map was built with, and cheap: one profile read,
       * no rating. */
      if (publishedAssumed.length) {
        const { withAssumptions } = await import('./strength-standards.js');
        const now = [...withAssumptions(await store.getProfile()).assumed].sort().join('|');
        if (publishedAssumed.some((a) => a !== now)) {
          await republish();
          return true;
        }
      }
      const sessions = await store.getSessions();
      if (!S.needsRepublish({ sessions, publishedAt: newest, publishedIds })) return false;
      await republish();
      return true;
    } catch (_) { return false; }
  },
};

/* 🆕 EB-6 (2026-09-27): THE MUSCLE MAP'S TYPO SCREEN, FOR DATA'S BESTS AND
 * CHARTS. One rule, imported (js/personal-bests.js typoQuarantine), never a
 * second copy here. Loaded on demand like the rating modules, so the store
 * does not pull it into boot. If it cannot load, nothing is held — the old
 * behaviour, never an error. */
let typoScreenPromise = null;
function typoScreen() {
  if (!typoScreenPromise) {
    typoScreenPromise = import('./personal-bests.js')
      .then((m) => (typeof m.typoQuarantine === 'function' ? m.typoQuarantine : () => new Set()))
      .catch(() => { typoScreenPromise = null; return () => new Set(); });
  }
  return typoScreenPromise;
}

/** A Firestore Timestamp, a Date or an ISO string -> milliseconds. */
function instantOf(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

/* ------------------------------------------------------------------ *
 * Derived data used by the graph + calendar
 * ------------------------------------------------------------------ */

// Flattens sessions and benchmarks into one time series per exercise.
// Session value for a given field = the best set that day (max, except time-only which uses max too).
export async function seriesForExercise(exerciseId, field, source = null, rows = null) {
  // See the note on activityByDate() for what `rows` is.
  const [sessions, benchmarks] = rows
    ? [rows.sessions || [], rows.benchmarks || []]
    : await Promise.all([store.getSessions(), store.getBenchmarks()]);
  const points = [];

  /* 🆕 EB-6 (2026-09-27): every set is screened for typos first (the muscle
   * map's rule, personal-bests.js typoQuarantine), and a held set gives no
   * value to any field's line. Screened on the typed weight × reps with one
   * consistent estimate (Epley), which is all the screen compares. Held sets
   * ride on `.held` of the returned array, never deleted. */
  const typoQuarantine = await typoScreen();
  const setRows = [];
  const screenRow = (date, set, isBenchmark) => {
    const w = Number(set && set.weight), r = Number(set && set.reps);
    if (!(w > 0) || !(r >= 1)) return;
    setRows.push({ date, weight: w, reps: r, estimate: w * (1 + r / 30), isBenchmark, set });
  };
  if (source !== 'benchmark') {
    for (const s of sessions) {
      for (const entry of entriesFor(s, exerciseId)) for (const set of allSetsOf(entry.sets)) screenRow(s.date, set, false);
    }
  }
  if (source !== 'workout') {
    for (const b of benchmarks) if (b.exerciseId === exerciseId && b.values) screenRow(b.date, b.values, true);
  }
  let heldRows;
  try { heldRows = typoQuarantine(setRows); } catch (_) { heldRows = new Set(); }
  const heldSets = new Set([...heldRows].map((h) => h.set));

  if (source !== 'benchmark') {
    for (const s of sessions) {
      // Every entry for this exercise, not just the first — see entriesFor().
      // The day's best set is the best across all of them.
      const vals = entriesFor(s, exerciseId)
        .flatMap((entry) => allSetsOf(entry.sets).filter((set) => !heldSets.has(set)).map((set) => set[field]))
        .filter((v) => typeof v === 'number' && !Number.isNaN(v));
      if (!vals.length) continue;
      points.push({ date: s.date, value: Math.max(...vals), source: 'workout', label: s.workoutName });
    }
  }

  if (source !== 'workout') {
    for (const b of benchmarks) {
      if (b.exerciseId !== exerciseId) continue;
      if (b.values && heldSets.has(b.values)) continue;
      const v = b.values ? b.values[field] : undefined;
      if (typeof v !== 'number' || Number.isNaN(v)) continue;
      points.push({ date: b.date, value: v, source: 'benchmark', label: 'Benchmark' });
    }
  }

  // one point per day — keep the best
  const byDate = new Map();
  for (const p of points) {
    const prev = byDate.get(p.date);
    if (!prev || p.value > prev.value) byDate.set(p.date, p);
  }

  const series = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  series.held = [...heldRows].map((h) => ({ date: h.date, weight: h.weight, reps: h.reps, value: h.set[field] }));
  return series;
}

// Body weight as a chartable series, in the same {date, value} shape the line
// chart takes for everything else. Already one row per day and already sorted,
// so this is a rename — but it keeps the view out of the storage shape.
export async function bodyWeightSeries(rows = null) {
  /* ⚠️ A FRIEND'S WEIGH-INS ARE OFTEN ABSENT AND THAT IS NOT AN ERROR. Body
   * weight is the one field that never goes in a public document and is opt-in
   * even for friends, so `rows.bodyWeight` is frequently an empty list. The
   * caller gets [] and the chart offers no body-weight line, which is correct. */
  const src = rows ? (rows.bodyWeight || []) : await store.getBodyWeights();
  return src.map((r) => ({ date: r.date, value: r.weight, source: 'bodyweight' }));
}

/* ------------------------------------------------------------------ *
 * Rep-normalised series
 * ------------------------------------------------------------------ */

// A benchmark is a deliberate test taken fresh; a set logged mid-workout comes
// after whatever else the session had already done. They are not the same
// measurement and charting them as one line is misleading — benchmarks are the
// default because that is the series someone means when they ask "am I getting
// stronger?".
export const SOURCES = ['benchmark', 'workout'];
export const SOURCE_LABEL = { benchmark: 'Benchmarks', workout: 'Workouts' };

// Every recorded (weight, reps) pair for one exercise, one row per SET.
// Sets are kept individually rather than reduced per day, because the rep count
// that appears most often is counted over real observations — a workout of
// 3 x 10 genuinely contributes three tens.
export async function weightRepObservations(exerciseId, source = null, rows = null) {
  /* ⚠️ `rows` IS A FRIEND'S PUBLISHED TRAINING (2026-09-03) — `{sessions,
   * benchmarks}` straight out of their document. Everything above this line
   * about what counts as an observation is then true of their chart as well as
   * yours, because it is the same walk.
   *
   * ⚠️ THEIR SESSION ROWS NAME THE EXERCISE DIFFERENTLY: the projection publishes
   * `entries[].name`, not `exerciseName`, and benchmark rows publish `name` too.
   * Only `exerciseId` is used for matching here, which both shapes carry, and the
   * label is read defensively below for the same reason. */
  const [sessions, benchmarks, exMap] = rows
    ? [rows.sessions || [], rows.benchmarks || [], await store.getExerciseMap()]
    : await Promise.all([store.getSessions(), store.getBenchmarks(), store.getExerciseMap()]);
  const out = [];

  // ⚠️ A BODY-WEIGHT LIFT WITH NOTHING IN THE WEIGHT BOX IS STILL A SET —
  // 2026-09-13, plan §2.7. A pull-up logged as 0 × 12 used to be no observation
  // at all, because "weight > 0" was the test for a real set. For an exercise
  // with a published body-weight fraction the resistance is the body, and the
  // box is the ADDED part, which is legitimately nothing. Everything else keeps
  // the old rule: no weight, no observation.
  const bodyLift = Boolean(bodyWeightFractionFor(exMap.get(exerciseId)));

  const push = (date, weight, reps, src, label) => {
    const w = Number(weight), r = Number(reps);
    if (!(r >= 1) || Number.isNaN(r)) return;
    if (!(w > 0) && !bodyLift) return;
    out.push({ date, weight: w > 0 ? w : 0, reps: Math.round(r), source: src, label });
  };

  if (source !== 'benchmark') {
    for (const s of sessions) {
      // ⚠️ Every entry, and every SET of every entry. This function's whole
      // contract is "one row per set" — the modal rep count is counted over
      // these rows — so a second entry going unread is a set that was
      // performed and does not vote. See entriesFor().
      for (const entry of entriesFor(s, exerciseId)) {
        // `workoutName` is what a private row calls it and `name` is what a
        // published one does — the label is decoration on the chart's hover
        // readout, so it degrades rather than being made a special case.
        const label = s.workoutName || s.name || '';
        // 🆕 2026-10-17: drops and myo-rep minis too — the bests count them
        // (allSetsOf), so a best set made on a drop was missing from the chart.
        for (const set of allSetsOf(entry.sets)) push(s.date, set.weight, set.reps, 'workout', label);
      }
    }
  }
  if (source !== 'workout') {
    for (const b of benchmarks) {
      if (b.exerciseId !== exerciseId) continue;
      const v = b.values || {};
      push(b.date, v.weight, v.reps, 'benchmark', 'Benchmark');
    }
  }

  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// The rep count everything gets compared at, by default.
//
// ⚠️ ONLY SETS THE CHART CAN DRAW GET A VOTE — 2026-09-13, plan §2.2. Three
// 25-rep sets beside one 205 × 5 used to make the target 20 (the ceiling), and
// the chart then opened on the one set it could draw, restated at 20 reps. A
// set over 15 reps is dropped from the series (D5), so letting it choose the
// rep count the survivors are compared at was the burnout set steering a chart
// it is not on.
export async function defaultTargetReps(exerciseId, source = null, rows = null) {
  const obs = await weightRepObservations(exerciseId, source, rows);
  return modalReps(obs.filter((o) => isRankableSet(o.reps)));
}

// One point per day, every point expressed as the weight you would have lifted
// at `targetReps`.
//
// Per-day pick: if any set that day was actually done at the target rep count,
// that set wins (heaviest of them) and the point is marked `actual` — a real
// measurement always beats an estimate. Otherwise the set with the highest
// estimated 1RM wins and the point is marked as an estimate.
//
// ⚠️ D5 IS ENFORCED HERE TOO — 2026-09-13, plan §2.2. A set above 15 reps is
// not a source for a point: the formula restates 135 × 25 as 189.7 lb at ten
// reps, which beat a real 205 × 5 on the same day, and three 25-rep sets used
// to push the chart's own target past the app's ceiling. What was dropped is
// COUNTED rather than hidden, on the returned array itself: `dropped` (sets)
// and `droppedMaxReps` (the highest rep count among them), so the caption can
// say "3 sets over 15 reps not used" without a second walk. An array with two
// named properties rather than a `{ points, dropped }` object, because every
// caller and twenty assertions read this as a list and nothing about the list
// changed.
//
// ⚠️ WHAT IS PLOTTED FOR A BODY-WEIGHT LIFT IS THE TOTAL RESISTANCE — plan §2.7.
// A pull-up at +25 with a 180 lb weigh-in on the day is a 205 lb lift and is
// charted as one; an assisted pull-up at 70 lb of help is 110 lb and RISES as
// the help falls, which the added-load number had exactly backwards (see
// e1rm.js, canNormalize). Each such point carries `bodyIncluded: true` and
// `load` so the screen can say "body weight included". With no weigh-in on
// record the lift is not chartable at all — chartableExercises() refuses it
// and this returns nothing for it — which is the old behaviour, and the
// sentence "log a weigh-in and this becomes chartable" is finally true.
// `weight` on a point is still the number that was TYPED (per hand for a
// dumbbell), because that is what the hover readout prints beside the reps.
export async function normalizedSeries(exerciseId, targetReps, source = null, rows = null) {
  const target = clampReps(targetReps);
  const out = [];
  out.dropped = 0;
  out.droppedMaxReps = 0;
  if (target === null) return out;

  const [exMap, bodyWeights] = rows
    ? [await store.getExerciseMap(), rows.bodyWeights || rows.bodyWeight || []]
    : await Promise.all([store.getExerciseMap(), store.getBodyWeights()]);
  const exercise = exMap.get(exerciseId) || null;
  const bodyLift = Boolean(bodyWeightFractionFor(exercise));
  // Weigh-in of the SET'S date, resolved once per day rather than once per set.
  const bwCache = new Map();
  const bodyWeightFor = (date) => {
    if (!bwCache.has(date)) bwCache.set(date, bodyWeightOn(bodyWeights, date));
    return bwCache.get(date);
  };

  const cands = [];
  for (const o of await weightRepObservations(exerciseId, source, rows)) {
    if (!isRankableSet(o.reps)) {
      out.dropped += 1;
      out.droppedMaxReps = Math.max(out.droppedMaxReps, o.reps);
      continue;
    }
    const bw = bodyLift ? bodyWeightFor(o.date) : null;
    const est = setE1rm(exercise, o.weight, o.reps,
      bw ? { bodyWeight: bw.weight, bodyWeightQuality: bw.quality } : undefined);
    if (!est) continue;
    // The weight this chart is in: per hand for a dumbbell (what was typed and
    // what the "/side" badge promises), the total resistance for a body-weight
    // lift, the bar for everything else.
    const plotted = est.perSide ? est.perSideWeight : est.load;
    const isActual = o.reps === target;
    const value = isActual ? plotted : normalizeWeight(plotted, o.reps, target);
    if (!(value > 0)) continue;

    const cand = {
      date: o.date,
      value,
      actual: isActual,
      weight: o.weight,
      reps: o.reps,
      source: o.source,
      label: o.label,
      rank: est.e1rm,
      load: est.load,
      perSide: est.perSide,
      bodyIncluded: est.bodyIncluded,
      assist: est.assist,
    };
    cands.push(cand);
  }

  /* 🆕 EB-6 (2026-09-27): a set the typo screen holds (a 1350×5 slip for
   * 135×5) is not a point: it spiked the chart and stretched its scale for
   * good. Left out of the line, and listed on `out.held` so the chart can draw
   * it hollow — never deleted. Lighter sets that day still make the point. */
  const typoQuarantine = await typoScreen();
  let held;
  try {
    held = typoQuarantine(cands.map((c) => ({
      date: c.date, reps: c.reps, estimate: c.rank, isBenchmark: c.source === 'benchmark',
      weight: c.bodyIncluded ? c.load : c.weight, cand: c,
    })));
  } catch (_) { held = new Set(); }
  const heldCands = new Set([...held].map((h) => h.cand));
  out.held = [...heldCands];

  const byDate = new Map();
  for (const cand of cands) {
    if (heldCands.has(cand)) continue;
    const prev = byDate.get(cand.date);
    if (!prev) { byDate.set(cand.date, cand); continue; }
    // A real measurement at the target always outranks an estimate.
    if (prev.actual !== cand.actual) { if (cand.actual) byDate.set(cand.date, cand); continue; }
    // By the value plotted, not `rank`: they order light sets differently since
    // 2026-12-29 (normalizeWeight, e1rm.js), and the point must be the day's best.
    if (cand.value > prev.value) byDate.set(cand.date, cand);
  }

  out.push(...[...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)));
  return out;
}

/* ------------------------------------------------------------------ *
 * Muscle-group strength ranking
 * ------------------------------------------------------------------ */

// Ranks from BOTH benchmarks and sets logged in a workout, best estimate wins.
//
// This is not a breach of D14. That rule is about charting a trend: two sources
// on one line make strength look like it swings wildly, and keeping one point
// per day silently threw the loser away. Neither applies to a single best
// estimate, which is all this screen asks for. Ranking on benchmarks alone left
// the best screen in the app permanently grey for anyone who just logs their
// workouts — which is most people, and the whole point of the app.
//
// A set logged mid-workout comes after everything else the session did, so it
// UNDERSTATES: it will rarely beat a fresh benchmark, and when it does, that is
// real evidence the lifter has moved on since they last tested. Taking the max
// is therefore the conservative reading, not an optimistic one.
//
// What must never happen is the source going unsaid — an inference must not look
// like a measurement (Rule 5). `best.source` carries it and the UI states it.
//
// SINCE 2026-08-17 a muscle is rated from EVERY exercise that trains it, not
// from one named lift. Before this, 11 of 265 exercises could move the map:
// Tim trained everything for a week and got a single reading, because he had
// done hammer curls rather than barbell curls and dumbbell rows rather than
// barbell rows. js/muscle-evidence.js holds the conversions and the confidence
// model; this function's only job is to turn stored records into observations
// and hand them over.
//
// The turning of records into observations now lives in
// js/strength-observations.js, because a FRIEND's rating has to be computed the
// same way from rows this store never held. What is left here is the part that
// is genuinely about MY account: reading it, and dressing a rating up in the
// percentiles and levels the screen shows.
//
// Returns one entry per rankable muscle group that has usable data.
/**
 * Muscle ratings, WITHOUT the profile gate — one estimate in pounds per muscle.
 *
 * 🚨 THE GATE ABOVE IS ABOUT PERCENTILES, NOT ABOUT STRENGTH, and conflating the
 * two cost this app its whole estimate for anybody who has not stepped on a
 * scale. `muscleStrength()` used to return nothing at all when the profile was
 * incomplete: placing somebody against published standards needs their sex and
 * their body weight, and a percentile computed without those is not a weaker
 * claim, it is a different person's.
 *
 * ⚠️ THAT GATE IS NOW A STATED ASSUMPTION RATHER THAN A REFUSAL (2026-09-06,
 * docs/direction.md §3.1) — see `withAssumptions()` — but the distinction this
 * function was extracted for did not move an inch. A percentile still needs a
 * comparison group, which is still either given or assumed and labelled.
 *
 * ⚠️ AND "ROUGHLY WHAT COULD YOU ROW" NEEDS NEITHER. It is their own sets,
 * converted by a published ratio, in pounds. Sending that through the
 * percentile gate meant a lifter with four months of training and no weigh-in
 * was told the app knew nothing about their back — which it plainly did.
 *
 * Body weight still matters where the LOAD depends on it: a pull-up with no
 * weigh-in has an unknown resistance, and `contributionsFor()` refuses it here
 * exactly as it does everywhere else. That is a refusal about one exercise
 * rather than about the account.
 *
 * ⚠️ IT TAKES ROWS, so a FRIEND'S published training can go through the same
 * arithmetic as your own. Called with nothing it reads your store, which is
 * every existing caller. Called with `{ sessions, benchmarks, bodyWeights }` it
 * rates those instead — and that is the only honest way to compare two people:
 * a second implementation for their side would be a second opinion about what a
 * set is worth, and the first time the two disagreed the comparison would be
 * measuring the difference between two functions rather than between two
 * lifters.
 *
 * ⚠️ The exercise LIBRARY always comes from this device, whoever the rows
 * belong to. It is the only one we have, and an exercise the reader's library
 * has never heard of cannot be converted by it — which is a true statement
 * about what this app can work out, and is reported as such.
 *
 * ⚠️ AND THE PERSON'S SEX GOES INTO THE CONVERSION — 2026-09-13, plan §3.6.
 * The ratio between a pull-up and a barbell row is not the same for a woman as
 * for a man (Strength Level's own pages differ by 20–40 % on pulls, body-weight
 * lifts and machines), so `contributionsFor()` reads `opts.sex` and the walk
 * has to be told whose sets these are. Your own comes off the profile; a
 * friend's is `rows.sex`, the sex their published map was built for
 * (`ownSexOf()` in js/shared-map.js), because their profile is not on this
 * device. Null means "not known", and the conversion picks its own default —
 * the same one the percentile assumes, and says so on the screen.
 *
 * @param {object} [rows] { sessions, benchmarks, bodyWeights, sex } — theirs
 * @returns {Promise<Map<string, object>>} muscle -> rateMuscle() result
 */
export async function muscleRatings(rows) {
  return memoized('ratings', () => ratingsKey(rows), () => computeMuscleRatings(rows));
}

async function computeMuscleRatings(rows, { pause = null } = {}) {
  const [benchmarks, sessions, exMap, bodyWeights, sex] = rows
    ? [rows.benchmarks || [], rows.sessions || [], await store.getExerciseMap(), rows.bodyWeights || [],
      rows.sex || null]
    : await Promise.all([
      store.getBenchmarks(), store.getSessions(), store.getExerciseMap(), store.getBodyWeights(),
      store.getProfile().then((p) => p.gender || null),
    ]);
  const [{ rateMuscle }, { buildObservations }, { MUSCLE_LIFTS }] = await Promise.all([
    import('./muscle-evidence.js'),
    import('./strength-observations.js'),
    import('./strength-standards.js'),
  ]);

  // Same walk, same rules, same `today`-passed-in discipline as the rating
  // screen. Two callers, one definition of what a set is worth.
  /* 🆕 `rows.today` — 2026-09-27, for the famous lifters (js/public-figures.js).
   * Their lifts are from 2014, from 1968; rated against the calendar, every one
   * is decades stale and the recency weighting washes the map out to nothing.
   * Rated as of their own most recent lift, the map is them at the time — which
   * is what the comparison claims. Everybody else passes no `today` and gets
   * the calendar, exactly as before. */
  const { byMuscle } = buildObservations({
    sessions, benchmarks, exMap, bodyWeights, sex,
    today: (rows && rows.today) || todayISO(),
  });

  const out = new Map();
  for (const muscle of Object.keys(MUSCLE_LIFTS)) {
    if (pause) await pause();   // idle warm-up only, as in computeMuscleStrength
    // The muscle is passed so the rating can carry the STANDARD's reliability
    // as well as the evidence's — see rateMuscle() (2026-09-04).
    const rating = rateMuscle(byMuscle.get(muscle) || [], muscle);
    if (rating) out.set(muscle, rating);
  }
  return out;
}

/**
 * The muscle map as somebody else will read it — 2026-09-03.
 *
 * 🚨 THIS IS THE OTHER HALF OF "a friend can click on any muscle group like that
 * own user can". js/social.js explains the document shape; this computes it.
 *
 * Two parts, and the split is the whole design:
 *
 *   `muscles` — what does not depend on who you compare against. The estimate,
 *     the confidence, and the recorded sets it was converted from (Rule 5
 *     travels with the number, or a panel on somebody else's screen shows an
 *     inference dressed as a measurement).
 *   `grid`  — what does. One row per comparison combination the sheet offers,
 *     computed HERE because a percentile is a ratio to this person's own body
 *     weight and age, and neither is in the public document.
 *
 * ⚠️ 24 combinations × 13 muscles, two numbers each. Measured at ~9 KB of JSON
 * against a 1 MiB document that is mostly sixty sessions — cheap enough that the
 * alternative (publishing body weight so the reader can do the arithmetic) buys
 * nothing but exposure.
 */
/**
 * `muscleRatings()` output dressed in the shape `muscleStrength()` returns.
 *
 * ⚠️ IT IS THE SAME FIELDS BY THE SAME FUNCTIONS, and the reason it exists at all
 * is that `muscleStrength()` reads THIS device's store and the demo's friends do
 * not live there. Anything that diverges here shows up as a friend's panel
 * disagreeing with the identical panel on your own screen.
 */
async function ratedFromRows(rows, profile) {
  const [ratings, {
    keyLiftFor, percentileFor, levelFor, nextLevelAfter, levelProgress, weightForPercentile,
    standardCaveatFor,
  }, { confidenceBand, tintFor, raiseConfidenceHint }] = await Promise.all([
    // Their sex rides in with their rows: the profile handed in is theirs, and
    // the ratios are sex-specific (plan §3.6).
    muscleRatings({ ...rows, sex: rows.sex || profile.gender || null }),
    import('./strength-standards.js'), import('./muscle-evidence.js'),
  ]);

  const out = new Map();
  for (const [muscle, rating] of ratings) {
    const percentile = percentileFor(rating.estimate, muscle, profile);
    if (percentile === null) continue;
    const level = levelFor(percentile);
    const next = nextLevelAfter(level);
    const nextWeight = next ? weightForPercentile(next.percentile, muscle, profile) : null;
    const top = rating.used[0];
    out.set(muscle, {
      muscle,
      lift: keyLiftFor(muscle),
      estimate: rating.estimate,
      // The "at least X" floor beside it (rateMuscle → atLeastOf); null = none.
      atLeast: rating.atLeast || null,
      confidence: rating.confidence,
      band: confidenceBand(rating.confidence),
      tint: tintFor(rating.confidence),
      basis: rating.kind,
      contributors: rating.used,
      contributorCount: rating.contributorCount,
      // E-3b (wave 2): distinct session DATES — what the 1-session Fair / 2-session
      // Good cap reads, and what the panel's "1 session" line counts.
      sessionCount: rating.sessionCount,
      exerciseCount: rating.exerciseCount,
      hint: raiseConfidenceHint(muscle, rating),
      /* ⚠️ THE MUSCLE'S OWN CAVEAT, AND IT TRAVELS WITH THE NUMBER RATHER THAN
       * LIVING ON THE SCREEN. Core's standards are thinner than every other
       * muscle's (docs/research.md §14). The panel that renders it is the SAME
       * function a friend's map uses, and this field is set on BOTH the local
       * rating and the published projection — so a caveat cannot be lost by
       * being read on somebody else's phone. Null for every other muscle. */
      caveat: standardCaveatFor(muscle),
      // Sets the typo screen set aside (plan §3.2), unchanged, so the panel can
      // say what it did not count. Absent until rateMuscle() reports them.
      quarantined: rating.quarantined || null,
      best: top ? { ...top } : null,
      percentile,
      level,
      next,
      toNext: nextWeight ? Math.max(0, nextWeight - rating.estimate) : null,
      progress: levelProgress(percentile, level),
      confident: Boolean(top && top.reps <= 5),
    });
  }
  return out;
}

export async function buildStrengthShare(rows = null, asProfile = null) {
  /* ⚠️ `rows` AND `asProfile` ARE FOR SOMEBODY WHO IS NOT SIGNED IN HERE — the
   * demo account's invented friends, which is how every screen in this app gets
   * looked at, measured and audited (docs/handbook.md §0.10). Without them a friend's
   * muscle map could not be seen anywhere but on a real second account, which is
   * exactly the state that let the feed's own fixture ship thinner than the wire
   * on 2026-09-02. The publishing path is otherwise identical, deliberately:
   * one function, so the fixture cannot be a tidier shape than the real thing. */
  const {
    percentileFor, levelFor, nextLevelAfter, weightForPercentile,
    allCompareCombos, compareKey, keyLiftFor, withAssumptions,
  } = await import('./strength-standards.js');

  /* 🔄 ~~AN ASSUMED PROFILE IS NEVER PUBLISHED~~ — the 2026-09-06 rule, REVERSED
   * 2026-09-27 at Tim's word. It returned null here whenever gender or a weigh-in
   * was missing, so the owner saw their own map (ranked on a stated assumption)
   * while every friend's Compare said "Nothing to compare yet" — Autumn, 11
   * workouts, no gender on file. Tim: *"I want you to fix the code on your end so
   * that even if there are whatever user errors it still is working as much as it
   * can. Worse case, we just show the information that was previously being
   * shown in the first place, right?"*
   *
   * The old argument was that a reader could not check a grid built on a guessed
   * sex and there was nowhere for the caveat to travel. Both halves are answered
   * now rather than refused:
   *
   *   - 🚨 THE SAME ASSUMPTION AS THE OWNER'S OWN SCREEN, NOT A SECOND ONE. The
   *     profile below is `withAssumptions()`'s overlay — for the owner it is
   *     literally `muscleStrength().profile`, the one their colours were computed
   *     against — and every grid row is re-run through `withAssumptions()` so a
   *     missing weigh-in forces the reference weight on every combination, as it
   *     does on their screen. Their "like me" and a friend's "like them" are the
   *     same numbers (tests/compare-publish.test.mjs pins it muscle by muscle).
   *   - 🚨 THE CAVEAT TRAVELS: `assumed` is published beside the grid (absent when
   *     nothing was assumed), and every screen that draws a friend's map says it
   *     in one line — `assumedNoteFor()` in js/shared-map.js.
   *
   * ⚠️ A LATER PUBLISH REPLACES IT. Saving Body details or a weigh-in republishes
   * (saveProfile / logBodyWeight), and the boot heal republishes a document whose
   * `assumed` no longer matches the profile (healStalePublish). */
  let profile;
  let muscles;
  if (rows) {
    // The demo's friends and the famous lifters — the same rule, not a refusal.
    profile = withAssumptions(asProfile || {});
    muscles = await ratedFromRows(rows, profile);
  } else {
    const s = await muscleStrength();
    // `!s.ready` is still the general "there is no map" answer.
    if (!s || !s.ready) return null;
    profile = s.profile || withAssumptions(await store.getProfile());
    muscles = s.muscles;
  }
  if (!muscles || !muscles.size) return null;

  const assumed = Array.isArray(profile.assumed) ? profile.assumed.slice() : [];
  const ownSex = profile.gender === 'female' ? 'female' : 'male';
  const rated = [...muscles.values()];

  const grid = {};
  for (const combo of allCompareCombos()) {
    // ⚠️ The owner's profile with ONE field replaced. Every other input — sex,
    // age, body weight — has to be theirs, which is the entire reason this runs
    // on their device and not on the reader's. Through `withAssumptions()` so a
    // missing weigh-in reads the reference weight on the `own` rows too, exactly
    // as the owner's screen forces it (the combo would otherwise un-force it and
    // every `own` row would come out empty).
    const asked = withAssumptions({ ...profile, compare: combo });
    const row = {};
    for (const m of rated) {
      const pct = percentileFor(m.estimate, m.muscle, asked);
      if (pct === null) continue;
      const next = nextLevelAfter(levelFor(pct));
      const nextWeight = next ? weightForPercentile(next.percentile, m.muscle, asked) : null;
      row[m.muscle] = [
        pct,
        Number.isFinite(nextWeight) ? Math.max(0, nextWeight - m.estimate) : null,
      ];
    }
    grid[compareKey(combo, ownSex)] = row;
  }

  return {
    muscles: rated.map((m) => ({
      muscle: m.muscle,
      lift: m.lift && m.lift.name ? m.lift.name : (keyLiftFor(m.muscle) || {}).name || null,
      estimate: m.estimate,
      confidence: m.confidence,
      band: m.band ? m.band.name : null,
      basis: m.basis,
      contributorCount: m.contributorCount,
      // E-3b (wave 2): published so a friend's map caps and counts sessions
      // exactly as the owner's does (js/shared-map.js).
      sessionCount: m.sessionCount,
      exerciseCount: m.exerciseCount,
      contributors: (m.contributors || []).map((c) => ({
        exerciseName: c.exerciseName,
        weight: c.weight,
        reps: c.reps,
        date: c.date,
        loadType: c.loadType,
        source: c.source,
        /* ⚠️ THE SET AS PERFORMED, WHERE A HEAVIER ONE SUPERSEDED THIS ROW —
         * 2026-09-21. `reps`/`date` are what the model READ (the conservative
         * truncation); these two are what was actually lifted, and the panel
         * prints them. A friend's page draws through the same `detail()`, so
         * leaving them out would show a stranger a set nobody performed on the
         * one screen whose whole job is showing the working.
         * ⚠️ SPREAD, SO AN UNSUPERSEDED ROW CARRIES NO KEY AT ALL rather than
         * two nulls — most rows in most histories are unsuperseded, and this
         * document has a 1 MB ceiling it stops publishing at (D32). */
        ...(c.performedReps ? { performedReps: c.performedReps } : null),
        ...(c.performedDate ? { performedDate: c.performedDate } : null),
        /* ── 🚨 THE TWO "MORE DETAILS" COLUMNS — 2026-09-21 ──────────────────
         *
         * `estimate` is what THIS set alone would have called the muscle, in
         * the key lift's terms — `raw / c.ratio` where the observation is built
         * (js/strength-observations.js). `share` is the fraction of the final
         * number it actually bought: its blend weight over the total, written
         * onto the row by `rateMuscle()` (js/muscle-evidence.js). A row
         * printing 155 beside a share of 8 % is the sentence that explains why
         * the rating did not come out at 155.
         *
         * 🚨 THEY TRAVEL FOR THE SAME REASON `performedReps` DOES, one line up:
         * `detail()` in js/views-muscles.js draws a friend's panel through the
         * SAME function as your own. Left out, the "More details" button gives
         * a stranger two columns of dashes on the one screen whose entire job
         * is showing the working — an answer published without its working,
         * which is the shape this project keeps refusing.
         *
         * ⚠️ NEITHER IS DERIVABLE FROM WHAT THE DOCUMENT ALREADY CARRIES, so
         * this is a real widening rather than a convenience. `estimate` needs
         * the exercise's contribution ratio (the row publishes a NAME, never an
         * exerciseId) and a body weight on any body-weight lift; `share` needs
         * σ, recency, fatigue and evidence weight, none of which travel.
         *
         * 🔒 THE PRIVACY ARGUMENT, WRITTEN DOWN BECAUSE IT WAS CLOSE. A
         * contributor `estimate` on a `bodyweight` row inverts to the owner's
         * body weight — back through the curve with `weightForReps()`, then
         * divide out the fraction — and body weight is the ONE field D29
         * exempts. It is published anyway because that door is already open and
         * wider: the grid carries a percentile computed against the owner's own
         * weight beside the muscle's estimate, `percentileFor()` is a ratio to
         * body weight, and that inversion needs no per-row field at all. The
         * header of js/social.js already says so in as many words. Withholding
         * this would close nothing and would cost a friend's panel half its
         * explanation.
         *
         * ⚠️ SPREAD — AND `share` IS COMPARED TO A NUMBER, NOT TESTED FOR
         * TRUTH. A share of 0 is a real statement ("this row moved the answer
         * by nothing"), and `...(c.share ? …)` would drop it into an absent key
         * that a reader cannot tell from a document published before today.
         *
         * 🛑 `estimate` IS GATED ON `> 0` RATHER THAN ON FINITENESS: a
         * non-positive per-set maximum is a bug, not a fact, and the column
         * would print it as though somebody had lifted nothing. */
        ...(c.estimate > 0 ? { estimate: c.estimate } : null),
        ...(Number.isFinite(c.share) ? { share: c.share } : null),
      })),
      hint: m.hint || null,
      confident: m.confident === true,
      /* ⚠️ THE CAVEAT TRAVELS — 2026-09-13, plan §2.7. The comment on this field
       * where it is set (muscleStrength) has promised since 2026-09-04 that it
       * is "set on BOTH the local rating and the published projection", and the
       * projection never carried it: a friend's Core read as ranked with no
       * word about its thinner standards. Published as the sentence itself,
       * not a flag — the reader's copy of the app may word it differently one
       * day, and the caveat that applies is the one the number was rated
       * under. Null for every muscle but Core, and js/shared-map.js reads it
       * back into the same field. */
      caveat: m.caveat || null,
    })),
    grid,
    // Which row is THEIR "like me" — the combination their own screen opens on.
    defaultCompare: compareKey({ pool: 'lifters', sex: ownSex, weight: 'own', age: 'own' }, ownSex),
    // What had to be assumed to rank this map (2026-09-27, see the top of this
    // function) — a subset of ['sex', 'body weight']. Absent, not [], when
    // nothing was, so a complete profile publishes the same bytes as before.
    ...(assumed.length ? { assumed } : {}),
  };
}

/* 🆕 2026-09-25 (laptop review, sub-tab speed): THE LAST ANSWER IS KEPT while
 * nothing it was computed from has changed. Measured: every tap on Data ›
 * Muscles recomputed every rating (~170ms of a ~260ms switch in WebKit), from
 * the same rows as the tap before.
 *
 * ⚠️ THE KEY IS THE READ CACHE'S OWN ARRAYS, by identity, plus the day. Every
 * write, revalidation and account switch replaces or clears those arrays, so
 * any change anywhere is a miss; an uncached collection is never a hit. And the
 * answer is handed out as a structuredClone, both ways, so a caller that edits
 * what it was given cannot edit the next caller's copy. A value that cannot be
 * cloned is simply not kept. The result is the same computation, not a new one. */
let strengthMemo = null;
// Every collection the getters below read (getProfile reads settings and the
// weigh-ins; getExerciseMap reads the custom exercises). A getter that starts
// reading another collection must add it here.
const STRENGTH_READS = ['sessions', 'benchmarks', 'settings', 'bodyWeight', 'customExercises'];
/* 🆕 R-8a (2026-09-27): SETTINGS ENTER THE KEY BY THE FIELDS `getProfile()`
 * READS, not by the row's identity. The runner and Settings write that row
 * for things no rating reads (the last runner view, the theme, a hint seen),
 * and each such write used to throw the kept map away, so the next runner
 * open walked the whole history again (~130 ms, 1.4 s at 4× CPU). A field
 * getProfile() starts reading must be added to PROFILE_FIELDS. */
const PROFILE_FIELDS = ['gender', 'birthYear', 'units', 'compare'];
function profileFingerprint() {
  const rows = readCache.get('settings');
  const row = (Array.isArray(rows) && rows[0]) || {};
  try { return 'profile:' + JSON.stringify(PROFILE_FIELDS.map((f) => row[f] ?? null)); } catch (_) { return null; }
}
function strengthKey() {
  if (!STRENGTH_READS.every((c) => readCache.has(c))) return null;
  const profile = profileFingerprint();
  if (!profile) return null;
  return [todayISO(), ...STRENGTH_READS.map((c) => (c === 'settings' ? profile : readCache.get(c)))];
}
const sameKey = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);

export async function muscleStrength() {
  return strengthKept();
}

/** `muscleStrength()`, with the walk's options (`pause` — idle warm-up only). */
async function strengthKept(opts = {}) {
  const key = strengthKey();
  if (key && strengthMemo && sameKey(key, strengthMemo.key)) {
    try { return structuredClone(strengthMemo.value); } catch (_) { strengthMemo = null; }
  }
  const value = await computeMuscleStrength(opts);
  // Kept only if nothing moved while it was being worked out.
  if (key && sameKey(key, strengthKey())) {
    try { strengthMemo = { key, value: structuredClone(value) }; } catch (_) { strengthMemo = null; }
  }
  return value;
}

/* 🆕 2026-09-25 (review round 4): THE SAME KEEP-THE-LAST-ANSWER, FOR
 * `muscleRatings()` AND `weeklyVolumeByMuscle()`. Measured (Chrome, iPhone
 * size, 4× CPU throttle): Profile froze 450–600ms on every open recomputing
 * ratings from unchanged rows, and the first open of Data spent ~80ms on the
 * volume walk, both inside the screen's crossfade.
 *
 * ⚠️ SAME RULES AS `strengthMemo`, and the key is a superset of what the
 * computation reads: the day, every cached collection in STRENGTH_READS by
 * identity (any write, revalidation with news, or account switch is a miss),
 * then the arguments. Rows handed in by a caller are memoised ONLY when every
 * one of them is a row this device's cache holds right now, and they go into
 * the key one by one, in order — a friend's rows, the famous lifters (who pass
 * their own `today`), or a list somebody filtered all simply compute, as
 * before. Handed out as a structuredClone both ways; kept only if nothing moved
 * while it was worked out. A few entries per function, so Profile's call and
 * the runner's (no rows) do not evict each other. */
const memoSlots = new Map();
const MEMO_KEEP = 4;

async function memoized(name, keyOf, compute) {
  const key = keyOf();
  const slots = memoSlots.get(name) || [];  if (key) {
    const hit = slots.find((s) => sameKey(key, s.key));
    if (hit) {
      try { return structuredClone(hit.value); } catch (_) { slots.splice(slots.indexOf(hit), 1); }
    }
  }
  const value = await compute();
  if (key && sameKey(key, keyOf())) {
    try {
      const kept = { key, value: structuredClone(value) };
      memoSlots.set(name, [kept, ...slots.filter((s) => !sameKey(key, s.key))].slice(0, MEMO_KEEP));
    } catch (_) { /* not cloneable: simply not kept */ }
  }
  return value;
}

/** Tests only: forget every kept answer. */
export function __clearStrengthMemosForTest() { memoSlots.clear(); strengthMemo = null; }

/** Is every row in `list` one the cache holds for `collection` right now? */
function allCached(list, collection) {
  const cached = readCache.get(collection);
  if (!Array.isArray(list) || !Array.isArray(cached)) return false;
  const known = new Set(cached);
  return list.every((r) => known.has(r));
}

/* The day plus the cached arrays of exactly the collections a computation reads.
 * ⚠️ Narrower than STRENGTH_READS on purpose where the rows are handed in: a
 * settings write (a remembered tab, a theme) must not throw away Profile's
 * ratings, which never read settings. */
function readsKey(collections) {
  if (!collections.every((c) => readCache.has(c))) return null;
  return [todayISO(), ...collections.map((c) => readCache.get(c))];
}

/** For a screen keeping its own derived answer the same way: null = do not keep. */
export const cachedDataKey = readsKey;
export const sameCachedDataKey = (a, b) => Boolean(sameKey(a, b));

function ratingsKey(rows) {
  // No rows: every getter below, including the profile (sex) — the full set.
  if (!rows) { const base = strengthKey(); return base ? [...base, 'own'] : null; }
  if (rows.today) return null;
  // Rows handed in: only the exercise map is read from the store.
  const base = readsKey(['customExercises', 'sessions', 'benchmarks', 'bodyWeight']);
  if (!base) return null;
  const parts = [['sessions', 'sessions'], ['benchmarks', 'benchmarks'], ['bodyWeights', 'bodyWeight']];
  const key = [...base, 'rows', rows.sex || null];
  for (const [field, collection] of parts) {
    const list = rows[field] || [];
    if (!allCached(list, collection)) return null;
    key.push(field, list.length, ...list);
  }
  return key;
}

function volumeKey(windowDays, today, rows) {
  if (rows) return null;
  const base = readsKey(['sessions', 'customExercises']);
  if (!base) return null;
  return [...base, windowDays, today || null];
}

/* 🆕 2026-09-25 (review round 4): WORKED OUT ONCE IN IDLE TIME AFTER BOOT, so
 * the first open of Data or Profile is a memo hit instead of 400–600ms (4×)
 * inside its transition. The same calls, with the same arguments, those
 * screens make — nothing is computed that they would not compute themselves.
 * Each is its own idle task. No idle callback (Safari): a timer, later. Never
 * under jsdom or node, and never an error.
 *
 * 🔄 2026-10-17 (motion audit): IN PIECES. The strength walk ran as one
 * ~590 ms task on Safari's 1.2 s timer, so a tap in the first seconds after
 * opening the app froze until it finished. Each muscle is now its own slice
 * (`pause` below: a macrotask turn, and a wait while a screen is sliding), so
 * the longest piece is the observation walk itself. And Profile's call passes
 * the SEX since 2026-09-27 (views-me.js fill) — the warm call did not, so it
 * filled a memo slot Profile never read. Resolves when every job has run. */
export function idleTask(fn, tries = 8) {
  return new Promise((resolve) => {
    const run = () => (navIsMoving() && tries > 0
      ? setTimeout(() => idleTask(fn, tries - 1).then(resolve), 300)
      : Promise.resolve().then(fn).catch(() => {}).then(resolve));
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 4000 });
    else setTimeout(run, 1200);
  });
}
function navIsMoving() {
  try { return document.documentElement.hasAttribute('data-nav-moving'); } catch (_) { return false; }
}
/** One breath between slices of an idle computation: a timer turn, so input
 *  and frames run in between, and no slice while a screen is sliding. */
export function idleBreath() {
  return new Promise((resolve) => {
    let waited = 0;
    const go = () => {
      if (navIsMoving() && waited < 1500) { waited += 50; setTimeout(go, 50); } else resolve();
    };
    setTimeout(go, 0);
  });
}
function warmStrengthWhenIdle() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve();
  try { if (/jsdom/i.test(navigator.userAgent || '')) return Promise.resolve(); } catch (_) { return Promise.resolve(); }
  const jobs = [
    () => strengthKept({ pause: idleBreath }),
    // Exactly Profile's call (views-me.js fill): the getters' own copies, and
    // the profile's sex — the memo key includes it.
    async () => {
      const [sessions, benchmarks, bodyWeights, profile] = await Promise.all([
        store.getSessions(), store.getBenchmarks(), store.getBodyWeights(),
        store.getProfile().catch(() => null)]);
      const rows = { sessions, benchmarks, bodyWeights, sex: (profile && profile.gender) || null };
      return memoized('ratings', () => ratingsKey(rows), () => computeMuscleRatings(rows, { pause: idleBreath }));
    },
    // Data › Muscles asks for a year (views-muscles.js TRAINED_WINDOW_DAYS);
    // Volume opens on four weeks (views-data.js volDays).
    () => weeklyVolumeByMuscle(365),
    () => weeklyVolumeByMuscle(28),
  ];
  return jobs.reduce((p, job) => p.then(() => idleTask(job)), Promise.resolve());
}

async function computeMuscleStrength({ pause = null } = {}) {
  const [profile, benchmarks, sessions, exMap, bodyWeights] = await Promise.all([
    store.getProfile(), store.getBenchmarks(), store.getSessions(), store.getExerciseMap(),
    store.getBodyWeights(),
  ]);
  // Loaded on demand, like everything else this function needs: the rating
  // modules are a large chunk of the app and only the muscle screen asks for
  // them. strength-observations.js joins the same list rather than becoming a
  // static import, so pulling the walk out of here does not quietly add it to
  // every page that touches the store.
  const [
    { MUSCLE_LIFTS, keyLiftFor, percentileFor, levelFor, nextLevelAfter,
      levelProgress, weightForPercentile, generalPopulationPercentile,
      standardCaveatFor, withAssumptions },
    { rateMuscle, confidenceBand, tintFor, raiseConfidenceHint },
    { buildObservations },
  ] = await Promise.all([
    import('./strength-standards.js'),
    import('./muscle-evidence.js'),
    import('./strength-observations.js'),
  ]);

  const out = new Map();

  /* 🚨 THE PROFILE GATE IS GONE — 2026-09-06. It used to read
   * `if (profile.missing.length) return { ready: false }`, and every screen
   * downstream drew "Tell us about you first" over an account that could be
   * holding a year of recorded sets. Two settings, and the map refused the whole
   * body. docs/direction.md §3.1: *"something is always better than nothing"*,
   * with the half he kept being *"have a way to be upfront about it"*.
   *
   * `withAssumptions()` in js/strength-standards.js is where the substitution and
   * its reasoning live — a forced `weight: 'any'` axis rather than an invented
   * body weight, and male rather than no sex at all. What comes back here is the
   * LIST of what it had to do, on `ranked.assumed`, and every consumer of this
   * function is expected to use it:
   *
   *   - the screen SAYS it — `comparisonLabel().assumed` (views-muscles.js);
   *   - `buildStrengthShare()` PUBLISHES it beside the grid (🔄 it refused on it
   *     until 2026-09-27, when Tim reversed that), so a friend's screen says it
   *     too — `assumedNoteFor()` in js/shared-map.js.
   *
   * ⚠️ `ready` STAYS IN THE RETURN and is now always true here. It is not dead:
   * views-goals.js and the friend screens still branch on it, and a caller that
   * wants the old refusal should test `profile.assumed.length` — which says WHAT
   * was missing rather than only that something was.
   *
   * ⚠️ AND `profile` BELOW IS THE ASSUMED ONE, deliberately, because it is what
   * every percentile on this page was actually computed against. Handing back the
   * raw profile would let a screen print a comparison group the colours were not
   * built from. `missing` rides along untouched inside it, so nothing that asks
   * the user to fill the gap has stopped asking. */
  const ranked = withAssumptions(profile);

  // The walk itself is js/strength-observations.js — same function, same rules,
  // whether the rows came from my store or from a friend's published feed.
  // `today` is handed in rather than read there, so the ages this rating leans
  // on are the ones this call decided.
  //
  // ⚠️ `sex` IS THE ASSUMED ONE, ON PURPOSE (plan §3.6). The ratios are
  // sex-specific now, and the sex the sets are converted under must be the sex
  // the percentile is then read against — `ranked.gender` is that, and when it
  // was assumed the screen already says so. Handing the walk the raw profile
  // would let the two halves of one number disagree about who it belongs to.
  const { byMuscle, blocked } = buildObservations({
    sessions, benchmarks, exMap, bodyWeights, sex: ranked.gender || null, today: todayISO(),
  });

  for (const muscle of Object.keys(MUSCLE_LIFTS)) {
    // Idle warm-up only (warmStrengthWhenIdle): a breath between muscles so a
    // tap is never stuck behind the whole walk. Same work, same answer.
    if (pause) await pause();
    // The muscle is passed so the rating can carry the STANDARD's reliability
    // as well as the evidence's — see rateMuscle() (2026-09-04).
    const rating = rateMuscle(byMuscle.get(muscle) || [], muscle);
    if (!rating) continue;

    const percentile = percentileFor(rating.estimate, muscle, ranked);
    if (percentile === null) continue;
    const level = levelFor(percentile);
    const next = nextLevelAfter(level);
    const nextWeight = next ? weightForPercentile(next.percentile, muscle, ranked) : null;

    // The single strongest contributor, named in the panel so an inference
    // never looks like a measurement (Rule 5).
    const top = rating.used[0];

    out.set(muscle, {
      muscle,
      lift: keyLiftFor(muscle),
      estimate: rating.estimate,
      // The "at least X" floor beside it (rateMuscle → atLeastOf); null = none.
      atLeast: rating.atLeast || null,
      confidence: rating.confidence,
      band: confidenceBand(rating.confidence),
      tint: tintFor(rating.confidence),
      basis: rating.kind,
      contributors: rating.used,
      contributorCount: rating.contributorCount,
      // E-3b (wave 2): distinct session DATES (the Fair/Good cap and the
      // panel's session line read this, not the exercise-day count above).
      sessionCount: rating.sessionCount,
      // How many DIFFERENT exercises had a say, as opposed to how many sessions
      // were counted. The two used to be conflated, and the difference is the
      // whole of whether a reading is corroborated.
      exerciseCount: rating.exerciseCount,
      newestAgeDays: rating.newestAgeDays,
      hint: raiseConfidenceHint(muscle, rating),
      /* ⚠️ THE MUSCLE'S OWN CAVEAT, AND IT TRAVELS WITH THE NUMBER RATHER THAN
       * LIVING ON THE SCREEN. Core's standards are thinner than every other
       * muscle's (docs/research.md §14). The panel that renders it is the SAME
       * function a friend's map uses, and this field is set on BOTH the local
       * rating and the published projection — so a caveat cannot be lost by
       * being read on somebody else's phone. Null for every other muscle. */
      caveat: standardCaveatFor(muscle),
      /* ⚠️ WHAT THE TYPO SCREEN SET ASIDE — plan §3.2. rateMuscle() quarantines
       * a set that is implausibly far above everything around it (a ×10 slip
       * on a bench set rated Chest at 1,958 lb before this) and reports the
       * list; it is passed through UNCHANGED so the panel can name the set and
       * say it is waiting for a second one to confirm it. Null until the rating
       * reports any — a missing field must read as "nothing set aside", not as
       * an error. */
      quarantined: rating.quarantined || null,
      // Kept for the panel, which still wants to show a real recorded set
      // rather than only a derived number.
      best: {
        e1rm: top.rawE1rm,
        weight: top.weight,
        reps: top.reps,
        date: top.date,
        source: top.source,
        exerciseName: top.exerciseName,
        loadType: top.loadType,
      },
      percentile,
      level,
      next,
      nextWeight,
      toNext: nextWeight ? Math.max(0, nextWeight - rating.estimate) : null,
      progress: levelProgress(percentile, level),
      generalPercentile: generalPopulationPercentile(percentile),
      // Percentile placement leans on the e1RM formula being absolutely
      // accurate, which docs/research.md §1.3 says was never validated. It is
      // most trustworthy at low reps, so anything derived from a high-rep set
      // is flagged rather than presented as equally solid.
      confident: top.reps <= 5,
    });
  }

  return { profile: ranked, muscles: out, blocked, ready: true };
}

// Every exercise that has at least `min` recorded data points, per field.
export async function chartableExercises(min = 2, rows = null) {
  // See the note on activityByDate() for what `rows` is. A friend's document
  // names its weigh-ins `bodyWeight`; the rating path names them `bodyWeights`.
  // Both are read, so a lift that is chartable on your screen is chartable on
  // theirs when they have shared a weigh-in.
  const [sessions, benchmarks, exMap, bodyWeights] = rows
    ? [rows.sessions || [], rows.benchmarks || [], await store.getExerciseMap(),
      rows.bodyWeights || rows.bodyWeight || []]
    : await Promise.all([
      store.getSessions(),
      store.getBenchmarks(),
      store.getExerciseMap(),
      store.getBodyWeights(),
    ]);
  /* ⚠️ THE WEIGH-IN PROMISE IS KEPT — 2026-09-13, plan §2.7. `canNormalize()`
   * called with one argument is false for every body-weight lift, and the
   * caption under the chart has said since 2026-08-24 "log a weigh-in and this
   * becomes chartable" — a promise this function never honoured. The LATEST
   * weigh-in decides whether the lift is offered at all (one weigh-in is enough
   * to normalise a pull-up); normalizedSeries() then scores each set at the
   * weigh-in of ITS OWN day. With no weigh-in nothing changes: not chartable,
   * and the same sentence. */
  const latestWeighIn = (bodyWeights || []).reduce((best, r) => (
    r && Number(r.weight) > 0 && r.date && (!best || r.date > best.date) ? r : best
  ), null);
  const normOpts = latestWeighIn ? { bodyWeight: Number(latestWeighIn.weight) } : undefined;

  // Everything is tracked PER SOURCE. A benchmark is a deliberate test; a set
  // logged mid-workout is whatever the session called for. Mixing them into one
  // line makes a jagged mess that looks like wild swings in strength, so the
  // graph now charts one source at a time and this has to know which sources
  // actually have enough data to offer.
  const counts = new Map(); // exerciseId -> source -> field -> Set(dates)

  const rec = (exId) => {
    if (!counts.has(exId)) counts.set(exId, { benchmark: {}, workout: {} });
    return counts.get(exId);
  };
  const bump = (exId, src, field, date) => {
    const r = rec(exId)[src];
    if (!r[field]) r[field] = new Set();
    r[field].add(date);
  };
  const bumpPair = (exId, src, date, values) => {
    const w = values.weight, r = values.reps;
    if (typeof r !== 'number' || Number.isNaN(r) || !(r >= 1)) return;
    // A body-weight lift's pair is (body, reps): the box may be empty or 0 and
    // the set is still a resistance and a rep count. Same rule as
    // weightRepObservations(), which is what the chart will actually read.
    const bodyLift = Boolean(bodyWeightFractionFor(exMap.get(exId)));
    if (!bodyLift && (typeof w !== 'number' || Number.isNaN(w) || !(w > 0))) return;
    const rr = rec(exId)[src];
    if (!rr.__paired) rr.__paired = new Set();
    rr.__paired.add(date);
  };

  for (const s of sessions) {
    for (const e of s.entries || []) {
      for (const set of e.sets || []) {
        for (const f of ['weight', 'reps', 'time', 'distance']) {
          if (typeof set[f] === 'number' && !Number.isNaN(set[f])) bump(e.exerciseId, 'workout', f, s.date);
        }
        bumpPair(e.exerciseId, 'workout', s.date, set);
      }
    }
  }
  for (const b of benchmarks) {
    for (const f of ['weight', 'reps', 'time', 'distance']) {
      const v = b.values ? b.values[f] : undefined;
      if (typeof v === 'number' && !Number.isNaN(v)) bump(b.exerciseId, 'benchmark', f, b.date);
    }
    bumpPair(b.exerciseId, 'benchmark', b.date, b.values || {});
  }

  const out = [];
  for (const [exId, perSource] of counts) {
    const ex = exMap.get(exId);
    const canNorm = canNormalize(ex, normOpts);

    const sources = {};
    for (const src of SOURCES) {
      const r = perSource[src];
      const fields = Object.keys(r).filter((f) => f !== '__paired' && r[f].size >= min);
      const pairedDays = (r.__paired || new Set()).size;
      // How many distinct DAYS this source can draw, which is what makes one
      // source a better default than the other. Days rather than readings: ten
      // sets on one afternoon is still one point on a chart.
      const days = Math.max(pairedDays, 0, ...fields.map((f) => r[f].size));
      sources[src] = { fields, pairedDays, days, normalizable: canNorm && pairedDays >= min };
    }

    // Offer the exercise only if at least ONE source can draw a line on its own.
    // Otherwise it sits in the dropdown leading to an empty chart.
    const usable = SOURCES.filter((s) => sources[s].fields.length || sources[s].normalizable);
    if (!usable.length) continue;

    out.push({
      id: exId,
      name: ex ? ex.name : 'Unknown exercise',
      muscle: ex ? ex.muscle : '',
      equipment: ex ? ex.equipment : '',
      loadType: ex ? ex.loadType : null,
      exercise: ex || null,
      sources,
      usableSources: usable,
      // Union across sources, kept so callers that ignore source still work.
      normalizable: SOURCES.some((s) => sources[s].normalizable),
      fields: [...new Set(SOURCES.flatMap((s) => sources[s].fields))],
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Where every lift stands RIGHT NOW — one row per exercise, no history needed.
 *
 * Tim, 2026-08-17: *"I know the graph and bar charts don't mean much without
 * multiple recordings over time, but I still want to be able to see some sort of
 * display that allows the user to know their current measurements for each of
 * their lifts."* Both chart modes need two points on two days before they can
 * draw anything, so a new user who has logged a full workout was being told
 * "Nothing to chart yet" while the app sat on every number they had entered.
 *
 * This asks a different question from a chart, so it is a different function
 * rather than chartableExercises(1): a chart wants points over time, this wants
 * the single best effort and how long ago it was.
 *
 * Returns rows sorted by most recent, each:
 *   { id, name, muscle, best{ weight, reps, date, source, ... }, e1rm,
 *     latestDate, days, sessions }
 *
 * ⚠️ HOW A SET IS SCORED CHANGED ON 2026-09-13 (plan §2.1, §2.2), and what the
 * row carries grew with it:
 *   `e1rm`          the number the screen prints as this lift's max — PER SIDE
 *                   for a dumbbell (what was typed, doubled into the curve and
 *                   halved back: shownMax), body weight INCLUDED for a
 *                   pull-up or a dip, the bar for everything else.
 *   `e1rmTotal`     the same set as a total: both dumbbells, body included.
 *   `perSide`, `bodyIncluded`, `assist`, `load`
 *                   what the screen needs to say "per side" or "body weight
 *                   included" next to the number, so an inference never looks
 *                   like a measurement (Rule 5).
 *   `dropped`, `droppedMaxReps`
 *                   sets over 15 reps that could not be scored (D5). Before
 *                   this a 135 × 25 burnout set printed "~258 max" over a real
 *                   205 × 5; now the 205 × 5 wins and the caption can say the
 *                   burnout was not used.
 *   `needsWeighIn`  a body-weight lift with no weigh-in on record: the set is
 *                   still listed, without a max, and a weigh-in would give it one.
 * Before this an assisted pull-up scored the HELP as the load, so more help was
 * a bigger "~max"; a +25 pull-up read "~34 max"; a 0 × 12 pull-up was not a
 * set at all. Every set now goes through setE1rm() with the weigh-in of its
 * own date, the way the muscle map has always scored it.
 *
 * A lift whose only sets cannot be scored (all over 15 reps, or a weighted
 * body-weight lift with no weigh-in) still gets a row — it is where the lift
 * stands, which is the question — but `e1rm` stays null and `best` is picked by
 * eye: less help on an assist machine, otherwise more weight, then more reps.
 */
/* ⚠️ THE PARAMETER IS `from`, NOT `rows`, AND THAT IS FORCED. This function
 * already has a local `rows` — the Map it is building — so naming the parameter
 * `rows` for consistency with its neighbours is a redeclaration, and the whole
 * module fails to parse. Caught immediately by the test suite refusing to load
 * store.js at all; worth a line here so the next person who tidies the names
 * back into line finds out why they were not. */
export async function currentBests(from = null) {
  // See the note on activityByDate() for what `from` is.
  const [sessions, benchmarks, exMap, bodyWeights] = from
    ? [from.sessions || [], from.benchmarks || [], await store.getExerciseMap(),
      from.bodyWeights || from.bodyWeight || []]
    : await Promise.all([
      store.getSessions(), store.getBenchmarks(), store.getExerciseMap(), store.getBodyWeights(),
    ]);

  // Weigh-in of the SET'S date, once per day — the rule every other scorer keeps.
  const bwCache = new Map();
  const bodyWeightFor = (date) => {
    if (!bwCache.has(date)) bwCache.set(date, bodyWeightOn(bodyWeights, date));
    return bwCache.get(date);
  };

  const rows = new Map();
  const row = (exId) => {
    if (!rows.has(exId)) {
      const ex = exMap.get(exId);
      rows.set(exId, {
        id: exId,
        name: ex ? ex.name : 'Unknown exercise',
        muscle: ex ? ex.muscle : '',
        loadType: ex ? ex.loadType : null,
        fields: ex ? ex.fields : ['weight', 'reps'],
        best: null,
        e1rm: null,
        e1rmTotal: null,
        load: null,
        perSide: false,
        bodyIncluded: false,
        assist: false,
        dropped: 0,
        droppedMaxReps: 0,
        needsWeighIn: false,
        latestDate: null,
        days: new Set(),
        scored: [],     // every set with an estimate; the best is picked below
        plain: null,    // the best set without reps (EB-5), with its rank
      });
    }
    return rows.get(exId);
  };

  const consider = (exId, values, date, source) => {
    const r = row(exId);
    r.days.add(date);
    if (!r.latestDate || date > r.latestDate) r.latestDate = date;

    const ex = exMap.get(exId);
    const spec = bodyWeightFractionFor(ex);
    const w = Number(values.weight);
    const reps = Number(values.reps);
    // A body-weight lift with nothing in the box is still a loaded set — the
    // load is the body. Everything else needs a weight to be one.
    const hasLoad = reps >= 1 && (w > 0 || Boolean(spec));

    // A set that cannot be scored still stands for the lift while nothing
    // scorable has been seen: what a person would pick by eye. Never over a
    // scored set, and never from an empty box — a 0 × 12 pull-up with no
    // weigh-in is neither a number nor a row, exactly as before.
    const byEye = () => {
      if (r.e1rmTotal !== null || !(w > 0)) return;
      const b = r.best;
      const better = !b || !(b.weight > 0)
        || (spec && spec.assist ? w < b.weight : w > b.weight)
        || (w === b.weight && reps > b.reps);
      if (better) r.best = { weight: w, reps: Math.round(reps), date, source };
    };

    // Rank by estimated 1RM where there is one, so 185×8 correctly beats 205×3
    // only if it really does. Everything else — a time, a distance — keeps its
    // own best by raw value, and "best" for a time means FASTEST.
    if (hasLoad) {
      if (!isRankableSet(reps)) {
        // D5: a maximum is not inferred from a set above 15 reps, here either.
        r.dropped += 1;
        r.droppedMaxReps = Math.max(r.droppedMaxReps, Math.round(reps));
        byEye();
        return;
      }
      const bw = spec ? bodyWeightFor(date) : null;
      const est = setE1rm(ex, w > 0 ? w : 0, reps,
        bw ? { bodyWeight: bw.weight, bodyWeightQuality: bw.quality } : undefined);
      if (!est) {
        if (spec && !bw) r.needsWeighIn = true;
        byEye();
        return;
      }
      /* 🆕 EB-6 (2026-09-27): KEPT, NOT PICKED YET. The best is chosen after
       * every set has been seen, so the typo screen (personal-bests.js
       * typoQuarantine, the muscle map's rule) can hold a 1350×5 slip for
       * 135×5 back first. Before this, Data's bests showed the slip for good. */
      r.scored.push({
        date, reps: Math.round(reps), estimate: est.e1rm, isBenchmark: source === 'benchmark',
        // What the screen compares: the typed number, or the whole resistance
        // for a body-weight lift (its typed number is often 0).
        weight: spec ? est.load : w,
        typed: w > 0 ? w : 0, est, source,
      });
      r.e1rmTotal = r.e1rmTotal === null ? est.e1rm : Math.max(r.e1rmTotal, est.e1rm);
      return;
    }
    /* 🆕 EB-5 (2026-09-27): WHAT "BEST" MEANS WITHOUT REPS. It used to be the
     * SHORTEST time for everything, so a 30 s plank beat a 120 s one, a 1-mile
     * run beat a 5-mile one, and a farmer carry lost its load.
     *   carry     weight + time    the heaviest load, then the longest time
     *   distance  distance (+time) the longest distance, then the shorter time
     *   hold      time only        the longest time
     *   weight    weight only      the heaviest (no reps: no estimated max)
     * ⚠️ Pace (distance ÷ time) is NOT used: whether a faster short run beats a
     * slower long one is Tim's call. The kinds rank carry > distance > hold >
     * weight, so one odd set of another kind cannot displace a row's best. */
    if (r.scored.length) return;   // a scored set always stands for the lift
    const t = Number(values.time);
    const d = Number(values.distance);
    let cand = null;
    if (w > 0 && t > 0) cand = { kind: 3, a: w, b: t, best: { weight: w, time: t, date, source } };
    else if (d > 0) cand = { kind: 2, a: d, b: t > 0 ? -t : -Infinity, best: { distance: d, ...(t > 0 ? { time: t } : {}), date, source } };
    else if (t > 0) cand = { kind: 1, a: t, b: 0, best: { time: t, date, source } };
    else if (w > 0) cand = { kind: 0, a: w, b: 0, best: { weight: w, date, source } };
    if (!cand) return;
    const p = r.plain;
    if (!p || cand.kind > p.kind || (cand.kind === p.kind
        && (cand.a > p.a || (cand.a === p.a && cand.b > p.b)))) {
      r.plain = cand;
      r.best = cand.best;
    }
  };

  for (const s of sessions) {
    for (const e of s.entries || []) {
      for (const set of e.sets || []) consider(e.exerciseId, set, s.date, 'workout');
    }
  }
  for (const b of benchmarks) consider(b.exerciseId, b.values || {}, b.date, 'benchmark');

  // EB-6: the typo screen first, then the heaviest estimate among what is left.
  // A held set is never deleted: it rides along on `held` for a caption.
  const typoQuarantine = await typoScreen();
  for (const r of rows.values()) {
    if (!r.scored.length) continue;
    let held;
    try { held = typoQuarantine(r.scored); } catch (_) { held = new Set(); }
    let top = null;
    for (const s of r.scored) {
      if (held.has(s)) continue;
      if (!top || s.estimate > top.estimate) top = s;
    }
    if (!top) continue;
    r.e1rmTotal = top.est.e1rm;
    r.e1rm = shownMax(top.est);
    r.load = top.est.load;
    r.perSide = top.est.perSide;
    r.bodyIncluded = top.est.bodyIncluded;
    r.assist = top.est.assist;
    r.best = { weight: top.typed, reps: top.reps, date: top.date, source: top.source };
    if (held.size) {
      r.held = [...held].map((s) => ({ weight: s.typed, reps: s.reps, date: s.date, source: s.source }));
    }
  }

  // Noon, so a DST shift cannot turn a clean 7 days into 6.96 and round down.
  const noon = (iso) => new Date(String(iso) + 'T12:00:00');
  const today = noon(todayISO());
  const out = [];
  for (const r of rows.values()) {
    if (!r.best) continue;
    const t = noon(r.latestDate);
    const { scored: _s, plain: _p, ...shown } = r;
    out.push({
      ...shown,
      sessions: r.days.size,
      days: Number.isNaN(t.getTime()) ? null : Math.max(0, Math.round((today - t) / 86400000)),
    });
  }
  // Most recent first: the lift you did yesterday is the one you want to see.
  return out.sort((a, b) => (a.latestDate < b.latestDate ? 1 : a.latestDate > b.latestDate ? -1 : a.name.localeCompare(b.name)));
}

/* ⚠️ `benchmarkComparison()` WAS DELETED HERE ON 2026-09-06, and this note is
 * shorter than the function was.
 *
 * It built the Bars tab's start-vs-now rows from BENCHMARKS ONLY. Bars stopped
 * reading it the same day — it now goes through `pickSource()` like the Graph
 * does, so a lifter who logs workouts and never benchmarks gets bars at all —
 * and nothing else in the app has ever called it.
 *
 * 🚨 THE REASON IT IS DELETED RATHER THAN LEFT SITTING THERE is not tidiness.
 * Its middle forty lines were a SECOND COPY of `normalizedSeries()`'s per-day
 * reduction, down to the tie-break where a set actually performed at the target
 * rep count beats an estimate on the same day. Two copies of one rule in one
 * file is the drift this project keeps writing down: the day somebody fixes the
 * live one, the dead one still passes its own tests and the two disagree about
 * what a day means. Checked before deleting — `normalizedSeries()` carries the
 * identical logic and is the copy every screen actually reads. */


/* ------------------------------------------------------------------ *
 * Weekly volume, from what was RECORDED
 *
 * ⚠️ TWO SCREENS READ THIS AND THEY ARE NOT ALLOWED TO DISAGREE.
 * `trainingForMuscle()` answers "how much work is my goal muscle getting" for
 * the Goals screens; `weeklyVolumeByMuscle()` answers it for every muscle at
 * once for Data → Volume. Ask both about Chest on the same day and they must
 * return the same number, so the window, the day index, the two-week floor and
 * the "a set with no numbers was never done" filter are defined ONCE, here,
 * rather than copied into the second caller — which is how the Goals screen's
 * hand-written paraphrase of INDIRECT_NOTE quietly lost a clause.
 * ------------------------------------------------------------------ */

// A stable day index.
//
// ⚠️ SPLIT, then Date.UTC. Two traps, and only this form clears both.
// `new Date('2026-08-18')` reads a bare date as UTC midnight and lands a day
// early west of Greenwich — splitting avoids that. But splitting into a LOCAL
// Date and flooring, which is what this did until 2026-08-22, is a stable day
// index only while the zone's UTC offset stays on one side of zero.
// Europe/London, Dublin, Lisbon and the Canaries are UTC+0 in winter and UTC+1
// in summer, so the index steps by 0 or 2 across each DST change: 28
// consecutive training days over 29 March 2026 measured a 27-day span and 14.52
// sets a week instead of 14.00. Date.UTC has no offset to move.
function volumeDayNum(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return y && m && d ? Math.round(Date.UTC(y, m - 1, d) / 86400000) : null;
}

/**
 * The trailing window of recorded sessions, and how much of it holds training.
 *
 * ⚠️ `spanDays` is measured from the FIRST session in the window to today, not
 * from the window's own edge, WHEN NOTHING OLDER EXISTS — a 28-day window over an account that started
 * training nine days ago spans nine days, and dividing by four weeks would
 * report a quarter of the truth. `enough` is the two-week floor: a rate per week
 * measured over four days is noise, and reporting it as a fact would be worse
 * than saying nothing. Same rule as `observedDaysPerWeek()`.
 */
function volumeWindow(sessions, windowDays, today) {
  const todayNum = volumeDayNum(today || todayISO());
  if (todayNum === null) return null;

  const inWindow = (sessions || []).filter((s) => {
    const n = volumeDayNum(s.date);
    return n !== null && n <= todayNum && n > todayNum - windowDays;
  });
  if (!inWindow.length) return null;

  /* 🚨 THE SHORT SPAN IS FOR A NEW ACCOUNT ONLY — 2026-09-24. It used to apply
   * to everybody, so a lifter with six months behind them who trains chest
   * every Monday was divided by the gap back to the first Monday INSIDE the
   * window: 10 sets a week read 12.7 on a Monday and 10.0 on a Sunday, a 27 %
   * swing by day of the week. If anything was logged before the window opened,
   * the whole window is history and the whole window is the divisor. */
  const first = Math.min(...inWindow.map((s) => volumeDayNum(s.date)));
  /* 🆕 2026-12-29: AND ONLY WHEN THAT OLDER SESSION IS WITHIN A WEEK OF THE
   * WINDOW — optimal.js observedDaysPerWeek()'s rule (EST-FIX). One workout five
   * months ago made a lifter two weeks back from a break read half her sets. */
  const windowStart = todayNum - windowDays + 1;
  const olderExists = (sessions || []).some((s) => {
    const n = volumeDayNum(s.date);
    return n !== null && n < windowStart && n >= windowStart - 7;
  });
  const rawSpan = olderExists ? windowDays : todayNum - first + 1;
  /* 🆕 EB-13 (2026-09-27): THE FENCEPOST. Measured from the first session, a
   * new account's span leaves out the gap that session stands for: 3 sets a
   * week for 4 weeks (days −1, −8, −15, −22) spanned 23 days and read 3.65/wk
   * instead of 3.0. Each training day stands for one mean gap, so the span is
   * at least (training days × mean gap), capped at the window. Someone who
   * stopped training still gets the longer, true span. The two-week floor
   * (`enough`) is judged on the span as measured, exactly as before. */
  let spanDays = rawSpan;
  if (!olderExists) {
    const days = [...new Set(inWindow.map((s) => volumeDayNum(s.date)))].sort((a, b) => a - b);
    if (days.length >= 2) {
      const meanGap = (days[days.length - 1] - days[0]) / (days.length - 1);
      spanDays = Math.min(windowDays, Math.max(rawSpan, days.length * meanGap));
    }
  }
  return { inWindow, spanDays, weeks: spanDays / 7, enough: rawSpan >= 14, windowDays };
}

/*
 * How many sets of one entry were really performed — `recordedSetCount()`,
 * imported from `session-stats.js` at the top of this file.
 *
 * ⚠️ IT USED TO BE DEFINED HERE, and it moved on 2026-09-02 for the reason the
 * comment block above gives about the window: the feed card and the workout
 * detail screen count a session's sets too, and two copies of "was this set
 * really done" is two answers the day the rule changes — which is exactly what
 * typing warm-ups would do to it. One definition, three callers.
 */

/** Recorded sessions in the shape `weeklyVolume()` reads a programme in. */
function asVolumeWorkouts(sessions) {
  return sessions.map((s) => ({
    exercises: (s.entries || [])
      .map((e) => ({ exerciseId: e.exerciseId, sets: recordedSetCount(e) }))
      .filter((e) => e.sets > 0),
  }));
}

/**
 * How much work one muscle has ACTUALLY been getting, from logged sessions.
 *
 * docs/goals-plan.md §9.1. This is the measured half of the "why progress
 * stalls" section — the two rows the app can put a number against, as opposed to
 * the four it has to admit it cannot see.
 *
 * ⚠️ It reads SESSIONS, not workouts, and the difference is the whole point.
 * `weeklyVolume()` is normally handed a programme — what you intend to do. Here
 * it is handed what was recorded, so a plan promising 12 sets a week and a
 * history containing 4 give different answers, which is precisely the gap
 * somebody asking "why am I not progressing" needs to see.
 *
 * Returns null below a two-week span — see `volumeWindow()`.
 */
export async function trainingForMuscle(muscle, windowDays = 28, today = null) {
  const [sessions, exMap, { weeklyVolume, volumeContributions }] = await Promise.all([
    store.getSessions(), store.getExerciseMap(), import('./volume-map.js'),
  ]);

  const win = volumeWindow(sessions, windowDays, today);
  if (!win || !win.enough) return null;
  const { inWindow, spanDays, weeks } = win;

  const weeklySets = weeklyVolume(asVolumeWorkouts(inWindow), exMap, weeks).get(muscle) || 0;

  // A session counts toward frequency only if it held DIRECT work for the
  // muscle — the same rule weeklyFrequency() uses. Counting indirect work would
  // make every pressing day a back day because of the deadlift.
  let direct = 0;
  for (const s of inWindow) {
    const hit = (s.entries || []).some((e) => {
      // 🆕 2026-10-17: an entry with no recorded sets is not training — the
      // same skip weeklyVolumeByMuscle makes, so Goals and Volume agree.
      if (!recordedSetCount(e)) return false;
      const ex = exMap.get(e.exerciseId);
      if (!ex) return false;
      return volumeContributions(ex).some((c) => c.muscle === muscle && c.kind === 'direct');
    });
    if (hit) direct++;
  }

  return {
    muscle,
    weeklySets,
    sessionsPerWeek: direct / weeks,
    sessions: inWindow.length,
    spanDays,
    windowDays,
  };
}

/**
 * The same question asked of EVERY muscle at once — Data → Volume.
 *
 * D3 has called weekly sets per muscle group the headline metric since the first
 * day of this project, and until now the app computed it only for a goal muscle
 * on a screen most people never open. This is that number for all of them.
 *
 * ⚠️ IT RETURNS A WINDOW THAT IS TOO SHORT RATHER THAN NULL, which is the one
 * place it deliberately parts company with `trainingForMuscle()`. That function
 * feeds a sentence ("your training is delivering N sets a week") and a rate
 * measured over four days would make that sentence false; this one feeds a
 * screen, and a screen can say "nine days so far, here is what is in them" —
 * which is more use to somebody who has just started than an empty state is.
 * `enough` is the flag, and the caller must not print a weekly rate without it.
 *
 * ⚠️ EVERY MUSCLE IS LISTED, INCLUDING THE ONES ON ZERO. A muscle you are not
 * training is the finding — leaving it out would turn "you have done no calf
 * work for a month" into a screen that simply does not mention calves.
 *
 * @returns {Promise<null|{
 *   windowDays: number, spanDays: number, weeks: number, sessions: number,
 *   enough: boolean, clamped: boolean,
 *   muscles: {muscle: string, weeklySets: number, totalSets: number,
 *             sessionsPerWeek: number, daysTrained: number,
 *             contributors: {name: string, sets: number, kind: string}[]}[],
 * }>}
 */
export async function weeklyVolumeByMuscle(windowDays = 28, today = null, rows = null) {
  // Kept while nothing it reads has changed — see `memoized`. A friend's rows compute.
  return memoized('volume', () => volumeKey(windowDays, today, rows),
    () => computeWeeklyVolumeByMuscle(windowDays, today, rows));
}

async function computeWeeklyVolumeByMuscle(windowDays, today, rows) {
  /* ⚠️ `rows` IS HOW A FRIEND'S VOLUME IS COMPUTED (2026-09-03), and it is the
   * same trick `muscleRatings(rows)` used on 2026-09-02 for the same reason: the
   * arithmetic must not be written twice. Their published sessions carry every
   * exercise id and every set, so this walk over their rows produces the number
   * their own screen shows, from the same function, on this device.
   *
   * ⚠️ Their sessions are a 60-session WINDOW rather than a history, which does
   * not matter here — this function only ever looks at a trailing four weeks —
   * but the caller must not describe the result as "all their training". */
  const [sessions, exMap, { volumeContributions, VOLUME_MUSCLES, SESSION_CEILING }] =
    await Promise.all([
      rows ? Promise.resolve(rows) : store.getSessions(),
      store.getExerciseMap(), import('./volume-map.js'),
    ]);

  const win = volumeWindow(sessions, windowDays, today);
  if (!win) return null;

  const totals = new Map();
  let clamped = false;

  for (const s of win.inWindow) {
    // Totalled per session first, because the ceiling is a per-session rule.
    const perMuscle = new Map();
    for (const e of s.entries || []) {
      const sets = recordedSetCount(e);
      if (!sets) continue;
      const ex = exMap.get(e.exerciseId);
      if (!ex) continue;
      for (const c of volumeContributions(ex)) {
        let m = perMuscle.get(c.muscle);
        if (!m) { m = { total: 0, direct: false, ex: new Map() }; perMuscle.set(c.muscle, m); }
        m.total += sets * c.weight;
        if (c.kind === 'direct') m.direct = true;
        const cur = m.ex.get(ex.id) || { name: ex.name, sets: 0, kind: c.kind };
        cur.sets += sets * c.weight;
        m.ex.set(ex.id, cur);
      }
    }

    for (const [muscle, m] of perMuscle) {
      // ⚠️ THE SAME CLAMP `weeklyVolume()` APPLIES, SPREAD ACROSS THE EXERCISES
      // THAT CAUSED IT. Scaling each contributor by the same factor is what keeps
      // the parts summing to the whole: a screen that names four exercises adding
      // to 30 above a total reading 24 is a screen nobody can check, and being
      // checkable is the entire reason the contributors are listed at all.
      // Below the ceiling — which is everywhere any real training lives — the
      // factor is exactly 1 and nothing is touched.
      const scale = m.total > SESSION_CEILING ? SESSION_CEILING / m.total : 1;
      if (scale < 1) clamped = true;

      let t = totals.get(muscle);
      if (!t) { t = { sets: 0, days: 0, ex: new Map() }; totals.set(muscle, t); }
      t.sets += m.total * scale;
      // A session counts toward frequency only if it held DIRECT work for the
      // muscle — the same rule `weeklyFrequency()` uses. Counting indirect work
      // would make every pressing day a back day because of the deadlift.
      if (m.direct) t.days += 1;
      for (const [id, c] of m.ex) {
        const cur = t.ex.get(id) || { name: c.name, sets: 0, kind: c.kind };
        cur.sets += c.sets * scale;
        t.ex.set(id, cur);
      }
    }
  }

  const names = [...new Set([...VOLUME_MUSCLES, ...totals.keys()])];
  const muscles = names.map((muscle) => {
    const t = totals.get(muscle);
    return {
      muscle,
      totalSets: t ? t.sets : 0,
      weeklySets: t ? t.sets / win.weeks : 0,
      sessionsPerWeek: t ? t.days / win.weeks : 0,
      daysTrained: t ? t.days : 0,
      contributors: t ? [...t.ex.values()].sort((a, b) => b.sets - a.sets) : [],
    };
  }).sort((a, b) => b.weeklySets - a.weeklySets || a.muscle.localeCompare(b.muscle));

  return {
    windowDays,
    spanDays: win.spanDays,
    weeks: win.weeks,
    sessions: win.inWindow.length,
    enough: win.enough,
    clamped,
    muscles,
  };
}

// Everything recorded on a given date.
/* ⚠️ `rows` IS SOMEBODY ELSE'S PUBLISHED TRAINING (2026-09-05), the same trick
 * `muscleRatings(rows)` and `weeklyVolumeByMuscle(rows)` already use and for the
 * same reason: a friend's Data screens must be the SAME arithmetic as yours, not
 * a second copy that can drift. Absent, it reads the store, exactly as before.
 *
 * ⚠️ THEIR ROWS ARE A WINDOW, NOT A HISTORY — sixty published sessions — so a
 * caller must not describe the result as all of their training. */
export async function activityByDate(rows = null) {
  const [sessions, benchmarks] = rows
    ? [rows.sessions || [], rows.benchmarks || []]
    : await Promise.all([store.getSessions(), store.getBenchmarks()]);
  const map = new Map();
  const push = (date, item) => {
    if (!map.has(date)) map.set(date, { sessions: [], benchmarks: [] });
    map.get(date)[item.kind === 'session' ? 'sessions' : 'benchmarks'].push(item.data);
  };
  for (const s of sessions) push(s.date, { kind: 'session', data: s });
  for (const b of benchmarks) push(b.date, { kind: 'benchmark', data: b });
  return map;
}
