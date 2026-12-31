// A cloud in memory for tests that need the whole store on it: several accounts,
// a delay per call, a switch for "no connection", and sign-in / sign-out.
// Not a test itself.   import { cloud, open, sleep, workout } from './fake-cloud.mjs'
//
// It stands in for js/firebase-backend.js by answering the store's own
// import('./firebase-backend.js'), so nothing here can reach Firestore. The
// pure helpers (mergeRows and the rest) are the app's real ones.
//
// FT_JS=<folder>/ runs the same test against another copy of js/, which is how
// a fix is seen failing on the code before it.
import { registerHooks } from 'node:module';

export const NS = 'ftrack:v1:';
export const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  key: (i) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
};
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `guests` are the ids that are guest accounts; everyone else has a real one. */
export const cloud = globalThis.__cloud = {
  uid: null, guests: new Set(['guest']), data: {}, shared: {}, graph: {},
  delay: 0, down: false, publishes: 0, refuseWrites: false, listeners: new Set(),
  box(u) { return (this.data[u] ||= {}); },
  ids(u, c = 'sessions') { return (this.box(u)[c] || []).map((r) => r.id).sort().join(); },
  become(u) { this.uid = u; for (const f of [...this.listeners]) f(); },
};

const FAKE = 'fake-cloud:backend';
const SOURCE = `
export * from 'fake-cloud:real';
const T = globalThis.__cloud;
const clone = (x) => (x === undefined ? undefined : structuredClone(x));
const wait = () => new Promise((r) => setTimeout(r, T.delay));
const who = () => { if (!T.uid) throw new Error('Not signed in.'); return T.uid; };
export const FirebaseBackend = {
  async ready() { if (T.down) throw new Error('no connection'); return this.currentUser(); },
  currentUser() { return T.uid ? { uid: T.uid, email: T.guests.has(T.uid) ? null : T.uid + '@x.y', isAnonymous: T.guests.has(T.uid) } : null; },
  currentUid() { return T.uid; },
  queuedWrites() { return 0; },
  async read(c) { const u = who(); await wait(); return clone(T.box(u)[c] || []); },
  // Like the real one: the account is picked when the write starts, rows are
  // merged by id, and only the ids it is told to delete go.
  async write(c, rows, o = {}) {
    if (T.refuseWrites) throw new Error('write refused');
    const u = who();
    if (c === 'settings') T.box(u)[c] = clone(rows);
    else {
      const m = new Map((T.box(u)[c] || []).map((r) => [r.id, r]));
      for (const r of rows) m.set(r.id, clone(r));
      for (const d of (o && o.deletes) || []) m.delete(d);
      T.box(u)[c] = [...m.values()];
    }
    await wait(); return true;
  },
  async writeBackup() { return true; },
  async deletePhoto() { return true; },
  async readPhoto() { return null; },
  // No signal: a friends list that does not exist is refused, unless only to show.
  async readGraph(o) { const u = who(); await wait(); if (T.noSignal && !T.graph[u] && !(o && o.toShow)) throw Object.assign(new Error('client is offline'), { code: 'unavailable' }); return clone(T.graph[u] || null); },
  async writeGraph(g) { T.graph[who()] = clone(g); return true; },
  async publishShared(a, d) { const u = who(); T.publishes++; (T.shared[u] ||= {})[a] = clone(d); await wait(); return true; },
  async unpublishShared(a) { const u = who(); if (T.shared[u]) delete T.shared[u][a]; return true; },
  async readShared(u, a) { await wait(); return clone((T.shared[u] || {})[a] || null); },
  async listDisconnects() { return []; }, async listRequests() { return []; },
  async listInvites() { return []; }, async listHandoffs() { return []; },
  async writeDirectory() { return true; }, async removeDirectory() { return true; },
  async signInEmail(u) { await wait(); T.become(u); return this.currentUser(); },
  // A guest who signs up keeps the same id, as linkWithCredential does.
  async signUpEmail(u) { await wait(); if (T.uid && T.guests.has(T.uid)) { T.guests.delete(T.uid); T.become(T.uid); } else T.become(u); return this.currentUser(); },
  async signOut() { await wait(); T.become(null); const g = 'guest' + (++n); T.guests.add(g); T.become(g); return this.currentUser(); },
  onUserChange(f) { T.listeners.add(f); return () => T.listeners.delete(f); },
};
let n = 0;
`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'fake-cloud:real') return { url: globalThis.__realBackend, shortCircuit: true };
    if (spec === './firebase-backend.js' && ctx.parentURL && /\/js\/[^/]+\.js/.test(ctx.parentURL)) {
      globalThis.__realBackend = new URL('./firebase-backend.js', ctx.parentURL).href;
      return { url: FAKE, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === FAKE) return { format: 'module', source: SOURCE, shortCircuit: true };
    return next(url, ctx);
  },
});

const base = process.env.FT_JS ? new URL(process.env.FT_JS.replace(/\/?$/, '/'), 'file:///') : new URL('../js/', import.meta.url);

/** The app's store, on the cloud above. Quiet: the "no connection" log is expected. */
export async function open() {
  console.error = () => {}; console.warn = () => {}; console.info = () => {};
  mem.set(NS + 'lastCloudRollBackup', String(Date.now()));   // no weekly copy during a test
  mem.set(NS + 'adoptedIntoCloud', 'test');
  return import(new URL('store.js', base).href);
}
export const load = (name) => import(new URL(name, base).href);

/** Close the app and open it again: nothing in memory survives, storage does. */
export async function relaunch(S, { down = false } = {}) {
  cloud.down = down;
  S.clearReadCache();
  return S.auth.retry();
}

/** A finished workout of a real size: 5 lifts, 3 sets each. */
export const workout = (id, date, weight = 135, extra = {}) => ({
  id, date, workoutId: 'w-push', workoutName: 'Push', createdAt: date + 'T17:00:00.000Z',
  entries: ['barbell-bench-press', 'overhead-press', 'dumbbell-incline-press', 'cable-triceps-pushdown', 'dumbbell-lateral-raise']
    .map((x, i) => ({ exerciseId: x, exerciseName: x, sets: [5, 5, 5].map((reps) => ({ weight: weight - i * 20, reps })) })),
  ...extra,
});

let failed = 0; let passed = 0;
export const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (c) passed++; else failed++; };
export const done = () => { console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
