// Firestore backend + accounts.
//
// ⚠️ The network paths in here have NEVER been executed — creating a Firebase
// project needs a Google login only Tim has. The pure helpers at the bottom are
// unit-tested; everything that touches the SDK is reviewed code, not verified
// code. See docs/firebase-setup.md.
//
// Data shape in Firestore — TWO shapes since 2026-08-28, and which one a
// collection uses is the whole of what the sharding section at the bottom of
// this file is about:
//
//   users/{uid}/collections/{name}  →  { rows: [...], updatedAt }   (most)
//   users/{uid}/sessions/{rowId}    →  { row, updatedAt }           (sharded)
//   users/{uid}/guestSessions/{id}  →  { row, updatedAt }           (sharded)
//
// One document per collection kept reads cheap and mirrored the local backend's
// read-whole / write-whole API exactly. It still does, for everything bounded.
// But Firestore caps a document at 1 MiB, and the two collections carrying
// `entries` grow forever.
//
// ⚠️ THIS COMMENT SAID "~300 bytes each, so roughly 3,000 workouts" UNTIL
// 2026-08-24, AND THE FIGURE THAT REPLACED IT WAS ALSO WRONG. The correction
// that day measured JSON length — ~1,100 bytes a session, ceiling ~950 — but
// Firestore charges 32 bytes per MAP and 8 per NUMBER regardless of how short
// the text is, which on this app's data is **1.66× the JSON**. The real figure
// is ~2,000 bytes a session and a ceiling near **520 — about two and a half
// years at four a week.**
//
// ⚠️ THAT CEILING IS WHAT THE SHARDING REMOVED, and the migration ran while
// the account held a few dozen sessions rather than four hundred, precisely
// because a migration over somebody's training history gets more dangerous the
// longer it is left. See SHARDED_COLLECTIONS below.
//
// Nobody should ever have to trust this line again: `store.cloudUsage()`
// computes it from the account's own rows and Settings warns from 80 %. That
// exists precisely because a constant copied into prose has now gone stale
// twice — and it now skips the sharded collections, so it will not go stale in
// the opposite direction by warning about a document that has been emptied.
//
// ⚠️ THE READ COST CHANGED AND IT IS WORTH KNOWING. A sharded read is one
// billed document read per row rather than one per collection. At 520 sessions
// that is 520 reads to fill the cache on a cold open, against a 50,000/day free
// allowance — about 96 cold opens a day before it bites, and the read cache
// means a session of ordinary use is one fill plus a revalidation every 30
// seconds.
//
// 💷 ✅ AND ON 2026-09-08 THAT CONSTRAINT WAS REMOVED — by exactly the fix this
// paragraph used to predict: `where updatedAt > cursor` plus an aggregation
// count to catch deletes, so a cold open pays for what CHANGED rather than for
// a whole training history. Worth ~20× at every scale. The reasoning, and the
// millisecond version that a test caught being worse than useless, are in the
// block above createShardIO().
//
// Account model (chosen 2026-08-15): anonymous first, upgrade later. A visitor
// starts logging immediately with an anonymous account, then adds email or
// Google to secure it. Upgrading LINKS the existing account, so the uid — and
// therefore all the data — is preserved.

import { FIREBASE_CONFIG } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';

let ctx = null;          // { app, db, authClient, fs, auth }
let ctxPromise = null;
let user = null;         // the live Firebase user, or null
const listeners = new Set();

function notify() {
  for (const fn of listeners) {
    try { fn(describeUser(user)); } catch (err) { console.error(err); }
  }
}

/* ------------------------------------------------------------------ *
 * Connection
 * ------------------------------------------------------------------ */

/* 🚨 NOBODY SIGNED IN AFTER START-UP IS REPAIRED, NOT REPORTED — 2026-09-28.
 * Tim's brother, on an iPhone: "Something went wrong · Not signed in." on
 * Record, Account and more, and "Could not load your profile" on Profile.
 * Start-up signs a visitor in anonymously, but Firebase can drop that user
 * LATER (the saved account was deleted or its token refused), and the
 * listener then left `user` null for the rest of the visit, so every call
 * threw. Now any moment with no user takes a fresh anonymous account, once
 * (concurrent askers share one sign-in), and every call waits for it. */
let keepUser = null;
let unsubAuth = null;
// When OUR sign-out / delete last dropped the user. A time, not a flag: the SDK
// may tell the listener after signOut() has already resolved.
let leftAt = 0;
const leaving = () => Date.now() - leftAt < 10000;

/* The account Firebase signed out from under the person, if any. Read by
 * Account and Sign in; cleared by any sign-in, sign-up or sign-out. */
const DROPPED_KEY = 'ftrack:v1:droppedAccount';
function rememberDropped(email) {
  try { if (email) localStorage.setItem(DROPPED_KEY, JSON.stringify({ email })); } catch (_) {}
}
export function droppedAccount() {
  try { const raw = localStorage.getItem(DROPPED_KEY); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
}
export function forgetDropped() {
  try { localStorage.removeItem(DROPPED_KEY); } catch (_) {}
}

async function init() {
  const c = await connect();
  if (!user) await keepUser();
  return c;
}

/**
 * The one place an anonymous sign-in happens. Pure over its arguments so the
 * "two askers, one account" rule is testable without the SDK.
 */
export function createUserKeeper({ auth, authClient, getUser, setUser, onSigned }) {
  let pending = null;
  return function ensure() {
    if (getUser()) return Promise.resolve(getUser());
    // The SDK may already hold a user the listener has not told us about yet.
    if (authClient.currentUser) { setUser(authClient.currentUser); return Promise.resolve(getUser()); }
    if (!pending) {
      pending = Promise.resolve()
        .then(() => auth.signInAnonymously(authClient))
        .then((res) => { setUser(res.user); if (onSigned) onSigned(); return res.user; })
        .finally(() => { pending = null; });
    }
    return pending;
  };
}

/**
 * The guest account after a sign-out, or null when there is no signal for one.
 * The person IS signed out by then, so this neither fails nor waits long: it
 * used to end in "could not sign out" and leave their open workout on the
 * phone for the next person (2026-12-31). The next call asks again (init()).
 */
export async function guestIfReachable(ensure, ms = 4000) {
  let timer;
  const guest = Promise.resolve().then(ensure).catch(() => null);
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([guest, late]).finally(() => clearTimeout(timer));
}

async function connect() {
  if (ctxPromise) return ctxPromise;

  ctxPromise = (async () => {
    const [appMod, auth, fs] = await Promise.all([
      import(SDK + 'firebase-app.js'),
      import(SDK + 'firebase-auth.js'),
      import(SDK + 'firebase-firestore.js'),
    ]);

    // initializeApp throws if called twice. A hot reload, a second entry point,
    // or a retry after a failed connect all hit that.
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);

    // Offline persistence is non-negotiable (D6 — gyms are basements). It can
    // legitimately fail: private browsing, storage denied, or Firestore already
    // initialised elsewhere. None of those should take the app down, so fall
    // back to a memory-cached instance rather than throwing.
    let db;
    try {
      db = fs.initializeFirestore(app, {
        localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
      });
    } catch (err) {
      console.warn('Firestore offline persistence unavailable; continuing without it.', err);
      db = fs.getFirestore(app);
    }

    const authClient = auth.getAuth(app);

    /* A Google sign-in that went the redirect route lands back here. This must
     * run before the anonymous fallback below, or we would create a throwaway
     * anonymous account on top of a successful sign-in.
     *
     * ⚠️ ONLY ASKED WHERE A REDIRECT COULD HAVE HAPPENED — added 2026-08-22
     * after Tim hit this on his iPhone:
     *
     *     "Unable to process request due to missing initial state. This may
     *      happen if browser sessionStorage is inaccessible or accidentally
     *      cleared … 2) Using signInWithRedirect in a storage-partitioned
     *      browser environment."
     *
     * That is `auth/missing-initial-state`, and calling `getRedirectResult()`
     * is what asks for the state it is complaining about. On iOS Safari the
     * sessionStorage the redirect flow needs is partitioned away from this
     * origin, so the question cannot be answered — and in THIS configuration it
     * should never be asked, because `redirectCanComplete()` is false: the app
     * is on `timothyhadfield.github.io` and the authDomain is not, so a redirect
     * could never legitimately have been started in the first place.
     *
     * ⚠️ Guarded on the same predicate the sign-in path uses, not on a browser
     * check. The day this app moves to a domain where redirect works, both
     * halves start working together — a guard that had to be remembered
     * separately is a guard that gets forgotten.
     */
    if (redirectCanComplete(FIREBASE_CONFIG)) {
      try {
        await auth.getRedirectResult(authClient);
      } catch (err) {
        console.error('Google redirect sign-in failed', err);
      }
    }

    // Keep a live subscription — the uid can change at any time (sign in, sign
    // out, link) and the data layer has to follow it.
    keepUser = createUserKeeper({
      auth, authClient,
      getUser: () => user,
      setUser: (u) => { user = u; },
      onSigned: notify,
    });

    let settleFirst;
    const first = new Promise((resolve) => { settleFirst = resolve; });
    // One listener, ever: a failed start used to leave its listener behind and
    // every retry added another.
    if (unsubAuth) unsubAuth();
    unsubAuth = auth.onAuthStateChanged(authClient, (u) => {
      const prev = user;
      user = u;
      if (settleFirst) { settleFirst(u); settleFirst = null; return notify(); }
      // A REAL account dropped by Firebase (password reset elsewhere, account
      // removed), not by our own sign-out: remember who, so Account can say
      // "you were signed out" instead of just showing an empty guest.
      if (!u && prev && !prev.isAnonymous && !leaving()) rememberDropped(prev.email);
      notify();
      // Dropped after start-up (see the header above init): take a guest account.
      if (!u) keepUser().catch((err) => console.error('Anonymous re-sign-in failed', err));
    }, (err) => {
      console.error('Auth state error', err);
      if (settleFirst) { settleFirst(null); settleFirst = null; }
    });

    // ⏱ WebKit's IndexedDB can hang (firebase-js-sdk #8250), and then the first
    // auth answer never comes and every screen waits forever. After 15 s give
    // up; the store falls back to this device and "Try again" reconnects.
    let stall;
    await Promise.race([first, new Promise((_, reject) => {
      stall = setTimeout(() => reject(new Error('Could not reach your account.')), 15000);
    })]).finally(() => clearTimeout(stall));
    await keepUser();

    ctx = { app, db, authClient, fs, auth };
    return ctx;
  })();

  try {
    return await ctxPromise;
  } catch (err) {
    ctxPromise = null;   // let a later attempt retry instead of failing forever
    throw err;
  }
}

function docRef(c, collection) {
  if (!user) throw new Error('Not signed in.');
  return c.fs.doc(c.db, 'users', user.uid, 'collections', collection);
}

/* ------------------------------------------------------------------ *
 * SHARDED COLLECTIONS — the network half. The pure half, and the whole
 * argument for why any of this exists, is at the bottom of this file.
 *
 * A sharded collection lives at `users/{uid}/{name}/{rowId}` as
 * `{ row, updatedAt }`, one document per row, alongside the old whole-list
 * document at `users/{uid}/collections/{name}` which migration empties.
 *
 * ⚠️ EVERY DEPENDENCY IS AN ARGUMENT, AND THAT IS NOT A STYLE PREFERENCE.
 * This file opens by admitting that its network paths have never been
 * executed — the SDK is fetched from a URL and creating the project needed a
 * Google login only Tim has. That was tolerable for code whose worst failure
 * is a save that does not happen. It is NOT tolerable for the one function in
 * this project that deletes documents holding somebody's training history.
 *
 * So the Firestore surface it needs (`fs`, `db`) and the account it acts on
 * (`uid`) come in as parameters instead of being read off module state, and
 * `tests/data-layer.test.mjs` drives the whole thing — migrate, verify, empty,
 * diff, delete — against an in-memory double. It is still not a test against
 * Firestore. It is the difference between reviewed code and executed code.
 * ------------------------------------------------------------------ */

/**
 * Read/write for the sharded collections of ONE account.
 *
 * @param {{fs: object, db: object}} c   the Firestore surface
 * @param {string} uid                   whose data this is
 */
// The most sessions one non-wholesale write may delete. Ordinary use deletes
// one at a time; two leaves room for a same-write edge nobody has met yet.
export const MASS_DELETE_MAX = 2;

/* 🆕 2026-10-17 (data-safety audit) — A SAVE NEVER WAITS FOR THE SERVER.
 * `batch.commit()` resolves only when the server acknowledges it, so with no
 * signal after the app had connected, Save workout sat there for ever with no
 * word on screen. Firestore has already applied the write on this device and
 * queued it the moment commit() is called, and it uploads it by itself when
 * the signal comes back — so after a short wait the write is treated as saved
 * and the store says "queued". A later refusal is logged, as it always was
 * for anything the SDK replays. */
export const COMMIT_WAIT_MS = 4000;
let commitWaitMs = COMMIT_WAIT_MS;
let queuedCommits = 0;

/** Tests shorten the wait. */
export function setCommitWait(ms) { commitWaitMs = ms; }

/** Writes still waiting for the server (queued on this device). */
export function queuedWriteCount() { return queuedCommits; }

/** @returns 'sent' when the server took it in time, 'queued' when it did not. */
export async function commitOrQueue(commit, ms = commitWaitMs) {
  const offline = typeof navigator !== 'undefined' && navigator && navigator.onLine === false;
  let timer = null;
  let late = false;       // the caller has been told "queued"
  let done = false;       // the server has answered
  const waited = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (done) return;
      late = true;
      queuedCommits++;
      resolve('queued');
    }, offline ? 0 : ms);
  });
  const sent = commit.then(() => {
    done = true;
    if (late) queuedCommits = Math.max(0, queuedCommits - 1);
    return 'sent';
  }, (err) => {
    done = true;
    if (!late) throw err;
    queuedCommits = Math.max(0, queuedCommits - 1);
    console.warn('A queued write was refused when it reached the server.', err);
    return 'sent';
  });
  try {
    return await Promise.race([sent, waited]);
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ *
 * 💷 READING ONLY WHAT CHANGED — 2026-09-08, and it is a COST fix
 *
 * 🚨 THE FINDING IT ANSWERS, from `docs/running-costs.html` (2026-09-06):
 * `readShard()` did `getDocs()` over the WHOLE sessions collection on every
 * cold open, so the bill scaled with how LONG somebody had trained rather than
 * how much. A three-year user cost 3× a one-year user for the same exercise,
 * forever, and it never levelled off. Reads were 81 % of the bill at 10 k
 * users. Measured worth: **~20× at every scale** — free servers to ~1,894
 * users instead of ~94.
 *
 * ⚠️ OFFLINE PERSISTENCE DOES NOT HELP AND NEVER DID. Firestore bills a
 * one-shot query by the documents it returns whether or not they are already
 * on the device; only asking for fewer documents changes the number.
 *
 * THE MECHANISM, and both halves are needed:
 *
 *   1. **`where('updatedAt', '>=', cursor)`** returns only what changed. The
 *      rest of the collection is served out of a local snapshot.
 *   2. **A COUNT catches the deletes**, because a `where >=` query is
 *      structurally blind to them — a deleted document does not come back
 *      changed, it does not come back at all. `getCountFromServer` is billed
 *      at one read per 1,000 documents, so it is nearly free.
 *
 * 🚨 THE COUNT IS COMPARED AGAINST THE SIZE OF THE **MERGED** SET, and the
 * subtle case is worth stating: deleting one session and adding another leaves
 * the collection count unmoved, so a check against "did the count change?"
 * would see nothing and a deleted workout would sit on the calendar for ever.
 * The merge still holds the deleted row — a delete does not come back changed,
 * it does not come back at all — so it comes out one row bigger than the
 * server, and that is what fires. Any mismatch falls back to the full read,
 * which is exactly the old behaviour.
 *
 * ⚠️ THE CURSOR IS A SERVER VALUE, NEVER A DEVICE CLOCK — the maximum
 * `updatedAt` actually seen. A device clock running fast would skip a write
 * permanently.
 *
 * 🚨 AND IT IS KEPT TO THE NANOSECOND, WHICH IS NOT FUSSINESS — THE FIRST
 * VERSION USED MILLISECONDS AND A TEST CAUGHT IT DEAD. Firestore stamps every
 * document in a batch with the same instant, so a restore-from-backup or the
 * adoption of a 1,200-session history gives a whole collection one timestamp.
 * A millisecond cursor compared with `>=` then matched all 1,200 on every
 * sync — and because re-reading them could not produce a NEWER maximum, the
 * cursor was pinned there for ever. **The cheap path silently became the
 * expensive path for exactly the accounts with the most data in them**, which
 * is the failure this whole feature exists to prevent. Storing the real
 * `{seconds, nanoseconds}` and comparing with `>` fixes both halves: the
 * documents we already hold are excluded, and anything committed afterwards
 * has a strictly later stamp because Firestore assigns it at commit.
 *
 * ⚠️ A LOCAL WRITE NEVER ADVANCES THE CURSOR. We do not know what timestamp
 * the server gave our own document, so the next sync re-reads it — a handful
 * of reads once, against inventing a timestamp and skipping a real change.
 * ------------------------------------------------------------------ */

const SHARD_CACHE_PREFIX = 'ftrack:v1:shardCache:';

// Past this a collection is not worth caching in localStorage — the quota is
// ~5 MB shared with everything else in the app, and losing the whole store to
// a QuotaExceededError would cost more than the reads it saves.
const SHARD_CACHE_MAX_BYTES = 1_500_000;

/**
 * Where a shard snapshot is kept between sessions. Injectable so the tests can
 * drive it, and so a browser with storage denied degrades to full reads rather
 * than failing — every method swallows, because a cache that cannot be read is
 * a slower app and a cache that throws is a broken one.
 */
export function localShardCache(storage) {
  const store = storage || (typeof localStorage === 'undefined' ? null : localStorage);
  const key = (uid, collection) => `${SHARD_CACHE_PREFIX}${uid}:${collection}`;
  return {
    get(uid, collection) {
      if (!store) return null;
      try {
        const raw = store.getItem(key(uid, collection));
        if (!raw) return null;
        const v = JSON.parse(raw);
        // A shape check rather than trust: this is parsed from a store any
        // other script on the origin can write to, and a bad `rows` would be
        // handed to the diff that decides what to DELETE.
        if (!v || !Array.isArray(v.rows)) return null;
        if (!v.cursor || typeof v.cursor.seconds !== 'number'
            || typeof v.cursor.nanoseconds !== 'number') return null;
        return v;
      } catch { return null; }
    },
    set(uid, collection, value) {
      if (!store) return;
      try {
        const raw = JSON.stringify(value);
        if (raw.length > SHARD_CACHE_MAX_BYTES) { this.clear(uid, collection); return; }
        store.setItem(key(uid, collection), raw);
      } catch {
        // Out of quota, or private browsing. Drop this collection's copy so a
        // half-written one can never be read back as whole.
        this.clear(uid, collection);
      }
    },
    clear(uid, collection) {
      if (!store) return;
      try { store.removeItem(key(uid, collection)); } catch { /* nothing to do */ }
    },
  };
}

/**
 * 🆕 R-2 (2026-09-27): DROP EVERY SHARD SNAPSHOT ON THIS DEVICE, for every
 * account and collection. Called when localStorage is full and a workout
 * draft could not be saved: these copies are only a read shortcut (the next
 * sync re-reads the server), so they are the one thing here that is safe to
 * throw away to make room. Never throws. Returns how many keys went.
 */
export function clearAllShardCaches(storage) {
  const store = storage || (typeof localStorage === 'undefined' ? null : localStorage);
  if (!store) return 0;
  let gone = 0;
  try {
    const keys = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith(SHARD_CACHE_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      try { store.removeItem(k); gone++; } catch { /* keep going */ }
    }
  } catch { /* storage denied: nothing to clear */ }
  return gone;
}

/**
 * Firestore Timestamp | {seconds,nanoseconds} | null → `{seconds, nanoseconds}`.
 *
 * ⚠️ SECONDS AND NANOSECONDS, NOT MILLISECONDS — see the header. A whole
 * collection written in one batch shares one instant, and at millisecond
 * resolution the cursor could never get past it.
 */
export function timestampParts(ts) {
  if (!ts) return null;
  if (typeof ts.seconds === 'number') {
    return { seconds: ts.seconds, nanoseconds: ts.nanoseconds || 0 };
  }
  if (typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    return { seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6 };
  }
  return null;
}

/**
 * Is `a` strictly after `b`?
 *
 * ⚠️ Compared as a PAIR rather than as one number: `seconds * 1e9 + nanos` is
 * about 1.7e18 today and `Number.MAX_SAFE_INTEGER` is 9e15, so the obvious
 * arithmetic silently loses the nanoseconds this function exists to keep.
 */
export function tsAfter(a, b) {
  if (!a) return false;
  if (!b) return true;
  return a.seconds !== b.seconds ? a.seconds > b.seconds : a.nanoseconds > b.nanoseconds;
}

/**
 * The arithmetic of an incremental sync, with no Firestore in it.
 *
 * @param cachedRows  what this device already had
 * @param changed     [{ row, at }] the documents the `updatedAt` query returned
 * @param serverCount what the collection really holds, or null if unknown
 * @returns {{rows, cursorMs, full}} — `full: true` means "do not trust this,
 *          read the whole collection", which is the old behaviour.
 */
export function mergeIncremental(cachedRows, changed, serverCount, cursor) {
  const byId = new Map((cachedRows || []).map((r) => [String(r.id), r]));
  let fresh = 0;
  let newest = cursor;
  for (const { row, at } of changed) {
    const id = String(row.id);
    if (!byId.has(id)) fresh++;
    byId.set(id, row);
    if (tsAfter(at, newest)) newest = at;
  }
  const rows = [...byId.values()];

  /* 🚨 THE MERGED SET MUST BE EXACTLY AS BIG AS THE SERVER SAYS THE COLLECTION
   * IS, and that one line is what makes the whole scheme safe against deletes.
   * A deleted document does not come back changed — it does not come back at
   * all — so it survives in the merge, and the merged set is then one bigger
   * than the collection. Delete one session and add another and the raw count
   * is unmoved, but the merge holds four rows against a server holding three,
   * so it is still caught.
   *
   * ⚠️ `cached + genuinely-new` IS `rows.length`. A mutation check proved it:
   * swapping one for the other changed nothing, because the merge is the union
   * of exactly those two sets. This comment previously claimed the two were
   * different and that the distinction was what caught delete-plus-add. It was
   * wrong; the reason above is the real one. Written out because a false
   * mechanism in a comment is how the next person "simplifies" the true one
   * away. */
  const expected = (cachedRows || []).length + fresh;
  if (serverCount === null || serverCount !== expected) {
    return { rows: [], cursor, full: true };
  }
  return { rows, cursor: newest, full: false };
}

export function createShardIO(c, uid, cache = localShardCache()) {
  // id → JSON of the row as this tab last saw it, per collection. What makes a
  // write cost one document instead of five hundred.
  //
  // ⚠️ IT LIVES INSIDE THE ACCOUNT, which is the point of the factory. A memo
  // shared across a sign-in would diff the new account's rows against the
  // previous account's, and the DELETES that came out of that would land on
  // documents belonging to whoever just signed in. Making it impossible to
  // share beats remembering to clear it.
  const memo = new Map();

  const col = (name) => c.fs.collection(c.db, 'users', uid, name);
  // ⚠️ There is deliberately NO ref to users/{uid}/collections/{name} in this
  // factory. The sharded path has no way to address the legacy document, so
  // no future edit here can write to it by accident. See the prohibition below.

  /** The whole collection, and the newest `updatedAt` in it. */
  async function readShardAll(collection) {
    const snap = await c.fs.getDocs(col(collection));
    const rows = [];
    let cursor = null;
    snap.forEach((d) => {
      const data = d.data();
      // ⚠️ The document NAME is the row id, and it overrides whatever is in
      // the payload. They are written together and cannot disagree — but if
      // they ever did, the name is the one the delete path addresses, so
      // trusting the other one would leave a row that cannot be removed.
      if (data && data.row) {
        rows.push({ ...data.row, id: d.id });
        const at = timestampParts(data.updatedAt);
        if (tsAfter(at, cursor)) cursor = at;
      }
    });
    return { rows, cursor };
  }

  async function readShard(collection) {
    return (await readShardAll(collection)).rows;
  }

  /**
   * The whole collection, but paying only for what changed. Falls back to
   * `readShard()` — the old behaviour — on anything it cannot prove.
   *
   * ⚠️ EVERY FAILURE PATH HERE ENDS IN A FULL READ, and that is the property
   * to preserve if this is ever edited: no cache, an old build's cache, a
   * count that will not come back, a count that disagrees, a Firestore surface
   * without `query`/`getCountFromServer`. Being slower and right is the only
   * acceptable failure mode for the code that decides what somebody's training
   * history contains.
   */
  /**
   * A full read, and the snapshot that lets the NEXT one be incremental.
   *
   * ⚠️ No cursor means no cache written. A collection whose documents carry no
   * server timestamp yet (every write in the same tick, or a fixture) would
   * otherwise be cached against a null cursor and every later sync would ask
   * for everything anyway — slower than not caching, and harder to reason about.
   */
  async function fullReadAndSeed(collection, ask) {
    const { rows, cursor } = await readShardAll(collection);
    if (ask.dropped) return rows;   // too late: a save may have gone in since (readInTime)
    if (!cursor) cache.clear(uid, collection);
    else cache.set(uid, collection, { rows, cursor });
    return rows;
  }

  async function readShardIncremental(collection, ask) {
    const cached = cache.get(uid, collection);
    const canQuery = c.fs.query && c.fs.where && c.fs.getCountFromServer && c.fs.Timestamp;
    if (!cached || !canQuery) return fullReadAndSeed(collection, ask);

    const changed = [];
    let serverCount = null;
    try {
      // ⚠️ `>`, against the exact stamp of the newest document we hold. See the
      // header: `>=` on a millisecond cursor pinned a bulk-written collection
      // in place and re-read all of it, forever.
      const since = new c.fs.Timestamp(cached.cursor.seconds, cached.cursor.nanoseconds);
      const snap = await c.fs.getDocs(
        c.fs.query(col(collection), c.fs.where('updatedAt', '>', since)));
      snap.forEach((d) => {
        const data = d.data();
        if (data && data.row) {
          changed.push({ row: { ...data.row, id: d.id }, at: timestampParts(data.updatedAt) });
        }
      });
      const agg = await c.fs.getCountFromServer(col(collection));
      const n = agg && agg.data ? agg.data().count : null;
      serverCount = typeof n === 'number' ? n : null;
    } catch (err) {
      // Offline, a missing index, a rules change — anything at all.
      console.warn('Incremental sync unavailable; reading the whole collection.', err);
      return fullReadAndSeed(collection, ask);
    }

    const out = mergeIncremental(cached.rows, changed, serverCount, cached.cursor);
    if (out.full) return fullReadAndSeed(collection, ask);
    if (!ask.dropped) cache.set(uid, collection, { rows: out.rows, cursor: out.cursor });
    return out.rows;
  }

  /**
   * The read above, or what this phone holds when the server does not answer
   * (isLate). Both copies follow every save and delete made here: the snapshot,
   * and this tab's own memo for an account too new or too big to have one.
   */
  async function readInTime(collection) {
    const ask = { dropped: false };
    const asked = readShardIncremental(collection, ask);
    if (await isLate(asked)) {
      const snap = cache.get(uid, collection);
      const held = snap ? snap.rows
        : memo.has(collection) ? [...memo.get(collection).values()].map((x) => JSON.parse(x)) : null;
      if (held) { ask.dropped = true; asked.catch(() => {}); return held; }
    }
    return asked;
  }

  /** @returns true when a commit was left queued on this device (no signal). */
  async function commitOps(ops) {
    let queued = false;
    for (const chunk of inBatches(ops, BATCH_LIMIT)) {
      const batch = c.fs.writeBatch(c.db);
      for (const op of chunk) {
        if (op.kind === 'set') batch.set(op.ref, { row: op.row, updatedAt: c.fs.serverTimestamp() });
        else batch.delete(op.ref);
      }
      if ((await commitOrQueue(batch.commit())) === 'queued') queued = true;
    }
    return queued;
  }

  /* ⚠️ THE LEGACY DOCUMENT IS NEVER WRITTEN BY THIS MODULE. NOT EMPTIED, NOT
   * "TIDIED", NOT TOUCHED — and this paragraph is a LOAD-BEARING PROHIBITION,
   * written after the design it replaces erased the sessions off Tim's own
   * calendar on 2026-08-26 (progress.md, the 2026-08-28 emergency section).
   *
   * The first migration wrote the shards, verified them by re-reading, and
   * then emptied the whole-list document as its "migrated" flag. The
   * verification was sound about what it saw; the emptying was the mistake,
   * twice over:
   *
   *   1. Every client running the PREVIOUS build reads ONLY that document.
   *      Emptying it showed every old client a blank training history —
   *      which is exactly what Tim's phone did.
   *   2. A `getDoc` served from a stale offline cache would migrate the rows
   *      the cache knew about and then overwrite the SERVER's fuller document
   *      with an empty list. Verification cannot catch that, because it can
   *      only verify what was read.
   *
   * So the design is now ADOPTION, not migration: legacy rows that are not in
   * the shard yet are copied in (idempotent — upserts by id), reads always
   * merge both sources with the shard winning, and the whole-list document is
   * left exactly as it was, forever, as a frozen at-adoption backup floor
   * that old builds can still read and still write. The one cost is that a
   * post-adoption edit made on an OLD build is invisible to new builds until
   * that row's id is new; that was already the documented collision rule.
   */

  /* 🆕 2026-10-16 — ADOPTED AT MOST ONCE PER ID, SO A DELETE STICKS.
   *
   * 🚨 THE BUG THIS FIXES: adoption copied every legacy row missing from the
   * shard on EVERY read. A deleted session is exactly a row missing from the
   * shard, so it came straight back from the frozen legacy document — Delete,
   * Clear all and Restore never stuck for an account with pre-2026-08-28 data.
   *
   * ✅ The ids already offered are recorded at users/{uid}/adoptions/{name}
   * (firestore.rules), and a recorded id is never adopted again. An old
   * client's genuinely NEW row has an id never offered, so it is still picked
   * up. The legacy document is still never written.
   *
   * ⚠️ Every failure falls back to the OLD behaviour, never to less data: an
   * unreadable marker means "adopt everything as before, write no marker"
   * (`null` below), and a marker write that fails leaves the next read to try
   * again. The marker goes in AFTER the shard writes have committed. */
  const markerRef = (collection) => c.fs.doc(c.db, 'users', uid, 'adoptions', collection);

  async function readOffered(collection) {
    try {
      // Late (isLate): this phone's copy will do, but only one that HOLDS ids. "None yet"
      // may be out of date, and believing it would bring a deleted workout back.
      const ref = markerRef(collection);
      const asked = c.fs.getDoc(ref);
      const own = await isLate(asked) && c.fs.getDocFromCache
        ? await c.fs.getDocFromCache(ref).catch(() => null) : null;
      const snap = own && own.exists() ? own : await asked;
      const data = snap && snap.exists() ? snap.data() : null;
      return new Set(data && Array.isArray(data.ids) ? data.ids.map(String) : []);
    } catch (err) {
      console.warn('Adoption marker unreadable; adopting as before.', err);
      return null;
    }
  }

  /** @returns the merged rows, or null when nothing is left to adopt. */
  async function adopt(collection, legacyRows) {
    const offered = await readOffered(collection);
    const candidates = offered
      ? legacyRows.filter((r) => r && r.id != null && !offered.has(String(r.id)))
      : legacyRows;
    if (offered && !candidates.length) return null;

    const existing = await readShard(collection);
    const merged = mergeShardAndLegacy(existing, candidates);
    const { writes } = shardDiff(shardSnapshot(existing), merged);
    if (writes.length) {
      await commitOps(writes.map((row) => ({
        kind: 'set', ref: c.fs.doc(col(collection), String(row.id)), row,
      })));
      // 💷 Documents just appeared with timestamps we did not see. Throwing the
      // snapshot away costs one full read next time and removes the whole
      // question of whether a cursor from before an adoption still means
      // anything.
      cache.clear(uid, collection);
    }
    if (offered) {
      const seen = legacyRows.filter((r) => r && r.id != null).map((r) => String(r.id));
      let ids = [...new Set([...offered, ...seen])];
      // The rules cap the list at 5000, as they cap the legacy rows. Past it,
      // keep what this legacy document holds — the ids that could come back.
      if (ids.length > 5000) ids = [...new Set(seen)].slice(0, 5000);
      try {
        const batch = c.fs.writeBatch(c.db);
        batch.set(markerRef(collection), { ids, updatedAt: c.fs.serverTimestamp() });
        await batch.commit();
      } catch (err) {
        console.warn('Could not record adopted ids; the next read adopts again.', err);
      }
    }
    return merged;
  }

  return {
    /**
     * @param {string} collection
     * @param {Array} legacyRows  whatever the old whole-list document holds —
     *   the caller has already read it, so this does not read it twice.
     */
    async read(collection, legacyRows) {
      // ⚠️ BOTH SOURCES, EVERY READ, FOREVER. The legacy getDoc was already
      // paid before sharding existed, and it is what makes an old client's
      // writes recoverable rather than a silent divergence: whatever it wrote
      // gets adopted into the shard on the next read here. Once everything is
      // adopted, adopt() computes zero writes and this is read-only.
      // 💷 The incremental path is the ordinary one and the whole point of the
      // cost work; adoption stays a full read because it is comparing the shard
      // against a legacy document and has to see all of both. Once everything
      // is adopted, `legacyRows` for a new account is empty forever and this
      // never runs again.
      // 🆕 2026-10-16: adopt() answers null once every legacy id has been
      // offered, and then this is the ordinary incremental read.
      let rows = legacyRows.length ? await adopt(collection, legacyRows) : null;
      if (rows === null) rows = await readInTime(collection);
      memo.set(collection, shardSnapshot(rows));
      return rows;
    },

    async write(collection, rows, opts) {
      // ⚠️ NO MEMO MEANS NO GROUND TRUTH, SO READ FIRST. Without this, a write
      // that is the first thing this tab does to the collection — `clearAll()`,
      // or restoring a backup — would find nothing to delete and leave every
      // existing document in place while believing it had replaced them.
      //
      // In ordinary use it never fires: every mutation in store.js reads the
      // collection immediately before writing it, deliberately bypassing the
      // read cache, so the memo is not merely warm but was filled by THIS
      // read-modify-write cycle.
      if (!memo.has(collection)) {
        memo.set(collection, shardSnapshot(await readShard(collection)));
      }

      /* 🚨 DELETES ARE NAMED, NEVER INFERRED — 2026-10-17 (data-safety audit).
       * The memo is shared by every read in this tab, so two overlapping
       * read-modify-writes (Save workout while a group workout auto-applies)
       * each diffed against the OTHER one's read, and the later write deleted
       * the earlier one's brand-new session from the cloud. Now a write deletes
       * only the ids the store names in `opts.deletes` (the rows its own read
       * held that it left out). Only Clear all and Restore, which pass no list,
       * still mean "the collection is exactly this" and diff against the memo. */
      const named = opts && Array.isArray(opts.deletes);
      const diff = shardDiff(memo.get(collection), rows);
      const writes = diff.writes;
      const deletes = named
        ? [...new Set(opts.deletes.map(String))]
        : (opts && (opts.wholesale || opts.replace) ? diff.deletes : []);

      /* ⚠️ THE MASS-DELETE GUARD — 2026-08-28, Tim: "make it extremely
       * difficult to erase data from people's accounts."
       *
       * No ordinary user action deletes more than one session at a time. The
       * only flows that legitimately remove many rows at once are Clear all
       * and Restore from backup, and both now declare themselves with
       * `wholesale` after taking a cloud snapshot first (store.js). Anything
       * else asking to delete more than MASS_DELETE_MAX rows in one write is
       * assumed to be a BUG — a stale read, a bad merge, a future refactor —
       * and the entire write is refused, not trimmed: a write whose delete
       * half is wrong has no trustworthy halves.
       */
      if (!(opts && opts.wholesale) && deletes.length > MASS_DELETE_MAX) {
        throw new Error(
          `Refusing to delete ${deletes.length} ${collection} rows in one write. `
          + 'If this is a real bulk removal it must go through the wholesale path.');
      }

      const target = col(collection);
      const queued = await commitOps([
        ...writes.map((row) => ({ kind: 'set', ref: c.fs.doc(target, String(row.id)), row })),
        // ⚠️ Deleting a row is a DOCUMENT DELETE here, where in a whole-list
        // collection it was a write of a shorter list. That is a permission the
        // rules did not previously need to grant anywhere, and firestore.rules
        // says so at the sessions block.
        ...deletes.map((id) => ({ kind: 'delete', ref: c.fs.doc(target, id) })),
      ]);

      // After the await, for the reason the store's own write cache gives: a
      // commit that threw has changed nothing, and recording what we hoped to
      // store is a lie the next diff reads back as fact. Rows this write did not
      // mention and did not delete are still there, so they stay in the memo.
      const after = new Map(memo.get(collection) || []);
      for (const id of deletes) after.delete(id);
      for (const [id, json] of shardSnapshot(rows)) after.set(id, json);
      memo.set(collection, after);

      /* 💷 The between-sessions snapshot follows the write, and ⚠️ THE CURSOR
       * DELIBERATELY DOES NOT MOVE. We do not know what `serverTimestamp()`
       * resolved to on our own documents, so the next sync re-reads them — a
       * handful of billed reads, once, against the alternative of inventing a
       * timestamp and skipping somebody's change. This is also what keeps
       * `clearAll()` and Restore from backup honest: they land here like any
       * other write, so the snapshot is replaced rather than left describing
       * an account that no longer looks like that. */
      const prior = cache.get(uid, collection);
      if (prior) {
        // Same rule as the memo: what this write did not name is kept.
        const gone = new Set(deletes);
        const mine = new Set((rows || []).filter((r) => r && r.id != null).map((r) => String(r.id)));
        const kept = prior.rows.filter((r) => r && r.id != null
          && !gone.has(String(r.id)) && !mine.has(String(r.id)));
        cache.set(uid, collection, { rows: [...kept, ...(rows || [])], cursor: prior.cursor });
      }
      return queued ? 'queued' : true;
    },
  };
}


// The live one, rebuilt whenever the uid changes. Never shared across accounts
// — see the memo note in createShardIO().
let shardIO = null;
let shardIOUid = null;

function shards(c) {
  if (!user) throw new Error('Not signed in.');
  if (!shardIO || shardIOUid !== user.uid) {
    shardIO = createShardIO(c, user.uid);
    shardIOUid = user.uid;
  }
  return shardIO;
}

/* ------------------------------------------------------------------ *
 * 🆕 R-14 — TWO DEVICES, ONE WHOLE-LIST DOCUMENT — 2026-09-27
 *
 * 🚨 THE BUG: every non-sharded collection (workouts, systems, goals,
 * bodyWeight, people, benchmarks, customExercises) was `setDoc` of the WHOLE
 * row list. The store reads, changes one row and writes the list back, so a
 * phone and a laptop that both read [A] and then saved [A, phone] and
 * [A, laptop] ended with whichever landed last — the other device's new row
 * was silently gone. An offline write was worse: Firestore queues the whole
 * list and replays it on reconnect, over everything saved elsewhere since.
 * tests/sync-merge.test.mjs reproduces both against the emulator.
 *
 * ✅ THE FIX: a write sends only WHAT THIS DEVICE CHANGED, as Firestore's own
 * server-side array transforms — `arrayRemove` of the exact rows this device
 * deleted or replaced, then `arrayUnion` of the rows it added or edited. The
 * SERVER applies them to whatever the document holds at commit time, so rows
 * another device added in between are kept, and nothing this device did not
 * touch is written at all.
 *
 * WHY THIS AND NOT `runTransaction`, which the analyst suggested: a
 * transaction needs the server and FAILS offline (D6: gyms are basements).
 * The offline case is the one that loses the most — a queued whole list
 * replayed on reconnect — and a transaction would have needed a second,
 * separate offline queue to cover it. Transforms are queued by the SDK like
 * any other write, apply locally at once (the app sees its own change
 * offline), and merge on the server whenever they land. One path for both.
 *
 * WHY NO TOMBSTONES: a delete is an `arrayRemove` of the exact row, so it is
 * gone on the server; the other device's stale copy of that row is unchanged
 * in ITS eyes, so its later writes never mention it and cannot bring it back.
 * The one way a deleted row returns is if the other device EDITS it after the
 * delete — the edit wins, which keeps somebody's work rather than losing it.
 *
 * ⚠️ WHAT THE DIFF IS AGAINST: `base`, the exact rows this device last read
 * (or wrote), per collection and per account. `arrayRemove` needs the value
 * exactly as stored, which is why the base is the RAW read, duplicates and
 * all, while callers get a de-duplicated list (see dedupeRows()).
 *
 * ⚠️ TWO DEVICES EDITING THE SAME ROW at once leave two copies with one id
 * (each removed the old copy and added its own). Reads return the newer one;
 * the next write from any device removes the other. Nothing is lost.
 *
 * ⚠️ STORED ORDER IS NOT KEPT: an edited row moves to the end of the array.
 * Every getter in store.js sorts (by order/name/date), so nothing reads it.
 *
 * STILL A PLAIN REPLACE, deliberately:
 *   - `settings` — one row, already serialised per tab by `inSettingsQueue`
 *     in store.js; merging it here would leave two settings rows.
 *   - `{ replace: true }` — Restore from backup, which means "the collection
 *     is exactly this" and snapshots to the cloud first. (Clear all merges:
 *     its snapshot has just read every row, so it removes exactly those.)
 *   - a row without an id — nothing to key a merge on (never happens today).
 * ------------------------------------------------------------------ */

/**
 * One document, with or without signal. `getDoc` with no signal refuses a
 * document that DOES NOT EXIST, even when the server has said so before
 * ("client is offline"), and every account is missing some: one made since
 * 2026-08-28 has no old whole-list `sessions`, and nobody has a list they never
 * used. So those people could not save a workout or open one with no signal
 * (found in a real browser, 2026-12-31). The SDK's own copy knows the
 * difference: "the server said there is none" answers, and "never asked" still
 * throws, so an unread list is never taken for an empty one.
 */
export async function readDoc(c, ref) {
  const held = async () => {
    try { return c.fs.getDocFromCache ? await c.fs.getDocFromCache(ref) : null; } catch (_) { return null; }
  };
  const asked = c.fs.getDoc(ref);
  try {
    return (await isLate(asked) && await held()) || await asked;   // never read here: wait for it
  } catch (err) {
    const own = err && err.code === 'unavailable' && await held();
    if (own) return own;
    throw err;
  }
}

/* 🆕 2026-12-31 — BARS ON SCREEN, NOTHING GETTING THROUGH. A connection that is
 * open and answers nothing is not "offline" to Firestore, so a read waited for
 * minutes, and Save workout reads before it writes: the button sat grey for more
 * than 25 s (seen in a real browser). A write already stops waiting after 4 s
 * (commitOrQueue); a read now does too, and is then answered with what this
 * phone already holds, exactly as with no signal. A phone that holds nothing
 * keeps waiting: unread is never shown as empty. After one late answer the next
 * reads wait a moment only, until the server answers again. */
export const READ_WAIT_MS = 4000;
const LATE_READ_WAIT_MS = 250, LATE_FOR_MS = 30000;
let readWaitMs = READ_WAIT_MS;
let lateAt = 0;
/** Tests shorten the wait. */
export function setReadWait(ms) { readWaitMs = ms; lateAt = 0; }

/** True when `asked` has not answered in time. Its own failure is left to whoever awaits it. */
async function isLate(asked) {
  let timer;
  const answered = asked.then(() => { lateAt = 0; return false; }, () => false);
  const wait = Date.now() - lateAt < LATE_FOR_MS ? Math.min(LATE_READ_WAIT_MS, readWaitMs) : readWaitMs;
  const late = await Promise.race([answered,
    new Promise((resolve) => { timer = setTimeout(() => resolve(true), wait); })]);
  clearTimeout(timer);
  if (late) lateAt = Date.now();
  return late;
}

/** Collections written as a plain replace rather than a merge. */
export const REPLACE_COLLECTIONS = ['settings'];

/**
 * Read/write for the whole-list collections of ONE account. Dependency-
 * injected like createShardIO() so the emulator test can drive it with two
 * real Firestore clients.
 */
export function createListIO(c, uid) {
  const base = new Map();   // collection → raw rows as last read/written
  const ref = (name) => c.fs.doc(c.db, 'users', uid, 'collections', name);

  async function readRaw(collection) {
    const snap = await readDoc(c, ref(collection));
    const data = snap.exists() ? snap.data() : null;
    return data && Array.isArray(data.rows) ? data.rows : [];
  }

  async function replace(collection, rows) {
    // Recorded before the await, dropped again if the write fails — see below.
    base.set(collection, (rows || []).slice());
    try {
      const out = await commitOrQueue(
        c.fs.setDoc(ref(collection), { rows, updatedAt: c.fs.serverTimestamp() }));
      return out === 'queued' ? 'queued' : true;
    } catch (err) {
      base.delete(collection);
      throw err;
    }
  }

  return {
    async read(collection) {
      const raw = await readRaw(collection);
      base.set(collection, raw);
      return dedupeRows(raw);
    },

    async write(collection, rows, opts) {
      if ((opts && opts.replace) || REPLACE_COLLECTIONS.includes(collection)) {
        return replace(collection, rows);
      }
      // No base means no idea what this device is changing FROM. Read first,
      // the same rule the sharded path follows.
      if (!base.has(collection)) base.set(collection, await readRaw(collection));
      // 🚨 2026-10-17: only the ids the store NAMES are removed (see the shard
      // write). A row in the base that this write left out was added by an
      // overlapping save, not deleted. Clear all passes no list and still
      // removes everything it read.
      const named = opts && Array.isArray(opts.deletes)
        ? new Set(opts.deletes.map(String)) : null;
      const deleting = named || (opts && opts.wholesale ? 'all' : new Set());
      const prior = base.get(collection);
      const plan = listMergePlan(prior, rows, deleting === 'all' ? null : deleting);
      if (!plan) return replace(collection, rows);
      // What the document holds after this write, as far as this device knows:
      // the rows written, plus every base row this write neither replaced nor
      // removed.
      const mine = new Set((rows || []).map((r) => String(r.id)));
      const nextBase = [
        ...(rows || []),
        ...(deleting === 'all' ? [] : (prior || []).filter((r) => r && r.id != null
          && !mine.has(String(r.id)) && !deleting.has(String(r.id)))),
      ];
      if (!plan.removes.length && !plan.adds.length) {
        base.set(collection, nextBase);
        return true;
      }

      const target = ref(collection);
      const batch = c.fs.writeBatch(c.db);
      // Removes first, then adds: an edited row is "old copy out, new copy in".
      // Two writes to one document in one batch are applied in order, and both
      // are `merge` sets so a missing document is created rather than refused.
      if (plan.removes.length) {
        batch.set(target, {
          rows: c.fs.arrayRemove(...plan.removes), updatedAt: c.fs.serverTimestamp(),
        }, { merge: true });
      }
      if (plan.adds.length) {
        batch.set(target, {
          rows: c.fs.arrayUnion(...plan.adds), updatedAt: c.fs.serverTimestamp(),
        }, { merge: true });
      }
      // ⚠️ THE BASE MOVES BEFORE THE AWAIT, unlike the shard memo. Offline, the
      // commit does not resolve until the connection returns, and a second
      // edit made meanwhile must diff against THIS one, or it would remove the
      // old copy again (a no-op) and leave this edit behind as a duplicate. A
      // commit that fails drops the base, so the next write re-reads.
      base.set(collection, nextBase);
      try {
        const out = await commitOrQueue(batch.commit());
        return out === 'queued' ? 'queued' : true;
      } catch (err) {
        base.delete(collection);
        throw err;
      }
    },
  };
}

let listIO = null;
let listIOUid = null;

function lists(c) {
  if (!user) throw new Error('Not signed in.');
  if (!listIO || listIOUid !== user.uid) {
    listIO = createListIO(c, user.uid);
    listIOUid = user.uid;
  }
  return listIO;
}

/* ------------------------------------------------------------------ *
 * 🚨 DELETING AN ACCOUNT — the purge. 2026-09-10.
 *
 * ⚠️ WHAT THIS REPLACES, because the old shape is the whole argument for the
 * new one. `deleteAccount()` used to clear the account by calling `write()`
 * with an empty list, over a HAND-TYPED list of five collection names, each
 * call wrapped in a try/catch that logged and carried on. Three separate
 * things were wrong with that and every one of them was silent:
 *
 *   1. **The list was five of ten.** `bodyWeight`, `systems`, `goals`,
 *      `people` and `guestSessions` were never named, so every weigh-in,
 *      programme, goal, saved person and guest workout stayed exactly where it
 *      was. Nothing said so: the loop finished, the toast said "Account
 *      deleted".
 *   2. **`sessions` was named and still could not be cleared.** A sharded
 *      write of `[]` is a mass delete, and the guard above refuses one without
 *      `wholesale` — correctly. The throw was caught, logged, and ignored, so
 *      the ONE collection the list did get right was the one that failed.
 *   3. **`write()` cannot reach most of an account anyway.** It addresses
 *      `collections/{name}` and the two shards. It has no way to name
 *      `shared/*`, `social/*`, `invites/*`, `handoffs/*`, `disconnects/*`,
 *      `requests/*`, `reactions/*` or `backups/*` — and `shared` is the one
 *      that matters most, because it is the copy OTHER PEOPLE read. A public
 *      account that deleted itself left its published training readable by
 *      anybody signed in, for ever.
 *
 * 🚨 SO THIS IS NOT `write()` WITH A FLAG ON IT, AND THAT IS DELIBERATE.
 * `progress.md` item 27 said the fix looked like one word (`{ wholesale:
 * true }`) and that the word was the wrong fix, and it was right. The guard
 * exists so that nobody sprinkles that flag around; the two flows already
 * allowed to use it (Clear all, Restore from backup) SNAPSHOT TO THE CLOUD
 * FIRST, and a safety copy written into an account that is about to stop
 * existing is not a safety copy — it is one more unreachable document with a
 * bill attached. Deleting an account is a different operation from writing a
 * row list, so it gets its own path and the guard goes on guarding writes.
 *
 * 🔒 AND IT VERIFIES BEFORE THE ACCOUNT GOES, which is the property the old
 * code had no way to have. `deleteUser()` is the irreversible step: after it
 * the uid is gone, every rule here is `isOwner`, and anything left behind can
 * never be reached or removed by anyone — not by the user, not by Tim, not by
 * a later build. So the purge deletes everything it can, then RE-READS to see
 * what actually survived, and throws rather than deleting the user if
 * anything did. Failing towards "your account still exists, try again" is the
 * only acceptable direction; the purge is idempotent, so a retry resumes.
 *
 * ⚠️ ONE FAILURE DOES NOT STOP THE OTHERS. Phase one is best-effort over
 * every path, collecting errors rather than throwing on the first, because a
 * network blip on `backups` is no reason to leave `shared` published. The
 * verification pass is what decides the outcome.
 * ------------------------------------------------------------------ */

/**
 * Every subcollection an account owns, in the order they are purged.
 *
 * 🚨 THE ORDER IS THE REVOCATION ORDER, NOT ALPHABETICAL. `shared` holds the
 * published copies and `reactions` is friend-readable, so those two go first:
 * if the purge is interrupted half way — a closed tab, a dropped connection —
 * what has already gone is everything anybody else could read.
 *
 * ⚠️ `collections` IS NOT IN THIS LIST and cannot be. `firestore.rules` says
 * `allow delete: if false` on `users/{uid}/collections/{name}` — clearing one
 * has always been a write of an empty list, never a document delete — so those
 * ten documents are emptied instead, below.
 */
export const PURGED_SUBCOLLECTIONS = [
  // `photos` (2026-09-25) is readable by the same people as `shared`, so it
  // goes in the first, revocation-order group.
  'shared', 'reactions', 'photos',
  'sessions', 'guestSessions',
  'social', 'invites', 'handoffs', 'disconnects', 'requests', 'backups',
  // 🆕 2026-10-16: which legacy rows were already adopted (see adopt()).
  'adoptions',
];

/**
 * Remove everything one account owns under `users/{uid}`.
 *
 * Dependency-injected for the reason the sharding header gives at length: this
 * file's network paths have never been executed against Firestore, and that is
 * tolerable for a save that might not happen and not tolerable for the function
 * that deletes somebody's training. `tests/data-layer.test.mjs` drives the
 * whole thing — delete, verify, survive a failure — against an in-memory double.
 *
 * @param {{fs: object, db: object}} c   the Firestore surface
 * @param {string} uid                   whose account this is
 * @param {string[]} collections         COLLECTIONS from store.js, which owns
 *   that list. Passed in rather than copied here: a hand-typed second copy is
 *   exactly what left five of ten collections behind, and a test now asserts
 *   the caller hands over every one of them.
 * @returns {Promise<{deleted: number, left: string[], errors: string[]}>}
 *   `left` is what survived the verification pass. Empty means empty.
 */
export function createAccountPurge(c, uid, collections) {
  const col = (name) => c.fs.collection(c.db, 'users', uid, name);
  const legacyDoc = (name) => c.fs.doc(c.db, 'users', uid, 'collections', name);

  async function refsIn(name) {
    const snap = await c.fs.getDocs(col(name));
    const refs = [];
    snap.forEach((d) => refs.push(c.fs.doc(col(name), d.id)));
    return refs;
  }

  return async function purge() {
    const errors = [];
    let deleted = 0;

    // --- phase one: remove everything, best-effort ---
    for (const name of PURGED_SUBCOLLECTIONS) {
      try {
        const refs = await refsIn(name);
        for (const chunk of inBatches(refs, BATCH_LIMIT)) {
          const batch = c.fs.writeBatch(c.db);
          for (const ref of chunk) batch.delete(ref);
          await batch.commit();
        }
        deleted += refs.length;
      } catch (err) {
        errors.push(`${name}: ${err && err.message ? err.message : String(err)}`);
      }
    }

    /* ⚠️ AND THE LEGACY WHOLE-LIST DOCUMENTS, INCLUDING THE TWO SHARDED ONES.
     * The prohibition in createShardIO() — that the legacy document is never
     * written, because emptying it is what erased Tim's calendar on 2026-08-26
     * — is about an account that CONTINUES TO EXIST, where that document is the
     * backup floor and old clients still read it. This is the one case where it
     * is the point: an account that never migrated holds its whole training
     * history there, and leaving it would leave everything behind. */
    for (const name of collections) {
      try {
        await c.fs.setDoc(legacyDoc(name), { rows: [], updatedAt: c.fs.serverTimestamp() });
      } catch (err) {
        errors.push(`${name}: ${err && err.message ? err.message : String(err)}`);
      }
    }

    /* --- phase two: 🔒 re-read and see what is REALLY gone ---
     * The cost is one billed read per empty query, which is nothing, and it
     * buys the only thing worth having here: the caller may delete the auth
     * user if and only if this comes back empty. A failed delete that was
     * merely logged is what shipped the original bug. */
    const left = [];
    for (const name of PURGED_SUBCOLLECTIONS) {
      try {
        const refs = await refsIn(name);
        if (refs.length) left.push(`${name} (${refs.length})`);
      } catch (err) {
        // Unverifiable is not the same as clean, and must not be treated as it.
        left.push(`${name} (could not check)`);
        errors.push(`${name}: ${err && err.message ? err.message : String(err)}`);
      }
    }
    for (const name of collections) {
      try {
        const snap = await c.fs.getDoc(legacyDoc(name));
        const rows = snap.exists() && snap.data() ? snap.data().rows : null;
        if (Array.isArray(rows) && rows.length) left.push(`${name} (${rows.length})`);
      } catch (err) {
        left.push(`${name} (could not check)`);
        errors.push(`${name}: ${err && err.message ? err.message : String(err)}`);
      }
    }

    return { deleted, left, errors };
  };
}

/* ------------------------------------------------------------------ *
 * Backend API — matches LocalBackend
 * ------------------------------------------------------------------ */

export const FirebaseBackend = {
  async ready() { await init(); return describeUser(user); },

  /** Writes kept on this device until the signal returns (commitOrQueue). */
  queuedWrites() { return queuedCommits; },

  async read(collection) {
    const c = await init();
    // Deliberately NOT caught. The store does read-modify-write, so swallowing
    // a failed read and returning [] would let the next write persist an empty
    // list over real cloud data.
    // Whole-list collections go through createListIO(), which remembers what
    // was read so the next write can send only the change (R-14).
    if (!SHARDED_COLLECTIONS.includes(collection)) return lists(c).read(collection);
    const snap = await readDoc(c, docRef(c, collection));
    const data = snap.exists() ? snap.data() : null;
    const legacy = data && Array.isArray(data.rows) ? data.rows : [];

    if (!SHARDED_COLLECTIONS.includes(collection)) return legacy;
    return shards(c).read(collection, legacy);
  },

  async write(collection, rows, opts) {
    const c = await init();
    if (SHARDED_COLLECTIONS.includes(collection)) return shards(c).write(collection, rows, opts);
    // A merge, not a whole-list setDoc: see the R-14 header above createListIO().
    return lists(c).write(collection, rows, opts);
  },

  /**
   * One backup document at users/{uid}/backups/{id} — the store decides when
   * and what (see the CLOUD BACKUPS section in store.js); this only holds the
   * path. Owner-only under the rules; `rolling-*` ids may be overwritten (the
   * 7-day ring), `snap-*` ids are immutable.
   */
  async writeBackup(id, data) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', user.uid, 'backups', String(id)),
      { ...data, updatedAt: c.fs.serverTimestamp() });
    return true;
  },

  /* --- social ---------------------------------------------------------
   *
   * ⚠️ These do NOT go through docRef(). Everything else in this file reads and
   * writes users/{uid}/collections/{name} and is owner-only by construction;
   * social is the one place the app touches a path belonging to somebody else.
   * Each method therefore names its full path explicitly, so a reader can see
   * whose data it is from the call site rather than inferring it.
   *
   * The rules are what enforce all of this. These methods only decide what to
   * ASK for; firestore.rules decides what is answered. See docs/social-plan.md.
   * ------------------------------------------------------------------ */

  currentUid() { return user ? user.uid : null; },

  // Owner-private: who I am connected to and what each of them may see.
  // `toShow`: with no signal, "no friends yet" is an answer (readDoc). A change
  // to the list never asks this way: it would be made on an old copy.
  async readGraph({ toShow = false } = {}) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    const ref = c.fs.doc(c.db, 'users', user.uid, 'social', 'graph');
    const snap = await (toShow ? readDoc(c, ref) : c.fs.getDoc(ref));
    return snap.exists() ? snap.data() : null;
  },

  async writeGraph(graph) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', user.uid, 'social', 'graph'), graph);
    return true;
  },

  // Publish one audience's projection — 'friends' or 'public'. The document is
  // written WHOLE every time, never merged, so a field that stops being shared
  // actually disappears rather than lingering from the previous publish.
  async publishShared(audience, doc) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', user.uid, 'shared', audience), doc);
    return true;
  },

  async unpublishShared(audience) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', user.uid, 'shared', audience));
    return true;
  },

  // Somebody else's projection. Returns null when the rules refuse, which is
  // the normal answer while probing — see PROBE_ORDER in social.js — and must
  // not be logged as an error or it fills the console on every visit.
  async readShared(ownerUid, audience) {
    const c = await init();
    try {
      const snap = await c.fs.getDoc(c.fs.doc(c.db, 'users', ownerUid, 'shared', audience));
      return snap.exists() ? snap.data() : null;
    } catch (err) {
      if (err && err.code === 'permission-denied') return null;
      throw err;
    }
  },

  /* --- workout photos, users/{uid}/photos/{sessionId} (2026-09-25) ---
   *
   * One document per photo, `{ image, w, h, updatedAt }`. Written and deleted
   * by the owner only; readable by whoever can read the published workout —
   * see the `photos` block in firestore.rules. */

  async writePhoto(sessionId, { image, w, h }) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', user.uid, 'photos', String(sessionId)),
      { image, w, h, updatedAt: c.fs.serverTimestamp() });
    return true;
  },

  // permission-denied and missing are both just "no photo", like readShared.
  async readPhoto(ownerUid, sessionId) {
    const c = await init();
    try {
      const snap = await c.fs.getDoc(c.fs.doc(c.db, 'users', ownerUid, 'photos', String(sessionId)));
      return snap.exists() ? snap.data() : null;
    } catch (err) {
      if (err && err.code === 'permission-denied') return null;
      throw err;
    }
  },

  async deletePhoto(sessionId) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', user.uid, 'photos', String(sessionId)));
    return true;
  },

  /** 🔒 2026-10-17: after Clear all / Restore, every photo whose workout is no
   * longer in the account goes too (friends could still open it by id).
   * @param {Set<string>} keep  session ids that still exist
   * @returns how many were deleted */
  async deletePhotosExcept(keep) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    const snap = await c.fs.getDocs(c.fs.collection(c.db, 'users', user.uid, 'photos'));
    const gone = [];
    snap.forEach((d) => { if (!(keep && keep.has(d.id))) gone.push(d.id); });
    for (const chunk of inBatches(gone, BATCH_LIMIT)) {
      const batch = c.fs.writeBatch(c.db);
      for (const id of chunk) batch.delete(c.fs.doc(c.db, 'users', user.uid, 'photos', id));
      await commitOrQueue(batch.commit());
    }
    return gone.length;
  },

  /* --- reactions: kudos + comments on published workouts --- */

  // Everything reacted onto ownerUid's workouts. permission-denied is the
  // normal answer for somebody who is not a viewer, same as readShared — an
  // empty list, never a console error.
  async listReactions(ownerUid) {
    const c = await init();
    try {
      const snap = await c.fs.getDocs(c.fs.collection(c.db, 'users', ownerUid, 'reactions'));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      if (err && err.code === 'permission-denied') return [];
      throw err;
    }
  },

  // ⚠️ setDoc with a DETERMINISTIC id, and that is the idempotency story:
  // giving kudos twice is the same document twice, not two kudos. `at` is
  // stamped here so the caller cannot forget it — the rules require it.
  async writeReaction(ownerUid, id, data) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', ownerUid, 'reactions', id),
      { ...data, at: c.fs.serverTimestamp() });
    return true;
  },

  async deleteReaction(ownerUid, id) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', ownerUid, 'reactions', id));
    return true;
  },

  /* --- handoffs: a session recorded FOR somebody, offered for them to accept.
   * Open work 0e's friend half. Same permission-denied-is-an-empty-list rule
   * as reactions: not being able to read somebody's list is the normal answer
   * for anybody who is not them, never an error to put on a screen. --- */

  async listHandoffs(ownerUid) {
    const c = await init();
    try {
      const snap = await c.fs.getDocs(c.fs.collection(c.db, 'users', ownerUid, 'handoffs'));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      if (err && err.code === 'permission-denied') return [];
      throw err;
    }
  },

  async writeHandoff(ownerUid, id, data) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', ownerUid, 'handoffs', id),
      { ...data, at: c.fs.serverTimestamp() });
    return true;
  },

  async deleteHandoff(ownerUid, id) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', ownerUid, 'handoffs', id));
    return true;
  },

  /* --- disconnects: "I have left, take me off your list" (Open work 0j) --- */

  async listDisconnects(ownerUid) {
    const c = await init();
    try {
      const snap = await c.fs.getDocs(c.fs.collection(c.db, 'users', ownerUid, 'disconnects'));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      if (err && err.code === 'permission-denied') return [];
      throw err;
    }
  },

  // ⚠️ The document id is the LEAVER'S uid, which the rules check against the
  // caller. That is what makes this "I am leaving" and not "evict them".
  async announceDisconnect(ownerUid) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', ownerUid, 'disconnects', user.uid),
      { from: user.uid, at: c.fs.serverTimestamp() });
    return true;
  },

  async clearDisconnect(ownerUid, leaverUid) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', ownerUid, 'disconnects', leaverUid));
    return true;
  },

  /* --- invites --- */

  async createInvite(token, data) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', user.uid, 'invites', token), data);
    return true;
  },

  async listInvites() {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    const snap = await c.fs.getDocs(c.fs.collection(c.db, 'users', user.uid, 'invites'));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },

  async deleteInvite(token) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', user.uid, 'invites', token));
    return true;
  },

  // Reading somebody else's invite by exact id — allowed, because you cannot
  // redeem what you cannot read. Listing them is what the rules refuse.
  async readInvite(ownerUid, token) {
    const c = await init();
    const snap = await c.fs.getDoc(c.fs.doc(c.db, 'users', ownerUid, 'invites', token));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  },

  // ⚠️ updateDoc, not setDoc. The rules allow a claimer to change exactly three
  // fields; setDoc sends the whole document, so every other field counts as
  // affected and the write is refused. This is the one place in the app where
  // that distinction decides whether the feature works at all.
  async claimInvite(ownerUid, token, patch) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.updateDoc(c.fs.doc(c.db, 'users', ownerUid, 'invites', token), patch);
    return true;
  },

  /* --- friend requests: "add me", which they accept (2026-08-29) ---
   *
   * Same permission-denied-is-an-empty-list rule as reactions and handoffs:
   * not being able to read somebody's requests is the normal answer for
   * anybody who is not them, never an error to put on a screen. */

  async listRequests(ownerUid) {
    const c = await init();
    try {
      const snap = await c.fs.getDocs(c.fs.collection(c.db, 'users', ownerUid, 'requests'));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      if (err && err.code === 'permission-denied') return [];
      throw err;
    }
  },

  // ⚠️ The document id is the SENDER'S uid, which the rules check against the
  // caller. That is what makes this "add me" and not "add them" — and it makes
  // asking twice write the same document rather than two rows for one person.
  async sendRequest(toUid, name) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.setDoc(c.fs.doc(c.db, 'users', toUid, 'requests', user.uid),
      { from: user.uid, name: String(name || '').slice(0, 60), at: c.fs.serverTimestamp() });
    return true;
  },

  async deleteRequest(ownerUid, fromUid) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'users', ownerUid, 'requests', fromUid));
    return true;
  },

  /* --- the public directory (2026-08-29) ---
   *
   * 🚨 The one collection in this app that anybody signed in can LIST. The
   * whole argument is above the `directory` block in firestore.rules and in
   * the "Finding people by name" header of js/social.js — read one of them
   * before touching this. */

  async writeDirectory(name) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Choose a display name first.');
    await c.fs.setDoc(c.fs.doc(c.db, 'directory', user.uid), {
      uid: user.uid,
      name: clean,
      // Stored lower-cased so the client can match without downcasing every
      // row on every keystroke. The matching itself is in social.js.
      nameLower: clean.toLowerCase().replace(/\s+/g, ' '),
      updatedAt: c.fs.serverTimestamp(),
    });
    return true;
  },

  async removeDirectory() {
    const c = await init();
    if (!user) return false;
    await c.fs.deleteDoc(c.fs.doc(c.db, 'directory', user.uid)).catch(() => {});
    return true;
  },

  /**
   * ⚠️ THE WHOLE COLLECTION, CAPPED, MATCHED IN THE CLIENT.
   *
   * A prefix query would look tighter and would not be: `list` is `list`, and
   * the rules cannot restrict a `where` clause, so the permission this needs is
   * the same permission a full scan needs. Given that, fetching a page and
   * matching in social.js is strictly better at finding the right person — a
   * Firestore prefix only matches the START of the whole string, so a surname
   * would never match.
   *
   * The cap is a BILLING guard rather than a privacy one, and calling it that
   * matters: it bounds what one search costs, not what an attacker can reach.
   */
  async searchDirectory(max = 300) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    const snap = await c.fs.getDocs(
      c.fs.query(c.fs.collection(c.db, 'directory'), c.fs.limit(max)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      // Never offer yourself as somebody to add.
      .filter((r) => r.uid !== user.uid);
  },

  /* --- notes to the developer (2026-09-04) ---
   *
   * ⚠️ THE ONLY THING PROTECTING THESE IS `firestore.rules`. Nothing below
   * checks who is asking, on purpose: a client-side check would be a second,
   * weaker definition of "developer" that could drift from the rule, and the
   * rule is the one that holds against a client that is not ours. `listNotes()`
   * simply fails for everybody else, which is what it should do. */

  async sendNote(note) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    // A generated id rather than the uid: one person may send more than one.
    const ref = c.fs.doc(c.fs.collection(c.db, 'feedback'));
    await c.fs.setDoc(ref, note);
    return ref.id;
  },

  async listNotes(max = 500) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    // No orderBy — see sortNotes() in js/feedback.js for why the sort is done
    // in the client. The cap is a billing guard.
    const snap = await c.fs.getDocs(
      c.fs.query(c.fs.collection(c.db, 'feedback'), c.fs.limit(max)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },

  async deleteNote(id) {
    const c = await init();
    if (!user) throw new Error('Not signed in.');
    await c.fs.deleteDoc(c.fs.doc(c.db, 'feedback', String(id)));
    return true;
  },

  /* --- accounts --- */

  currentUser() { return describeUser(user); },

  onUserChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  // Adding email/password to an anonymous account LINKS it, so the uid and all
  // existing data carry over. Only a genuinely signed-out user creates a new one.
  async signUpEmail(email, password) {
    const c = await init();
    if (user && user.isAnonymous) {
      const cred = c.auth.EmailAuthProvider.credential(email, password);
      const res = await c.auth.linkWithCredential(user, cred);
      user = res.user;
      forgetDropped();
      notify();
      return describeUser(user);
    }
    const res = await c.auth.createUserWithEmailAndPassword(c.authClient, email, password);
    user = res.user;
    forgetDropped();
    notify();
    return describeUser(user);
  },

  async signInEmail(email, password) {
    const c = await init();
    const res = await c.auth.signInWithEmailAndPassword(c.authClient, email, password);
    user = res.user;
    forgetDropped();
    notify();
    return describeUser(user);
  },

  // Returns a tagged result rather than a user-or-null, because "cancelled" and
  // "the page is navigating to Google" are different things and the UI has to
  // tell them apart. Collapsing both to null is what made a cancelled popup
  // look like a dead button.
  //   { status: 'signed-in', user, created } · { status: 'redirecting' } · { status: 'cancelled' }
  //
  // ⚠️ `created` IS NOT COSMETIC — store.js carries this device's local data
  // into the account on the strength of it (2026-09-08). Creating an account
  // means the data on this device is yours; signing in to one that already
  // exists means it is somebody's account with its own history, and merging a
  // stray browser into it would be the opposite of what the person asked for.
  async signInGoogle({ forceRedirect = false } = {}) {
    const c = await init();
    const out = await googleSignInFlow({
      auth: c.auth,
      authClient: c.authClient,
      provider: new c.auth.GoogleAuthProvider(),
      currentUser: user,
      anon: Boolean(user && user.isAnonymous),
      preferRedirect: forceRedirect || prefersRedirect(FIREBASE_CONFIG),
      canRedirect: forceRedirect || redirectCanComplete(FIREBASE_CONFIG),
    });
    if (out.cancelled) return { status: 'cancelled' };
    if (!out.user) return { status: 'redirecting' };
    user = out.user;
    forgetDropped();
    notify();
    return { status: 'signed-in', user: describeUser(user), created: Boolean(out.created) };
  },

  // Sign out, then take a fresh anonymous account so the app still works.
  // The old anonymous account (if it was never upgraded) becomes unreachable —
  // which is why the UI warns before signing out of one.
  async signOut() {
    const c = await init();
    forgetDropped();
    leftAt = Date.now();
    // 🔒 2026-10-17: the between-sessions copy of this account's workouts is
    // keyed by its uid and would stay in this browser after signing out (a
    // shared phone). It is only a read-cost saving; the next sign-in re-reads.
    const leaving = c.authClient.currentUser || user;
    if (leaving && leaving.uid) {
      const snap = localShardCache();
      for (const name of SHARDED_COLLECTIONS) snap.clear(leaving.uid, name);
    }
    await c.auth.signOut(c.authClient);
    // Through the keeper: the listener asks for a guest account at the same
    // moment, and two asks must not make two accounts.
    user = null;
    return describeUser(await guestIfReachable(keepUser));
  },

  // The link in the email leads back to Sign in here, not to a Firebase page
  // with no way home. If Firebase refuses that address, send the plain email.
  async sendPasswordReset(email) {
    const c = await init();
    const url = typeof location !== 'undefined'
      ? location.origin + location.pathname + '#/signin' : null;
    try {
      await c.auth.sendPasswordResetEmail(c.authClient, email, url ? { url } : undefined);
    } catch (err) {
      if (!url || !/continue-uri|unauthorized-domain/.test(String(err && err.code))) throw err;
      await c.auth.sendPasswordResetEmail(c.authClient, email);
    }
  },

  /* 🔒 PROVE IT IS YOU, BEFORE ANYTHING IS DELETED — 2026-09-28. A Google
   * account has no password, so the delete used to purge every row and THEN
   * have deleteUser() refused as "requires recent login" — data gone, account
   * kept. The check now comes first; a refused or blocked popup deletes nothing. */
  async confirmIdentity(currentPassword) {
    const c = await init();
    const u = c.authClient.currentUser;
    if (!u) throw new Error('Not signed in.');
    if (currentPassword && u.email) {
      await c.auth.reauthenticateWithCredential(
        u, c.auth.EmailAuthProvider.credential(u.email, currentPassword));
      return;
    }
    const google = (u.providerData || []).some((p) => p && p.providerId === 'google.com');
    if (google) await c.auth.reauthenticateWithPopup(u, new c.auth.GoogleAuthProvider());
  },

  // Changing a password or deleting an account are "recent login" operations.
  // Firebase rejects them on a stale session, so take the current password and
  // re-authenticate first rather than surfacing a confusing error.
  async changePassword(currentPassword, newPassword) {
    const c = await init();
    const u = c.authClient.currentUser;
    if (!u || !u.email) throw new Error('You need an email account to set a password.');
    await c.auth.reauthenticateWithCredential(
      u, c.auth.EmailAuthProvider.credential(u.email, currentPassword));
    await c.auth.updatePassword(u, newPassword);
  },

  /**
   * 🚨 THE DATA GOES FIRST, THEN THE ACCOUNT, AND THE ORDER IS NOT A
   * PREFERENCE. `deleteUser()` is irreversible and every rule in
   * firestore.rules is `isOwner`, so anything still under `users/{uid}` when
   * the uid stops existing can never be read or removed by anybody again.
   *
   * 🔒 WHICH IS WHY A FAILED PURGE ABORTS THE DELETION RATHER THAN BEING
   * LOGGED. The old code swallowed every error and called `deleteUser()`
   * regardless — see the purge header above for the three ways that went
   * wrong. Keeping the account is recoverable (the purge is idempotent, so
   * pressing the button again resumes); orphaning it is not.
   *
   * @param {string[]} collections  COLLECTIONS, handed down by store.js.
   */
  async deleteAccount(currentPassword, collections) {
    const c = await init();
    const u = c.authClient.currentUser;
    if (!u) throw new Error('Not signed in.');
    if (!Array.isArray(collections) || !collections.length) {
      // Refuse rather than default. A purge working from a list it invented is
      // precisely the fault being fixed here.
      throw new Error('Cannot delete an account without the collection list.');
    }

    if (currentPassword && u.email) {
      await c.auth.reauthenticateWithCredential(
        u, c.auth.EmailAuthProvider.credential(u.email, currentPassword));
    }

    /* 🆕 2026-10-17 — THE COMMENTS YOU LEFT ON FRIENDS' WORKOUTS GO TOO (Tim:
     * "Yes" to "should deleting an account also delete that person's comments
     * on friends' workouts?"). They live under the FRIEND's uid
     * (users/{friend}/reactions/c_…), which the purge below never touches.
     * BEFORE the purge, because the friends list is read from this account's
     * own social/graph, which the purge deletes; and a friend that could not be
     * reached stops the deletion here, while nothing is gone yet — afterwards
     * there would be no list left to try again from. Kudos stay (not asked). */
    const swept = await deleteOwnComments(u.uid, {
      friendUids: async () => {
        const snap = await c.fs.getDoc(c.fs.doc(c.db, 'users', u.uid, 'social', 'graph'));
        const graph = snap.exists() ? snap.data() : null;
        return (graph && Array.isArray(graph.connections) ? graph.connections : [])
          .map((x) => x && x.uid).filter((x) => typeof x === 'string' && x && x !== u.uid);
      },
      listReactions: (owner) => FirebaseBackend.listReactions(owner),
      deleteReaction: (owner, id) => FirebaseBackend.deleteReaction(owner, id),
    });
    if (swept.failed.length) {
      throw new Error(
        'Your account and data were kept: some of your comments on friends’ workouts '
        + 'could not be removed. Try again.');
    }

    const { left, errors } = await createAccountPurge(c, u.uid, collections)();
    if (left.length) {
      if (errors.length) console.error('account purge', errors);
      // Plain words, because this reaches the user as a toast. It says what
      // state they are in rather than only that something went wrong: some of
      // their data really has gone, and the account really has not.
      throw new Error(
        'Your account was not deleted, because some of your data could not be removed ('
        + left.join(', ') + '). Anything already removed is gone. Try again.');
    }

    // 💷 And the between-sessions read snapshots, which are keyed by this uid
    // and would otherwise sit in localStorage describing an account that no
    // longer exists.
    const gone = localShardCache();
    for (const name of SHARDED_COLLECTIONS) gone.clear(u.uid, name);
    leftAt = Date.now();
    await c.auth.deleteUser(u);

    // Leave a working anonymous account behind so the app still runs.
    user = null;
    await keepUser();
    return describeUser(user);
  },
};

/* ------------------------------------------------------------------ *
 * Pure helpers — no SDK, unit-tested
 * ------------------------------------------------------------------ */

/**
 * Delete every comment `uid` wrote on a friend's workouts (deleteAccount,
 * 2026-10-17). Only friends can be searched: the rules let a friend list a
 * person's reactions and let the author delete their own (`from == uid`), so a
 * comment on somebody who has since dropped you can't be found and stays —
 * that person can still delete it. A friend whose list could not be read or
 * whose comment would not delete is reported in `failed`; the others still go.
 * permission-denied is an empty list already (`listReactions`).
 *
 * @param {string} uid
 * @param {{ friendUids: () => Promise<string[]>,
 *           listReactions: (owner: string) => Promise<object[]>,
 *           deleteReaction: (owner: string, id: string) => Promise<unknown> }} api
 * @returns {Promise<{ deleted: number, failed: string[] }>}
 */
export async function deleteOwnComments(uid, api) {
  let deleted = 0;
  const failed = [];
  for (const owner of await api.friendUids()) {
    try {
      const mine = (await api.listReactions(owner))
        .filter((r) => r && r.kind === 'comment' && r.from === uid && typeof r.id === 'string');
      for (const r of mine) {
        await api.deleteReaction(owner, r.id);
        deleted++;
      }
    } catch {
      failed.push(owner);
    }
  }
  return { deleted, failed };
}

// A plain snapshot of the signed-in user for the UI. Never hand the raw
// Firebase user object to views; it carries tokens and refreshes underneath you.
export function describeUser(u) {
  if (!u) return null;
  return {
    uid: u.uid,
    email: u.email || null,
    isAnonymous: Boolean(u.isAnonymous),
    // An anonymous account exists only in this browser. Nothing recovers it.
    secured: Boolean(!u.isAnonymous && (u.email || (u.providerData || []).length)),
    providers: (u.providerData || []).map((p) => p && p.providerId).filter(Boolean),
  };
}

/**
 * ⚠️ IS `signInWithRedirect` EVEN CAPABLE OF FINISHING HERE?
 *
 * Firebase's own guidance (firebase.google.com/docs/auth/web/redirect-best-practices):
 * the redirect flow needs cross-origin access to storage on the authDomain, and
 * **Safari 16.1+, Firefox 109+ and Chrome M115+ all block that**. So whenever the
 * app is served from one origin and `authDomain` points at another —
 * `timothyhadfield.github.io` against `fitness-tracker-th.firebaseapp.com`, which
 * is exactly this project — redirect cannot complete on a modern browser.
 *
 * This is not browser sniffing, and deliberately so: the list of browsers that
 * partition third-party storage only grows, and a sniff written today is wrong
 * next year. The question asked here is the one that actually decides it — are
 * the two origins the same?
 *
 * Tim reported the symptom on an iPhone on 2026-08-21: the Google popup opens,
 * closes a second later, and nothing happens. What made it worse than a failed
 * sign-in was that the app's recovery — "Continue in this window instead" — is a
 * redirect, so the one escape hatch offered was the one route his browser
 * cannot finish either.
 */
export function redirectCanComplete(config) {
  if (typeof window === 'undefined') return false;
  const domain = config && config.authDomain;
  if (!domain) return false;
  // Same origin as the page means the storage the handler needs is first-party,
  // which is the one arrangement no browser partitions.
  return domain === window.location.hostname;
}

/**
 * ⚠️ NO LONGER "iOS home screen → redirect".
 *
 * It used to return true for an installed PWA, on the reasoning that a popup
 * inside one is usually blocked outright. ⚠️ **THAT REASONING IS FALSE, and a
 * real iPhone said so on 2026-08-22**: Google sign-in completes through the
 * POPUP in the installed home-screen app, which is precisely the case this
 * function used to route around. The conclusion was independently wrong too,
 * because with a cross-origin authDomain the redirect it sent people to
 * **cannot complete either** — so it was choosing between a route that works
 * and a route that is documented not to, and picking the second.
 *
 * So redirect is now only preferred where it can actually finish. Where it
 * cannot, the popup is attempted and its failure is EXPLAINED rather than
 * papered over with an escape hatch that leads nowhere.
 */
export function prefersRedirect(config) {
  if (typeof window === 'undefined') return false;
  if (!redirectCanComplete(config)) return false;
  if (window.navigator && window.navigator.standalone === true) return true;   // iOS home screen
  if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
  return false;
}

// The browser refused to open the window. Worth retrying as a full-page
// redirect, which needs no popup.
const POPUP_FAILURES = [
  'auth/popup-blocked',
  'auth/cancelled-popup-request',
  'auth/operation-not-supported-in-this-environment',
];
export function isPopupFailure(err) {
  return Boolean(err && POPUP_FAILURES.includes(err.code));
}

// The USER shut the window. Not the same thing at all: bouncing them to
// Google's full-page redirect because they just cancelled is the opposite of
// what they asked for. auth/popup-closed-by-user used to sit in the list above
// and did exactly that.
export function isUserCancelled(err) {
  return Boolean(err && err.code === 'auth/popup-closed-by-user');
}

/**
 * What to do when a Google sign-in attempt fails. Pure, so the decision that
 * caused "Your browser blocked the sign-in window" is directly testable.
 *
 *   'cancelled'  — the user closed the window; do nothing
 *   'redirect'   — the browser refused a popup; go full-page instead
 *   'credential' — the Google account already exists in its own right, so sign
 *                  into it with the credential from the FAILED link
 *   'rethrow'    — anything else, which the UI reports
 *
 * The bug this replaces: on 'credential' the code opened a SECOND popup. By
 * then the user gesture that authorised the first one is spent, so the browser
 * blocks it — and because that throw happened inside the catch block, nothing
 * handled it. It surfaced as a blocked-popup error on what was really an
 * already-registered account.
 */
/**
 * The whole Google sign-in dance, with its SDK surface passed in rather than
 * reached for — so it can be exercised without a browser, a popup or a network.
 * The bug that prompted this only showed up on the third branch, which is
 * exactly the branch that is hardest to reach by hand.
 *
 * Returns { user, created } · { redirected: true } · { cancelled: true }, or throws.
 *
 * ⚠️ `created` SEPARATES "this account came into existence just now" FROM "this
 * account already existed and I signed into it", and the two branches that look
 * alike are the ones that matter: linking an anonymous account CREATES, and the
 * credential recovery below SIGNS IN. store.js decides whether to carry this
 * device's local data up on the strength of that word, so it is a fact about
 * the account rather than a convenience for the UI.
 */
export async function googleSignInFlow({
  auth, authClient, provider, currentUser, anon, preferRedirect, canRedirect = true,
}) {
  const goRedirect = async () => {
    if (anon) await auth.linkWithRedirect(currentUser, provider);
    else await auth.signInWithRedirect(authClient, provider);
    return { redirected: true };
  };

  // Redirect only where prefersRedirect() says it can actually finish. ⚠️ NOT
  // "installed app → redirect": a popup in an installed iOS app was measured
  // working on 2026-08-22, so the old rule was routing the one environment it
  // cared about onto the one route that cannot complete. Everywhere else the
  // popup goes first anyway — it keeps the app state alive — and falls back
  // only when the browser actually refuses to open it.
  if (preferRedirect) return goRedirect();

  try {
    if (anon) {
      // Linking an anonymous session IS creating the account: same uid, same
      // data, now reachable from another device.
      const res = await auth.linkWithPopup(currentUser, provider);
      return { user: res.user, created: true };
    }
    const res = await auth.signInWithPopup(authClient, provider);
    // A Google account nobody has used here before makes a new user. The SDK is
    // the only thing that knows; `?.` because this flow is also driven by tests
    // that hand it the two functions it actually calls and nothing else.
    const info = typeof auth.getAdditionalUserInfo === 'function'
      ? auth.getAdditionalUserInfo(res) : null;
    return { user: res.user, created: Boolean(info && info.isNewUser) };
  } catch (err) {
    switch (planAfterGoogleFailure(err, { anon })) {
      case 'cancelled':
        // They closed the window. Sending them to a full-page Google redirect
        // for that would be worse than doing nothing.
        return { cancelled: true };

      case 'redirect':
        // ⚠️ Only where a redirect can finish (redirectCanComplete). Here it
        // cannot, and bouncing to Google and back to nothing is worse than the
        // screen's own "that did not complete" line, which the throw reaches.
        if (!canRedirect) throw err;
        return goRedirect();

      case 'credential': {
        // Linking fails when that Google account already exists in its own
        // right. Signing into it is correct — the anonymous data is what gets
        // left behind, and the UI warns before this point.
        //
        // NO SECOND POPUP. The gesture that authorised the first one is spent
        // by now, so the browser blocks a second window — and the user was
        // shown "your browser blocked the sign-in window" for an account that
        // had simply been registered already. Firebase hands back the
        // credential from the failed link, and using it needs no window at all.
        const cred = auth.GoogleAuthProvider.credentialFromError(err);
        if (cred) {
          const res = await auth.signInWithCredential(authClient, cred);
          // ⚠️ NOT `created`. This branch is reached precisely BECAUSE the
          // account already exists, and its own history is the thing being
          // signed into.
          return { user: res.user, created: false };
        }
        // No credential on the error. Redirect rather than reopening a popup,
        // because it is the one route a popup blocker cannot touch.
        if (!canRedirect) throw err;
        return goRedirect();
      }

      default:
        throw err;
    }
  }
}

export function planAfterGoogleFailure(err, { anon } = {}) {
  if (isUserCancelled(err)) return 'cancelled';
  if (isPopupFailure(err)) return 'redirect';
  if (anon && isAlreadyLinked(err)) return 'credential';
  return 'rethrow';
}

export function isAlreadyLinked(err) {
  return Boolean(err && (
    err.code === 'auth/credential-already-in-use' ||
    err.code === 'auth/email-already-in-use' ||
    err.code === 'auth/account-exists-with-different-credential'
  ));
}

// Firebase error codes are not user-facing. Anything unmapped falls through to
// a generic line rather than leaking a raw code into the UI.
const AUTH_MESSAGES = {
  'auth/invalid-email': 'That email address is not valid.',
  'auth/missing-password': 'Enter a password.',
  'auth/weak-password': 'Use at least 6 characters.',
  'auth/email-already-in-use': 'That email already has an account. Try signing in instead.',
  'auth/credential-already-in-use': 'That account is already in use. Sign in to it instead.',
  'auth/account-exists-with-different-credential': 'That email is registered with a different sign-in method.',
  'auth/user-not-found': 'No account with that email.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/invalid-login-credentials': 'Wrong email or password.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/network-request-failed': 'No connection. Your data is saved on this device and will sync later.',
  'auth/popup-blocked': 'Your browser blocked the sign-in window.',
  'auth/popup-closed-by-user': 'Sign-in was cancelled.',
  'auth/operation-not-allowed': 'That sign-in method is not enabled in Firebase yet.',
  'auth/requires-recent-login': 'Sign in again before making this change.',
  'auth/unauthorized-domain': 'This site is not on the Firebase authorised-domains list.',
  'permission-denied': 'Your account is not allowed to do that.',
  unavailable: 'No connection. Changes are saved on this device and will sync later.',
};

export function authErrorMessage(err) {
  if (!err) return 'Something went wrong.';
  const code = err.code || '';
  if (AUTH_MESSAGES[code]) return AUTH_MESSAGES[code];
  return err.message && !String(err.message).includes('auth/')
    ? err.message
    : 'Something went wrong. Try again.';
}

/* ------------------------------------------------------------------ *
 * SHARDING — the pure half of "one document per session"
 *
 * ⚠️ WHY THIS EXISTS AT ALL. Everything else in this app stores a whole
 * collection in ONE Firestore document, `{rows, updatedAt}`, which caps at
 * 1 MiB. `store.cloudUsage()` prices this account's own rows against that cap
 * and Settings warns from 80 %; the measured figure is ~2,000 bytes a session,
 * so the ceiling is about **520 sessions — two and a half years at four a
 * week**. Open work 0b(c).
 *
 * ⚠️ AND WHY NOW, WITH THE ACCOUNT NEARLY EMPTY, WHICH IS THE OPPOSITE OF
 * WHAT THE WARNING WAS FOR. The 80 % threshold was chosen to leave six months
 * to do this calmly. But the thing being migrated is somebody's training
 * history, the migration gets riskier the more of it there is, and doing it at
 * 80 % means doing it to 420 sessions under time pressure. Doing it at a few
 * dozen is the same code against a twentieth of the data with no deadline.
 * The runway was never the hard part.
 *
 * ⚠️ ONLY `sessions` AND `guestSessions` ARE SHARDED, and that is measured
 * rather than tidy: `entries` is 88 % of the collection, and those are the two
 * collections carrying entries. `bodyWeight` grows by one small row a day
 * (~45 years to the cap), `benchmarks` by a handful per test session. They
 * stay whole, and cloudUsage() keeps watching them so the warning still fires
 * if that judgement is wrong.
 *
 * ⚠️ THE LOCAL AND MEMORY BACKENDS ARE NOT SHARDED AND MUST NOT BE. There is
 * no per-key cap in localStorage worth designing around, splitting would slow
 * it down, and — the real reason — the store's read-whole/write-whole API is
 * unchanged by any of this, so every screen and every existing test goes on
 * working against the same shape. The split lives entirely inside the one
 * backend that has a 1 MiB problem.
 * ------------------------------------------------------------------ */

export const SHARDED_COLLECTIONS = ['sessions', 'guestSessions'];

/** Firestore's hard cap on operations in one `writeBatch`. Not a tuning knob. */
export const BATCH_LIMIT = 500;

/**
 * What has to change in the shard to make it hold `rows`.
 *
 * @param {Map<string,string>} prev  id → JSON of the row as last seen
 * @param {Array} rows               what the collection should now contain
 * @returns {{writes: Array, deletes: string[]}}
 *
 * ⚠️ THE COMPARISON IS ON SERIALISED CONTENT, not identity. The store does
 * read-modify-write and hands back the same row objects it was given, so an
 * identity check would call every row unchanged and persist nothing. JSON is
 * the cheap honest test: a row whose text is identical needs no write, and
 * skipping those is the entire point — saving one session should cost one
 * document write, not five hundred.
 *
 * ⚠️ A ROW WITH NO `id` IS DROPPED RATHER THAN GUESSED AT. Every writer in
 * store.js assigns one before saving; a row arriving without one has no
 * document name it could go in, and inventing one would make the next write
 * duplicate it.
 */
export function shardDiff(prev, rows) {
  const writes = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.id == null) continue;
    const id = String(row.id);
    seen.add(id);
    if (prev.get(id) !== JSON.stringify(row)) writes.push(row);
  }
  const deletes = [];
  for (const id of prev.keys()) if (!seen.has(id)) deletes.push(id);
  return { writes, deletes };
}

/** id → JSON, the shape shardDiff() compares against. */
export function shardSnapshot(rows) {
  const out = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && row.id != null) out.set(String(row.id), JSON.stringify(row));
  }
  return out;
}

/**
 * The rows a read should return, given what is in the shard and what is left
 * in the old whole-collection document.
 *
 * ⚠️ AN EMPTY LEGACY DOCUMENT IS THE MIGRATION FLAG, and it is the flag
 * because it needs no permission the rules do not already grant. `rows: []` is
 * a valid payload under the existing `validPayload()`; a `migratedAt` field
 * would have meant widening the rule that guards every collection in the app
 * in order to record something the emptiness already says.
 *
 * ⚠️ THE SHARD WINS A COLLISION, AND THE COST OF THAT IS NAMED. Non-empty
 * legacy rows after a migration mean a client that predates this code wrote
 * there — it would read the emptied document, see no history, and save what it
 * recorded. Adopting ids the shard has never heard of picks that work up on the
 * next read. Letting legacy win instead would also let a STALE cached copy of
 * an already-migrated session overwrite a newer edit, and silently reverting an
 * edit is worse than the thing this avoids: an edit made on an old client is
 * dropped. Both are bad; only one is invisible.
 */
export function mergeShardAndLegacy(shardRows, legacyRows) {
  const out = Array.isArray(shardRows) ? shardRows.slice() : [];
  const have = new Set(out.map((r) => (r && r.id != null ? String(r.id) : null)));
  for (const row of Array.isArray(legacyRows) ? legacyRows : []) {
    if (!row || row.id == null) continue;
    if (have.has(String(row.id))) continue;
    out.push(row);
  }
  return out;
}

/** Split a list of operations into batches Firestore will accept. */
export function inBatches(items, size = BATCH_LIMIT) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const rowTime = (r) => Date.parse((r && (r.updatedAt || r.createdAt)) || '');

/**
 * R-14: one row per id, for a whole-list document that two devices edited at
 * once (see createListIO()). The newer `updatedAt`/`createdAt` wins; with no
 * usable time the LATER copy wins, because `arrayUnion` appends, so later in
 * the list is the more recent write. Rows without an id pass through as-is.
 * Order is the first appearance of each id.
 */
export function dedupeRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map();
  const out = [];
  for (const r of list) {
    if (!r || r.id == null) { out.push(r); continue; }
    const key = String(r.id);
    if (!byId.has(key)) { byId.set(key, out.length); out.push(r); continue; }
    const at = byId.get(key);
    const a = rowTime(out[at]), b = rowTime(r);
    if (!(Number.isFinite(a) && (!Number.isFinite(b) || a > b))) out[at] = r;
  }
  return out;
}

/**
 * R-14: what one device changed, as server-side array transforms.
 *
 * @param {Array} base  the RAW rows this device last read or wrote
 * @param {Array} rows  what the collection should now contain, as this device sees it
 * @returns {{removes: Array, adds: Array} | null}
 *   `removes`: exact stored copies to `arrayRemove` — rows this device deleted,
 *   the old copy of rows it edited, and stray duplicates of any id it wrote.
 *   `adds`: rows to `arrayUnion` — new rows and the new copy of edited ones.
 *   `null` when a row has no id: nothing to key on, so the caller replaces.
 *
 * ⚠️ A ROW UNCHANGED SINCE THE BASE IS NEVER SENT. That is what stops a device
 * holding a stale copy of a row somebody else deleted from bringing it back.
 */
export function listMergePlan(base, rows, deletes = null) {
  const prev = new Map();   // id → [{ row, json }]
  for (const r of Array.isArray(base) ? base : []) {
    if (!r || r.id == null) return null;
    const key = String(r.id);
    if (!prev.has(key)) prev.set(key, []);
    prev.get(key).push({ row: r, json: JSON.stringify(r) });
  }
  const removes = [];
  const adds = [];
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.id == null) return null;
    const key = String(r.id);
    if (seen.has(key)) { adds.push(r); continue; }   // a duplicate the caller sent: keep both
    seen.add(key);
    const json = JSON.stringify(r);
    const copies = prev.get(key) || [];
    let kept = false;
    for (const copy of copies) {
      // ⚠️ An exact copy is never removed: `arrayRemove` takes out EVERY equal
      // element, so removing a second identical copy would remove the one kept.
      if (copy.json === json) kept = true;
      else removes.push(copy.row);
    }
    if (!kept) adds.push(r);
  }
  // A row missing from `rows` is removed only when it is named in `deletes`
  // (2026-10-17); `null` keeps the old meaning, "rows is the whole list".
  for (const [key, copies] of prev) {
    if (seen.has(key)) continue;
    if (deletes && !deletes.has(key)) continue;
    for (const copy of copies) removes.push(copy.row);
  }
  return { removes, adds };
}

// Merge local rows into cloud rows, keyed by id. The newer `updatedAt` wins;
// when only one side has a timestamp that side wins; otherwise the cloud does,
// because it is the copy other devices already agree on.
export function mergeRows(remoteRows, localRows) {
  const out = new Map();
  for (const r of Array.isArray(remoteRows) ? remoteRows : []) {
    if (r && r.id != null) out.set(r.id, r);
  }
  for (const l of Array.isArray(localRows) ? localRows : []) {
    if (!l || l.id == null) continue;
    const existing = out.get(l.id);
    if (!existing) { out.set(l.id, l); continue; }
    const a = Date.parse(existing.updatedAt || existing.createdAt || '');
    const b = Date.parse(l.updatedAt || l.createdAt || '');
    const aOk = Number.isFinite(a), bOk = Number.isFinite(b);
    if (bOk && (!aOk || b > a)) out.set(l.id, l);
  }
  return [...out.values()];
}
