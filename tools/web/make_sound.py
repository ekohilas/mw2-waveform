"""Make what the story page needs to know about the soundtrack.

    python tools/web/make_sound.py [AUDIO_LAYER.mkv]

web/sound.mp3   the clip's nine seconds of sound (reference/teaser-waveform-audio.mp4)
web/sound.json  per drawing, 270 of each:
  rms      loudness of the 200 ms of sound around it (docs/layers.md on PR 15)
  height   how far the lines reach from the middle, px of the 960x540 picture, averaged over
           the busy columns. From the audio lines' layer when it is given, else from the whole clip.
and
  peaks    loudest sample in each of 540 equal parts, 1 is the loudest of all
  loudest  where the loudest sample is, 0..1: the page lines the decoded sound up with it
  hump     share of the full height that the lines reach in each of 61 columns, 16 px apart
  fit      [a, b]: height = a + b rms, fitted on the drawings without the ghost
"""
import json
import subprocess
import sys

import numpy as np

CLIP, N, STEP, RATE = 'reference/teaser-waveform-audio.mp4', 270, 1601.6, 48000
CALM = np.r_[0:176, 238:270]                      # without the ghost


def run(*args):
    return subprocess.run(['ffmpeg', '-v', 'error', *args], capture_output=True, check=True).stdout


def drawings(path):
    grey = np.frombuffer(run('-i', path, '-an', '-vf', 'scale=960:540:flags=area,format=gray', '-f', 'rawvideo', '-'), np.uint8).reshape(-1, 540, 960)
    return grey[::len(grey) // N][:N]


def main():
    sound = np.frombuffer(run('-i', CLIP, '-map', '0:a', '-f', 'f32le', '-'), np.float32).reshape(-1, 2)
    mono = sound.mean(1).astype(float)
    energy = np.cumsum(np.r_[0, np.pad(mono, RATE) ** 2])
    at = (RATE + np.arange(N) * STEP - 2400).astype(int)
    rms = np.sqrt((energy[at + 4800] - energy[at - 4800]) / 9600)

    away = abs(np.arange(540) - 269.5)[:, None]
    reach = np.array([np.where(f > 60, away, 0).max(0) for f in drawings(sys.argv[1] if len(sys.argv) > 1 else CLIP)])
    height = reach[:, 188:788].mean(1)
    b, a = np.polyfit(rms[CALM], height[CALM], 1)
    columns = np.convolve(np.pad(reach[CALM].mean(0), 60, 'edge'), np.hanning(121) / np.hanning(121).sum(), 'valid')
    hump = np.interp(np.arange(61) * 16, np.arange(960), columns)
    print(f'height against loudness: r {np.corrcoef(height[CALM], rms[CALM])[0, 1]:.2f} without the ghost, {np.corrcoef(height, rms)[0, 1]:.2f} in all')

    parts = np.abs(mono[:len(mono) // 540 * 540]).reshape(540, -1).max(1)
    out = dict(rms=rms.round(5).tolist(), height=height.round(1).tolist(), peaks=(parts / parts.max()).round(3).tolist(),
               loudest=round(int(np.abs(mono).argmax()) / len(mono), 6), hump=(hump / hump.max()).round(3).tolist(), fit=[round(a, 2), round(b, 1)])
    json.dump(out, open('web/sound.json', 'w'), separators=(',', ':'))
    # Louder, because the teaser's nine seconds are quiet: their peak is at 0.19.
    run('-y', '-i', CLIP, '-map', '0:a', '-af', 'volume=13dB', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k', 'web/sound.mp3')


main()
