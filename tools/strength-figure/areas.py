"""Muscle areas of the Strength figure: which spot of the skin belongs to which muscle section.

Each muscle has a few strokes along its belly, placed by comparing the figure with BodyParts3D
(muscles scanned from a real man). From the strokes an area spreads over the skin and stops in the
grooves of the figure, so a border is where the figure itself has one. Two borders have no groove
in the right place and are set from the scan: upper chest / lower chest (from the collarbone
joint to the armpit) and, on the woman, the top of the breast, which is not muscle.

Strokes: view in degrees (0 front, 90 her or his left side, 180 back), then points in centimetres:
across (to the right as seen) and height above the floor. The other side is mirrored.
"""
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix, diags
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree

SECTIONS = ['chest.upper', 'chest.lower', 'shoulders.front', 'shoulders.side', 'shoulders.rear',
            'quads.rectus', 'quads.outer', 'quads.inner']
REST = len(SECTIONS)
STROKES = {
    'male': {
        0: [(0, (4, 146), (10, 144.5), (16, 140.5)), (0, (3, 138), (10, 138), (17, 137)), (0, (4, 133), (12, 131))],
        2: [(0, (15.5, 145), (20, 140), (23, 136.5)), (90, (-1, 145), (-.5, 138))],
        3: [(90, (5, 147), (5, 135))],
        4: [(90, (11.5, 146), (11, 139)), (180, (-23, 142), (-17, 145))],
        5: [(0, (10, 84), (11.5, 75), (12.7, 68)), (0, (15, 88), (15.5, 80), (14.5, 70)), (0, (12.7, 92), (13, 88)), (0, (14.6, 90), (16.6, 83))],
        6: [(0, (19.5, 82), (20, 72), (16.5, 63)), (45, (10.5, 87), (10, 82), (9, 70), (9, 63)), (90, (-3, 70), (-2, 65))],
        7: [(0, (8, 73), (7.5, 64), (7.8, 58.5))],
        8: [(0, (22, 133), (25, 125)), (0, (0, 145), (0, 128)), (0, (3, 148.6), (12, 149), (17, 149.3)), (0, (3, 127), (8, 125)),
            (0, (14, 127), (15, 124)), (0, (18.3, 131), (18.3, 128)), (90, (1, 129), (1, 120)), (90, (8, 131), (8, 125)), (90, (4.9, 128), (4.9, 126)),
            (180, (-15, 141), (-9, 140)), (180, (-15, 136), (-12, 136)), (180, (-23, 135), (-21, 128)), (180, (-5, 145), (-5, 135)), (180, (-13, 149), (-8, 148)),
            (0, (10, 93), (6, 82), (4.7, 76)), (0, (8, 85), (6.8, 79)), (0, (3, 83), (2.5, 78)), (0, (6, 92), (5, 88)), (0, (15.5, 96), (17, 93)),
            (45, (11.5, 96), (11.3, 93)), (45, (17, 84), (17, 75)), (90, (3, 82), (2, 75)), (90, (2, 64), (3, 60)), (90, (7, 76), (7, 64)),
            (0, (12.5, 57), (12.5, 53)), (0, (12.8, 62.3), (12.8, 61)), (180, (-10, 80), (-10, 62)), (180, (-4.5, 78), (-5, 62)),
            (0, (8, 153), (13, 151)), (90, (3, 152), (6, 151.5)),
            (180, (-6, 93), (-10, 86)), (180, (-10, 101), (-5, 106)), (90, (9, 93), (9, 87)), (90, (4, 104), (2, 97))],
    },
    'female': {
        0: [(0, (4, 137), (9, 135.5), (12.5, 133.8)), (0, (3, 133), (8, 132.5), (11.5, 132.2))],
        2: [(0, (13, 138), (17, 133), (19.3, 129.5)), (90, (1.5, 138), (2, 133))],
        3: [(90, (6, 139), (5.5, 131))],
        4: [(90, (11.5, 138), (10, 132)), (180, (-18, 137), (-13, 138))],
        5: [(0, (9, 84), (8.3, 77), (9.6, 69)), (0, (13, 86), (13.3, 78), (11, 69)), (0, (12, 92), (12, 88))],
        6: [(0, (17, 82), (15.5, 71), (12.3, 62)), (45, (10, 80), (9, 70), (8, 62)), (90, (-2.5, 70), (-2, 63))],
        7: [(0, (6.3, 72), (5, 62), (5.5, 57))],
        8: [(0, (18, 124), (21, 117)), (0, (0, 136), (0, 122)), (0, (3, 140), (9, 140.6), (11.5, 141.1)), (0, (4, 126), (11, 126)), (0, (7, 129), (10, 129)),
            (0, (4, 120), (6, 118)), (0, (13.6, 129), (13.4, 124)), (90, (2, 124), (2, 117)), (90, (7, 126), (7, 120)), (90, (4.6, 125), (4.6, 123)),
            (180, (-9, 135), (-8, 132)), (180, (-11, 129), (-9, 127.5)), (180, (-18, 128), (-18, 123)), (180, (-4, 135), (-4, 125)), (180, (-10, 141.5), (-6, 140)),
            (0, (9, 90), (5.6, 80), (4.6, 77)), (0, (3, 80), (2, 76)), (0, (5, 88), (4.5, 86)), (0, (14, 94), (16, 91)),
            (45, (12, 88), (14.3, 80)), (45, (16, 87), (15.7, 80)), (90, (4, 83), (2.5, 77)), (90, (5, 72), (4.5, 64)), (90, (2.3, 58), (2.5, 54)),
            (0, (9, 55), (9, 51)), (0, (10, 62.5), (9.8, 60.5)), (180, (-9, 75), (-9, 60)), (180, (-4, 75), (-4.5, 60)),
            (0, (7, 144), (11, 142.5)),
            (180, (-6, 90), (-10, 84)), (180, (-10, 98), (-5, 103)), (90, (9, 90), (9, 84)), (180, (-7, 131), (-8.3, 128.6))],
    },
}
# Across and height in centimetres, seen from the front.
UPPER_CHEST = {'male': [(0, 145.8), (5, 144), (11, 141.5), (17, 138.8), (21, 137)],
               'female': [(0, 137), (5, 135.6), (10, 134), (14, 132.9), (17, 132)]}
BREAST = [(0, 130.2), (3, 130.9), (7, 131.3), (11, 131.2), (14, 130.6)]


class Fine:
    """The skin with every triangle cut in 16, so borders are finer than the triangles."""
    def __init__(self, body, picture):
        P, uv, T = body.rest[body.weld], body.uv / 65535, body.faces
        arms = [body.joints.index(j + k) for j in ('fore0', 'fore1', 'fore2', 'grip') for k in 'LR']
        arm = body.weight[:, arms].sum(1)[body.weld]
        y = P[:, 1] / body.h
        T = T[((y > .27) & (arm < .5))[T].all(1)]
        keep = np.arange(len(P))
        W = coo_matrix((np.ones(len(P)), (keep, keep))).tocsr()
        for _ in range(2):
            e = np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1)
            e, at = np.unique(e, axis=0, return_inverse=True)
            at = at.ravel().reshape(3, -1) + len(P)
            for name in ('P', 'uv'):
                x = P if name == 'P' else uv
                x = np.concatenate([x, (x[e[:, 0]] + x[e[:, 1]]) / 2])
                if name == 'P': P = x
                else: uv = x
            a, b, c = T.T
            ab, bc, ca = at
            T = np.concatenate([np.stack(t, 1) for t in ((a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca))])
        # Same place, same point: the picture's seams must not stop the spreading.
        _, first, weld = np.unique(np.round(P * 2e5).astype(int), axis=0, return_index=True, return_inverse=True)
        self.corner, self.uv, self.faces, self.weld = P, uv, T, weld.ravel()
        self.P = P[first]
        h, w = picture.shape
        px = picture[np.clip((uv[:, 1] * h).astype(int), 0, h - 1), np.clip((uv[:, 0] * w).astype(int), 0, w - 1)]
        used = np.zeros(len(P), bool)
        used[T] = True
        n = len(self.P)
        count = np.bincount(self.weld[used], minlength=n)
        self.light = np.bincount(self.weld[used], px[used], n) / np.maximum(count, 1)
        self.used = count > 0
        t = self.weld[T]
        e = np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1), axis=0)
        e = e[e[:, 0] != e[:, 1]]
        self.edges = np.concatenate([e, e[:, ::-1]])
        a = coo_matrix((np.ones(len(self.edges)), self.edges.T), (n, n)).tocsr()
        self.mean = diags(1 / np.maximum(np.asarray(a.sum(1)).ravel(), 1)) @ a
        nrm = np.zeros((n, 3))
        c = np.cross(self.P[t[:, 1]] - self.P[t[:, 0]], self.P[t[:, 2]] - self.P[t[:, 0]])
        for i in range(3):
            np.add.at(nrm, t[:, i], c)
        self.normal = nrm / (np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12)

    def even(self, x, passes):
        for _ in range(passes):
            x = .5 * x + .5 * (self.mean @ x)
        return x


def spots(fine, view, points, mirror):
    a = np.radians(view)
    P, N = fine.P * [mirror, 1, 1], fine.normal * [mirror, 1, 1]
    x, depth = P[:, 0] * np.cos(a) - P[:, 2] * np.sin(a), P[:, 0] * np.sin(a) + P[:, 2] * np.cos(a)
    faces = N[:, 0] * np.sin(a) + N[:, 2] * np.cos(a) > .05
    # Seen from the side, only his or her near half.
    near = fine.used & faces & (P[:, 0] * (1 if view >= 0 else -1) * (1 if view in (90, -90) else 0) >= 0)
    out = []
    p = np.array(points, float) / 100
    for a_, b_ in zip(p[:-1], p[1:]):
        for t in np.linspace(0, 1, max(2, int(np.linalg.norm(b_ - a_) / .004))):
            q = a_ + (b_ - a_) * t
            m = np.nonzero(near & (np.abs(x - q[0]) < .004) & (np.abs(P[:, 1] - q[1]) < .004))[0]
            if len(m):
                out.append(m[np.argmax(depth[m])])
    return out


def sections(body, picture):
    """Returns the fine skin and one number per fine point: its section, or REST."""
    fine = Fine(body, picture)
    light = fine.light
    broad = fine.even(light, 60)
    groove = np.clip((broad - light) / .12, 0, 1) + np.clip((.8 - broad) / .3, 0, 1)
    # A fold of the skin itself counts too.
    smooth = np.stack([fine.even(fine.P[:, i], 25) for i in range(3)], 1)
    groove += np.clip(((smooth - fine.P) * fine.normal).sum(1) / .0012, 0, 1.5)
    i, j = fine.edges.T
    cost = np.linalg.norm(fine.P[i] - fine.P[j], axis=1) * (1 + 25 * (groove[i] + groove[j]) ** 2) + 1e-9
    graph = coo_matrix((cost, (i, j)), (len(fine.P),) * 2).tocsr()
    label, best = np.full(len(fine.P), REST), np.full(len(fine.P), np.inf)
    for k, strokes in STROKES[body.sex].items():
        seeds = sorted({s for v, *pts in strokes for side in (1, -1) for s in spots(fine, v, pts, side)})
        d = dijkstra(graph, indices=seeds, min_only=True)
        m = d < best
        best[m], label[m] = d[m], k
    # Straighten the borders where there is no groove to follow.
    label = fine.even(np.eye(REST + 1)[label], 20).argmax(1)
    # Both halves get the borders of one half, so left and right always match.
    other = fine.P[:, 0] < 0
    label[other] = label[~other][cKDTree(fine.P[~other]).query(fine.P[other] * [-1, 1, 1])[1]]
    # A muscle is one piece per side: loose specks go.
    same = fine.edges[label[fine.edges[:, 0]] == label[fine.edges[:, 1]]]
    _, piece = connected_components(coo_matrix((np.ones(len(same)), same.T), (len(label),) * 2), directed=False)
    for k in range(REST):
        for half in (other, ~other):
            mine = (label == k) & half
            if mine.any():
                label[mine & (piece != np.bincount(piece[mine]).argmax())] = REST
    label = fine.even(np.eye(REST + 1)[label], 6).argmax(1)
    x, y = np.abs(fine.P[:, 0]) * 100, fine.P[:, 1] * 100
    chest = label == 0
    line = lambda pts: np.interp(x, *zip(*pts))
    label[chest & (y < line(UPPER_CHEST[body.sex]))] = 1
    if body.sex == 'female':
        label[chest & (y < line(BREAST))] = REST
    return fine, label, groove
