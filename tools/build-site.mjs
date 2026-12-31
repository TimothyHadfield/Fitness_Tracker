// THE PUBLISHED COPY OF THE SITE: the same files with the code comments taken out.
//
//   npm i --no-save acorn@8.14.0
//   node tools/build-site.mjs <new empty folder>
//
// Run by .github/workflows/publish.yml on every push to main; the repo's own
// files are never changed. Comments were 60% of a first install (measured
// 2026-12-31: 1,642 KB of js + css + sw.js on the wire, 649 KB without them).
//
// 🛑 IT REMOVES COMMENTS AND NOTHING ELSE. No renaming, no reordering, line
// breaks kept where there was one, so a stack trace still reads like the source
// and a test that reads the source passes on the copy too. Every script is read
// back and must hold exactly the same tokens as the original, or nothing is
// published and the site that is up stays up.
//
// Comments naming a licence or an author stay in. exercise-3d/ is addressed by a
// hash of its bytes, so it is copied untouched, like everything outside js/,
// css/ and sw.js.

import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// …and so do the section marks the tests and tools/build-exercise-images.mjs find
// their place by: "=== Tour ===", "BEGIN EXERCISE IMAGES".
const KEEP = /copyright|©|licen[cs]e|CC[- ]BY|CC0|public domain|^\/\* === .* === \*\/$|^\/\/ (?:BEGIN|END) [A-Z ]+$/i;

/** Every token with its place, and whether a line break stands before it. */
function tokens(acorn, src) {
  const out = [];
  const comments = [];
  acorn.parse(src, {
    ecmaVersion: 'latest', sourceType: 'module', onComment: comments,
    onToken: (t) => out.push({ type: t.type.label, start: t.start, end: t.end }),
  });
  return { list: out, comments };
}

export function stripJs(acorn, src, name = 'script') {
  const { list, comments } = tokens(acorn, src);
  let out = '';
  let at = 0;
  let c = 0;
  const gap = (from, to) => {
    let text = '';
    let p = from;
    let removed = false;
    for (; c < comments.length && comments[c].start < to; c++) {
      const { start, end } = comments[c];
      const words = src.slice(start, end);
      text += src.slice(p, start);
      if (KEEP.test(words)) text += words;
      else { removed = true; text += words.startsWith('/*') && !words.includes('\n') ? ' ' : words.startsWith('/*') ? '\n' : ''; }
      p = end;
    }
    text += src.slice(p, to);
    // Only what a removed comment left behind is tidied: its empty lines.
    return removed ? text.replace(/[ \t]+(?=\r?\n)/g, '').replace(/\n(?:[ \t]*\r?\n)+/g, '\n') : text;
  };
  for (const t of list) {
    out += gap(at, t.start) + src.slice(t.start, t.end);
    at = t.end;
  }
  out += gap(at, src.length);
  if (!KEEP.test(out.slice(0, 200))) out = out.replace(/^\s+/, '');

  const shape = (text, l) => l.map((t, i) => `${t.type}\u0000${text.slice(t.start, t.end)}\u0000${
    i && /[\n\u2028\u2029]/.test(text.slice(l[i - 1].end, t.start)) ? 1 : 0}`);
  const a = shape(src, list), b = shape(out, tokens(acorn, out).list);
  const bad = a.length !== b.length ? Math.min(a.length, b.length) : a.findIndex((x, i) => x !== b[i]);
  if (bad !== -1) throw new Error(`${name}: not the same code after stripping (token ${bad})`);
  return out;
}

export function stripCss(src) {
  // Strings and url(...) first, so a comment mark inside one is left alone.
  return src
    .replace(/("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\(\s*[^"')\s][^)]*\))|\/\*[\s\S]*?\*\//g,
      (all, keep) => (keep !== undefined || KEEP.test(all) ? all : ' '))
    .replace(/[ \t]+(?=\r?\n)/g, '')
    .replace(/\n(?:[ \t]*\r?\n)+/g, '\n')
    .replace(/^\s+/, '');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
  const OUT = process.argv[2] && resolve(process.argv[2]);
  if (!OUT || (existsSync(OUT) && readdirSync(OUT).length)) {
    console.error('Give a new or empty folder: node tools/build-site.mjs <folder>');
    process.exit(1);
  }
  const acorn = await import('acorn');
  const files = execFileSync('git', ['-C', REPO, 'ls-files', '-z'], { maxBuffer: 1 << 26 }).toString().split('\0')
    .filter((f) => f && !/(^|\/)\./.test(f));   // dot files were never published
  let before = 0, after = 0;
  for (const f of files) {
    const to = join(OUT, f);
    mkdirSync(dirname(to), { recursive: true });
    const js = f === 'sw.js' || (f.startsWith('js/') && f.endsWith('.js'));
    const css = f.startsWith('css/') && f.endsWith('.css');
    if (!js && !css) { copyFileSync(join(REPO, f), to); continue; }
    const src = readFileSync(join(REPO, f), 'utf8');
    const text = js ? stripJs(acorn, src, f) : stripCss(src);
    before += Buffer.byteLength(src);
    after += Buffer.byteLength(text);
    writeFileSync(to, text);
  }
  // Every file the service worker stores must be there, or offline use breaks.
  const sw = readFileSync(join(OUT, 'sw.js'), 'utf8');
  const shell = [...sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL'))).matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
  const missing = shell.filter((f) => !existsSync(join(OUT, f)));
  if (shell.length < 50 || missing.length) throw new Error(`files missing from the copy: ${missing.join(', ') || 'no list found'}`);
  console.log(`${files.length} files; code ${Math.round(before / 1024)} KB → ${Math.round(after / 1024)} KB`);
}
