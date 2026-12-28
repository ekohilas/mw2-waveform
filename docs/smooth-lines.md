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

The clip is 1280×720 and both fits only got it shrunk to 960×540, so the detail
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

These are the first smooth lines, fitted at 960×540 like the old traces. They were then
made sharper (below), with a fit that sees the whole 1280×720 clip.

SSIM at 1280×720 still prefers the old traces, because most of what it sees is
also visible at 960×540, where they copy more: faint wisps, comb textures and
compression blocks included.

## Sharper lines

The first smooth lines looked blurry in 4K, for two reasons. The fit saw the clip
shrunk to 960×540, and it treated the softness of a low-resolution video as part of the
lines: in 4K they were as soft as an enlarged copy. Now

* **the fit sees the whole clip**, 1280×720;
* **the clip's softness is modelled apart.** The drawing is blurred (Gaussian, 0.5 clip
  px) and averaged into the clip's pixels before it is compared. The traces are drawn
  without that, so in 4K a line is as thin as it would be if the clip had been made in 4K.
  0.5 px is an assumption. It fits the thinnest lines in the clip, whose measured
  σ is about 0.55–0.6 px;
* **thin lines are thinner**: σ 0.42 trace px, was 0.85. The wider strokes are 1.3 and 4.2
  px, were 2.1 and 7;
* **light has a contrast curve**, `1 − exp(−E^1.24)`, which gives strokes harder edges;
* **gaps are filled**: where the clip is clearly lit and the drawing is dark, the missing
  piece is traced once more.

| | overfit traces | first smooth lines | now |
|---|---|---|---|
| sharp up-down reversals per 100 px of line | 11.5 | 1.0 | 0.8 |
| finest detail explained (R², 34 drawings) | −0.11 | 0.12 | 0.26 |
| strength of that detail (clip = 1) | 0.93 | 0.26 | 0.50 |
| SSIM at 1280×720 | 0.952 | 0.873 | 0.904 |

The finest detail is what a 1280×720 picture has and a 960×540 one can't hold. The current
fit has seen it, so for the last column it measures sharpness, not overfitting. Each number
is `heldout.py`'s, softened like the clip for the current traces only.

**Overfitting was tested again** by hiding strips of the clip, 6 px wide in every 48, from
the fit (`--hide`). On four drawings (21, 131, 251, 381) the lines carried on correctly
through the strips: they explain 89 % of the brightness there, and 98 % in strips the
fit did see. This was measured before gaps were filled.

## The model

Drawn by the same renderers (`src/traces.py`, `web/webgl2/`), but fitted with

* **strands as cubic B-splines**, one control point per 6 px of line, holding
  position, brightness and width. x and y are both splines of the length, with
  x increasing, so near-vertical spikes stay smooth. A thick part is one wide
  stroke;
* **few strands**: about 33 per drawing instead of 102. They are found in five
  rounds, brightest first, each on what the earlier ones leave unexplained;
* **a coarse haze**, one control per 24 px instead of 8;
* **one look for the whole clip**: the line widths are set by hand, the rest is the median
  of separate fits on 6 drawings, which agreed closely except on the haze's tint.

The loss is SSIM, plus the colour difference per pixel and in 12 clip px cells, plus
small prices for light and for bends. Every drawing is fitted on its own, with
no warm start from the one before.

For the first version, control points every 5, 8 and 12 px were tried on three drawings;
unseen detail came out within 0.007 of each other. 6 px was chosen as a compromise.

## Results over the clip

All 270 drawings, 1080p render without a codec, `tools/score.py`'s metrics at 960×540:

| | fine SSIM | ssim_blur | color | energy | score |
|---|---|---|---|---|---|
| overfit traces | 0.984 | 0.999 | 0.966 | 0.997 | 0.986 |
| first smooth lines | 0.920 | 0.994 | 0.949 | 0.987 | 0.963 |
| now | 0.937 | 0.996 | 0.953 | 0.986 | 0.968 |

* **Motion**: fitted separately, the drawings could have flickered. They don't
  noticeably: from one drawing to the next the picture changes by 2.76 levels on
  average, against 2.72 in the clip, and the two changes correlate at 0.97
  (17 pairs of neighbours).
* **Missing pieces**: parts clearly lit in the clip and dark here cover 5,000 clip px over
  all 270 drawings, against 23,000 in the first smooth lines. Thin or faint lines have 338 breaks, against 437, but 83 drawings
  have more than before.
* **Player**: 30 % more points than the first smooth lines, but faster frames, because the thinner
  kernels need fewer reads. The pack is 6.9 MB (was 5.3), 4.3 MB gzipped (was 3.3).
* **Weakest drawings**: 459, 437 and 461 (fine SSIM 0.90–0.91), where the green smudge
  and the ghost sheets are.

## What it still gets wrong

* The faintest wisps and comb textures are missing or blurred into haze.
* The hottest spots are whiter than before, but still greener than in the clip.
* All lines share one colour ramp; in the clip, thin lines are paler and greyer.
* Edges of thick strokes are softer than in the clip.
* It is still one fit per drawing. Nothing links a line to itself in the next
  drawing, so this doesn't explain how the waveform moves.

## Reproduce

```
.venv/bin/python -m tools.trace.smooth --all --jobs 4        # about 4 h on 4 CPU cores
.venv/bin/python -m tools.trace.heldout                      # about 1 min
python3 tools/web/pack_traces.py                             # -> web/data/traces.bin
npm run still && npm run test:look:update && npm run test:speed:update
```
