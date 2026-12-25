"""Fit the base line's formula to the clip -> tools/layers/line.json (about 10 s).

    python -m tools.layers.fit_line

In 1280x720 px, with t the drawing number:

    y = y0 + amp * loudness(t) * sin(2 pi (x / wavelength - cycles * t) + phase)
           + fade(x) * (g(t + x / speed) - g(t - x / speed))

The second part is a string held still at the left edge: whatever runs left along
it comes back upside down. So one curve g over time gives the vibration of the
whole stretch. It is fitted to the left 230 px, where little covers the line.
"""
from __future__ import annotations

import json
import os

import cv2
import numpy as np
from scipy.optimize import minimize
from scipy.sparse import coo_matrix, identity
from scipy.sparse.linalg import spsolve

from tools.layers import rules as R
from tools.layers.separate import decode, decode_audio

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "line.json")
TOP, BOTTOM, WIDTH, CLEAR = 335, 385, 230, 150    # rows and columns looked at; the line is bare up to CLEAR
STEP, FIRST, COUNT = 0.5, -10.0, 600              # the times at which g is stored
FADE = (200, 400)                                 # the vibration is gone right of here
STIFF, SMALL = 19.0, 0.3                          # how much g may bend, and how large it may get


def thin_light(luma):
    f = luma[TOP:BOTTOM, :WIDTH].astype(np.float32)
    return np.maximum(cv2.GaussianBlur(f, (0, 0), 0.7) - cv2.GaussianBlur(f, (0, 0), 2.5), 0)


def sampler(times):
    """Matrix that reads g, linear between its stored times."""
    s = (times.ravel() - FIRST) / STEP
    j = np.floor(s).astype(int)
    w, i = s - j, np.arange(len(s))
    return coo_matrix((np.r_[1 - w, w], (np.r_[i, i], np.r_[j, j + 1])), (len(s), COUNT)).tocsr()


def main():
    rms = R.loudness(decode_audio())
    light = np.stack([thin_light(cv2.cvtColor(f, cv2.COLOR_RGB2GRAY)) for f in decode()])
    t, x = np.meshgrid(np.arange(R.N), np.arange(WIDTH), indexing="ij")
    rows = np.arange(BOTTOM - TOP)[None, :, None]
    bend = coo_matrix(np.diff(np.eye(COUNT), 2, axis=0))
    trust = np.where(x < CLEAR, 1.0, 0.35)

    wave = lambda p: p[0] + p[1] * 100 * rms[:, None] * np.sin(2 * np.pi * (x / (p[2] * 10) - p[3] / 10 * t) + p[4])
    p = np.array([R.LINE_Y - TOP, R.LINE_AMP_PER_RMS / 100, R.LINE_WAVELENGTH / 10, R.LINE_CYCLES * 10, R.LINE_PHASE])
    speed, vibration = 26.0, 0.0
    for turn in range(8):
        # where the thin light is, near the current guess
        y = wave(p) + vibration
        near = light ** 2 * np.exp(-(rows - y[:, None]) ** 2 / (2 * (3.5 if turn < 4 else 2.2) ** 2))
        total = near.sum(1)
        seen = (near * rows).sum(1) / (total + 1e-3)
        w = np.clip(total / 400, 0, 1) * trust
        best = None
        for v in np.arange(speed - 1, speed + 1.01, 0.5):
            M = sampler(t + x / v) - sampler(t - x / v)
            Mw = M.multiply(w.ravel()[:, None]).tocsr()
            g = spsolve((M.T @ Mw + STIFF * bend.T @ bend + SMALL * identity(COUNT)).tocsc(), Mw.T @ (seen - wave(p)).ravel())
            miss = (w.ravel() * ((seen - wave(p)).ravel() - M @ g) ** 2).sum()
            if best is None or miss < best[0]:
                best = miss, v, g, (M @ g).reshape(x.shape)
        _, speed, g, vibration = best
        target = seen - vibration
        p = minimize(lambda q: (w * np.minimum((target - wave(q)) ** 2, 16)).sum(), p, method="Nelder-Mead",
                     options={"maxiter": 400, "xatol": 1e-5}).x

    bare = x < CLEAR
    left = lambda y: 1 - (w * (seen - y) ** 2)[bare].sum() / (w * (seen - p[0]) ** 2)[bare].sum()
    print(f"movement of the bare left end explained: wave {left(wave(p)):.2f}, wave and vibration {left(wave(p) + vibration):.2f}")
    with open(OUT, "w") as f:
        json.dump({"y": round(p[0] + TOP, 2), "amp": round(p[1] * 100, 1), "wavelength": round(p[2] * 10, 2), "cycles": round(p[3] / 10, 5),
                   "phase": round(p[4], 3), "speed": float(speed), "fade": FADE, "g_step": STEP, "g_first": FIRST,
                   "loudness": [round(float(v), 5) for v in rms], "g": [round(float(v), 2) for v in g]}, f, separators=(",", ":"))
    print(OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
