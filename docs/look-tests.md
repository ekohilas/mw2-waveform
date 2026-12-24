# Look tests

These tests fail when a change alters how the WebGL2 player's animation looks.
They draw frames in headless Chromium with software WebGL and compare them with
the pictures in `tests/look/reference/`. The trailer (`ref/`) isn't needed.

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
| a frame drawn again after another frame and another resolution | leftovers from earlier drawings |
| a screenshot of the canvas on the page | CSS that recolours, filters or scales the picture |
| canvas size and 16:9 shape in three window sizes | stretching, or a wrong resolution |
| playback on a fake clock | wrong speed, skipped drawings, a broken loop |

A picture passes if the lit part differs by at most 0.1 of 255 levels on
average and no pixel differs by more than 3 levels. That leaves room for
rounding on another CPU or browser version. The limits are in
`tests/look/compare.mjs`.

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

## Not covered

- **Real GPUs:** the tests always use software rendering, so a difference that
  one graphics driver causes won't show.
- **Likeness to the trailer:** the references are the player's own output.
  `tools/score.py` and `tools/web/compare_webgl2.py` measure fidelity.
- **The other resolutions' full clip:** only the frames above are checked at
  1080p and 4K.
