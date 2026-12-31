"""Draw a line that gets thicker as one line, where the steps before piled up several.

Outside the bundle in the middle of the picture, 97 % of the places measured on lines of the clip show one
line, thicker where it runs flatter. The steps before often draw two to six lines on top of each other there. Here

* the lines of the clip are followed from end to end, through peaks and crossings;
* where at least two of our lines run along such a line, they are cut out there, and one line takes their
  place. Its brightness and width vary along it. Lines that only cross it stay;
* only the new lines are fitted. A swap is kept if it costs at most LOSS of the likeness to the clip (tools/score.py's);
* where a gap opens, the old line comes back.

The new lines are ordinary strands, so the renderers don't change. It runs last, after recolour.py.

    python -m tools.trace.single --all --jobs 4 --traces A --out B
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path[:0] = [ROOT, os.path.join(ROOT, "tools", "web"), os.path.join(ROOT, "tools")]
import curves  # noqa: E402,F401  (before numpy: sets its thread count)
import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402
from scipy.ndimage import convolve, label  # noqa: E402
from scipy.spatial import cKDTree  # noqa: E402
from skimage.morphology import skeletonize  # noqa: E402

import score  # noqa: E402
from src import traces as T  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402
from tools.trace.knots import Knots  # noqa: E402
from tools.trace.tidy import MIDDLE, across, bell, pieces, sample  # noqa: E402

# Lengths are in clip px (1280x720) unless they say otherwise.
ZOOM = 2            # lines are followed at twice the clip's size
BAND = 22           # rows around the middle one where lines overlap too much to follow them
LIT = 26            # green level that a line must reach
SHORTEST = 22       # a shorter line isn't followed
BRANCH = 14         # px of a piece, at ZOOM, that show which way it goes on at a crossing
BRIDGE = 20         # widest gap between two ends that is closed if the clip is lit all the way
ALONG = 0.8         # cosine of the angle up to which one of our lines runs along the clip's line
BESIDE = 1.5        # how far outside the clip's line one of ours may lie and still count as inside
PILE = 14, 10       # shortest pile that is replaced, and the longest gap in it
PAST = 6            # px that the new line goes on past the pile
OVERLAP = 2         # vertices that a cut line goes on into the new one
SEEN = 0.02         # brightness below which a line of ours doesn't count
SPIKE = 0.14, 2.2    # sine of the angle from upright up to which a line may not be this thick, clip px from middle to edge
PASSING = 8.0       # trace px that one of our lines must run along the clip's line to be cut out there
SPECK = 1.5         # trace px; a shorter piece isn't drawn
TURN = 2.5          # clip px that a steep line may run back in x without becoming a strand of its own there
KNOT = 5.0          # trace px of line per stretch of a spline
WIDE = 1.5          # a soft stroke this many px wider than the clip's line belongs to a glow, and stays
CLOUD = 9.0         # half-width from which it's no line
ITERS = 60
STRAY = 0.35        # trace px that the fit may move a new line sideways; further off it no longer meets the lines it continues
DIP = 0.75         # a line has a gap where it keeps less than this share of its brightness
LOSS = 0.001        # a new line is kept if it costs at most this much of the drawing's likeness


# ------------------------------------------------------------------ the clip's lines
def walk(points):
    """The pixels of a piece of a skeleton (a set of (row, column)), in order."""
    near = lambda p: [q for q in ((p[0] + a, p[1] + b) for a in (-1, 0, 1) for b in (-1, 0, 1) if a or b) if q in points]
    path = [next((p for p in sorted(points) if len(near(p)) <= 1), min(points))]
    seen = set(path)
    while True:
        on = [q for q in near(path[-1]) if q not in seen]
        if not on:
            return np.array(path)
        path.append(min(on, key=lambda q: abs(q[0] - path[-1][0]) + abs(q[1] - path[-1][1])))
        seen.update(on)


def branches(skeleton):
    """(pieces, nodes): each piece is (its pixels in order, the node at either end or 0)."""
    some = np.ones((3, 3))
    node, n = label(skeleton & (convolve(skeleton.astype(int), some, mode="constant") > 3), some)
    piece, _ = label(skeleton & (node == 0), some)
    groups = {}
    for y, x in zip(*(v.tolist() for v in np.nonzero(piece))):
        groups.setdefault(piece[y, x], set()).add((y, x))
    out = []
    for points in groups.values():
        q = walk(points)
        ends = [int(node[max(0, y - 1):y + 2, max(0, x - 1):x + 2].max()) for y, x in (q[0], q[-1])]
        out.append((q, [ends[0], 0] if len(q) == 1 else ends))
    return out, n


def followed(green):
    """The clip's lines outside the bundle: a list of (x, y, half-width), 1 px apart."""
    b = cv2.GaussianBlur(green, (0, 0), 0.8)
    peak = cv2.GaussianBlur(cv2.dilate(b, np.ones((13, 13))), (0, 0), 3)
    big = lambda v: cv2.resize(v, None, fx=ZOOM, fy=ZOOM, interpolation=cv2.INTER_CUBIC)
    inside = ((big(b) > 0.5 * big(peak)) & (big(b) > LIT)).astype(np.uint8)
    inside = cv2.morphologyEx(inside, cv2.MORPH_OPEN, np.ones((3, 3)))
    _, holes, stats, _ = cv2.connectedComponentsWithStats(1 - inside)
    inside[(stats[:, cv2.CC_STAT_AREA] < 25)[holes] & (inside == 0)] = 1
    r = cv2.distanceTransform(inside, cv2.DIST_L2, 5) / ZOOM
    skeleton = skeletonize(inside > 0)
    skeleton[(MIDDLE - BAND) * ZOOM:(MIDDLE + BAND) * ZOOM] = False
    for _ in range(4):                           # take off the spurs that thick parts have
        parts, n = branches(skeleton)
        spurs = [q for q, e in parts if 0 in e and max(e) and len(q) / ZOOM < 1.3 * r[tuple(q[0 if e[0] else -1])] + 3
                 and np.abs(q[:, 0] / ZOOM - MIDDLE).min() >= BAND + 3]
        if not spurs:
            break
        for q in spurs:
            skeleton[q[:, 0], q[:, 1]] = False
        skeleton = skeletonize(skeleton)
    parts, n = branches(skeleton)
    link = {}                                    # at a crossing a line goes on as straight as it can
    for k in range(1, n + 1):
        at = [(i, s) for i, (_, e) in enumerate(parts) for s in (0, 1) if e[s] == k]
        way = {}
        for i, s in at:
            q = parts[i][0][::1 if s == 0 else -1][:BRANCH].astype(float)
            way[i, s] = (q[-1] - q[0]) / (np.hypot(*(q[-1] - q[0])) + 1e-9)
        for c, a, b in sorted((float(way[a] @ way[b]), a, b) for j, a in enumerate(at) for b in at[j + 1:]):
            if a not in link and b not in link and (len(at) == 2 or c < -0.3):
                link[a], link[b] = b, a
    out, done = [], set()
    for i in range(len(parts)):
        for s in (0, 1):
            if i in done or (i, s) in link:
                continue
            q, at = [], (i, s)
            while at and at[0] not in done:
                done.add(at[0])
                q.append(parts[at[0]][0][::1 if at[1] == 0 else -1])
                at = link.get((at[0], 1 - at[1]))
            q = np.concatenate(q)
            v = [(q[:, 1] + 0.5) / ZOOM - 0.5, (q[:, 0] + 0.5) / ZOOM - 0.5, r[q[:, 0], q[:, 1]]]
            l = np.concatenate([[0], np.cumsum(np.hypot(np.diff(v[0]), np.diff(v[1])))])
            if l[-1] >= SHORTEST:
                out.append(tuple(bell(np.interp(np.arange(0, l[-1], 1.0), l, w), 1.8) for w in v))
    return [middle(w, green) for w in joined(out, b)]


def joined(lines, b):
    """Close the gaps between ends that are near each other, where the clip is lit in between."""
    while True:
        best = None
        for i in range(len(lines)):
            for j in range(i + 1, len(lines)):
                for a in (0, -1):
                    for c in (0, -1):
                        p, q = (np.array([lines[k][0][e], lines[k][1][e]]) for k, e in ((i, a), (j, c)))
                        d = np.hypot(*(p - q))
                        if d > BRIDGE or min(abs(p[1] - MIDDLE), abs(q[1] - MIDDLE)) < BAND + 3 or best and d >= best[0]:
                            continue
                        if sample(b, *(np.linspace(0, 1, 12)[:, None] * (q - p) + p).T).min() > LIT - 4:
                            best = d, i, j, a, c
        if best is None:
            return lines
        d, i, j, a, c = best
        one, two = [v[::1 if a else -1] for v in lines[i]], [v[::-1 if c else 1] for v in lines[j]]
        new = tuple(bell(np.concatenate([v, np.linspace(v[-1], w[0], max(1, int(d)) + 2)[1:-1], w]), 1.5) for v, w in zip(one, two))
        lines = [w for k, w in enumerate(lines) if k not in (i, j)] + [new]


def middle(line, green):
    """Move a line onto the middle of its light."""
    x, y, h = line
    for _ in range(2):
        nx, ny = across(x, y)
        o = np.linspace(-1, 1, 25)[:, None] * np.minimum(h + 1, 5)
        v = np.stack([sample(green, x + d * nx, y + d * ny) for d in o])
        v = np.maximum(v - 0.5 * v.max(0), 0) + 1e-3
        d = bell((v * o).sum(0) / v.sum(0), 1.5)
        x, y = x + d * nx, y + d * ny
    return x, y, h


# ------------------------------------------------------------------ our lines on them
def clip_px(w):
    return (w["x"] + 0.5) * S.CLIP - 0.5, (w["y"] + 0.5) * S.CLIP - 0.5


def wide(u):
    """sigma of a stroke of width u, trace px"""
    look = S.LOOK
    return np.interp(u, [0, 1, 2], [math.hypot(look["sigma"][0], v) for v in (0, *look["soft_sigma"])])


def runs(on):
    return [r for r in np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1) if on[r[0]]]


def spike(x, y, h):
    """Where a line is thick although it runs almost straight up: that's the two sides of a narrow spike, not one slow line."""
    box = np.ones(9) / 9
    mean = lambda v: np.convolve(np.pad(v, 4, mode="edge"), box, "valid")
    dx, dy = mean(np.gradient(x)), mean(np.gradient(y))
    return (np.abs(dx) < SPIKE[0] * np.hypot(dx, dy)) & (mean(h) > SPIKE[1])


def lasting(on, w):
    """`on` without the short stretches amid a strand: it only passes the line there."""
    on = on.copy()
    for r in runs(on):
        if 0 < r[0] and r[-1] < len(on) - 1 and np.hypot(np.diff(w["x"][r]), np.diff(w["y"][r])).sum() < PASSING:
            on[r] = False
    return on


class Piles:
    """The stretches of the clip's lines on which several of ours lie."""

    def __init__(self, lines, strands):
        self.found = []
        own = lambda x, y, h: self.inside(x, y, h, strands)
        for x, y, h in lines:
            count = np.zeros(len(x))
            for i, on in own(x, y, h):
                near = np.zeros(len(x), bool)
                near[on] = True
                count += np.convolve(near, np.ones(5), "same") > 0
            many = count >= 2
            for r in np.split(np.arange(len(many)), np.nonzero(np.diff(many))[0] + 1)[1:-1]:
                if not many[r[0]] and len(r) < max(PILE[1], 6 * h[r].mean()):    # a thick one is filled with zig-zags, too
                    many[r] = True
            many &= ~spike(x, y, h)
            for r in runs(many):
                if len(r) >= PILE[0] and h[r].mean() < CLOUD:
                    a, b = max(0, r[0] - PAST), min(len(x), r[-1] + 1 + PAST)
                    self.found.append((x[a:b], y[a:b], h[a:b]))

    @staticmethod
    def on(x, y, h, w):
        """For each vertex of our strand w: does it lie in this line and run along it? And the point nearest to it."""
        px, py = clip_px(w)
        d, i = cKDTree(np.stack([x, y], 1)).query(np.stack([px, py], 1))
        t, own = np.arctan2(np.gradient(y), np.gradient(x)), np.arctan2(np.gradient(py), np.gradient(px))
        past = np.zeros(len(px), bool)                                  # beyond an end, and only near it because the line is thick
        for e, s in ((0, -1), (len(x) - 1, 1)):
            past |= (i == e) & (s * ((px - x[e]) * np.cos(t[e]) + (py - y[e]) * np.sin(t[e])) > 0.7)
        return ~past & (d < h[i] + BESIDE) & (np.abs(np.cos(t[i] - own)) > ALONG) & (w["b"] > 1e-4) & (S.CLIP * wide(w["u"]) < h[i] + WIDE), i

    def inside(self, x, y, h, strands):
        for k, w in enumerate(strands):
            on, i = self.on(x, y, h, w)
            on &= w["b"] > SEEN
            if on.sum() > 1:
                yield k, i[on]


def rising(v, step=0.0):
    """The nearest values that never fall and rise by at least `step`. Raising each to the one before would move all that follow."""
    ramp = step * np.arange(len(v))
    blocks = []
    for a in np.asarray(v, float) - ramp:
        blocks.append([a, 1])
        while len(blocks) > 1 and blocks[-2][0] > blocks[-1][0]:
            (a, m), (b, n) = blocks[-2:]
            blocks[-2:] = [[(a * m + b * n) / (m + n), m + n]]
    return np.concatenate([np.full(n, a) for a, n in blocks]) + ramp


def strides(x):
    """tidy.py's pieces, with those that run less than TURN px in x joined to their neighbours: too short to draw, they'd leave a gap."""
    cuts = [0] + [b for _, b in pieces(x)]
    while len(cuts) > 2:
        run = np.abs(np.diff(x[cuts]))
        k = int(run.argmin())
        if run[k] >= TURN:
            break
        if 0 < k < len(run) - 1:
            del cuts[k:k + 2]
        else:
            del cuts[1 if k == 0 else -2]
    return list(zip(cuts, cuts[1:]))


def controls(x, y, b, u, least=0.01):
    """Like S.controls_from_path, with a full set of control points for short lines too (a spline of n has only n - 3
    stretches), and x kept rising without a shift."""
    s = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
    if s[-1] < SPECK:
        return None
    n = max(4, round(s[-1] / KNOT) + 3)
    d = np.linspace(0, s[-1], max(8, int(s[-1] * 2)))
    A = S.bspline_matrix(n, len(d)).astype(float)
    G = A.T @ A + 1e-3 * np.eye(n)
    c = {}
    for k, v in zip("xybu", (x, y, b, u)):
        v = np.interp(d, s, v)
        c[k] = np.linalg.solve(G, A.T @ v + 1e-3 * np.interp(np.linspace(0, 1, n), d / s[-1], v))
    c["x"], c["b"], c["u"] = rising(c["x"], 0.02), np.maximum(c["b"], least), np.clip(c["u"], 0.02, 1.98)
    return {k: v.astype(np.float32) for k, v in c.items()}


def cut(w, off):
    """The pieces of a strand outside `off`, each on control points of its own."""
    if not off.any():
        return [w]
    out = []
    for r in runs(~off):
        r = np.arange(max(0, r[0] - OVERLAP), min(len(off), r[-1] + 1 + OVERLAP))
        q = [w[k][r].astype(float) for k in "xybu"]
        c = controls(*q, least=0.0) if len(r) >= 2 else None
        if c is not None and q[2].max() > 0.005:
            l = np.hypot(np.diff(q[0]), np.diff(q[1])).sum()
            A = S.bspline_matrix(len(c["x"]), max(len(c["x"]) + 1, math.ceil(l / S.VSTEP) + 1))
            out.append({k: A @ v for k, v in c.items()})
    return out


# ------------------------------------------------------------------ fit
class Single(Knots):
    """self.strands: the new lines. Everything else is fixed light."""

    def lay(self, x, y, h):
        """Start a new line on a stretch of the clip's line. Returns how many strands it takes: x only rises in a strand."""
        n = len(self.strands)
        g = sample(self.ref.rgb[1].numpy(), x, y - self.y0 * S.CLIP)
        light = np.maximum(-np.log(np.maximum(1 - g / 255 - self.look["offset"], 5e-3)), 1e-3) ** (1 / self.look["contrast"])
        half = np.maximum(-np.log(np.maximum(1 - g / 510 - self.look["offset"], 5e-3)), 1e-3) ** (1 / self.look["contrast"])
        sigma = np.maximum(h - 0.5, 0.5) / S.CLIP / np.sqrt(2 * np.log(np.maximum(light / half, 1.3)))
        u = np.clip(np.interp(sigma, wide(np.arange(3)), [0, 1, 2]), 0.05, 1.9)
        v = np.clip(light / np.interp(u, [0, 1, 2], S.peaks(self.look_t)), 0.01, 1.5)
        for a, b in strides(x):
            q = [w[a:b + 1] for w in ((x + 0.5) / S.CLIP - 0.5, (y + 0.5) / S.CLIP - 0.5, v, u)]
            if q[0][-1] < q[0][0]:
                q = [w[::-1] for w in q]
            q[0] = rising(q[0], 0.002)
            c = controls(*q)
            if c is not None:
                self.strands.append(c)
        return len(self.strands) - n

    def refine(self, area, iters=ITERS):
        P = self.params()
        opt = torch.optim.Adam([{"params": [P["y"], P["x0"]], "lr": 0.12}, {"params": [P["gap"]], "lr": 0.04},
                                {"params": [P["beta"], P["om"]], "lr": 0.15}])
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
        ref, inner = self.ref.rgb, P["sid"][2:] == P["sid"][:-2]
        bend = lambda v: (v[2:] - 2 * v[1:-1] + v[:-2])[inner].abs().sum()
        with torch.no_grad():
            v = self.vertices(P)
            was = torch.stack([v["X"], v["Y"]])
            along = F.pad(was[:, 2:] - was[:, :-2], (1, 1), mode="replicate")
            along = along / along.norm(dim=0).clamp(min=1e-6)
            last = np.cumsum(P["lens"])
            ends = torch.tensor(np.concatenate([last - 1, last[:-1], [0]]))
        n, near = area.sum(), F.max_pool2d(area[None], S.LOW)[0]
        for _ in range(iters):
            out = self.render(P, 1)
            L = ((1 - M.ssim_map(self.ref.ly, M.luma(out))) * area).sum() / n + 4 * ((out - ref).abs() * area).sum() / 255 / n
            low, ref_low = F.avg_pool2d(out, S.LOW), self.ref_low                    # layout and glow
            L = L + 2 * ((low - ref_low).abs() * near).sum() / 255 / near.sum()
            L = L + (0.2 * bend(P["y"]) + 2 * bend(F.softplus(P["beta"])) + bend(2 * torch.sigmoid(P["om"]))) / n
            v = self.vertices(P)
            off = ((v["X"] - was[0]) * along[1] - (v["Y"] - was[1]) * along[0]).abs()
            far = (torch.stack([v["X"], v["Y"]]) - was)[:, ends].abs()                 # nor may an end slide along
            L = L + 100 * (F.relu(off - STRAY).sum() + F.relu(far - STRAY).sum()) / n
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
        self.store(P)

    def drawn(self):
        """The new lines as the traces hold them."""
        with torch.no_grad():
            P = self.params()
            v, o, out = self.vertices(P), 0, []
        for n in P["lens"]:
            out.append({k: v[k.upper()][o:o + n].numpy() for k in "xybu"})
            o += n
        return out


class Likeness:
    """tools/score.py's score of one drawing."""

    def __init__(self, bgr, haze, tint, look):
        self.ref = cv2.resize(bgr, (T.TW, T.TH), interpolation=cv2.INTER_AREA)
        grid = lambda a: torch.tensor(a if a.ndim == 2 else a.transpose(2, 0, 1))
        self.cv, self.look = T.Canvas(1, device=torch.device("cpu")), T.look_tensors(look, torch.device("cpu"))
        self.gain = T.tint_gain(grid(tint), (T.TH, T.TW))
        self.haze = T.exposure(self.cv, None, self.look, grid(haze))

    def light(self, strands):
        with torch.no_grad():
            return T.exposure(self.cv, T.pack(strands, self.cv.device), self.look) if strands else torch.zeros(3, T.TH, T.TW)

    def __call__(self, E):
        out = T.tonemap(E * self.gain + self.haze, self.look).permute(1, 2, 0).numpy()[..., ::-1]
        return float(np.mean(list(score.frame_metrics(self.ref, np.clip(out + 0.5, 0, 255).astype(np.uint8)).values())))


def swap(bgr, strands, fine, haze, tint, look):
    """(strands, how many of them are fine lines, stretches replaced, stretches tried, score before, score after)"""
    green = bgr[..., 1].astype(np.float32)
    piles = Piles(followed(green), strands).found
    like = Likeness(bgr, haze, tint, look)
    before = like(like.light(strands))
    if not piles:
        return strands, fine, 0, 0, before, before
    owner = [np.full(len(w["x"]), -1) for w in strands]                # which stretch takes over each vertex
    for k, p in enumerate(piles):
        for w, o in zip(strands, owner):
            o[lasting(Piles.on(*p, w)[0], w) & (o < 0)] = k

    def rest(taken):
        out, n = [], 0
        for i, (w, o) in enumerate(zip(strands, owner)):
            q = cut(w, np.isin(o, taken))
            n += len(q) * (i >= len(strands) - fine)
            out += q
        return out, n

    f = Single(bgr, [], haze, tint, look, np.zeros((T.TH, T.TW), np.float32))
    f.picture()                                                         # works out the haze and the tint
    with torch.no_grad():
        f.fixed = T.exposure(f.canvas(S.CLIP), T.pack(rest(range(len(piles)))[0], f.dev), f.look_t) * f.gain + f.hazy
    of = [k for k, p in enumerate(piles) for _ in range(f.lay(*p))]
    area = np.zeros(green.shape, np.uint8)
    for p in piles:
        for x, y, h in zip(*p):
            cv2.circle(area, (round(x), round(y)), round(h + 5), 1, -1)
    f.refine(torch.tensor(area[round(f.y0 * S.CLIP):round(f.y1 * S.CLIP)].astype(np.float32)))
    new = f.drawn()

    # what each swap does to the score. Light adds up, so it's worked out once
    keep = [k for k in sorted(set(of)) if before - like(like.light(rest([k])[0]) + like.light([w for w, q in zip(new, of) if q == k])) <= LOSS]

    def made(taken):
        lines, n = rest(taken)
        k = len(lines) - n
        out = lines[:k] + [w for w, q in zip(new, of) if q in taken] + lines[k:]
        return out, n, len(taken), len(piles), before, like(like.light(out))

    full = T.Canvas(S.CLIP, device=torch.device("cpu"))
    grid = lambda a: torch.tensor(a if a.ndim == 2 else a.transpose(2, 0, 1))
    def seen(lines):
        with torch.no_grad():
            E = T.exposure(full, T.pack(lines, full.device), like.look, grid(haze), grid(tint))
            return cv2.GaussianBlur(T.tonemap(E, like.look)[1].numpy(), (0, 0), 0.7)
    had = seen(strands)
    for _ in range(4):                                                  # where a gap opens, the old line comes back
        now, back = cv2.dilate(seen(made(keep)[0]), np.ones((3, 3))), 0
        for w, o in zip(strands, owner):
            at, cutout = clip_px(w), np.isin(o, keep)
            if not cutout.any():
                continue
            light = sample(had, *at)
            gone = cutout & (light > LIT) & (w["b"] > SEEN) & (w["u"] < 1) & (sample(now, *at) < DIP * light)
            if gone.any():
                gone = np.convolve(gone, np.ones(5))[2:-2] > 0
                back += (gone & cutout).any()
                o[gone] = -1
        if not back:
            break
    return made(keep)


# ------------------------------------------------------------------ driver
def single_one(job):
    (c, bgr), src, out = job
    torch.set_num_threads(1)
    torch.set_flush_denormal(True)
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    look = {**T.load_look(src), **info.get("look", {})}
    lines, n, taken, tried, before, after = swap(bgr, strands, info["n_detail"], haze, tint, look)
    T.save_trace(T.frame_path(c, out), lines, haze, {**info, "n_strands": len(lines), "n_wisps": n, "n_detail": n, "n_single": taken}, tint)
    return f"c{c:04d}: {taken} of {tried} piles, {len(strands)} -> {len(lines)} strands, likeness {before:.5f} -> {after:.5f}, {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="recolour.py's traces")
    ap.add_argument("--out", required=True)
    ap.add_argument("--jobs", type=int, default=1)
    ap.add_argument("--skip-done", action="store_true")
    args = ap.parse_args()
    frames = CONTENT if args.all else [T.content_index(f) for f in args.frames or []]
    if args.skip_done:
        frames = [c for c in frames if not os.path.exists(T.frame_path(c, args.out))]
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "look.json"), "w") as f:
        json.dump(T.load_look(args.traces), f, indent=1)
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        for line in pool.imap_unordered(single_one, ((f, args.traces, args.out) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
