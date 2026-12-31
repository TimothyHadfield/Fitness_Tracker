// The Strength figure test page (strength-figure/, built by tools/strength-figure/).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { strengthPart, timePart, muscleSize, readBody, grow } from '../tools/strength-figure/core.js';

const at = (p) => new URL(`../${p}`, import.meta.url);
let failed = 0;
const check = (name, ok, got = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` (${got})`}`); if (!ok) failed++; };
const pct = (x) => Math.round(x * 100);

// The study's own example: 73rd percentile → 76%, after 10 weeks off → 60%.
check('73rd percentile shows 76%', pct(muscleSize(73, 0)) === 76, muscleSize(73, 0));
check('73rd percentile after 10 weeks off shows 60%', pct(muscleSize(73, 10)) === 60, muscleSize(73, 10));
check('5th and below is the normal figure', strengthPart(5) === 0 && strengthPart(0) === 0);
check('95th and above is full', strengthPart(95) === 1 && strengthPart(100) === 1);
check('nothing changes for 3 weeks', timePart(0) === 1 && timePart(3) === 1 && timePart(4) < 1);
check('it stops at half', timePart(19) > 0.5 && timePart(20) === 0.5 && timePart(500) === 0.5);

for (const sex of ['male', 'female']) {
  const file = readFileSync(at(`strength-figure/${sex}.bin`));
  const body = readBody(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  const { rest, points, triangles, normals } = body;
  const moved = () => { let most = 0; for (let i = 0; i < rest.length; i++) most = Math.max(most, Math.abs(points[i] - rest[i])); return most; };
  let low = 9, high = 0;
  for (let i = 1; i < rest.length; i += 3) { low = Math.min(low, rest[i]); high = Math.max(high, rest[i]); }
  check(`${sex}: a whole standing body`, Math.abs(high - low - (sex === 'male' ? 1.82 : 1.71)) < 0.03, high - low);
  check(`${sex}: triangles point at real points`, Math.max(...triangles.subarray(0, 60000)) < rest.length / 3);
  grow(body, [0, 0, 0]);
  check(`${sex}: 0 is exactly the normal figure`, moved() === 0, moved());
  const start = normals.slice();
  grow(body, [-1, -1, -1]);
  check(`${sex}: never smaller than normal`, moved() === 0, moved());
  body.muscles.forEach((name, m) => {
    grow(body, [0, 1, 2].map((i) => +(i === m)));
    // A few points face inward by nature (the inner wall of a groove), so "outward" is an average.
    let along = 0, length = 0, flipped = 0, left = 0, right = 0;
    for (let i = 0; i < rest.length; i += 3) {
      const d = [0, 1, 2].map((c) => points[i + c] - rest[i + c]);
      const len = Math.hypot(...d);
      along += d[0] * start[i] + d[1] * start[i + 1] + d[2] * start[i + 2]; length += len;
      if (len > 0.002) { if (rest[i] < 0) left++; else right++; }
      if (len && normals[i] * start[i] + normals[i + 1] * start[i + 1] + normals[i + 2] * start[i + 2] < 0) flipped++;
    }
    check(`${sex} ${name}: grows between 1 and 5 cm`, moved() > 0.01 && moved() < 0.05, moved());
    check(`${sex} ${name}: outward`, along / length > 0.75, along / length);
    check(`${sex} ${name}: no folded skin`, flipped === 0, flipped);
    check(`${sex} ${name}: both sides`, left > 100 && right > 100 && Math.abs(left - right) < 0.35 * (left + right), `${left} / ${right}`);
  });
  if (sex === 'female') {
    grow(body, [1, 0, 0]);
    let bust = 0;
    for (let i = 0; i < rest.length; i += 3) if (rest[i + 1] < 0.725 * 1.71) bust = Math.max(bust, Math.hypot(points[i] - rest[i], points[i + 1] - rest[i + 1], points[i + 2] - rest[i + 2]));
    check('female chest: the bust itself does not grow', bust < 0.002, bust);
  }
}

const page = readFileSync(at('strength-figure/index.html'), 'utf8');
const script = readFileSync(at('strength-figure/figure.js'), 'utf8');
check('the page asks not to be indexed', /name="robots" content="noindex/.test(page));
check('never "your body"', !/your body/i.test(page + script));
check('it carries the credit', page.includes('Mustafa Cihat Aykaş') && page.includes('LICENSES.txt'));
check('nothing from an account', !/firebase|firestore|googleapis|localStorage|sessionStorage/i.test(page + script));
check('not in the offline install list', !readFileSync(at('sw.js'), 'utf8').includes('strength-figure'));
const linked = ['index.html', ...readdirSync(at('js')).map((f) => `js/${f}`)].filter((f) => f.endsWith('.js') || f.endsWith('.html'))
  .filter((f) => readFileSync(at(f), 'utf8').includes('strength-figure'));
check('not linked from the app', linked.length === 0, linked.join());
const wire = gzipSync(page).length + gzipSync(script).length + gzipSync(readFileSync(at('strength-figure/male.bin'))).length
  + statSync(at('strength-figure/male.webp')).size + statSync(at('css/fonts/barlow-semi-condensed-700.woff2')).size;
check('first load under 1 MB', wire < 1e6, wire);
console.log(`first load ${Math.round(wire / 1000)} KB; ${failed ? `${failed} failed` : 'all passed'}`);
process.exit(failed ? 1 : 0);
