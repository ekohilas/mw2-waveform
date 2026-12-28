# The waveform as separate layers

The traces (`docs/smooth-lines.md`) fit each of the 270 drawings on its own.
This splits the clip into layers instead, and asks what rule each one follows
through time. The layers come from looking at the clip, not from a list drawn up
beforehand.

Lengths are px of the 1280x720 clip. Times are in the clip (0 to 9 s), at 29.97
drawings a second.

The layers lie on top of each other, as they would in a compositing program: each one carries on
behind the others, and together they add up to the clip.

| layer | share of the light | of which guessed | rule | what it would take to store |
|---|---|---|---|---|
| **Still lines** | 8 % | none | two thin wavy lines that never move, only dim | one picture, and one brightness per drawing |
| **Rolling line** | 13 % | 26 % | a sine wave moving right, taller when the sound is louder | a formula, plus a small vibration |
| **Drifting nets** | 25 % | none | folded nets of faint lines and the haze around them, changing slowly | one picture in 8 or so |
| **Audio lines** | 51 % | none | height follows loudness; shapes keep changing | still needs most drawings |
| **Ding ring** | 1 % | 12 % | one ripple spreading evenly from the exact middle | a formula and one shape |
| **Ghost** | 2 % | 37 % | walks left, lights up in pulses | its own pictures |
| **Ghost's trail** | 1 % | 52 % | a fan of flowing lines behind the ghost | its own pictures |

"Guessed" is light filled in from beside a spot where something brighter covers the layer. It is
5 % of all the light. "None" means every bit was read from the clip, in that drawing or in
others where the spot is clear. It does not mean that every bit is certain to be in the right layer.

## Still lines

An earlier version of this split had a "centre glow", worked out as whatever was left over. There is no such
layer. Its core is two thin lines, one bright and one faint, that run the full width and stay
exactly where they are. The rest is haze from the nets.

Because the lines never move, they can be measured where nothing covers them: the picture is the
light that is there in at least 90 % of the 208 drawings outside the ring and the ghost. Made
from the first half of those drawings and again from the second, the two pictures correlate at 0.95 in the
middle (x = 300 to 950), 0.90 to the left and 0.93 to the right. The light in them agrees within
2 % in the middle, but only within about a third at the two ends.

Their brightness holds steady until the ghost arrives, then falls to between a quarter and a
half of normal in drawings 197, 203, 211, 214, 215 and 221.

## Rolling line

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

## Ding ring

The two spikes that split at 5.7 s are one ring seen from the side. The left and
right spikes are mirror images, and the point halfway between them stays at
x = 640 within about 1 px in all 36 drawings measured, which is the middle of the frame.

It moves in even steps of 13.7 px, but **every fifth step is missing**. With that,
the radius fits within 0.5 px; with a constant speed it is off by 3.9 px. No other
layer tested skips like this. So the ring was probably rendered separately and sped up to 125 %
when it was added (an inference). Its height shrinks to nothing as a square:
`(0.452 (213.2 − t))²` for the upper spikes and `(0.384 (215.2 − t))²` for the
lower ones. Single spikes are up to about 20 % off that.

## Ghost and its trail

From 5.9 to 7.9 s the ghost crosses from right to left, speeding up. It
has a bright upper part, dotted outlines lower down that look like legs and feet,
and from 6.5 s a fan of flowing lines behind it, the trail. That it is a walking person is
a reading of the picture, not something measured.

It is not a steady light. It comes up in pulses, brightest around drawings 189,
200, 210, 221 and 231, about every 0.35 s, and almost vanishes in between. The
rolling line goes dim in drawings 211 and 221, right at two of the pulses.

It isn't fully separate from the audio lines either: in drawings 202, 210 and 222 an
audio line rises to trace the top of the ghost. That fits the makers' stated aim
that images be "revealed and formed by the audio line"
([Stash 57](https://www.stashmedia.tv/pdfs/stash_57_book_web.pdf), 57.16).

## Drifting nets

Faint nets of parallel lines that fold over themselves, like cloth seen from the side. They
change slowly. Rebuilt from every 8th drawing and blended, they come back with R² 0.91 when slid
0.7 px a drawing to the right, and 0.90 when not (every 4th: 0.93 and 0.92, every 16th: 0.84 and
0.83). So the drift is real at best by a small margin. Those figures flatter the method, because light only
counts as a net if it lasts for several drawings.

## Audio lines

The largest layer, and the one without a formula. Height follows loudness (r = 0.83).
The shapes renew themselves fast: a drawing's audio lines correlate at 0.55 with the next drawing
and 0.35 with the one four later, even at the best slide (4 to 12 px a drawing to the left).
Following these lines through time therefore saves little by itself.

**This is the next layer that might split.** Its faint strokes seem to come in two
colours: green, jagged ones, and olive, smooth ones. But the edges of the nets are olive too, and
no rule tried so far tells them apart cleanly.

## How the split works, and its limits

`tools/layers/separate.py` splits every pixel's light, measured as exposure
(`-ln(1 - value)`), because that is close to where overlapping light adds up. The parts sum to
the clip (mean error 0.01 of 255). That checks the bookkeeping, not that each bit of
light is in the right layer.

Overexposure is a small problem. Within 12 px of the middle, green is at 250 or more of 255 in 8 % of the
pixels, but red in 1 % and blue in 0.5 %, and all three in only 0.07 %. Only there is the amount of light lost.

The split goes from the most certain layer to the least:

* **Still lines:** the picture described above, times one brightness per drawing.
* **Rolling line:** what it adds to the light above and below it. Where brighter light drowns it, it
  is drawn as bright as it is nearby. Its brightness there can't be measured, and filling it in from
  other drawings was no better (tested on spots where it can be seen).
* **Nets:** light that lasts for most of 13 drawings, once the drift is undone.
* **Ring, ghost and trail:** found by their place and shape. Where they cross the middle, they are joined
  up from both sides. The border between the ghost and its trail is a soft one, 50 to 90 px behind the ghost's middle.
* **Audio lines:** everything else, so mistakes in the other layers end up here.

Other limits:

* some of the light where strokes cross can land in the wrong layer;
* bright strokes add more than the exposure rule expects, so near them a line can come out slightly
  too faint or too bright;
* the ghost's path was read off the clip by hand.

```
python -m tools.layers.separate --video out/layers.mp4     # about 2 min
python -m tools.layers.measure                             # about 15 s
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
| likeness to the clip, average | 0.9710 | 0.9691 |
| worst drawing (output frame 353, in the ring) | 0.9727 | 0.9372 |
| download with gzip | 6.05 MB | 6.12 MB |

The ring costs most of the likeness: the clip's lower spikes have a second, ragged stroke
inside them, and each spike's height wobbles. The formula has neither. The download
grows because cutting a stroke out of a longer strand leaves two strands to store.

```
python -m tools.layers.fit_line                 # fits the line again, about 5 s
python tools/web/pack_traces.py                 # packs with the formulas
python tools/web/pack_traces.py --traced        # packs without them
```
