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
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
