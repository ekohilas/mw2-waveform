"""Give short, thick bits of lines the light they still miss, and take some where there is too much.

Where a thin line gets thick for a few px, the lines of the steps before stay too thin and too
dark, by up to a third. They have one control point every 6 px, and detail.py only adds thin
lines. recolour.py then matches red and blue to the clip but can't raise the green, which left
these knots pinkish.

This step looks for spots where the drawing is clearly darker than the clip even when both are
blurred, by more than compression explains (noise.py). On each it lays one short, soft stroke,
and fits only those: where they lie, how bright and how wide they are. The other lines and the
haze stay as they are. A soft stroke can't draw the clip's streaks.

At the end dim() takes light from the lines where the drawing is clearly brighter than the clip.

It runs after tidy.py and before recolour.py.

    python -m tools.trace.knots --all --jobs 4 --traces A --noise /tmp/noise.npy --out B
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

from src import traces as T  # noqa: E402
from tools.trace import detail as D  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402

# Lengths are in clip px (1280x720), light in levels of 255.
BLUR = 1.5          # sigma of the blur in which the drawing is compared with the clip
DARK, EDGE = 14.0, 7.0      # a spot must miss this much light somewhere, and reaches as far as it misses that
NOISE = 0.5         # and more than this share of the noise, which is that of single pixels
SMALL, LONG = 10, 60        # px that a spot must cover, and the longest that one stroke is laid on
SHORTEST = 9.0      # length of the shortest stroke
ROUND = 2.0         # a spot that isn't this many times longer than wide gets a level stroke: a steep one shows as a stripe
SOFTEST, SHARPEST = 1.9, 1.1        # range of the strokes' width (0..2) at the start; they can't get sharper than SHARPEST
KNOT = 5.0          # trace px per control point
ROUNDS = 4
FAINT = 0.02        # a stroke that never gets brighter is dropped
ITERS = 25
DIM = 1.0           # levels that the drawing may be too bright, on top of the noise
DIM_ROUNDS = 4
BEND, UNEVEN = 0.02, 5.0       # price of bends, and of changes of brightness along a stroke


class Knots(D.Detail):
    """self.strands: the new strokes. Everything else is fixed light."""

    def __init__(self, bgr, strands, haze, tint, look, noise):
        super().__init__(bgr, strands, 0, haze, tint, look)
        self.knot, self.vstep, self.strength = KNOT, 2.0, self.strength.detach()
        self.fixed = None
        crop = slice(round(self.y0 * S.CLIP), round(self.y1 * S.CLIP))
        self.noise = cv2.GaussianBlur(cv2.resize(noise.astype(np.float32), (bgr.shape[1], bgr.shape[0]))[crop], (0, 0), BLUR)

    def picture(self):
        with torch.no_grad():
            return self.render(self.params(), 1)

    def exposure(self, P, s, look_t):
        if self.fixed is None:                          # the haze and the tint don't change here
            full = (round(T.TH * S.CLIP), round(T.TW * S.CLIP))
            rows = slice(round(self.y0 * S.CLIP), round(self.y1 * S.CLIP))
            with torch.no_grad():
                self.gain = T.tint_gain(self.tint, full)[:, rows]
                self.hazy = T.upsample(self.haze_grids(), full)[:, rows] * look_t["haze_rgb"].view(3, 1, 1)
                self.fixed = super().exposure({}, s, look_t)
        return self.fixed + T.exposure(self.canvas(S.CLIP), self.vertices(P), look_t) * self.gain if "y" in P else self.fixed

    def find(self):
        """Lay a stroke on every dark spot. Returns how many."""
        out = self.picture()
        blur = lambda v: cv2.GaussianBlur(v, (0, 0), BLUR)
        miss = blur(self.ref.ly.numpy() - M.luma(out).numpy()) - NOISE * self.noise
        light = lambda v: (-torch.log((1 - v / 255 - self.look_t["offset"]).clamp(min=2e-3))).clamp(min=0) ** (1 / self.look_t["contrast"])
        dE = blur((light(self.ref.rgb[1]) - light(out[1])).numpy())
        peak = S.peaks(self.look_t)
        n, label, stats, _ = cv2.connectedComponentsWithStats((miss > EDGE).astype(np.uint8), connectivity=8)
        added = 0
        for k in range(1, n):
            if stats[k, cv2.CC_STAT_AREA] < SMALL:
                continue
            x0, y0, w, h = stats[k, :4]
            ys, xs = np.nonzero(label[y0:y0 + h, x0:x0 + w] == k)
            ys, xs = ys + y0, xs + x0
            m = miss[ys, xs]
            if m.max() < DARK:
                continue
            p = np.stack([xs, ys], 1).astype(float)
            c = np.average(p, 0, weights=m)
            val, vec = np.linalg.eigh(np.cov((p - c).T, aweights=m) + 0.1 * np.eye(2))
            if val[1] < ROUND ** 2 * val[0]:
                vec, val = np.array([[0.0, 1.0], [1.0, 0.0]]), np.array([np.average((p[:, 1] - c[1]) ** 2, weights=m)])
            along, across = (p - c) @ vec[:, 1], (p - c) @ vec[:, 0]
            a, b = np.percentile(along, [4, 96])
            if b - a > LONG:
                continue
            if b - a < SHORTEST:
                a, b = (a + b - SHORTEST) / 2, (a + b + SHORTEST) / 2
            t = np.linspace(a, b, max(5, int(b - a)))
            near = np.exp(-(t[:, None] - along[None]) ** 2 / 2 / 3 ** 2) * m[None] + 1e-6
            q = c + t[:, None] * vec[:, 1] + (near @ across / near.sum(1))[:, None] * vec[:, 0]        # its middle line
            if q[-1, 0] < q[0, 0]:
                q = q[::-1]
            x = np.maximum.accumulate(q[:, 0]) + 0.002 * np.arange(len(q))
            sigma = math.sqrt(max(val[0], 0.5)) / S.CLIP                     # trace px
            wide = [math.hypot(self.look["sigma"][0], v) for v in (0, *self.look["soft_sigma"])]
            u = float(np.clip(np.interp(sigma, wide, [0, 1, 2]), SHARPEST, SOFTEST))
            i = np.clip(np.round(q).astype(int), 0, np.array(miss.shape[::-1]) - 1)
            v = np.clip(dE[i[:, 1], i[:, 0]] / np.interp(u, [0, 1, 2], peak), 0.01, 1.0)
            s = S.controls_from_path((x + 0.5) / S.CLIP - 0.5, (q[:, 1] + 0.5) / S.CLIP - 0.5 + self.y0, v, np.full(len(x), u), KNOT)
            if s is not None:
                self.strands.append(s)
                added += 1
        return added

    def refine(self, iters=ITERS):
        P = self.params()
        opt = torch.optim.Adam([{"params": [P["y"], P["x0"]], "lr": 0.08}, {"params": [P["gap"]], "lr": 0.03},
                                {"params": [P["beta"]], "lr": 0.1}, {"params": [P["om"]], "lr": 0.08}])
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
        soft = lambda v: S.soften(v[None], 1.0)[0]
        ref, inner = soft(self.ref.ly), P["sid"][2:] == P["sid"][:-2]
        bend = lambda v: (v[2:] - 2 * v[1:-1] + v[:-2])[inner].abs().sum()
        least = math.log(SHARPEST / (2 - SHARPEST))
        for it in range(iters):
            b = F.softplus(P["beta"])
            miss = soft(M.luma(self.render(P, 1))) - ref
            L = torch.where(miss > 0, miss ** 2, miss ** 2 / 2).sum() / 255 + BEND * bend(P["y"]) + UNEVEN * bend(b)
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            with torch.no_grad():
                P["om"].clamp_(min=least)
        self.store(P)

    def fit(self):
        for _ in range(ROUNDS):
            if not self.find():
                break
            self.refine()
            self.strands = [w for w in self.strands if w["b"].max() > FAINT]
        return self


def dim(f, strands):
    """Take light from the lines where the drawing is clearly brighter than the clip, blurred as in find()."""
    blur = lambda v: cv2.GaussianBlur(v, (0, 0), BLUR)
    power = float(f.look_t["contrast"])
    light = lambda v: np.maximum(-np.log(np.maximum(1 - v / 255 - float(f.look_t["offset"]), 2e-3)), 1e-4) ** (1 / power)
    clip = blur(f.ref.ly.numpy())
    strands = [dict(w) for w in strands]
    splines = []                # only their control points change, or the pack would have to store every vertex
    for w in strands:
        c, m, skip = curves.strand_curve(np.stack([w[k] for k in "xybu"], 1).astype(float))
        B = curves.basis(len(c), m, np.arange(m))[skip:skip + len(w["x"])] if len(c) < len(w["x"]) else None
        splines.append((c[:, 2], B, None if B is None else np.linalg.inv(B.T @ B + 1e-3 * np.eye(len(c)))))
    for _ in range(DIM_ROUNDS):
        with torch.no_grad():
            E = T.exposure(f.canvas(S.CLIP), T.pack(strands, f.dev), f.look_t) * f.gain + f.hazy
            out = blur(M.luma(T.downscale(S.soften(T.tonemap(E, f.look_t), S.SOFT), 1)).numpy())
        most = clip + NOISE * f.noise + DIM
        k = blur(np.where(out > most, np.maximum(light(most) / light(out), 0.7), 1).astype(np.float32))
        for i, (w, (c, B, inv)) in enumerate(zip(strands, splines)):
            x, y = ((v + 0.5) * S.CLIP - 0.5 for v in (w["x"], w["y"] - f.y0))
            b = w["b"] * cv2.remap(k, np.float32(x)[None], np.float32(y)[None], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[0]
            if B is not None:
                c = np.maximum(c + inv @ B.T @ (b - B @ c), 0)
                splines[i], b = (c, B, inv), B @ c
            w["b"] = b.astype(np.float32)
    return strands


# ------------------------------------------------------------------ driver
def knots_one(job):
    (c, bgr), src, out, noise = job
    torch.set_num_threads(1)
    torch.set_flush_denormal(True)            # the far ends of the glows, or it takes several times as long
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    f = Knots(bgr, strands, haze, tint, {**T.load_look(src), **info.get("look", {})}, noise).fit()
    new = []
    if f.strands:
        with torch.no_grad():
            P = f.params()
            v, o = f.vertices(P), 0
            for n in P["lens"]:
                new.append({k: v[k.upper()][o:o + n].numpy() for k in "xybu"})
                o += n
    k = info["n_strands"] - info["n_detail"]                 # before the fine lines
    strands = dim(f, strands[:k] + new + strands[k:])
    T.save_trace(T.frame_path(c, out), strands, haze, {**info, "n_strands": len(strands), "n_knots": len(new)}, tint)
    return f"c{c:04d}: {len(new)} strokes, {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="tidy.py's traces")
    ap.add_argument("--noise", required=True, help="noise.py's file")
    ap.add_argument("--out", required=True)
    ap.add_argument("--jobs", type=int, default=1)
    args = ap.parse_args()
    frames = CONTENT if args.all else [T.content_index(f) for f in args.frames or []]
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "look.json"), "w") as f:
        json.dump(T.load_look(args.traces), f, indent=1)
    noise = np.load(args.noise, mmap_mode="r")
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        for line in pool.imap_unordered(knots_one, ((f, args.traces, args.out, np.array(noise[f[0] // 2, 0])) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
