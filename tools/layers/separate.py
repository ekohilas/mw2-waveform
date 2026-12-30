"""Split the reference clip into the layers described in docs/layers.md.

    python -m tools.layers.separate                 # -> out/layers/<layer>.npy, stats.json
    python -m tools.layers.separate --video out/layers.mp4

Works on the 270 drawings at 1280x720. Light adds up in exposure,
E = -ln(1 - I). The layers overlap: each carries on behind the others, and their
exposures sum to the clip's. The still lines and the nets are
measured over many drawings; what other layers hide is estimated from the light
beside it, and stats.json has how much of each layer that is.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor

import cv2
import numpy as np

from tools.layers import rules as R

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CLIP = os.path.join(ROOT, "reference", "teaser-waveform-audio.mp4")
OUT = os.path.join(ROOT, "out", "layers")
LAYERS = ["still", "rolling", "nets", "audio", "ring", "ghost", "trail"]
TITLES = {"still": "Still lines", "rolling": "Rolling line", "nets": "Drifting nets", "audio": "Audio lines",
          "ring": "Ding ring", "ghost": "Ghost", "trail": "Ghost's trail"}
TOP, BOTTOM = 210, 510            # rows that can hold nets
LINE_ROWS = 9                     # px: anything narrower than this from top to bottom can be the rolling line
STILL_ROWS, FLARE_ROWS = 7, 25    # px from top to bottom: the most that a still line and a flare on it can take up
CALM = np.r_[0:R.RING_FIRST, R.FIGURE_LAST + 1:R.N]            # drawings without the ring and the ghost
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


def light_of(rgb):
    """Exposure of a drawing, all three colours together. Green alone is at its limit in 8 % of the middle, all three in 0.1 %."""
    return exposure(rgb).mean(-1)


def blur(img, sigma):
    return cv2.GaussianBlur(img, (0, 0), sigma)


def still_picture(light, drawings):
    """The lines that are there in all these drawings, and the two flares on them. The haze around them counts as nets."""
    out = np.zeros((R.H, R.W), np.float32)
    rows = slice(TOP, BOTTOM)
    low = np.percentile(light[drawings][:, rows], 10, axis=0).astype(np.float32)
    without = lambda tall: cv2.morphologyEx(low, cv2.MORPH_OPEN, np.ones((tall, 1), np.uint8))
    lines, wide = low - without(STILL_ROWS), without(STILL_ROWS) - without(FLARE_ROWS)
    haze = np.median(wide[:, 300:950], axis=1, keepdims=True)          # as wide, but the same all along the line
    out[rows] = lines + np.maximum(blur(wide, 1.5) - 1.5 * haze, 0) * (haze > 0.02)
    return out


def still_strength(light, still, off=5):
    """How bright the still lines are in each drawing: what their brighter one adds to the light `off` px above and
    below it, in the columns where those two agree."""
    y, x = still[TOP:BOTTOM].argmax(0) + TOP, np.arange(R.W)
    adds = lambda e: e[y, x] - (e[y - off, x] + e[y + off, x]) / 2
    want, out = adds(still), []
    for e in light:
        clear = (np.abs(e[y - off, x] - e[y + off, x]) < 0.1) & (want > 0.15) & (e[y - off, x] < 0.6)
        out.append(np.median(adds(e)[clear] / want[clear]) if clear.sum() > 40 else np.nan)
    out = np.array(out)
    known = np.flatnonzero(np.isfinite(out))
    return np.clip(np.interp(np.arange(len(out)), known, out[known]), 0, None)


def slow_light(light, t):
    """What stays put in `light` [N, rows, W], once the nets' drift is undone, for most of 13 drawings."""
    stack = []
    for k in range(max(0, t - HALF_WINDOW), min(R.N, t + HALF_WINDOW + 1)):
        stack.append(np.roll(light[k], int(round(R.SHEET_SPEED * (t - k))), axis=1))
    stack = np.stack(stack)
    k = int(0.35 * len(stack))
    out = np.zeros((R.H, R.W), np.float32)
    out[TOP:BOTTOM] = np.minimum(np.partition(stack, k, axis=0)[k], light[t])
    return out


def follow_line(thin, guess, reach=5):
    """Smoothest bright path within `reach` px of the predicted line (dynamic programming)."""
    offsets = np.arange(-reach, reach + 1)
    rows = np.clip(np.round(guess)[None] + offsets[:, None], 0, R.H - 1).astype(int)
    trust = np.interp(np.arange(R.W), [150, 450], [0.02, 0.08])       # the string's vibration is at the left end only
    light = np.minimum(thin[rows, np.arange(R.W)[None]], 60) / 60 - trust * offsets[:, None] ** 2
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
    """Drop specks: the ghost's own texture has bright dots, a line is a long stroke."""
    _, ids, info, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    keep = info[:, cv2.CC_STAT_AREA] >= least
    keep[0] = False
    return keep[ids].astype(np.uint8)


def across(light, reach):
    """`light` [H, W], with the rows within `reach` px of the middle filled in from the light just above and below."""
    top, bottom = int(R.MID_Y) - reach, int(R.MID_Y) + reach
    w = np.linspace(0, 1, bottom - top + 1, dtype=np.float32)[:, None]
    fills = []
    for sigma in (1.5, 8):                              # softer further in: the detail there isn't known
        above, below = (cv2.GaussianBlur(light[a:a + 3].mean(0, keepdims=True), (0, 0), sigma) for a in (top - 2, bottom))
        fills.append((1 - w) * above + w * below)
    depth = np.minimum(1, 4 * np.minimum(w, 1 - w))
    out = light.copy()
    out[top:bottom + 1] = (1 - depth) * fills[0] + depth * fills[1]
    return out


def rolling_line(rest, thin, t, rms):
    """(exposure, how much of it is an estimate, path) of the rolling line in `rest`, the drawing without the still lines.

    It gets what it adds to the light above and below it. Where other light drowns it, it is as bright as nearby."""
    x, y = np.arange(R.W, dtype=np.float32), np.arange(R.H, dtype=np.float32)[:, None]
    path = blur(follow_line(thin, R.travelling_line(t, rms)).astype(np.float32)[None], 2)[0]
    on_line = np.exp(-(y - path[None]) ** 2 / (2 * 1.3 ** 2))
    seen = on_line * (rest - cv2.morphologyEx(rest, cv2.MORPH_OPEN, np.ones((LINE_ROWS, 1), np.uint8)))
    peak = seen.max(0)
    usual = np.array([np.median(peak[max(0, c - 60):c + 60]) for c in range(0, R.W, 20)])
    usual = np.interp(x, np.arange(0, R.W, 20), usual).astype(np.float32)
    rows = np.clip(np.round(path).astype(int), 5, R.H - 6)
    cols = np.arange(R.W)
    behind = np.minimum(rest[rows - 5, cols], rest[rows + 5, cols])          # what must stay there for the layers behind
    whole = np.maximum(seen, np.minimum(on_line * usual, np.maximum(rest - behind, 0)))
    return whole, whole - seen, path


def first_pass(t):
    """The still lines and the rolling line of drawing t, and what is left in the rows that can hold nets."""
    total = light_of(CLIP_RGB[t])
    still = np.minimum(STRENGTH[t] * STILL, total)
    f = -255 * np.expm1(-(total - still))
    thin = np.maximum(blur(f, 0.7) - blur(f, 2.5), 0)
    line, guessed, path = rolling_line(total - still, thin, t, RMS[t])
    return still[TOP:BOTTOM], line[TOP:BOTTOM], guessed[TOP:BOTTOM], (total - still - line)[TOP:BOTTOM], path


def split(t):
    """({layer: exposure}, {layer: how much of that is an estimate}) for drawing t.

    Layers lie on top of each other: what is behind a stroke is taken from beside it, or from
    drawings where nothing covers it, and the stroke gets only the light it adds."""
    x, y = np.arange(R.W, dtype=np.float32), np.arange(R.H, dtype=np.float32)[:, None]
    away = np.abs(y - R.MID_Y)
    img = LUMA[t]
    total = light_of(CLIP_RGB[t])
    f = img.astype(np.float32)
    thin = np.maximum(blur(f, 0.7) - blur(f, 2.5), 0)
    out, guessed = {k: np.zeros_like(f) for k in LAYERS}, {k: np.zeros_like(f) for k in LAYERS}
    rows = slice(TOP, BOTTOM)
    out["still"][rows], out["rolling"][rows], guessed["rolling"][rows] = STILLS[t], LINES[t], GUESSES[t]
    rest = np.maximum(total - out["still"] - out["rolling"], 0)

    slow = np.minimum(slow_light(REST, t), rest)
    zone, body_share = np.zeros_like(x), np.zeros_like(x)      # columns that hold the ghost and its trail
    if R.FIGURE[0, 0] <= t <= R.FIGURE_LAST:
        cx = R.figure_x(t)
        reach = 90 if t < R.WAKE_FIRST else 380
        zone = np.clip((x - cx + 95) / 15, 0, 1) * np.clip((cx + reach - x) / 40, 0, 1)
        body_share = np.clip((cx + 90 - x) / 40, 0, 1) if t >= R.WAKE_FIRST else np.ones_like(x)
        slow = slow * (1 - zone * np.clip((away - 40) / 20, 0, 1))   # it lights up often enough to pass for slow light
    out["nets"] = slow
    fast = rest - slow

    if R.RING_FIRST <= t <= R.RING_LAST:
        width = 34 if t < 175 else 22
        strip = np.clip((width - np.abs(np.abs(x - R.MID_X) - R.ring_radius(t))) / 4, 0, 1)
        adds = fast - cv2.morphologyEx(fast, cv2.MORPH_OPEN, np.ones((1, 25), np.uint8))      # a line crossing the spikes stays behind
        spikes = strip[None] * cv2.dilate(vertical_strokes(img), np.ones((9, 5))) * adds
        out["ring"] = np.minimum(across(spikes, 12), fast)
        guessed["ring"] = out["ring"] * (away <= 12)
        fast = fast - out["ring"]

    if zone.any():
        lines = blur(cv2.dilate(long_strokes((thin > 12) & (f > 70)), np.ones((9, 9), np.uint8)).astype(np.float32), 1.5)
        beside = blur(cv2.morphologyEx(fast, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))), 1.5)
        body = zone * ((1 - lines) * fast + lines * np.minimum(beside, fast))
        body = np.minimum(across(body, 20), fast)
        unsure = body * np.maximum(lines, away <= 20)
        for name, share in (("ghost", body_share), ("trail", 1 - body_share)):
            out[name], guessed[name] = body * share, unsure * share
        fast = fast - body
    out["audio"] = fast
    return out, guessed


def one(t):
    parts, guessed = split(t)
    e = exposure(CLIP_RGB[t])
    total = e.mean(-1)
    light = {k: float(parts[k].sum()) for k in LAYERS}
    guess = {k: float(guessed[k].sum()) for k in LAYERS}
    frames = np.stack([np.round(255 * -np.expm1(-e * (parts[k] / np.maximum(total, 1e-6))[..., None])).astype(np.uint8) for k in LAYERS])
    return t, frames, light, guess


def main():
    global LUMA, CLIP_RGB, RMS, STILL, STRENGTH, STILLS, LINES, GUESSES, REST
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
    light, guess = {}, {}
    cv2.setNumThreads(1)
    middle = np.zeros((R.N, R.H, R.W), np.float32)
    with ThreadPoolExecutor(a.jobs) as pool:
        for t, e in enumerate(pool.map(lambda t: light_of(CLIP_RGB[t, TOP:BOTTOM]), range(R.N))):
            middle[t, TOP:BOTTOM] = e
    STILL = still_picture(middle, CALM)
    STRENGTH = still_strength(middle, STILL)
    del middle
    np.savez_compressed(os.path.join(OUT, "still.npz"), picture=STILL, strength=STRENGTH)
    with ProcessPoolExecutor(a.jobs) as pool:          # forked, so the clip is shared
        STILLS, LINES, GUESSES, REST, paths = (np.stack(v) for v in zip(*pool.map(first_pass, range(R.N), chunksize=8)))
    with ProcessPoolExecutor(a.jobs) as pool:          # forked, so the clip is shared
        for t, frames, amount, unsure in pool.map(one, todo):
            for k, f in zip(LAYERS, frames):
                store[k][t] = f
            light[t], guess[t] = amount, unsure
    np.save(os.path.join(OUT, "line_path.npy"), paths)
    total = sum(sum(v.values()) for v in light.values())
    stats = {"share_of_light": {k: sum(v[k] for v in light.values()) / total for k in LAYERS},
             "estimated": {k: sum(v[k] for v in guess.values()) / max(sum(v[k] for v in light.values()), 1e-9) for k in LAYERS},
             "per_drawing": light}
    with open(os.path.join(OUT, "stats.json"), "w") as f:
        json.dump(stats, f)
    print({k: round(v, 3) for k, v in stats["share_of_light"].items()})
    print("of which estimated:", {k: round(v, 3) for k, v in stats["estimated"].items()})
    if a.video:
        write_video(a.video, todo, store)


def panel(img, title, size=(960, 540)):
    img = cv2.resize(img, size, interpolation=cv2.INTER_AREA)
    cv2.putText(img, title, (24, 48), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (225, 235, 220), 2, cv2.LINE_AA)
    return img


def write_video(path, todo, store):
    """Eight panels, 2 across: the clip and its seven layers."""
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x2160", "-r", "30000/1001",
                          "-i", "-", "-i", CLIP, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
                          "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", path], stdin=subprocess.PIPE)
    for t in todo:
        cells = [panel(CLIP_RGB[t], "Original")] + [panel(store[k][t], TITLES[k]) for k in LAYERS]
        p.stdin.write(np.vstack([np.hstack(cells[i:i + 2]) for i in range(0, 8, 2)]).tobytes())
    p.stdin.close()
    if p.wait():
        raise SystemExit("ffmpeg failed")


if __name__ == "__main__":
    main()
