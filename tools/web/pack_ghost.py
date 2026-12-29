"""How much of each strand and haze cell belongs to the ghost, for the story page.

    python tools/web/pack_ghost.py verts.json LAYERS_DIR web/ghost/share.bin

LAYERS_DIR has ghost.mkv and trail.mkv, the layers that tools/layers/separate.py splits off
(docs/layers.md, pull request 15). verts.json has the decoded vertices of drawings 178 to 236
in the order of web/webgl2/pack.js: [{ d, n, w, h, x, y }]. The shares only fit that traces.bin.

share.bin, gzipped: per drawing a uint32 with the number of vertices, a byte per
vertex, and a byte per haze cell (68 rows of 120); 255 = all ghost.
"""
import gzip, json, os, struct, subprocess, sys

import cv2
import numpy as np

FIRST, LAST, W, H = 178, 236, 1280, 720
CLIP = os.path.join(os.path.dirname(__file__), "..", "..", "reference", "teaser-waveform.mp4")


def light(path, every=1):
    """Exposure of drawings FIRST..LAST, the three colours together."""
    sel = rf"select=not(mod(n\,{every}))*between(n\,{FIRST * every}\,{LAST * every + every - 1})"
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vf", sel, "-fps_mode", "passthrough", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE, check=True).stdout
    v = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3)
    assert len(v) == LAST - FIRST + 1, len(v)
    return -np.log1p(-np.minimum(v.astype(np.float32), 254) / 255).mean(-1)


def main(verts, layers, out):
    # The trail is there to set it off: dimmer, and only near the ghost, because further off the layer holds other lines too.
    path = np.array([(178, 819), (185, 784), (190, 740), (195, 691), (200, 641), (206, 583), (210, 520), (214, 485),
                     (218, 415), (222, 350), (226, 250), (231, 145), (236, 75)], float)
    middle = np.interp(np.arange(FIRST, LAST + 1), path[:, 0], path[:, 1])[:, None]
    near = np.clip((280 - np.abs(np.arange(W) - middle)) / 160, 0, 1)[:, None].astype(np.float32)
    ghost = light(os.path.join(layers, "ghost.mkv")) + 0.6 * near * light(os.path.join(layers, "trail.mkv"))
    total, body = light(CLIP, 2), b""
    for fr, g, e in zip(json.load(open(verts)), ghost, total):
        soft = lambda v: cv2.GaussianBlur(v, (0, 0), 0.8)
        share = np.clip(soft(g) / (soft(e) + 0.004), 0, 1)
        x, y = (np.array(fr[k], np.float32)[None] * W / 960 for k in "xy")
        at = cv2.remap(share, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[0]
        size = (fr["w"], fr["h"])
        small = lambda v: cv2.resize(cv2.GaussianBlur(v, (0, 0), 5), size, interpolation=cv2.INTER_AREA)
        haze = np.clip(small(g) / (small(e) + 0.004), 0, 1)
        q = lambda v: (np.round(v * 31) * 255 / 31).astype(np.uint8).tobytes()
        body += struct.pack("<I", fr["n"]) + q(at) + q(haze)
    with open(out, "wb") as f:
        f.write(gzip.compress(body, 9, mtime=0))
    print(os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main(*sys.argv[1:])
