"""Compare WebGL2 player frames (from tools/web/check_webgl2.cjs) with src/traces.py.

    python tools/web/compare_webgl2.py --scale 2 --frames 21 101 251 345 421 [--tag traces_f32]

For each frame it renders the same output frame with the Python/torch
renderer (CPU is fine) at the same scale and reports:
  * full-resolution pixel differences (max / mean |d| in 0..255, PSNR),
  * tools/score.py's frame metrics at 960x540 (area downscale, as the
    scorer does), with the Python render in the reference slot.
The reference trailer frames (ref/) are not needed.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import cv2
import numpy as np
import torch

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))
from src import traces  # noqa: E402
from score import frame_metrics  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scale", type=int, default=2)
    ap.add_argument("--frames", type=int, nargs="+", default=[21, 101, 251, 345, 421])
    ap.add_argument("--tag", default="traces", help="pack name the web frames were rendered from")
    ap.add_argument("--json")
    ap.add_argument("--save-png", action="store_true", help="write side-by-side diff PNGs")
    args = ap.parse_args()
    d = os.path.join(ROOT, "out", "web_check")
    dev = torch.device("cpu")
    cv = traces.Canvas(args.scale, device=dev)
    look_t = traces.look_tensors(traces.load_look(), dev)
    W, H = cv.W, cv.H
    rows = []
    for i in args.frames:
        f = os.path.join(d, f"web_{args.tag}_s{args.scale}_{i:04d}.rgba")
        web = np.fromfile(f, np.uint8).reshape(H, W, 4)[:, :, 2::-1]       # -> BGR
        web = np.ascontiguousarray(web)
        cache = os.path.join(d, f"py_s{args.scale}_{i:04d}.png")
        if os.path.exists(cache):
            py = cv2.imread(cache)
        else:
            py = traces.render_trace(traces.content_index(i), cv, look_t)
            cv2.imwrite(cache, py)
        diff = np.abs(web.astype(np.int16) - py.astype(np.int16))
        mse = float((diff.astype(np.float64) ** 2).mean())
        psnr = 10 * np.log10(255 ** 2 / max(mse, 1e-12))
        small = lambda im: cv2.resize(im, (960, 540), interpolation=cv2.INTER_AREA) if args.scale != 1 else im
        m = frame_metrics(small(py), small(web))
        r = {"frame": i, "max_abs": int(diff.max()), "mean_abs": float(diff.mean()),
             "frac_px_gt2": float((diff.max(2) > 2).mean()), "psnr": psnr, **m}
        rows.append(r)
        print(f"frame {i:3d}: max|d| {r['max_abs']:3d}  mean|d| {r['mean_abs']:.3f}  "
              f">2: {100 * r['frac_px_gt2']:.3f}%  PSNR {psnr:5.1f} dB  "
              f"ssim {m['ssim']:.4f}  ssim_blur {m['ssim_blur']:.4f}  color {m['color']:.4f}  energy {m['energy']:.4f}")
        if args.save_png:
            amp = np.clip(diff * 16, 0, 255).astype(np.uint8)
            cv2.imwrite(os.path.join(d, f"cmp_{args.tag}_s{args.scale}_{i:04d}.png"), np.hstack([py, web, amp]))
    if args.json:
        with open(args.json, "w") as fh:
            json.dump(rows, fh, indent=1)


if __name__ == "__main__":
    main()
