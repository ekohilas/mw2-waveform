# Colour, white and wisps

`tools/trace/smooth.py` gets the lines right: where they are, how wide and how
bright. `tools/trace/finish.py` runs after it, leaves those lines where they are,
and adds what still made the player look different from the clip. At the end,
`tools/trace/recolour.py` fits the colours again on a finer grid.

## What was different

* **One green for everything.** The look has one colour ramp, from dark green to
  pale green. In the clip the thin lines are mint or grey, the base line is yellow,
  some faint lines are brown, and the smudges are a purer green.
* **Pale green instead of white.** The brightest spots need more blue than the ramp has.
* **Missing wisps.** The fit charges for light, so the faintest lines disappeared
  or became haze. A few thin lines also had gaps.

## What is added per drawing

* **A tint** for red and blue, as a grid with a cell every 2 px (4 px in finish.py). The lines' light is
  multiplied by it before the tonemap. It only colours light that is already there, so it
  can be coarse without blurring a line: video stores colour at half resolution
  for the same reason. It holds log2 of the gain in steps of a quarter, up to 1.25.
* **Haze in three colours**, on the same 24 px controls as before.
* **Wisps**: more spline lines, with a control point every 20 px. They are traced in
  what is left over, steep gaps first and gentle curves second. Parts that would change
  the picture by less than 6 of 255 levels are cut away, so that phones don't draw them
  and nobody downloads them.

The fit compares with the 1280×720 clip after softening the drawing like the clip,
as `smooth.py` does. Zig-zags can't come back: the old lines don't move, and
a wisp has only one control point per 20 px.

`recolour.py` keeps the lines and the wisps, and fits the haze again and the tint on 2 px cells.
It also makes lines brighter or dimmer, on 12 px cells: a tint can't take green away, so the
cloud's pale side at 7.7 s stayed green without that. On 4 px cells, neighbouring lines of different colours shared a cell: brown
ran into the sides of white lines, and bundles changed colour in patches. It compares hue as well
as light, on 2×2 clip px, because the clip has one colour for each of those. A price on every jump
between cells (`SMOOTH`) keeps the clip's compression out: at 0.3 the numbers were better, but
4K showed it as pink and orange specks.

## Brown that isn't in the original

The clip is a compressed video. Where it was compressed hard, thin dim lines lost part of
their green in blocks of 8 px, and look brown, pink or grey. A clip with the same shapes in
nothing but green comes out of an H.264 encoder with the same patches, for example on the arches at
6.7 s. Until 2026-12-29 the fit copied them.

`tools/trace/falsebrown.py` writes a copy of the clip without them, and `recolour.py --clip` takes
the colours from that. It compresses the all-green clip at eight positions of the block grid. A
place in the real clip that is no browner than the green became there gets the usual green of its
brightness; a browner one, such as the wide faint sheets at 5 s and 8.7 s, keeps its colour. So
do places that the clip compressed little, and everything bright. Brightness never changes.

It can't know the original colour, only that green would look the same after compression. A line
that really was a little brown, less than compression would add, also turns green. The encoder is
x264, not the one that made the clip.

All drawings in the player, 1280×720. The colour changes in 10 % of the lit part:

| | before | with `falsebrown.py` | clip |
|---|---|---|---|
| red as a share of green, where compression explains the brown | 0.61 | 0.52 | 0.65 |
| the same, in brown that stays | 0.69 | 0.68 | 0.80 |
| difference from the clip, share of its light | 12.0 % | 12.4 % | 0 |
| difference from the clip without false brown | 12.1 % | 11.8 % | 1.5 % |
| likeness test (960×540) | 0.9828 | 0.9837 | 1 |
| download | 5.07 MB | 4.95 MB | |

## In the player

Compose reads the tint from a 480×270 texture that the sampler enlarges, one
read per pixel. The haze passes work on three channels instead of one. There are no new
passes. The bare-strands stage of the story page fades the tint in with the light.

## Results

These are for `finish.py`; `recolour.py` comes below. "Before" is `smooth.py` alone, at 1280×720 with the clip's softness, every third drawing:

| | before | now | clip |
|---|---|---|---|
| difference from the clip, share of its light | 18.2 % | 15.9 % | 0 |
| colour error of the lit parts (red and blue relative to green) | 0.080 | 0.063 | 0 |
| white pixels per drawing (all channels over 235) | 213 | 341 | 398 |

And what `recolour.py` adds, all drawings (measured with a slightly different script, so
compare only within this table):

| | finish.py | with recolour.py | clip |
|---|---|---|---|
| difference from the clip, share of its light | 15.3 % | 14.1 % | 0 |
| colour error of the lit parts | 0.091 | 0.073 | 0 |
| white pixels per drawing | 359 | 411 | 426 |
| structure of the brightness (SSIM of the lit parts) | 0.9197 | 0.9221 | 1 |
| change from one drawing to the next | 2.58 | 2.59 | 2.72 |
| download | 3.7 MB | 4.6 MB | |

* **Likeness test** (960×540, all drawings): 0.9777 on average, 0.9710 before `recolour.py`. The accepted score
  was 0.9624; that gain includes the sharper lines.
* **Motion**, 16 drawings in a row: from one to the next the picture changes by 3.35
  levels on average, 3.49 in the clip, and the two changes correlate at 0.967 (before:
  0.960). In the faint parts, 0.79 (before: 0.76). So the wisps don't add flicker.
* **Per drawing:** 33 lines and 67 wisps on average.
* **Download:** this took it from 4.3 to 6.1 MB, mostly for the wisps. A better pack brought it
  to 3.7 MB (`docs/web-webgl2.md`).

## What it still gets wrong

* The hatched nets of parallel lines were only hinted at. `detail.py` now draws them (`docs/fine-lines.md`).
* Where a mint and a yellow line cross, both take the same colour for about 2 px.
* Every drawing is still fitted on its own.

## Reproduce

```
.venv/bin/python -m tools.trace.smooth --all --jobs 4 --out /tmp/lines            # about 4 h on 4 CPU cores
.venv/bin/python -m tools.trace.finish --all --jobs 4 --traces /tmp/lines --out /tmp/finished   # about 1 h 40 min
.venv/bin/python -m tools.trace.detail --all --jobs 4 --traces /tmp/finished --out /tmp/detailed   # about 1 h, see fine-lines.md
.venv/bin/python -m tools.trace.relight --all --jobs 4 --traces /tmp/detailed --out /tmp/relit      # about 1 h, see fine-lines.md
.venv/bin/python -m tools.trace.recolour --all --jobs 4 --traces /tmp/relit --out /tmp/coloured   # about 25 min
.venv/bin/python -m tools.trace.falsebrown --out /tmp/clip-green.mkv                              # about 1 min
.venv/bin/python -m tools.trace.recolour --all --jobs 4 --keep-lines --clip /tmp/clip-green.mkv --traces /tmp/coloured --out /tmp/green   # about 10 min
# then noise.py, tidy.py, knots.py, evencolour.py and recolour.py: see copied-damage.md, which writes out/traces
python3 tools/web/pack_traces.py
npm run still && npm run test:look:update && npm run test:speed:update
```
