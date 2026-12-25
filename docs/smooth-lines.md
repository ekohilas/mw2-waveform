# Smooth lines: fixing the overfit

`out/traces/` used to come from `tools/trace/fit.py` (`docs/inverse.md`), which
matched the reference almost perfectly at 960×540 and drew the wrong thing in
4K. It now comes from `tools/trace/smooth.py`, which is allowed far less.

## What was wrong

`fit.py` gives a strand a free point in every pixel column. With the haze that
is about 70,700 numbers per drawing, 19 million for the clip. A thick part of a
line can then be copied by zig-zagging a thin line up and down inside it, one
column at a time. Averaged down to 960×540 that looks right. In 4K the zig-zags
show. Other signs of the same thing: every drawing had its own line profile and
colours, the two glow widths sat at their lower limit (0.3 px, narrower than the core)
and the black offset near its upper limit (0.05) in most drawings, and the wide glow grew from 21 px to
over 170 px during the clip.

The scorer can't see this, because it compares at 960×540, the size that was
fitted.

## The test: detail the fit never saw

The clip is 1280×720 and the fit only gets it shrunk to 960×540, so the detail
between those sizes is a ready-made test set. `tools/trace/heldout.py` draws the
traces in 4K, averages them down to 1280×720, and compares only that detail.

34 drawings (every 8th), uncompressed renders:

| | old traces | smooth lines |
|---|---|---|
| numbers per drawing | 70,700 | 10,400 |
| unseen detail explained (R², 0 = drawing none) | **−0.11** | **0.12** |
| strength of that detail (clip = 1) | 0.93 | 0.26 |
| SSIM at 1280×720 | 0.952 | 0.873 |

The old traces drew nearly as much fine detail as the clip has, but it was
mostly wrong: leaving it out would have scored better. The smooth lines did
better on all 34 drawings. They are cautious: they draw about a quarter of it.

SSIM at 1280×720 still prefers the old traces, because most of what it sees is
also visible at 960×540, where they copy more: faint wisps, comb textures and
compression blocks included.

## The model

Drawn by the same renderers (`src/traces.py`, `web/webgl2/`), but fitted with

* **strands as cubic B-splines**, one control point per 6 px of line, holding
  position, brightness and width. x and y are both splines of the length, with
  x increasing, so near-vertical spikes stay smooth. A thick part is one wide
  stroke;
* **few strands**: about 24 per drawing instead of 102. They are found in four
  rounds, brightest first, each on what the earlier ones leave unexplained;
* **a coarse haze**, one control per 24 px instead of 8;
* **one look for the whole clip**. Fitted separately on 8 drawings, the looks
  agreed closely, so the median is used and frozen. A very faint third glow
  was folded into the second one after the fit, because it cost the player an
  extra blur (fine SSIM −0.0005).

The loss is SSIM, plus the colour difference per pixel and in 8 px cells, plus
small prices for light and for bends. Every drawing is fitted on its own, with
no warm start from the one before.

Control points every 5, 8 and 12 px were tried on three drawings; unseen detail
came out within 0.007 of each other (R² 0.109, 0.107, 0.102). 6 px was chosen as a compromise.
Tracing fainter lines (R² 0.121, SSIM up 0.04) mattered more.

## Results over the clip

All 270 drawings, 1080p render without a codec, `tools/score.py`'s metrics:

| | fine SSIM | ssim_blur | color | energy | score |
|---|---|---|---|---|---|
| old traces | 0.984 | 0.999 | 0.966 | 0.997 | 0.986 |
| smooth lines | 0.920 | 0.994 | 0.949 | 0.987 | 0.963 |

* **Motion**: fitted separately, the drawings could have flickered. They don't
  noticeably: from one drawing to the next the picture changes by 2.63 levels on
  average, against 2.72 in the clip, and the two changes correlate at 0.96
  (17 pairs of neighbours).
* **Player**: about 90 % fewer points, half the pack (16.9 MB, was 34.2 MB).
* **Weakest drawings**: 459, 461 and 437 (fine SSIM 0.87), where the green smudge
  and the ghost sheets are.

## What it still gets wrong

* The faintest wisps and comb textures are missing or blurred into haze.
* The hottest spots are pale green, not white.
* Lines are a little softer than in the clip.
* It is still one fit per drawing. Nothing links a line to itself in the next
  drawing, so this doesn't explain how the waveform moves.

## Reproduce

```
.venv/bin/python -m tools.trace.smooth --all --jobs 4        # about 1 h 45 min on 4 CPU cores
.venv/bin/python -m tools.trace.heldout                      # needs the 1280x720 clip, see --clip
python3 tools/web/pack_traces.py                             # -> web/data/traces.bin
npm run test:look:update && npm run test:speed:update
```
