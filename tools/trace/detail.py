"""Add the fine lines that finish.py's drawings still miss: gaps, rays and nets.

smooth.py and finish.py look for lines column by column, brightest path first. That
suits long curves. It misses short pieces, fans of near-vertical rays, and nets of
many parallel lines. This third step finds what is left over in another way: it
follows every ridge in the difference between the clip and the drawing, in any
direction, and adds the ridges as thin lines of the same kind as before.

smooth.py's lines and the tint stay as they are. The wisps of finish.py are fitted
again together with the new lines. The haze keeps its colours but may change in strength,
because it had taken the place of the missing lines.

    python -m tools.trace.detail --all --jobs 4 --traces A --out out/traces
    python -m tools.trace.detail --frames 101 --traces A --out B          # one drawing

It needs finish.py's traces: a drawing that already has detail can't get it again.
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing
import os
import sys
import time

import cv2
import numpy as np
import torch
import torch.nn.functional as F

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from src import traces as T  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.finish import WISP_KNOT, Finish  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402
from tools.web import curves  # noqa: E402

WIDTH = 0.7         # clip px, sigma of the lines looked for
LENGTHS = ((1.5, 0.6), (4.5, 1.0))     # clip px along the line that are averaged, and how much that counts:
                    # a long average finds rays and nets below the noise, a short one follows tight curves
ANGLES = 18
# (contrast a line must reach somewhere and must keep, of 255 levels, shortest line in
# clip px, iterations)
ROUNDS = ((7, 3, 12, 25), (4.5, 2, 12, 25), (4.5, 2, 12, 25))
DARK, BRIGHT = 30, 0.08         # more contrast needed per level of brightness above DARK: there the clip has more noise than lines
SAME = 0.6          # a new line is dropped if this share of it lies on a line that is there already
BRIDGE = 5          # clip px of a line that may be missing
KNOT = 10.0         # px of line per control point
VSTEP = 4.0         # px between the vertices saved: with so few control points, more would add nothing
BACK = 0.8          # clip px a line may run back in x before it's split
BEND, UNEVEN = 4e-6, 2e-4     # price of bends, and of changes of brightness along a line
SEEN = 3            # smallest change of brightness a line must make, of 255 levels
SHORT = 9           # shortest line kept, px
LAST_ITERS = 25


def line_kernel(angle, length):
    """Filter that answers with the contrast of a thin line in direction `angle`."""
    r = math.ceil(2.5 * length)
    gx, gy = np.meshgrid(np.arange(-r, r + 1.0), np.arange(-r, r + 1.0))
    along, across = gx * math.cos(angle) + gy * math.sin(angle), gy * math.cos(angle) - gx * math.sin(angle)
    q = across ** 2 / WIDTH ** 2
    k = (1 - q) * np.exp(-q / 2) * np.exp(-along ** 2 / (2 * length ** 2))
    k -= k.mean()
    line = k * np.exp(-q / 2)
    return (k / line.sum()).astype(np.float32), (line / line.sum()).astype(np.float32)


def contrast(R, angle, length, keep):
    """Contrast of a line in direction `angle` through each pixel, judged by the pixels in `keep` (None = all)."""
    k, line = line_kernel(angle, length)
    f = lambda a, b: cv2.filter2D(a, cv2.CV_32F, b, borderType=cv2.BORDER_REPLICATE)
    if keep is None:
        return f(R, k)
    seen = f(keep, line)                         # how much of the line isn't hidden
    return np.where(seen > 0.4, f(R * keep, k) / np.maximum(seen, 0.4), 0)


def ridges(R, level, hi, lo, min_len, keep=None):
    """Centre lines of the bright ridges of R: a list of [n, 2] arrays of x, y."""
    angles = np.arange(ANGLES) * math.pi / ANGLES
    C = np.stack([np.max([w * contrast(R, a, l, keep) for l, w in LENGTHS], 0)
                  for a in angles])
    k = C.argmax(0)
    pick = lambda j: np.take_along_axis(C, (j % ANGLES)[None], 0)[0]
    c, before, after = pick(k), pick(k - 1), pick(k + 1)
    turn = 0.5 * (after - before) / np.maximum(2 * c - before - after, 1e-6)
    a = (k + np.clip(turn, -0.5, 0.5)) * math.pi / ANGLES + math.pi / 2       # across the line
    nx, ny = np.cos(a).astype(np.float32), np.sin(a).astype(np.float32)
    gx, gy = np.meshgrid(np.arange(R.shape[1], dtype=np.float32), np.arange(R.shape[0], dtype=np.float32))
    side = [cv2.remap(c, gx + s * nx, gy + s * ny, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) for s in (-1, 1)]
    t = np.clip(0.5 * (side[1] - side[0]) / np.maximum(2 * c - side[0] - side[1], 1e-6), -0.6, 0.6)
    ox, oy = t * nx, t * ny                                   # centre, from the middle of the pixel
    peak = (c >= side[0]) & (c >= side[1])
    c = c - BRIGHT * np.maximum(level - DARK, 0)
    on = (c > lo) & peak
    H, W = R.shape
    free = on.copy()
    ys, xs = np.nonzero(on & (c > hi))
    found = []

    def follow(x, y, ux, uy):
        """Pixels from (x, y) in direction (ux, uy)."""
        out, px, py = [], x + ox[y, x], y + oy[y, x]
        while True:
            best = None
            for r in range(1, BRIDGE + 1):
                qx, qy = px + r * ux, py + r * uy
                for j in range(int(qy + .5) - 1, int(qy + .5) + 2):
                    for i in range(int(qx + .5) - 1, int(qx + .5) + 2):
                        if not (0 <= i < W and 0 <= j < H) or not free[j, i]:
                            continue
                        vx, vy = i + ox[j, i] - px, j + oy[j, i] - py
                        d = math.hypot(vx, vy)
                        if d < 0.5:
                            continue
                        go = (vx * ux + vy * uy) / d
                        al = abs(-ny[j, i] * ux + nx[j, i] * uy)
                        if go < (0.7 if r == 1 else 0.94) or al < (0.75 if r == 1 else 0.92):
                            continue
                        s = c[j, i] * go * al / d
                        if best is None or s > best[0]:
                            best = s, i, j, vx / d, vy / d
                if best:
                    break
            if not best:
                return out
            _, i, j, vx, vy = best
            tx, ty = -ny[j, i], nx[j, i]
            if tx * vx + ty * vy < 0:
                tx, ty = -tx, -ty
            ux, uy = ux + tx + 0.5 * vx, uy + ty + 0.5 * vy
            n = math.hypot(ux, uy)
            ux, uy = ux / n, uy / n
            free[max(0, j - 1):j + 2, max(0, i - 1):i + 2] &= ~near(i, j, tx, ty)
            out.append((i, j))
            px, py = i + ox[j, i], j + oy[j, i]

    gx, gy = np.meshgrid(np.arange(-1, 2), np.arange(-1, 2))

    def near(i, j, tx, ty):
        """The neighbours beside a line, which would only repeat it, and the pixel itself."""
        m = np.abs(gx * tx + gy * ty) < 0.8
        return m[max(0, 1 - j):3 - max(0, j + 2 - H), max(0, 1 - i):3 - max(0, i + 2 - W)]

    for k in np.argsort(-c[ys, xs]):
        x, y = int(xs[k]), int(ys[k])
        if not free[y, x]:
            continue
        tx, ty = -ny[y, x], nx[y, x]
        free[max(0, y - 1):y + 2, max(0, x - 1):x + 2] &= ~near(x, y, tx, ty)
        p = follow(x, y, -tx, -ty)[::-1] + [(x, y)] + follow(x, y, tx, ty)
        q = np.array(p)
        q = np.stack([q[:, 0] + ox[q[:, 1], q[:, 0]], q[:, 1] + oy[q[:, 1], q[:, 0]]], 1)
        if len(q) > 3 and np.hypot(*np.diff(q, axis=0).T).sum() >= min_len:
            found.append(q)
    return found


def one_way(q):
    """Pieces of a line in which x increases: that is all a strand can draw. Neighbours share an end."""
    k = np.exp(-np.arange(-3, 4) ** 2 / 4.5)
    n = len(q)
    p = np.stack([np.convolve(np.pad(v, 3, mode="reflect", reflect_type="odd"), k / k.sum(), "valid") for v in q.T], 1) if n > 4 else q
    x, cuts, s, sign, ext = p[:, 0], [0], 0, 0, 0
    for i in range(1, n):                                     # ext: where x was furthest in the current direction
        if sign == 0:
            if abs(x[i] - x[s]) > BACK:
                sign, ext = np.sign(x[i] - x[s]), i
        elif (x[i] - x[ext]) * sign >= 0:
            ext = i
        elif (x[ext] - x[i]) > BACK if sign > 0 else (x[i] - x[ext]) > BACK:
            cuts.append(ext)
            s, sign, ext = ext, -sign, i
    out = []
    for a, b in zip(cuts, cuts[1:] + [n - 1]):
        r = p[a:b + 1]
        if len(r) < 3:
            continue
        if r[-1, 0] < r[0, 0]:
            r = r[::-1]
        up, down = np.maximum.accumulate(r[:, 0]), np.minimum.accumulate(r[::-1, 0])[::-1]
        out.append(np.stack([(up + down) / 2 + 0.002 * np.arange(len(r)), r[:, 1]], 1))
    return out


def haze_controls(haze, r0, r1):
    """finish.py's controls for one colour of the haze, or the closest ones where it was cut off at 0."""
    c = curves.haze_controls(haze, r0, r1)
    if c.shape != curves.HAZE_GRID:
        U, V = curves.enlarge(curves.HAZE_GRID[0], len(haze))[r0:r1], curves.enlarge(curves.HAZE_GRID[1], haze.shape[1])
        c = np.linalg.pinv(U, rcond=1e-3) @ haze[r0:r1].astype(float) @ np.linalg.pinv(V).T
    return c


class Detail(Finish):
    """self.strands holds the wisps and the new lines; smooth.py's lines are fixed light."""

    def __init__(self, bgr, strands, n_wisps, haze, tint, look, mask=None):
        S.Smooth.__init__(self, bgr, look, knot=WISP_KNOT, mask=mask)
        self.vstep = VSTEP
        lines = strands[:len(strands) - n_wisps]
        with torch.no_grad():
            self.lines = T.exposure(self.canvas(S.CLIP), T.pack(lines, self.dev), self.look_t)
        r0, r1 = curves.lit_rows(haze.max(2))
        hz = np.stack([haze_controls(haze[..., c], r0, r1) for c in range(3)])
        self.haze0 = torch.tensor(np.maximum(hz, 1e-5).astype(np.float32))
        self.strength = torch.zeros(self.hz.shape, requires_grad=True)
        self.seen = torch.zeros(math.ceil(T.TH / 8), 1)
        self.seen[r0:r1] = 1
        self.tint = torch.tensor(tint.transpose(2, 0, 1))
        for w in strands[len(strands) - n_wisps:]:
            c = S.controls_from_path(*(w[k].astype(float) for k in "xybu"), WISP_KNOT)
            if c is not None:
                self.strands.append(c)

    def haze_grids(self):
        h = T.upsample(self.haze0 * torch.exp(self.strength), (math.ceil(T.TH / 8), T.TW // 8))
        return h * self.seen

    def peaks(self):
        """Green light in the middle of a line of b = 1, in each width layer."""
        s, A = self.look_t["sigma"], self.look_t["A"][:, 1]
        return [float((A * s / torch.sqrt(s ** 2 + w ** 2)).sum()) for w in (0.0, *self.look_t["soft_sigma"].tolist())]

    def find(self, hi, lo, min_len):
        """Trace the ridges in what is missing. Returns how many lines that adds."""
        with torch.no_grad():
            P = self.params()
            E = self.exposure(P, 1, self.look_t)
            out = T.downscale(S.soften(T.tonemap(E, self.look_t), S.SOFT), 1)
        R = (self.ref.ly - M.luma(out)).numpy()
        light = lambda v: -torch.log((1 - v / 255 - self.look_t["offset"]).clamp(min=2e-3))
        inv = 1 / self.look_t["contrast"]
        dE = (light(self.ref.rgb[1]).clamp(min=0) ** inv - light(out[1]).clamp(min=0) ** inv).numpy()
        dE = cv2.dilate(dE, np.ones((3, 3), np.uint8))
        level = cv2.GaussianBlur(np.maximum(self.ref.ly.numpy(), M.luma(out).numpy()), (0, 0), 1.5)
        n, peak = 0, self.peaks()[0]
        keep = None if self.keep is None else self.keep.numpy()
        there = np.zeros(R.shape, np.uint8)
        for w in self.strands:
            if np.median(w["u"]) < 0.5:
                x, y = np.round(w["x"] * S.CLIP * 8), np.round((w["y"] - self.y0) * S.CLIP * 8)
                cv2.polylines(there, [np.stack([x, y], 1).astype(np.int32)], False, 1, 2, shift=3)
        for q in ridges(R, level, hi, lo, min_len, None if keep is None else keep.astype(np.float32)):
            i = np.clip(np.round(q).astype(int), 0, np.array(R.shape[::-1]) - 1)
            if there[i[:, 1], i[:, 0]].mean() > SAME:
                continue
            for r in one_way(q):
                i = np.clip(np.round(r).astype(int), 0, np.array(R.shape[::-1]) - 1)
                b = np.clip(dE[i[:, 1], i[:, 0]] / peak, 0.004, 1.0)
                if keep is not None:                        # brightness where hidden: from both sides
                    k = keep[i[:, 1], i[:, 0]]
                    if not k.any():
                        continue
                    b = np.interp(np.arange(len(b)), np.nonzero(k)[0], b[k])
                x, y = ((v - (S.CLIP - 1) / 2) / S.CLIP for v in r.T)
                c = S.controls_from_path(x, y + self.y0, b, np.full(len(x), 0.1), KNOT)
                if c is not None:
                    self.strands.append(c)
                    n += 1
        return n

    def refine(self, iters):
        P = self.params()
        g = [{"params": [self.strength], "lr": 0.06}, {"params": [P["y"], P["x0"]], "lr": 0.06}, {"params": [P["gap"]], "lr": 0.03},
             {"params": [P["beta"]], "lr": 0.1}, {"params": [P["om"]], "lr": 0.1}]
        opt = torch.optim.Adam(g)
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
        ref, inner = self.ref.rgb, P["sid"][2:] == P["sid"][:-2]
        bend = lambda v: (v[2:] - 2 * v[1:-1] + v[:-2])[inner].abs().sum()
        for it in range(iters):
            out = self.render(P, 1)
            if it % 20 == 0:
                lit = self.lit(out.detach())
                n = lit.sum()
            if self.keep is not None:                  # hidden pixels carry no gradient
                out = torch.where(self.keep, out, ref)
            b = F.softplus(P["beta"])
            L = 1 - (M.ssim_map(self.ref.ly, M.luma(out)) * lit).sum() / n + 4 * (out - ref).abs().sum() / 255 / n
            L = L + 1e-4 * b.sum() * KNOT / T.TW + BEND * bend(P["y"]) + UNEVEN * bend(b)
            L = L + 1e-4 * self.strength.abs().sum() / 100
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            with torch.no_grad():
                self.strength.clamp_(-3, 1)
        self.store(P)
        return float(L.detach())

    def cut_unseen(self):
        """Keep only the parts of lines that change the picture by at least SEEN levels."""
        with torch.no_grad():
            E = self.exposure(self.params(), 1, self.look_t)[1].numpy()
        peak = self.peaks()
        level = lambda e: 255 * (1 - np.exp(-np.maximum(e, 1e-6) ** float(self.look_t["contrast"])))
        out = []
        for w in self.strands:
            col = np.clip(np.round(w["x"] * S.CLIP), 0, E.shape[1] - 1).astype(int)
            row = np.clip(np.round((w["y"] - self.y0) * S.CLIP), 0, E.shape[0] - 1).astype(int)
            e = E[row, col]
            on = level(e) - level(e - w["b"] * np.interp(w["u"], [0, 1, 2], peak)) >= SEEN / (1 + w["u"])       # a wide line shows sooner
            on = np.convolve(on, np.ones(3), "same") > 0
            for run in np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1):
                if on[run[0]] and len(run) >= 4 and np.hypot(np.diff(w["x"][run]), np.diff(w["y"][run])).sum() >= SHORT:
                    out.append({k: v[run].copy() for k, v in w.items()})
        self.strands = out

    def fit(self, verbose=False):
        for hi, lo, min_len, it in ROUNDS:
            n = self.find(hi, lo, min_len)
            L = self.refine(it)
            self.cut_unseen()
            if verbose:
                print(f"   +{n} -> {len(self.strands)}  loss {L:.4f}", flush=True)
        self.refine(LAST_ITERS)
        self.cut_unseen()
        return self


# ------------------------------------------------------------------ driver
def detail_one(job):
    (c, bgr), src, out, hide = job
    torch.set_num_threads(1)
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    if "n_wisps" not in info or "n_detail" in info:
        sys.exit(f"c{c:04d} in {src} isn't straight from finish.py")
    lines = strands[:len(strands) - info["n_wisps"]]
    f = Detail(bgr, strands, info["n_wisps"], haze, tint, {**T.load_look(src), **info.get("look", {})},
               mask=~S.hidden_columns() if hide else None).fit()
    fine, haze, _ = f.result()
    T.save_trace(T.frame_path(c, out), lines + fine, haze, {**info, "n_strands": len(lines) + len(fine),
                 "n_wisps": len(fine), "n_detail": len(fine)}, tint)
    return f"c{c:04d}: {len(lines)} lines + {len(fine)} fine ones (were {info['n_wisps']}), {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="finish.py's traces")
    ap.add_argument("--out", required=True)
    ap.add_argument("--jobs", type=int, default=1)
    ap.add_argument("--hide", action="store_true", help="hide strips of the clip, to test on them that the new lines are real")
    ap.add_argument("--skip-done", action="store_true")
    args = ap.parse_args()
    frames = CONTENT if args.all else [T.content_index(f) for f in args.frames or []]
    if args.skip_done:
        frames = [c for c in frames if not os.path.exists(T.frame_path(c, args.out))]
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "look.json"), "w") as f:
        json.dump(T.load_look(args.traces), f, indent=1)
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        for line in pool.imap_unordered(detail_one, ((f, args.traces, args.out, args.hide) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
