// Draws the figure to a PNG without a browser, from the real files and the real growth code,
// to look at many shapes quickly. The page itself is drawn by three.js.
//   node tools/strength-figure/picture.mjs <folder with <sex>.pgm from build.py> <out.png> <sex> <colour 0|1> <zoom> "<turn>:<chest>,<shoulders>,<quads>[:<centre height>]" ...
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { readBody, grow, levelColour } from './core.js';

const [dir, out, sex, colour, zoom, ...cells] = process.argv.slice(2);
const b = readFileSync(new URL(`../../strength-figure/${sex}.bin`, import.meta.url));
const body = readBody(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
const pgm = readFileSync(`${dir}/${sex}.pgm`);
const tex = pgm.subarray(pgm.length - 1024 * 1024);
const SS = 2, W = 330 * SS, H = 760 * SS;
const lights = [[2.1, -2.5, 5, 3.5], [0.9, 2, 2, -3], [0.5, 1, 0, 2]].map(([s, x, y, z]) => { const l = Math.hypot(x, y, z); return [s / Math.PI, x / l, y / l, z / l]; });
const sheet = new Uint8Array(cells.length * (W / SS) * (H / SS) * 3);
const lin = (v) => v ** 2.2;

cells.forEach((cell, col) => {
  const [turn, s, cy = '0.9'] = cell.split(':');
  const sizes = s.split(',').map(Number);
  grow(body, sizes);
  const tints = sizes.map(levelColour);
  const a = turn * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const { points: p, normals: n, faces, weld, uv, paint } = body;
  const scale = H / 1.95 * zoom;
  const zbuf = new Float32Array(W * H).fill(-1e9), rgb = new Float32Array(W * H * 3).fill(lin(0.075));
  const N = weld.length, X = new Float32Array(N), Y = new Float32Array(N), Z = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const k = 3 * weld[i];
    X[i] = W / 2 + (p[k] * ca - p[k + 2] * sa) * scale;
    Z[i] = p[k] * sa + p[k + 2] * ca;
    Y[i] = H / 2 - (p[k + 1] - cy) * scale;
  }
  for (let f = 0; f < faces.length; f += 3) {
    const [i, j, l] = [faces[f], faces[f + 1], faces[f + 2]];
    const area = (X[j] - X[i]) * (Y[l] - Y[i]) - (X[l] - X[i]) * (Y[j] - Y[i]);
    if (!area) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(X[i], X[j], X[l]))), x1 = Math.min(W - 1, Math.floor(Math.max(X[i], X[j], X[l])));
    const y0 = Math.max(0, Math.ceil(Math.min(Y[i], Y[j], Y[l]))), y1 = Math.min(H - 1, Math.floor(Math.max(Y[i], Y[j], Y[l])));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const wj = ((x - X[i]) * (Y[l] - Y[i]) - (X[l] - X[i]) * (y - Y[i])) / area;
      const wl = ((X[j] - X[i]) * (y - Y[i]) - (x - X[i]) * (Y[j] - Y[i])) / area;
      const wi = 1 - wj - wl;
      if (wi < 0 || wj < 0 || wl < 0) continue;
      const z = wi * Z[i] + wj * Z[j] + wl * Z[l], at = y * W + x;
      if (z <= zbuf[at]) continue;
      zbuf[at] = z;
      const mix = (arr, size, c, idx) => wi * arr[size * idx[0] + c] + wj * arr[size * idx[1] + c] + wl * arr[size * idx[2] + c];
      const w3 = [weld[i], weld[j], weld[l]];
      let nx = mix(n, 3, 0, w3), ny = mix(n, 3, 1, w3), nz = mix(n, 3, 2, w3);
      if (area > 0) { nx = -nx; ny = -ny; nz = -nz; }     // seen from inside: a hole or a fold
      const nl = Math.hypot(nx, ny, nz) || 1;
      const [rx, ry, rz] = [(nx * ca - nz * sa) / nl, ny / nl, (nx * sa + nz * ca) / nl];
      void rx; void rz;
      const [mx, my, mz] = [nx / nl, ry, nz / nl];
      let light = 1.5 / Math.PI * (0.86 + 0.14 * my);
      for (const [q, lx, ly, lz] of lights) light += q * Math.max(0, mx * lx + my * ly + mz * lz);
      const t = lin(tex[Math.min(1023, Math.floor(mix(uv, 2, 1, [i, j, l]) / 64)) * 1024 + Math.min(1023, Math.floor(mix(uv, 2, 0, [i, j, l]) / 64))] / 255);
      const base = [t * lin(0.79), t * lin(0.835), t * lin(0.882)];
      if (+colour) paint.forEach((am, m) => {
        const q = mix(am, 1, 0, w3) / 255;
        for (let c = 0; c < 3; c++) base[c] += (lin(tints[m][c]) * (0.35 + 0.65 * t) - base[c]) * 0.8 * q;
      });
      for (let c = 0; c < 3; c++) rgb[3 * at + c] = base[c] * light;
    }
  }
  const w = W / SS, h = H / SS;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let v = 0;
    for (let q = 0; q < SS * SS; q++) v += Math.min(1, rgb[3 * ((y * SS + (q >> 1)) * W + x * SS + (q & 1)) + c]);
    sheet[3 * (y * w * cells.length + col * w + x) + c] = 255 * (v / SS / SS) ** (1 / 2.2);
  }
});

const width = cells.length * W / SS, height = H / SS;
const crc = (b) => { let c = -1; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xEDB88320 : 0); } return ~c >>> 0; };
const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), l = Buffer.alloc(4), e = Buffer.alloc(4); l.writeUInt32BE(data.length); e.writeUInt32BE(crc(b)); return Buffer.concat([l, b, e]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
const rows = Buffer.alloc((3 * width + 1) * height);
for (let y = 0; y < height; y++) rows.set(sheet.subarray(3 * width * y, 3 * width * (y + 1)), y * (3 * width + 1) + 1);
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
