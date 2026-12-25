# Colour, white and wisps

`tools/trace/smooth.py` gets the lines right: where they are, how wide and how
bright. `tools/trace/finish.py` runs after it, leaves those lines where they are,
and adds what still made the player look different from the clip.

## What was different

* **One green for everything.** The look has one colour ramp, from dark green to
  pale green. In the clip the thin lines are mint or grey, the base line is yellow,
  some faint lines are brown, and the smudges are a purer green.
* **Pale green instead of white.** The brightest spots need more blue than the ramp has.
* **Missing wisps.** The fit charges for light, so the faintest lines disappeared
  or became haze. A few thin lines also had gaps.

## What is added per drawing

* **A tint** for red and blue, as a grid with a cell every 4 px. The lines' light is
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
the wisps are splines with four times fewer control points per px than would be
needed for one.

## In the player

Compose reads the tint from a 240×135 texture that the sampler enlarges, one
read per pixel. The haze passes work on three channels instead of one. There are no new
passes. The bare-strands stage of the story page fades the tint in with the light.

RESULTS

## What it still gets wrong

* The hatched nets of parallel lines are only hinted at: single wisps, not the pattern.
* Where a mint and a yellow line cross, both take the same colour for about 4 px.
* Every drawing is still fitted on its own.

## Reproduce

```
.venv/bin/python -m tools.trace.smooth --all --jobs 4 --out /tmp/lines            # about 3 h on 4 CPU cores
.venv/bin/python -m tools.trace.finish --all --jobs 4 --traces /tmp/lines --out out/traces   # about 1 h 40 min
python3 tools/web/pack_traces.py
npm run still && npm run test:look:update && npm run test:speed:update
```
