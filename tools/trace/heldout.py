"""Do a set of traces hold up on what their fit never saw, and how sharp are they?

    # strips of the clip that the fit didn't see
    python -m tools.trace.smooth --hide --frames 21 251 --out /tmp/hide
    python -m tools.trace.heldout --hidden --traces /tmp/hide --frames 21 251

    # finest detail
    python -m tools.trace.heldout                      # out/traces/, every 8th drawing

The traces are drawn at 3840x2160, area-averaged to the clip's 1280x720 and
softened like the clip (--soft, 0.5 px; 0 for traces fitted without it).

--hidden compares brightness in the strips and in equally wide strips the fit did
see, where either picture is lit:

  hidden, seen  share of the clip's variance explained (R2). An overfit does
                much worse on the hidden strips than on the seen ones

Without it, both pictures first lose everything that 960x540 can hold. That detail
was unseen by the traces made from the shrunken clip (docs/smooth-lines.md):

  R2    share of the clip's finest detail that the traces explain. 0 is what
        drawing no such detail scores; below 0, the traces invent detail
  gain  strength of the traces' finest detail, 1 = as strong as the clip's
  ssim  SSIM of the full 1280x720 pictures, and at 960x540

Needs reference/teaser-waveform.mp4 (or --clip) and ref/frames.
"""
from __future__ import annotations

import argparse
import os
import sys

import cv2
import numpy as np
import torch
from skimage.metrics import structural_similarity

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from src import traces as T  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402
from tools.trace.smooth import CLIP_PATH, SOFT, clip_frames, hidden_columns  # noqa: E402

SEEN, FULL = (960, 540), (1280, 720)


def luma(bgr):
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)


def lit(a, b):
    return cv2.dilate(((a > 8) | (b > 8)).astype(np.uint8), np.ones((15, 15), np.uint8)) > 0


def ssim(a, b):
    return structural_similarity(a, b, data_range=255, full=True)[1][lit(a, b)].mean()


def unseen(a):
    small = cv2.resize(a, SEEN, interpolation=cv2.INTER_AREA)
    return a - cv2.resize(small, FULL, interpolation=cv2.INTER_CUBIC)


def compare_hidden(clip, out):
    m, hide = lit(clip, out), hidden_columns()
    r2 = lambda k: 1 - ((clip[k] - out[k]) ** 2).sum() / ((clip[k] - clip[k].mean()) ** 2).sum()
    return {"hidden": r2(m & hide), "seen": r2(m & np.roll(hide, -24, 1))}


def compare(clip, out):
    """Luma at 1280x720 of the clip and of the traces."""
    m = lit(clip, out)
    r, o = unseen(clip)[m], unseen(out)[m]
    return {"R2": 1 - ((r - o) ** 2).sum() / (r ** 2).sum(), "gain": np.sqrt((o ** 2).mean() / (r ** 2).mean()),
            "ssim_720": ssim(clip, out), "ssim_540": ssim(*(cv2.resize(a, SEEN, interpolation=cv2.INTER_AREA) for a in (clip, out)))}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--traces", default=T.TRACE_DIR)
    ap.add_argument("--clip", default=CLIP_PATH)
    ap.add_argument("--hidden", action="store_true", help="compare the strips that smooth.py --hide hid")
    ap.add_argument("--soft", type=float, default=SOFT, help="clip px")
    ap.add_argument("--frames", type=int, nargs="+", default=CONTENT[::8])
    args = ap.parse_args()
    if not os.path.exists(args.clip):
        sys.exit(f"{args.clip} is missing: pass the trimmed trailer with --clip")
    frames = [T.content_index(f) for f in args.frames]
    cv = T.Canvas(4, device=torch.device("cpu"))
    look = T.look_tensors(T.load_look(args.traces), cv.device)
    rows = []
    for c, bgr in clip_frames(frames, args.clip):
        clip = luma(bgr)
        out = luma(cv2.resize(T.render_trace(c, cv, look, args.traces), FULL, interpolation=cv2.INTER_AREA))
        if args.soft:
            out = cv2.GaussianBlur(out, (0, 0), args.soft)
        m = (compare_hidden if args.hidden else compare)(clip, out)
        rows.append(list(m.values()))
        print(f"c{c:04d}  " + "  ".join(f"{k} {v:.3f}" for k, v in m.items()), flush=True)
    print("MEAN   " + "  ".join(f"{k} {v:.3f}" for k, v in zip(m, np.mean(rows, 0))))


if __name__ == "__main__":
    main()
