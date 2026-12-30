"""Take out what the drawings copied from the clip's compression, and draw thick strokes as strokes.

Two things went wrong in the steps before, although the drawings came closer to the clip:

* detail.py adds a line wherever the drawing is still darker than the clip along some
  path. Beside a bright stroke that is often only the stroke's own edge, or a streak
  from compression. In 4K those lines are whiskers. Here a fine line stays only
  where the clip itself shows a line: brighter than both its sides, by more than
  compression explains (noise.py).
* a line can be about 12 px wide at most, and with soft edges. Where the clip has a
  thicker or flatter stroke, smooth.py piled up several lines that zig-zag through it. Here
  such a stroke is measured in the clip, its middle line and its width are smoothed, and
  it's drawn as a bundle of parallel lines that fill it evenly. The pile is removed.
  The bundle in the middle of the picture really is many lines, so it is left alone.

Then the brightness of everything, and slightly the place of the lines, is fitted again.
It runs after relight.py and before recolour.py.

    python -m tools.trace.noise --traces A --jobs 4 --out /tmp/noise.npy
    python -m tools.trace.tidy --all --jobs 4 --traces A --noise /tmp/noise.npy --out B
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
sys.path[:0] = [ROOT, os.path.join(ROOT, "tools", "web")]
import curves  # noqa: E402,F401  (before numpy: sets its thread count)
import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402
from scipy.sparse import coo_matrix  # noqa: E402
from scipy.sparse.csgraph import dijkstra  # noqa: E402
from skimage.morphology import skeletonize  # noqa: E402

from src import traces as T  # noqa: E402
from tools.trace import detail as D  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import relight as R  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT, isp  # noqa: E402

# Lengths here are in clip px (1280x720) unless they say otherwise.
# --- fine lines
SIDES = 1.6, 2.2, 3.0, 3.8      # how far from a line its sides are looked at. The darkest counts, or the next line of a net would
ALONG = 3.5         # sigma of the averaging along the line
STAND_OUT, GO_ON = 0.9, 0.1     # a line must somewhere beat both sides by this share of the noise, and goes on while it beats them by that
OVER = 0.5          # plus this many levels
BRIDGE = 20         # a shorter stretch that doesn't stand out is kept, if the line goes on after it
JOIN = 5            # px that a kept stretch goes on at both ends
SOFT = 0.8          # a line wider than this (0..2) is part of a glow, not a line, and stays: it can't show as a whisker
# --- thick strokes
ZOOM = 2            # the outline is measured at twice the clip's size
THICK, THIN = 5.0, 3.0         # half-width that a stroke must reach somewhere, and must keep
CLOUD = 16.0        # half-width from which it's a cloud and not a stroke
MIDDLE, BUNDLE = 360, 14    # row of the centre line, and how far from it lines overlap too much to tell strokes apart
DARK_SIDES = 0.45   # share of the stroke's light that its surroundings may have
EVEN = 3.0          # sigma of the smoothing of a stroke's middle line and width
SHARES = 0.7, 0.0   # ... or this share of its half-width, if that is more. The first that works is used
EDGE = 1.2          # how far the outermost line of a bundle is from the stroke's edge
INTO = 2            # control points that a line goes on into a thick stroke, so that it keeps its bend there
GAP = 3.2           # widest gap between lines of a bundle
BUNDLE_KNOT = 8.0  # px of a stroke per control point of its brightness
# --- fit
ITERS = 60
BEND, UNEVEN = 2e-5, 1e-3       # five times detail.py's
STIFF = 5e-5        # price of bends in how bright, where and how wide a thick stroke is
INVENT = 6.0        # price of streaks where the clip has none
PLAIN = 5.0         # levels of fine detail (between the two sigmas below) above which the clip isn't plain
FINE = 0.7, 2.5


def bell(v, sigma):
    """v averaged along its length; its ends stay where they are."""
    r = min(int(3 * sigma) + 1, len(v) - 1)
    k = np.exp(-np.arange(-r, r + 1) ** 2 / 2 / sigma ** 2)
    return np.convolve(np.pad(v, r, mode="reflect", reflect_type="odd"), k / k.sum(), "valid")


def sample(img, x, y):
    return cv2.remap(img, np.float32(x)[None], np.float32(y)[None], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[0]


def across(x, y):
    """Unit normals of a curve."""
    tx, ty = np.gradient(x), np.gradient(y)
    n = np.hypot(tx, ty) + 1e-9
    return -ty / n, tx / n


# ------------------------------------------------------------------ fine lines
def stands_out(luma, noise, x, y):
    """For points 1 px apart: is the clip brighter here than on both sides of the line? A stretch counts if some
    of it clearly is: most of a net's faint lines is close to the noise, but they go on for longer than noise does."""
    nx, ny = across(x, y)
    k = np.exp(-np.arange(-8, 9) ** 2 / 2 / ALONG ** 2)
    count = np.convolve(np.ones(len(x)), k, "full")[8:-8]
    mean = lambda v: np.convolve(v, k, "full")[8:-8] / count
    at = lambda o: mean(sample(luma, x + o * nx, y + o * ny))
    middle = np.max([at(o) for o in (-0.7, 0, 0.7)], 0)
    sides = [np.min([at(s * o) for o in SIDES], 0) for s in (-1, 1)]
    lead, noise = middle - np.maximum(*sides) - OVER, mean(sample(noise, x, y))
    clear, on = lead > STAND_OUT * noise, lead > GO_ON * noise
    for r in np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1):
        on[r] &= clear[r].any()
    return on


def real_parts(strand, luma, noise, strokes):
    """The pieces of a fine line that the clip shows, outside the thick strokes."""
    v = np.stack([strand[k].astype(float) for k in "xybu"], 1)
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(v[:, :2], axis=0).T))]) * S.CLIP
    if s[-1] < 4:
        return []
    t = np.arange(0, s[-1], 1.0)
    p = np.stack([np.interp(t, s, q) for q in v.T], 1)
    x, y = ((p[:, i] + 0.5) * S.CLIP - 0.5 for i in (0, 1))
    on = (stands_out(luma, noise, x, y) | (p[:, 3] > SOFT)) & (sample(strokes, x, y) < 0.5)
    runs = np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1)
    for r in runs[1:-1]:
        if not on[r[0]] and len(r) < BRIDGE:
            on[r] = True
    on = np.convolve(on, np.ones(2 * JOIN + 1), "full")[JOIN:-JOIN] > 0.5     # its ends may lie in the glow of the line it joins
    if on.all():
        return [strand]
    out = []
    for r in np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1):
        if on[r[0]] and len(r) >= D.SHORT * S.CLIP:
            q = p[r[0]:r[-1] + 1:3]
            out.append(dict(zip("xybu", q.astype(np.float32).T)))
    return out


# ------------------------------------------------------------------ thick strokes
def longest_paths(skeleton):
    """The longest path in each piece of a skeleton, as [n, 2] arrays of x, y."""
    n, label = cv2.connectedComponents(skeleton.astype(np.uint8), connectivity=8)
    ys, xs = np.nonzero(skeleton)
    H, W = skeleton.shape
    index = np.full((H, W), -1)
    index[ys, xs] = np.arange(len(ys))
    I, J, V = [], [], []
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a = index[:H - dy, max(0, -dx):W - max(dx, 0)]
        b = index[dy:, max(dx, 0):W + min(dx, 0)]
        m = (a >= 0) & (b >= 0)
        I.append(a[m]); J.append(b[m]); V.append(np.full(m.sum(), math.hypot(dy, dx)))
    graph = coo_matrix((np.concatenate(V), (np.concatenate(I), np.concatenate(J))), shape=(len(ys),) * 2).tocsr()
    label = label[ys, xs]
    for k in range(1, n):
        m = np.nonzero(label == k)[0]
        if len(m) < 4:
            continue
        d = dijkstra(graph, directed=False, indices=m[0])
        a = m[np.argmax(d[m])]
        d, before = dijkstra(graph, directed=False, indices=a, return_predecessors=True)
        q = [m[np.argmax(d[m])]]
        while q[-1] != a:
            q.append(before[q[-1]])
        yield np.stack([xs[q], ys[q]], 1)


def thick_strokes(rgb):
    """Middle line and half-width of the clip's thick strokes: a list with, for each
    stroke, one (x, y, h) per smoothing in SHARES. Its points are 0.5 px apart."""
    g = rgb[..., 1].astype(np.float32)
    b = cv2.GaussianBlur(g, (0, 0), 0.8)
    peak = cv2.GaussianBlur(cv2.dilate(b, np.ones((13, 13))), (0, 0), 3)
    big = lambda v: cv2.resize(v, None, fx=ZOOM, fy=ZOOM, interpolation=cv2.INTER_CUBIC)
    b = big(b)
    inside = (b > 0.5 * big(peak)) & (b > 45)
    r = cv2.distanceTransform(inside.astype(np.uint8), cv2.DIST_L2, 5) / ZOOM
    middle = skeletonize(inside) & (r > THIN)
    row = int(MIDDLE * ZOOM)
    middle[row - BUNDLE * ZOOM:row + BUNDLE * ZOOM] = False
    out = []
    for q in longest_paths(middle):
        x, y = ((q[:, i] + 0.5) / ZOOM - 0.5 for i in (0, 1))
        h = r[q[:, 1], q[:, 0]]
        if np.hypot(np.diff(x), np.diff(y)).sum() < 4 or not THICK < h.max() < CLOUD:
            continue
        raw = x, y, h
        x, y, h = (bell(v, EVEN * ZOOM) for v in raw)
        nx, ny = across(x, y)
        at = lambda o: sample(g, x + o * nx, y + o * ny)
        light = np.median([at(o * h) for o in np.linspace(-0.55, 0.55, 7)], 0)
        sides = np.maximum(at(h + 3.5), at(-h - 3.5))
        if (sides < DARK_SIDES * light).mean() > 0.6:
            out.append([(x, y, h) if k * h.max() <= EVEN else tuple(bell(v, k * h.max() * ZOOM) for v in raw) for k in SHARES])
    return out


def bundle(x, y, h):
    """Parallel lines that fill a stroke evenly: controls (trace px) whose b is the place along the stroke, 0..1,
    and whose u is the light they need for the same brightness everywhere (the space to their neighbours, trace px)."""
    s = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
    t = s / s[-1]
    # round ends: go on straight, each line as far as the end is round there
    k = min(8, len(x) - 1)
    ends = []
    for i, j in ((0, k), (-1, -1 - k)):
        d = np.arange(0.5, h[i], 0.5)
        ux, uy = x[i] - x[j], y[i] - y[j]
        l = math.hypot(ux, uy) + 1e-9
        ends.append((x[i] + d * ux / l, y[i] + d * uy / l, np.full(len(d), h[i]), np.full(len(d), t[i]), d))
    a, b = [v[::-1] for v in ends[0]], ends[1]
    x, y, h, t, past = (np.concatenate([p, q, r]) for p, q, r in zip(a, (x, y, h, t, np.zeros(len(x))), b))
    room = np.maximum(h - EDGE, 0.8)
    n = max(2, math.ceil(2 * room.max() / GAP) + 1)
    space = 2 * room / (n - 1) / S.CLIP
    nx, ny = across(x, y)
    out = []
    for o in np.linspace(-1, 1, n):
        px, py = x + o * room * nx, y + o * room * ny
        ahead = np.gradient(px) * ny - np.gradient(py) * nx      # on the inside of a sharp bend a parallel line would run backwards
        on = (ahead > 0.02) & (past <= math.sqrt(1 - o * o) * room)
        q = np.stack([px, py, t, space], 1)[on]
        if len(q) < 4:
            continue
        for a, b in pieces(q[:, 0]):
            r = q[a:b + 1]
            r = r if r[-1, 0] > r[0, 0] else r[::-1]
            up, down = np.maximum.accumulate(r[:, 0]), np.minimum.accumulate(r[::-1, 0])[::-1]
            tx = ((up + down) / 2 + 0.5) / S.CLIP - 0.5 + 0.001 * np.arange(len(r))
            c = S.controls_from_path(tx, (r[:, 1] + 0.5) / S.CLIP - 0.5, r[:, 2] + 0.02, r[:, 3], S.KNOT)
            if c is not None:
                c["at"] = np.clip(c.pop("b") - 0.02, 0, 1)
                c["space"] = c.pop("u")
                k = np.clip(np.interp(c["at"], t, np.arange(len(t))), 0, len(t) - 1).astype(int)
                c["side"] = np.stack([nx[k], ny[k], np.full(len(k), o)]).astype(np.float32)
                out.append(c)
    return out


def pieces(x):
    """(first, last) of the stretches in which x only rises or only falls, but for D.BACK px."""
    cuts, start, sign, far = [0], 0, 0, 0
    for i in range(1, len(x)):
        if sign == 0:
            if abs(x[i] - x[start]) > D.BACK:
                sign, far = np.sign(x[i] - x[start]), i
        elif (x[i] - x[far]) * sign >= 0:
            far = i
        elif (x[far] - x[i]) * sign > D.BACK:
            cuts.append(far)
            start, sign, far = far, -sign, i
    return list(zip(cuts, cuts[1:] + [len(x) - 1]))


# ------------------------------------------------------------------ fit
class Tidy(R.Relight):
    """self.strands: the lines of smooth.py, then the bundles (n_lines covers both), then the fine lines."""

    def __init__(self, bgr, strands, n_fine, haze, tint, look, noise, use=None):
        rgb = np.ascontiguousarray(bgr[..., ::-1])
        luma = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
        noise = cv2.resize(noise.astype(np.float32), (rgb.shape[1], rgb.shape[0]))
        # use: which smoothing each stroke has, or None for a stroke that stays a pile
        found = thick_strokes(rgb)
        self.use = [0] * len(found) if use is None else use
        strokes = [q[k] for q, k in zip(found, self.use) if k is not None]
        self.strokes = strokes
        area = np.zeros(luma.shape, np.float32)              # where the bundles take over
        for x, y, h in strokes:
            s = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
            size = np.minimum(h + 1, 0.7 * np.minimum(s, s[-1] - s))      # a line that runs into the stroke goes on up to its end
            for px, py, ph in zip(x[::2], y[::2], size[::2]):
                if ph > 0.5:
                    cv2.circle(area, (round(px * 16), round(py * 16)), round(ph * 16), 1, -1, cv2.LINE_8, 4)
        lines, fine = strands[:len(strands) - n_fine], strands[len(strands) - n_fine:]
        self.length = lambda st: sum(np.hypot(np.diff(w["x"]), np.diff(w["y"])).sum() for w in st)
        before = self.length(fine)
        fine = [p for w in fine for p in real_parts(w, luma, noise, area)]
        self.kept = self.length(fine) / max(before, 1)
        super().__init__(bgr, lines + fine, len(fine), haze, tint, look)
        lines, fine = self.strands[:self.n_lines], self.strands[self.n_lines:]
        lines = [p for w in lines for p in self.outside(w, area)]
        self.start, self.bundles, n = len(lines), [], 0
        level = isp(np.float32(0.12))
        for x, y, h in strokes:
            b = bundle(x, y, h)
            if not b:
                continue
            k = max(3, round(np.hypot(np.diff(x), np.diff(y)).sum() / S.CLIP / BUNDLE_KNOT) + 1)
            for c in b:
                L = np.hypot(np.diff(c["x"]), np.diff(c["y"])).sum()
                lines.append({"x": c["x"], "y": c["y"], "b": np.full(len(c["x"]), 0.1, np.float32), "u": np.full(len(c["x"]), 1.0, np.float32),
                              "m": max(4, math.ceil(L / S.VSTEP) + 1)})
                self.bundles.append((n + c["at"] * (k - 1), c["space"], c["side"]))
            n += k
        self.even = torch.full((n,), float(level), requires_grad=True)    # brightness of the bundles
        self.shape = torch.zeros(2, n, requires_grad=True)       # how far the bundles move sideways and widen, trace px
        self.knots = n
        self.n_lines = len(lines)
        self.n_bundles = len(lines) - self.start
        self.strands = lines + fine
        self.area = area

    def outside(self, w, area):
        """The pieces of a line that aren't in a thick stroke."""
        x, y = ((w[k] + 0.5) * S.CLIP - 0.5 for k in "xy")
        on = sample(area, x, y) < 0.5
        if on.all():
            return [w]
        out = []
        for r in np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1):
            if not on[r[0]] or w["b"][r].max() <= 0.01:
                continue
            c = {k: w[k][max(0, r[0] - INTO):r[-1] + 1 + INTO].copy() for k in "xybu"}
            if len(c["x"]) >= 4:
                c["m"] = max(4, math.ceil(np.hypot(np.diff(c["x"]), np.diff(c["y"])).sum() / S.VSTEP) + 1)
                out.append(c)
        return out

    def params(self):
        P = super().params()
        if getattr(self, "n_bundles", 0):
            at = np.concatenate([a for a, _, _ in self.bundles])
            i = np.minimum(at.astype(int), self.knots - 2)
            P["b_i"], P["b_f"] = torch.tensor(i), torch.tensor((at - i).astype(np.float32))
            P["b_w"] = torch.tensor(np.concatenate([w for _, w, _ in self.bundles]).astype(np.float32))
            P["b_n"] = torch.tensor(np.concatenate([q for _, _, q in self.bundles], 1))
            sid = P["sid"]
            P["b_on"] = torch.nonzero((sid >= self.start) & (sid < self.n_lines)).squeeze(1)
        return P

    def controls(self, P):
        c = super().controls(P)
        if "b_on" in P:
            along = lambda e: e[P["b_i"]] * (1 - P["b_f"]) + e[P["b_i"] + 1] * P["b_f"]
            v = along(F.softplus(self.even)) * P["b_w"]
            move = along(self.shape[0]) + along(self.shape[1]) * P["b_n"][2]
            for q, k in enumerate("xy"):
                c[k] = c[k].index_add(0, P["b_on"], move * P["b_n"][q])
            c["b"] = c["b"].index_copy(0, P["b_on"], v.clamp(max=S.B_MAX))
            c["u"] = c["u"].index_fill(0, P["b_on"], 1.0)
        return c

    def refine(self, iters=ITERS):
        P = self.params()
        sid = P["sid"]
        fixed = (sid >= self.start) & (sid < self.n_lines)
        ids = torch.arange(len(self.strands))
        fixed0 = (ids >= self.start) & (ids < self.n_lines)
        begin = {k: P[k].detach().clone() for k in ("y", "gap", "x0")}
        opt = torch.optim.Adam([{"params": [self.strength], "lr": 0.06}, {"params": [P["y"], P["x0"]], "lr": 0.04}, {"params": [P["gap"]], "lr": 0.02},
                                {"params": [P["beta"], P["om"]], "lr": 0.08}, {"params": [self.even], "lr": 0.3}, {"params": [self.shape], "lr": 0.3}])
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
        ref, inner = self.ref.rgb, sid[2:] == sid[:-2]
        streaks = lambda v: S.soften(v, FINE[0]) - S.soften(v, FINE[1])
        detail = cv2.GaussianBlur(streaks(self.ref.ly[None])[0].numpy() ** 2, (0, 0), 1.5)
        plain = torch.tensor(np.exp(-detail / PLAIN ** 2)) * (self.ref.ly > 40)
        bend = lambda v: (v[2:] - 2 * v[1:-1] + v[:-2])[inner].abs().sum()
        for it in range(iters):
            out = self.render(P, 1)
            if it % 20 == 0:
                lit = self.lit(out.detach())
                n = lit.sum()
            b = F.softplus(P["beta"])
            L = 1 - (M.ssim_map(self.ref.ly, M.luma(out)) * lit).sum() / n + 4 * (out - ref).abs().sum() / 255 / n
            L = L + R.LIGHT * b[~fixed].sum() * R.KNOT / T.TW + BEND * bend(P["y"]) + UNEVEN * bend(b)
            L = L + 1e-4 * self.strength.abs().sum() / 100
            L = L + INVENT * (streaks(M.luma(out)[None])[0].abs() * plain).sum() / 255 / n
            if self.knots > 2:
                L = L + STIFF * (self.even[2:] - 2 * self.even[1:-1] + self.even[:-2]).abs().sum()
                L = L + STIFF * (self.shape[:, 2:] - 2 * self.shape[:, 1:-1] + self.shape[:, :-2]).abs().sum()
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            with torch.no_grad():
                self.strength.clamp_(-3, 1)
                self.shape.clamp_(-3, 3)
                P["y"][fixed], P["gap"][fixed], P["x0"][fixed0] = begin["y"][fixed], begin["gap"][fixed], begin["x0"][fixed0]
        self.store(P)
        self.shape = torch.zeros_like(self.shape)                    # the stored lines have moved
        for w in self.strands[self.start:self.n_lines]:
            up, down = np.maximum.accumulate(w["x"]), np.minimum.accumulate(w["x"][::-1])[::-1]
            w["x"] = ((up + down) / 2 + 0.002 * np.arange(len(up))).astype(np.float32)
        return float(L.detach())


    def errors(self, out):
        """For each thick stroke, how far the picture `out` is from the clip: in light, in dents and streaks inside, and
        in light where it's furthest. In levels."""
        blur = lambda v, k: cv2.GaussianBlur(v, (0, 0), k)
        a, b = M.luma(out).numpy(), self.ref.ly.numpy()
        light = np.abs(blur(a, 1.5) - blur(b, 1.5))
        spot = blur(light, 6)
        dents = ((blur(a, 1) - blur(a, 4)) - (blur(b, 1) - blur(b, 4))) ** 2
        res = []
        for x, y, h in self.strokes:
            m = np.zeros((2, *a.shape), np.uint8)
            for px, py, ph in zip(x[::2], y[::2] - self.y0 * S.CLIP, h[::2]):
                for k, size in enumerate((1.6 * ph + 2, 0.85 * ph)):
                    cv2.circle(m[k], (round(px), round(py)), max(1, round(size)), 1, -1)
            res.append((float(light[m[0] > 0].mean()), math.sqrt(float(dents[m[1] > 0].mean())), float(spot[m[0] > 0].max())))
        return res


# ------------------------------------------------------------------ driver
POOR = 3.0          # a pile is replaced if it's at least this many levels from the clip: where lines draw a stroke well, they stay
WORSE = 1.5, 1.3    # and if the new stroke is at most this many times as far, and as dented. It may be further, as it can't follow every bump
ASTRAY = 8.0        # and if no spot of it is this many levels further: a stroke that fills the gap between two is
TRIAL = 20, 1.5     # iterations of a short fit that shows which strokes don't work at all, and how much more it allows


def tidy_one(job):
    (c, bgr), src, out, noise = job
    torch.set_num_threads(1)
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    look = {**T.load_look(src), **info.get("look", {})}
    n = info["n_detail"]
    f = Tidy(bgr, strands, n, haze, tint, look, noise)
    pile, use = [], []
    if f.strokes:
        old = R.Relight(bgr, strands, n, haze, tint, look)
        with torch.no_grad():
            pile = f.errors(old.render(old.params(), 1))
        use = [0 if light >= POOR else None for light, *_ in pile]
    trial = any(k is not None for k in use)
    while True:                                  # until no new stroke is too far from the clip
        f = Tidy(bgr, strands, n, haze, tint, look, noise, use)
        loss = f.refine(TRIAL[0] if trial else ITERS)
        with torch.no_grad():
            new = iter(f.errors(f.render(f.params(), 1)))
        ok = True
        for i, k in enumerate(use):
            if k is None:
                continue
            now = next(new)
            if any(a > w * (TRIAL[1] if trial else 1) * b for a, b, w in zip(now, pile[i], WORSE)) or (not trial and now[2] > pile[i][2] + ASTRAY):
                use[i] = k + 1 if k + 1 < len(SHARES) else None
                ok = False
        if ok and not trial:
            break
        trial = not ok and trial and any(k is not None for k in use)
    f.drop_unseen()
    lines, haze, _ = f.result()
    n = len(lines) - f.n_lines
    T.save_trace(T.frame_path(c, out), lines, haze, {**info, "n_strands": len(lines), "n_wisps": n, "n_detail": n, "n_bundles": f.n_bundles}, tint)
    return f"c{c:04d}: {f.start} lines, {f.n_bundles} in {len(f.strokes)} of {len(use)} thick strokes {[(round(float(x.mean())), round(float(y.mean()))) for x, y, _ in f.strokes]}, {n} fine ones (were {info['n_detail']}, {f.kept:.0%} of their length kept), loss {loss:.4f}, {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="relight.py's traces")
    ap.add_argument("--noise", required=True, help="noise.py's file")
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
    noise = np.load(args.noise, mmap_mode="r")
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        for line in pool.imap_unordered(tidy_one, ((f, args.traces, args.out, np.array(noise[f[0] // 2, 0])) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
