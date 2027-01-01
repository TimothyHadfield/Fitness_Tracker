"""Builds the muscle bodies of strength-figure/ (the Strength figure test page).

    python tools/strength-figure/build.py <scratch folder> [male|female]
    then: node tools/strength-figure/bundle.mjs <folder with node_modules/three and esbuild>

Reads the bodies the app already ships (exercise-3d/rigs, exercise-3d/skins) and writes, per sex:
  <sex>.bin        the smallest body, the way to the biggest one, and how much each muscle decides
  <sex>.webp       the skin picture at 1024 px, one grey channel
  <sex>-areas.webp which muscle section each spot belongs to (areas.py), three channels
Sizes come from measured people (sizes.py). Needs numpy, scipy and Pillow.

The bodies are from github.com/cihataykas/talktofit-3d-exercises (MIT), changed.
"""
import json, struct, sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix, diags
from scipy.sparse.csgraph import dijkstra
from scipy.ndimage import distance_transform_edt
import areas
from sizes import Sizer, NAMES, GIRTHS

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'strength-figure'
MUSCLES = ['chest', 'shoulders', 'quads']
GROUP = {'chest': (0, 1), 'shoulders': (2, 3, 4), 'quads': (5, 6, 7)}   # areas.SECTIONS
# Sections that touch are in different channels; the height and the `arm` number tell the rest.
CHANNEL = [0, 1, 2, 0, 1, 0, 1, 2]
SOFT = {'low': .95, 'high': .25}     # how far the bulges are levelled out
PICTURE = 1024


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

    def sizer(self):
        W = lambda *k: self.weight[:, [self.joints.index(x) for x in k]].sum(1)
        arm = {k: W('upper' + k, 'fore0' + k, 'fore1' + k, 'fore2' + k, 'grip' + k) for k in 'LR'}
        leg = {k: W('thigh' + k, 'shin' + k, 'foot' + k) for k in 'LR'}
        at = dict(self.at)
        for k in 'LR':
            at['wrist' + k] = self.rest[np.minimum(W('grip' + k), W('fore2' + k)) > .25].mean(0)
        return Sizer(self.rest, self.tri, self.sex, arm, leg, at, self.even)


def areas_picture(fine, label):
    """Smooth section weights, one channel per CHANNEL, drawn into the skin picture's layout."""
    share = fine.even(np.eye(areas.REST + 1)[label], 10)[:, :areas.REST]
    three = np.stack([share[:, [i for i, c in enumerate(CHANNEL) if c == k]].sum(1) for k in range(3)], 1)
    n = PICTURE
    w = np.array([(a, b, 6 - a - b) for a in range(7) for b in range(7 - a)]) / 6
    total, count = np.zeros((n * n, 3)), np.zeros(n * n)
    # Only where muscle is near: other parts of the body share bits of the same picture.
    close = fine.even((share.sum(1) > 0).astype(float), 8) > 0
    for part in np.array_split(fine.faces[close[fine.weld[fine.faces]].any(1)], 12):
        uv = np.einsum('kc,tcd->tkd', w, fine.uv[part]).reshape(-1, 2)
        v = np.einsum('kc,tcd->tkd', w, three[fine.weld[part]]).reshape(-1, 3)
        at = np.clip((uv[:, 1] * n).astype(int), 0, n - 1) * n + np.clip((uv[:, 0] * n).astype(int), 0, n - 1)
        count += np.bincount(at, minlength=n * n)
        for c in range(3):
            total[:, c] += np.bincount(at, v[:, c], n * n)
    out = total / np.maximum(count, 1)[:, None]
    # Past the edge of each piece the nearest value goes on for 8 points, or its seams would show.
    far, (y, x) = distance_transform_edt(count.reshape(n, n) == 0, return_indices=True)
    out = out.reshape(n, n, 3)[y, x] * (far < 8)[..., None]
    return np.round(out * 255).astype(np.uint8)


def make(sex):
    b = Body(sex)
    sizer = b.sizer()
    low, _, got_low = sizer.fit('low', SOFT['low'])
    high, _, got_high = sizer.fit('high', SOFT['high'])
    picture = np.asarray(Image.open(ROOT / f'exercise-3d/skins/{sex}.jpg').convert('L')).astype(float) / 255
    fine, label, _ = areas.sections(b, picture)
    mine = np.full(len(b.rest), areas.REST)
    mine[b.weld] = label[fine.weld[:len(b.weld)]]
    way = high - low
    y, front = b.rest[:, 1] / b.h, b.rest[:, 2]
    if sex == 'female':
        # Breasts are not muscle: they ride on the ribs and do not get bigger.
        bust = (y > .69) & (y < .763) & (np.abs(b.rest[:, 0]) < .1 * b.h) & (front > .01) & (sizer.trunk > .5)
        k = b.even(bust.astype(float), 10)[:, None]
        way = way * (1 - .8 * k)
    # How much each muscle's own number moves a point. Muscles fade into their neighbours.
    share = np.stack([b.even(np.isin(mine, GROUP[m]).astype(float), 12) for m in MUSCLES], 1)
    near = lambda s: dijkstra(b.graph, indices=np.nonzero(np.isin(mine, s))[0], min_only=True)
    chest, side = near((0, 1)), near((3, 4))
    # Loose pieces nobody can reach count as chest; nothing is coloured there.
    reached = np.isfinite(chest) & np.isfinite(side)
    arm = np.zeros(len(chest))
    arm[reached] = (chest[reached] / np.maximum(chest + side, 1e-6)[reached]).clip(0, 1)
    table = {n: [round(float(a), 1), round(float(c), 1)] for n, a, c in zip(NAMES, got_low, got_high)}
    return b, low, way, share, arm, areas_picture(fine, label), table, sizer.joints


def pack(path, faces, weld, uv, start, way, share, arm, more):
    """One body file: drawn corners (weld, uv), skin points (start, way, share, arm), triangles."""
    # Points in the order the triangles use them: neighbours in the file are neighbours on the skin,
    # which is what makes the differences small and the download short.
    order, seen = [], np.full(len(weld), -1)
    for i in faces.ravel():
        if seen[i] < 0:
            seen[i] = len(order)
            order.append(i)
    order = np.array(order)
    faces, uv, weld = seen[faces], uv[order], weld[order]
    skin, seen2 = [], np.full(len(start), -1)
    for i in weld:
        if seen2[i] < 0:
            seen2[i] = len(skin)
            skin.append(i)
    skin = np.array(skin)
    weld = seen2[weld]
    P, way, share, arm = start[skin], way[skin], share[skin], arm[skin]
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
    parts = dict(faces=lohi(back), weld=lohi(back_w), points=planes(q), uv=planes(uv),
                 way=planes(np.round(way / size * 16383)), share=np.round(share * 255).astype(np.uint8).T.tobytes(),
                 arm=np.round(arm * 255).astype(np.uint8).tobytes())
    head = dict(points=len(P), drawn=len(weld), faces=len(faces), low=low.round(5).tolist(), step=size / 16383,
                muscles=MUSCLES, **more, order=list(parts), bytes=[len(v) for v in parts.values()])
    text = json.dumps(head, separators=(',', ':')).encode()
    data = struct.pack('<I', len(text)) + text + b''.join(parts.values())
    path.write_bytes(data)
    return len(data)


def write(sex, scratch):
    b, start, way, share, arm, picture, table, joints = make(sex)
    size = pack(OUT / f'{sex}.bin', b.faces, b.weld, b.uv, start, way, share, arm,
                dict(girths=table, joints={k: np.round(v, 4).tolist() for k, v in joints.items()}))
    im = Image.open(ROOT / f'exercise-3d/skins/{sex}.jpg').convert('L').resize((1024, 1024), Image.LANCZOS)
    im.convert('RGB').save(OUT / f'{sex}.webp', quality=72, method=6)
    Image.fromarray(picture).save(OUT / f'{sex}-areas.webp', lossless=True, method=6)
    if scratch:
        Image.open(OUT / f'{sex}.webp').convert('L').save(Path(scratch) / f'{sex}.pgm')
    print(sex, size, 'bytes, picture', (OUT / f'{sex}.webp').stat().st_size, 'areas', (OUT / f'{sex}-areas.webp').stat().st_size,
          '\n ', table, '\n  furthest', round(float(np.linalg.norm(way, axis=1).max() * 100), 1), 'cm')


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True)
    for sex in sys.argv[2:] or ('male', 'female'):
        write(sex, sys.argv[1] if len(sys.argv) > 1 else None)
