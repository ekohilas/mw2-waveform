"""Pack out/traces/*.npz into one binary file for the WebGL2 player.

    python tools/web/pack_traces.py                  # -> web/data/traces.bin (curves, rounded), about 1 min
    python tools/web/pack_traces.py --float32        # -> web/data/traces_f32.bin (every vertex, lossless)

Needs only numpy. web/data/traces.bin is committed so the player works
straight from a checkout; re-run and commit it only when out/traces/
changes. The float32 pack stays gitignored.

traces.bin holds the control points and haze grids that curves.py gets back
from the traces. Rounding a control point moves no vertex by more than it moves
the point, so x and y stay within 1/128 px. Layout (little endian):

    "MW2T" | u32 version | u32 json_len | json (utf-8)
    then one blob per drawing, of the `size` in the json index:
        u16[4][n_strands]   vertices, control points, spline points m, and how many of
                            those come before the first vertex. As many control points
                            as vertices: they are the vertices.
        u8[]                low bytes of x, of y and of b, then u, then low bytes of the haze
        i8[2][th][tw]       tint
        u8[]                high bytes of x, of y, of b and of the haze
    x, y  round((v + Q_OFF) * Q_SCALE), as difference to the control point before (x) or
          to the line through the two before (y), mod 2^16, signs folded: 0 -1 1 -2 2 ...
    b     round(b * B_SCALE), stored like y
    u     round(u / 2 * 255)
    haze  round(h * HAZE_SCALE) of the grid `haze`: red, green, then blue, in units of the
          look's haze_rgb, for rows haze_rows of the enlarged grid
    tint  round(t * TINT_STEPS), t = log2 of the gain of the lines' red, then blue light

All bytes that vary little sit together, because hosts send the file with gzip.
Each drawing can be read once its blob is there. The json has the look (sigma, A,
soft_sigma, offset, contrast, haze_rgb, ...), per drawing where that differs from the rest.

The base line and the ding's ring are not in there: the json's `formulas` say how
web/webgl2/formulas.js draws them (tools/layers/formulas.py). --traced packs the
traces whole, without formulas, to compare the player with src/traces.py.

The float32 pack has version 1: lens u32, then x, y, b, u, haze and tint as f32, each
at an offset given in the index.
"""
from __future__ import annotations

import argparse
import glob
import json
import multiprocessing
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import curves  # noqa: E402  (before numpy: sets its thread count)
import numpy as np  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from tools.layers import formulas  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
Q_OFF, Q_SCALE, B_SCALE, HAZE_SCALE, B_MAX = 48.0, 64.0, 4096.0, 4096.0, 3.0
TINT_STEPS, TINT_GRID = 4, (135, 240)      # finish.py rounds to TINT_STEPS levels per factor of two
LIMITS = {"x": 1 / 100, "y": 1 / 100, "b": 1 / 4000, "u": 1 / 200, "haze": 1 / 2000, "tint": 1e-3}   # largest errors accepted


def pieces(fr, spec):
    """[(vertices [n, 4] of a traced strand, first, end)]: what to pack of each, all of it without `spec`."""
    v = np.stack([fr[k] for k in "xybu"], 1)
    strands = np.split(v, np.cumsum(fr["lens"])[:-1])
    if spec is None:
        return [(s, 0, len(s)) for s in strands]
    return [(strands[i], a, e) for i, a, e in formulas.cut((fr["c"] - 1) // 2, strands, spec)]


def read(path, base_look):
    d = np.load(path)
    info = json.loads(str(d["info"]))
    look = {**base_look, **info.get("look", {})}
    haze = d["haze"].astype(np.float32)          # [h, w, 3] from finish.py, [h, w] from smooth.py
    haze = haze.transpose(2, 0, 1) if haze.ndim == 3 else np.repeat(haze[None], 3, 0)
    tint = d["tint"].astype(np.float32) if "tint" in d else np.zeros((*TINT_GRID, 2), np.float32)
    return {"c": int(info.get("c", int(os.path.basename(path)[1:5]))), "look": look, "lens": d["lens"].astype(int),
            "haze": np.ascontiguousarray(haze), "tint": np.ascontiguousarray(tint.transpose(2, 0, 1)), **{k: d[k].astype(np.float32) for k in "xybu"}}


# ------------------------------------------------------------------ curves
def quantise(c):
    """Control points -> integers [n, 4], and what the player makes of them."""
    q = np.round(np.stack([np.clip((c[:, 0] + Q_OFF) * Q_SCALE, 0, 65535), np.clip((c[:, 1] + Q_OFF) * Q_SCALE, 0, 65535),
                           np.clip(c[:, 2], 0, B_MAX) * B_SCALE, np.clip(c[:, 3], 0, 2) * 127.5], 1)).astype(int)
    return q, np.stack([q[:, 0] / Q_SCALE - Q_OFF, q[:, 1] / Q_SCALE - Q_OFF, q[:, 2] / B_SCALE, q[:, 3] / 127.5], 1)


def points(c, m, skip, count):
    if len(c) == count:
        return c
    B = curves.basis(len(c), m, np.arange(m))
    return (B @ c)[skip:skip + count]


def unused_flat(c, m, skip, count):
    """Control points that no packed vertex needs, set to the next one that is needed: they then cost almost nothing."""
    s = np.array([skip, skip + count - 1]) * (len(c) - 3) / (m - 1)
    first, last = np.minimum(s.astype(int), len(c) - 4) + [0, 3]
    c = c.copy()
    c[:first], c[last + 1:] = c[first], c[last]
    return c


def fold(v, order):
    """Differences of the given order, with small numbers of either sign made small."""
    for _ in range(order):
        v = np.diff(v, prepend=0)
    v = (v + 32768) % 65536 - 32768
    return np.where(v < 0, -2 * v - 1, 2 * v).astype("<u2")


def encode(fr):
    """(index entry, blob, largest error of each kind) of one drawing."""
    table, qs, misses, fitted = [], [], [], {}
    for whole, a, e in fr["pieces"]:
        whole = whole.astype(float)
        whole[:, 2] = np.clip(whole[:, 2], 0, B_MAX)
        part, l = whole[a:e], e - a
        key = whole.tobytes()
        if key not in fitted:
            fitted[key] = curves.strand_curve(whole)
        c, m, skip = fitted[key]
        if len(c) != len(whole):
            c, skip = unused_flat(c, m, skip + a, l), skip + a
        q, back = quantise(c)
        got = points(back, m, skip, l) if len(c) < l else None
        if got is None or (np.abs(got - part).max(0) > [LIMITS[k] for k in "xybu"]).any():
            m, skip = l, 0
            q, got = quantise(part)
        table.append((l, len(q), m, skip))
        qs.append(q)
        misses.append(np.abs(got - part).max(0))
    H, W = fr["haze"].shape[1:]
    r0, r1 = curves.lit_rows(fr["haze"].max(0))
    grid = [curves.haze_controls(h, r0, r1) for h in fr["haze"]]
    if len({g.shape for g in grid}) > 1:
        grid = fr["haze"]
    grid = np.stack(grid)
    qh = np.round(np.clip(grid, 0, None) * HAZE_SCALE).astype("<u2")
    haze = np.zeros((3, H, W))
    haze[:, r0:r1] = np.maximum(curves.enlarge(grid.shape[1], H) @ (qh / HAZE_SCALE) @ curves.enlarge(grid.shape[2], W).T, 0)[:, r0:r1]
    qt = np.round(fr["tint"] * TINT_STEPS).astype(np.int8)
    words = [np.concatenate([fold(q[:, k], order) for q in qs] or [np.zeros(0, "<u2")]) for k, order in ((0, 1), (1, 2), (2, 2))]
    u = np.concatenate([q[:, 3] for q in qs] or [np.zeros(0)]).astype(np.uint8)
    halves = [np.frombuffer(w.tobytes(), np.uint8).reshape(-1, 2) for w in (*words, qh.ravel())]
    x, y, b, h = halves
    blob = b"".join([np.array(table, "<u2").reshape(-1, 4).T.tobytes(), x[:, 0].tobytes(), y[:, 0].tobytes(), b[:, 0].tobytes(), u.tobytes(),
                     h[:, 0].tobytes(), qt.tobytes(), x[:, 1].tobytes(), y[:, 1].tobytes(), b[:, 1].tobytes(), h[:, 1].tobytes()])
    err = np.max(misses, 0) if misses else np.zeros(4)
    err = {**dict(zip("xybu", err)), "haze": np.abs(haze - fr["haze"]).max(), "tint": np.abs(qt / TINT_STEPS - fr["tint"]).max()}
    entry = {"c": fr["c"], "n_strands": len(table), "size": len(blob), "haze": list(grid.shape[1:]), "haze_rows": [r0, r1],
             "haze_shape": [H, W], "look": fr["look"]}
    whole = sum(l == n for l, n, _, _ in table)
    return entry, blob, err, whole


def pack_curves(drawings, jobs):
    entries, blobs, errs, whole = [], [], {k: 0.0 for k in LIMITS}, 0
    with multiprocessing.get_context("spawn").Pool(jobs) as pool:
        for entry, blob, err, w in pool.imap(encode, drawings):
            entries.append(entry)
            blobs.append(blob)
            errs = {k: max(errs[k], err[k]) for k in errs}
            whole += w
    if any(errs[k] > LIMITS[k] for k in LIMITS):
        sys.exit(f"the traces don't fit the pack's ranges: largest errors {errs}, accepted {LIMITS}")
    # what all drawings share is stored once
    for key in ("look", "haze", "haze_shape"):
        values = [e[key] for e in entries]
        common = max(values, key=values.count)
        for e in entries:
            if key == "look":
                e[key] = {k: v for k, v in e[key].items() if v != common.get(k)}
            if e[key] in ({}, common):
                del e[key]
        yield key, common
    print(f"{whole} of {sum(e['n_strands'] for e in entries)} strands stored point by point; largest errors "
          + ", ".join(f"{k} {v:.2g}" for k, v in errs.items()))
    yield "frames", entries
    yield "body", b"".join(blobs)


# ------------------------------------------------------------------ float32
def pack_float32(drawings):
    body, entries = bytearray(), []
    for fr in drawings:
        off = {}
        for k, a in (("lens", fr["lens"].astype("<u4")), *((k, fr[k].astype("<f4")) for k in ("x", "y", "b", "u", "haze", "tint"))):
            off[k] = len(body)
            body.extend(a.tobytes())
        entries.append({"c": fr["c"], "n_strands": len(fr["lens"]), "n_verts": len(fr["x"]), "haze_shape": list(fr["haze"].shape[1:]),
                        "look": fr["look"], "off": off})
    return {"dtype": "f32", "tint_steps": 32, "tint": TINT_GRID, "frames": entries, "body": bytes(body)}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--traces", default=os.path.join(ROOT, "out", "traces"))
    ap.add_argument("--out", help="default web/data/traces.bin (or traces_f32.bin)")
    ap.add_argument("--float32", action="store_true", help="store every vertex as float32 (no rounding)")
    ap.add_argument("--traced", action="store_true", help="keep the traced base line and ring instead of their formulas")
    ap.add_argument("--jobs", type=int, default=os.cpu_count(), help="drawings worked on at the same time")
    args = ap.parse_args()
    out = args.out or os.path.join(ROOT, "web", "data", "traces_f32.bin" if args.float32 else "traces.bin")
    with open(os.path.join(args.traces, "look.json")) as f:
        base_look = json.load(f)
    drawings = [read(p, base_look) for p in sorted(glob.glob(os.path.join(args.traces, "c*.npz")))]
    extra = {}
    if not args.traced:
        extra["formulas"] = formulas.spec()
    for d in drawings:
        d["pieces"] = pieces(d, extra.get("formulas"))
        v = np.concatenate([s[a:e] for s, a, e in d["pieces"]])
        d.update({"lens": np.array([e - a for _, a, e in d["pieces"]]), **{k: v[:, i] for i, k in enumerate("xybu")}})
    if args.float32:
        version, meta = 1, pack_float32(drawings)
    else:
        version, meta = 2, {"dtype": "curves", "q_off": Q_OFF, "q_scale": Q_SCALE, "b_scale": B_SCALE, "haze_scale": HAZE_SCALE, "tint_steps": TINT_STEPS, "tint": TINT_GRID,
                            **dict(pack_curves(drawings, args.jobs))}
    body = meta.pop("body")
    js = json.dumps({"version": version, **extra, **meta}, separators=(",", ":")).encode()
    js += b" " * (-(12 + len(js)) % 4)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "wb") as f:
        f.write(b"MW2T" + struct.pack("<II", version, len(js)) + js + body)
    print(f"{out}: {len(drawings)} drawings, {sum(len(d['x']) for d in drawings)} vertices, {os.path.getsize(out) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
