"""Are the muscle lines of belly, flanks, lower back and seat still in the grey pictures?

    python tools/strength-figure/check_lines.py [folder with male.webp and female.webp]

Compares how strong the fine lines are with strength-figure/realistic/, place by place. Once they were
lost with the ligament cords beside them (2027-01-01). Needs what build.py needs. Exit code 1: lost.
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
import build

# Least strength, as a share of the realistic version. The woman's are softer on purpose.
LEAST = {'male': dict(belly=.7, flank=.7, back=.8, seat=.8), 'female': dict(belly=.62, flank=.48, back=.65, seat=.8)}


def strength(folder, sex, spots):
    im = np.asarray(Image.open(folder / f'{sex}.webp').convert('L')).astype(float)
    fine = im - gaussian_filter(im, 8)
    n = im.shape[0]
    return {k: fine[np.clip((uv[:, 1] * n).astype(int), 0, n - 1), np.clip((uv[:, 0] * n).astype(int), 0, n - 1)].std() for k, uv in spots.items()}


def places(sex):
    """Spots in the picture, per place on the body, spread evenly over its triangles."""
    b = build.Body(sex)
    P = b.rest[b.tri].mean(1) / b.h
    x, y, z = np.abs(P[:, 0]), P[:, 1], P[:, 2]
    belly = (y > .55) & (y < .605) & (z > 0) & (x < .05)
    flank = (y > .58) & (y < .65) & (x > .05) & (x < .1)
    back = (y > .57) & (y < .65) & (z < 0) & (x < .05)
    seat = (y > .49) & (y < .54) & (z < -.03) & (x > .01) & (x < .09)
    w = np.array([(i, j, 12 - i - j) for i in range(13) for j in range(13 - i)]) / 12
    return {k: np.einsum('kc,tcd->tkd', w, b.uv[b.faces[m]] / 65535).reshape(-1, 2) for k, m in
            dict(belly=belly, flank=flank, back=back, seat=seat).items()}


lost = 0
folder = Path(sys.argv[1]) if len(sys.argv) > 1 else build.OUT
for sex, least in LEAST.items():
    spots = places(sex)
    now, then = strength(folder, sex, spots), strength(build.OUT / 'realistic', sex, spots)
    for k in spots:
        part = now[k] / then[k]
        lost += part < least[k]
        print('PASS' if part >= least[k] else 'FAIL', f'{sex}: lines of the {k} at {part:.0%} of the realistic version (at least {least[k]:.0%})')
sys.exit(lost > 0)
