# Look tests

These tests fail when a change alters how the WebGL2 player's animation looks.
They draw frames in headless Chromium with software WebGL and compare them with
the pictures in `tests/look/reference/`, and with the original clip,
`reference/teaser-waveform.mp4`. They need ffmpeg to read the clip.

```
npm ci
npx playwright install chromium     # once
npm run test:look                   # about 2 minutes
```

`.github/workflows/look.yaml` runs them on every pull request and on `main`.

## What is checked

| check | catches |
|---|---|
| 7 frames at 960×540, 2 at 1080p, and the centre of 2 at 4K, pixel by pixel | changes to line width, glow, haze, colour, brightness or position |
| all 270 drawings, shrunk to 96×54, in one sheet | a change that shows only in some frames, or changed trace data |
| all 270 drawings against the original clip | an animation that looks less like the trailer, even after the references were retaken |
| a frame drawn again after another frame and another resolution | leftovers from earlier drawings |
| a screenshot of the canvas on the page | CSS that recolours, filters or scales the picture |
| canvas size and 16:9 shape in three window sizes | stretching, or a wrong resolution |
| a slice of a drawing against the whole one | a phone's close-up that differs from the full picture |
| the story page's loading still against the first frame | a still left behind by new traces: run `npm run still` |
| the story page at phone size | an opening picture that doesn't fit the width, or a close-up that doesn't cover the screen |
| the window onto the original clip, on its way across the screen | a clip that doesn't lie exactly over the drawing |
| the clip through a whole loop, and against the reference | a clip that stops, or shows another picture than the drawing next to it |
| the story page's downloads | a clip that competes with the traces |
| the story page without video decoding, and without WebGL2 | a window that stays empty |
| the story page's headings and numbers | one that stays hidden after a jump down the page, that moves for a reader who asked for reduced motion, or a heading that shifts the page or loses letters while it is typed |
| the story page's loading text on a stalled download | a percentage or a list of downloads that doesn't match the bytes that have arrived, a list that a tap doesn't open and close, or a text that stays once they all have |
| the five calls on the story page (`web/calls.js`) | a tap that doesn't show the pick, a reader who only scrolls and misses one, or an ending with the wrong version |
| playback on a fake clock | wrong speed, skipped drawings, a broken loop |
| story page playback on a fake clock | a picture drawn in one screen update instead of over two, or drawn again for every scroll step |

A picture passes if the lit part differs by at most 0.1 of 255 levels on
average and no pixel differs by more than 3 levels. That leaves room for
rounding on another CPU or browser version. The limits are in
`tests/look/compare.mjs`.

## The original clip

The player isn't identical to the clip, so this check doesn't look for equal
pixels. It scores how alike each drawing and the clip are, and fails when a
score gets worse than the accepted one in
`tests/look/reference/clip-likeness.json`. Better is always fine.

The score is `score` of `tools/score.py`, ported to JavaScript in
`tests/look/clip.mjs`: 1 is identical, and the average today is 0.9828 (0.9825 before
`docs/smooth-lines.md`, whose traces copied the clip more closely but overfit). It may
drop by 0.002 for any one drawing and by 0.0005 on average
(`tests/look/likeness.mjs`).

It is coarser than the pixel comparison, and it only sees changes for the
worse. With the older traces, dimming everything by 1 % or red by 5 % passed,
because that brought the player slightly closer to the clip. The pixel comparison catches those.

## When a test fails

`tests/look/results/` gets one picture for each picture that changed: the
reference, the new picture, and the difference times 16, side by side. On
GitHub, download it from the run as `look-differences`.

If the change of look is meant, retake the references and commit them:

```
npm run test:look:update
```

This rewrites only the pictures that no longer pass. Look at them first,
because they become what later changes are compared with.

The accepted scores against the clip are rewritten only when the animation got
more like it. If it got less like it, the command says so and the test keeps
failing. To accept that too:

```
npm run test:look:update -- --less-like-clip
```

When the clip check fails, `tests/look/results/original-clip.png` shows the
drawing that got worse the most: the clip, the player, and the difference
times 4.

## Not covered

- **Real GPUs:** the tests always use software rendering, so a difference that
  one graphics driver causes won't show.
- **The other resolutions' full clip:** only the frames above are checked at
  1080p and 4K. The clip is compared at 960×540 only.
