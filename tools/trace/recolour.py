"""Fit the colours of finished traces again, on a finer grid, without moving a line.

finish.py finds the wisps with a tint on 4 px cells, which is coarser than the
colours of the clip: neighbouring lines of different colours share a cell, so
brown runs into the side of a white line and a bundle changes colour in patches.
This last step keeps all lines and wisps, and fits again

* the tint, on cells of CELL px;
* the haze in its three colours, on the same controls as before.

It takes the traces of finish.py, or its own, so it can run again after the lines
changed. As no line moves, their light is drawn once per drawing, which makes a
step about ten times as fast as one of finish.py.

    python -m tools.trace.recolour --all --jobs 4 --traces A --out out/traces   # about 15 min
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
ITERS = 60
HUE = 12.0          # weight of the hue, against 4 for the difference in light
FORM = 1.0          # weight of the structure of the brightness (SSIM), or faint glow gets lost for the sake of the hue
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


def recolour(bgr, strands, haze, tint, look, iters=ITERS):
    """(haze [h, w, 3], tint [h, w, 2]) that bring the drawing's colours closest to the clip's."""
    lt = T.look_tensors(look, "cpu")
    rgb = bgr[:, :, ::-1]
    rows = np.nonzero((rgb.max(2) > 4).sum(1) > 2)[0] / S.CLIP       # as in smooth.py
    y0 = max(0, int(rows[0] - 32) // 24 * 24)
    y1 = min(T.TH, -(-int(rows[-1] + 33) // 24) * 24)
    crop = slice(round(y0 * S.CLIP), round(y1 * S.CLIP))
    cv = T.Canvas(S.CLIP, device=torch.device("cpu"))
    with torch.no_grad():
        E = T.exposure(cv, T.pack(strands, "cpu"), lt)[:, crop]
    ref = torch.tensor(rgb[crop].copy()).permute(2, 0, 1).float()
    lit = torch.tensor(cv2.dilate((rgb[crop].max(2) > 8).astype(np.uint8), np.ones((9, 9))))
    ref_y, ref_low = M.luma(ref), F.avg_pool2d(ref, S.LOW)

    H, W = math.ceil(T.TH / CELL), T.TW // CELL
    t = F.interpolate(torch.tensor(tint.transpose(2, 0, 1))[None], size=(H, W), mode="bilinear", align_corners=False)[0].requires_grad_(True)
    p = haze_controls(haze.transpose(2, 0, 1)).requires_grad_(True)
    h, w = haze.shape[:2]
    seen = torch.zeros(h, 1)                                         # no haze where the clip is black
    seen[y0 // 8:math.ceil(y1 / 8)] = 1
    hy, hx = enlarger(p.shape[1], h, "bicubic"), enlarger(p.shape[2], w, "bicubic").T
    uy, ux = enlarger(h, cv.H, "bicubic")[crop], enlarger(w, cv.W, "bicubic").T
    ty, tx = enlarger(H, cv.H, "bilinear")[crop].to_sparse_csr(), enlarger(W, cv.W, "bilinear").to_sparse_csr()
    haze_grid = lambda: (hy @ F.softplus(p) @ hx).clamp(min=0) * seen
    gain = lambda v: torch.exp2((tx @ (ty @ v).T).T)
    small = lambda v: F.avg_pool2d(v, 2)                             # the clip has one colour per 2x2 px
    ref_s = small(ref)
    weight = HUE / (ref_s.max(0)[0] + 30) ** 2
    jumps = lambda v: (v[:, 1:] - v[:, :-1]).abs().sum() + (v[:, :, 1:] - v[:, :, :-1]).abs().sum()

    opt = torch.optim.Adam([{"params": [t], "lr": 0.12}, {"params": [p], "lr": 0.05}])
    sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
    for _ in range(iters):
        e = torch.stack([E[0] * gain(t[0]), E[1], E[2] * gain(t[1])]) + (uy @ haze_grid() @ ux).clamp(min=0) * lt["haze_rgb"].view(3, 1, 1)
        out = Soften.apply(T.tonemap(e, lt))
        L = 4 * (out - ref).abs().sum() / 255
        o = small(out)                                               # hue: red and blue compared with green, however bright
        for c in (0, 2):
            L = L + ((o[c] * ref_s[1] - ref_s[c] * o[1]).abs() * weight).sum()
        L = L + FORM * ((1 - M.ssim_map(ref_y, M.luma(out))) * lit).sum()
        L = L + LAYOUT * S.LOW ** 2 * (F.avg_pool2d(out, S.LOW) - ref_low).abs().sum() / 255
        L = L + SMOOTH * jumps(t) + SMALL * t.abs().sum()
        hz = F.softplus(p)
        L = L / float(lit.sum()) + 1e-4 * jumps(hz) + 2e-5 * hz.sum()
        opt.zero_grad()
        L.backward()
        opt.step()
        sch.step()
        with torch.no_grad():
            t.clamp_(-T.TINT_MAX, T.TINT_MAX)
    with torch.no_grad():
        return haze_grid().permute(1, 2, 0).numpy(), (torch.round(t * STEPS) / STEPS).permute(1, 2, 0).numpy()


# ------------------------------------------------------------------ driver
def recolour_one(job):
    (c, bgr), src, out = job
    torch.set_num_threads(1)
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    if tint is None:
        sys.exit(f"c{c:04d} in {src} has no tint yet: run finish.py first")
    haze, tint = recolour(bgr, strands, haze, tint, {**T.load_look(src), **info.get("look", {})})
    T.save_trace(T.frame_path(c, out), strands, haze, info, tint)
    return f"c{c:04d}: {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="finish.py's traces")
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
        for line in pool.imap_unordered(recolour_one, ((f, args.traces, args.out) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
