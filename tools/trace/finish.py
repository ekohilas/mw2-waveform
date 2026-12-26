"""Add colour and faint wisps to the traces of smooth.py, without moving their lines.

smooth.py draws every line with one colour ramp and leaves out the faintest
lines. The clip's lines are mint, yellow or brown, its brightest spots are white
and its smudges have their own colours. This second step keeps smooth.py's lines
as they are and fits, for each drawing,

* a tint: how much red and blue the lines have compared with the look, on a grid
  of TINT_CELL px cells (log2 steps, 0 = the look's own colour);
* the haze again, now with its own red, green and blue;
* wisps: a few more spline lines, found in what is still missing.

The tint only recolours light that the lines already have, so a coarse grid
doesn't soften them.

    python -m tools.trace.finish --all --jobs 4 --traces A --out out/traces
    python -m tools.trace.finish --frames 101 --traces A --out B          # one drawing

It needs smooth.py's traces: a finished drawing can't be finished again.
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing
import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from src import traces as T  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT, isp  # noqa: E402

TINT_CELL = T.TINT_CELL
TINT_MAX = T.TINT_MAX
TINT_STEPS = 4      # levels saved per factor of two
COLOUR_ITERS = 40
# (most paths, least gain of a path, light a path must beat per px, px erased around it,
# largest jump in y per px of x, iterations): first gaps in steep lines, then gentle curves
ROUNDS = ((10, 0.1, 0.002, 1, 45, 30), (22, 0.04, 0.001, 1, 10, 40))
PATHS = {"lam": 0.0005, "kappa": 0.04, "min_len": 6}     # starting a wisp costs little (kappa): one path finds many
WISP_PRICE = 1e-4   # price of light, lower than smooth.py's, which removes the faintest lines
WISP_L1 = 5e-5      # the same, while looking for them
WISP_KNOT = 20.0    # px of line per control point
WISP_SEEN = 6       # smallest change of brightness a wisp must make, of 255 levels
LAST_ITERS = 15
WISP_MIN = 24       # shortest wisp, px


class Finish(S.Smooth):
    """self.strands holds the wisps only; the lines are fixed light."""

    def __init__(self, bgr, strands, haze, look):
        super().__init__(bgr, look, knot=WISP_KNOT)
        cv = self.canvas(S.CLIP)
        with torch.no_grad():
            self.lines = T.exposure(cv, T.pack(strands, self.dev), self.look_t)
        hz = F.interpolate(torch.tensor(haze)[None, None], size=self.hz.shape, mode="area")[0]
        self.haze = torch.tensor(isp(np.maximum(hz.expand(3, -1, -1).numpy(), 1e-4)).astype(np.float32), requires_grad=True)
        self.seen = torch.zeros(math.ceil(T.TH / 8), 1)            # no haze where the clip is black
        self.seen[self.y0 // 8:math.ceil(self.y1 / 8)] = 1
        self.tint = torch.zeros(2, math.ceil(T.TH / TINT_CELL), T.TW // TINT_CELL, requires_grad=True)

    def haze_grids(self):
        """[3, 68, 120], in units of the look's haze_rgb: the controls (HAZE_CELL) enlarged to the grid that is saved, like smooth.py's haze_grid()."""
        h = T.upsample(F.softplus(self.haze), (math.ceil(T.TH / 8), T.TW // 8))
        return h * self.seen

    def exposure(self, P, s, look_t):
        assert s == 1
        E = self.lines
        if "y" in P:
            E = E + T.exposure(self.canvas(S.CLIP), self.vertices(P), look_t)
        full = (round(T.TH * S.CLIP), round(T.TW * S.CLIP))
        rows = slice(round(self.y0 * S.CLIP), round(self.y1 * S.CLIP))
        hz = T.upsample(self.haze_grids(), full)[:, rows] * look_t["haze_rgb"].view(3, 1, 1)
        return E * T.tint_gain(self.tint, full)[:, rows] + hz

    def deconvolve(self, rgb, E0):
        return super().deconvolve(rgb, E0, iters=60, price=WISP_L1)

    def refine(self, iters):
        P = self.params()
        P["hz"].requires_grad_(False)
        g = [{"params": [self.tint], "lr": 0.12}, {"params": [self.haze], "lr": 0.08}]
        if "y" in P:
            g += [{"params": [P["y"], P["x0"]], "lr": 0.12}, {"params": [P["gap"]], "lr": 0.06},
                  {"params": [P["beta"]], "lr": 0.08}, {"params": [P["om"]], "lr": 0.12}]
        opt = torch.optim.Adam(g)
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.45 * (1 + math.cos(math.pi * i / iters)))
        ref, lit = self.ref.rgb, None
        for it in range(iters):
            out = self.render(P, 1)
            if it % 20 == 0:
                lit = self.lit(out.detach())
                n = lit.sum()
            L = 1 - (M.ssim_map(self.ref.ly, M.luma(out)) * lit).sum() / n
            L = L + 4 * (out - ref).abs().sum() / 255 / n        # everywhere: haze must not leak into the black
            t, h = self.tint, F.softplus(self.haze)
            grid = lambda a: (a[:, 1:] - a[:, :-1]).abs().sum() + (a[:, :, 1:] - a[:, :, :-1]).abs().sum()
            L = L + (6e-6 * grid(t) + 3e-6 * t.abs().sum()) * TINT_CELL ** 2 / 16 * 1e5 / n
            L = L + 1e-4 * grid(h) + 2e-5 * h.sum()
            if "y" in P:
                L = L + WISP_PRICE * F.softplus(P["beta"]).sum() * self.knot / T.TW
                y, b = P["y"], F.softplus(P["beta"])
                inner = P["sid"][2:] == P["sid"][:-2]
                bend = lambda v: (v[2:] - 2 * v[1:-1] + v[:-2])[inner].abs().sum()
                L = L + 4e-5 / self.knot * bend(y) + 2e-4 * bend(b)
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            with torch.no_grad():
                t.clamp_(-TINT_MAX, TINT_MAX)
        self.store(P)
        return float(L.detach())

    def cut_unseen(self):
        """Keep only the parts of wisps that change the picture by at least WISP_SEEN levels."""
        if not self.strands:
            return
        lt = self.look_t
        with torch.no_grad():
            E = self.exposure(self.params(), 1, lt)[1].numpy()
        # peak green light of a line of b = 1 in each width layer
        s, A = lt["sigma"], lt["A"][:, 1]
        peak = [float((A * s / torch.sqrt(s ** 2 + w ** 2)).sum()) for w in (0.0, *lt["soft_sigma"].tolist())]
        level = lambda e: 255 * (1 - np.exp(-np.maximum(e, 1e-6) ** float(lt["contrast"])))
        out = []
        for w in self.strands:
            col = np.clip(np.round(w["x"] * S.CLIP), 0, E.shape[1] - 1).astype(int)
            row = np.clip(np.round((w["y"] - self.y0) * S.CLIP), 0, E.shape[0] - 1).astype(int)
            e = E[row, col]
            on = level(e) - level(e - w["b"] * np.interp(w["u"], [0, 1, 2], peak)) >= WISP_SEEN
            on = np.convolve(on, np.ones(3), "same") > 0
            for run in np.split(np.arange(len(on)), np.nonzero(np.diff(on))[0] + 1):
                if on[run[0]] and len(run) >= 4 and np.hypot(np.diff(w["x"][run]), np.diff(w["y"][run])).sum() >= WISP_MIN:
                    part = {k: v[run].copy() for k, v in w.items()}
                    part["b"][[0, -1]] = 0.003                  # fade in and out
                    out.append(part)
        self.strands = out

    def fit(self):
        self.refine(COLOUR_ITERS)
        for mx, gain, tau, er, jump, it in ROUNDS:
            self.add(mx, gain, tau, er, max_jump=jump, **PATHS)
            self.refine(it)
            self.cut_unseen()
        self.refine(LAST_ITERS)
        return self

    def result(self):
        """(wisps as vertex dicts, haze [h, w, 3], tint [h, w, 2])"""
        with torch.no_grad():
            P = self.params()
            v, o, wisps = self.vertices(P), 0, []
            for n in P.get("lens", []):
                q = {k: v[k.upper()][o:o + n].numpy() for k in "xybu"}
                on = (q["x"] > -S.X_OFF) & (q["x"] < T.TW + S.X_OFF)
                if on.sum() > 1:
                    wisps.append({k: a[on] for k, a in q.items()})
                o += n
            tint = torch.round(self.tint * TINT_STEPS) / TINT_STEPS
            return wisps, self.haze_grids().permute(1, 2, 0).numpy(), tint.permute(1, 2, 0).numpy()


# ------------------------------------------------------------------ driver
def finish_one(job):
    (c, bgr), src, out = job
    torch.set_num_threads(1)
    t0 = time.time()
    strands, haze, info = T.load_trace(T.frame_path(c, src))[:3]
    if "n_wisps" in info:
        sys.exit(f"c{c:04d} in {src} is already finished; start from smooth.py's traces")
    f = Finish(bgr, strands, haze, {**T.load_look(src), **info.get("look", {})}).fit()
    wisps, haze, tint = f.result()
    T.save_trace(T.frame_path(c, out), strands + wisps, haze, {**info, "n_strands": len(strands) + len(wisps),
                 "n_wisps": len(wisps)}, tint)
    return f"c{c:04d}: {len(strands)} lines + {len(wisps)} wisps, {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="smooth.py's traces")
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
        for line in pool.imap_unordered(finish_one, ((f, args.traces, args.out) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
