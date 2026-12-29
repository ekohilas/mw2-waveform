# Fine lines: gaps, rays and nets

`tools/trace/detail.py` runs after `finish.py` and before `recolour.py`
(`docs/colour-and-wisps.md`). It adds the thin lines that the first two steps miss.

## What was missing

`smooth.py` and `finish.py` go through the picture column by column and follow the
brightest path first. That suits long curves. It left out

* short pieces of thin lines, so that lines had breaks;
* fans of fine, near-vertical rays, which became haze;
* the hatched nets of many parallel lines, of which it drew a few and blurred the rest.

## How it works

1. Subtract the drawing from the clip. In what is left, 18 filters, each for a thin line
   in one direction, look for lines. They average along the line, so that a faint ray shows
   above the video's noise.
2. Follow each ridge from pixel to pixel, over gaps of up to 5 clip px. A strand can only
   run from left to right, so a line that turns back is cut there.
3. Fit the new lines together with the wisps of `finish.py`, and the strength of the haze,
   which had stood in for lines. `smooth.py`'s lines and the tint don't move.
4. Remove what changes the picture by less than 3 of 255 levels. Do it all three times.

## Results

All 270 drawings by the web player at 1280×720, with the same colour step on both:

| | without | with | clip |
|---|---|---|---|
| difference from the clip, share of its light | 14.1 % | 13.3 % | 0 |
| structure of the brightness (SSIM of the lit parts) | 0.922 | 0.942 | 1 |
| breaks in thin lines | 84 | 7 | 0 |
| missing pieces of lines, px | 1,250 | 0 | 0 |
| likeness test (960×540) | 0.9777 | 0.9811 | 1 |
| change from one drawing to the next | 2.59 | 2.59 | 2.72 |
| the same, second difference in faint parts (flicker) | 1.71 | 1.72 | 1.79 |
| strands per drawing | 101 | 416 | |
| points in the heaviest drawing at 4K | 418,000 | 500,000 | |
| download | 4.6 MB | 5.3 MB | |

Since then the player samples lines less often at 4K (255,000 points), and the download is
smaller: see `docs/web-webgl2.md`.

Every drawing got closer to the clip. The number of vertices is the same, because the
fine lines have one every 4 px instead of every 2.

## Less glow on faint lines

Every line used to have the same shape: a thin core and a wider glow, which held almost
half of its light. In the clip a faint line has hardly any glow, so the nets came out
soft. With a glow fitted for every line separately, on 2 drawings, most lines wanted less
of it. One rule for all lines does about as well on those two: a sharp line of brightness
b gets the share `b / (b + glow_b)` of the glow. `glow_b` is 0.16; anything from 0.08 to
0.3 fits about equally well.

`tools/trace/relight.py` then fits the brightness of all lines again, and the place and
width of the fine ones, because with less glow the old lines would be too dark. Results,
measured like the table above, with the newest `recolour.py` on both sides:

| | same glow | less glow on faint lines | clip |
|---|---|---|---|
| width of isolated faint lines at half their height, clip px | 2.68 | 2.36 | 2.31 |
| difference from the clip, share of its light | 13.3 % | 12.1 % | 0 |
| structure of the brightness (SSIM of the lit parts) | 0.942 | 0.954 | 1 |
| breaks in thin lines | 7 | 5 | 0 |
| likeness test (960×540) | 0.9811 | 0.9828 | 1 |
| change from one drawing to the next | 2.59 | 2.61 | 2.72 |
| flicker in faint parts | 1.72 | 1.72 | 1.79 |
| download, before `docs/web-webgl2.md`'s better predictions | 5.3 MB | 5.6 MB | |

Every drawing got closer to the clip. The player draws the glowing share into a channel
that was empty, so there is no extra pass, and drawing takes as long as before.

On 4 drawings (101, 165, 407, 461) `relight.py --hide` kept strips of the clip from this
step. In the strips the difference from the clip fell from 16.6 to 16.1 %, compared with
the same step without the rule, and in all four drawings. The lines themselves had been
found with the strips visible, so this tests the rule, not the lines.

## Is it real, or copied noise?

Partly tested, with `--hide`: strips of the clip, 6 px wide in every 48, are kept from
`finish.py` and `detail.py`, on drawings 101, 165, 407 and 461. The number is how well the
added fine detail correlates with what was missing there:

| brightness of the surroundings | in the strips | outside |
|---|---|---|
| dark (under 30 of 255) | 0.29 | 0.49 |
| medium (30 to 90) | 0.14 | 0.36 |
| bright | 0.06 | 0.32 |

In dark areas, where the nets and rays are, more than half of that agreement holds in the
strips, so much of the added detail is real. In bright areas hardly any of the added detail does, so there
it is mostly the clip's noise, or lines too steep to cross a strip. That is why a line needs more
contrast in a bright area (`DARK`, `BRIGHT`). That rule came after this test. In the strips the
difference from the clip didn't fall: a thin line that is one pixel off counts twice.

## What it still gets wrong

* Fine lines are still slightly wider than in the clip (see above).
* Some net lines are shorter than in the clip, or end where the clip's noise hides them.
* Every drawing is still fitted on its own.
