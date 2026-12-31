// The made-up world the end-to-end run lives in: a copy of the site with a fake
// Firebase project, the Auth + Firestore emulators, and a "signal" that can be
// good, gone (refused) or dead (accepted, never answered).
import { createServer } from 'node:http';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';

export const PROJECT = 'demo-fitness';
const REAL_FS = 8080, REAL_AUTH = 9099;
export const PORTS = { site: 5173, fs: 8181, auth: 9199 };
export const BASE = `http://127.0.0.1:${PORTS.site}/Fitness_Tracker/`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SHIP = ['index.html', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'apple-touch-icon.png', 'sw.js', 'css', 'js', 'img'];

/** A copy of one version of the site that can only reach the emulators. */
export function makeSite(from) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-site-'));
  for (const f of SHIP) if (existsSync(join(from, f))) cpSync(join(from, f), join(dir, f), { recursive: true });
  writeFileSync(join(dir, 'js', 'firebase-config.js'),
    `export const FIREBASE_CONFIG = { apiKey: 'fake-key', authDomain: 'localhost', projectId: '${PROJECT}', appId: 'demo' };\n`
    + 'export const IS_CONFIGURED = true;\n');
  const f = join(dir, 'js', 'firebase-backend.js');
  const src = readFileSync(f, 'utf8');
  const at = 'const authClient = auth.getAuth(app);';
  if (src.split(at).length !== 2) throw new Error('cannot point the backend at the emulators');
  writeFileSync(f, src.replace(at, `${at}
    fs.connectFirestoreEmulator(db, '127.0.0.1', ${PORTS.fs});
    auth.connectAuthEmulator(authClient, 'http://127.0.0.1:${PORTS.auth}', { disableWarnings: true });`));
  return dir;
}
export const dropSite = (dir) => rmSync(dir, { recursive: true, force: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2',
};

let mode = 'ok';
let root = null;
const parked = new Set();
const live = new Set();
export function deploy(dir) { root = dir; }
let maxAge = 600;
export function httpCache(s) { maxAge = s; }

/** 'ok' | 'refuse' (no signal) | 'hang' (a connection that answers nothing) */
export function signal(next) {
  mode = next;
  if (next === 'hang') { for (const s of live) { s.a.pause(); s.b.pause(); } return; }
  for (const s of live) { s.a.destroy(); s.b.destroy(); }
  live.clear();
  for (const r of parked) r.destroy();
  parked.clear();
}

function proxy(from, to) {
  net.createServer((a) => {
    a.on('error', () => {});
    if (mode === 'refuse') { a.destroy(); return; }
    if (mode === 'hang') { parked.add(a); return; }
    const b = net.connect(to, '127.0.0.1');
    const pair = { a, b };
    live.add(pair);
    const end = () => { a.destroy(); b.destroy(); live.delete(pair); };
    b.on('error', end); a.on('close', end); b.on('close', end);
    a.pipe(b); b.pipe(a);
  }).listen(from, '127.0.0.1');
}

export function startWorld() {
  proxy(PORTS.fs, REAL_FS);
  proxy(PORTS.auth, REAL_AUTH);
  createServer((req, res) => {
    if (mode === 'refuse') { req.socket.destroy(); return; }
    if (mode === 'hang') { parked.add(req.socket); return; }
    let path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/Fitness_Tracker/, '') || '/';
    if (path === '/') path = '/index.html';
    const file = join(root, path);
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    const body = readFileSync(file);
    const etag = `"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
    // GitHub Pages' own headers: ten minutes of HTTP cache, then an ETag check.
    const headers = { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', ETag: etag, 'Cache-Control': `max-age=${maxAge}` };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
    res.writeHead(200, headers);
    res.end(body);
  }).listen(PORTS.site, '127.0.0.1');
}

/* ---- the truth: what the database really holds, read past the app ---- */
const plain = (v) => {
  if (!v) return null;
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, plain(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(plain);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('nullValue' in v) return null;
  return Object.values(v)[0];
};
const FS = `http://127.0.0.1:${REAL_FS}/v1/projects/${PROJECT}/databases/(default)/documents`;
const owner = { headers: { Authorization: 'Bearer owner' } };
export async function cloudDoc(path) {
  const r = await fetch(`${FS}/${path}`, owner);
  if (r.status === 404) return null;
  return plain({ mapValue: { fields: (await r.json()).fields } });
}
export async function cloudRows(path) {
  const r = await (await fetch(`${FS}/${path}?pageSize=300`, owner)).json();
  return (r.documents || []).map((d) => ({ _id: d.name.split('/').pop(), ...plain({ mapValue: { fields: d.fields } }) }));
}
export async function cloudSessions(uid) {
  return (await cloudRows(`users/${uid}/sessions`)).map((d) => d.row || d);
}
export async function allUids() {
  const r = await (await fetch(`http://127.0.0.1:${REAL_AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`,
    { method: 'POST', headers: { ...owner.headers, 'Content-Type': 'application/json' }, body: '{}' })).json();
  return (r.userInfo || []).map((u) => ({ uid: u.localId, email: u.email || null }));
}
export async function until(fn, ms = 20000, step = 250) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (_) { /* not yet */ }
    await sleep(step);
  }
  return null;
}
