# Thick lines as single lines

Where a line of the clip runs flat it is thicker and brighter than where it is steep, as if a pen slowed down there. The
fit in `smooth-lines.md` often filled such a place with two to six lines on top of each other. `tools/trace/single.py`
draws it as one line whose brightness and width change along it.

## What the clip shows

Measured on 3,400 pieces of line outside the bundle in the middle of the picture:

* 97 % of them have the cross-section of a single line.
* Along a line, light goes with speed to the power -0.7. From steep to flat it gets 2.8 times the light and 1.5 times the
  width. Speed explains only 38 % of the changes in brightness, so width and brightness are fitted, not computed from the slope.

## How

It runs last, after `recolour.py`, and writes ordinary strands, so the players don't change.

1. Follow the clip's lines from end to end, through peaks and crossings, but not within 22 rows of the middle.
2. Where at least two of our lines run along one of them, cut them out and lay one line there. Lines that only cross
   it stay, and so do soft glows and blobs too wide to be a line.
   So does a thick place that runs almost straight up: that is a narrow spike, with one line going up and one coming down.
3. Fit only the new lines. They may move at most 0.35 px sideways, or they no longer meet the lines they continue.
4. Keep a new line if it costs at most 0.001 of the drawing's likeness. Where a gap opens, bring the old line back.

## Results

| | before | now |
|---|---|---|
| stretches drawn as a single line | | 2,553 of 2,890 found |
| likeness test (1 is the clip) | 0.9827 | 0.9820 |
| strands per drawing | 365 | 397 |
| points the player draws at 1080p | 1 | 0.99 |
| download | 4.52 MB | 4.62 MB |

There are more strands because an old line is left in two pieces where its middle is cut out.

The likeness drops because several lines on top of each other can copy the clip's flat tops and hard edges, and also its
compression noise, better than one soft-edged line can. The owner chose single lines knowing that.
In an earlier version, about one in a hundred of the new lines scored at least as well as the old ones.

## What it still gets wrong

* The bundle in the middle, which has most of the light, is as before.
* Very thick strokes have softer edges than in the clip.
* Some thick places still have several lines, where one cost too much likeness.

## Reproduce

```
.venv/bin/python -m tools.trace.single --all --jobs 4 --traces /tmp/coloured --out out/traces   # about 40 min
```

`/tmp/coloured` stands for the output of the last step in `docs/copied-damage.md`. Then pack the traces and retake the
pictures, as in `docs/colour-and-wisps.md`.
