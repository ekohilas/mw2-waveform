"""Pack out/traces/*.npz into one binary file for the WebGL2 player.

    python tools/web/pack_traces.py                  # -> web/data/traces.bin (quantised)
    python tools/web/pack_traces.py --float32        # -> web/data/traces_f32.bin (lossless)

Needs only numpy. web/data/traces.bin is committed so the player works
straight from a checkout; re-run and commit it only when out/traces/
changes (each new version adds ~13 MB to the history). The float32 pack
stays gitignored.

Layout (little endian):
    "MW2T" | u32 version | u32 json_len | json (utf-8, space-padded to 4 bytes)
    then one blob per content frame, each 4-byte aligned, at the offsets in
    the json index:
        lens  u32[n_strands]
        x, y  u16[n_verts] = round((v + Q_OFF) * Q_SCALE)    (f32 if --float32)
        b     u16[n_verts] = round(b / B_MAX * 65535)        (f32 if --float32)
        u     u8 [n_verts] = round(u / 2 * 255)              (f32 if --float32)
        haze  f16[3][gh][gw]  red, green, blue light         (f32 if --float32)
        tint  i8 [2][th][tw] = log2(red, blue gain) * TINT_STEPS
The json has per-frame look (sigma, A, soft_sigma, offset, contrast), the
quantisation constants and the content-frame -> output-frame mapping.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import struct

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
Q_OFF, Q_SCALE, B_MAX = 48.0, 64.0, 3.0
TINT_STEPS = 4          # what tools/trace/finish.py rounds to


def _align(buf: bytearray):
    buf.extend(b"\0" * (-len(buf) % 4))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--traces", default=os.path.join(ROOT, "out", "traces"))
    ap.add_argument("--out", help="default web/data/traces.bin (or traces_f32.bin)")
    ap.add_argument("--float32", action="store_true", help="store everything as float32 (no quantisation)")
    args = ap.parse_args()
    f32 = args.float32
    out = args.out or os.path.join(ROOT, "web", "data", "traces_f32.bin" if f32 else "traces.bin")
    with open(os.path.join(args.traces, "look.json")) as f:
        base_look = json.load(f)
    files = sorted(glob.glob(os.path.join(args.traces, "c*.npz")))
    body = bytearray()
    frames = []
    max_err = 0.0
    for p in files:
        d = np.load(p)
        info = json.loads(str(d["info"]))
        look = {**base_look, **info.get("look", {})}
        x, y, b, u = (d[k].astype(np.float32) for k in ("x", "y", "b", "u"))
        haze = d["haze"].astype(np.float32)                # [h, w, 3], or [h, w] straight from smooth.py
        if haze.ndim == 2:
            haze = haze[:, :, None] * np.float32(look["haze_rgb"])
        haze = np.ascontiguousarray(haze.transpose(2, 0, 1))
        tint = d["tint"] if "tint" in d else np.zeros((135, 240, 2), np.float32)
        lens = d["lens"].astype(np.uint32)
        fr = {"c": int(info.get("c", int(os.path.basename(p)[1:5]))), "n_strands": int(len(lens)),
              "n_verts": int(len(x)), "haze_shape": list(haze.shape[1:]), "tint_shape": list(tint.shape[:2]),
              "look": {k: look[k] for k in ("sigma", "A", "soft_sigma", "offset", "contrast") if k in look}}
        offs = {}

        def put(name, arr):
            _align(body)
            offs[name] = len(body)
            body.extend(np.ascontiguousarray(arr).tobytes())

        put("lens", lens)
        if f32:
            for k, a in (("x", x), ("y", y), ("b", b), ("u", u), ("haze", haze)):
                put(k, a.astype("<f4"))
        else:
            qx = np.round((x + Q_OFF) * Q_SCALE)
            qy = np.round((y + Q_OFF) * Q_SCALE)
            assert qx.min() >= 0 and qx.max() <= 65535 and qy.min() >= 0 and qy.max() <= 65535, p
            max_err = max(max_err, float(np.abs(qx / Q_SCALE - Q_OFF - x).max()))
            put("x", qx.astype("<u2"))
            put("y", qy.astype("<u2"))
            put("b", np.round(np.clip(b / B_MAX, 0, 1) * 65535).astype("<u2"))
            put("u", np.round(np.clip(u / 2, 0, 1) * 255).astype(np.uint8))
            put("haze", haze.astype("<f2"))
        put("tint", np.round(tint * TINT_STEPS).astype(np.int8).transpose(2, 0, 1))
        fr["off"] = offs
        frames.append(fr)
    meta = {"version": 1, "dtype": "f32" if f32 else "q16", "q_off": Q_OFF, "q_scale": Q_SCALE,
            "b_max": B_MAX, "tint_steps": TINT_STEPS, "trace_w": 960, "trace_h": 540, "n_output_frames": 540,
            "content_index": "max(1, 2*floor((i+1)/2) - 1)", "frames": frames}
    js = json.dumps(meta, separators=(",", ":")).encode()
    js += b" " * (-(12 + len(js)) % 4)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "wb") as f:
        f.write(b"MW2T" + struct.pack("<II", 1, len(js)) + js + bytes(body))
    nv = sum(fr["n_verts"] for fr in frames)
    print(f"{out}: {len(frames)} frames, {nv} vertices, {os.path.getsize(out) / 1e6:.1f} MB"
          + ("" if f32 else f", max position error {max_err:.4f} trace px"))


if __name__ == "__main__":
    main()
