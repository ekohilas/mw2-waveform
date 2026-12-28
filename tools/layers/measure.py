"""Check the rules in tools/layers/rules.py against the clip and its layers.

    python -m tools.layers.separate
    python -m tools.layers.measure
"""
from __future__ import annotations

import os

import cv2
import numpy as np

from tools.layers import rules as R
from tools.layers.separate import CALM, LAYERS, OUT, decode, decode_audio, exposure, light_of, still_picture

T = np.arange(R.N)[:, None]
X = np.arange(R.W)[None]


def layer(name, rows=slice(None)):
    a = np.load(os.path.join(OUT, name + ".npy"), mmap_mode="r")
    return np.stack([cv2.cvtColor(a[t, rows], cv2.COLOR_RGB2GRAY) for t in range(R.N)])


def line(luma, rms):
    """Thin light found along the predicted wave, against the same wave with the wrong speed or phase."""
    top = 335
    band = luma[:, top:385].astype(np.float32)
    thin = np.array([np.maximum(cv2.GaussianBlur(b, (0, 0), 0.7) - cv2.GaussianBlur(b, (0, 0), 2.5), 0) for b in band])
    thin /= thin.max(1).mean(1)[:, None, None] + 1e-3

    def along(cycles=R.LINE_CYCLES, phase=0.0, t0=0):
        amp = R.LINE_AMP + R.LINE_AMP_PER_RMS * rms[:, None]
        y = R.LINE_Y - top + amp * np.sin(2 * np.pi * (X / R.LINE_WAVELENGTH - cycles * (T - t0)) + R.LINE_PHASE + phase - 2 * np.pi * cycles * t0)
        a = np.clip(np.floor(y).astype(int), 0, 48)
        w = y - a
        return thin[T, a, X] * (1 - w) + thin[T, a + 1, X] * w

    true = along()
    wrong = [along(phase=p) for p in np.arange(1, 8) * np.pi / 4] + [along(cycles=c) for c in (-0.0668, 0.0534, 0.08)]
    print("rolling line: light on the predicted path / best of 10 wrong waves")
    for x in range(0, R.W, 160):
        s = slice(x, x + 160)
        print(f"  x {x:4d}-{x + 160:4d}: {true[:, s].mean():.3f} / {max(w[:, s].mean() for w in wrong):.3f}")


def r2(guess, truth):
    return 1 - ((guess - truth) ** 2).sum() / ((truth - truth.mean()) ** 2).sum()


def shifted(img, dx):
    return cv2.warpAffine(img, np.float32([[1, 0, dx], [0, 1, 0]]), (img.shape[1], img.shape[0]))


def nets():
    """Rebuild the nets from every n-th drawing, slid along their drift and blended."""
    s = layer("nets", slice(240, 480)).astype(np.float32)[:170]      # before the ghost
    for n in (4, 8, 16):
        for speed in (0.0, R.SHEET_SPEED):
            g, tr = [], []
            for t in range(0, 160):
                a = t - t % n
                if t == a:
                    continue
                w = (t - a) / n
                g.append((1 - w) * shifted(s[a], speed * (t - a)) + w * shifted(s[a + n], speed * (t - a - n)))
                tr.append(s[t])
            print(f"nets from every {n:2d}th drawing, drift {speed} px: R2 {r2(np.stack(g), np.stack(tr)):.3f}")


def audio():
    """How far one drawing's audio lines predict the next, held or slid left."""
    s = layer("audio", slice(140, 580))
    s = np.stack([cv2.GaussianBlur(f, (0, 0), 2) for f in s]).astype(np.float32)
    for gap in (1, 2, 4):
        row = []
        for v in (0, -4, -8, -10, -12, -16):
            c = [np.corrcoef(shifted(s[t], v * gap)[:, 250:1050].ravel(), s[t + gap][:, 250:1050].ravel())[0, 1]
                 for t in range(30, 166 - gap, 3)]
            row.append(f"{v}: {np.mean(c):.2f}")
        print(f"audio lines {gap} drawing(s) later, slid by px per drawing: " + ", ".join(row))


def height(rms):
    s = layer("audio")
    away = np.abs(np.arange(R.H) - R.MID_Y)[:, None]
    h = np.array([(np.where(f > 70, away, 0)).max(0)[250:1050].mean() for f in s])
    calm = np.r_[0:176, 238:R.N]                      # without the ghost
    print(f"audio lines' height against loudness: r {np.corrcoef(h[calm], rms[calm])[0, 1]:.2f}")


def still(clip):
    """The still lines, measured twice: from the first half of the calm drawings and from the second."""
    light = np.stack([light_of(f) for f in clip])
    half = len(CALM) // 2
    a, b = (still_picture(light, part)[340:380] for part in (CALM[:half], CALM[half:]))
    for x0, x1 in ((0, 300), (300, 950), (950, 1280)):
        u, v = a[:, x0:x1], b[:, x0:x1]
        print(f"still lines x {x0}-{x1}, first half against second: r {np.corrcoef(u.ravel(), v.ravel())[0, 1]:.2f}, light x{u.sum() / v.sum():.2f}")


def overexposed(clip):
    mid = clip[:, 348:373]
    print("at 250 or more within 12 px of the middle: " + ", ".join(f"{n} {100 * m.mean():.2f} %" for n, m in
          [(n, mid[..., i] >= 250) for i, n in enumerate(("red", "green", "blue"))] + [("all three", (mid >= 250).all(-1))]))


def main():
    clip = decode()
    overexposed(clip)
    still(clip)
    luma = np.stack([cv2.cvtColor(f, cv2.COLOR_RGB2GRAY) for f in clip])
    rms = R.loudness(decode_audio())
    line(luma, rms)
    nets()
    audio()
    height(rms)
    err = []
    for t in range(0, R.N, 27):
        total = sum(exposure(np.load(os.path.join(OUT, k + ".npy"), mmap_mode="r")[t]) for k in LAYERS)
        err.append(np.abs(255 * -np.expm1(-total) - clip[t]).mean())
    print(f"layers added back: mean error {np.mean(err):.3f} of 255")


if __name__ == "__main__":
    main()
