"""Split the reference clip into the layers described in docs/layers.md.

    python -m tools.layers.separate                 # -> out/layers/<layer>.npy, stats.json
    python -m tools.layers.separate --video out/layers.mp4

Works on the 270 drawings at 1280x720. Light adds up in exposure,
E = -ln(1 - I), so every layer gets a share of each pixel's exposure and the
shares sum to one: adding the layers gives the clip back. Where lines cross or
the middle saturates, the split is a judgement, not a measurement.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

from tools.layers import rules as R

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CLIP = os.path.join(ROOT, "reference", "teaser-waveform-audio.mp4")
OUT = os.path.join(ROOT, "out", "layers")
LAYERS = ["line", "glow", "sheets", "sound", "ring", "figure"]
TITLES = {"line": "Travelling line", "glow": "Centre glow", "sheets": "Hatched sheets",
          "sound": "Sound lines", "ring": "Ring from the ding", "figure": "Walking figure and its wake"}
TOP, BOTTOM = 210, 510            # rows that can hold sheets
HALF_WINDOW = 6                   # drawings either side, for telling slow light from fast


def decode():
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", CLIP, "-vf", r"select=not(mod(n\,2))", "-fps_mode", "passthrough",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(R.N, R.H, R.W, 3)


def decode_audio():
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", CLIP, "-vn", "-ac", "2", "-f", "f32le", "-"],
                         stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).mean(1)


def exposure(img):
    return -np.log1p(-np.minimum(img.astype(np.float32), 254) / 255)


def blur(img, sigma):
    return cv2.GaussianBlur(img, (0, 0), sigma)


def slow_light(luma, t):
    """Luma that stays put, once the sheets' drift is undone, for most of 13 drawings."""
    stack = []
    for k in range(max(0, t - HALF_WINDOW), min(R.N, t + HALF_WINDOW + 1)):
        stack.append(np.roll(luma[k, TOP:BOTTOM], int(round(R.SHEET_SPEED * (t - k))), axis=1))
    stack = np.stack(stack)
    k = int(0.35 * len(stack))
    out = np.zeros((R.H, R.W), np.uint8)
    out[TOP:BOTTOM] = np.minimum(np.partition(stack, k, axis=0)[k], luma[t, TOP:BOTTOM])
    return out


def follow_line(thin, guess, reach=5):
    """Smoothest bright path within `reach` px of the predicted line (dynamic programming)."""
    offsets = np.arange(-reach, reach + 1)
    rows = np.clip(np.round(guess)[None] + offsets[:, None], 0, R.H - 1).astype(int)
    light = np.minimum(thin[rows, np.arange(R.W)[None]], 60) / 60 - 0.02 * offsets[:, None] ** 2
    shift = np.diff(np.round(guess), prepend=np.round(guess[0]))
    jump = 0.4 * (offsets[:, None] - offsets[None]) ** 2
    score, back = light[:, 0], []
    for x in range(1, R.W):
        c = score[None] - 0.4 * (offsets[:, None] + shift[x] - offsets[None]) ** 2 if shift[x] else score[None] - jump
        best = c.argmax(1)
        back.append(best)
        score = c[np.arange(len(offsets)), best] + light[:, x]
    path = [int(score.argmax())]
    for best in reversed(back):
        path.append(int(best[path[-1]]))
    return np.round(guess) + offsets[np.array(path[::-1])]


def vertical_strokes(luma):
    """1 where strokes run nearly straight up and down."""
    f = luma.astype(np.float32)
    gx, gy = cv2.Sobel(f, cv2.CV_32F, 1, 0), cv2.Sobel(f, cv2.CV_32F, 0, 1)
    xx, yy = blur(gx * gx, 3), blur(gy * gy, 3)
    return np.clip((xx / (xx + yy + 50) - 0.6) / 0.25, 0, 1)


def long_strokes(mask, least=90):
    """Drop specks: the figure's own texture has bright dots, a line is a long stroke."""
    _, ids, info, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    keep = info[:, cv2.CC_STAT_AREA] >= least
    keep[0] = False
    return keep[ids].astype(np.uint8)


def shares(luma, t, rms):
    """{layer: share of each pixel's exposure}, summing to 1."""
    x, y = np.arange(R.W, dtype=np.float32), np.arange(R.H, dtype=np.float32)[:, None]
    away = np.abs(y - R.MID_Y)
    img = luma[t]
    total = exposure(img)
    f = img.astype(np.float32)
    thin = np.maximum(blur(f, 0.7) - blur(f, 2.5), 0)

    slow = np.minimum(exposure(slow_light(luma, t)) / (total + 1e-4), 1)
    zone = np.zeros_like(x)                             # columns that hold the figure and its wake
    if R.FIGURE[0, 0] <= t <= R.FIGURE[-1, 0]:
        cx = R.figure_x(t)
        reach = 90 if t < R.WAKE_FIRST else 380
        zone = np.clip((x - cx + 95) / 15, 0, 1) * np.clip((cx + reach - x) / 40, 0, 1)
        slow = slow * (1 - zone * np.clip((away - 40) / 20, 0, 1))   # it lights up often enough to pass for slow light
    left = 1 - slow
    out = {}

    path = follow_line(thin, R.travelling_line(t, rms))
    on_line = np.exp(-(y - path[None]) ** 2 / (2 * 1.5 ** 2))
    out["line"] = on_line * np.clip(thin / 25, 0, 1)
    rest = 1 - out["line"]

    near = np.clip((16 - away) / 8, 0, 1)
    out["glow"], out["sheets"] = rest * slow * near, rest * slow * (1 - near)
    rest = rest * left

    ring = np.zeros_like(f)
    if R.RING_FIRST <= t <= R.RING_LAST:
        width = 34 if t < 175 else 22
        strip = np.clip((width - np.abs(np.abs(x - R.MID_X) - R.ring_radius(t))) / 4, 0, 1)
        ring = strip[None] * np.clip((away - 6) / 6, 0, 1) * cv2.dilate(vertical_strokes(img), np.ones((9, 5)))
    out["ring"] = rest * ring
    rest = rest * (1 - ring)

    figure = zone * np.clip((away - 14) / 10, 0, 1)
    if zone.any():
        lines = cv2.dilate(long_strokes((thin > 12) & (f > 70)), np.ones((9, 9), np.uint8))
        figure = figure * (1 - blur(lines.astype(np.float32), 1.5))
    out["figure"] = rest * figure
    out["sound"] = rest * (1 - figure)
    return out, path


def one(t):
    s, path = shares(LUMA, t, RMS[t])
    e = exposure(CLIP_RGB[t])
    total = exposure(LUMA[t])
    light = {k: float((s[k] * total).sum()) for k in LAYERS}
    frames = np.stack([np.round(255 * -np.expm1(-e * s[k][..., None])).astype(np.uint8) for k in LAYERS])
    return t, frames, light, path


def main():
    global LUMA, CLIP_RGB, RMS
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--jobs", type=int, default=os.cpu_count())
    ap.add_argument("--video", help="also write a video that shows every layer beside the clip")
    ap.add_argument("--frames", type=int, nargs="*", help="only these drawings, for a quick look")
    a = ap.parse_args()
    CLIP_RGB = decode()
    LUMA = np.stack([cv2.cvtColor(f, cv2.COLOR_RGB2GRAY) for f in CLIP_RGB])
    RMS = R.loudness(decode_audio())
    os.makedirs(OUT, exist_ok=True)
    todo = a.frames or list(range(R.N))
    store = {k: np.lib.format.open_memmap(os.path.join(OUT, k + ".npy"), "w+", np.uint8, (R.N, R.H, R.W, 3)) for k in LAYERS}
    light, paths = {}, np.zeros((R.N, R.W), np.float32)
    cv2.setNumThreads(1)
    with ProcessPoolExecutor(a.jobs) as pool:          # forked, so the clip is shared
        for t, frames, amount, path in pool.map(one, todo):
            for k, f in zip(LAYERS, frames):
                store[k][t] = f
            light[t], paths[t] = amount, path
    np.save(os.path.join(OUT, "line_path.npy"), paths)
    total = sum(sum(v.values()) for v in light.values())
    stats = {"share_of_light": {k: sum(v[k] for v in light.values()) / total for k in LAYERS}, "per_drawing": light}
    with open(os.path.join(OUT, "stats.json"), "w") as f:
        json.dump(stats, f)
    print({k: round(v, 3) for k, v in stats["share_of_light"].items()})
    if a.video:
        write_video(a.video, todo, store)


def panel(img, title, size=(960, 540)):
    img = cv2.resize(img, size, interpolation=cv2.INTER_AREA)
    cv2.putText(img, title, (24, 48), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (225, 235, 220), 2, cv2.LINE_AA)
    return img


def write_video(path, todo, store):
    """Eight panels, 2 across: the clip, its six layers, and the layers in false colour."""
    tint = {"line": (255, 255, 255), "glow": (40, 90, 50), "sheets": (60, 130, 255), "sound": (90, 230, 70),
            "ring": (255, 80, 60), "figure": (255, 190, 40)}
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x2160", "-r", "30000/1001",
                          "-i", "-", "-i", CLIP, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
                          "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", path], stdin=subprocess.PIPE)
    for t in todo:
        mixed = np.zeros((R.H, R.W, 3), np.float32)
        for k in LAYERS:
            mixed += store[k][t].max(2, keepdims=True) * (np.array(tint[k], np.float32) / 255)
        cells = [panel(CLIP_RGB[t], "Original"), panel(np.minimum(mixed, 255).astype(np.uint8), "Layers in false colour")]
        cells += [panel(store[k][t], TITLES[k]) for k in LAYERS]
        p.stdin.write(np.vstack([np.hstack(cells[i:i + 2]) for i in range(0, 8, 2)]).tobytes())
    p.stdin.close()
    if p.wait():
        raise SystemExit("ffmpeg failed")


if __name__ == "__main__":
    main()
