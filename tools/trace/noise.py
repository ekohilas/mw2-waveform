"""How much noise did video compression put into the clip, and where?

The clip is a compressed video. Around bright lines the compression leaves faint
streaks, blocks and specks of colour, and the fits copied some of them. This step
makes the same kind of noise on purpose: it draws the traces without their fine lines,
compresses that like the clip, at eight positions of the block grid, and measures
how far each pixel moves. What the clip shows in a place counts as drawn only if it
stands out from that (tidy.py for lines, evencolour.py for colours).

The file it writes holds, for each drawing, the noise of Y, Cb and Cr (root mean
square, in levels) on cells of 2x2 clip px.

    python -m tools.trace.noise --traces out/traces --jobs 4 --out /tmp/noise.npy      # about 3 min
"""
from __future__ import annotations

import argparse
import multiprocessing
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
    os.environ.setdefault(_v, "1")

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from src import traces as T  # noqa: E402
from tools.trace import falsebrown as G  # noqa: E402
from tools.trace import smooth as S  # noqa: E402
from tools.trace.fit import CONTENT  # noqa: E402

W, H = G.W, G.H
QUIET = 0.3         # noise that is left everywhere, levels


def yuv(rgb):
    """BT.709 tv-range yuv420p planes of a picture, as bytes."""
    r, g, b = (rgb[..., i].astype(np.float32) / 255 for i in range(3))
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    cb, cr = (b - y) / 1.8556, (r - y) / 1.5748
    c = [G.small(v[None])[0] for v in (cb, cr)]
    return b"".join(np.clip(np.round(v), 0, 255).astype(np.uint8).tobytes() for v in (16 + 219 * y, 128 + 224 * c[0], 128 + 224 * c[1]))


def draw(job):
    """The drawing without its fine lines, softened like the clip."""
    c, traces = job
    torch.set_num_threads(1)
    strands, haze, info, tint = T.load_trace(T.frame_path(c, traces))
    n = info.get("n_detail", 0)
    look = T.look_tensors({**T.load_look(traces), **info.get("look", {})}, "cpu")
    grid = lambda a: torch.tensor(a.transpose(2, 0, 1))
    with torch.no_grad():
        E = T.exposure(T.Canvas(S.CLIP, device=torch.device("cpu")), T.pack(strands[:len(strands) - n], "cpu"), look, grid(haze), grid(tint))
        rgb = S.soften(T.tonemap(E, look), S.SOFT)
    return yuv(rgb.permute(1, 2, 0).numpy())


def encode(raw, shift, folder):
    """The drawings after compression with the block grid moved by `shift`. Each is two frames, as in the clip."""
    out = os.path.join(folder, f"{shift}.mp4")
    fmt = ["-f", "rawvideo", "-pix_fmt", "yuv420p"]
    subprocess.run(["ffmpeg", "-v", "error", "-y", *fmt, "-s", f"{W}x{H}", "-r", "30000/1001", "-i", raw, "-r", "60000/1001",
                    "-vf", f"pad={W + 16}:{H + 16}:{shift}:{shift}:color=black", "-c:v", "libx264", "-profile:v", "main", "-preset", "medium", "-threads", "1",
                    "-crf", str(G.CRF), "-x264-params", "chroma-qp-offset=2:bframes=2:keyint=300", out], check=True)
    return subprocess.run(["ffmpeg", "-v", "error", "-threads", "1", "-i", out, "-vf", f"crop={W}:{H}:{shift}:{shift},select=not(mod(n\\,2))",
                           "-fps_mode", "passthrough", *fmt, "-"], check=True, capture_output=True).stdout


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--traces", default=T.TRACE_DIR)
    ap.add_argument("--out", required=True, help=".npy: [270, 3, 360, 640]")
    ap.add_argument("--jobs", type=int, default=1)
    args = ap.parse_args()
    n, size = len(CONTENT), H * 3 // 2 * W
    with multiprocessing.get_context("spawn").Pool(args.jobs) as pool:
        clean = b"".join(pool.imap(draw, ((c, args.traces) for c in CONTENT), 4))
    before = G.planes(np.frombuffer(clean, np.uint8).reshape(n, H * 3 // 2, W))
    total = np.zeros((n, 3, H // 2, W // 2), np.float32)
    with tempfile.TemporaryDirectory() as tmp:
        raw = os.path.join(tmp, "clean.yuv")
        with open(raw, "wb") as f:
            f.write(clean)

        def one(shift):
            data = encode(raw, shift, tmp)
            if len(data) != n * size:
                sys.exit(f"{len(data) / size} frames came back instead of {n}")
            return G.planes(np.frombuffer(data, np.uint8).reshape(n, H * 3 // 2, W))
        with ThreadPoolExecutor(args.jobs) as pool:
            for after in pool.map(one, G.SHIFTS):
                for k, (a, b) in enumerate(zip(before, after)):
                    for d in range(n):
                        e = (a[d].astype(np.float32) - b[d]) ** 2
                        total[d, k] += G.small(e[None])[0] if k == 0 else e
    np.save(args.out, np.sqrt(total / len(G.SHIFTS) + QUIET ** 2).astype(np.float16))
    print(f"{args.out}: median noise of the noisiest 10 % of pixels {[round(float(np.median(v[v > np.percentile(v, 90)])), 2) for v in np.sqrt(total[::9] / len(G.SHIFTS)).transpose(1, 0, 2, 3)]}")


if __name__ == "__main__":
    main()
