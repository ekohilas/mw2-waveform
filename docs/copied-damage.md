# Copied compression damage: whiskers, piles and specks

The clip is a compressed video at 1280×720. Drawings that come closer to it also come closer
to its damage, and in 4K that shows. `docs/smooth-lines.md` fixed that once. Later steps brought
some of it back, because each was judged by how close it came to the clip.

## What was copied

* **Whiskers.** `detail.py` adds a thin line wherever the drawing is darker than the clip along
  some path. Next to a bright stroke that is often the stroke's own edge, or a streak from the
  compression. Only about half of the length of the fine lines follows a line that stands out in the clip.
* **Piles.** A line can be about 12 clip px wide, with soft edges. Where the clip has a thicker or
  flatter stroke, `smooth.py` piled up lines that zig-zag through it. The ragged band at 3.58 s
  is one. This is a limit of the model more than of the fit, but it looks the same.
* **Specks of colour.** Video keeps one colour for every 2×2 px, and compression rounds it in
  blocks. The tint followed that, so thin arches changed colour along their length.

## What is done about it

1. `noise.py` measures how much compression can change each place. It compresses the drawings
   with x264 at eight positions of the block grid, as `falsebrown.py` does, and saves how far
   the result is from the original: brightness, and colour at several sizes.
2. `tidy.py` runs after `relight.py`.
   * It keeps a piece of a fine line only where the clip is brighter than on both sides of the
     line, by more than a share of that noise. So nets and rays stay. Soft, wide strokes always stay (see below).
   * It measures the outline of thick strokes in the clip, smooths their middle line and their
     width, and draws each as a bundle of parallel lines. A stroke is only replaced if the pile
     was at least 3 levels from the clip, and if the bundle isn't much further from it or more dented.
   * It fits the brightness of everything again. Streaks where the clip is plain now cost something.
3. `falsebrown.py` takes the false brown out of the clip (`docs/colour-and-wisps.md`), and
   `evencolour.py` then evens out the colour differences that are no larger than the noise.
   `recolour.py --keep-lines` takes its colours from that clip.

## Results

All 270 drawings by the web player, 1280×720. "Before" is the site before this step and
before `falsebrown.py`:

| | before | now | clip |
|---|---|---|---|
| difference from the clip, share of its light | 12.0 % | 14.7 % | 0 |
| structure of the brightness (SSIM of the lit parts) | 0.939 | 0.934 | 1 |
| likeness test (960×540) | 0.9828 | 0.9803 | 1 |
| streaks next to bright lines, where the clip is plain (levels) | 4.22 | 4.17 | 3.85 |
| length of fine lines per drawing, px of 960 | 9,960 | 5,320 | |
| strands per drawing | 416 | 320 | |
| change from one drawing to the next, in the lit parts (levels) | 45.9 | 45.5 | 47.1 |
| points at 4K, average drawing | 140,000 | 114,000 | |
| download | 5.07 MB | 4.19 MB | |

The fit replaced 336 of the 1,119 thick strokes that it measured, in 169 drawings.

The first three rows are worse on purpose: the clip's damage counts as part of the clip there.
Most of the added difference is in red and blue.

## After that: broad colours back

`evencolour.py` was as strict with colours averaged over 16 clip px as with single specks, and
took out real, broad colours: three quarters of the drop in likeness came from there. How strict it should be
was tested on drawings whose true colours are known: render them, compress them like the
clip with a block grid that `noise.py` didn't use, even them out, and compare with the render. Error in
levels of Cb and Cr, for two sets of drawings, 34 of each:

| strictness for specks, 4 to 8 px, 8 to 16 px | main's drawings | drawings before `tidy.py` | specks left in the clip's copy |
|---|---|---|---|
| nothing evened out | 5.70 | 5.92 | 5.70 |
| 3, 3, 3 (before) | 4.18 | 5.23 | 1.49 |
| **3, 1, 1** (now) | 4.16 | 5.07 | 1.59 |
| 3, 0, 0 | 4.31 | 5.04 | 1.77 |

The likeness test rose from 0.9803 to 0.9813, only through colour. The lines didn't move. The table above is from before this.

## After that: glows and nets back

`tidy.py`'s test for whiskers also threw away

* **soft glows.** Some of the "fine lines" are wide, soft strokes that lie side by side and make up a glow, as
  at 6.8 s. None of them stands out from its neighbours, so all were cut. They can't show as whiskers, so
  strokes wider than `SOFT` now stay. This is most of the gain.
* **real net lines**, where the next line lies where the test looked for the dark side. It now takes the darkest of
  four distances. A line must stand out clearly somewhere, and goes on for as long as it stands out a little.

The second rule was tested on lines that are known: 12 drawings were compressed like the clip, `detail.py`'s search
was run on the result, and each line it found was compared with the drawing. The old test kept 77 % of the
length of the real lines and 11 % of the false ones, the new one 83 % and 15 %. For each px of false line
that comes back, about 4 px of real ones do. The test counts only lines that had passed the old test, so it says little about the faintest.

`recolour.py` also dimmed faint glows for the sake of their hue. The weight of the brightness (`FORM`) is 3 now, was 1.

Results. Measured on every third drawing, except the likeness test and the download:

| | before `tidy.py` | first `tidy.py`, broad colours back | now | clip |
|---|---|---|---|---|
| likeness test | 0.9837 | 0.9813 | 0.9821 | 1 |
| structure of the brightness (its SSIM part) | 0.973 | 0.968 | 0.972 | 1 |
| streaks where the clip is plain, levels (another measure than above) | 1.25 | 1.18 | 1.16 | |
| length of fine lines per drawing, px of 960 | 9,960 | 5,320 | 7,460 | |
| download | 5.07 MB | 4.21 MB | 4.48 MB | |

## After that: light where it was missing or too much

Where a thin line gets thick for a few px, the lines stayed too thin there and up to a third too dark, because they
have one control point every 6 px and `detail.py` adds only thin lines. `recolour.py` then raised red and blue to the
clip's level but can't raise the green, so these knots looked pinkish, as at 2.07 and 5.71 s.

`knots.py` runs between `tidy.py` and `recolour.py`. Where the drawing misses light even when it and the clip are
both blurred, and by more than the noise, it lays a short, soft stroke. The strokes can't get thinner than a soft
line, so they can't draw streaks. A spot that is about as wide as long gets a level stroke, because a steep one showed as a stripe.

Then it dims the lines where the drawing is clearly brighter than the clip, measured the same way.

Results. Measured on every third drawing, except the likeness test, the largest misses and the download:

| | before `knots.py` | now | clip |
|---|---|---|---|
| likeness test | 0.9821 | 0.9827 | 1 |
| largest place that is too dark, levels averaged over about 10 px | 18.5 | 8.6 | 0 |
| largest place that is too bright | 14.3 | 10.1 | 0 |
| streaks where the clip is plain, levels | 1.16 | 1.16 | |
| lit parts are darker than the clip by, levels | 0.20 | 0.26 | 0 |
| download | 4.48 MB | 4.52 MB | |

Brightness depends a little on the size of the picture: at 960×540 the drawings come out about 0.5 % brighter than
the clip, at 4K about 1 % darker. The likeness test looks at 960×540, so extra light costs there and dimming pays. With only the
new strokes it read 0.9820. In the 1280×720 pictures that the fit uses, the new strokes and the dimming both bring structure closer to the clip.

## What it still gets wrong

* The encoder is x264, not the one that made the clip, so the noise is an estimate.
* A faint line that compression could explain is dropped, also when it was real. Some net lines
  are shorter than in the clip.
* Colour differences along a thin line are evened out too when they are as small as the noise.
* Very small bright dashes, such as those at 1.77 s, become one soft smudge.
* Two thick strokes that touch are measured as one. If that goes wrong the pile stays.
* Every drawing is still fitted on its own.

## Reproduce

It starts from the `/tmp/coloured` of `docs/colour-and-wisps.md`, with its colours taken from
falsebrown.py's clip, here called `/tmp/green`:

```
.venv/bin/python -m tools.trace.noise --jobs 4 --traces /tmp/green --out /tmp/noise.npy                    # about 3 min
.venv/bin/python -m tools.trace.tidy --all --jobs 4 --traces /tmp/green --noise /tmp/noise.npy --out /tmp/tidy   # about 1 h 15 min
.venv/bin/python -m tools.trace.knots --all --jobs 4 --traces /tmp/tidy --noise /tmp/noise.npy --out /tmp/knots   # about 25 min
.venv/bin/python -m tools.trace.evencolour --clip /tmp/clip-green.mkv --noise /tmp/noise.npy --out /tmp/clip-even.mkv
.venv/bin/python -m tools.trace.recolour --all --jobs 4 --keep-lines --clip /tmp/clip-even.mkv --traces /tmp/knots --out out/traces   # about 10 min
```

Then draw the thick lines as single ones, as in `docs/single-lines.md`, pack the traces and retake the pictures, as in `docs/colour-and-wisps.md`.
