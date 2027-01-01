// Bundles the Strength figure page's script with three.js, after build.py has written the bodies.
//   node tools/strength-figure/bundle.mjs <folder with node_modules/three and esbuild>
// Each file's address carries a hash of its bytes, so a changed one is never read from an old copy.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '../../strength-figure');
const BUILD = process.argv[2];
if (!BUILD) { console.error('usage: node tools/strength-figure/bundle.mjs <build folder>'); process.exit(1); }
const hash = (name) => createHash('sha256').update(readFileSync(path.join(OUT, name))).digest('hex').slice(0, 8);
const versions = Object.fromEntries(readdirSync(OUT).filter((n) => /\.(bin|webp|jpg)$/.test(n)).map((n) => [n, hash(n)]));

const exe = process.platform === 'win32'
  ? path.join(BUILD, 'node_modules/@esbuild/win32-x64/esbuild.exe') : path.join(BUILD, 'node_modules/.bin/esbuild');
execFileSync(exe, [path.join(HERE, 'main.js'), '--bundle', '--format=esm', '--minify', '--target=es2022,safari16',
  '--legal-comments=none', `--define:VERSIONS=${JSON.stringify(versions)}`,
  '--banner:js=/* Licences: exercise-3d/LICENSES.txt */', `--outfile=${path.join(OUT, 'figure.js')}`],
{ env: { ...process.env, NODE_PATH: path.join(BUILD, 'node_modules') }, stdio: 'inherit' });

const page = path.join(OUT, 'index.html');
const html = readFileSync(page, 'utf8');
writeFileSync(page, html.replace(/figure\.js\?v=\w*/g, `figure.js?v=${hash('figure.js')}`));
