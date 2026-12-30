# WebGL2 trace player

`web/webgl2/` plays the fitted traces in `out/traces/` live in the browser,
drawing each frame in real time instead of decoding a video. It is a port of
the renderer in `src/traces.py`, with the same frame model and the same
numbers, so its output matches `python -m src.traces` to within one 8-bit
level when it reads the lossless pack.

## Run

```
python3 -m http.server 8000                   # from the repo root
# open http://localhost:8000/web/webgl2/
python3 tools/web/pack_traces.py              # only if out/traces/ changed -> web/data/traces.bin (4.2 MB, needs numpy and node)
python3 tools/web/pack_traces.py --float32    # optional pack of every vertex, no rounding -> web/data/traces_f32.bin (37 MB)
```

`web/data/traces.bin` is committed, so there is no build step. Re-pack and
commit it only when `out/traces/` changes: each version adds about 4 MB to
the history. The rest of `web/data/` is gitignored.

On a push to `main`, `.github/workflows/deploy.yaml` publishes the story page
(`web/index.html`) to GitHub Pages at <https://ekohilas.github.io/mw2-waveform/>,
with the player at `webgl2/` below it. The story page draws its background with
the same renderer, at the scale (1 to 4) that fits the screen and zoom, one step
lower each time frames come too slowly. A phone held upright opens on the whole
picture, at most in 1080p, and zooms in as the reader scrolls. From there only the
slice on screen is drawn (`setScale(s, width)`), which leaves room for 4K:
1440×2160 instead of 3840×2160. While the traces load, and without WebGL2, the page
shows `web/poster.jpg`, the first frame. `npm run still` writes it again; do that
when the traces or the renderer change. In one section, a tall window
onto the original clip, half as wide as the screen, moves across as the reader scrolls. The clip lies
exactly over the drawing. `web/footage.js` decodes it picture by picture with
WebCodecs, as the drawing asks for them, so the two are always in step and keep
running where a phone doesn't let a `<video>` start by itself. Browsers without
WebCodecs leave the window out. The page downloads the clip after the traces.
`npm run clip` makes `web/original.mp4` from the clip in `reference/`.
The headings and big numbers are lit like
the logo and the date at the end of the trailer. The numbers' mesh of lines,
`web/mesh.webp`, is drawn by `npm run mesh`, not cut from the footage.
`web/headings.js` makes them arrive as they scroll into view: headings are typed out
like the text that opens a mission in the game, 30 ms a letter, and numbers flash
white like the trailer's date. `web/stages.js` changes the
decoded frame to show a stage of the re-creation (bare strands, light);
the `data-` attributes on the page's sections say which stage each one shows. It
also drops the strand parts that are off screen or black: a phone held upright
shows about a quarter of the picture's width. The workflows come
from `static-website-template`; only `.github/actions/build` is specific to
this repo. PR previews on surge.sh run only if a `SURGE_TOKEN` secret is set.

Controls: play/pause (or Space), the scrub bar, the ← → keys to step one
frame, a loop checkbox, and a resolution selector (960×540, 1920×1080,
3840×2160). Output runs at 60000/1001 fps, and each content frame is held for
two output frames, as in the video. A content frame is drawn once and the
canvas is reused for its second output frame.

The page requests the traces and the modules together and reads the pack as it
arrives, so the first picture shows as soon as its own data is in. If playback
or the scrub bar gets ahead of the download, the picture holds and the loading
message returns. Playback goes on once two seconds are buffered.

URL options: `?scale=1|2|4`, `?frame=N` (output frame), `?autoplay=1`,
`?data=../data/traces_f32.bin`, `?fp32=1` (full-float splat buffer),
`?eps=X` (where line-kernel tails are cut) and `?soft=X` (smallest binned
layer-1 blur, in bins); see below for the last two.

The status line shows CPU time per content frame, plus GPU time where the
browser has `EXT_disjoint_timer_query_webgl2` (mostly desktop Chrome).

Requirements: WebGL2 with `EXT_color_buffer_float`. Buffers for the padded
canvas take up to about 12 MB at 960×540, 47 MB at 1080p and 185 MB at 4K
(estimated from the buffer formats).

### The dive (story prototype 05)

On this branch the story is one camera move into drawing 203 (content frame 407) and back,
in `web/dive.js`. Time stands still during it, and `web/lens.js` draws that drawing at any depth
of zoom, which the player's renderer, a whole picture of at most 4K, can't. The thin core of
every line is worked out per screen pixel; glow, soft strands and haze come from a 960×540 grid.
At 1080p it differs from the player by about 0.16 of 255 levels on average.
`web/dive.bin` holds the same drawing as this repo had it earlier (`tools/web/make_dive.py`):
the overfit traces and the first smooth lines. The deepest stop is the arch whose brown was questioned
in PR 38 (`docs/colour-and-wisps.md`).

## Pack format (`tools/web/pack_traces.py`)

`tools/trace/smooth.py` fits each strand as a cubic B-spline with a control
point every ~6 px, and the haze as a 23×40 grid. It then saves a vertex every
~2 px and the grid enlarged to 68×120, which is over three times as many numbers.
The pack is made from the traces in three steps:

1. **`curves.py` finds the fitted numbers again.** That is exact: only the right number of
   control points hits all vertices. What isn't such a spline is stored point by point.
2. **`squeeze.mjs` rounds them where it can't be seen.** A faint or wide stroke may be off
   by more than a bright, thin one before a pixel changes. The steps of x, y and the
   width therefore depend on the brightness around a point. They are as large as they
   can be without moving a pixel beside a single line by more than about 1.5 levels of 255.
   What rounding takes from the light or the width of a point goes to the next one, so that a
   line keeps its brightness. Without that, the likeness to the clip dropped by 0.0002.
   Along a line a point may be further off than across it, so x is rounded more where the line is level.
3. **`web/webgl2/codec.js` codes what is left**: an adaptive binary range coder. Each number is
   predicted from those before it, such as the distance to the next point from how far apart
   the last ones were. Fine lines have predictions of their own, and most have 4 points, which
   then needn't be said. The tint is predicted in two ways at once, weighed by how right
   each has been. The file has the same size with and without gzip.

In the browser, `codec.js` is also the worker that unpacks the file while it arrives. It
keeps its state from one drawing to the next, so the drawings come in order.
The pages start it before the download, because its script would otherwise share a slow
connection with the traces and hold up the first picture.
`decodeFrame()` in `pack.js` works out the vertices when a drawing is needed.

| | sent |
|---|---|
| every vertex, rounded, as differences (gzip) | 9.9 MB |
| control points of the first smooth lines (gzip) | 3.3 MB |
| control points of the sharper lines (gzip) | 4.3 MB |
| the same with colours and wisps (`docs/colour-and-wisps.md`), gzip | 6.1 MB |
| **the same, rounded by visibility and coded** | **3.7 MB** |
| the same with the finer tint (`recolour.py`) | 4.5 MB |
| and with the fine lines (`docs/fine-lines.md`) | 5.3 MB |
| and with their brightness fitted for less glow (`relight.py`) | 5.6 MB |
| the same, with better predictions | 5.1 MB |
| and without false brown (`falsebrown.py`) | 5.0 MB |
| **and without copied compression damage (`docs/copied-damage.md`)** | **4.2 MB** |

Of the 5.0 MB before that last step, the curves take 4.0, the tint 0.9 and the haze 0.1.

- **Precision:** against drawings from the unrounded traces, a lit pixel is off by 0.26 to 0.30 of
  255 levels on average, and by at most 7, in 17 pictures at three sizes. With the same
  lines but the predictions before, it was 0.26 to 0.29, and also at most 7.
- **The haze is the sensitive part.** Steps of 4, 2 and 16 instead of 3, 1 and 10 for red, green
  and blue save 20 kB and cost about 0.0008 of likeness.
- **Unpacking** takes 7 ms a drawing in Node, in the worker: twice predicting the tint costs 1.3 of them. In memory the drawings take about 12 MB.
- **Changing the data:** the sizes of the tint and haze grids are in the index, so a finer
  grid needs no change to the reader. `squeeze.mjs` reads every file back before it says it's done.

`--float32` writes a pack of every vertex to compare with.

## Rendering (`web/webgl2/renderer.js`)

All full-size buffers have the size of the Python `Canvas` padded canvas:
pad `ceil(24.32 s)`, rounded up to the next 2·3·5 FFT size. That way pixel
geometry and the FFT's wrap-around periods are the same as in Python.

1. **Strand samples on the GPU.** Each content frame, the CPU computes the
   PCHIP tangents and the per-segment sample counts,
   `n = ceil(1.3 · chord / step)`. The step is 0.5 px at 960×540, as in Python, 0.71 at 1080p and
   1 at 4K, where the narrowest line is wider than a pixel (`sampleStep`). Where a line is soft (u ≥ 1) it is
   0.7, 1.18 and 2 px (`softStep`), about half of the line's sigma or less. That's O(vertices), 1–2 ms. It
   uploads them as vertex and segment tables. One `POINTS` draw issues a
   vertex per arc-length sample (up to 0.26 M). The vertex shader finds its
   segment from `gl_VertexID` through a coarse index (one entry per 64
   samples) and a short binary search. It evaluates the Hermite curve,
   `|dp/dt|`, `b·ds` and the width split, in float32 as torch does.
2. **Splat.** Each sample is a 2×2 point sprite centred on `floor(p) + 1`.
   The fragment weight is `(1 − |dx|)(1 − |dy|)`, which is exactly the
   bilinear splat, accumulated with additive float blending. The splat
   buffer's r, g and b channels hold width layers 0, 1 and 2, and a holds
   the part of layer 0 that glows: `b / (b + glow_b)` of a sample's light, so
   that faint lines stay thin (`docs/fine-lines.md`).
3. **Wide strokes (layer 2, `soft_sigma[1]`, 7 trace px).** The layer is
   box-binned by D, a power of 2 with `S / D ≥ 3`. It is blurred on the
   binned grid with a periodic kernel, then bilinearly upsampled. The bin and
   upsample variances (D²/12 + D²/6) are subtracted from the kernel. Python
   also applies the line kernels `σ_k` after this blur. Here their average
   variance, weighted by light, is added to this one, and the colour is a gain,
   `Σ_k A_kc n_k`. Only tiles that the blur can reach are drawn.
4. **Soft strands (layer 1, `soft_sigma[0]`, 2.1 trace px).** Python
   blurs this layer by `soft_sigma[0]`, then by each line kernel σ_k. Two
   Gaussians in a row are one Gaussian, so a single pass per axis blurs it by
   `hypot(soft_sigma[0], σ_k)`, one channel per k. While the blur stays at
   least 3 bins wide, the layer is binned like the wide glow (mostly 2×2 at
   4K, never at 960×540).
5. **Sharp strands (layer 0).** Channel r is blurred by σ_0, the thin core, and
   channel a by the wider σ_k. That is done at full resolution,
   except at 4K: there the wide one (2.2 trace px) is blurred in layer 1's 2×2
   bins and added to that layer, which saves almost half of all blur reads.
   Equal σ_k, true for every fitted look (`σ[1] = σ[2]`), share one kernel.
6. **Compose.** Crop the pad. Then `E = Σ_k A_kc n_k (sharp_k + soft_k +
   wide) · tint_c + haze_rgb_c · haze_c`, with `n_k = √(2π) s · σ_k s`, the peak
   normalisation. The haze is upsampled with PyTorch's bicubic (A = −0.75,
   `align_corners` false, clamped edges, then clamped ≥ 0), x axis in its own
   small pass and y axis here. Then `255 · (1 − exp(−E^contrast) − offset)`, rounded as
   Python rounds.

**Only lit tiles are drawn (`tiles.js`).** Most of the frame is black. The CPU
marks the 8-trace-px tiles within the blur's reach of each layer's segments, and the soft and sharp passes draw just those, cut to the part
of the padded canvas that reaches the picture. Skipped tiles stay at the
cleared zero, which is what the blur would have produced. The wide glow's x
pass skips rows without strands, and compose uses a shorter shader, without
layers 0 and 1, where neither can reach, and skips what the haze and the
wide glow don't reach either.

**Two channels.** The fitted looks tie `σ[1] = σ[2]`, so the soft and sharp
blurs run two kernels and use RG16F buffers. A look with three different σ_k
falls back to RGBA16F.

**Kernel taps match the FFT.** Python multiplies the spectrum by
`exp(−2π² S² f²)`. That filter is separable, so each 1-D kernel is the
inverse DFT of that spectrum (`kernels.js`), not a sampled Gaussian. Below
about 1.5 px the spectrum is not band-limited, and the kernel rings with a
`(−1)ⁿ/n²` tail. A tail cut at 4.5σ loses about 0.3 % of the mass per axis.
The first version made lines about 0.6 % darker this way, which cost about
0.005 of colour and energy against Python. The tail is now cut below 3e-4 and
the rest rescaled to unit sum, which keeps the brightness with about a third
of the taps (radius 14 instead of 44 for σ = 0.6 px).

## Fidelity vs `src/traces.py`

Checked with `node tools/web/check_webgl2.cjs`, which runs headless Chromium
and reads the canvas back, then `python tools/web/compare_webgl2.py`. The
reference is `render_trace()` of the same output frame at the same scale on
CPU torch. The trailer frames (`ref/`) are not needed and were not used.
Metrics are `tools/score.py`'s `frame_metrics` at 960×540 after an area
downscale, with Python in the reference slot.

Lossless pack (`traces_f32.bin`), frames 21, 101, 251, 345 and 421:

| scale | max abs diff | mean abs diff | PSNR | fine SSIM | ssim_blur | color | energy |
|---|---|---|---|---|---|---|---|
| 960×540 | 1 | ≤ 0.004 | 73–76 dB | 0.9998–1.0000 | 0.9999–1.0000 | 0.9996–0.9998 | 0.9997–0.9999 |
| 1080p | 1 | ≤ 0.002 | 75–77 dB | 0.9999–1.0000 | 1.0000 | 0.9997–0.9999 | 0.9997–0.9999 |
| 4K | 2 | ≤ 0.015 | 66–83 dB | 0.9997–1.0000 | 0.9999–1.0000 | 0.9995–0.9999 | 0.9998–0.9999 |

The quantised pack of that time, same frames:

| scale | max abs diff | mean abs diff | PSNR | fine SSIM | ssim_blur | color | energy |
|---|---|---|---|---|---|---|---|
| 960×540 | 2 | ≤ 0.013 | 67–72 dB | 0.9998–0.9999 | 0.9999–1.0000 | 0.9995–0.9997 | 0.9995–0.9998 |
| 1080p | 3 | ≤ 0.015 | 66–71 dB | 0.9998–0.9999 | 0.9999–1.0000 | 0.9994–0.9997 | 0.9995–0.9998 |
| 4K | 5 | ≤ 0.024 | 64–71 dB | 0.9997–0.9999 | 0.9999–1.0000 | 0.9994–0.9997 | 0.9997–0.9998 |

These two tables are for the traces before `docs/smooth-lines.md`. With the smooth
lines and `traces.bin`, the same five frames differ by at most 3, 3 and 5 levels at
960×540, 1080p and 4K (mean ≤ 0.022), with fine SSIM ≥ 0.9996.

Every 12th output frame (45 in all) was also compared at 960×540 with the
player before it was optimised: at most 1 level apart.

The later round of optimisations (tiles, crop, RG16F, streaming, compact pack)
left the canvas bytes the same as before it: SHA-256 of all 270 content frames
at 960×540 and 1080p and of 10 at 4K, on SwiftShader.

Not checked against Python: the other 535 output frames. Pixel accuracy
was not checked on a real GPU. Every number
here comes from SwiftShader, so a driver's own float rounding could differ
slightly.

## Performance

There is no GPU in this container. Chromium falls back to SwiftShader,
software Vulkan on 4 CPU cores, which is orders of magnitude slower than any
real GPU. Time per content frame, synced by a 1-px readback (`--time`, best of
3), before and after the optimisation, run one after the other:

| scale | frame | before | after | |
|---|---|---|---|---|
| 960×540 | 21 / 251 / 421 | 857 / 588 / 822 ms | 408 / 255 / 220 ms | 2.1–3.7× |
| 1080p | 21 / 251 / 421 | 2489 / 2375 / 2432 ms | 802 / 493 / 735 ms | 3.1–4.8× |
| 4K | 21 / 421 | 5039 / 10341 ms | 1729 / 1673 ms | 2.9–6.2× |

A second round, measured the same way against the version it started from
(lower of two runs; machine load differs from the table above):

| scale | frame | before | after | |
|---|---|---|---|---|
| 1080p | 21 / 251 / 421 | 448 / 327 / 550 ms | 197 / 275 / 406 ms | 1.2–2.3× |
| 4K | 21 / 251 / 421 | 988 / 810 / 1275 ms | 598 / 637 / 1028 ms | 1.2–1.7× |

Loading over a simulated 50 Mbit/s, 40 ms link, gzipped: the first picture
went from 5.6 s to about 0.25 s, and the full download from 5.6 s to 4.1 s.

CPU preparation and upload take 3–5 ms of each frame. Timings here vary between runs
by tens of percent.

Per pass at frame 421 on SwiftShader after the second round, 1080p / 4K: splat
224 / 436 ms, sharp strands 66 / 219, compose 54 / 181, soft strands 137 / 117,
wide glow 7 / 19.

Switching to the smooth lines (`docs/smooth-lines.md`) cut the points by 90 %. Timed
against the version before, median of `tests/speed/compare.mjs`: 960×540 141 →
61 ms, 1080p 367 → 238 ms, 4K 872 → 581 ms, JavaScript 3.8 → 2.5 ms. Not measured
on a real GPU.

**On a real GPU** (Apple M5, macOS 27.3, Chrome 159), GPU time per content frame
during playback, five readings each: median 13.2 ms at 1080p (highest 16.1)
and 14.8 ms at 4K (highest 18.0), with steady 60 fps page updates. The budget
is 33 ms per content frame (29.97 fps). That was before the second round, which
has not been measured on a real GPU. The version before the first round was not
measured there either.

**On an iPhone 12** (iOS 17, Safari), a picture takes 16–22 ms at 1600×2160 (the
close-up on the story page) and 15–18 ms at 1080p, drawn back to back. A screen
update lasts 17 ms, so a picture drawn in one go made that update late. No single
pass stands out: leaving any one of them out saved at most 4 ms.

So the story page draws each picture over two updates. A picture stays on screen
for two anyway: in the second, `prepare()` does the first half of the next one
(tables, splat, wide glow, soft strands), and when that one is due `present()` does
the rest (sharp strands, haze, compose). `render()` does both at once, and the player
page still uses it. Four rules keep this smooth:

- `prepare()` never touches the canvas. A new size takes effect in `present()`,
  because resizing a canvas clears it.
- While playing, scrolling doesn't draw a picture again, unless the view has become
  wider than the part drawn.
- After the first picture, `warmUp()` has the browser build the blur shaders in
  the background, before the first change of size needs them.
- `preserveDrawingBuffer` is off, so that the browser needn't keep a copy. Read
  the canvas in the same task that drew it.

Scrolling through the page on fast internet (`docs/phone-tests.md`), the live site
once and this version three times, over two sessions:

| | before | after |
|---|---|---|
| opening at 1080p, at rest | 56–59 fps | 60 fps |
| close-up at 1600×2160 | 41–59 fps | 58–60 fps |
| longest gap at the first zoom | 79 ms | 21–32 ms |
| longest gap in the rest of the scroll | 45 ms | 34 ms |

## Known gaps

- **The pictures above are compared with the Python renderer, not the
  trailer.** Against the trailer the player scores 0.9837 at 960×540 (see
  `docs/look-tests.md`), the same as the uncompressed Python render. It scored
  0.9825 with the older, overfit traces (`docs/smooth-lines.md`).
- **Colour management.** The browser shows the canvas as sRGB. The Python
  PNGs are untagged RGB, so they should look the same, but this wasn't
  checked on a colour-managed display.
- **Binned blurs.** Binning plus bilinear upsampling (wide glow, and soft
  strands at 1080p and 4K), and one average `σ_k` for the wide strokes, are
  approximations. They cause the 2-level differences at 4K.
- **Frame rate.** There is no frame interpolation: content steps at
  29.97 fps.
- **Headless crash.** One headless SwiftShader run of the multi-frame check
  crashed the page mid-run, with the target closed. Re-runs passed every
  time, so it looks like a SwiftShader or headless watchdog issue, not a
  bug in the player.
