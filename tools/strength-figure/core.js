// The Strength figure without a screen: the formula, reading a body file, growing the muscles.
// Used by the page (main.js), the pictures tool (picture.mjs) and tests/strength-figure.test.mjs.

/* ---- The formula: size = how strong for someone like you × how recently trained ---- */

// PICKS, not measured facts: where growth starts and where it is full (percentiles).
export const NORMAL_AT = 5;
export const FULL_AT = 95;
// From studies: about 3 weeks without training showed no clear loss of size.
export const WEEKS_KEPT = 3;
// PICKS, not measured facts: 3 points of the added size a week, and never below half of it.
export const LOST_PER_WEEK = 0.03;
export const LEAST_KEPT = 0.5;

/** Percentile (0 to 100) → added size, 0 (the normal figure) to 1 (full). */
export function strengthPart(percentile) {
  return Math.min(1, Math.max(0, (percentile - NORMAL_AT) / (FULL_AT - NORMAL_AT)));
}

/** Weeks since the last training → the share of the added size that is left. */
export function timePart(weeksOff) {
  return Math.max(LEAST_KEPT, 1 - LOST_PER_WEEK * Math.max(0, weeksOff - WEEKS_KEPT));
}

/** The one number per muscle: 0 = the normal figure, never smaller; 1 = full size. */
export function muscleSize(percentile, weeksOff) {
  return strengthPart(percentile) * timePart(weeksOff);
}

/* ---- A body file (written by build.py) ---- */

export function readBody(buffer) {
  const bytes = new Uint8Array(buffer);
  const size = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size)));
  const part = {};
  let at = 4 + size;
  head.order.forEach((name, i) => { part[name] = bytes.subarray(at, at += head.bytes[i]); });
  if (at !== bytes.length) throw new Error('Damaged body file');

  const behind = (b, n) => {
    const out = new Uint16Array(n);
    for (let i = 0, next = 0; i < n; i++) {
      out[i] = next - (b[i] | b[i + n] << 8);
      if (out[i] === next) next++;
    }
    return out;
  };
  const steps = (b, n, k) => {
    const x = b.subarray(2 * n * k, 2 * n * (k + 1));
    const out = new Int32Array(n);
    for (let i = 0, sum = 0; i < n; i++) {
      const d = x[i] | x[i + n] << 8;
      out[i] = sum += d & 1 ? -(d + 1) / 2 : d / 2;
    }
    return out;
  };
  const n = head.points;
  const rest = new Float32Array(3 * n);
  const way = new Float32Array(3 * n);
  const signed = new Int8Array(part.way.buffer, part.way.byteOffset, part.way.length);
  for (let k = 0; k < 3; k++) {
    const q = steps(part.points, n, k);
    for (let i = 0; i < n; i++) {
      rest[3 * i + k] = head.low[k] + q[i] * head.step;
      way[3 * i + k] = signed[k * n + i] / 127;
    }
  }
  const uv = new Uint16Array(2 * head.drawn);
  for (let k = 0; k < 2; k++) {
    const q = steps(part.uv, head.drawn, k);
    for (let i = 0; i < head.drawn; i++) uv[2 * i + k] = Math.round(q[i] / 4095 * 65535);
  }
  const faces = behind(part.faces, 3 * head.faces);
  const weld = behind(part.weld, head.drawn);
  return {
    muscles: head.muscles, full: head.full, rest, way, uv, faces, weld,
    amount: head.muscles.map((_, i) => part.amount.subarray(i * n, (i + 1) * n)),
    paint: head.muscles.map((_, i) => part.paint.subarray(i * n, (i + 1) * n)),
    triangles: faces.map((i) => weld[i]),
    points: rest.slice(),
    normals: new Float32Array(3 * n),
  };
}

/** Pushes the skin out: `sizes` has one number per muscle, 0 to 1. Fills points and normals. */
export function grow(body, sizes) {
  const { rest, way, points: p, normals: n, amount, full, triangles } = body;
  const push = sizes.map((s, i) => Math.max(0, s) * full[i] / 255);
  for (let i = 0, k = 0; k < p.length; i++, k += 3) {
    let d = 0;
    for (let m = 0; m < push.length; m++) d += push[m] * amount[m][i];
    p[k] = rest[k] + d * way[k];
    p[k + 1] = rest[k + 1] + d * way[k + 1];
    p[k + 2] = rest[k + 2] + d * way[k + 2];
  }
  n.fill(0);
  for (let i = 0; i < triangles.length; i += 3) {
    const a = 3 * triangles[i], b = 3 * triangles[i + 1], c = 3 * triangles[i + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    n[a] += x; n[a + 1] += y; n[a + 2] += z;
    n[b] += x; n[b + 1] += y; n[b + 2] += z;
    n[c] += x; n[c + 1] += y; n[c + 2] += z;
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
}

/* ---- Colour: the app's level colours, blended (css/app.css --lv-*) ---- */

const RAMP = [[0, 0xF44336], [0.17, 0xFF9800], [0.5, 0x4CAF50], [0.67, 0x4DD0E1], [0.83, 0x2196F3], [0.92, 0x9C27B0], [1, 0xFF4081]];

/** Size (0 to 1) → [r, g, b], each 0 to 1. */
export function levelColour(size) {
  const i = Math.max(1, RAMP.findIndex(([at]) => at >= size));
  const [a, from] = RAMP[i - 1], [b, to] = RAMP[i];
  const t = Math.min(1, Math.max(0, (size - a) / (b - a)));
  return [16, 8, 0].map((s) => ((from >> s & 255) * (1 - t) + (to >> s & 255) * t) / 255);
}
