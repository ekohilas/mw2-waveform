# The waveform as separate layers

The traces (`docs/smooth-lines.md`) fit each of the 270 drawings on its own.
This splits the clip into layers instead, and asks what rule each one follows
through time. The layers come from looking at the clip, not from a list drawn up
beforehand.

Lengths are px of the 1280x720 clip. Times are in the clip (0 to 9 s), at 29.97
drawings a second.

The layers lie on top of each other, as they would in a compositing program: each one carries on
behind the others, and together they add up to the clip. What is behind something
else can't be seen, so part of each layer is an estimate.

| layer | share of the light | of which estimated | rule | what it would take to store |
|---|---|---|---|---|
| **Travelling line** | 12 % | 16 % | a sine wave moving right, taller when the sound is louder | a formula, plus a small vibration |
| **Centre glow** | 23 % | all | nearly still | a few pictures |
| **Hatched sheets** | 15 % | 62 % | folded nets of faint lines, drifting right about 0.7 px a drawing | one picture in 8 or so |
| **Sound lines** | 45 % | 6 % | height follows loudness; shapes flow left and keep changing | still needs most drawings |
| **Ring from the ding** | 1 % | 10 % | one ripple spreading evenly from the exact middle | a formula and one shape |
| **Walking figure and its wake** | 4 % | 41 % | walks left, lights up in pulses | its own pictures |

## Travelling line

`y = 359.6 + A sin(2π(x/80.4 − 0.0668 t) + 5.97)`, with `t` the drawing number.
It makes two cycles a second and moves right at 5.4 px a drawing. `A` follows the
loudness of a 200 ms stretch of sound: over ten drawings at a time they
correlate at 0.86.

* At the left edge, where nothing covers it, this formula with one amplitude per
  drawing and a second wave of about 150 px explains 93 % of the line's movement.
  With the amplitude taken from the sound and no second wave it explains 53 %.
* What is left over is a vibration in place, like a string held still at the left
  edge: `g(t + x/24) − g(t − x/24)`, one curve `g` running in at 24 px a drawing
  and back out. In the left 150 px the wave explains 62 % of the movement and the wave with
  the vibration 92 %. On strips left out of the fit, the string explains about
  65 % of what the wave leaves over. It fades out by about x = 400. `g` itself
  has no formula: it is 600 fitted numbers (`tools/layers/line.json`).
* The same wave, with the same phase, shows up under the busy middle: up to
  x = 960 there is more thin light on the predicted path than on any of ten
  wrong waves. Further right the difference is too small to call.

## Ring from the ding

The two spikes that split at 5.7 s are one ring seen from the side. The left and
right spikes are mirror images, and the point halfway between them stays at
x = 640 within about 1 px in all 36 drawings measured, which is the middle of the frame.

It moves in even steps of 13.7 px, but **every fifth step is missing**. With that,
the radius fits within 0.5 px; with a constant speed it is off by 3.9 px. No other
layer tested skips like this. So the ring was probably rendered separately and sped up to 125 %
when it was added (an inference). Its height shrinks to nothing as a square:
`(0.452 (213.2 − t))²` for the upper spikes and `(0.384 (215.2 − t))²` for the
lower ones. Single spikes are up to about 20 % off that.

## Walking figure and its wake

From 5.9 to 7.9 s a figure crosses from right to left, speeding up. It
has a bright upper part, dotted outlines lower down that look like legs and feet,
and from 6.5 s a fan of flowing lines behind it. That it is a walking person is
a reading of the picture, not something measured.

It is not a steady light. It comes up in pulses, brightest around drawings 189,
200, 210, 221 and 231, about every 0.35 s, and almost vanishes in between. The
travelling line goes dim in drawings 211 and 221, right at two of the pulses.

It isn't fully separate from the sound lines either: in drawings 202, 210 and 222 a
sound line rises to trace the top of the figure. That fits the makers' stated aim
that images be "revealed and formed by the audio line"
([Stash 57](https://www.stashmedia.tv/pdfs/stash_57_book_web.pdf), 57.16).

## Hatched sheets

Faint nets of parallel lines that fold over themselves, like cloth seen from the side. They
change slowly. Rebuilt from every 8th drawing, slid along the drift and
blended, they come back with R² 0.92 (every 4th: 0.94, every 16th: 0.86). Those
figures flatter the method, because light only counts as a sheet if it lasts for
several drawings, and because the part behind the glow is filled in smoothly.

## Sound lines

The largest layer, and the one without a formula. Height follows loudness (r = 0.83).
Shapes mostly flow left at roughly 10 px a drawing, and a few bumps stay in place
for up to 50 drawings. But they renew themselves fast: a drawing's
sound lines correlate at 0.52 with the next drawing and 0.32 with the one four later,
even at the best slide. Following these lines through time therefore saves little
by itself.

## How the split works, and its limits

`tools/layers/separate.py` splits every pixel's light, measured as exposure
(`-ln(1 - value)`), because that is where overlapping light adds up. The parts sum to
the clip (mean error 0.01 of 255). That checks the bookkeeping, not that each bit of
light is in the right layer.

No layer has the others cut out of it. What lies behind a stroke is taken from the light beside
it, and the stroke gets what it adds on top:

* **Sheets:** within 12 px of the middle the glow hides them. They are filled in from the light
  just above and below, so their overall brightness there is plausible but their hatching is lost.
* **Glow:** what remains in the middle after the other layers, so all of it depends
  on their estimates. This is also where it can look patchy.
* **Travelling line:** where brighter light drowns it, it is drawn as bright as it is nearby.
* **Sound lines, ring and figure:** where they cross the middle, they are joined up from both sides.

In the video, orange marks at the sides of a panel show the rows around the middle where
that layer is partly estimated. About 1 % of the pixels within 12 px of the middle are
overexposed (250 or more of 255); the light there could have been brighter than the
clip shows. The larger uncertainty is which layer the light belongs to.

Other limits:

* where a sound line crosses the ring or the figure, some of it can land in the wrong layer;
* the figure's path was read off the clip by hand.

```
python -m tools.layers.separate --video out/layers.mp4     # about 2 min
python -m tools.layers.measure                             # about 10 s
```

This corrects two points in `docs/analysis.md`: the spikes start at the exact middle
(it says x = 478 of 960), and the wave does travel (its §3.3 says no scrolling).

## In the player

The player draws the left end of the travelling line (up to x = 173) and the ring
(drawings 175 to 203) from these formulas. `tools/layers/formulas.py` cuts the traced
strokes they replace out of the pack and puts the formulas' numbers in it;
`web/webgl2/formulas.js` draws them. Everything else is still traced.

It shows the rules at work, but it is not a better copy or a smaller download:

| | traced | with formulas |
|---|---|---|
| likeness to the clip, average | 0.9707 | 0.9689 |
| worst drawing (output frame 353, in the ring) | 0.9735 | 0.9369 |
| download with gzip | 5.84 MB | 5.91 MB |

The ring costs most of the likeness: the clip's lower spikes have a second, ragged stroke
inside them, and each spike's height wobbles. The formula has neither. The download
grows because cutting a stroke out of a longer strand leaves two strands to store.

```
python -m tools.layers.fit_line                 # fits the line again, about 5 s
python tools/web/pack_traces.py                 # packs with the formulas
python tools/web/pack_traces.py --traced        # packs without them
```
