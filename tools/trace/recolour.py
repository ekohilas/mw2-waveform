"""Fit the colours of finished traces again, on a finer grid, without moving a line.

finish.py finds the wisps with a tint on 4 px cells, which is coarser than the
colours of the clip: neighbouring lines of different colours share a cell, so
brown runs into the side of a white line and a bundle changes colour in patches.
This last step moves no line or wisp, and fits again

* the tint, on cells of CELL px;
* the haze in its three colours, on the same controls as before;
* how bright the lines are, on cells of BRIGHT_CELL px. The tint only changes red and
  blue, so where the clip is grey, the lines' green has to come down.

It takes the traces of finish.py, or its own, so it can run again after the lines
changed. As no line moves, their light is drawn once per drawing, which makes a
step about ten times as fast as one of finish.py.

    python -m tools.trace.recolour --all --jobs 4 --traces A --out out/traces   # about 25 min
    python -m tools.trace.recolour --frames 101 --traces A --out B              # one drawing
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
import curves  # noqa: E402  (before numpy: sets its thread count)
import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

from src import traces as T  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT, isp  # noqa: E402

CELL = 2            # trace px per cell of the tint: the clip stores its colours every 1.5
STEPS = 4           # levels saved per factor of two
ITERS, LAST_ITERS = 60, 20       # with the brightness, and without it once the lines have it
BRIGHT_CELL = 12    # trace px per cell of the brightness
BRIGHT_MAX = 1.5    # largest change of it, in factors of two
BRIGHT_JUMP, BRIGHT_ANY = 8.0, 4.0     # prices of a jump between its cells, and of any change
HUE = 12.0          # weight of the hue, against 4 for the difference in light
FORM = 3.0          # weight of the structure of the brightness (SSIM), or faint glow gets lost for the sake of the hue
LAYOUT = 4.0        # weight of the average colour of S.LOW px cells
SMOOTH, SMALL = 0.8, 0.15       # prices of a jump between cells, and of any tint at all. At 0.3, specks of the
                               # clip's compression showed as pink and orange spots in 4K


def enlarger(a, b, mode):
    """[b, a] matrix that enlarges a cells to b pixels, as F.interpolate does."""
    return F.interpolate(torch.eye(a)[None, None], size=(b, a), mode=mode, align_corners=False)[0, 0]


def blur3(x, k=tuple(M.gauss1d(S.SOFT, 3, "cpu").tolist())):
    """S.soften with its kernel cut to three taps, which hold all but 0.05 % of it."""
    y = x * k[1]
    y[:, 1:-1].add_(x[:, :-2] + x[:, 2:], alpha=k[0])
    z = y * k[1]
    z[:, :, 1:-1].add_(y[:, :, :-2] + y[:, :, 2:], alpha=k[0])
    return z


class Soften(torch.autograd.Function):
    """blur3 is symmetric, so its gradient is blurred the same way."""

    @staticmethod
    def forward(ctx, x):
        return blur3(x)

    @staticmethod
    def backward(ctx, g):
        return blur3(g)


def haze_controls(haze):
    """[3, 23, 40] controls behind the saved [3, 68, 120] grid."""
    r0, r1 = curves.lit_rows(haze.max(0))
    grid = [curves.haze_controls(h.astype(np.float64), r0, r1) for h in haze]
    if any(g.shape != curves.HAZE_GRID for g in grid):  # not made from controls
        grid = F.interpolate(torch.tensor(haze)[None], size=curves.HAZE_GRID, mode="area")[0].numpy()
    return torch.tensor(isp(np.maximum(np.stack(grid), 1e-4)).astype(np.float32))


def brighten(strands, change):
    """The strands with their light times 2^change. It is applied to the control points, so that they stay splines."""
    grid = change.numpy()
    out = []
    for s in strands:
        c, m, skip = curves.strand_curve(np.stack([s[k] for k in "xybu"], 1).astype(float))
        x, y = ((np.clip(v / BRIGHT_CELL - 0.5, 0, n - 1)).astype(np.float32) for v, n in ((c[:, 0], grid.shape[1]), (c[:, 1], grid.shape[0])))
        c = c.copy()
        c[:, 2] *= 2.0 ** cv2.remap(grid, x[None], y[None], cv2.INTER_LINEAR)[0]
        b = c[:, 2] if len(c) == len(s["b"]) else (curves.basis(len(c), m, np.arange(m)) @ c[:, 2])[skip:skip + len(s["b"])]
        out.append({**s, "b": np.clip(b, 0, S.B_MAX).astype(np.float32)})
    return out


class Colours:
    """The colours of one drawing, compared with the clip."""

    def __init__(self, bgr, haze, tint, look):
        self.lt = T.look_tensors(look, "cpu")
        rgb = bgr[:, :, ::-1]
        rows = np.nonzero((rgb.max(2) > 4).sum(1) > 2)[0] / S.CLIP       # as in smooth.py
        y0 = max(0, int(rows[0] - 32) // 24 * 24)
        y1 = min(T.TH, -(-int(rows[-1] + 33) // 24) * 24)
        self.crop = slice(round(y0 * S.CLIP), round(y1 * S.CLIP))
        self.cv = T.Canvas(S.CLIP, device=torch.device("cpu"))
        self.ref = torch.tensor(rgb[self.crop].copy()).permute(2, 0, 1).float()
        self.lit = torch.tensor(cv2.dilate((rgb[self.crop].max(2) > 8).astype(np.uint8), np.ones((9, 9))))

        size = (math.ceil(T.TH / CELL), T.TW // CELL)
        self.tint = F.interpolate(torch.tensor(tint.transpose(2, 0, 1))[None], size=size, mode="bilinear", align_corners=False)[0].requires_grad_(True)
        self.haze = haze_controls(haze.transpose(2, 0, 1)).requires_grad_(True)
        self.bright = torch.zeros(T.TH // BRIGHT_CELL, T.TW // BRIGHT_CELL, requires_grad=True)
        h, w = haze.shape[:2]
        self.seen = torch.zeros(h, 1)                                    # no haze where the clip is black
        self.seen[y0 // 8:math.ceil(y1 / 8)] = 1
        self.haze_up = enlarger(self.haze.shape[1], h, "bicubic"), enlarger(self.haze.shape[2], w, "bicubic").T
        self.glow_up = self.enlargers(h, w, "bicubic")
        self.bright_up = self.enlargers(*self.bright.shape, "bilinear")
        ty, tx = self.enlargers(*size, "bilinear")
        self.tint_up = ty.to_sparse_csr(), tx.T.to_sparse_csr()

    def enlargers(self, h, w, mode):
        """Matrices from a grid to the rows and columns of the picture: rows @ grid @ columns."""
        return enlarger(h, self.cv.H, mode)[self.crop], enlarger(w, self.cv.W, mode).T

    def haze_grid(self):
        return (self.haze_up[0] @ F.softplus(self.haze) @ self.haze_up[1]).clamp(min=0) * self.seen

    def render(self, E, bright):
        gain = lambda v: torch.exp2((self.tint_up[1] @ (self.tint_up[0] @ v).T).T)
        e = torch.stack([E[0] * gain(self.tint[0]), E[1], E[2] * gain(self.tint[1])])
        if bright:
            e = e * torch.exp2(self.bright_up[0] @ self.bright @ self.bright_up[1])
        glow = (self.glow_up[0] @ self.haze_grid() @ self.glow_up[1]).clamp(min=0) * self.lt["haze_rgb"].view(3, 1, 1)
        return Soften.apply(T.tonemap(e + glow, self.lt))

    def fit(self, strands, iters, bright, fast):
        with torch.no_grad():
            E = T.exposure(self.cv, T.pack(strands, "cpu"), self.lt)[:, self.crop]
        ref, t, p = self.ref, self.tint, self.haze
        small = lambda v: F.avg_pool2d(v, 2)                             # the clip has one colour per 2x2 px
        ref_s, ref_y, ref_low = small(ref), M.luma(ref), F.avg_pool2d(ref, S.LOW)
        weight = HUE / (ref_s.max(0)[0] + 30) ** 2
        jumps = lambda v: (v[..., 1:, :] - v[..., :-1, :]).abs().sum() + (v[..., 1:] - v[..., :-1]).abs().sum()
        slow = 1 if fast else 0.3
        groups = [{"params": [t], "lr": 0.12 * slow}, {"params": [p], "lr": 0.05 * slow}]
        if bright:
            groups.append({"params": [self.bright], "lr": 0.05})
        opt = torch.optim.Adam(groups)
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
        for _ in range(iters):
            out = self.render(E, bright)
            L = 4 * (out - ref).abs().sum() / 255
            o = small(out)                                               # hue: red and blue compared with green, however bright
            for c in (0, 2):
                L = L + ((o[c] * ref_s[1] - ref_s[c] * o[1]).abs() * weight).sum()
            L = L + FORM * ((1 - M.ssim_map(ref_y, M.luma(out))) * self.lit).sum()
            L = L + LAYOUT * S.LOW ** 2 * (F.avg_pool2d(out, S.LOW) - ref_low).abs().sum() / 255
            L = L + SMOOTH * jumps(t) + SMALL * t.abs().sum()
            if bright:
                L = L + BRIGHT_JUMP * jumps(self.bright) + BRIGHT_ANY * self.bright.abs().sum()
            hz = F.softplus(p)
            L = L / float(self.lit.sum()) + 1e-4 * jumps(hz) + 2e-5 * hz.sum()
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            with torch.no_grad():
                t.clamp_(-T.TINT_MAX, T.TINT_MAX)
                self.bright.clamp_(-BRIGHT_MAX, BRIGHT_MAX)


def recolour(bgr, strands, haze, tint, look, keep_lines=False):
    """(strands, haze [h, w, 3], tint [h, w, 2]) that bring the drawing's colours closest to the clip's."""
    f = Colours(bgr, haze, tint, look)
    if keep_lines:
        f.fit(strands, ITERS, False, True)
    else:
        f.fit(strands, ITERS, True, True)
        strands = brighten(strands, f.bright.detach())
        f.fit(strands, LAST_ITERS, False, False)
    with torch.no_grad():
        return strands, f.haze_grid().permute(1, 2, 0).numpy(), (torch.round(f.tint * STEPS) / STEPS).permute(1, 2, 0).numpy()


# ------------------------------------------------------------------ driver
def recolour_one(job):
    (c, bgr), src, out, keep_lines = job
    torch.set_num_threads(1)
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    if tint is None:
        sys.exit(f"c{c:04d} in {src} has no tint yet: run finish.py first")
    strands, haze, tint = recolour(bgr, strands, haze, tint, {**T.load_look(src), **info.get("look", {})}, keep_lines)
    T.save_trace(T.frame_path(c, out), strands, haze, info, tint)
    return f"c{c:04d}: {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="finish.py's traces")
    ap.add_argument("--out", required=True)
    ap.add_argument("--clip", default=S.CLIP_PATH, help="what to take the colours from, such as falsebrown.py's copy of the clip")
    ap.add_argument("--keep-lines", action="store_true", help="don't change how bright the lines are: only the tint and the haze")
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
        for line in pool.imap_unordered(recolour_one, ((f, args.traces, args.out, args.keep_lines) for f in S.clip_frames(frames, args.clip))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
