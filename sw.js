// Service worker — the thing that makes D6 true.
//
// "Offline-first logging is non-negotiable. Gyms are basements." Without this
// file that was a claim, not a feature: store.js falls back to localStorage
// when the cloud is unreachable, but with no signal the app never BOOTS, so
// that fallback never gets a chance to run. A basement got a blank page.
//
// STRATEGY — deliberately not plain cache-first.
//
//   navigations      network first, cached shell as the fallback
//   same-origin GET  stale-while-revalidate
//   everything else  untouched
//
// Cache-first plus a hand-maintained VERSION is the obvious build, and it has
// a nasty failure mode with no build step: edit app.css, forget to bump the
// version, and every existing install is frozen on the old file forever with
// no way to tell. Stale-while-revalidate cannot do that — the worst case is
// one load of stale assets, and it self-heals on the next.
//
// CROSS-ORIGIN REQUESTS ARE NOT TOUCHED. Firestore streams over long-polling
// and websockets to googleapis.com. Intercepting it would be a way to break
// sync for no benefit; when it fails offline, store.js already falls back to
// this device (D13).
//
// 🆕 ONE EXCEPTION, 2026-09-27 (R-1): the three Firebase SDK files, by their
// exact versioned URLs. Without them a cold start with no signal could not
// even load the SDK, so a signed-in person saw an empty app and their sets
// went to this device only. The URL carries the version (10.12.2) and gstatic
// serves it `max-age=31536000` with CORS `*`, so the file behind it never
// changes: cache-first can never serve a stale one. Precached at install.

const VERSION = 'v1';
const CACHE = `fitness-tracker-${VERSION}`;

// 🆕 THE 3D FIGURES (2026-12-29) have a cache of their own. ⚠️ NEVER in SHELL:
// that is tens of MB, and a figure is fetched only when its name is tapped.
// Each address carries the file's hash (?v=, js/exercise-3d-data.js), so
// cache-first can never serve a stale one, and a figure seen once works with no
// signal. ⚠️ The name does not start with `fitness-tracker-`, so activate's
// clean-up leaves it alone.
const CACHE_3D = 'exercise-3d-v1';
// The oldest lifts go first past this many (about 60 MB). The player, the
// bodies and the skins are in every figure, so they are never let go.
const MAX_3D = 200;
const KEEP_3D = /\/exercise-3d\/(player\.js|rigs\/|skins\/)/;

async function figureFile(e, url) {
  const key = `${url.origin}${url.pathname}?v=${url.searchParams.get('v')}`;
  const cache = await caches.open(CACHE_3D).catch(() => null);
  const hit = cache && await cache.match(key).catch(() => null);
  if (hit) return hit;
  const res = await fetch(e.request);
  if (cache && res && res.ok && res.type === 'basic') {
    const copy = res.clone();
    // The figure never waits for this, and a full phone is not an error.
    e.waitUntil((async () => {
      await cache.put(key, copy);
      const keys = (await cache.keys()).map((r) => r.url);
      const same = keys.filter((k) => k !== key && k.split('?')[0] === url.origin + url.pathname);
      const lifts = keys.filter((k) => !KEEP_3D.test(k) && !same.includes(k));
      const old = lifts.slice(0, Math.max(0, lifts.length - MAX_3D));
      await Promise.all([...same, ...old].map((k) => cache.delete(k)));
    })().catch(() => {}));
  }
  return res;
}
// How long a page load waits for the network before the cached app is served
// instead (see the navigation branch of the fetch handler).
const NAV_WAIT_MS = 2000;

// Everything the app needs to boot with no network. Kept in agreement with the
// repo by a test — see "the precache list covers every shipped asset" in
// tests/data-layer.test.mjs, which fails if a file is added and not listed.
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
  './css/app.css',
  // The display face (overhaul design V-9), self-hosted so a basement still
  // gets it: Barlow Semi Condensed, SIL OFL 1.1 (docs/licenses/barlow-OFL.txt).
  './css/fonts/barlow-semi-condensed-600.woff2',
  './css/fonts/barlow-semi-condensed-700.woff2',
  './img/ink-front.webp',
  './img/ink-back.webp',
  './img/ink-front-female.webp',
  './img/ink-back-female.webp',
  // A figure from an openly licensed paper, shown inside a "?" popover. Cached
  // with the shell because a popover that explains a number is no use offline
  // with its evidence missing.
  './img/figures/fphys-09-00744-g002.jpg',
  './js/app.js',
  './js/body-art.js',
  './js/body-art-female.js',
  './js/body-map.js',
  './js/e1rm.js',
  './js/exercises.js',
  './js/image-crop.js',
  './js/import-file.js',
  './js/lift-import.js',
  './js/research-data.js',
  './js/research-topics.js',
  './js/exercise-families.js',
  './js/exercise-images.js',
  './js/exercise-moves.js',
  './js/exercise-3d.js',
  './js/exercise-3d-data.js',
  './js/views-import.js',
  './js/firebase-backend.js',
  './js/firebase-config.js',
  './js/store.js',
  './js/strength-standards.js',
  './js/strength-estimate.js',
  './js/muscle-evidence.js',
  './js/machine-mechanics.js',
  './js/exercise-evidence.js',
  './js/template-lint.js',
  './js/ratio-sigma.js',
  './js/exercise-standards.js',
  './js/rep-sigma.js',
  './js/set-e1rm.js',
  './js/rep-decrement.js',
  './js/model-version.js',
  './js/preset-systems.js',
  './js/preset-updates.js',
  './js/next-workout.js',
  './js/set-types.js',
  './js/plates.js',
  './js/schedule.js',
  './js/set-targets.js',
  './js/set-reps.js',
  './js/session-stats.js',
  './js/workout-card.js',
  './js/photo.js',
  './js/public-figures.js',
  './js/session-draft.js',
  './js/guide-steps.js',
  './js/guide-mode.js',
  './js/bar-view.js',
  './js/warmup.js',
  './js/live-session.js',
  './js/lookback.js',
  './js/strength-observations.js',
  './js/shared-map.js',
  './js/exercise-estimate.js',
  './js/feedback.js',
  './js/compare.js',
  './js/share-image.js',
  './js/routine-from-session.js',
  './js/personal-bests.js',
  './js/profile-records.js',
  './js/profile-ranking.js',
  './js/profile-shape.js',
  './js/optimal.js',
  './js/qr.js',
  './js/social.js',
  './js/goals.js',
  './js/progression.js',
  './js/demo.js',
  './js/onboarding.js',
  './js/program-builder.js',
  './js/tour.js',
  './js/motion.js',
  './js/spring.js',
  './js/gestures.js',
  './js/volume-map.js',
  './js/year-grid.js',
  './js/views-social.js',
  './js/views-goals.js',
  './js/units.js',
  './js/ui.js',
  './js/views-account.js',
  './js/views-data.js',
  './js/views-edit-session.js',
  './js/views-me.js',
  './js/views-muscles.js',
  './js/views-profile.js',
  './js/views-session.js',
  './js/views-workouts.js',
  './js/wake-lock.js',
  './js/first-save.js',
  /* ⚠️ EXERCISE PICTURES GO BELOW, AND THEY ARE GENERATED — run
   * `node tools/build-exercise-images.mjs` after dropping files into
   * img/exercises/. Never hand-edit between the markers.
   *
   * They are precached for the same reason everything else here is: D6 says
   * the app works with no network, and a picture fetched on demand is a
   * picture that is missing in a gym basement. Empty until Tim buys the art. */
  // BEGIN EXERCISE IMAGES
  // END EXERCISE IMAGES
];

// The Firebase SDK, exactly as js/firebase-backend.js imports it (its `SDK`
// constant). Versioned URLs: a new SDK version is a new URL, so bump both.
const FIREBASE_SDK = [
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Individually, not addAll: addAll is atomic, so one 404 throws away the
    // whole precache and the install fails silently for every other file.
    //
    // ⚠️ 'no-cache', NOT 'reload' (R-9, 2026-09-27). 'reload' skipped the HTTP
    // cache, so a first visit downloaded all ~96 files twice (~1.4 MB gzip
    // again on cellular). 'no-cache' is a conditional GET: GitHub Pages answers
    // 304 from its ETag, so the file is never stale and never fetched twice.
    await Promise.all(SHELL.map(async (url) => {
      try {
        await cache.add(new Request(url, { cache: 'no-cache' }));
      } catch (err) {
        console.warn('[sw] could not precache', url, err);
      }
    }));
    // The SDK is immutable at its URL, so the HTTP cache may answer outright.
    await Promise.all(FIREBASE_SDK.map(async (url) => {
      try {
        if (await cache.match(url)) return;
        const res = await fetch(new Request(url, { mode: 'cors', credentials: 'omit' }));
        if (res && res.ok) await cache.put(url, res);
      } catch (err) {
        console.warn('[sw] could not precache', url, err);
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((n) => n.startsWith('fitness-tracker-') && n !== CACHE)
      .map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  // Escape hatch. If a future version of this file ever ships broken, the page
  // can tell it to stand down rather than the install being stuck forever.
  if (e.data === 'unregister') {
    self.registration.unregister().then(() => Promise.all([caches.delete(CACHE), caches.delete(CACHE_3D)]));
  }
  // The page asking on boot, because the update may have been spotted before
  // it was listening. See the note on `sawUpdate`.
  if (e.data === 'has-update' && sawUpdate && e.source) {
    e.source.postMessage('assets-updated');
  }

  // ⚠️ THE INSTALLED APP NEVER ASKED, AND THAT IS HOW A DEPLOY GOES UNSEEN.
  // Everything above only runs off the `fetch` handler, so an update is spotted
  // only while the page is actually requesting assets — that is, on a real page
  // load. An installed home-screen app is RESUMED rather than reloaded: iOS
  // brings the existing document back, nothing is fetched, and the worker has
  // no reason to look. So the app could sit on a build from weeks ago, with the
  // update machinery working perfectly and never once consulted.
  //
  // Reported by Tim on 2026-08-22 as "I can't see where the setting is" for a
  // feature that had been live for hours. The live site was serving it; his
  // phone had simply never asked.
  if (e.data === 'check-assets') e.waitUntil(revalidateShell());

  // The update bar's Refresh asks this first, and reloads on the answer (or
  // after a few seconds regardless — see reloadWhenReady in js/app.js). By the
  // time 'reload-ready' goes back, every shell file in the cache is the new
  // build, so the reload cannot mix new and old modules.
  if (e.data === 'prepare-reload') {
    const reply = () => { if (e.source) e.source.postMessage('reload-ready'); };
    e.waitUntil(refreshShell().then(reply, reply));
  }
});

// How long to leave it between checks. A resume is a common event and the shell
// is ~30 small files; on an unchanged deploy every one answers 304, but that is
// still thirty conditional requests and this app is used in basements on bad
// signal. Five minutes makes it invisible in normal use while still catching a
// deploy well before the next one.
const RECHECK_MS = 5 * 60 * 1000;
let lastCheck = 0;

/**
 * Ask the network whether the shell has moved, without a page load.
 *
 * ⚠️ It reuses `isDifferent` and `announceUpdate` rather than reimplementing
 * the comparison — the point of this function is WHEN the question is asked,
 * not what counts as an answer. A second definition of "has this changed" is
 * exactly how two code paths start disagreeing about whether a deploy happened.
 *
 * ⚠️ Failure is silent on purpose. This runs on resume, which is very often the
 * moment somebody has walked into a gym with no signal, and a failed update
 * check is not an error — it is simply the absence of news (D6).
 */
async function revalidateShell() {
  const now = Date.now();
  if (sawUpdate || now - lastCheck < RECHECK_MS) return;
  lastCheck = now;
  await fetchShell();
}

/**
 * One pass over every cached shell file: a conditional GET each (304 when
 * unchanged), the new copy stored when it moved. Concurrent callers share the
 * pass in flight rather than starting a second one.
 */
let shellInFlight = null;
function fetchShell() {
  if (shellInFlight) return shellInFlight;
  shellInFlight = (async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (url) => {
      try {
        const hit = await cache.match(url);
        if (!hit) return;
        const res = await fetch(new Request(url, { cache: 'no-cache' }));
        if (!res || !res.ok || res.type !== 'basic') return;
        if (await isDifferent(hit, res)) await announceUpdate();
        await cache.put(url, res.clone());
      } catch (_) { /* offline, and that is not an error here */ }
    }));
  })().finally(() => { shellInFlight = null; });
  return shellInFlight;
}

/**
 * ⚠️ AFTER A DEPLOY, BRING THE WHOLE SHELL UP TO DATE — not only the files this
 * page happened to request (lead batch 2026-10-17). Stale-while-revalidate
 * refreshes a file only when it is fetched, and the screens are lazy modules:
 * a screen not opened before Refresh stayed OLD in the cache, so the reload ran
 * the new app.js beside an old views-*.js — a mixed build, which can break a
 * screen outright when an import changed. One full pass per page load; a
 * navigation clears it (see the fetch handler).
 */
let shellPass = null;
function refreshShell() {
  if (!shellPass) shellPass = fetchShell();
  return shellPass;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // The versioned SDK: cache-first, see FIREBASE_SDK. Nothing else cross-origin.
  if (FIREBASE_SDK.includes(url.href)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(url.href);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok) cache.put(url.href, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }
  if (url.origin !== self.location.origin) return;   // Firestore, googleapis

  if (url.pathname.includes('/exercise-3d/') && url.searchParams.has('v')) {
    e.respondWith(figureFile(e, url));
    return;
  }

  // The app is a hash router, so every navigation is the same document. Prefer
  // the network so a deploy lands promptly, and fall back to the shell — that
  // fallback is the whole point of the file.
  if (req.mode === 'navigate') {
    // ⚠️ A new page load starts with no news. The flag answers ONE question —
    // "was THIS load served something older than the server has?" — and the
    // page now asks it on every boot. Left set for the worker's lifetime, the
    // load after tapping Refresh (already on the new files) would be told
    // again and the bar would come straight back. Anything this load still
    // finds different sets it again below.
    sawUpdate = false;
    shellPass = null;
    // ⚠️ Only the APP's page may become the offline shell (sweep 2026-10-16).
    // Opening docs/running-costs.html, or a 404, used to be stored as
    // index.html, so the next offline launch showed that page.
    const scope = new URL((self.registration && self.registration.scope)
      || new URL('./', self.location).href);
    const path = new URL(req.url).pathname;
    const isApp = path === scope.pathname || path === scope.pathname + 'index.html';
    let servedCached = false;
    const network = (async () => {
      const fresh = await fetch(req);
      if (fresh.ok && isApp) {
        const cache = await caches.open(CACHE);
        const old = await cache.match('./index.html').catch(() => null);
        // Served the cached shell because the network was slow (below)? Then
        // a changed page is a deploy this load did not get: say so, as for
        // any other shell file.
        if (servedCached && old && await isDifferent(old, fresh)) announceUpdate();
        await cache.put('./index.html', fresh.clone()).catch(() => {});
      }
      return fresh;
    })();
    const cachedShell = async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match('./index.html')) || (await cache.match('./')) || null;
    };
    /* 🆕 2026-10-17 (motion audit): A SLOW NETWORK NO LONGER MEANS A BLANK
     * SCREEN. Network-first had no time limit: with the server answering in
     * 8 s, the app stayed white for 8.5 s (measured), on the gym signal this
     * file exists for. Now the network gets NAV_WAIT_MS; if it has not
     * answered, the cached shell is served and the network carries on in the
     * background — it still refreshes the cached page, and a changed page
     * raises the "new version" bar, so a deploy still arrives. Only the app's
     * own page is ever swapped for the cache. */
    const timer = (ms) => new Promise((r) => {
      if (typeof setTimeout === 'function') setTimeout(r, ms);   // (never resolves in a test sandbox without timers)
    });
    e.respondWith((async () => {
      const slow = isApp ? timer(NAV_WAIT_MS).then(() => 'slow') : new Promise(() => {});
      const first = await Promise.race([network.then(() => 'net', () => 'net'), slow]);
      if (first === 'slow') {
        const hit = await cachedShell();
        if (hit) {
          servedCached = true;
          if (e.waitUntil) e.waitUntil(network.catch(() => null));
          return hit;
        }
      }
      try {
        return await network;
      } catch {
        return (await cachedShell()) || Response.error();
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    const spawn = fetch(req).then(async (res) => {
      // Only store real, complete responses. An opaque or partial one cached
      // here would be served back as a corrupt asset later.
      if (res && res.ok && res.type === 'basic') {
        // ⚠️ The cost of stale-while-revalidate, and it is not theoretical.
        // This load is being served the OLD file while the new one downloads
        // behind it, so a change that shipped minutes ago is invisible until
        // the next load. Tim hit exactly this: a rating showed on one screen
        // and not another, because both live in the same file and he had the
        // previous version of it. That reads as a broken feature and is not.
        //
        // So: notice when the file that just arrived differs from the one we
        // served, and tell the page. The page decides what to do about it —
        // a service worker must never reload somebody mid-set.
        // Compared with a second copy out of the cache: the page has `hit`.
        const old = hit && await cache.match(req);
        if (old && await isDifferent(old, res)) announceUpdate();
        cache.put(req, res.clone());
      }
      return res;
    }).catch(() => null);

    if (hit) {
      // Not cut off half-way through the comparison, where the browser allows it.
      try { e.waitUntil(spawn); } catch (_) { /* the next load asks again */ }
      return hit;                           // instant, and works with no signal
    }
    const fresh = await spawn;
    return fresh || Response.error();
  })());
});

/**
 * Has this asset actually changed?
 *
 * The headers can only say SAME. The same ETag (or, without one, the same
 * Last-Modified) is the same file, and nothing is read. If neither header is
 * present we say NO rather than yes: a false positive here nags the user on
 * every single load, which is worse than missing an update they will pick up
 * on the next visit anyway.
 *
 * ⚠️ DIFFERENT HEADERS ARE NOT A DIFFERENT FILE (2026-12-30). GitHub's servers
 * stamp one deploy up to 6 s apart, and the ETag is made from that time, so
 * the bar said "A new version is ready" on 4 of 10 reloads with nothing
 * deployed. When they differ, the contents decide.
 *
 * `cached` must be a copy nobody has read: never the one a page was handed.
 */
async function isDifferent(cached, fresh) {
  const same = (h) => {
    const a = cached.headers.get(h);
    const b = fresh.headers.get(h);
    return a && b ? a === b : null;
  };
  const known = same('etag') ?? same('last-modified');
  if (known !== false) return false;
  const [a, b] = (await Promise.all([cached.clone().arrayBuffer(), fresh.clone().arrayBuffer()]))
    .map((buf) => new Uint8Array(buf));
  return a.length !== b.length || a.some((byte, i) => byte !== b[i]);
}

// ⚠️ A FLAG, not just a broadcast, and that distinction is the whole thing
// working or not.
//
// The stylesheet and app.js are fetched from <head>, long before app.js has
// booted and attached its listener — so a broadcast at that moment is shouted
// into an empty room and the user never hears about the update that triggered
// it. The lazily-imported view modules are the opposite: they load well after
// boot, so a broadcast reaches them fine.
//
// Both paths are needed. The flag survives the race; the broadcast catches the
// later ones without the page having to poll.
let sawUpdate = false;
//
// The page asks for the flag on boot ('has-update', js/app.js), and a
// navigation clears it (see the fetch handler), so it means "this page load".
async function announceUpdate() {
  if (sawUpdate) return;      // a deploy changes a dozen files; say it once
  sawUpdate = true;
  // Start fetching the rest of the new build now, while the bar is read.
  refreshShell().catch(() => {});
  const windows = await self.clients.matchAll({ type: 'window' });
  for (const c of windows) c.postMessage('assets-updated');
}
