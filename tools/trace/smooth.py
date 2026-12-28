"""Fit smooth lines to the clip: the regularised successor of fit.py.

fit.py gives every strand a free point per pixel column (about 70,000 numbers
per drawing). At 960x540 that matches the reference almost perfectly, but the
points zig-zag inside the thick parts of a line to fill them, which shows as
soon as the traces are drawn larger. Here a drawing has to be explained by

* few strands, each a cubic B-spline with one control point per KNOT px of its
  length. A control point holds position, brightness and width, so a thick part
  is one wide stroke and not a zig-zag;
* a coarse haze (HAZE_CELL px cells) for the smudges;
* one look (line profile, colours, tonemap) shared by all drawings.

The drawing is compared with the 1280x720 clip after being softened like the clip
is (SOFT and the averaging into its pixels). That softness belongs to the clip's
size, not to the lines, so the traces don't have it: drawn in 4K, the lines are as
thin as they'd be if the clip had been made in 4K.

The result is saved in the same format as fit.py's, with the splines sampled
every ~VSTEP px, so src/traces.py and the browser player draw it unchanged.

    python -m tools.trace.smooth --all --jobs 4                 # -> out/traces/, about 4 h on 4 CPU cores
    python -m tools.trace.smooth --frames 21 251 --out /tmp/t   # a few drawings
    python -m tools.trace.smooth --frames 21 251 --fit-look --out /tmp/t   # fit the look too, per drawing
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing
import os
import subprocess
import sys
import time

for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS"):      # one core per drawing, or --jobs gets far slower
    os.environ.setdefault(_v, "1")

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from src import traces as T  # noqa: E402
from tools.trace import init as I  # noqa: E402
from tools.trace import metrics as M  # noqa: E402
from tools.trace.fit import CONTENT, isp  # noqa: E402

CLIP = 4 / 3        # clip px per trace px: the clip is 1280x720, trace coordinates are 960x540
SOFT = 0.5          # the clip's own softness, clip px: part of the fit, not of the lines
LOW = 12            # clip px per cell in which layout and glow are compared
CLIP_PATH = os.path.join(ROOT, "reference", "teaser-waveform.mp4")
KNOT = 6.0          # px of line per control point
VSTEP = 2.0         # px between the vertices saved
X_OFF = 15          # px past the left and right edge where lines are cut off
HAZE_CELL = 24      # px per haze control
B_MAX = 3.0         # what the player's pack can hold
MASS_L1 = 2e-3      # price of light, so that a line that explains nothing fades out
PIXEL = 1.5         # weight of the per-pixel colour difference
# One look for every drawing. The line widths (sigma, soft_sigma) are set: the
# thinnest strokes are drawn as thin as the clip's thinnest lines are without
# SOFT, and wider ones mix in the next width. The rest is the median of 6 drawings
# fitted with --fit-look, which agreed closely except on the haze's tint.
LOOK = {
    "sigma": [0.42, 1.3, 1.3],
    "A": [[6.78, 11.72, 3.88], [1.26, 3.42, 0.63], [0.0, 0.0, 0.0]],
    "soft_sigma": [1.3, 4.2], "offset": 0.0085, "contrast": 1.24, "haze_rgb": [3.0, 7.5, 0.9],
    "haze_step": 8,
}
# (most new paths, least gain of a path, light a path must beat per px, px erased
# around a path, iterations): the bright lines first, the faint ones last
ROUNDS = ((12, 3.0, 0.03, 3, 35), (14, 1.0, 0.03, 2, 35), (18, 0.4, 0.02, 2, 35), (24, 0.1, 0.006, 1, 35),
          (24, 0.05, 0.003, 1, 60))
FINE = 40           # iterations at the end, drawn at twice the clip's size


# Rounds for a drawing that still misses a piece of a line after that (same fields)
FILL = ((12, 0.1, 0.02, 2, 20), (12, 0.1, 0.006, 1, 30))
GAP = 80            # clip px a missing piece must cover to count


class RowCanvas(T.Canvas):
    """A Canvas for rows y0..y1 only: quiet drawings light a small band of the frame."""

    def __init__(self, scale, y0, y1, device):
        super().__init__(scale, device=device)
        self.y0 = y0
        self.H = round((y1 - y0) * scale)
        self.Hp = T._good_size(self.H + 2 * self.pad)
        fy = torch.fft.fftfreq(self.Hp, device=device)
        fx = torch.fft.rfftfreq(self.Wp, device=device)
        self.f2 = (fy[:, None] ** 2 + fx[None, :] ** 2).float()

    def to_px(self, x, y):
        return super().to_px(x, y - self.y0)


def clip_frames(frames, path=CLIP_PATH):
    """Yields (content frame, its 1280x720 BGR picture). Clip frame c - 1 is content frame c (reference/README.md)."""
    W, H = round(T.TW * CLIP), round(T.TH * CLIP)
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", path, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         stdout=subprocess.PIPE)
    for i in range(max(frames, default=0)):
        buf = p.stdout.read(W * H * 3)
        if len(buf) < W * H * 3:
            sys.exit(f"{path} ends before frame {i}")
        if i + 1 in frames:
            yield i + 1, np.frombuffer(buf, np.uint8).reshape(H, W, 3)
    p.kill()


def hidden_columns():
    """[720, 1280] bool: the strips that --hide keeps from the fit, 6 clip px wide, one in every 48."""
    x = np.arange(round(T.TW * CLIP))
    return np.broadcast_to(x % 48 >= 42, (round(T.TH * CLIP), len(x)))


def soften(img, sigma):
    """Small Gaussian blur of [C, H, W] with repeated edges; a few shifted sums are faster than a convolution here."""
    r = max(1, math.ceil(3 * sigma))
    k = M.gauss1d(sigma, 2 * r + 1, img.device).tolist()
    x = F.pad(img[None], (r, r, r, r), mode="replicate")[0]
    H, W = img.shape[-2:]
    x = sum(k[i] * x[:, i:i + H] for i in range(2 * r + 1))
    return sum(k[i] * x[:, :, i:i + W] for i in range(2 * r + 1))


def peaks(lt):
    """Green light in the middle of a faint line, per unit of b, in each width layer (all of its light, if glow_b is 0)."""
    s, A = lt["sigma"], lt["A"][:, 1].clone()
    out = [float((A * s / torch.sqrt(s ** 2 + w ** 2)).sum()) for w in lt["soft_sigma"].tolist()]
    return [float(A[0] if lt["glow_b"] > 0 else A.sum()), *out]


def bspline_matrix(n_ctrl: int, n_out: int) -> np.ndarray:
    """[n_out, n_ctrl] clamped uniform cubic B-spline basis (rows sum to 1)"""
    k = min(3, n_ctrl - 1)
    t = np.concatenate([np.zeros(k), np.linspace(0, 1, n_ctrl - k + 1), np.ones(k)])
    u = np.linspace(0, 1, n_out)
    B = np.zeros((n_out, len(t) - 1))
    span = np.clip(np.searchsorted(t, u, side="right") - 1, k, n_ctrl - 1)
    B[np.arange(n_out), span] = 1
    for d in range(1, k + 1):
        N = np.zeros((n_out, len(t) - 1 - d))
        for i in range(N.shape[1]):
            a, b = t[i + d] - t[i], t[i + d + 1] - t[i + 1]
            if a > 0:
                N[:, i] += (u - t[i]) / a * B[:, i]
            if b > 0:
                N[:, i] += (t[i + d + 1] - u) / b * B[:, i + 1]
        B = N
    return B.astype(np.float32)


def controls_from_path(x, y, b, u, knot=KNOT):
    """Control points (every ~knot px of length) of a dense path; None if too short."""
    s = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
    if s[-1] < 6:
        return None
    n = max(4, int(round(s[-1] / knot)) + 1)
    d = np.linspace(0, s[-1], max(8, int(s[-1] * 2)))
    A = bspline_matrix(n, len(d))
    G = A.T @ A + 1e-3 * np.eye(n)
    fit = lambda v: np.linalg.solve(G, A.T @ np.interp(d, s, v) + 1e-3 * np.interp(np.linspace(0, 1, n), d / s[-1], np.interp(d, s, v)))
    c = {"x": fit(x), "y": fit(y), "b": np.maximum(fit(b), 0.01), "u": np.clip(fit(u), 0.02, 1.98)}
    dx = np.maximum(np.diff(c["x"]), 0.02)                  # x must keep increasing
    c["x"] = c["x"][0] + np.concatenate([[0], np.cumsum(dx)])
    return {k: v.astype(np.float32) for k, v in c.items()}


class Smooth:
    """One drawing: spline strands + haze under a fixed (or fitted) look."""

    def __init__(self, bgr, look, knot=KNOT, mask=None):
        self.dev = torch.device("cpu")
        self.knot = knot
        self.vstep = VSTEP
        self.look = look
        self.look_t = T.look_tensors(look, self.dev)
        rows = np.nonzero((bgr.max(2) > 4).sum(1) > 2)[0] / CLIP
        self.y0 = max(0, int(rows[0] - 32) // 24 * 24)        # 24 trace px = 32 clip px
        self.y1 = min(T.TH, -(-int(rows[-1] + 33) // 24) * 24)
        crop = slice(round(self.y0 * CLIP), round(self.y1 * CLIP))
        self.ref = M.RefFrame(np.ascontiguousarray(bgr[crop]), self.dev)
        self.ref_low = F.avg_pool2d(self.ref.rgb, LOW)
        self.strands = []
        self.hz = np.full((math.ceil(T.TH / HAZE_CELL), math.ceil(T.TW / HAZE_CELL)), 1e-3, np.float32)
        self.cv = {}
        self.keep = None if mask is None else torch.tensor(mask[crop])     # False = hidden from the fit

    def canvas(self, s):
        if s not in self.cv:
            self.cv[s] = RowCanvas(s, self.y0, self.y1, self.dev)
        return self.cv[s]

    # -------------------------------------------------------- parameters
    def params(self):
        P = {"hz": torch.tensor(isp(self.hz).astype(np.float32), requires_grad=True)}
        st = self.strands
        if not st:
            return P
        cat = lambda k: np.concatenate([s[k] for s in st])
        inv_u = np.clip(cat("u") / 2, 1e-3, 1 - 1e-3)
        gap = np.concatenate([np.concatenate([[1.0], np.diff(s["x"])]) for s in st])
        P["x0"] = torch.tensor(np.array([s["x"][0] for s in st], np.float32), requires_grad=True)
        P["gap"] = torch.tensor(isp(gap).astype(np.float32), requires_grad=True)
        P["y"] = torch.tensor(cat("y"), requires_grad=True)
        P["beta"] = torch.tensor(isp(cat("b")).astype(np.float32), requires_grad=True)
        P["om"] = torch.tensor(np.log(inv_u / (1 - inv_u)).astype(np.float32), requires_grad=True)
        # one sparse matrix takes all control points to all vertices
        ii, jj, vv, lens, sid, r0, c0 = [], [], [], [], [], 0, 0
        for q, s in enumerate(st):
            n = len(s["x"])
            L = np.hypot(np.diff(s["x"]), np.diff(s["y"])).sum()
            m = s.get("m") or max(4, int(math.ceil(L / self.vstep)) + 1)      # vertices
            A = bspline_matrix(n, m)
            i, j = np.nonzero(A)
            ii.append(i + r0); jj.append(j + c0); vv.append(A[i, j])
            lens.append(m); sid.append(np.full(n, q)); r0 += m; c0 += n
        P["i"], P["j"] = (torch.tensor(np.concatenate(a)) for a in (ii, jj))
        P["v"] = torch.tensor(np.concatenate(vv))
        P["m"], P["lens"] = r0, lens
        P["sid"] = torch.tensor(np.concatenate(sid))
        ends = np.cumsum(lens)
        first, last = np.zeros(r0, bool), np.zeros(r0, bool)
        first[np.concatenate([[0], ends[:-1]])] = True
        last[ends - 1] = True
        P["first"], P["last"] = torch.tensor(first), torch.tensor(last)
        cf = np.concatenate([np.arange(len(s["x"])) == 0 for s in st])
        P["cfirst"] = torch.tensor(cf)
        return P

    def controls(self, P):
        g = torch.where(P["cfirst"], torch.zeros_like(P["gap"]), F.softplus(P["gap"]))
        cs = torch.cumsum(g, 0)
        x = cs - cs[P["cfirst"]][P["sid"]] + P["x0"][P["sid"]]
        return {"x": x, "y": P["y"], "b": F.softplus(P["beta"]).clamp(max=B_MAX), "u": 2 * torch.sigmoid(P["om"])}

    def vertices(self, P):
        if "y" not in P:
            return None
        c = self.controls(P)
        up = lambda v: torch.zeros(P["m"]).index_add(0, P["i"], v[P["j"]] * P["v"])
        return {"X": up(c["x"]), "Y": up(c["y"]), "B": up(c["b"]), "U": up(c["u"]),
                "first": P["first"], "last": P["last"]}

    def haze_grid(self, P):
        h = F.softplus(P["hz"])[None, None]
        h = F.interpolate(h, size=(math.ceil(T.TH / 8), T.TW // 8), mode="bicubic", align_corners=False)[0, 0].clamp(min=0)
        seen = torch.zeros(h.shape[0], 1)            # no haze where the reference is black
        seen[self.y0 // 8:math.ceil(self.y1 / 8)] = 1
        return h * seen

    def exposure(self, P, s, look_t):
        """Light per channel in rows y0..y1, at s times the clip's size."""
        cv = self.canvas(s * CLIP)
        E = T.exposure(cv, self.vertices(P), look_t)
        hz = F.interpolate(self.haze_grid(P)[None, None], size=(round(T.TH * CLIP), round(T.TW * CLIP)), mode="bicubic", align_corners=False)
        hz = hz[0, 0, round(self.y0 * CLIP):round(self.y1 * CLIP)].clamp(min=0)
        if s > 1:
            hz = F.interpolate(hz[None, None], scale_factor=s, mode="nearest")[0, 0]
        return E + look_t["haze_rgb"].view(3, 1, 1) * hz

    def store(self, P):
        if "y" in P:
            c = {k: v.detach().numpy() for k, v in self.controls(P).items()}
            o, out = 0, []
            for s in self.strands:
                n = len(s["x"])
                out.append({**s, **{k: c[k][o:o + n].copy() for k in "xybu"}})
                o += n
            self.strands = out
        self.hz = F.softplus(P["hz"]).detach().numpy()

    # -------------------------------------------------------- optimisation
    def render(self, P, s, look_t=None):
        lt = look_t or self.look_t
        out = T.tonemap(self.exposure(P, s, lt), lt)
        return T.downscale(soften(out, SOFT * s), s)

    def lit(self, out):
        m = torch.tensor(M.lit_mask(self.ref.ly_u8, M.quantize_bgr(out)[:, :, ::-1] @ np.array(M.LUMA)))
        return m if self.keep is None else m & self.keep

    def optimise(self, iters, s, lr=1.0, fit_look=False):
        P = self.params()
        g = [{"params": [P["hz"]], "lr": 0.05 * lr}]
        if "y" in P:
            g += [{"params": [P["y"], P["x0"]], "lr": 0.2 * lr}, {"params": [P["gap"]], "lr": 0.1 * lr},
                  {"params": [P["beta"]], "lr": 0.07 * lr}, {"params": [P["om"]], "lr": 0.12 * lr}]
        L_ = self.look_t
        if fit_look:
            L_ = {k: v.clone().requires_grad_(True) for k, v in self.look_t.items()}
            g += [{"params": [L_["A"], L_["haze_rgb"]], "lr": 0.02 * lr},
                  {"params": [L_["offset"]], "lr": 0.0002 * lr}, {"params": [L_["contrast"]], "lr": 0.01 * lr}]
        opt = torch.optim.Adam(g)
        sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: 0.1 + 0.9 * 0.5 * (1 + math.cos(math.pi * i / iters)))
        lit = None
        for it in range(iters):
            out = self.render(P, s, L_)
            if it % 20 == 0:
                lit = self.lit(out.detach())
            if self.keep is not None:                  # hidden pixels carry no gradient
                out = torch.where(self.keep, out, self.ref.rgb)
            n = lit.sum()
            ssim = (M.ssim_map(self.ref.ly, M.luma(out)) * lit).sum() / n
            low, ref_low = F.avg_pool2d(out, LOW), self.ref_low    # layout and glow
            color = 1 - (low - ref_low).abs().sum() / torch.maximum(low, ref_low).sum()
            m = {"ssim": ssim, "color": color}
            L = (1 - ssim) + 0.7 * (1 - color)
            d = (out - self.ref.rgb).abs().sum(0) / 255          # colour pixel by pixel
            L = L + PIXEL * (d * lit).sum() / n
            L = L + 1e-3 * F.softplus(P["hz"]).mean()
            if "y" in P:
                L = L + MASS_L1 * F.softplus(P["beta"]).sum() * self.knot / T.TW
                y = P["y"]
                inner = (P["sid"][2:] == P["sid"][:-2])
                L = L + 2e-5 * ((y[2:] - 2 * y[1:-1] + y[:-2])[inner] / self.knot).abs().sum()
                b = F.softplus(P["beta"])
                L = L + 2e-4 * ((b[2:] - 2 * b[1:-1] + b[:-2])[inner]).abs().sum()
            opt.zero_grad()
            L.backward()
            opt.step()
            sch.step()
            if fit_look:
                with torch.no_grad():
                    L_["A"].clamp_(min=0)
                    L_["haze_rgb"].clamp_(min=0)
                    L_["offset"].clamp_(0, 0.05)
                    L_["contrast"].clamp_(1, 3)
        self.store(P)
        if fit_look:
            self.look_t = {k: v.detach() for k, v in L_.items()}
        return {k: float(v.detach()) for k, v in m.items()}

    # -------------------------------------------------------- new strands
    def deconvolve(self, rgb, E0, iters=40, price=0.0005):
        """Sharp non-negative line drawing of what E0 does not explain yet."""
        cv, lt = self.canvas(CLIP), self.look_t
        p, tgt = cv.pad, rgb / 255
        L = torch.zeros(cv.Hp, cv.Wp, requires_grad=True)
        gh = [cv.gauss_hat(v) for v in lt["sigma"]]
        K = torch.stack([sum(lt["A"][k, c] * gh[k] for k in range(3)) for c in range(3)])
        opt = torch.optim.Adam([L], lr=0.1)
        for it in range(iters):
            E = E0 + cv.crop(torch.fft.irfft2(torch.fft.rfft2(L) * K, s=(cv.Hp, cv.Wp)))
            out = 1 - torch.exp(-E.clamp(min=1e-6) ** lt["contrast"]) - lt["offset"]
            out = torch.where((out < 0) & (tgt <= 0), tgt, out)
            out = soften(out, SOFT)
            loss = ((out - tgt) ** 2).sum() + price * L.clamp(min=0).sum()
            opt.zero_grad()
            loss.backward()
            opt.step()
            with torch.no_grad():
                L.clamp_(min=0)
        return cv.crop(L.detach())

    def add(self, max_strands, min_gain, tau, erase_r, lam=0.01, kappa=0.5, max_jump=53, min_len=8):
        with torch.no_grad():
            E0 = self.exposure(self.params(), 1, self.look_t)
        rgb = self.ref.rgb
        if self.keep is not None:                      # nothing to trace where hidden
            rgb = torch.where(self.keep, rgb, T.tonemap(E0, self.look_t))
        L = self.deconvolve(rgb, E0) * CLIP            # light per trace px of line
        runs = I.trace(L, tau=tau, lam=lam, kappa=kappa, max_strands=max_strands, min_gain=min_gain, erase_r=erase_r,
                       min_len=min_len, max_jump=max_jump)
        n = 0
        Ln = L.numpy()
        for r in runs:
            x, y = r["xs"].astype(float), r["rows"].astype(float)
            b = np.array([Ln[max(0, int(v) - 1):int(v) + 2, int(q)].sum() for q, v in zip(x, y)]) * 0.3
            x, y = ((v - (CLIP - 1) / 2) / CLIP for v in (x, y))
            c = controls_from_path(x, y + self.y0, np.clip(b, 0.015, 1.5), np.full(len(x), 0.3), self.knot)
            if c is not None:
                self.strands.append(c)
                n += 1
        return n

    def prune(self, bmin=0.006):
        out = []
        for s in self.strands:
            on = np.nonzero(s["b"] > bmin)[0]
            if len(on) == 0:
                continue
            a, b = max(0, on[0] - 1), min(len(s["x"]), on[-1] + 2)
            if b - a >= 4:
                out.append({k: v[a:b] for k, v in s.items()})
        self.strands = out

    def gaps(self):
        """Clip px in pieces of the picture that are clearly lit in the clip and dark here."""
        with torch.no_grad():
            out = self.render(self.params(), 1)
        lit, drawn = (cv2.GaussianBlur(v[1].numpy(), (0, 0), 3.3) for v in (self.ref.rgb, out))
        missing = ((lit > 16) & (drawn < 0.35 * lit)).astype(np.uint8)
        area = cv2.connectedComponentsWithStats(missing)[2][1:, cv2.CC_STAT_AREA]
        return int(area[area >= GAP].sum())

    def fill(self):
        """Trace again what is missing. Short runs count here: a steep line spans few columns."""
        for mx, gain, tau, er, it in FILL:
            self.add(mx, gain, tau, er, min_len=3)
            self.optimise(it, 1, lr=0.5)
            self.prune()
        self.optimise(20, 2, lr=0.4)
        self.prune()
        return self

    def fit(self, fit_look=False, fine=FINE, verbose=False):
        t0 = time.time()
        for mx, gain, tau, er, it in ROUNDS:
            n = self.add(mx, gain, tau, er)
            m = self.optimise(it, 1, fit_look=fit_look)
            self.prune()
            if verbose:
                print(f"   +{n} -> {len(self.strands)}  ssim {m['ssim']:.4f} color {m['color']:.4f}  {time.time() - t0:.0f}s", flush=True)
        if fine:
            m = self.optimise(fine, 2, lr=0.5, fit_look=fit_look)
            self.prune()
        if self.keep is None and not fit_look and self.gaps():
            self.fill()
        if verbose:
            print(f"   fine ssim {m['ssim']:.4f} color {m['color']:.4f}  {time.time() - t0:.0f}s", flush=True)
        return self

    def numbers(self):
        return sum(4 * len(s["x"]) for s in self.strands) + self.hz.size

    def look_dict(self):
        return {**self.look, **{k: v.tolist() for k, v in self.look_t.items()}}

    def save(self, c, d, info=None):
        with torch.no_grad():
            P = self.params()
            v, hz = self.vertices(P), self.haze_grid(P).numpy()
        o, st = 0, []
        for n in P.get("lens", []):
            q = {k: v[k.upper()][o:o + n].numpy() for k in "xybu"}
            on = (q["x"] > -X_OFF) & (q["x"] < T.TW + X_OFF)
            if on.sum() > 1:
                st.append({k: a[on] for k, a in q.items()})
            o += n
        T.save_trace(T.frame_path(c, d), st, hz,
                     {"c": c, "n_strands": len(st), "n_numbers": self.numbers(), "look": self.look_dict(), **(info or {})})


# ------------------------------------------------------------------ driver
def fit_one(job):
    (c, bgr), out, fit_look, hide = job
    torch.set_num_threads(1)
    t0 = time.time()
    f = Smooth(bgr, LOOK, mask=~hidden_columns() if hide else None).fit(fit_look=fit_look)
    f.save(c, out, {"time": time.time() - t0})
    return f"c{c:04d}: {len(f.strands)} strands, {f.numbers()} numbers, {time.time() - t0:.0f}s"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frames", type=int, nargs="*", help="content frames (odd output indices)")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--out", default=T.TRACE_DIR)
    ap.add_argument("--jobs", type=int, default=1, help="drawings fitted at the same time, one CPU core each")
    ap.add_argument("--fit-look", action="store_true", help="fit the look (all but the line widths) per drawing instead of using LOOK")
    ap.add_argument("--hide", action="store_true", help="hide strips of the clip from the fit, to test it on them (heldout.py --hidden)")
    ap.add_argument("--skip-done", action="store_true", help="keep drawings already in --out (resume)")
    args = ap.parse_args()
    frames = CONTENT if args.all else [T.content_index(f) for f in args.frames or []]
    if args.skip_done:
        frames = [c for c in frames if not os.path.exists(T.frame_path(c, args.out))]
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "look.json"), "w") as f:
        json.dump(LOOK, f, indent=1)
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        for line in pool.imap_unordered(fit_one, ((f, args.out, args.fit_look, args.hide) for f in clip_frames(frames))):
            print(line, flush=True)


if __name__ == "__main__":
    main()
