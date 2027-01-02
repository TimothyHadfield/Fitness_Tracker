"""Builds the skin look of strength-figure/: real-looking people at the same measured sizes.

    python tools/strength-figure/skin.py <MakeHuman files> [male|female]

Body, skin pictures, hair, eyes, brows and lashes are MakeHuman's own (makehumancommunity.org, CC0).
The bodies stand like the muscle bodies, get the sizes of sizes.py, and wear plain training clothes
that are painted into the skin picture here: there is nothing underneath.
Writes <sex>-skin.bin, <sex>-skin.webp (body) and <sex>-hair.webp (hair, eyes, brows, lashes).
"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter, zoom
from scipy.sparse import coo_matrix, diags
from scipy.spatial import cKDTree
import build, shape
from sizes import Sizer, NAMES, GIRTHS

SIZE = 1536
EFFORT = 6      # of the picture files: 0 for a quick draft
HEIGHT = {'male': 1.82, 'female': 1.71}
HAIR = {'male': 'short02', 'female': 'ponytail01'}
# Where each picture sits in <sex>-hair.webp: left, top, side, as shares.
ATLAS = {'hair': (0, 0, .5), 'eye': (.5, 0, .25), 'brow': (.75, 0, .25), 'lash': (.5, .5, .25)}
CLOTH = {'male': (38, 44, 54), 'female': (38, 44, 54)}


def obj(path):
    V, VT, faces, group, g = [], [], [], [], ''
    for line in open(path, encoding='utf8'):
        p = line.split()
        if not p: continue
        if p[0] == 'v': V.append([float(x) for x in p[1:4]])
        elif p[0] == 'vt': VT.append([float(x) for x in p[1:3]])
        elif p[0] == 'g': g = p[1]
        elif p[0] == 'f':
            q = [[int(x or 0) - 1 for x in c.split('/')[:2]] for c in p[1:]]
            for k in range(1, len(q) - 1):
                faces.append([q[0], q[k], q[k + 1]])
                group.append(g)
    return np.array(V), np.array(VT), np.array(faces), np.array(group)


class Human:
    def __init__(self, folder, sex):
        self.dir, self.sex = Path(folder), sex
        self.V, self.VT, self.F, self.G = obj(self.dir / 'mh/base.obj')
        self.body = self.F[self.G == 'body']
        w = json.loads((self.dir / 'mh/weights.json').read_text())['weights']
        self.w = lambda *names: sum(self._w(w[n]) for n in names)

    def _w(self, pairs):
        out = np.zeros(len(self.V))
        for i, x in pairs: out[i] = x
        return out

    def target(self, name):
        d = np.zeros_like(self.V)
        for line in open(self.dir / f'mh/{name}.target'):
            p = line.split()
            if len(p) == 4 and p[0] != '#': d[int(p[0])] += [float(x) for x in p[1:]]
        return d

    def joint(self, V, name):
        return V[np.unique(self.F[self.G == 'joint-' + name][..., 0])].mean(0)

    def proxy(self, V, path):
        """Hair, eyes and so on ride on three points of the body each."""
        scale, rows, on = {}, [], False
        for line in open(path.with_suffix('.mhclo'), encoding='utf8'):
            p = line.split()
            if not p: continue
            if p[0] in ('x_scale', 'y_scale', 'z_scale'):
                scale['xyz'.index(p[0][0])] = abs(V[int(p[1])] - V[int(p[2])])['xyz'.index(p[0][0])] / float(p[3])
            elif p[0] == 'verts': on = True
            elif p[0][0] == '#': continue
            elif on and p[0].lstrip('-').isdigit():
                rows.append([float(x) for x in p] if len(p) >= 9 else [float(p[0])] * 3 + [1, 0, 0, 0, 0, 0])
            elif on and rows: break
        r = np.array([x[:9] for x in rows])
        at = sum(V[r[:, k].astype(int)] * r[:, 3 + k:4 + k] for k in range(3))
        return at + r[:, 6:9] * [scale.get(k, 1) for k in range(3)]


def turn(P, w, centre, a, b):
    """Turns the points round `centre` so direction a becomes b, as much as they belong (w)."""
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    axis = np.cross(a, b)
    s = np.linalg.norm(axis)
    if s < 1e-6: return P
    axis, angle = axis / s, np.arctan2(s, a @ b) * np.clip(w, 0, 1)
    d = P - centre
    c, s = np.cos(angle)[:, None], np.sin(angle)[:, None]
    return centre + d * c + np.cross(axis, d) * s + axis * (d @ axis)[:, None] * (1 - c)


def stand(h, V, like):
    """Same height and the same arms as the muscle body."""
    used = np.unique(h.body[..., 0])
    low, high = V[used, 1].min(), V[used, 1].max()
    V = (V - [0, low, V[used, 2].mean()]) * HEIGHT[h.sex] / (high - low)
    for k, s in (('L', 'L'), ('R', 'R')):
        # MakeHuman's left is on +x, the muscle body's left on -x.
        side = {'L': 'R', 'R': 'L'}[k]
        arm = h.w('upperarm01.' + k, 'upperarm02.' + k, 'lowerarm01.' + k, 'lowerarm02.' + k, 'wrist.' + k,
                  *[f'metacarpal{i}.{k}' for i in range(1, 5)], *[f'finger{i}-{j}.{k}' for i in range(1, 6) for j in range(1, 4)])
        fore = arm - h.w('upperarm01.' + k, 'upperarm02.' + k)
        a, e, w = (h.joint(V, f'{s.lower()}-{n}') for n in ('shoulder', 'elbow', 'hand'))
        part = arm + h.w('shoulder01.' + k) * .5
        V = turn(V, part, a, e - a, like['elbow' + side] - like['shoulder' + side])
        e, w = h.joint(V, f'{s.lower()}-elbow'), h.joint(V, f'{s.lower()}-hand')
        V = turn(V, fore, e, w - e, like['wrist' + side] - like['elbow' + side])
    return V


def clothes(sex, P, h, arm):
    """How deep inside the clothes a point is, in metres (negative: bare skin)."""
    x, y, z = np.abs(P[:, 0]), P[:, 1], P[:, 2]
    bare = (.45 - arm) * .12
    shorts = np.minimum((.575 if sex == 'male' else .6) * h - y, y - (.385 if sex == 'male' else .425) * h)
    shorts = np.minimum(shorts, bare)
    if sex == 'male': return shorts
    # A training top: a round neck, wide straps over the shoulders, covered back.
    neck = (np.hypot(x / (.05 * h), (y - .865 * h) / (.09 + .005 * np.clip(z / .03, -1, 1)) * h) - 1) * .05 * h
    t = np.clip((y - .71 * h) / (.055 * h), 0, 1)
    side = .1 * h - .023 * h * t * t * (3 - 2 * t) - x
    return np.maximum(shorts, np.minimum.reduce([y - .675 * h, .86 * h - y, neck, side, (.5 - arm) * .12 + .3 * np.clip((y / h - .755) / .03, 0, 1)]))


def no_nipples(Q, P, T, h, sex):
    """The woman's top and the man's chest go on smoothly where MakeHuman's body has a nipple. `Q`: the points before
    anything was wrapped, which tell who lies beside whom; `P`: the finished ones."""
    out = P.copy()
    for s in (-1, 1):
        x, y = s * Q[:, 0] / h, Q[:, 1] / h
        here = (x > .025) & (x < .1) & (y > .67) & (y < .77) & (Q[:, 2] > 0)
        # The woman's is the foremost point; the man's is where the points are closest together.
        front = Q[:, 2] if sex == 'female' else -cKDTree(Q).query(Q, k=30)[0][:, -1]
        tip = np.where(here, front, -np.inf).argmax()
        size = .024 if sex == 'female' else .013
        d = (Q - Q[tip]) / h
        ahead = np.array([s * .35, 0, .94])
        u = np.cross(ahead, [0, 1, 0])
        at = np.stack([d @ u, d[:, 1]], 1)
        far = np.where((d @ ahead > -.05) & (np.linalg.norm(d, axis=1) < .07), np.linalg.norm(at, axis=1), 9)
        me = np.nonzero(far < size)[0]
        out[me] = shape.patch(shape.spread(T, at * 10, me), P, (far > size) & (far < 1.75 * size), me, .001)
    return out


def normals(P, T):
    c = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
    n = np.zeros_like(P)
    for i in range(3): np.add.at(n, T[:, i], c)
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


def soften(x, P, T, use, reach=.055):
    """Averages over a few centimetres of skin, however close together its points are."""
    size = np.linalg.norm(np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]]), axis=1)
    area = np.bincount(T.ravel(), np.repeat(size, 3), len(P)) * use
    near = cKDTree(P).sparse_distance_matrix(cKDTree(P), 2.5 * reach, output_type='coo_matrix')
    w = coo_matrix((np.exp(-.5 * (near.data / reach) ** 2) * area[near.col], (near.row, near.col)), near.shape).tocsr()
    w = w + diags(area + 1e-12)
    return (w @ x) / np.asarray(w.sum(1))


def wrap(P, T, even, free, M, Mn, passes):
    """Lays the skin on the muscle body: big moves first, then finer and finer ones."""
    tree = cKDTree(M)
    for k in passes:
        n = normals(P, T)
        far, i = tree.query(P, k=12)
        ok = (Mn[i] * n[:, None]).sum(2) > .45
        w = ok / (far + .002) ** 2
        total = w.sum(1)
        to = ((M[i] - P[:, None]) * w[..., None]).sum(1) / np.maximum(total, 1e-9)[:, None]
        good = ((total > 0) & (far[:, 0] < .07)).astype(float)
        # Mostly straight in or out, so the skin does not slide.
        to = n * (to * n).sum(1, keepdims=True) * good[:, None]
        step = even(to, k) / np.maximum(even(good, k), .05)[:, None]
        P = P + step * free[:, None]
    return P


def legs_over(P, leg, M, mleg):
    """Moves each leg sideways, height by height, over the muscle body's leg."""
    out = P.copy()
    for side, m in zip(leg, mleg):
        ys = np.linspace(.03, .47, 23) * P[:, 1].max()
        shift = []
        for y in ys:
            a, b = (q[(w > .6) & (abs(q[:, 1] - y) < .02)] for q, w in ((P, side), (M, m)))
            shift.append((b.min(0) + b.max(0) - a.min(0) - a.max(0)) / 2 if len(a) and len(b) else [np.nan] * 3)
        shift = np.array(shift)
        for c in (0, 2):
            ok = np.isfinite(shift[:, c])
            out[:, c] += side * np.interp(P[:, 1], ys[ok], np.convolve(np.pad(shift[ok, c], 2, 'edge'), np.ones(5) / 5, 'valid'))
    return out


def trunk_over(V, body, arms, legs, M, mlimbs):
    """Moves trunk, neck and head forward or back, height by height, over the muscle body's."""
    h = V[body, 1].max()
    ys = np.linspace(.5, .86, 25) * h
    shift = []
    for y in ys:
        a = V[body][((arms + legs)[body] < .3) & (abs(V[body, 1] - y) < .012 * h), 2]
        b = M[(mlimbs < .3) & (abs(M[:, 1] - y) < .012 * h), 2]
        shift.append((b.min() + b.max() - a.min() - a.max()) / 2)
    shift = np.convolve(np.pad(shift, 4, 'edge'), np.ones(9) / 9, 'valid')
    print('  trunk moved', (shift[::4] * 100).round(1), 'cm')
    out = V.copy()
    out[:, 2] += np.interp(V[:, 1], ys, shift) * np.clip(1 - arms - legs, 0, 1)
    return out


def make(folder, sex):
    h = Human(folder, sex)
    b, start, way, share, *_ = build.make(sex)
    sizer = b.sizer()
    used = np.unique(h.body[..., 0])
    index = np.full(len(h.V), -1)
    index[used] = np.arange(len(used))
    T = index[h.body[..., 0]]
    e = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)
    both = np.concatenate([e, e[:, ::-1]])
    a = coo_matrix((np.ones(len(both)), both.T), (len(used),) * 2).tocsr()
    mean = diags(1 / np.maximum(np.asarray(a.sum(1)).ravel(), 1)) @ a

    def even(x, passes):
        for _ in range(passes): x = .5 * x + .5 * (mean @ x)
        return x
    def level(P, passes, free=1):
        """Evens out without shrinking: each step is followed by one the other way."""
        for _ in range(passes):
            for step in (.5, -.53): P = P + step * (mean @ P - P) * free
        return P
    sides = (('R', 'L'), ('L', 'R'))       # ours, MakeHuman's
    hands = {k: ['wrist.' + k] + [f'metacarpal{i}.{k}' for i in range(1, 5)] + [f'finger{i}-{j}.{k}' for i in range(1, 6) for j in range(1, 4)] for _, k in sides}
    arms = {s: h.w('upperarm01.' + k, 'upperarm02.' + k, 'lowerarm01.' + k, 'lowerarm02.' + k, *hands[k]) for s, k in sides}
    feet = {k: ['foot.' + k] + [f'toe{i}-{j}.{k}' for i in range(1, 6) for j in range(1, 4) if (i, j) != (1, 3)] for _, k in sides}
    legs = {s: h.w('upperleg01.' + k, 'upperleg02.' + k, 'lowerleg01.' + k, 'lowerleg02.' + k, *feet[k]) for s, k in sides}
    V = h.V + h.target(f'caucasian-{sex}-young') + .6 * h.target(f'{sex}-average-average') + .4 * h.target(f'{sex}-max-average')
    V = stand(h, V, sizer.joints)
    W = lambda *k: b.weight[:, [b.joints.index(x) for x in k]].sum(1)
    V = trunk_over(V, used, arms['L'] + arms['R'], legs['L'] + legs['R'], start,
                   sum(W(*[n + k for n in ('upper', 'fore0', 'fore1', 'fore2', 'grip', 'thigh', 'shin', 'foot')]) for k in 'LR'))
    plain = V[used]
    P = legs_over(V[used], [legs[k][used] for k in 'LR'], start, [W('thigh' + k, 'shin' + k, 'foot' + k) for k in 'LR'])
    # Head, hands and feet stay MakeHuman's own.
    fixed = sum(h.w(*hands[k], *feet[k]) for _, k in sides)[used]
    height = HEIGHT[sex]
    free = np.clip(1 - fixed, 0, 1) * np.clip((.875 * height - P[:, 1]) / (.05 * height), 0, 1)
    for k in 'LR':
        t, _ = Sizer.chain(P, *(np.asarray(sizer.joints[n + k], float) for n in ('shoulder', 'elbow', 'wrist')))
        free = free * (1 - arms[k][used] * np.clip((t - 1.45) / .4, 0, 1))
    free = even(free, 6)
    arm = (arms['L'] + arms['R'])[used]
    J = sizer.joints
    out, tables = {}, {}
    low = None
    for end, M, passes, soft in (('low', start, (60, 45, 30, 20, 14, 10, 7, 5, 5, 4, 3, 3), 8), ('high', start + way, (6, 4, 3, 2), 4)):
        # Skin does not go into every groove between muscles.
        for _ in range(30 if end == 'low' else 15):
            for step in (.5, -.53): M = M + step * (b.mean @ M - M)
        Mn = normals(M, b.tri)
        if low is not None:
            far, i = cKDTree(start).query(low, k=6)
            w = 1 / (far + .003) ** 2
            P = low + even((way[i] * w[..., None]).sum(1) / w.sum(1, keepdims=True), 1)
        P = wrap(P, T, even, free, M, Mn, passes)
        # Skin and the thin fat under it round off the muscle shapes.
        P = level(P, soft, free[:, None])
        # Back to the muscle body's measured size, without its fine grooves.
        P = wrap(P, T, even, free, M, Mn, (9, 9, 9, 9))
        # What the evening took off the limbs comes back, by tape measure.
        body = Sizer(P, T, sex, {k: v[used] for k, v in arms.items()}, {k: v[used] for k, v in legs.items()}, J, even)
        limbs, f = [NAMES.index(n) for n in ('arm', 'forearm', 'thigh', 'calf')], np.ones(len(NAMES))
        for _ in range(4): f[limbs] *= (np.array(GIRTHS[sex, end], float) / body.measure(body.bend(f, 0)))[limbs]
        P = body.bend(f, 0)
        if low is None: low = P
        out[end], tables[end] = P, body.measure(P)
    near = cKDTree(start).query(low, k=6)[1]
    share = build.fade(low, share[near].mean(1))
    cloth = clothes(sex, low, height, arm)
    inside = even(np.clip(cloth / .012, 0, 1), 2)[:, None]
    for end, P in out.items():
        # Cloth bridges the hollows and hides what is under it: shorts a little, a training top fully.
        flat = soften(P, P, T, arm < .5)
        n = normals(flat, T)
        lift = soften(np.maximum(((P - flat) * n).sum(1), 0)[:, None], P, T, arm < .5)
        top = np.clip((P[:, 1] / height - .63) / .03, 0, 1)[:, None]
        flat = level(P, 14) * (1 - top) + (flat + n * lift * 1.5) * top
        P = P + (flat - P) * inside
        P = no_nipples(plain, P, T, height, sex)
        full = V.copy()
        full[used] = P + normals(P, T) * .003 * inside
        # Eyes, hair and the rest follow the points of the head.
        out[end] = full
    return h, used, T, out, tables, (low, arm), share


def one_tone(h, skin):
    """Legs and arms as light as the trunk: the picture has them much redder."""
    limb = np.zeros(len(h.V))
    for k in 'LR': limb += h.w(*[f'{n}.{k}' for n in ('upperleg01', 'upperleg02', 'lowerleg01', 'lowerleg02', 'upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02')])
    n = skin.shape[0] // 6
    at = np.clip((h.VT[h.body[..., 1]].mean(1) * [1, -1] + [0, 1]) * n, 0, n - 1).astype(int)
    def spread(v, r):
        a, c = (gaussian_filter(np.bincount(at[:, 1] * n + at[:, 0], x, n * n).reshape(n, n), r) for x in (v, np.ones(len(at))))
        return np.where(c > 1e-7, a / np.maximum(c, 1e-7), 0)
    amount = spread(np.clip(limb[h.body[..., 0]].mean(1), 0, 1), n / 60)[..., None]
    trunk = np.zeros(len(h.V)) + h.w('spine02', 'spine03', 'spine04')
    k = 6 * at[trunk[h.body[..., 0]].mean(1) > .8]
    goal = np.median(skin[k[:, 1], k[:, 0]], 0)
    small = skin.reshape(n, 6, n, 6, 3).mean((1, 3))
    wide = np.stack([gaussian_filter(small[..., c], n / 40) for c in range(3)], -1)
    change = 1 + .8 * amount * (goal / np.maximum(wide, 40) - 1)
    return skin * np.stack([zoom(change[..., c], 6, order=1) for c in range(3)], -1)


def body_picture(h, used, worn, sex):
    """The skin picture with the clothes painted in."""
    im = Image.open(h.dir / f'assets/skins/young_caucasian_{sex}2/young_lightskinned_{sex}_diffuse2.png').convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)
    skin = np.asarray(im).astype(float)
    skin = one_tone(h, skin)
    full = np.zeros((len(h.V), 4))
    full[used] = np.column_stack(worn)
    rough = np.full(len(h.V), -1.)
    rough[used] = clothes(sex, worn[0], HEIGHT[sex], worn[1])
    w = np.array([(a, b, 24 - a - b) for a in range(25) for b in range(25 - a)]) / 24
    total, count = np.zeros(SIZE * SIZE), np.zeros(SIZE * SIZE)
    near = rough[h.body[..., 0]].max(1) > -.05
    for part in np.array_split(h.body[near], 8):
        uv = np.einsum('kc,tcd->tkd', w, h.VT[part[..., 1]]).reshape(-1, 2)
        # Where each picture point is on the body: the hems come out as clean curves.
        q = np.einsum('kc,tcd->tkd', w, full[part[..., 0]]).reshape(-1, 4)
        d = clothes(sex, q[:, :3], HEIGHT[sex], q[:, 3])
        at = np.clip(((1 - uv[:, 1]) * SIZE).astype(int), 0, SIZE - 1) * SIZE + np.clip((uv[:, 0] * SIZE).astype(int), 0, SIZE - 1)
        total += np.bincount(at, d, SIZE * SIZE)
        count += np.bincount(at, minlength=SIZE * SIZE)
    deep = (total / np.maximum(count, 1)).reshape(SIZE, SIZE)
    far, (y, x) = distance_transform_edt(count.reshape(SIZE, SIZE) == 0, return_indices=True)
    deep = np.where(far < 12, deep[y, x], -1)
    cover = np.clip(deep / .0012 + .5, 0, 1)[..., None]
    rng = np.random.default_rng(1)
    weave = gaussian_filter(rng.normal(size=(SIZE, SIZE)), .7) * 5
    seam = np.exp(-((deep - .012) / .0012) ** 2) * 16
    cloth_ = np.array(CLOTH[sex], float) + (weave - seam)[..., None]
    shade = (1 - .25 * np.exp(-np.clip(-deep, 0, 1) / .004))[..., None]      # a soft shadow where skin meets cloth
    return Image.fromarray(np.clip(skin * shade * (1 - cover) + cloth_ * cover, 0, 255).astype(np.uint8))


def bleed(im):
    """Hair colour goes on under the see-through parts, so no fringe shows at the edges."""
    a = np.asarray(im).copy()
    y, x = distance_transform_edt(a[..., 3] < 128, return_distances=False, return_indices=True)
    a[..., :3] = a[y, x, :3]
    return Image.fromarray(a)


def write(folder, sex):
    h, used, T, out, tables, cloth, share = make(folder, sex)
    low, high = out['low'], out['high']
    P, W = [low[used]], [high[used] - low[used]]
    S = [share]
    corner = {}
    key = h.body.reshape(-1, 2)
    pairs, inv = np.unique(key, axis=0, return_inverse=True)
    index = np.full(len(h.V), -1)
    index[used] = np.arange(len(used))
    weld, uv = [index[pairs[:, 0]]], [h.VT[pairs[:, 1]] * [1, -1] + [0, 1]]
    faces, count = [inv.reshape(-1, 3)], [len(T)]
    sheet = Image.new('RGBA', (1024, 1024))
    parts = [('hair', f'assets/hair/{HAIR[sex]}/{HAIR[sex]}', f'assets/hair/{HAIR[sex]}/{HAIR[sex]}_diffuse.png'),
             ('eye', 'assets/eyes/low-poly/low-poly', 'assets/eyes/materials/brown_eye.png'),
             ('brow', 'assets/eyebrows/eyebrow001/eyebrow001', 'assets/eyebrows/eyebrow001/eyebrow001.png'),
             ('lash', 'assets/eyelashes/eyelashes01/eyelashes01', 'assets/eyelashes/eyelashes01/eyelashes01.png')]
    for name, model, picture in parts:
        _, VT, F, _ = obj((h.dir / model).with_suffix('.obj'))
        at = {k: h.proxy(V, h.dir / model) for k, V in out.items()}
        p0, n0 = sum(len(x) for x in P), sum(len(x) for x in weld)
        P.append(at['low']); W.append(at['high'] - at['low']); S.append(np.zeros((len(at['low']), 3)))
        pairs, inv = np.unique(F.reshape(-1, 2), axis=0, return_inverse=True)
        x, y, s = ATLAS[name]
        weld.append(pairs[:, 0] + p0)
        uv.append(np.clip(VT[pairs[:, 1]] * [1, -1] + [0, 1], .002, .998) * s + [x, y])
        faces.append(inv.reshape(-1, 3) + n0); count.append(len(F))
        im = Image.open(h.dir / picture).convert('RGBA')
        if name in ('brow', 'lash'): im = Image.merge('RGBA', [Image.new('L', im.size, c) for c in (62, 44, 34)] + [im.getchannel('A')])
        elif name == 'hair': im = bleed(im)
        im = im.resize((int(1024 * s),) * 2, Image.LANCZOS)
        sheet.paste(im, (int(1024 * x), int(1024 * y)))
    P, W, S = np.concatenate(P), np.concatenate(W), np.concatenate(S)
    uv = np.round(np.clip(np.concatenate(uv), 0, 1) * 65535).astype(int)
    table = {n: [round(float(a), 1), round(float(c), 1)] for n, a, c in zip(NAMES, tables['low'], tables['high'])}
    size = build.pack(build.OUT / f'{sex}-skin.bin', np.concatenate(faces), np.concatenate(weld), uv, P, W, S, np.zeros(len(P)),
                      dict(girths=table, body=count[0]))
    body_picture(h, used, cloth, sex).save(build.OUT / f'{sex}-skin.webp', quality=80, method=EFFORT)
    sheet.save(build.OUT / f'{sex}-hair.webp', quality=78, method=EFFORT)
    print(sex, 'skin', size, 'bytes, pictures', (build.OUT / f'{sex}-skin.webp').stat().st_size, (build.OUT / f'{sex}-hair.webp').stat().st_size, table,
          'furthest', round(float(np.linalg.norm(W, axis=1).max() * 100), 1), 'cm')


if __name__ == '__main__':
    for sex in sys.argv[2:] or ('male', 'female'):
        write(sys.argv[1], sex)
