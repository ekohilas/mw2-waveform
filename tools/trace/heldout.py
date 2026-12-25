"""Does a set of traces hold up on detail that its fit never saw?

    python -m tools.trace.heldout                      # out/traces/, every 8th drawing
    python -m tools.trace.heldout --traces /tmp/other --frames 21 251

The traces are fitted to the clip shrunk to 960x540, but the clip is 1280x720.
So the detail between the two sizes is a test set. The traces are drawn at
3840x2160 and area-averaged to 1280x720, and both that and the clip lose
everything that a 960x540 picture can hold. What is left is compared where
either picture is lit:

  R2    share of the clip's unseen detail that the traces explain. 0 is what
        drawing no such detail scores; below 0, the traces invent detail
  gain  strength of the traces' unseen detail, 1 = as strong as the clip's
  ssim  SSIM of the full 1280x720 pictures, and at 960x540 (the fitted size)

Needs reference/teaser-waveform.mp4 (or --clip) and ref/frames.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys

import cv2
import numpy as np
import torch
from skimage.metrics import structural_similarity

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from src import traces as T  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402

SEEN, FULL = (960, 540), (1280, 720)


def clip_luma(path, frames):
    """{content frame: 720p luma}. Clip frame c - 1 is content frame c (reference/README.md)."""
    want = {c - 1: c for c in frames}
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", path, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         stdout=subprocess.PIPE)
    out, size = {}, FULL[0] * FULL[1] * 3
    for i in range(max(want) + 1):
        buf = p.stdout.read(size)
        if len(buf) < size:
            break
        if i in want:
            out[want[i]] = luma(np.frombuffer(buf, np.uint8).reshape(FULL[1], FULL[0], 3))
    p.kill()
    return out


def luma(bgr):
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)


def lit(a, b):
    return cv2.dilate(((a > 8) | (b > 8)).astype(np.uint8), np.ones((15, 15), np.uint8)) > 0


def ssim(a, b):
    return structural_similarity(a, b, data_range=255, full=True)[1][lit(a, b)].mean()


def unseen(a):
    small = cv2.resize(a, SEEN, interpolation=cv2.INTER_AREA)
    return a - cv2.resize(small, FULL, interpolation=cv2.INTER_CUBIC)


def compare(clip, big):
    """clip: 720p luma; big: BGR render at 3840x2160."""
    at = lambda size: cv2.resize(big, size, interpolation=cv2.INTER_AREA)
    out = luma(at(FULL))
    m = lit(clip, out)
    r, o = unseen(clip)[m], unseen(out)[m]
    return {"R2": 1 - ((r - o) ** 2).sum() / (r ** 2).sum(), "gain": np.sqrt((o ** 2).mean() / (r ** 2).mean()),
            "ssim_720": ssim(clip, out), "ssim_540": ssim(cv2.resize(clip, SEEN, interpolation=cv2.INTER_AREA), luma(at(SEEN)))}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--traces", default=T.TRACE_DIR)
    ap.add_argument("--clip", default=os.path.join(ROOT, "reference", "teaser-waveform.mp4"))
    ap.add_argument("--frames", type=int, nargs="+", default=CONTENT[::8])
    args = ap.parse_args()
    if not os.path.exists(args.clip):
        sys.exit(f"{args.clip} is missing: pass the trimmed trailer with --clip")
    frames = [T.content_index(f) for f in args.frames]
    cv = T.Canvas(4, device=torch.device("cpu"))
    look = T.look_tensors(T.load_look(args.traces), cv.device)
    rows = []
    for c, clip in clip_luma(args.clip, frames).items():
        m = compare(clip, T.render_trace(c, cv, look, args.traces))
        rows.append(list(m.values()))
        print(f"c{c:04d}  " + "  ".join(f"{k} {v:.3f}" for k, v in m.items()), flush=True)
    print("MEAN   " + "  ".join(f"{k} {v:.3f}" for k, v in zip(m, np.mean(rows, 0))))


if __name__ == "__main__":
    main()
