"""Say which layer each piece of each strand belongs to: web/data/layers.bin, for the story page.

    python -m tools.layers.separate                           # the split itself, docs/layers.md
    node tools/web/dump_vertices.mjs DIR                      # needs web/data/traces.bin
    python tools/web/pack_layers.py --layers DIR --vertices DIR

The split is made in pixels. The page draws strands. So every STEP-th vertex of a strand gets seven
shares, one per layer, from the light of the layers under it. They add up to 1, so the seven
layers drawn from them add up to the finished picture exactly.

--layers has one video per layer (still.mkv, ...), --vertices the strands as the page unpacks them
(tools/web/dump_vertices.mjs). The file is gzip of: u32 json_len | json | planes, where a drawing has
    u8[7][knots]     shares of the strands, 0..15, each less the one before it
    u8[7][gh][gw]    shares of the haze, the same
"""
import argparse
import gzip
import json
import os
import struct
import subprocess

import cv2
import numpy as np

LAYERS = ["still", "rolling", "nets", "audio", "ring", "ghost", "trail"]
W, H, N, STEP, LEVELS = 1280, 720, 270, 4, 15
GRID = (17, 30)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def frames(path):
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    while len(raw := p.stdout.read(W * H * 3)) == W * H * 3:
        yield np.frombuffer(raw, np.uint8).reshape(H, W, 3)


def exposure(img):
    return -np.log1p(-np.minimum(img.astype(np.float32), 254) / 255).mean(-1)


def loudness():
    """RMS of 200 ms of the soundtrack around each drawing, as in docs/layers.md: the rolling line's height follows it."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", os.path.join(ROOT, "reference", "teaser-waveform-audio.mp4"), "-vn", "-ac", "2", "-f", "f32le", "-"],
                         stdout=subprocess.PIPE, check=True).stdout
    sound, pad = np.frombuffer(raw, np.float32).reshape(-1, 2).mean(1).astype(float), 48000
    power = np.cumsum(np.r_[0, np.pad(sound, pad) ** 2])
    at = (pad + np.arange(N) * 1601.6 - 2400).astype(int)
    return [round(float(v), 4) for v in np.sqrt((power[at + 4800] - power[at - 4800]) / 9600)]


def round_shares(s):
    """Shares [7, n] -> integers. The page divides by their sum, so that needn't be LEVELS."""
    q = np.round(s / np.maximum(s.sum(0), 1e-9) * LEVELS)
    q[3] += q.sum(0) == 0                        # no light under it: it goes with the largest layer
    return q.astype(np.uint8)


def strand_shares(light, x, y, lens):
    px, py = ((v + 0.5) * 4 / 3 - 0.5 for v in (x, y))
    at = np.stack([cv2.remap(e, px[None].astype(np.float32), py[None].astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[0] for e in light])
    out, s = [], 0
    for n in lens:
        part = at[:, s:s + n]
        part = cv2.sepFilter2D(part, -1, cv2.getGaussianKernel(13, 2.5), np.ones(1), borderType=cv2.BORDER_REPLICATE)
        part = part / np.maximum(part.sum(0), 1e-6)
        part[part < 0.1] = 0
        out.append(part[:, np.minimum(np.arange(0, n + STEP - 1, STEP), n - 1)])
        s += n
    return round_shares(np.concatenate(out, 1))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--layers", required=True)
    ap.add_argument("--vertices", required=True)
    a = ap.parse_args()
    body, counts = [], []
    clips = zip(*(frames(os.path.join(a.layers, k + ".mkv")) for k in LAYERS))
    for t, imgs in enumerate(clips):
        c = 2 * t + 1
        info = json.load(open(os.path.join(a.vertices, f"{c}.json")))
        n = info["n"]
        v = np.fromfile(os.path.join(a.vertices, f"{c}.bin"), np.float32)
        light = [cv2.GaussianBlur(exposure(i), (0, 0), 0.8) for i in imgs]
        q = strand_shares(light, v[:n], v[n:2 * n], info["lens"])
        wide = np.stack([cv2.resize(cv2.GaussianBlur(cv2.morphologyEx(e, cv2.MORPH_OPEN, np.ones((9, 1), np.uint8)), (0, 0), 12), GRID[::-1], interpolation=cv2.INTER_AREA) for e in light])
        wide[1] = 0
        qh = round_shares(wide.reshape(7, -1))
        for p in (q, qh):
            body.append(np.diff(p.astype(np.int16), axis=1, prepend=0).astype(np.uint8).tobytes())
        counts.append(q.shape[1])
    assert len(counts) == N
    meta = {"layers": LAYERS, "step": STEP, "grid": GRID, "knots": counts, "loudness": loudness()}
    head = json.dumps(meta).encode()
    out = os.path.join(ROOT, "web", "data", "layers.bin")
    with open(out, "wb") as f:
        f.write(gzip.compress(struct.pack("<I", len(head)) + head + b"".join(body), 9, mtime=0))
    print(f"{out}: {os.path.getsize(out) / 1e6:.2f} MB, {sum(counts)} knots")


if __name__ == "__main__":
    main()
