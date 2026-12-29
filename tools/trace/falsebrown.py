"""Take the brown that video compression made out of the clip's thin lines.

The clip is a compressed video, and its thin, dim lines lost part of their green in
blocks of 8 px, which leaves them brown, pink or grey. This step writes a copy of
the clip in which those lines are green again, for recolour.py to fit the colours to.

How it tells false brown from real brown: it draws the clip again with nothing but
green (each pixel gets the usual colour of its brightness), compresses that like the
clip, at eight positions of the block grid, and looks at how brown the green
became in each place. Where the clip is no browner than that, compression alone
explains the brown. Where it is browner, as in the wide faint sheets, or where the
clip was compressed too little for this, it stays. Brightness never changes.

    python -m tools.trace.falsebrown --out /tmp/clip-green.mkv        # about 1 min, needs ffmpeg
    python -m tools.trace.recolour --all --jobs 4 --keep-lines --clip /tmp/clip-green.mkv --traces A --out out/traces
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CLIP_PATH = os.path.join(ROOT, "reference", "teaser-waveform.mp4")
W, H, N = 1280, 720, 540
SHIFTS = range(0, 16, 2)            # px by which the block grid moves between the test encodes
CRF = 25                            # x264's quality at which the arches of clip frames 402-409 are as coarse as in the clip
AREA = 4.0                          # sigma, in colour px (2 clip px), of the area in which the clip and the tests are compared
SURE = 1.64                         # an area is explained up to this many standard deviations over the tests' average
QP_REAL, QP_FALSE = 20.0, 28.0      # how coarsely the clip was compressed: not enough for false brown, and enough
DIM, BRIGHT = 130.0, 170.0          # thin lines are dimmer than this; brighter light keeps its colour


def small(y):
    return y.reshape(-1, H // 2, 2, W // 2, 2).mean((2, 4), dtype=np.float32)


def decode(path):
    """The frames as yuv420p, [N, 1080, 1280]."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-threads", "2", "-i", path, "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H * 3 // 2, W)


def planes(yuv):
    """Y, Cb and Cr of frames in yuv420p."""
    n = len(yuv)
    return yuv[:, :H], yuv[:, H:H + H // 4].reshape(n, H // 2, W // 2), yuv[:, H + H // 4:].reshape(n, H // 2, W // 2)


def coarseness(path):
    """QP of every 16 px block of every frame: how coarsely it was compressed."""
    log = subprocess.run(["ffmpeg", "-v", "debug", "-debug", "qp", "-threads", "1", "-i", path, "-f", "null", "-"], check=True, capture_output=True, text=True, errors="replace").stderr
    frames = []
    for line in log.splitlines():
        if "New frame" in line:
            frames.append([])
        elif frames and (m := re.search(r"\] *((?:[ \d]\d){%d})$" % (W // 16), line)):
            frames[-1].append([int(m[1][i:i + 2]) for i in range(0, W // 8, 2)])
    return np.array(frames[-N:], np.float32)        # the file starts with hidden frames (reference/README.md)


def usual_colour(y, cb, cr):
    """Cb and Cr by brightness: the medians over the clip."""
    k = np.round(small(y[::6])).astype(np.uint8).ravel()
    out = []
    for c in (cb, cr):
        c = c[::6].ravel()
        med = np.array([np.median(v) if len(v) > 50 else np.nan for v in (c[k == i] for i in range(256))])
        ok = ~np.isnan(med)
        med = np.interp(np.arange(256), np.nonzero(ok)[0], med[ok])
        out.append(np.convolve(np.pad(med, 4, "edge"), np.ones(9) / 9, "valid").astype(np.float32))
    return out


def green_frame(y, lut):
    """Cb and Cr of one frame in which every pixel has the usual colour of its brightness."""
    return [small(t[y][None])[0] for t in lut]


def encode_shifted(raw, shift, folder):
    out = os.path.join(folder, f"{shift}.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", "60000/1001", "-i", raw,
                    "-vf", f"pad={W + 16}:{H + 16}:{shift}:{shift}:color=black", "-c:v", "libx264", "-profile:v", "main", "-preset", "medium", "-threads", "1",
                    "-crf", str(CRF), "-x264-params", "chroma-qp-offset=2:bframes=2:keyint=300", out], check=True)      # +2 undoes x264's own -2: the clip has 0
    raw = subprocess.run(["ffmpeg", "-v", "error", "-threads", "1", "-i", out, "-vf", f"crop={W}:{H}:{shift}:{shift}", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], check=True, capture_output=True).stdout
    _, cb, cr = planes(np.frombuffer(raw, np.uint8).reshape(N, H * 3 // 2, W))
    return cb[::2].copy(), cr[::2].copy()


def area_mean(d, w):
    return cv2.GaussianBlur(d * w, (0, 0), AREA) / (cv2.GaussianBlur(w, (0, 0), AREA) + 1e-3)


def explained(y, red, tests, qp):
    """0..1 per colour px: how far compression alone explains the redness `red` (Cr over the usual one)."""
    ys = small(y[None])[0]
    w = np.clip(ys - 22, 0, 60) * np.clip((BRIGHT - ys) / (BRIGHT - DIM), 0, 1)
    clip = area_mean(red, w)
    t = np.stack([area_mean(r, w) for r in tests])
    limit = np.maximum(t.mean(0) + SURE * t.std(0), 0) + 0.5
    g = np.clip(1 - (clip - limit) / (0.3 * limit + 1), 0, 1)
    coarse = cv2.resize(np.clip((qp - QP_REAL) / (QP_FALSE - QP_REAL), 0, 1), (W // 2, H // 2), interpolation=cv2.INTER_LINEAR)
    dim = np.clip((BRIGHT - ys) / (BRIGHT - DIM), 0, 1)
    return g * coarse * dim * np.clip(clip / 2, 0, 1)


def correct(y, cb, cr, lut, tests, qp):
    """The frame's Cb and Cr without false brown."""
    green = green_frame(y, lut)
    blue, red = cb - green[0], cr - green[1]
    g = explained(y, red, [t - green[1] for t in tests], qp)
    return cb - g * blue, cr - g * np.maximum(red, 0), g


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--clip", default=CLIP_PATH)
    ap.add_argument("--out", required=True, help=".mkv, lossless")
    args = ap.parse_args()
    clip = decode(args.clip)
    if len(clip) != N:
        sys.exit(f"{args.clip} has {len(clip)} frames instead of {N}")
    y, cb, cr = planes(clip)
    lut = usual_colour(y, cb, cr)
    qp = coarseness(args.clip)
    qp = np.minimum(qp[::2], qp[1::2])              # a drawing is two frames, and the finer one decides
    with tempfile.TemporaryDirectory() as tmp:
        raw = os.path.join(tmp, "green.yuv")
        with open(raw, "wb") as f:
            for frame in y:
                f.write(frame.tobytes())
                for c in green_frame(frame, lut):
                    f.write(np.round(c).astype(np.uint8).tobytes())
        with ThreadPoolExecutor(os.cpu_count()) as pool:
            tests = list(pool.map(lambda s: encode_shifted(raw, s, tmp)[1], SHIFTS))
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", "60000/1001", "-color_range", "tv", "-colorspace", "bt709", "-i", "-",
                            "-c:v", "ffv1", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", args.out], stdin=subprocess.PIPE)
    changed = 0.0
    with ThreadPoolExecutor(os.cpu_count()) as pool:
        for d, (u, v, g) in enumerate(pool.map(lambda d: correct(y[2 * d], cb[2 * d], cr[2 * d], lut, [t[d] for t in tests], qp[d]), range(N // 2))):
            frame = b"".join([y[2 * d].tobytes()] + [np.clip(np.round(c), 0, 255).astype(np.uint8).tobytes() for c in (u, v)])
            enc.stdin.write(frame * 2)
            changed += float((g > 0.5)[small(y[2 * d][None])[0] > 40].mean())
    enc.stdin.close()
    if enc.wait():
        sys.exit("ffmpeg failed")
    print(f"{args.out}: {2 * changed / N:.1%} of the lit area pulled back to green")


if __name__ == "__main__":
    main()
