"""Pack out/traces/*.npz into one binary + manifest for the browser renderers.

    .venv/bin/python -m tools.web.pack_traces_webgpu  # -> web/data/webgpu/{traces.bin,manifest.json}

The output is derived from the local source (like out/traces/) and is
gitignored: regenerate it, don't commit it.

traces.bin is little-endian, every section 4-byte aligned. Per content frame:
  lens   int32[strands]          vertices per strand
  verts  float32[verts * 4]      interleaved x, y, b, u (trace px), full precision
  haze   float32[haze_h * haze_w] row-major
manifest.json gives each frame's byte offsets, counts and its look (the
per-frame look from the fit's info JSON, else look.json / DEFAULT_LOOK,
exactly as src.traces.render_trace picks it).
"""
import argparse
import json
import os
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
TRACE_DIR = os.path.join(ROOT, "out", "traces")
OUT_DIR = os.path.join(ROOT, "web", "data", "webgpu")
TW, TH = 960, 540
LOOK_KEYS = ("sigma", "A", "soft_sigma", "offset", "haze_rgb")


def default_look(trace_dir):
    """src.traces.load_look without importing torch."""
    from_traces = {
        "sigma": [1.0, 3.3, 7.6],
        "A": [[0.93, 2.46, 0.53], [0.43, 0.92, 0.21], [0.035, 0.143, 0.0]],
        "soft_sigma": [1.5, 4.0], "offset": 2.0 / 255.0, "haze_rgb": [0.3, 1.0, 0.12], "haze_step": 8,
    }
    p = os.path.join(trace_dir, "look.json")
    if os.path.exists(p):
        with open(p) as f:
            from_traces.update(json.load(f))
    return from_traces


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--traces", default=TRACE_DIR)
    ap.add_argument("--out", default=OUT_DIR)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    glook = default_look(args.traces)
    names = sorted(n for n in os.listdir(args.traces) if n.startswith("c") and n.endswith(".npz"))
    frames, off = [], 0
    with open(os.path.join(args.out, "traces.bin"), "wb") as f:
        def put(a):
            nonlocal off
            b = np.ascontiguousarray(a).tobytes()
            f.write(b)
            o = off
            off += len(b)
            return o
        haze_shape = None
        for n in names:
            d = np.load(os.path.join(args.traces, n))
            info = json.loads(str(d["info"]))
            look = info.get("look", glook)
            lens = d["lens"].astype("<i4")
            verts = np.stack([d[k].astype("<f4") for k in ("x", "y", "b", "u")], 1)
            haze = d["haze"].astype("<f4")
            haze_shape = haze_shape or list(haze.shape)
            frames.append({
                "c": int(n[1:5]), "strands": int(len(lens)), "verts": int(len(verts)),
                "off_lens": put(lens), "off_verts": put(verts),
                "haze": list(haze.shape) if haze.size else None,
                "off_haze": put(haze) if haze.size else None,
                "look": {k: look[k] for k in LOOK_KEYS},
            })
    man = {"version": 1, "tw": TW, "th": TH, "n_out_frames": 540, "bytes": off, "frames": frames}
    with open(os.path.join(args.out, "manifest.json"), "w") as f:
        json.dump(man, f)
    print(f"{len(frames)} frames, {sum(fr['verts'] for fr in frames)} vertices, {off / 1e6:.1f} MB -> {args.out}")


if __name__ == "__main__":
    main()
