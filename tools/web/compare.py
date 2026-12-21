"""Compare WebGPU renders (out/webgpu/*.rgba from tools/web/check_webgpu.js)
with the Python renderer's stills (python -m src.traces --still N [--scale s]).

    .venv/bin/python -m tools.web.compare [--scale 2] [frames...]

Prints per-frame max / mean |diff| (uint8, per channel), the share of
differing channel values, and tools/score.py's frame metrics (both sides
area-downscaled to 960x540, the Python still taken as the reference).
"""
import argparse
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from score import frame_metrics  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("frames", nargs="*", type=int, default=[21, 101, 251, 345, 421])
    ap.add_argument("--scale", type=int, default=2)
    ap.add_argument("--py-dir", default=os.path.join(ROOT, "out"))
    ap.add_argument("--png-dir", help="python -m src.traces --out DIR output (NNNN.png) instead of stills")
    ap.add_argument("--summary", action="store_true", help="one summary line instead of a table")
    a = ap.parse_args()
    W, H = 960 * a.scale, 540 * a.scale
    rows = []
    print("| frame | max abs diff | mean abs diff | channels differing | max diff px | fine SSIM | ssim_blur | color | energy |")
    print("|---|---|---|---|---|---|---|---|---|")
    for f in a.frames:
        g = np.fromfile(os.path.join(ROOT, "out", "webgpu", f"still_{f:04d}_s{a.scale}.rgba"), np.uint8)
        g = g.reshape(H, W, 4)[:, :, 2::-1]                        # RGBA -> BGR
        py = cv2.imread(os.path.join(a.png_dir, f"{f:04d}.png") if a.png_dir
                        else os.path.join(a.py_dir, f"trace_still_{f:04d}.png"))
        assert py.shape == g.shape, (py.shape, g.shape)
        d = np.abs(g.astype(np.int16) - py.astype(np.int16))
        small = lambda im: cv2.resize(im, (960, 540), interpolation=cv2.INTER_AREA) if a.scale != 1 else im
        m = frame_metrics(small(py), small(g))
        rows.append((f, int(d.max()), float(d.mean()), float((d > 0).mean()), int((d.max(2) > 1).sum()), m["ssim"]))
        if a.summary:
            continue
        print(f"| {f} | {d.max()} | {d.mean():.2e} | {(d > 0).mean() * 100:.4f}% | {(d.max(2) > 1).sum()} "
              f"| {m['ssim']:.6f} | {m['ssim_blur']:.6f} | {m['color']:.6f} | {m['energy']:.6f} |")

    if a.summary and rows:
        worst = min(rows, key=lambda r: r[5])
        print(f"{len(rows)} frames: max abs diff {max(r[1] for r in rows)}, mean abs diff "
              f"{np.mean([r[2] for r in rows]):.2e}, channels differing {np.mean([r[3] for r in rows]) * 100:.4f}%, "
              f"pixels off by >1: {sum(r[4] for r in rows)}, min fine SSIM {worst[5]:.6f} (frame {worst[0]})")


if __name__ == "__main__":
    main()
