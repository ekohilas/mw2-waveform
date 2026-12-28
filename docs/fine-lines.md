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

Since then the player samples lines less often at 4K (255,000 points), and the download is 4.8 MB: see
`docs/web-webgl2.md`.

Every drawing got closer to the clip. The number of vertices is the same, because the
fine lines have one every 4 px instead of every 2.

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

* Fine lines have the same glow as thick ones, so the nets are softer than in the clip.
* Some net lines are shorter than in the clip, or end where the clip's noise hides them.
* Every drawing is still fitted on its own.
