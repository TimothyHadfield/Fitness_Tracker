"""The look of the two bodies, as opposed to their sizes: the outline of the trunk, a flat stomach,
rounded breasts as under a sports top, and no cords where skin lies over ligaments. The grooves
between the muscles of belly, flanks, lower back and seat are kept.

Everything here is a pick, by eye, inside what fit people look like. It only moves points: which
point belongs to which muscle (areas.py) is decided on the body before this.
Heights are shares of the body height, sizes are centimetres on a person of average height.
"""
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree
from scipy.interpolate import RBFInterpolator, PchipInterpolator, RegularGridInterpolator

# Half the width of trunk and hips, and how far the stomach is in front of the body's middle line.
WIDTH = {
    ('female', 'low'): [(.44, 18.0), (.47, 17.6), (.50, 16.9), (.53, 15.9), (.56, 14.6), (.59, 13.1), (.615, 12.2), (.635, 11.85), (.655, 11.85), (.68, 12.1), (.71, 12.1), (.74, 12.1), (.76, 12.0)],
    ('female', 'high'): [(.44, 19.2), (.47, 18.9), (.50, 18.1), (.53, 16.9), (.56, 15.5), (.59, 14.0), (.615, 13.0), (.635, 12.65), (.655, 12.75), (.68, 13.3), (.71, 13.9), (.74, 14.0), (.76, 13.7)],
    ('male', 'low'): [(.44, 18.7), (.47, 18.1), (.50, 17.2), (.53, 16.1), (.56, 15.0), (.59, 14.4), (.615, 14.1), (.635, 14.05), (.66, 14.25), (.69, 14.7), (.72, 15.0), (.75, 15.2), (.77, 15.4)],
    ('male', 'high'): [(.44, 21.0), (.47, 20.1), (.50, 18.9), (.53, 17.4), (.56, 16.0), (.59, 15.3), (.615, 14.85), (.635, 14.85), (.66, 16.2), (.69, 18.7), (.72, 20.0), (.75, 19.9), (.77, 18.9)],
}
FRONT = {
    ('female', 'low'): [(.50, 2.7), (.53, 4.0), (.56, 5.6), (.59, 7.1), (.62, 8.0), (.65, 8.5), (.68, 8.9), (.70, 8.9)],
    ('female', 'high'): [(.50, 2.9), (.53, 4.3), (.56, 6.0), (.59, 7.7), (.62, 8.7), (.65, 9.2), (.68, 9.6), (.70, 9.6)],
    ('male', 'low'): [(.50, 5.2), (.53, 6.3), (.56, 7.1), (.59, 8.1), (.62, 8.7), (.65, 9.1), (.68, 9.3), (.70, 9.1)],
    ('male', 'high'): [(.50, 5.8), (.53, 7.2), (.56, 8.6), (.59, 9.9), (.62, 10.6), (.65, 11.1), (.68, 11.4), (.70, 11.5)],
}
# The back beside the spine, behind that line.
BACK = {
    ('female', 'low'): [(.57, 10.4), (.59, 9.3), (.62, 8.6), (.65, 8.5), (.68, 9.0), (.71, 9.8)],
    ('female', 'high'): [(.57, 11.2), (.59, 10.1), (.62, 9.4), (.65, 9.4), (.68, 10.1), (.71, 11.2)],
    ('male', 'low'): [(.57, 9.1), (.59, 8.8), (.62, 8.9), (.65, 9.2), (.68, 9.5), (.71, 10.3)],
    ('male', 'high'): [(.57, 10.1), (.59, 9.6), (.62, 9.6), (.65, 10.4), (.68, 11.8), (.71, 13.6)],
}
# One breast: middle (degrees from straight ahead, height), reach to the sides in degrees, up and
# down as shares of the height, and how far it stands out in centimetres. HOLE: the same for the
# body file's own breast, which goes first.
BREAST = dict(side=32, y=.706, wide=25, up=.060, down=.039, out=2.5, even=.4)
HOLE = dict(side=36, y=.712, wide=33, up=.058, down=.045)
NIPPLES = [(-.0723, .7217), (.0748, .7217)]   # on the man's body file: across and height


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def curve(points, y):
    at, v = np.array(points).T
    return PchipInterpolator(at, v)(np.clip(y, at[0], at[-1]))


def cut(P, T, o, n):
    s = (P - o) @ n
    pts = []
    for a, b in ((0, 1), (1, 2), (2, 0)):
        i, j = T[:, a], T[:, b]
        m = (s[i] > 0) != (s[j] > 0)
        i, j = i[m], j[m]
        t = (s[i] / (s[i] - s[j]))[:, None]
        pts.append(P[i] + t * (P[j] - P[i]))
    return np.concatenate(pts)


def outline(z, P, end, cm):
    """`z`: the Sizer. Gives trunk and hips the width and the stomach the depth set above."""
    y, body = z.y, 1 - sum(z.arm.values())
    x, out = np.abs(P[:, 0]), P.copy()
    table = WIDTH[z.sex, end]
    first, last = table[0][0], table[-1][0]
    at = np.linspace(first, last, 34)
    skin = z.T[((body > .7) & z.main)[z.T].all(1)]
    half = np.array([np.abs(cut(P, skin, np.array([0, z.floor + q * z.h, 0]), np.array([0, 1., 0]))[:, 0]).max() for q in at])
    half = gaussian_filter1d(half, 2.5, mode='nearest')
    ratio = np.interp(y, at, curve(table, at) * cm / half) - 1
    ratio *= smoothstep((y - first + .02) / .05) * smoothstep((last + .03 - y) / .05)
    # Where the legs begin only the outside moves, not the inside of the thighs.
    legs = np.clip(x / np.interp(y, at, half), 0, 1) ** 2
    legs = legs + (1 - legs) * smoothstep((y - .50) / .05)
    out[:, 0] += z.even(P[:, 0] * ratio * legs * body, 4)
    cz = np.interp(y, *z.z)
    for s, table, near, mine in ((1, FRONT[z.sex, end], .02, z.trunk), (-1, BACK[z.sex, end], .03, body)):
        first, last = table[0][0], table[-1][0]
        at = np.linspace(first, last, 24)
        mid = (mine > .6) & (x < near * z.h) & z.main
        now = gaussian_filter1d([np.percentile(s * P[mid & (np.abs(y - q) < .01), 2], 97) for q in at], 2.5, mode='nearest')
        c = s * np.interp(at, *z.z)
        ratio = np.interp(y, at, (curve(table, at) * cm - c) / (now - c)) - 1
        ratio *= smoothstep((y - first + .02) / .05) * smoothstep((last + .03 - y) / .06)
        half = smoothstep(s * (P[:, 2] - cz) / (.03 * z.h))
        out[:, 2] += z.even((P[:, 2] - cz) * ratio * half * mine, 4)
    return out


def once(f):
    """These depend on the body file only, and every try at a size asks for them again."""
    def ask(z):
        if f.__name__ not in z.known: z.known[f.__name__] = f(z)
        return z.known[f.__name__]
    ask.__doc__ = f.__doc__
    return ask


@once
def cords(z):
    """Where a cord of ligament or collarbone stands out like a rope: 0 to 1, how much to level it."""
    y, body = z.y, 1 - sum(z.arm.values())
    edge = np.union1d(lips(z)[0], np.nonzero(~z.main)[0])
    far = cKDTree(z.P[edge]).query(z.P)[0] / z.h
    belt = smoothstep((.07 - far) / .055) * body * smoothstep((y - .49) / .04)
    collar = smoothstep((y - .79) / .015) * smoothstep((.85 - y) / .015)
    return belt, collar * .6


# How strong the muscle lines of belly, flanks, lower back and seat are, and how wide the strip along
# the cut is that stays without them (the ligament rope, and the line over the seat).
LINES = {'male': (1, .002, .010), 'female': (.85, .005, .010)}


@once
def lines(z):
    """Where the muscle lines stay although the surface is levelled: 0 to 1."""
    edge = np.union1d(lips(z)[0], np.nonzero(~z.main)[0])
    _, off, soft = LINES[z.sex]
    return z.even(smoothstep((cKDTree(z.P[edge]).query(z.P)[0] / z.h - off) / soft) * z.main, 3)


def normals(z, P):
    c = np.cross(P[z.T[:, 1]] - P[z.T[:, 0]], P[z.T[:, 2]] - P[z.T[:, 0]])
    n = np.empty_like(P)
    for i in range(3): n[:, i] = np.bincount(z.T.T.ravel(), np.tile(c[:, i], 3), len(P))
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


def relief(z, P):
    """How far each point is in front of or behind the surface around it: the grooves, and no bigger
    forms, or the outline would change."""
    flat = z.even(P, 14)
    far = ((P - flat) * normals(z, flat)).sum(1)
    return np.clip(far - z.even(far, 30), -.0035 * z.h, .0012 * z.h)


def between(z, P):
    """The soft shadow between and under the breasts, 0 to 1, for the grey picture. `P`: the finished body."""
    b = BREAST
    side = np.abs(np.degrees(np.arctan2(P[:, 0], P[:, 2] - np.interp(.72, *z.z))))
    y = (P[:, 1] - z.floor) / z.h
    r = np.hypot((side - b['side']) / b['wide'], np.where(y > b['y'], (y - b['y']) / b['up'], (y - b['y']) / b['down']))
    under = np.exp(-((r - 1.0) / .17) ** 2) * smoothstep((b['y'] - .008 - y) / .02) * smoothstep((72 - side) / 20)
    middle = .8 * np.exp(-(side / 8) ** 2) * smoothstep((y - .668) / .015) * smoothstep((.742 - y) / .03)
    return np.maximum(under, middle) * (z.trunk > .5)


def patch(at, far, ring, me, smoothing):
    """The surface around carried on over a hole: `far` at the points `me`, from the points `ring`."""
    ring = np.nonzero(ring)[0]
    ring = ring[np.linspace(0, len(ring) - 1, min(700, len(ring))).astype(int)]
    return RBFInterpolator(at[ring], far[ring], smoothing=smoothing, kernel='thin_plate_spline')(at[me])


def spread(T, at, me):
    """The points `me` of a flat piece of skin, each in the middle of its neighbours: no triangle can
    lie folded over another then. `at`: two numbers per point."""
    e = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)
    e = e[e[:, 0] != e[:, 1]]
    e = np.concatenate([e, e[:, ::-1]])
    e = e[np.isin(e[:, 0], me)]
    a = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), (len(at), len(at))).tocsr()
    a = (a.multiply(1 / np.maximum(np.asarray(a.sum(1)), 1))).tocsr()[me]
    out = at.copy()
    for _ in range(1500): out[me] = a @ out
    return out


def breasts(z, P, cm):
    """One smooth dome per side on the chest wall, softly joined to it. The wall under it is carried
    on from the skin around, and the points are spread evenly over it."""
    b = BREAST
    cz = np.interp(.72, *z.z)
    side = np.degrees(np.arctan2(P[:, 0], P[:, 2] - cz))
    far = np.hypot(P[:, 0], P[:, 2] - cz)
    skin = (z.trunk > .55) & (np.abs(side) < 85) & (z.y > .62) & (z.y < .82)

    def reach(side, y, b=b):
        v = np.where(y > b['y'], (y - b['y']) / b['up'], (y - b['y']) / b['down'])
        return np.hypot((np.abs(side) - b['side']) / b['wide'], v)
    at = np.stack([side / 57.3, z.y * 10], 1)
    r = reach(side, z.y, HOLE)
    free = (smoothstep((1.4 - r) / .4) * skin * smoothstep((z.trunk - .55) / .2))[:, None]
    # The same way in every size, and not where the chest muscle ends: its border keeps its place.
    if z.slide is None:
        still = free * smoothstep((.752 - z.y) / .02)[:, None]
        to = at
        for _ in range(250): to = to + .5 * still * (z.mean @ to - to)
        z.slide = to - at
    at = at + z.slide
    me = np.nonzero(free[:, 0] > 0)[0]
    side, y = at[:, 0] * 57.3, at[:, 1] / 10
    r = reach(side, y, HOLE)
    under = patch(at, far, skin & ((r > 1.1) | (np.abs(side) < 7)) & (r < 2.1) & (np.abs(side) < 78) & (y > .65) & (y < .80), me, b['even'])
    r = reach(side, y)
    q, up = np.clip(1 - r[me] ** 2.6, 0, 1), smoothstep((y[me] - b['y']) / .03 + .5)
    dome = b['out'] * cm * (up * q ** 1.5 + (1 - up) * q ** 1.3)
    mine = free[me, 0] ** .5
    new = far[me] + mine * (under - far[me])
    out = P.copy()
    a = np.radians(side[me])
    # Forward, and only a little to the side.
    out[me] = np.stack([new * np.sin(a) + .3 * mine * dome * np.sin(a), z.floor + y[me] * z.h, cz + new * np.cos(a) + mine * dome], 1)
    # The join is evened out; the middle is smooth as it is, and its points are too uneven for that.
    join = np.zeros(len(P))
    join[me] = smoothstep((r[me] - .55) / .3)
    return out + (z.even(out, 9) - out) * np.minimum(1, free * 1.5) * join[:, None]


def no_nipples(z, P):
    """The chest muscle goes on smoothly where the body file has a nipple. `P`: the points, or anything
    else known per point."""
    Q, y, out = z.P, z.y, P.copy()
    for side, high in NIPPLES:
        near = np.hypot(Q[:, 0] / z.h - side, y - high)
        front = np.where(near < .004, Q[:, 2], -np.inf).argmax()
        d = (Q - Q[front]) / z.h
        out_ = np.array([np.sign(side) * .5, -.15, .85])
        u = np.cross(out_, [0, 1, 0])
        u /= np.linalg.norm(u)
        flat = np.stack([d @ u, d @ np.cross(u, out_)], 1) * 10
        far = np.linalg.norm(d, axis=1)
        me = np.nonzero(far < .0145)[0]
        out[me] = patch(spread(z.T, flat, me), P, (far > .0145) & (far < .027), me, .001)
    return out


@once
def lips(z):
    """The body files are cut open along the groin and over the hip. Gives the points of the two
    edges of that cut, each with the nearest one across from it."""
    e = np.sort(np.concatenate([z.T[:, [0, 1]], z.T[:, [1, 2]], z.T[:, [2, 0]]]), 1)
    e, n = np.unique(e, axis=0, return_counts=True)
    e = e[(n == 1) & z.main[e[:, 0]] & ((z.y[e] > .502) & (z.y[e] < .63)).all(1)]
    at, e = np.unique(e, return_inverse=True)
    e = e.reshape(-1, 2)
    steps = dijkstra(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), (len(at), len(at))), directed=False, unweighted=True)
    far = np.linalg.norm(z.P[at][:, None] - z.P[at][None], axis=2)
    far[(steps < 3) | (far > .03 * z.h)] = np.inf
    to, me = far.argmin(1), np.arange(len(at))
    # Only real pairs: who is nearest to my nearest has to be me or next to me.
    ok = np.isfinite(far.min(1)) & (steps[me, to[to]] <= 1)
    return at[ok], at[to[ok]]


def hips(z, P, end, cm, much):
    """One even surface from the waist over the hips, by `much` (0 to 1): the distance from the body's
    middle line by direction and height, without what is smaller than a hand, in the outline above."""
    y, body = z.y, 1 - sum(z.arm.values())
    skin = z.T[((body > .7) & z.main)[z.T].all(1)]
    at, turn = np.linspace(.50, .69, 33), np.linspace(-np.pi, np.pi, 73)[:-1]
    far = []
    for q in at:
        c = cut(P, skin, np.array([0, z.floor + q * z.h, 0]), np.array([0, 1., 0]))
        x, d = np.abs(c[:, 0]), c[:, 2] - np.interp(q, *z.z)
        a, r = np.arctan2(x, d), np.hypot(x, d)
        bins = np.round(a / np.pi * 36).astype(int)
        r = np.array([r[bins == k].max() if (bins == k).any() else np.nan for k in range(37)])
        r = np.interp(np.arange(37), np.nonzero(np.isfinite(r))[0], r[np.isfinite(r)])
        far.append(np.concatenate([r[::-1][:36], r[:36]]))                       # left is right
    wave = np.fft.rfft(np.array(far), axis=1) * np.array([1, 1, 1, 1, .8, .5, .2] + [0] * 30)
    far = gaussian_filter1d(np.fft.irfft(wave, 72, axis=1), 2.2, axis=0, mode='nearest')
    c = np.interp(at, *z.z)
    wide = curve(WIDTH[z.sex, end], at) * cm / np.abs(far * np.sin(turn)).max(1)
    front = (curve(FRONT[z.sex, end], at) * cm - c) / far[:, 36]
    back = (curve(BACK[z.sex, end], at) * cm + c) / (far * -np.cos(turn))[:, :8].max(1)
    back = 1 + (back - 1) * smoothstep((at - .545) / .03)
    s = np.sin(turn) ** 2
    far = far * (wide[:, None] * s + np.where(np.cos(turn) > 0, front[:, None], back[:, None]) * (1 - s))
    far = np.concatenate([far, far[:, :1]], 1)
    cz = np.interp(y, *z.z)
    a, r = np.arctan2(P[:, 0], P[:, 2] - cz), np.hypot(P[:, 0], P[:, 2] - cz)
    new = RegularGridInterpolator((at, np.append(turn, np.pi)), far, method='cubic')(np.stack([np.clip((P[:, 1] - z.floor) / z.h, .50, .69), a], 1))
    # In front the groin keeps its form, and behind the seat.
    a = np.degrees(np.abs(a))
    much = much * smoothstep((a - 35) / 35) * smoothstep((145 - a) / 30)
    k = (1 + (new / np.maximum(r, 1e-6) - 1) * much * smoothstep((y - .535) / .045) * smoothstep((.69 - y) / .03))
    out = P.copy()
    out[:, 0] *= k
    out[:, 2] = cz + (P[:, 2] - cz) * k
    return out


def dress(z, P, end, cm):
    """All of it, on a body that already has its sizes."""
    belt, (edge, across) = cords(z)[0][:, None], lips(z)
    fine = relief(z, P) * belt[:, 0] * lines(z) * LINES[z.sex][0]

    keep = lines(z)[:, None]

    def level(P, passes):
        for i in range(passes):
            to = z.mean @ P
            to[edge] = (to[edge] + to[across]) / 2       # as if the cut were sewn up
            step = .5 * belt * (to - P)
            # In or out only, except along the cut: sideways would tear the lines in the picture.
            if i % 5 == 0: n = normals(z, z.even(P, 3))
            P = P + step - keep * (step - (step * n).sum(1, keepdims=True) * n)
        return P
    for _ in range(2):
        P = outline(z, P, end, cm)
        P = level(P, 40)
    P = level(hips(z, outline(z, P, end, cm), end, cm, belt[:, 0]), 12)
    P = P + fine[:, None] * normals(z, z.even(P, 10))
    P = breasts(z, P, cm) if z.sex == 'female' else no_nipples(z, P)
    # The rope in the woman's cut is a piece of its own: it goes just under the closed skin.
    rope = np.nonzero(~z.main)[0]
    if len(rope):
        cz = np.interp(z.y, *z.z)
        turn = lambda P: np.arctan2(P[:, 0], P[:, 2] - cz)
        a, far = turn(P), np.hypot(P[:, 0], P[:, 2] - cz)
        at = np.stack([np.sin(a), np.cos(a), P[:, 1] / z.h * 10], 1)
        near = cKDTree(P[rope]).query(P)[0] < .03 * z.h
        new = patch(at, far, near & z.main & (z.trunk > .3), rope, .01) - .7 * cm
        P[rope, 0], P[rope, 2] = new * np.sin(a[rope]), cz[rope] + new * np.cos(a[rope])
    for _ in range(3): P[edge] = (P[edge] + P[across]) / 2       # the cut is shut
    return P
