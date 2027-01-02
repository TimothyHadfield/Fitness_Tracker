"""Real body sizes: bends a body so a tape measure round it reads the numbers in GIRTHS.

The skeleton never changes, only the flesh round it: every slice of an arm, leg or trunk is scaled
round its own middle, by an amount found by measuring, changing and measuring again.

GIRTHS are centimetres on a person of average height (ANSUR II medians: man 175.5, woman 162.6).
  low   somebody who never trained, on the slim side
  high  the biggest drug-free champions on record, not ridiculous (2027-01-01: "the upper end should be bigger")
Sources and picks: docs/strength-figure-plan.md "Sizes". The outline of the trunk is set by shape.py. These
arms hang away from the body, which makes the tape round the shoulders a few centimetres longer.
"""
import numpy as np
from scipy.sparse.csgraph import connected_components
from scipy.spatial import ConvexHull
import shape
from shape import cut

STATURE = {'male': 1.755, 'female': 1.626}
#               arm  forearm shoulders chest waist hips thigh calf neck
NAMES = ['arm', 'forearm', 'shoulders', 'chest', 'waist', 'hips', 'thigh', 'calf', 'neck']
GIRTHS = {
    ('male', 'low'): [28.5, 25.0, 114, 90, 73, 90, 51.5, 34.0, 35.5],
    ('male', 'high'): [43.0, 34.0, 145, 125, 79.0, 104, 71.0, 43.5, 43.0],
    ('female', 'low'): [24.5, 21.5, 97, 81, 63.5, 92.5, 48.5, 32.5, 30.5],
    ('female', 'high'): [34.0, 26.0, 113, 93.5, 67.5, 101, 62.0, 39.0, 34.0],
}


def tape(P, T, o, n):
    """A tape pulled tight round one slice, in the units of P."""
    n = n / np.linalg.norm(n)
    p = cut(P, T, o, n)
    a = np.cross(n, [.3, .2, .9])
    a /= np.linalg.norm(a)
    return ConvexHull(np.stack([p @ a, p @ np.cross(n, a)], 1)).area


class Sizer:
    """`arm`, `leg`: per side, how much each point belongs to it (0 to 1). `joints`: shoulder, elbow, wrist per side."""
    def __init__(self, P, T, sex, arm, leg, joints, even, mean=None):
        self.mean, self.slide, self.known = mean, None, {}
        self.P, self.T, self.sex, self.arm, self.leg, self.even = P, T, sex, arm, leg, even
        self.h = P[:, 1].max() - P[:, 1].min()
        self.floor = P[:, 1].min()
        self.y = (P[:, 1] - self.floor) / self.h
        self.trunk = np.clip(1 - sum(arm.values()) - sum(leg.values()), 0, 1)
        self.joints = joints
        self.along, self.axis = {}, {}
        for k in 'LR':
            s, e, w = (np.asarray(joints[n + k], float) for n in ('shoulder', 'elbow', 'wrist'))
            self.along[k] = self.chain(P, s, e, w)
            self.axis['arm' + k] = self.middle(self.along[k][0], arm[k], np.linspace(.15, 1.9, 15), s, e, w)
            self.axis['leg' + k] = self.middle(self.y, leg[k], np.linspace(.05, .46, 18))
        t = np.linspace(.5, .9, 15)
        core = self.trunk > .8
        self.z = (t, [np.mean(self.ends(P[core & (np.abs(self.y - q) < .012), 2])) for q in t])
        _, piece = connected_components(mean, directed=False) if mean is not None else (0, np.zeros(len(P), int))
        self.main = piece == np.bincount(piece).argmax()
        self.parts = {k: T[(w > .5)[T].all(1)] for k, w in
                      (('armL', arm['L']), ('armR', arm['R']), ('legL', leg['L']), ('legR', leg['R']), ('trunk', self.trunk))}

    @staticmethod
    def ends(x):
        return np.percentile(x, [2, 98]) if len(x) else np.zeros(2)

    @staticmethod
    def chain(P, s, e, w):
        """0 at the shoulder, 1 at the elbow, 2 at the wrist; and the nearest spot on that line."""
        u, v = e - s, w - e
        a, b = (P - s) @ u / (u @ u), (P - e) @ v / (v @ v)
        mid = u / np.linalg.norm(u) + v / np.linalg.norm(v)
        low = (P - e) @ mid > 0
        t = np.where(low, 1 + np.maximum(b, 0), np.minimum(a, 1))
        return t, np.where(low[:, None], e + np.maximum(b, 0)[:, None] * v, s + np.minimum(a, 1)[:, None] * u)

    def middle(self, t, w, at, *_):
        """The middle of each slice."""
        out, last = [], None
        half = (at[1] - at[0]) * .7
        for q in at:
            m = (w > .6) & (np.abs(t - q) < half)
            if m.sum() > 8:
                last = (self.P[m].max(0) + self.P[m].min(0)) / 2
            out.append(last if last is not None else self.P[w > .6].mean(0))
        out = np.array(out)
        for _ in range(2):
            out[1:-1] = (out[:-2] + 2 * out[1:-1] + out[2:]) / 4
        return at, out

    def bend(self, f, soft, end=None):
        """f: one factor per name. soft: how far bulges are levelled out, 0 to 1.
        end: 'low' or 'high' also gives the body the look of shape.py."""
        g = dict(zip(NAMES, f))
        P, y = self.P, self.y
        flat = self.even(P, 30)
        keep = np.clip((y - .07) / .05, 0, 1) * np.clip((.84 - y) / .04, 0, 1)
        for k in 'LR':
            keep = keep * (1 - self.arm[k] * np.clip((self.along[k][0] - 1.6) / .3, 0, 1))
        P = P + (flat - P) * (np.maximum(soft, shape.cords(self)[1]) * keep if end else soft * keep)[:, None]
        move = np.zeros_like(P)
        for k in 'LR':
            t = self.along[k][0]
            at, mid = self.axis['arm' + k]
            c = np.stack([np.interp(t, at, mid[:, i]) for i in range(3)], 1)
            joint = 1 + (min(g['arm'], g['forearm']) - 1) * .55
            s = smooth(t, [-.4, .12, .5, .68, 1, 1.3, 1.5, 1.95], [g['shoulders'], g['shoulders'], g['arm'], g['arm'], joint, g['forearm'], 1 + (g['forearm'] - 1) * .7, 1])
            d = P - c
            # Round the arm only, never along it.
            a, e, w = (np.asarray(self.joints[n + k], float) for n in ('shoulder', 'elbow', 'wrist'))
            u = np.where((t > 1)[:, None], w - e, e - a)
            u = u / np.linalg.norm(u, axis=1, keepdims=True)
            d = d - (d * u).sum(1)[:, None] * u
            move += self.arm[k][:, None] * (s - 1)[:, None] * d
            at, mid = self.axis['leg' + k]
            c = np.stack([np.interp(y, at, mid[:, i]) for i in (0, 2)], 1)
            knee = 1 + (min(g['thigh'], g['calf']) - 1) * .45
            s = smooth(y, [.07, .12, .17, .22, .285, .36, .42, .5], [1, 1 + (g['calf'] - 1) * .45, g['calf'], g['calf'], knee, 1 + (g['thigh'] - 1) * .9, g['thigh'], g['thigh']])
            move[:, [0, 2]] += self.leg[k][:, None] * (s - 1)[:, None] * (P[:, [0, 2]] - c)
        at = [.47, .53, .65 if self.sex == 'female' else .63, .72, .78, .815, .845, .88]
        s = smooth(y, at, [g['hips'], g['hips'], g['waist'], g['chest'], 1 + (g['chest'] - 1) * .8, 1 + (g['neck'] - 1) * .8, g['neck'], 1])
        cz = np.interp(y, *self.z)
        # The collarbones and shoulder blades keep their width: up there flesh is mostly front to back.
        wide = smooth(y, at, [1, 1, 1, .8, .45, .6, 1, 1])
        # A waist gets wider to the sides and the back, not into a belly.
        depth = smooth(y, at, [1, .9, .8, 1, 1, 1, 1, 1])
        depth = depth * np.where(P[:, 2] > cz, smooth(y, at, [1, .8, .45, 1, 1, 1, 1, 1]), 1)
        wide = np.where(s > 1, wide * smooth(y, at, [1, 1.05, 1.15, 1, 1, 1, 1, 1]), wide)
        depth = np.where(s > 1, depth, 1)
        move[:, 0] += self.trunk * (s - 1) * wide * P[:, 0]
        move[:, 2] += self.trunk * (s - 1) * depth * (P[:, 2] - cz)
        P = P + self.even(move, 12)
        if not end: return P
        cm = self.h / (100 * STATURE[self.sex])
        return shape.dress(self, P, end, cm)

    def measure(self, P):
        h, up, out = self.h, np.array([0, 1., 0]), []
        scale = 100 * STATURE[self.sex] / h
        at = lambda q: np.array([0, self.floor + q * h, 0])
        both = lambda f: (f('L') + f('R')) / 2
        J = {k: np.asarray(v, float) for k, v in self.joints.items()}
        arm = lambda k, a, b, ts: max(tape(P, self.parts['arm' + k], J[a + k] + (J[b + k] - J[a + k]) * t, J[b + k] - J[a + k]) for t in ts)
        leg = lambda k, ys: max(tape(P, self.parts['leg' + k], at(q), up) for q in ys)
        out.append(both(lambda k: arm(k, 'shoulder', 'elbow', (.5, .6, .7))))
        out.append(both(lambda k: arm(k, 'elbow', 'wrist', (.2, .3, .4))))
        out.append(max(tape(P, self.T, at(q), up) for q in (.75, .765, .78)))
        out.append(max(tape(P, self.parts['trunk'], at(q), up) for q in (.71, .725, .74)))
        out.append(min(tape(P, self.parts['trunk'], at(q), up) for q in (.6, .615, .63, .645, .66)))
        out.append(max(tape(P, self.T[(sum(self.arm.values()) < .5)[self.T].all(1)], at(q), up) for q in (.49, .505, .52)))
        out.append(both(lambda k: leg(k, (.395, .41))))
        out.append(both(lambda k: leg(k, (.19, .205, .22))))
        out.append(min(tape(P, self.parts['trunk'] if self.sex else self.T, at(q), up) for q in (.84, .85)))
        return np.array(out) * scale

    def fit(self, end, soft, **least):
        """`least`: the smallest factor for a place, where a tape reading would squeeze bone."""
        floor = np.array([least.get(n, .55) for n in NAMES])
        goal, f = np.array(GIRTHS[self.sex, end], float), np.ones(len(NAMES))
        # shape.py sets the outline of waist and hips; only a little is left to do for these.
        most = np.where(np.isin(NAMES, ['waist', 'hips']), 1.15, 1.7)
        floor = np.maximum(floor, np.where(most < 1.2, .85, 0))
        for _ in range(9):
            P = self.bend(f, soft, end)
            f = np.clip(f * (goal / self.measure(P)) , floor, most)
        P = self.bend(f, soft, end)
        return P, f, self.measure(P)


def smooth(x, at, v):
    """Between the stations, without corners."""
    x = np.clip(x, at[0], at[-1])
    i = np.clip(np.searchsorted(at, x) - 1, 0, len(at) - 2)
    at, v = np.array(at), np.array(v, float)
    t = (x - at[i]) / (at[i + 1] - at[i])
    return v[i] + (v[i + 1] - v[i]) * t * t * (3 - 2 * t)
