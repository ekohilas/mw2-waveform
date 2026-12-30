"""Even out the specks of colour that video compression left in the clip.

falsebrown.py takes the brown out of thin lines. What is left are lines and strokes that
change between olive, grey and pink every few pixels: the clip stores its colours in
coarse blocks. This step writes a copy of the clip in which a colour differs from the
ones around it only as far as compression doesn't explain it.

For every place it compares the colour with the average around it. noise.py says how far
compression moves colours there. Of a difference that is no larger than that,
nothing is kept; of one that is much larger, nearly all (a Wiener filter). It does so
at three sizes of surroundings, and is strictest with the smallest. Only the difference from the usual colour of that brightness
is evened out, so a white core and its green edge stay apart. Brightness never changes.

    python -m tools.trace.falsebrown --out /tmp/clip-green.mkv
    python -m tools.trace.evencolour --clip /tmp/clip-green.mkv --noise /tmp/noise.npy --out /tmp/clip-even.mkv     # about 1 min
    python -m tools.trace.recolour --all --jobs 4 --keep-lines --clip /tmp/clip-even.mkv --traces B --out out/traces
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from tools.trace import falsebrown as G  # noqa: E402
from tools.trace import noise as N  # noqa: E402

SURE = 3.0, 1.0, 1.0        # differences are kept as far as their mean square is above this many times the noise's, for the sizes in N.AREAS:
                            # strict with specks, but at 3 for all sizes broad, real colours went too (docs/copied-damage.md)


def even(d, y, noise):
    """The colour d (Cb or Cr, less the usual one) of one frame, evened out. noise: that of each step below."""
    light = N.light_of(y)
    levels = [d] + [N.average(d, light, s) for s in N.AREAS]
    out = levels[-1]
    for k in range(len(N.AREAS) - 1, -1, -1):               # from the widest surroundings to the pixel itself
        step = levels[k] - levels[k + 1]
        area = max(1.0, N.AREAS[k] / 2)
        size, spread = N.average(step ** 2, light, area), N.average(noise[k] ** 2, light, area)       # how large such differences are around here
        out = out + step * np.clip(1 - SURE[k] * spread / (size + 1e-3), 0, 1)
    dark = np.clip((N.FAINT + 3 - y) / 8, 0, 1)                 # next to black there is nothing to go by
    return out * (1 - dark) + d * dark


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--clip", required=True, help="falsebrown.py's copy of the clip")
    ap.add_argument("--noise", required=True, help="noise.py's file")
    ap.add_argument("--out", required=True, help=".mkv, lossless")
    args = ap.parse_args()
    y, cb, cr = G.planes(G.decode(args.clip))
    if len(y) != G.N:
        sys.exit(f"{args.clip} has {len(y)} frames instead of {G.N}")
    lut = G.usual_colour(y, cb, cr)
    noise = np.load(args.noise, mmap_mode="r")

    def one(d):
        k = 2 * d
        ys, usual, n = G.small(y[k][None])[0], G.green_frame(y[k], lut), noise[d].astype(np.float32)
        c = [u + even(v[k].astype(np.float32) - u, ys, m) for u, v, m in zip(usual, (cb, cr), (n[3::2], n[4::2]))]
        return b"".join([y[k].tobytes()] + [np.clip(np.round(v), 0, 255).astype(np.uint8).tobytes() for v in c])
    tags = ["-color_range", "tv", "-colorspace", "bt709"]
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{G.W}x{G.H}", "-r", "60000/1001", *tags, "-i", "-",
                            "-c:v", "ffv1", *tags, "-color_primaries", "bt709", "-color_trc", "bt709", args.out], stdin=subprocess.PIPE)
    with ThreadPoolExecutor(os.cpu_count()) as pool:
        for frame in pool.map(one, range(G.N // 2)):
            enc.stdin.write(frame * 2)
    enc.stdin.close()
    if enc.wait():
        sys.exit("ffmpeg failed")
    print(args.out)


if __name__ == "__main__":
    main()
