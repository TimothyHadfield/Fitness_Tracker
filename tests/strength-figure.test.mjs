// The Strength figure test page (strength-figure/, built by tools/strength-figure/).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { strengthPart, timePart, muscleSize, readBody, grow } from '../tools/strength-figure/core.js';

const at = (p) => new URL(`../${p}`, import.meta.url);
let failed = 0;
const check = (name, ok, got = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` (${got})`}`); if (!ok) failed++; };
const pct = (x) => Math.round(x * 100);

// Size follows the bell curve between the 5th and the 99th percentile.
const near = (x, want, by) => Math.abs(x - want) <= by;
check('5th and below is the smallest body', strengthPart(5) === 0 && strengthPart(0) === 0);
check('99th and above is the biggest body', strengthPart(99) === 1 && strengthPart(100) === 1);
check('the middle person is at 41%', pct(strengthPart(50)) === 41, strengthPart(50));
check('the last places add the most', strengthPart(95) - strengthPart(90) > 2 * (strengthPart(55) - strengthPart(50)));
check('nothing changes for 3 weeks', timePart(0) === 1 && timePart(3) === 1 && timePart(4) < 1);
check('it stops at half', timePart(19) > 0.5 && timePart(20) === 0.5 && timePart(500) === 0.5);
check('time off takes its share of the added size', near(muscleSize(90, 10), strengthPart(90) * 0.79, 1e-9), muscleSize(90, 10));

// The tape: centimetres round the body of a person of average height, and how far a reading may be off.
// These are the numbers and sources of docs/strength-figure-plan.md "Sizes", written here on purpose, not read from the build.
const WANT = {
  male: { arm: [28.5, 43], forearm: [25, 34], waist: [73, 79], thigh: [51.5, 71], calf: [34, 43.5] },
  female: { arm: [24.5, 34], forearm: [21.5, 26], waist: [63.5, 67.5], thigh: [48.5, 62], calf: [32.5, 39] },
};
// The dressed body gets 0.8 cm more at the thigh, for the shorts.
const OFF = { arm: 1, forearm: 1, waist: 1.5, thigh: 1.2, calf: 1 };
const HEIGHT = { male: 1.82, female: 1.71 }, STATURE = { male: 175.5, female: 162.6 };
const LIMB = { arm: ['shoulder', 'elbow', [0.5, 0.6, 0.7]], forearm: ['elbow', 'wrist', [0.2, 0.3, 0.4]] };
const LEVEL = { waist: [0.6, 0.615, 0.63, 0.645, 0.66], thigh: [0.395, 0.41], calf: [0.19, 0.205, 0.22] };

/** Length of a tape pulled tight round the slice through o, square to n, of the triangles `inside` keeps.
 *  `one`: only the closed loop nearest to o, so an arm is never taped together with the chest beside it. */
function tape({ points: p, triangles: t }, o, n, inside, one) {
  const l = Math.hypot(...n), [x, y, z] = n.map((v) => v / l);
  const u = Math.abs(y) < 0.9 ? [-z, 0, x] : [y, -x, 0];
  const ul = Math.hypot(...u); u.forEach((v, i) => { u[i] = v / ul; });
  const w = [y * u[2] - z * u[1], z * u[0] - x * u[2], x * u[1] - y * u[0]];
  const side = (i) => (p[3 * i] - o[0]) * x + (p[3 * i + 1] - o[1]) * y + (p[3 * i + 2] - o[2]) * z;
  let cut = [];
  const up = new Map(), root = (i) => { while (up.has(i) && up.get(i) !== i) i = up.get(i); return i; };
  for (let f = 0; f < t.length; f += 3) {
    const c = [t[f], t[f + 1], t[f + 2]], s = c.map(side);
    if ((s[0] > 0) === (s[1] > 0) && (s[1] > 0) === (s[2] > 0) || !c.every(inside)) continue;
    for (const i of [1, 2]) { const a = root(c[0]), b = root(c[i]); if (a !== b) up.set(a, b); }
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      if ((s[a] > 0) === (s[b] > 0)) continue;
      const k = s[a] / (s[a] - s[b]), q = [0, 1, 2].map((i) => p[3 * c[a] + i] + k * (p[3 * c[b] + i] - p[3 * c[a] + i]) - o[i]);
      cut.push([q[0] * u[0] + q[1] * u[1] + q[2] * u[2], q[0] * w[0] + q[1] * w[1] + q[2] * w[2], c[0]]);
    }
  }
  if (one) {
    const loops = Map.groupBy(cut, (q) => root(q[2]));
    const far = (loop) => loop.length < 24 ? 9 : Math.max(...loop.map((q) => Math.hypot(q[0], q[1])));
    cut = [...loops.values()].reduce((a, b) => far(b) < far(a) ? b : a);
  }
  cut.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => list.reduce((h, q) => {
    while (h.length > 1 && (h.at(-1)[0] - h.at(-2)[0]) * (q[1] - h.at(-2)[1]) <= (h.at(-1)[1] - h.at(-2)[1]) * (q[0] - h.at(-2)[0])) h.pop();
    h.push(q); return h;
  }, []);
  const ring = [...half(cut), ...half(cut.reverse())];
  return ring.reduce((sum, q, i) => sum + Math.hypot(q[0] - ring.at(i - 1)[0], q[1] - ring.at(i - 1)[1]), 0);
}

/** How far the skin at point i stands out over the ring `from` to `to` metres around it, in millimetres. */
function bump({ points: p, normals: n }, i, from, to) {
  const ring = [];
  for (let j = 0; j < p.length; j += 3) {
    const d = [0, 1, 2].map((c) => p[j + c] - p[3 * i + c]), l = Math.hypot(...d);
    if (l > from && l < to && n[j] * n[3 * i] + n[j + 1] * n[3 * i + 1] + n[j + 2] * n[3 * i + 2] > 0) ring.push([d, [n[j], n[j + 1], n[j + 2]]]);
  }
  if (ring.length < 6) return 0;
  const way = [0, 1, 2].map((c) => ring.reduce((s, r) => s + r[1][c], 0)), l = Math.hypot(...way);
  return -1000 * ring.reduce((s, [d]) => s + (d[0] * way[0] + d[1] * way[1] + d[2] * way[2]) / l, 0) / ring.length;
}

const open = (name) => { const f = readFileSync(at(`strength-figure/${name}.bin`)); return readBody(f.buffer.slice(f.byteOffset, f.byteOffset + f.length)); };

for (const sex of ['male', 'female']) {
  const muscles = open(sex), { joints } = muscles;
  for (const [name, body] of [[sex, muscles], [`${sex} skin`, open(`${sex}-skin`)]]) {
    const { rest, points, triangles, normals } = body;
    const scale = STATURE[sex] / HEIGHT[sex];
    const girth = (what, k) => {
      if (LIMB[what]) {
        const [from, to, ts] = LIMB[what], a = joints[from + k], b = joints[to + k], n = b.map((v, i) => v - a[i]);
        const mine = (i) => Math.hypot(points[3 * i] - a[0], points[3 * i + 1] - a[1], points[3 * i + 2] - a[2]) < 0.5;
        return scale * Math.max(...ts.map((t) => tape(body, a.map((v, i) => v + t * n[i]), n, mine, true)));
      }
      // The forearms and hands hang beside the waist and the hips.
      const mine = (i) => Math.abs(points[3 * i]) < (what === 'waist' ? 1.5 * WANT[sex].waist[1] / 628 : 0.3) && (what === 'waist' || points[3 * i] * joints[`shoulder${k}`][0] > 0);
      const all = LEVEL[what].map((q) => tape(body, [0, q * HEIGHT[sex], 0], [0, 1, 0], mine));
      return scale * (what === 'waist' ? Math.min(...all) : Math.max(...all));
    };
    let low = 9, high = 0;
    for (let i = 1; i < rest.length; i += 3) { low = Math.min(low, rest[i]); high = Math.max(high, rest[i]); }
    check(`${name}: a whole standing body`, near(high - low, HEIGHT[sex], 0.06), high - low);
    check(`${name}: triangles point at real points`, triangles.reduce((a, b) => Math.max(a, b), 0) < rest.length / 3);

    const start = {};
    for (const [end, size] of [['smallest', 0], ['biggest', 1]]) {
      grow(body, [size, size, size, size]);
      for (const [what, want] of Object.entries(WANT[sex])) for (const k of what === 'waist' ? ['L'] : ['L', 'R']) {
        const got = girth(what, k);
        if (!size) start[what + k] = got;
        check(`${name}, ${end}: ${what} ${what === 'waist' ? '' : `${k} `}measures ${want[size]} cm`, near(got, want[size], OFF[what] + (what === 'thigh' && body !== muscles ? 0.8 : 0)), got.toFixed(1));
      }
      if (!size) start.normals = normals.slice();
    }
    let flipped = 0;
    for (let i = 0; i < rest.length; i += 3) if (normals[i] * start.normals[i] + normals[i + 1] * start.normals[i + 1] + normals[i + 2] * start.normals[i + 2] < 0) flipped++;
    // A few dozen points sit deep in the folds of the groin, where nobody sees them.
    check(`${name}: no folded skin`, flipped < rest.length / 3 / 300, flipped);
    grow(body, [9, 9, 9, 9]);
    const most = girth('arm', 'L');
    grow(body, [1, 1, 1, 1]);
    check(`${name}: never bigger than the biggest`, girth('arm', 'L') === most);

    // Each slider moves its own place only: everything else stays exactly where it was.
    const { share } = body, count = rest.length / 3;
    const moved = (from, to) => {
      grow(body, from); const before = points.slice(); grow(body, to);
      return (i) => Math.hypot(points[3 * i] - before[3 * i], points[3 * i + 1] - before[3 * i + 1], points[3 * i + 2] - before[3 * i + 2]);
    };
    ['chest', 'shoulders', 'quads'].forEach((muscle, m) => {
      const core = [];
      for (let i = 0; i < count; i++) if (share[m][i] > 127) core.push(i);
      // Away: more than 7 cm from the muscle, 10 cm from the chest (docs/strength-figure-plan.md: its fade is longer).
      const near = muscle === 'chest' ? 0.1 : 0.07;
      const away = [];
      for (let i = 0; i < count; i++) {
        if (!core.some((c) => Math.hypot(rest[3 * i] - rest[3 * c], rest[3 * i + 1] - rest[3 * c + 1], rest[3 * i + 2] - rest[3 * c + 2]) < near)) away.push(i);
      }
      for (const others of [0, 0.41, 1]) {
        const sizes = [others, others, others, others], low = sizes.with(m, 0), high = sizes.with(m, 1);
        const far = moved(low, high), most = core.reduce((a, i) => Math.max(a, far(i)), 0);
        check(`${name}: the ${muscle} slider moves the ${muscle}, others at ${others}`, core.length > 30 && most > 0.008, (most * 1000).toFixed(1));
        const loose = away.filter((i) => far(i) > 0).length;
        check(`${name}: the ${muscle} slider moves nothing else, others at ${others}`, away.length > count / 2 && loose === 0, `${loose} of ${away.length}`);
      }
    });
    const far = moved([0.4, 0.4, 0.4, 0], [0.4, 0.4, 0.4, 1]);
    let inside = 0, outside = 0;
    for (let i = 0; i < count; i++) {
      if (share.some((s) => s[i] === 255)) inside = Math.max(inside, far(i));
      outside = Math.max(outside, far(i));
    }
    check(`${name}: the rest slider leaves the three muscles alone`, inside < 1e-6 && outside > 0.01, `${inside} / ${outside}`);
  }
  if (sex === 'female') {
    // The breast is not chest muscle: it must not grow with the chest slider on its own.
    const { rest, share, arm } = muscles;
    let front = -1;
    for (let i = 0; i < arm.length; i++) if (arm[i] < 128 && rest[3 * i + 1] > 0.69 * 1.71 && rest[3 * i + 1] < 0.74 * 1.71 && (front < 0 || rest[3 * i + 2] > rest[3 * front + 2])) front = i;
    check('female: the breast is not chest muscle', share[0][front] < 26, share[0][front]);
  }
  // Nothing on the chest comes to a point: the woman's breast is as under a top, the man's chest is plain.
  for (const size of [0, 0.41, 1]) {
    grow(muscles, [size, size, size, size]);
    const { normals } = muscles;
    if (sex === 'male') for (const [look, body, limit] of [['male', muscles, 30], ['male skin', open('male-skin'), 12]]) {
      grow(body, [size, size, size, size]);
      // A nipple is a spot of a centimetre where the skin faces every way; a plain chest faces about one way
      // there. The body files still have many small triangles at that spot, which is how it is found.
      for (const [k, s] of [['L', -1], ['R', 1]]) {
        const { rest: p } = body, chest = [];
        for (let i = 0; i < p.length; i += 3) if (p[i + 2] > 0.02 && s * p[i] > 0.07 && s * p[i] < 0.19 && p[i + 1] > 1.22 && p[i + 1] < 1.38) chest.push(i);
        const close = (i, d) => chest.filter((j) => Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1], p[i + 2] - p[j + 2]) < d);
        const middle = chest.map((i) => [close(i, 0.006).length, i]).reduce((a, b) => b[0] > a[0] ? b : a)[1];
        const spot = close(middle, 0.008).map((i) => [...body.normals.subarray(i, i + 3)]);
        const way = [0, 1, 2].map((c) => spot.reduce((a, n) => a + n[c], 0)), l = Math.hypot(...way);
        const turn = Math.max(...spot.map((n) => Math.acos(Math.min(1, (n[0] * way[0] + n[1] * way[1] + n[2] * way[2]) / l)))) * 180 / Math.PI;
        check(`${look}, ${size}: no point on the chest, ${k}`, spot.length > 20 && turn < limit, `${turn.toFixed(0)} degrees, ${spot.length} points`);
      }
    }
    if (sex === 'male') continue;
    const { rest: p, arm } = muscles, h = HEIGHT[sex];        // where a point is on the smallest body
    for (const [k, s] of [['L', -1], ['R', 1]]) {
      let most = 0, where = 0;
      for (let i = 0; i < arm.length; i++) {
        const x = s * p[3 * i] / h, y = p[3 * i + 1] / h;
        if (p[3 * i + 2] < 0.02 || x < 0.02 || x > 0.075 || y < 0.68 || y > 0.74) continue;
        const b = bump(muscles, i, 0.008, 0.014);
        if (b > most) [most, where] = [b, [x, y].map((v) => v.toFixed(3))];
      }
      check(`${sex}, ${size}: no point on the chest, ${k}`, most > 0 && most < 3, `${most.toFixed(1)} mm at ${where}`);
    }
  }
}

const page = readFileSync(at('strength-figure/index.html'), 'utf8');
const script = readFileSync(at('strength-figure/figure.js'), 'utf8');
check('the page asks not to be indexed', /name="robots" content="noindex/.test(page));
check('never "your body"', !/your body/i.test(page + script));
check('it carries the credit', page.includes('Mustafa Cihat Aykaş') && page.includes('MakeHuman') && page.includes('LICENSES.txt'));
check('the licenses name every source', ['MakeHuman', 'BodyParts3D', 'three.js'].every((n) => readFileSync(at('exercise-3d/LICENSES.txt'), 'utf8').includes(n)));
check('nothing from an account', !/firebase|firestore|googleapis|localStorage|sessionStorage/i.test(page + script));
check('not in the offline install list', !readFileSync(at('sw.js'), 'utf8').includes('strength-figure'));
const linked = ['index.html', ...readdirSync(at('js')).map((f) => `js/${f}`)].filter((f) => f.endsWith('.js') || f.endsWith('.html'))
  .filter((f) => readFileSync(at(f), 'utf8').includes('strength-figure'));
check('not linked from the app', linked.length === 0, linked.join());
check('a slider for the rest of the body', /id="rest"/.test(page) && /id="rest-size"/.test(page));
// The version before this one stays as it was, on its own page that nothing links to.
const kept = at('strength-figure/realistic/index.html');
check('the realistic version is kept', existsSync(kept) && ['male.bin', 'female.bin', 'male-skin.bin', 'female-skin.bin', 'figure.js'].every((f) => existsSync(new URL(f, kept))));
if (existsSync(kept)) {
  const old = readFileSync(kept, 'utf8');
  check('realistic: asks not to be indexed', /name="robots" content="noindex/.test(old));
  const files = [...old.matchAll(/(?:href|src)="([^"#]+)"|url\(([^)]+)\)/g)].map((m) => (m[1] ?? m[2]).split('?')[0]);
  const gone = files.filter((f) => !existsSync(new URL(f, kept)));
  check('realistic: every file it asks for is there', files.length > 3 && gone.length === 0, gone.join());
}
check('realistic: no link to it', !(page + script).includes('realistic'));
const wire = gzipSync(page).length + gzipSync(script).length + gzipSync(readFileSync(at('strength-figure/male.bin'))).length
  + statSync(at('strength-figure/male.webp')).size + statSync(at('strength-figure/male-areas.webp')).size + statSync(at('css/fonts/barlow-semi-condensed-700.woff2')).size;
check('first load under 1.2 MB', wire < 1.2e6, wire);
console.log(`first load ${Math.round(wire / 1000)} KB; ${failed ? `${failed} failed` : 'all passed'}`);
process.exit(failed ? 1 : 0);
