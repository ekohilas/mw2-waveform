"""The rules measured for the waveform's separate layers (docs/layers.md).

Lengths are px of the 1280x720 clip, `t` is the drawing number (0..269,
29.97 per second), y grows downwards.
"""
from __future__ import annotations

import numpy as np

W, H, N = 1280, 720, 270
FPS = 30000 / 1001
SAMPLES_PER_DRAWING = 1601.6      # 48 kHz
MID_Y = 360.0
MID_X = 640.0

# Travelling line: a sine wave moving right, two cycles a second.
LINE_Y, LINE_WAVELENGTH, LINE_CYCLES, LINE_PHASE = 359.64, 80.43, 0.0668, 5.969
LINE_AMP, LINE_AMP_PER_RMS = 0.26, 170.0

# Ring: spreads evenly from the middle, but every fifth step is missing.
RING_FIRST, RING_LAST = 169, 205
RING_STEP, RING_BIRTH = 13.675, 210.43
RING_UP, RING_DOWN = (0.452, 213.2), (0.384, 215.2)    # height of a spike = (a (b - t))^2

# Sheets: drift to the right.
SHEET_SPEED = 0.7

# Figure: x of its middle, read off the clip. It walks left, speeding up.
FIGURE = np.array([(178, 819), (185, 784), (190, 740), (195, 691), (200, 641), (206, 583),
                   (210, 520), (214, 485), (218, 415), (222, 350), (226, 250), (231, 145), (236, 75)], float)
WAKE_FIRST = 196
FIGURE_LAST = 236


def loudness(samples, width=9600, lag=-2400):
    """RMS of the mono soundtrack around each drawing; the defaults fit the travelling line best."""
    pad = 48000
    e = np.cumsum(np.r_[0, np.pad(np.asarray(samples, float), pad) ** 2])
    a = (pad + np.arange(N) * SAMPLES_PER_DRAWING + lag).astype(int)
    return np.sqrt((e[a + width // 2] - e[a - width // 2]) / width)


def travelling_line(t, rms, x=None):
    """y of the travelling line in drawing t, when the soundtrack's loudness there is rms."""
    x = np.arange(W) if x is None else x
    return LINE_Y + (LINE_AMP + LINE_AMP_PER_RMS * rms) * np.sin(
        2 * np.pi * (x / LINE_WAVELENGTH - LINE_CYCLES * t) + LINE_PHASE)


def ring_steps(t):
    """Steps the ring has taken since it left the middle: five for every four drawings."""
    return t + np.floor((t + 1) / 4) - RING_BIRTH


def ring_radius(t):
    return RING_STEP * ring_steps(t)


def ring_height(t, spike=RING_UP):
    """Height of the ring's upper (or lower) spike, from drawing 175 on; earlier ones leave the frame."""
    return (spike[0] * (spike[1] - t)) ** 2


def figure_x(t):
    return np.interp(t, FIGURE[:, 0], FIGURE[:, 1])
