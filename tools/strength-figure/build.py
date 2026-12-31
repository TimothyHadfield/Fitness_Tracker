"""Builds the assets of strength-figure/ (the Strength figure test page).

    python tools/strength-figure/build.py <scratch folder for raw pictures>
    then: node tools/strength-figure/bundle.mjs <folder with node_modules/three and esbuild>

Reads the bodies the app already ships (exercise-3d/rigs, exercise-3d/skins) and writes, per sex:
  <sex>.bin   the skin standing still, without joints, plus how much each muscle moves each point
  <sex>.webp  the skin picture at 1024 px, one grey channel
Needs numpy, scipy and Pillow.

The bodies are from github.com/cihataykas/talktofit-3d-exercises (MIT). areas() follows that
project's motions/muscles.py, changed: only three muscles, and split per side.
"""
import json, struct, sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix, diags
from scipy.sparse.csgraph import dijkstra

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'strength-figure'
MUSCLES = ['chest', 'shoulders', 'quads']
# Full growth in metres at the middle of the muscle, per sex. PICKS, by eye, not measured.
FULL = {'male': dict(chest=.034,shoulders=.034, quads=.040),
        'female': dict(chest=.018, shoulders=.025, quads=.034)}


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


class Body:
    def __init__(self, sex):
        self.sex, self.h = sex, 1.71 if sex == 'female' else 1.82
        name = ROOT / f'exercise-3d/rigs/body-palm-{sex}'
        header = json.loads(name.with_suffix('.json').read_text())
        raw = name.with_suffix('.bin').read_bytes()

        def arr(key, t):
            o, n = header['layout'][key]
            return np.frombuffer(raw[o:o + n], t)
        J = self.joints = header['joints']
        spans, bones = arr('spans', np.uint8).astype(int), arr('bones', np.uint8).astype(int)
        bind = arr('bind', np.float32).reshape(-1, 4).astype(float)
        self.weld = arr('weld', np.uint16).astype(int)
        self.uv = arr('uv', np.uint16).reshape(-1, 2).astype(int)
        self.faces = arr('indices', np.uint16).astype(int).reshape(-1, 3)
        self.tri = self.weld[self.faces]
        h, f = self.h, sex == 'female'
        self.at = {}
        owner, w, part = np.repeat(np.arange(len(spans)), spans), bind[:, 3:], bind[:, :3].copy()
        for s, k in ((-1, 'L'), (1, 'R')):
            p = lambda x, y, z: np.array([s * x, y, z]) * h
            self.at['shoulder' + k] = p(.081, .795, -.039) if f else p(.106, .782, -.029)
            self.at['elbow' + k] = p(.132, .646, -.035) if f else p(.162, .641, -.032)
            along = np.array([s * .38, -1, .12])
            along /= np.linalg.norm(along)
            side = np.cross(along, [0, 0, -1])
            side /= np.linalg.norm(side)
            R = np.stack([side, along, np.cross(side, along)], 1)
            wrist = p(.184, .541, 0) if f else p(.212, .52, -.004)
            m = bones == J.index('grip' + k)
            part[m] = bind[m, :3] @ R.T + w[m] * (wrist + R @ np.array([0, .09, 0]))
        self.rest = np.zeros((len(spans), 3))
        np.add.at(self.rest, owner, part)
        self.weight = np.zeros((len(spans), len(J)))
        np.add.at(self.weight, (owner, bones), w[:, 0])
        # Neighbours along the skin.
        n = len(self.rest)
        e = np.concatenate([self.tri[:, [0, 1]], self.tri[:, [1, 2]], self.tri[:, [2, 0]]])
        e = np.unique(np.sort(e, 1), axis=0)
        e = e[e[:, 0] != e[:, 1]]
        self.edges = e
        both = np.concatenate([e, e[:, ::-1]])
        a = coo_matrix((np.ones(len(both)), (both[:, 0], both[:, 1])), (n, n)).tocsr()
        self.mean = diags(1 / np.maximum(np.asarray(a.sum(1)).ravel(), 1)) @ a
        length = np.linalg.norm(self.rest[both[:, 0]] - self.rest[both[:, 1]], axis=1)
        self.graph = coo_matrix((length + 1e-9, (both[:, 0], both[:, 1])), (n, n)).tocsr()

    def even(self, x, passes):
        for _ in range(passes):
            x = .5 * x + .5 * (self.mean @ x)
        return x

    def normals(self):
        P, t = self.rest, self.tri
        c = np.cross(P[t[:, 1]] - P[t[:, 0]], P[t[:, 2]] - P[t[:, 0]])
        n = np.zeros_like(P)
        for i in range(3):
            np.add.at(n, t[:, i], c)
        return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)

    def areas(self, normal):
        """Which points belong to each muscle, from surface anatomy. Heights are shares of body height."""
        c, f, h = self.rest, self.sex == 'female', self.h
        W = lambda *names: sum(self.weight[:, self.joints.index(x)] for x in names)
        u, v, z = np.abs(c[:, 0]) / h, c[:, 1] / h, c[:, 2] / h
        out = np.sign(c[:, 0])
        nx, nz = normal[:, 0] * out, normal[:, 2]
        trunk, thigh = W('chest', 'pelvis') > .5, W('thighL', 'thighR') > .5
        t, front, lateral = np.zeros(len(c)), np.zeros(len(c)), np.zeros(len(c))
        for s, k in ((-1, 'L'), (1, 'R')):
            m = c[:, 0] * s > 0
            a, d = self.at['shoulder' + k], self.at['elbow' + k] - self.at['shoulder' + k]
            L = np.linalg.norm(d)
            d = d / L
            q = c[m] - a
            t[m] = q @ d / L
            r = q - np.outer(q @ d, d)
            o = np.array([s, 0, 0.]) - d * (d[0] * s)
            front[m], lateral[m] = r[:, 2], r @ (o / np.linalg.norm(o))
        ang = np.degrees(np.arctan2(front, lateral))
        near = W('upperL', 'upperR') > .12
        shoulders = near & (t > -.32) & (t < .47 - .0011 * np.abs(ang)) & (lateral > -.012) & (ang < 125)
        ribs = (v < (.742 if f else .735)) & (z < (.030 if f else .022)) | f & (v < .775) & (z < .008)
        knee = .035 * smoothstep(((.030 if f else .024) - np.abs(u - (.055 if f else .066))) / (.014 if f else .010))
        return {
            'chest': trunk & (nz > .05) & (v > .711) & (v < .815) & (z > -.02) & (u > .004) & ~ribs & ~shoulders,
            'shoulders': shoulders,
            'quads': thigh & (v > (.325 if f else .318) + knee) & (v < .515) & (nz > -.15) & ~((nx < -.45) & (v > .40)) & (z > -.028),
        }

    def grow(self):
        """Per muscle: how far each point moves (0 to 1), and one direction per point."""
        soft = self.even(self.normals(), 12)
        soft /= np.linalg.norm(soft, axis=1, keepdims=True)
        area = self.areas(soft)
        side = self.rest[:, 0] > 0
        amount = np.zeros((len(self.rest), len(MUSCLES)))
        # Colour covers the whole muscle, with a soft edge, also where it does not grow.
        paint = np.stack([smoothstep(self.even(area[m].astype(float), 5) * 1.6 - .3) for m in MUSCLES], 1)
        for i, name in enumerate(MUSCLES):
            for s in (False, True):
                inside = area[name] & (side == s)
                edge = np.nonzero(~inside & (self.mean @ inside.astype(float) > 0))[0]
                d = dijkstra(self.graph, indices=edge, min_only=True)
                d = np.where(inside, d, 0)
                top = np.percentile(d[inside], 97)
                # Strongest in the middle, nothing at the edge, flat at both ends.
                amount[:, i] += smoothstep(d / top)
            x = self.even(amount[:, i], 14)
            if name == 'chest' and self.sex == 'female':
                # The muscle lies behind the breast and shows above it: a stronger chest is a fuller
                # upper chest, never a bigger bust.
                x *= smoothstep((self.rest[:, 1] / self.h - .735) / .03)
                x = self.even(x, 6)
            if name == 'chest' and self.sex == 'male':
                # Fuller at the top than at the lower edge, or the side view droops.
                x *= .45 + .55 * smoothstep((self.rest[:, 1] / self.h - .715) / .045)
                x = self.even(x, 4)
            if name == 'chest':
                # Flat again before the collarbone, or the skin folds under it.
                # Slowly: a short fade makes a shelf in the side view.
                x *= 1 - smoothstep((self.rest[:, 1] / self.h - .738) / .074)
                x = self.even(x, 6)
            amount[:, i] = x / x.max()
        # The push itself follows a much smoother skin, so lines between muscles stay lines
        # and small bumps are carried along instead of blown up.
        way = self.even(self.normals(), 40)
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        broad = self.even(self.normals(), 250)
        broad /= np.linalg.norm(broad, axis=1, keepdims=True)
        chest = smoothstep(amount[:, 0] / .3)[:, None]
        way = way * (1 - chest) + broad * chest
        # Shoulders grow outward, not up past the collarbone.
        up = way[:, 1] > 0
        way[up, 1] *= 1 - .7 * smoothstep(amount[up, 1] / .15)
        return amount, way, paint


def write(sex, scratch):
    b = Body(sex)
    amount, way, paint = b.grow()
    # Points in the order the triangles use them: neighbours in the file are neighbours on the skin,
    # which is what makes the differences small and the download short.
    order, seen = [], np.full(len(b.weld), -1)
    for i in b.faces.ravel():
        if seen[i] < 0:
            seen[i] = len(order)
            order.append(i)
    order = np.array(order)
    faces, uv, weld = seen[b.faces], b.uv[order], b.weld[order]
    skin, seen2 = [], np.full(len(b.rest), -1)
    for i in weld:
        if seen2[i] < 0:
            seen2[i] = len(skin)
            skin.append(i)
    skin = np.array(skin)
    weld = seen2[weld]
    P, amount, way, paint = b.rest[skin], amount[skin], way[skin], paint[skin]
    low, size = P.min(0), (P.max(0) - P.min(0)).max()
    q = np.round((P - low) / size * 16383).astype(int)          # a tenth of a millimetre
    uv = np.round(uv / 65535 * 4095).astype(int)                # a quarter of a picture point
    zig = lambda d: np.where(d < 0, -2 * d - 1, 2 * d).astype(np.uint32)

    def planes(x, bytes_=2):
        """Differences to the number before, low bytes first, then high bytes."""
        x = np.asarray(x).reshape(len(x), -1).astype(int)
        out = b''
        for k in range(x.shape[1]):
            d = zig(np.diff(x[:, k], prepend=0))
            assert d.max() < 256 ** bytes_
            for j in range(bytes_):
                out += ((d >> (8 * j)) & 255).astype(np.uint8).tobytes()
        return out
    # Triangles: how far each corner is behind the newest point so far.
    flat = faces.ravel()
    newest = np.maximum.accumulate(np.concatenate([[-1], flat[:-1]]))
    back = newest + 1 - flat
    newest_w = np.maximum.accumulate(np.concatenate([[-1], weld[:-1]]))
    back_w = newest_w + 1 - weld
    lohi = lambda x: (x & 255).astype(np.uint8).tobytes() + (x >> 8).astype(np.uint8).tobytes()
    a8 = np.round(amount * 255).astype(np.uint8)
    d8 = np.round(way * 127).astype(np.int8)
    d8[a8.max(1) == 0] = 0
    parts = dict(faces=lohi(back), weld=lohi(back_w), points=planes(q), uv=planes(uv),
                 amount=a8.T.tobytes(), way=d8.T.tobytes(),
                 paint=np.round(paint * 255).astype(np.uint8).T.tobytes())
    head = dict(points=len(P), drawn=len(weld), faces=len(faces), low=low.round(5).tolist(), step=size / 16383,
                muscles=MUSCLES, full=[FULL[sex][m] for m in MUSCLES], order=list(parts), bytes=[len(v) for v in parts.values()])
    text = json.dumps(head, separators=(',', ':')).encode()
    data = struct.pack('<I', len(text)) + text + b''.join(parts.values())
    (OUT / f'{sex}.bin').write_bytes(data)
    im = Image.open(ROOT / f'exercise-3d/skins/{sex}.jpg').convert('L').resize((1024, 1024), Image.LANCZOS)
    im.convert('RGB').save(OUT / f'{sex}.webp', quality=72, method=6)
    if scratch:
        Image.open(OUT / f'{sex}.webp').convert('L').save(Path(scratch) / f'{sex}.pgm')
    import gzip
    print(sex, len(P), 'points', len(faces), 'triangles', len(data), 'bytes,', len(gzip.compress(data, 6)), 'gzipped, picture',
          (OUT / f'{sex}.webp').stat().st_size, [int((amount[:, i] > .02).sum()) for i in range(3)])


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True)
    for sex in ('male', 'female'):
        write(sex, sys.argv[1] if len(sys.argv) > 1 else None)
