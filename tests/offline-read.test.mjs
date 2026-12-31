// No signal: a list the server has said does not exist reads as empty, and one
// this phone never asked about still throws — 2026-12-31.
//
//   node tests/offline-read.test.mjs
//
// Found in a real browser: with no signal, Firestore's getDoc() refuses a
// document that does not exist ("client is offline"), and every account made
// since 2026-08-28 is missing the old whole-list `sessions`. Save workout said
// "Not saved. No connection" and an open workout would not open. The double
// below answers as SDK 10.12.2 does; tests/sync-merge.test.mjs checks the same
// against the real SDK and the emulator.
//
// FT_JS=<folder>/ runs the same checks against another copy of js/.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const BASE = process.env.FT_JS ? pathToFileURL(process.env.FT_JS).href : new URL('../js/', import.meta.url).href;
const fb = await import(BASE + 'firebase-backend.js');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fails++; };

const offline = () => Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' });
/** `known`: path → rows, null for "the server said there is none"; absent = never asked. */
function phone(known, refusal = offline) {
  const wrote = [];
  const snap = (rows) => ({ exists: () => rows !== null, data: () => (rows === null ? undefined : { rows }) });
  const fs = {
    doc: (_db, ...p) => p.join('/'),
    getDoc: async (ref) => { if (known[ref]) return snap(known[ref]); throw refusal(); },
    getDocFromCache: async (ref) => { if (ref in known) return snap(known[ref]); throw offline(); },
    writeBatch: () => ({ set: (ref, data) => wrote.push({ ref, data }), commit: async () => {} }),
    arrayUnion: (...rows) => ({ add: rows }), arrayRemove: (...rows) => ({ remove: rows }),
    serverTimestamp: () => 'now', setDoc: async (ref, data) => { wrote.push({ ref, data }); },
  };
  return { c: { fs, db: {} }, wrote };
}
const at = (name) => `users/ann/collections/${name}`;
const attempt = async (p) => { try { return { rows: await p }; } catch (err) { return { err }; } };

{
  const { c, wrote } = phone({ [at('benchmarks')]: null });
  const io = fb.createListIO(c, 'ann');
  const r = await attempt(io.read('benchmarks'));
  ok(r.rows && r.rows.length === 0, `a list the server said is not there reads as empty (${r.err ? r.err.message : 'ok'})`);
  if (r.rows) await io.write('benchmarks', [{ id: 'b1' }], { deletes: [] });
  ok(wrote.length === 1 && JSON.stringify(wrote[0].data.rows) === '{"add":[{"id":"b1"}]}',
    'and a row saved then is ADDED to whatever the server holds, never written over it');
}
{
  const { c } = phone({ [at('workouts')]: [{ id: 'w1' }] });
  const r = await attempt(fb.createListIO(c, 'ann').read('workouts'));
  ok(r.rows && r.rows.length === 1, 'a list this phone holds reads as before');
}
{
  const { c } = phone({});
  const r = await attempt(fb.createListIO(c, 'ann').read('settings'));
  ok(r.err && r.err.code === 'unavailable', '🛑 a list this phone NEVER asked about still throws: unread is not empty');
}
{
  const { c } = phone({ [at('goals')]: null }, () => Object.assign(new Error('no'), { code: 'permission-denied' }));
  const r = await attempt(fb.createListIO(c, 'ann').read('goals'));
  ok(r.err && r.err.code === 'permission-denied', 'any other refusal is passed on');
}
{
  // Sessions go through FirebaseBackend.read, which needs the live SDK: its source.
  const src = readFileSync(new URL(BASE + 'firebase-backend.js'), 'utf8');
  const body = src.slice(src.indexOf('  async read(collection) {\n    const c = await init();'), src.indexOf('  async write(collection, rows, opts) {\n    const c = await init();'));
  ok(body.length > 50 && /readDoc\(c, docRef\(c, collection\)\)/.test(body) && !/fs\.getDoc\(/.test(body),
    'the old whole-list sessions document is read the same way (source)');
}
/* ---------- a connection that answers nothing (bars on screen, nothing gets through) ---------- */
const within = (p, ms = 1500) => Promise.race([attempt(p), new Promise((r) => setTimeout(() => r({ stuck: true }), ms))]);
if (fb.setReadWait) fb.setReadWait(60);
{
  const { c, wrote } = phone({ [at('benchmarks')]: null, [at('workouts')]: [{ id: 'w1' }] });
  c.fs.getDoc = () => new Promise(() => {});
  const io = fb.createListIO(c, 'ann');
  const r = await within(io.read('workouts')), e = await within(io.read('benchmarks'));
  ok(r.rows && r.rows.length === 1 && e.rows && e.rows.length === 0,
    `a server that does not answer: lists come from the phone (${r.stuck || e.stuck ? 'still waiting' : 'ok'})`);
  if (r.rows) await io.write('workouts', [{ id: 'w1' }, { id: 'w2' }], { deletes: [] });
  ok(wrote.length === 1 && JSON.stringify(wrote[0].data.rows) === '{"add":[{"id":"w2"}]}', 'and a save sends only its own row');
  const never = await within(io.read('goals'), 700);
  ok(never.stuck, '🛑 a list never read here keeps waiting: it is not shown as empty');
}
{
  if (fb.setReadWait) fb.setReadWait(60);
  const { c } = phone({});
  c.fs.getDocFromCache = async () => ({ exists: () => true, data: () => ({ rows: [{ id: 'old' }] }) });
  c.fs.getDoc = () => new Promise((r) => setTimeout(() => r({ exists: () => true, data: () => ({ rows: [{ id: 'new' }] }) }), 20));
  const r = await within(fb.createListIO(c, 'ann').read('workouts'));
  ok(r.rows && r.rows[0].id === 'new', 'a slow answer inside the wait is still the one used');
}
/** One account's sessions on a stand-in server that can stop answering. */
function sessionsPhone(rows) {
  const net = { up: true, held: [] };
  const answer = (v) => (net.up ? Promise.resolve(v()) : new Promise((r) => net.held.push(() => r(v()))));
  const docs = new Map(rows.map((r, i) => [r.id, { row: r, updatedAt: { seconds: 100 + i, nanoseconds: 0 } }]));
  const box = new Map();
  const cache = fb.localShardCache({ getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: (k) => box.delete(k) });
  const list = (after) => { const out = [...docs].filter(([, d]) => !after || d.updatedAt.seconds > after); return { forEach: (f) => out.forEach(([id, d]) => f({ id, data: () => d })) }; };
  const fs = {
    collection: () => 'sessions', doc: (_c, id) => id, Timestamp: class { constructor(s) { this.seconds = s; } },
    query: (_c, w) => w, where: (_f, _o, ts) => ({ after: ts.seconds }), serverTimestamp: () => ({ seconds: 500, nanoseconds: 0 }),
    getDocs: (q) => answer(() => list(q && q.after)), getCountFromServer: () => answer(() => ({ data: () => ({ count: docs.size }) })),
    writeBatch: () => { const ops = []; return { set: (id, d) => ops.push([id, d]), delete: (id) => ops.push([id]), commit: async () => ops.forEach(([id, d]) => (d ? docs.set(id, d) : docs.delete(id))) }; },
  };
  return { io: fb.createShardIO({ fs, db: {} }, 'ann', cache), net, cache, docs };
}
for (const [who, before] of [['with a history', [{ id: 's1' }, { id: 's2' }]], ['with no workouts yet', []]]) {
  if (fb.setReadWait) fb.setReadWait(60);
  const { io, net, docs, cache } = sessionsPhone(before);
  await io.read('sessions', []);
  net.up = false;
  const r = await within(io.read('sessions', []));
  ok(r.rows && r.rows.length === before.length, `an account ${who}: workouts read from the phone when nothing answers (${r.stuck ? 'still waiting' : 'ok'})`);
  if (r.rows) await io.write('sessions', [...r.rows, { id: 's9' }], { deletes: [] });
  const again = await within(io.read('sessions', []));
  ok(docs.has('s9') && again.rows && again.rows.some((x) => x.id === 's9'), 'a workout saved then is there on the next read');
  // The first question is answered at last, from before the save.
  const kept = cache.get('ann', 'sessions');
  docs.delete('s9'); net.up = true; net.held.splice(0).forEach((f) => f()); await new Promise((r2) => setTimeout(r2, 30));
  ok(again.rows && JSON.stringify(cache.get('ann', 'sessions')) === JSON.stringify(kept), 'and an answer from before it, arriving late, does not take it out again');
}
{
  if (fb.setReadWait) fb.setReadWait(60);
  const { io, net } = sessionsPhone([{ id: 's1' }]);
  net.up = false;
  const r = await within(io.read('sessions', []), 700);
  ok(r.stuck, '🛑 workouts never read on this phone keep waiting: no empty history');
}
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
