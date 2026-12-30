"""Fit the light of finished lines again, for a look whose glow depends on their brightness.

The first steps gave every line the same glow around its thin core, however faint it
is. In the clip faint lines have much less of it, so nets of fine lines came out
blurred. src/traces.py now gives a sharp stroke the share b / (b + glow_b) of the glow.
With the brightness of before, the lines would be too dark, so this step fits again

* the brightness of all lines, on the control points they had;
* the place and the width of the fine lines (detail.py's), with a control point every
  KNOT px. The lines of smooth.py stay where they are;
* the strength of the haze.

It runs after detail.py and before recolour.py, and can run again on its own traces.

    python -m tools.trace.relight --all --jobs 4 --traces A --out B
    python -m tools.trace.relight --frames 461 --traces A --out B       # one drawing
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
import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

from src import traces as T  # noqa: E402
from tools.trace import detail as D  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402

GLOW_B = 0.16       # brightness of a line with half of the glow: the best on 5 drawings lay between 0.13 and 0.20
ITERS = 70
KNOT = 10.0         # px of a fine line per control point
BEND, UNEVEN = 4e-6, 2e-4       # as in detail.py
LIGHT = 1e-4        # price of light


class Relight(D.Detail):
    """self.strands holds all lines: first smooth.py's, then n_fine fine ones."""

    def __init__(self, bgr, strands, n_fine, haze, tint, look, mask=None):
        super().__init__(bgr, [], 0, haze, tint, look, mask)
        self.lines = torch.zeros(3, 1, 1)
        self.n_lines = 0
        for k, w in enumerate(strands):
            fine = k >= len(strands) - n_fine
            v = np.stack([w[q].astype(float) for q in "xybu"], 1)
            c, m, skip = curves.strand_curve(v)
            if len(c) != len(v) and not (fine and m != len(v)):
                c = dict(zip("xybu", np.maximum(c, [-np.inf, -np.inf, 1e-4, 0]).astype(np.float32).T))
            else:                                # cut into pieces, so no longer on control points, or its curve goes on past its end
                c = S.controls_from_path(*v.T, KNOT if fine else S.KNOT)
                if c is None:
                    continue
                m = max(4, math.ceil(np.hypot(*np.diff(v[:, :2], axis=0).T).sum() / (D.VSTEP if fine else S.VSTEP)) + 1)
            self.strands.append({**c, "m": m})
            self.n_lines += not fine

    def refine(self, iters=ITERS):
        P = self.params()
        fine = P["sid"] >= self.n_lines
        start = {k: P[k].detach().clone() for k in ("y", "om", "gap", "x0")}
        moves = {"y": fine, "om": fine, "gap": fine, "x0": torch.arange(len(self.strands)) >= self.n_lines}
        opt = torch.optim.Adam([{"params": [self.strength, P["y"], P["x0"]], "lr": 0.06}, {"params": [P["gap"]], "lr": 0.03},
                                {"params": [P["beta"], P["om"]], "lr": 0.1}])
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
            L = L + LIGHT * b.sum() * KNOT / T.TW + BEND * bend(P["y"]) + UNEVEN * bend(b)
            L = L + 1e-4 * self.strength.abs().sum() / 100
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            with torch.no_grad():
                self.strength.clamp_(-3, 1)
                for k, on in moves.items():
                    P[k][~on] = start[k][~on]
        self.store(P)
        return float(L.detach())

    def drop_unseen(self):
        """Remove the fine lines that change the picture by less than D.SEEN levels everywhere."""
        with torch.no_grad():
            E = self.exposure(self.params(), 1, self.look_t)[1].numpy()
        peak, power = S.peaks(self.look_t), float(self.look_t["contrast"])
        level = lambda e: 255 * (1 - np.exp(-np.maximum(e, 1e-6) ** power))
        out = self.strands[:self.n_lines]
        for w in self.strands[self.n_lines:]:
            col = np.clip(np.round(w["x"] * S.CLIP), 0, E.shape[1] - 1).astype(int)
            row = np.clip(np.round((w["y"] - self.y0) * S.CLIP), 0, E.shape[0] - 1).astype(int)
            e = E[row, col]
            if (level(e) - level(e - w["b"] * np.interp(w["u"], [0, 1, 2], peak)) >= D.SEEN / (1 + w["u"])).any():
                out.append(w)
        self.strands = out


# ------------------------------------------------------------------ driver
def relight_one(job):
    (c, bgr), src, out, glow_b, hide = job
    torch.set_num_threads(1)
    t0 = time.time()
    strands, haze, info, tint = T.load_trace(T.frame_path(c, src))
    if "n_detail" not in info:
        sys.exit(f"c{c:04d} in {src} has no fine lines yet: run detail.py first")
    look = {**T.load_look(src), **info.get("look", {}), "glow_b": glow_b}
    f = Relight(bgr, strands, info["n_detail"], haze, tint, look, mask=~S.hidden_columns() if hide else None)
    loss = f.refine()
    f.drop_unseen()
    lines, haze, _ = f.result()
    n = len(lines) - f.n_lines
    T.save_trace(T.frame_path(c, out), lines, haze, {**info, "look": look, "n_strands": len(lines), "n_wisps": n, "n_detail": n}, tint)
    return f"c{c:04d}: {f.n_lines} lines + {n} fine ones (were {info['n_detail']}), loss {loss:.4f}, {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--traces", default=T.TRACE_DIR, help="detail.py's traces")
    ap.add_argument("--out", required=True)
    ap.add_argument("--jobs", type=int, default=1)
    ap.add_argument("--glow-b", type=float, default=GLOW_B, help="brightness of a line with half of the glow; 0: all lines have all of it")
    ap.add_argument("--hide", action="store_true", help="hide strips of the clip, to test on them that the lines got closer to it")
    ap.add_argument("--skip-done", action="store_true")
    args = ap.parse_args()
    frames = CONTENT if args.all else [T.content_index(f) for f in args.frames or []]
    if args.skip_done:
        frames = [c for c in frames if not os.path.exists(T.frame_path(c, args.out))]
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "look.json"), "w") as f:
        json.dump({**T.load_look(args.traces), "glow_b": args.glow_b}, f, indent=1)
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        for line in pool.imap_unordered(relight_one, ((f, args.traces, args.out, args.glow_b, args.hide) for f in S.clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
