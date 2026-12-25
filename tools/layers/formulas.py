"""The base line and the ding's ring as formulas, for the player (docs/layers.md).

`spec()` goes into the pack's json, and web/webgl2/formulas.js draws the two from
it. `cut()` takes the traced strokes that they replace out of a drawing. The curve
functions here are only used to find those strokes. Lengths in the spec are px of
the 1280x720 clip; traces and `cut()` use the 960x540 frame.
"""
from __future__ import annotations

import json
import os

import numpy as np

from tools.layers import rules as R

LINE_END = 130            # trace px: right of here other strokes cover the line, and the traces stay
LINE_LOOK = (0.2, 0.3)    # brightness and width of the stroke
RING_LOOK = (0.1, 0.4)
RING_DRAWINGS = (175, 203)
SCRAP = 25                # trace px: shorter leftovers of a ring's strokes are dropped
# The ring's outline: px outwards from its radius, and height as a share of the upper spike's (up) or the lower one's (down)
RING_SHAPE = [(-16.5, 0), (-14.1, .1), (-13, .2), (-12, .3), (-11.2, .4), (-10.4, .5), (-9.5, .6), (-8.5, .7), (-7.4, .8), (-6.9, .93), (-6.3, 1),
              (-5.8, .93), (-5.2, .8), (-4.3, .7), (-3.2, .6), (-2.4, .5), (-1.8, .4), (-1.2, .3), (-.8, .2), (-.3, .1), (.2, -.2), (1, -.35),
              (1.7, -.5), (2.5, -.6), (3.9, -.7), (4.6, -.85), (5.2, -.97), (6, -1), (6.9, -.93), (8, -.8), (9.4, -.7), (10.4, -.6), (11.3, -.5), (12, -.4),
              (12.8, -.3), (13.5, -.2), (14.3, -.1), (16.5, 0)]
SCALE = 0.75              # clip px -> trace px, about the pixel corners


def spec():
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "line.json")) as f:
        line = json.load(f)
    return {"scale": SCALE, "line": {**line, "end": LINE_END, "look": LINE_LOOK},
            "ring": {"x": R.MID_X, "y": R.MID_Y, "step": R.RING_STEP, "birth": R.RING_BIRTH, "drawings": RING_DRAWINGS, "look": RING_LOOK,
                     "up": R.RING_UP, "down": R.RING_DOWN, "shape": RING_SHAPE}}


def to_trace(v):
    return (v + 0.5) * SCALE - 0.5


def line_y(s, t, x):
    """y of the base line at trace px x."""
    x = (x + 0.5) / SCALE - 0.5
    g = lambda q: np.interp(q, s["g_first"] + s["g_step"] * np.arange(len(s["g"])), s["g"])
    fade = np.clip((s["fade"][1] - x) / (s["fade"][1] - s["fade"][0]), 0, 1)
    y = s["y"] + s["amp"] * s["loudness"][t] * np.sin(2 * np.pi * (x / s["wavelength"] - s["cycles"] * t) + s["phase"])
    return to_trace(y + fade * (g(t + x / s["speed"]) - g(t - x / s["speed"])))


def ring_outline(s, t, side):
    """Points of the ring's left (side -1) or right (1) spikes, in trace px."""
    q, h = np.array(s["shape"], float).T
    high = np.where(h < 0, R.ring_height(t, s["down"]), R.ring_height(t, s["up"]))
    return to_trace(s["x"] + side * (R.ring_radius(t) + q)), to_trace(s["y"] - h * high)


def runs(keep):
    """(start, end) of the stretches of True."""
    edges = np.flatnonzero(np.diff(np.r_[False, keep, False]))
    return zip(edges[::2], edges[1::2])


def cut(t, strands, s):
    """What is left of the strands [n, 4] (x, y, b, u) of drawing t without the strokes that
    the formulas draw: (strand, first vertex, end) of every piece."""
    line, ring, out = s["line"], s["ring"], []
    rings = []
    if ring["drawings"][0] <= t <= ring["drawings"][1]:
        for side in (-1, 1):
            x, y = ring_outline(ring, t, side)
            k = np.linspace(0, len(x) - 1, 200)
            rings.append((np.interp(k, np.arange(len(x)), x), np.interp(k, np.arange(len(y)), y)))
    for i, v in enumerate(strands):
        x, y, b = v[:, 0], v[:, 1], v[:, 2]
        near = (np.abs(y - line_y(line, t, x)) < 1.8) & (x < line["end"]) & (b > 0.05)
        gone = np.convolve(near, np.ones(9), "full")[4:-4] >= 7 if len(v) >= 9 else near & near.all()
        for rx, ry in rings:
            away = np.hypot(x[:, None] - rx, (y[:, None] - ry) / 4).min(1)      # the spikes are steep: a miss in y counts less
            gone = gone | ((away < 1.6) & (np.abs(y - to_trace(ring["y"])) > 11))
        if not gone.any():
            out.append((i, 0, len(v)))
            continue
        for a, e in runs(~gone):
            a, e = max(0, a - 1), min(len(v), e + 1)           # meet the stroke that takes over
            scrap = np.ptp(x[a:e]) + np.ptp(y[a:e]) < SCRAP and any((np.abs(x[a:e] - rx.mean()) < 17).all() for rx, _ in rings)
            if e - a > 2 and not scrap:
                out.append((i, a, e))
    return out
