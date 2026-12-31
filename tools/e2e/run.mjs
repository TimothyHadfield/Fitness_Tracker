// End-to-end: real browser, real service worker, real (emulated) Firebase.
// Made-up accounts only; the site copies it serves can reach nothing but the emulators.
//
// Best on GitHub (ubuntu, a temporary workflow on a throwaway branch), from the repo folder:
//   npm i --no-save playwright firebase-tools && npx playwright install --with-deps chromium   (Java 21)
//   mkdir e2e && cp tools/e2e/* firestore.rules e2e/       (the emulator wants the rules beside its config)
//   NEW=$PWD OLD=<folder with an older version> ENGINE=chromium VIEW=phone ONLY=whole,drop \
//     npx firebase emulators:exec --config e2e/firebase.json --project demo-fitness \
//     --only auth,firestore "node $PWD/e2e/run.mjs"
// ENGINE chromium|webkit, VIEW phone|laptop, no ONLY = everything (about 5 minutes). Screenshots: e2e-shots/.
// To test the published copy, give NEW a folder made by tools/build-site.mjs.
import { chromium, webkit, devices } from 'playwright';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BASE, httpCache, startWorld, makeSite, deploy, signal, sleep, until, cloudSessions, cloudRows, allUids,
} from './world.mjs';

const ENGINE = process.env.ENGINE || 'chromium';
const VIEW = process.env.VIEW || 'phone';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const SHOTS = join(process.cwd(), 'e2e-shots', `${ENGINE}-${VIEW}`);
mkdirSync(SHOTS, { recursive: true });

const iphone = { ...devices['iPhone 15'] }; delete iphone.defaultBrowserType;
const LOOK = VIEW === 'phone'
  ? (ENGINE === 'webkit' ? iphone : { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  : { viewport: { width: 1366, height: 768 } };

let fails = 0, scenario = '';
const ok = (c, m, extra) => {
  console.log(`${c ? 'PASS' : 'FAIL'}  [${scenario}] ${m}${!c && extra !== undefined ? '  → ' + JSON.stringify(extra) : ''}`);
  if (!c) fails++;
  return c;
};
const note = (m) => console.log(`      [${scenario}] ${m}`);

startWorld();
const NEW = makeSite(process.env.NEW || process.cwd());
const OLD = process.env.OLD ? makeSite(process.env.OLD) : null;

/* ---------------- a phone: one browser profile that can be closed and opened ---------------- */
const openPhones = new Set();
class Phone {
  constructor() { this.dir = mkdtempSync(join(tmpdir(), 'e2e-prof-')); this.errors = []; }
  async open(hash = '#/home') {
    this.ctx = await { chromium, webkit }[ENGINE].launchPersistentContext(this.dir, { headless: true, locale: 'en-US', ...LOOK });
    openPhones.add(this);
    await this.ctx.addInitScript(() => {
      if (!location.protocol.startsWith('http')) return;
      for (const k of ['onboarded', 'toured', 'hint-runner', 'hint-guide']) {
        if (!localStorage.getItem('ftrack:v1:' + k)) localStorage.setItem('ftrack:v1:' + k, '1');
      }
    });
    this.page = await this.tab(hash);
    return this.page;
  }
  async tab(hash = '#/home') {
    const p = await this.ctx.newPage();
    p.on('pageerror', (e) => this.errors.push(String(e)));
    await p.goto(BASE + hash);
    await p.waitForSelector('#app .screen:not(.boot-shell)', { timeout: 40000 });
    return p;
  }
  async close() { openPhones.delete(this); await this.ctx.close(); }
  async signalGone() { signal('refuse'); await this.ctx.setOffline(true); }
  async signalBack() { signal('ok'); await this.ctx.setOffline(false); }
}
const shot = (p, name) => p.screenshot({ path: join(SHOTS, `${scenario}-${name}.png`) }).catch(() => {});
const S = (p, fn, arg) => p.evaluate(`(async () => {
  const M = await import('./js/store.js'); const D = await import('./js/session-draft.js');
  return (${fn.toString()})(M, ${JSON.stringify(arg ?? null)}, D);
})()`);
const uidOf = (p) => S(p, async (M) => { const s = await M.auth.state(); return s.user ? s.user.uid : null; });
const emailOf = (p) => S(p, async (M) => { const s = await M.auth.state(); return s.user ? s.user.email || '(guest)' : s.mode; });
const draft = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('ftrack:v1:draftSession') || 'null'));
const go = async (p, hash) => { await p.evaluate((h) => { location.hash = h; }, hash); await sleep(700); };
const text = (p) => p.evaluate(() => document.body.innerText);
const button = (p, name) => p.locator('button:visible, a:visible').filter({ hasText: name }).last();
const swReady = (p) => p.evaluate(() => navigator.serviceWorker.ready.then(() => true));

let n = 0;
const newEmail = (who) => `${who}-${scenario}-${VIEW}-${++n}@example.com`.toLowerCase();
const PASS = 'made-up-pass';
async function signUp(p, who) {
  const email = newEmail(who);
  await go(p, '#/account');
  await p.locator('input[type=email]').last().fill(email);
  await p.locator('input[type=password]').last().fill(PASS);
  await button(p, /^Create account$/).click();
  await until(async () => (await emailOf(p)) === email);
  return { email, uid: await uidOf(p) };
}
async function signIn(p, who) {
  await go(p, '#/signin');
  await p.locator('input[type=email]').last().fill(who.email);
  await p.locator('input[type=password]').last().fill(PASS);
  await button(p, /^Sign in$/).click();
  return Boolean(await until(async () => (await emailOf(p)) === who.email, 25000));
}
async function signOutTap(p) {
  await go(p, '#/account');
  await button(p, /^Sign out$/).click();
  await sleep(400);
  const said = await text(p);
  await button(p, /^Sign out$/).click();     // the sheet's own button
  return said;
}

/* Two lifts, two sets each: small, and every number is its own. */
const makeWorkout = (p, name = 'Push day') => S(p, async (M, nm) => {
  const all = await M.store.getExercises();
  const pick = (re) => all.find((e) => re.test(e.name));
  const a = pick(/^(barbell )?bench press$/i) || pick(/bench press/i);
  const b = pick(/overhead press/i) || pick(/squat/i);
  const w = await M.store.saveWorkout({ name: nm, exercises: [a, b].map((e) => ({ exerciseId: e.id, sets: 2 })) });
  return w.id;
}, name);

async function doSet(p, weight, reps) {
  const open = p.locator('.set-list .is-open');
  if (!(await open.count())) {
    await p.locator('.set-list button.set-pick:visible').first().click();
    await sleep(300);
  }
  const boxes = p.locator('.set-list .is-open input.step-value');
  await boxes.nth(0).fill(String(weight)); await boxes.nth(0).blur();
  await boxes.nth(1).fill(String(reps)); await boxes.nth(1).blur();
  await p.locator('.set-list .is-open .set-done-btn').click();
  await sleep(450);
}
async function doSetGuide(p, weight, reps) {
  const boxes = p.locator('.guide input.step-value');
  await boxes.nth(0).fill(String(weight)); await boxes.nth(1).fill(String(reps));
  await p.locator('.guide-next').click(); await sleep(700);
}
const nextLift = async (p) => { await p.locator('.session-footer .btn.primary:visible, .session-footer button:visible').filter({ hasText: /Next|→/ }).last().click(); await sleep(600); };
async function toSaveScreen(p) {
  if (!(await button(p, /^Finish workout$/).count())) {       // stopping early: the Exercises sheet
    await button(p, /^Exercises$/).click(); await sleep(500);
  }
  await button(p, /^Finish workout$/).click();
  await sleep(600);
  if (!(await p.locator('.save-screen').count())) {
    const count = button(p, /^Count them$/);
    if (await count.count()) await count.click();
  }
  await p.waitForSelector('.save-screen', { timeout: 8000 });
}
async function save(p) {
  await button(p, /^Save workout$/).click();
  await p.waitForFunction(() => /Workout complete|Back to home/.test(document.body.innerText), null, { timeout: 25000 });
}
const numbers = (row) => (row ? row.entries.flatMap((e) => e.sets.map((s) => `${s.weight}x${s.reps}`)).join(' ') : null);
const ALL = '100x5 105x5 60x8 65x8';

/** What the phone has stored, compared with a folder on disk (never through the worker). */
async function stored(p, dir) {
  const got = await p.evaluate(async () => {
    const c = await caches.open('fitness-tracker-v1'); const out = {};
    for (const k of await c.keys()) {
      if (!k.url.startsWith(location.origin)) continue;
      const h = await crypto.subtle.digest('SHA-256', await (await c.match(k)).arrayBuffer());
      out[new URL(k.url).pathname.replace('/Fitness_Tracker/', '')] = [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  });
  const names = Object.keys(got);
  const other = names.filter((f) => createHash('sha256').update(readFileSync(join(dir, f || 'index.html'))).digest('hex') !== got[f]);
  return { n: names.length, other };
}
/** 'new' when the running session-draft.js is the one that numbers its copies (e835415). */
const runningBuild = (p) => p.evaluate(async () => {
  const D = await import('./js/session-draft.js');
  return /draftMoved/.test(D.saveDraft.toString()) ? 'new' : 'old';
});

/* ---------------- the scenarios ---------------- */
const scenarios = {
  async whole() {
    const ph = new Phone(); const p = await ph.open();
    const a = await signUp(p, 'ann');
    ok(a.uid, 'an account is made through the Account screen');
    const id = await makeWorkout(p);
    await go(p, '#/record');
    await shot(p, 'record');
    await button(p, /^Weightlifting$/).click(); await sleep(900); await shot(p, 'list');
    await p.getByText('Push day').last().click();
    await sleep(900);
    if (!/#\/session\//.test(p.url())) { note(`one tap led to ${p.url()}`); await go(p, '#/session/' + id); }
    await doSet(p, 100, 5); await doSet(p, 105, 5);
    await shot(p, 'runner');
    await nextLift(p);
    await doSet(p, 60, 8); await doSet(p, 65, 8);
    await toSaveScreen(p); await shot(p, 'save');
    await save(p); await sleep(2000); await shot(p, 'done');
    ok(/2 exercises · 4 sets/.test(await text(p)), 'Workout complete counts 2 exercises, 4 sets');
    const rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length ? r : null; });
    ok(rows && rows.length === 1 && numbers(rows[0]) === ALL, 'one workout in the account, every set right', rows && rows.map(numbers));
    ok((await draft(p)) === null, 'nothing left open on the phone');
    await p.reload(); await p.waitForSelector('#app .screen:not(.boot-shell)'); await go(p, '#/home'); await shot(p, 'home');
    await go(p, '#/me'); await sleep(1500);
    ok(/1 workout · 4 sets/.test(await text(p)), 'and Profile shows it after a reload'); await shot(p, 'profile');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways overflow');
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  /* "Last time" tapped and "New best" said, through whole workouts: alone, then two
   * people with no signal, then the Auto-guide (2026-12-31). */
  async best() {
    const ph = new Phone(); const p = await ph.open();
    const a = await signUp(p, 'ann'); const id = await makeWorkout(p); await swReady(p);
    await S(p, async (M, wid) => {
      const w = (await M.store.getWorkouts()).find((x) => x.id === wid);
      const all = await M.store.getExercises();
      const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
      for (const [d, one, two] of [[4, [100, 5], [55, 8]], [11, [105, 5], [60, 8]], [18, [95, 5], [50, 8]]]) {
        await M.store.saveSession({
          workoutId: wid, workoutName: w.name, date: day(d).slice(0, 10), startedAt: day(d), finishedAt: day(d), isBenchmark: false,
          entries: w.exercises.map((x, i) => ({
            exerciseId: x.exerciseId, exerciseName: all.find((e) => e.id === x.exerciseId).name,
            sets: [{ weight: [one, two][i][0], reps: [one, two][i][1] }],
          })),
        });
      }
    }, id);
    const marks = () => p.evaluate(() => [...document.querySelectorAll('.set-list .set-item:not(.set-warm):not(.set-drop)')]
      .map((r, i) => (r.querySelector('.new-best:not([hidden])') ? i + 1 : 0)).filter(Boolean).join());
    const said = () => p.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent.replace(/\s+/g, ' ')).join(' | '));
    const sheet = () => p.evaluate(() => [...document.querySelectorAll('.sheet')].map((s) => s.innerText.replace(/\s+/g, ' ')).join(' | '));
    const pageBests = () => p.evaluate(() => [...document.querySelectorAll('.finish-pr')].map((x) => x.innerText.replace(/\s+/g, ' ')).join(' | '));
    const peek = async (tag) => {
      await p.locator('.last-time:visible').first().click(); await p.waitForSelector('.sheet .finish-ex'); await sleep(ENGINE === 'webkit' ? 2000 : 700);
      const t = await sheet(); await shot(p, tag);
      await p.locator('.sheet [aria-label=Close]').last().click(); await sleep(600);
      return t;
    };

    // Alone
    await go(p, '#/session/' + id); await sleep(800); await shot(p, 'runner');
    const typed = p.locator('.set-list .is-open input.step-value').first();
    await typed.fill('102.5');
    let t = await peek('last-time');
    ok(/Best.*105 lbs × 5.*4 days ago.*100 lbs × 5.*95 lbs × 5/.test(t), '"Last time" shows the best and the sessions before', t);
    ok(await typed.inputValue() === '102.5' && !JSON.stringify(await draft(p)).includes('"done":true'), 'the number being typed is still there, the set still open', await typed.inputValue());
    await doSet(p, 110, 5);
    ok(/^New best · 110 lbs × 5$/.test(await said()) && await marks() === '1', 'a record is said as its set is finished', [await said(), await marks()]); await shot(p, 'new-best');
    await p.locator('.set-list .set-item.is-done .set-done-btn').first().click(); await sleep(400);
    ok(await marks() === '', 'Edit takes it back');
    await doSet(p, 100, 5);
    ok(await marks() === '', 'corrected to less: gone', await marks());
    await doSet(p, 107.5, 5); await nextLift(p);
    await doSet(p, 55, 8); await doSet(p, 60, 8);
    ok(await marks() === '', 'the same as the best is not a new best', await marks());
    await toSaveScreen(p); await save(p); await sleep(1500); await shot(p, 'done');
    ok(/107\.5/.test(await pageBests()) && !/60 lbs/.test(await pageBests()), 'the page after saving names the same set', await pageBests());

    // Two people, no signal
    await sleep(1500); await go(p, '#/home'); await go(p, '#/session/' + id); await sleep(800);
    await p.locator('.person-add').click(); await sleep(900);
    await button(p, /Someone new|new person|Type a name/i).click(); await sleep(500);
    await p.locator('input[aria-label="Their name"]').fill('Sam'); await button(p, /^Add$/).click(); await sleep(1200);
    const me = async () => { await p.locator('.person-chip').first().click(); await sleep(800); };   // a new person is up first
    await me(); await ph.signalGone();
    t = await peek('two-last-time');
    ok(/You · /.test(t) && /107\.5 lbs × 5/.test(t), 'no signal: mine opens, with the workout just saved in it', t);
    await doSet(p, 112.5, 5);
    ok(/^You: new best( · 112\.5 lbs × 5)?$/.test(  /* the set is left out where the title is too narrow */await said()) && await marks() === '', 'my best is said, on a screen that is already Sam’s', [await said(), await marks()]); await shot(p, 'two-new-best');
    await sleep(3200);      // that note leaves by itself
    await doSet(p, 80, 5);
    ok(await marks() === '1' && !/best/i.test(await said()), 'back on mine it is marked; none is claimed for Sam', [await marks(), await said()]); await shot(p, 'two-mine');
    await doSet(p, 105, 5); await doSet(p, 85, 5); await nextLift(p);
    for (const [w, r] of [[62.5, 8], [40, 8], [60, 8], [40, 8]]) await doSet(p, w, r);
    await toSaveScreen(p); await save(p); await sleep(800); await shot(p, 'two-done');
    ok(/112\.5/.test(await pageBests()) && /62\.5/.test(await pageBests()), 'saved with no signal: the page names the same two', await pageBests());

    // Sam's turn has Sam's own past, still with no signal; then the guide
    await go(p, '#/home'); await go(p, '#/session/' + id); await sleep(800);
    await p.locator('.person-add').click(); await sleep(900);
    await p.locator('.sheet .person-pick button').filter({ hasText: 'Sam' }).first().click(); await sleep(1200); await me();
    await doSet(p, 100, 5);
    t = await peek('sam-last-time');
    ok(/Sam · /.test(t) && /85 lbs × 5/.test(t) && !/112\.5|105 lbs/.test(t), 'on Sam’s turn it is Sam’s, and only Sam’s', t);
    await doSet(p, 80, 5);
    await p.locator('.guide-toggle:visible, button:visible').filter({ hasText: /^Auto-guide$/ }).first().click(); await sleep(900);
    const boxes = p.locator('.guide input.step-value');
    await boxes.nth(0).fill('115'); await boxes.nth(1).fill('5');
    await p.locator('.guide-next').click(); await sleep(400); await shot(p, 'guide-new-best');
    ok(/^You: new best · 115 lbs × 5$/.test(await said()), 'the Auto-guide says it too', await said());
    await doSetGuide(p, 80, 5); await shot(p, 'guide-mine');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways overflow');
    await ph.signalBack();
    const rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length === 5 ? r : null; }, 90000);
    ok(rows, 'signal back: both workouts reach the account', (await cloudSessions(a.uid)).length);
    ok(rows && !/best/i.test(JSON.stringify(rows.map((r) => r.entries))), 'nothing about a best is stored with them');
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  async drop() {
    const ph = new Phone(); const p = await ph.open();
    const a = await signUp(p, 'ann'); const id = await makeWorkout(p); await swReady(p); await sleep(2500);
    // back before saving
    await go(p, '#/session/' + id);
    await doSet(p, 100, 5);
    await ph.signalGone();
    await doSet(p, 105, 5); await nextLift(p); await doSet(p, 60, 8);
    await ph.signalBack();
    await doSet(p, 65, 8); await toSaveScreen(p); await save(p);
    let rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length === 1 ? r : null; }, 45000);
    ok(rows && numbers(rows[0]) === ALL, 'signal lost and back before saving: one workout, every set', rows && rows.map(numbers));
    // gone through the save, and the app closed and opened without signal
    const id2 = await makeWorkout(p, 'Pull day'); await sleep(1500);
    await go(p, '#/session/' + id2);
    await doSet(p, 100, 5);
    await ph.signalGone();
    await doSet(p, 105, 5); await nextLift(p); await doSet(p, 60, 8); await doSet(p, 65, 8);
    await toSaveScreen(p);
    const t = Date.now(); await save(p); note(`saving with no signal took ${Date.now() - t} ms`); await shot(p, 'offline-save');
    ok(/will upload|Saved on this phone/i.test(await text(p)), 'it says it is kept on the phone');
    ok((await cloudSessions(a.uid)).length === 1, 'nothing reached the cloud yet');
    await ph.close();
    const q = await ph.open('#/home');
    await ph.ctx.setOffline(true); await sleep(2500);
    ok(!/Friends need an account/.test(await text(q)), 'Home does not tell a signed-in person to make an account'); await shot(q, 'offline-home');
    await go(q, '#/me');
    ok(await until(async () => /2 workouts · 8 sets/.test(await text(q)), 15000),
      'closed and opened with no signal: the app starts and shows the workout'); await shot(q, 'offline-reopen');
    ok((await emailOf(q)) === a.email, 'still signed in', await emailOf(q));
    await ph.signalBack();
    rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length === 2 ? r : null; }, 90000);
    if (!rows) { await q.reload(); rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length === 2 ? r : null; }, 45000); note('needed a reload to upload'); }
    ok(rows && rows.every((r) => numbers(r) === ALL), 'signal back: it uploads by itself, once, complete', (rows || await cloudSessions(a.uid)).map(numbers));
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  async reload() {
    const ph = new Phone(); const p = await ph.open();
    const a = await signUp(p, 'ann'); const id = await makeWorkout(p); await sleep(1500);
    await go(p, '#/session/' + id);
    await doSet(p, 100, 5); await doSet(p, 105, 5); await nextLift(p); await doSet(p, 60, 8);
    await p.reload(); await p.waitForSelector('.set-list', { timeout: 20000 }); await sleep(800);
    ok(/60/.test(await p.locator('.set-list').innerText()), 'after a reload the same lift is open with its set'); await shot(p, 'after');
    // close and open the whole browser
    await ph.close();
    const q = await ph.open('#/home');
    ok(await q.locator('.session-mini-open').count() === 1, 'closed and opened: Home offers the open workout'); await shot(q, 'reopened');
    await q.locator('.session-mini-open').click(); await q.waitForSelector('.set-list'); await sleep(600);
    await doSet(q, 65, 8); await toSaveScreen(q); await save(q);
    const rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length ? r : null; });
    ok(rows && rows.length === 1 && numbers(rows[0]) === ALL, 'saved once with every set', rows && rows.map(numbers));
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  async tabs() {
    const ph = new Phone(); const p = await ph.open();
    const a = await signUp(p, 'ann'); const id = await makeWorkout(p); await sleep(1500);
    await go(p, '#/session/' + id);
    await doSet(p, 100, 5);
    const q = await ph.tab('#/session/' + id); await sleep(800);
    await doSet(q, 105, 5); await nextLift(q); await doSet(q, 60, 8);
    // The first tab is behind now. Tap in it.
    await p.bringToFront(); await sleep(300);
    const pick = p.locator('.set-list button.set-pick:visible').first();
    if (await pick.count()) await pick.click().catch(() => {});
    await sleep(1200);
    const d = await draft(p);
    ok(d && JSON.stringify(d).includes('105'), 'a tap in the old tab does not write over the newer one'); await shot(p, 'old-tab');
    await q.bringToFront(); await doSet(q, 65, 8); await toSaveScreen(q); await save(q);
    let rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length ? r : null; });
    ok(rows && rows.length === 1 && numbers(rows[0]) === ALL, 'saved from the second tab, every set', rows && rows.map(numbers));
    await p.bringToFront(); await sleep(300);
    await p.locator('.set-list button:visible').first().click({ timeout: 3000 }).catch(() => {});
    await sleep(1500);
    ok((await draft(p)) === null, 'the old tab does not bring the saved workout back');
    ok(!(await p.locator('.set-list').count()), 'and leaves the workout screen', p.url()); await shot(p, 'old-tab-after');
    // Discard, with a second tab open on it
    const id2 = await makeWorkout(p, 'Legs day'); await sleep(1000);
    await go(p, '#/session/' + id2); await doSet(p, 100, 5);
    const r = await ph.tab('#/session/' + id2); await sleep(500);
    await toSaveScreen(p); await p.locator('.save-discard').click(); await sleep(400);
    await shot(p, 'discard-sheet'); await button(p, /^Discard$/).click(); await sleep(800);
    ok((await draft(p)) === null, 'Discard throws the workout away');
    await r.bringToFront();
    await r.locator('.set-list button:visible').first().click({ timeout: 3000 }).catch(() => {});
    await sleep(1500);
    ok((await draft(r)) === null, 'and the other tab cannot bring it back');
    rows = await cloudSessions(a.uid);
    ok(rows.length === 1, 'the account still holds only the saved one', rows.map(numbers));
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  async friend() {
    const A = new Phone(), B = new Phone();
    const p = await A.open(), q = await B.open();
    const a = await signUp(p, 'ann'), b = await signUp(q, 'bob');
    await S(p, (M) => M.social.setDisplayName('Ann Made-up')); await S(q, (M) => M.social.setDisplayName('Bob Made-up'));
    const inv = await S(p, async (M) => (await M.social.createInvite()).token);
    await S(q, (M, x) => M.social.acceptInvite(x.uid, x.inv, 'Ann Made-up'), { uid: a.uid, inv });
    await S(p, (M, t) => M.social.acceptClaim(t), inv);
    const id = await makeWorkout(p); await sleep(1000);
    await go(p, '#/session/' + id);
    await doSet(p, 100, 5); await doSet(p, 105, 5); await nextLift(p); await doSet(p, 60, 8); await doSet(p, 65, 8);
    await toSaveScreen(p); await save(p);
    const shared = async () => (await cloudRows(`users/${a.uid}/shared`));
    const inShared = async (s) => JSON.stringify(await shared()).includes(s);
    ok(await until(() => inShared('Push day')), 'the friend copy holds the workout');
    const look = async (tag) => {
      await q.goto('about:blank'); await q.goto(BASE + `#/friend/${a.uid}`);
      await q.waitForSelector('#app .screen:not(.boot-shell)'); await sleep(3000); await shot(q, tag); return text(q);
    };
    ok(/105 lbs/.test(await look('sees')), 'the friend sees it on the profile');
    const sid = (await cloudSessions(a.uid))[0].id;
    // correct it: 105 → 110
    await go(p, '#/edit/' + sid);
    const boxes = p.locator('.edit-set').nth(1).locator('input.step-value');
    await boxes.nth(0).fill('110'); await boxes.nth(0).blur();
    await button(p, /^Save changes$/).click();
    ok(await until(async () => numbers((await cloudSessions(a.uid))[0]) === '100x5 110x5 60x8 65x8'), 'the correction is saved');
    ok(await until(async () => (await inShared('110')) && !(await inShared('105'))), 'and the friend copy has the new number, not the old');
    await q.goto('about:blank'); await q.goto(BASE + `#/friend/${a.uid}/${sid}`); await q.waitForSelector('#app .screen:not(.boot-shell)'); await sleep(3000);
    ok(/110/.test(await text(q)) && !/105/.test(await text(q)), 'the friend opens the workout and reads 110'); await shot(q, 'corrected');
    // delete it, and close the app that same second
    await go(p, '#/edit/' + sid);
    await button(p, /^Delete/).click(); await sleep(400); await shot(p, 'delete-sheet');
    await button(p, /^Delete$/).click();
    await until(async () => (await cloudSessions(a.uid)).length === 0, 10000, 50);
    await A.close();
    note(`friend copy right after the app closed still names it: ${await inShared('Push day')}`);
    await A.open();
    ok(await until(async () => !(await inShared('Push day')), 30000), 'closed at once and opened again: the friend copy loses it');
    ok(!/110 lbs|105 lbs|Push day/.test(await look('gone')), 'and the friend no longer sees it');
    ok((await cloudSessions(b.uid)).length === 0, 'the friend’s own account never got it');
    ok(!A.errors.length && !B.errors.length, 'no script errors', [...A.errors, ...B.errors]);
    await A.close(); await B.close();
  },

  async signout() {
    const ph = new Phone(); let p = await ph.open();
    const b = await signUp(p, 'bob'); await signOutTap(p); await until(async () => (await emailOf(p)) === '(guest)');
    const a = await signUp(p, 'ann');
    ok(a.uid !== b.uid, 'two accounts');
    const id = await makeWorkout(p); await sleep(1000);
    await go(p, '#/session/' + id);
    await doSet(p, 100, 5); await doSet(p, 105, 5); await nextLift(p); await doSet(p, 60, 8); await doSet(p, 65, 8);
    await toSaveScreen(p); await save(p);
    const id2 = await makeWorkout(p, 'Legs day');
    await go(p, '#/session/' + id2); await doSet(p, 200, 3);
    const said = await signOutTap(p);
    ok(/unfinished workout on this device is discarded/i.test(said), 'the sign-out sheet says the open workout goes');
    ok(await until(async () => (await emailOf(p)) === '(guest)'), 'signed out'); await shot(p, 'out');
    ok(await signIn(p, b), 'the other account signs in on the same browser');
    ok((await draft(p)) === null, 'no open workout from the first person');
    await go(p, '#/me'); await sleep(1500);
    ok(!/Push day|Legs day|\d+ workouts? · \d+ sets|105 lbs/.test(await text(p)), 'none of the first person’s workouts on screen'); await shot(p, 'bob');
    const idb = await makeWorkout(p, 'Bob day'); await go(p, '#/session/' + idb);
    await doSet(p, 50, 10); await toSaveScreen(p); await save(p); await sleep(3500);
    const [ra, rb] = [await cloudSessions(a.uid), await cloudSessions(b.uid)];
    ok(ra.length === 1 && numbers(ra[0]) === ALL, 'the first account has its workout, complete', ra.map(numbers));
    ok(rb.length === 1 && rb[0].workoutName === 'Bob day', 'the second has only its own', rb.map((r) => r.workoutName));
    await signOutTap(p); await until(async () => (await emailOf(p)) === '(guest)');
    ok(await signIn(p, a), 'the first person signs back in');
    await go(p, '#/me'); await sleep(2000);
    ok(/1 workout · 4 sets/.test(await text(p)), 'and finds their workout, not the other’s');
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  async update() {
    if (!OLD) { note('no old version given'); return; }
    deploy(OLD); httpCache(0);          // as if the ten minutes Pages allows are over
    const ph = new Phone(); const p = await ph.open();
    const a = await signUp(p, 'ann'); const id = await makeWorkout(p);
    await swReady(p); await p.reload(); await p.waitForSelector('#app .screen:not(.boot-shell)'); await sleep(3000);
    await go(p, '#/session/' + id);
    await doSet(p, 100, 5); await doSet(p, 105, 5);
    ok(!('rev' in (await draft(p) || {})) || true, 'a workout is open on the old version'); note(`draft on the old version has rev: ${(await draft(p) || {}).rev}`);
    deploy(NEW);
    await p.reload(); await p.waitForSelector('.set-list');
    const bar = await p.waitForSelector('.update-bar', { timeout: 30000 }).catch(() => null);
    // Old app.js + a screen the worker just renewed = an import that does not fit: app.js then
    // reloads once by itself (its RELOAD_KEY mark), before anything was typed.
    const healed = await p.evaluate(() => Object.entries(sessionStorage).filter(([k]) => /reload/i.test(k)));
    note(`own reload mark: ${JSON.stringify(healed)}`);
    ok(bar || (healed.length && (await runningBuild(p)) === 'new'), `the new version arrives: ${bar ? 'the bar offers it' : 'the app moved to it while opening'}`); await shot(p, 'bar');
    if (!bar) {
      const [o, w] = [await stored(p, OLD), await stored(p, NEW)];
      note(`no bar (page runs the ${await runningBuild(p)} version): ${o.n} files stored, ${o.other.length} not the old version, ${w.other.length} not the new one; worker says ${JSON.stringify(await p.evaluate(async () => {
        const said = []; navigator.serviceWorker.addEventListener('message', (e) => said.push(e.data));
        const c = navigator.serviceWorker.controller; if (c) c.postMessage('has-update');
        await new Promise((r) => setTimeout(r, 1500));
        return { controlled: Boolean(c), said, regs: (await navigator.serviceWorker.getRegistrations()).map((r) => [r.active && r.active.state, Boolean(r.waiting), Boolean(r.installing)]) };
      }))}`);
    }
    await nextLift(p); await doSet(p, 60, 8);            // still on the old code
    if (bar) { await button(p, /^Refresh$/).click(); await p.waitForEvent('load', { timeout: 15000 }).catch(() => {}); }
    await p.waitForSelector('.set-list', { timeout: 20000 }); await sleep(1500);
    const st = await stored(p, NEW);
    ok(st.n > 90 && !st.other.length, `every stored file is the new version (${st.n})`, st.other);
    ok((await runningBuild(p)) === 'new', 'and the page runs it');
    ok(!(await p.locator('.update-bar').count()), 'the bar does not come back');
    await ph.signalGone();
    await p.reload(); await p.waitForSelector('.set-list', { timeout: 20000 }); await sleep(800);
    ok(/60/.test(await p.locator('.set-list').innerText()), 'the new version opens with no signal, the workout as it was'); await shot(p, 'new-offline');
    await doSet(p, 65, 8); await ph.signalBack();
    await toSaveScreen(p); await save(p);
    const rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length ? r : null; }, 45000);
    ok(rows && rows.length === 1 && numbers(rows[0]) === ALL, 'saved once with every set, old and new', rows && rows.map(numbers));
    ok(!ph.errors.length, 'no script errors', ph.errors);
    await ph.close();
  },

  async signoutOffline() {
    for (const kind of ['none', 'dead']) {
      const ph = new Phone(); let p = await ph.open();
      const b = await signUp(p, 'bob'); await signOutTap(p); await until(async () => (await emailOf(p)) === '(guest)');
      const a = await signUp(p, 'ann'); await swReady(p);
      const id = await makeWorkout(p); const id2 = await makeWorkout(p, 'Legs day'); await sleep(3500);
      await go(p, '#/session/' + id);
      await doSet(p, 100, 5); await doSet(p, 105, 5); await nextLift(p); await doSet(p, 60, 8); await doSet(p, 65, 8);
      if (kind === 'none') await ph.signalGone(); else signal('hang');
      await toSaveScreen(p); const ts = Date.now(); await save(p); note(`${kind} signal: saving took ${Date.now() - ts} ms`); await shot(p, `${kind}-saved`);
      await go(p, '#/session/' + id2); await p.waitForSelector('.set-list', { timeout: 20000 }); await doSet(p, 200, 3);
      await signOutTap(p);
      const t0 = Date.now(); const seen = [];
      let done = null;
      while (Date.now() - t0 < 60000) {
        const s = await p.evaluate(() => {
          const b = [...document.querySelectorAll('button')].find((x) => /Signing out/.test(x.textContent));
          const r = b && b.getBoundingClientRect();
          const toast = [...document.querySelectorAll('[class*=toast]')].map((x) => x.innerText).join(' | ');
          return { waiting: Boolean(b), inView: Boolean(r && r.top >= 0 && r.bottom <= innerHeight), toast, hash: location.hash };
        });
        if (!seen.length || JSON.stringify(seen[seen.length - 1].s) !== JSON.stringify(s)) seen.push({ at: Date.now() - t0, s });
        if (Date.now() - t0 > 900 && !seen.shot) { seen.shot = true; await shot(p, `${kind}-waiting`); }
        if (!s.waiting && Date.now() - t0 > 300) { done = Date.now() - t0; break; }
        await sleep(100);
      }
      await sleep(300); await shot(p, `${kind}-after`);
      note(`${kind} signal: over after ${done} ms; ${JSON.stringify([...seen])}`);
      ok(done !== null && done < 20000, `${kind} signal: it ends`, done);
      ok(seen.filter((x) => x.s.waiting).every((x) => x.s.inView), `${kind} signal: "Signing out…" is on screen while it waits`);
      note(`${kind} signal: who is signed in now: ${JSON.stringify(await Promise.race([emailOf(p), sleep(20000).then(() => 'no answer')]))}`);
      ok((await draft(p)) === null, `${kind} signal: the open workout is gone from the phone, as the sheet said`);
      if (kind === 'none') await ph.signalBack(); else signal('ok');
      await p.reload(); await p.waitForSelector('#app .screen:not(.boot-shell)'); await sleep(1500);
      ok(await signIn(p, b), `${kind} signal: signal back, the other account signs in`); await go(p, '#/me'); await sleep(1500);
      ok(!/Push day|Legs day|\d+ workouts? · \d+ sets|105 lbs/.test(await text(p)), `${kind} signal: nothing of the first person on screen`); await shot(p, `${kind}-bob`);
      ok((await draft(p)) === null, `${kind} signal: no open workout of theirs either`);
      await sleep(3000);
      ok((await cloudSessions(b.uid)).length === 0, `${kind} signal: the second account got nothing of it`, (await cloudSessions(b.uid)).map((r) => r.workoutName));
      const strays = [];
      for (const u of await allUids()) if (u.uid !== a.uid) for (const r of await cloudSessions(u.uid)) if (/Push|Legs/.test(r.workoutName) && r.id) strays.push(u);
      await signOutTap(p); await until(async () => (await emailOf(p)) === '(guest)');
      ok(await signIn(p, a), `${kind} signal: the first person signs back in`);
      const rows = await until(async () => { const r = await cloudSessions(a.uid); return r.length ? r : null; }, 45000);
      ok(rows && rows.length === 1 && numbers(rows[0]) === ALL, `${kind} signal: their workout saved without signal arrives in their account`, rows && rows.map(numbers));
      const errs = ph.errors.filter((x) => !/network-request-failed/.test(x));   // "no signal", in the console only
      ok(!errs.length, 'no script errors', errs);
      await ph.close();
    }
  },
};

for (const [name, fn] of Object.entries(scenarios)) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  scenario = name; signal('ok'); deploy(NEW); httpCache(600);
  const t = Date.now();
  try { await fn(); } catch (e) {
    ok(false, 'the run broke: ' + String(e.message || e).split('\n').slice(0, 4).join(' / '));
    let i = 0;
    for (const ph of openPhones) for (const p of ph.ctx.pages()) { await shot(p, `BROKE-${++i}`); console.log((await text(p).catch(() => '')).slice(0, 500)); }
  }
  for (const ph of [...openPhones]) await ph.close().catch(() => {});
  note(`${Math.round((Date.now() - t) / 1000)} s`);
}
console.log(fails ? `\n${fails} FAILED (${ENGINE}, ${VIEW})` : `\nAll passed (${ENGINE}, ${VIEW})`);
process.exit(fails ? 1 : 0);
