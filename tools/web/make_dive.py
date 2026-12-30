"""Write web/dive.bin: earlier versions of one drawing, for the story page's dive (web/lens.js).

    python tools/web/make_dive.py            # needs numpy and the git history

They are the traces this repo held at the commits below. All but the first are cut
to the part of the picture that the camera passes. The file is gzip of
    u32 json_len | json | per version: x, y (u16), b (u16), u (u8), haze (u16, 3 planes), tint (i8 pairs)
"""
import gzip
import io
import json
import os
import struct
import subprocess

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
C = 407                                          # content frame: drawing 203 of the clip
X0, X1 = 150, 460                                # trace px kept
Q_OFF, Q_SCALE, B_SCALE, HAZE_SCALE, TINT_STEPS = 48.0, 64.0, 4096.0, 4096.0, 32
VERSIONS = {
    "jagged": "8d991e5",                         # one free point per pixel column
    "soft": "a3a9fe1",                           # first smooth lines (PR 12)
    "green": "beb493c",                          # compression's brown taken out (PR 38, open)
}


def cut(d, X0, X1):
    """The runs of each strand between X0 and X1."""
    lens, keep, at = [], [], 0
    for n in d["lens"].astype(int):
        i = np.arange(at, at + n)[(d["x"][at:at + n] >= X0) & (d["x"][at:at + n] <= X1)]   # x increases along a strand
        at += n
        if len(i) > 1:
            lens.append(len(i))
            keep.append(i)
    return lens, np.concatenate(keep)


index, blobs = [], []
for name, commit in VERSIONS.items():
    raw = subprocess.run(["git", "show", f"{commit}:out/traces/c{C:04d}.npz"], cwd=ROOT, check=True, capture_output=True).stdout
    d = np.load(io.BytesIO(raw))
    x0, x1 = (-1e3, 2e3) if name == "jagged" else (X0, X1)      # the first is also seen whole
    lens, i = cut(d, x0, x1)
    haze = d["haze"] if d["haze"].ndim == 3 else np.repeat(d["haze"][..., None], 3, 2)
    h, w = haze.shape[:2]
    tint = d["tint"] if "tint" in d else np.zeros((1, 1, 2), np.float32)
    th, tw = tint.shape[:2]
    at = (np.arange(tw) + 0.5) * 960 / tw
    tint = np.where(((at < X0 - 8) | (at > X1 + 8))[None, :, None] & (tw > 1), 0, tint)
    unit = max(float(haze.max()), 1e-6) / 65535
    index.append({"name": name, "commit": commit, "lens": lens, "n": len(i), "haze": [h, w], "haze_unit": unit, "tint": [th, tw],
                  "look": json.loads(str(d["info"]))["look"]})
    q = lambda v, lo, hi, t: np.clip(np.round(v), lo, hi).astype(t).tobytes()
    blobs += [q((d["x"][i] + Q_OFF) * Q_SCALE, 0, 65535, "<u2"), q((d["y"][i] + Q_OFF) * Q_SCALE, 0, 65535, "<u2"), q(d["b"][i] * B_SCALE, 0, 65535, "<u2"),
              q(d["u"][i] * 127.5, 0, 255, "u1"), q(haze.transpose(2, 0, 1) / unit, 0, 65535, "<u2"), q(tint * TINT_STEPS, -127, 127, "i1")]
meta = json.dumps({"c": C, "q_off": Q_OFF, "q_scale": Q_SCALE, "b_scale": B_SCALE, "tint_steps": TINT_STEPS, "versions": index}, separators=(",", ":")).encode()
out = os.path.join(ROOT, "web", "dive.bin")
with open(out, "wb") as f:
    f.write(gzip.compress(struct.pack("<I", len(meta)) + meta + b"".join(blobs), 9, mtime=0))
print(f"web/dive.bin: {os.path.getsize(out) / 1000:.0f} kB", {v["name"]: (len(v["lens"]), v["n"]) for v in index})
