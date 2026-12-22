# WebGPU port of the trace renderer

`web/webgpu/` renders the fitted traces (`out/traces/`) live in the browser
with WebGPU compute shaders. It has two renderers:

- **Fast (default).** The WebGL2 player's algorithm on compute shaders:
  spatial blurs on the tiles strands reach. Within 1 level of Python at
  960×540 and 1080p, 2 at 4K, on full-precision data.
- **Exact (`?exact=1`, or the checkbox).** Reproduces `src/traces.py`
  (`Canvas`, `exposure`, `tonemap` and `render_trace`'s uint8 rounding) step
  for step with FFTs, to rounding error at any scale. Slower.

## Run
```
python3 -m http.server 8000                         # from the repo root
# open http://localhost:8000/web/webgpu/
.venv/bin/python -m tools.web.pack_traces_webgpu    # only for exact mode -> web/data/webgpu/{traces.bin,manifest.json} (76 MB)
```
The fast renderer loads the WebGL2 player's committed 34 MB pack
(`web/data/traces.bin`); `?data=full` makes it load the exact one's.
`web/data/webgpu/` is derived from the local source, like `out/traces/`, so it is
gitignored because of its size; the GitHub Pages build generates it. WebGPU needs a secure context:
`localhost` or https.

The page has play/pause, a frame scrubber and a resolution menu (960×540,
1920×1080, 3840×2160). The strands are vectors, so every resolution is drawn
natively, not upscaled. Query parameters: `?frame=N` sets the start frame,
`?data=full|quantised` picks the pack, `?blur=shared|direct` sets how the
fast blurs read their source (see below), and `?nopresent=1` runs compute
and readback without drawing to the canvas (see "Headless" below).
Without WebGPU, the page says so and stops.

## Full-precision data (`tools/web/pack_traces_webgpu.py`)
`traces.bin`, little-endian and 4-byte aligned. Per content frame:
`lens int32[strands]`, `verts float32[verts×4]` (interleaved x, y, b, u in
trace px, full precision) and `haze float32[68×120]`. `manifest.json`
holds each frame's offsets and counts and its look. The look comes from the
per-frame look in the fit's info JSON, otherwise from `look.json` /
`DEFAULT_LOOK`, chosen exactly as `render_trace` chooses it. Python's
float64 scalars (`1/n`, the Gaussian exponent and amplitude coefficients,
the bicubic scale) are rounded to f32 in JS the same way torch rounds them.

## Fast pipeline (`_encodeFast`)
Splatting is shared with the exact renderer. After it, the passes are those of
`docs/web-webgl2.md`: wide glow on a D×D-binned grid, soft strands blurred by
`hypot(soft_sigma[0], σ_k)` and binned when wide, sharp strands blurred by σ_k,
haze upsampled one axis at a time, then compose. The kernels (`kernels.js`) and
tile masks (`tiles.js`) are imported from `web/webgl2/`. What differs:

* **Blur units.** A pass is split into units of 64 pixels along the blur axis
  by 16 lines, one workgroup per line, and only units that strands reach are
  dispatched. Buffers are cleared first, so the rest is 0.
* **Shared reads.** A workgroup loads its line once into workgroup memory, so
  a pixel costs `(64 + 2R) / 64` buffer reads instead of `2R + 1`. Software
  adapters pay more for the barrier than that saves (3.1 s against 1.8 s for
  frame 421 at 1080p on SwiftShader), so they read directly instead. Both
  give the same result. On an Apple M5 the two are too close to rank (see
  Performance).
* **Packed half floats.** Blurred values hold one channel per distinct σ_k,
  two in every fitted look, in one u32.
* **GPU memory.** About 75 MB at 1080p and 300 MB at 4K.

## Exact pipeline (`_encodeExact`, `shaders.js`)
For a content frame at scale `s`, with canvas `H×W = 540s×960s`,
`pad = ceil(3.2·7.6·s)`, and `Hp×Wp` = `_good_size` of the padded size
(1200×2025 at 1080p, 2400×4050 at 4K):

| step | kernel | mirrors |
|---|---|---|
| PCHIP tangents per vertex (strand ends from `lens`) | `SLOPES` | `pchip_slopes` |
| one thread per segment: `n = clamp(ceil(1.3·chord·s/0.5), 1, 4096)` samples at `t = (k+0.5)/n`, Hermite position/derivative, `m = b·ds` split over the 3 width layers by `u`, bilinear splat at `to_px` into the padded canvas | `SPLAT` | `sample_strands` + `splat` |
| fixed point → complex: `Z1 = layer0 + i·layer1`, `Z2 = layer2` | `UNPACK` | — |
| 2D complex FFT (rows, then columns), mixed-radix 2/3/4/5 Stockham, twiddles from a float64 table | `FFT` | `torch.fft.rfft2` |
| split `Z1` into `F(layer0)`, `F(layer1)` by Hermitian symmetry; `Fl = F0 + F1·blur_hat(soft0) + F2·blur_hat(soft1)`; per-channel `K_c = Σ_k A_kc·gauss_hat(σ_k)` on `f² = fftfreq²`; pack `O1 = G_r + i·G_g`, `O2 = G_b` | `SPECTRUM` | `exposure` (spectral part) |
| 2 inverse FFTs: real and imaginary parts give the R, G and B exposures | `FFT` | `irfft2` |
| crop, `/(Hp·Wp)`, bicubic haze (A = −0.75, align_corners=False, clamped taps, `max(·,0)`, tinted), tonemap `255(1−e^(−E)−offset)` clipped, then `uint8(v+0.5)` | `FINAL` | `exposure`, `tonemap`, `render_trace` |
| draw the RGBA8 buffer to the canvas | `PRESENT` | — |

Notes:
* **Splat atomics.** WebGPU only has integer atomics, so masses accumulate
  in i32 fixed point at 2^22 (quantum 2.4e-7, ceiling 512). The fullest
  pixel measured holds mass 10 at 1080p, 32 at 960×540 (full sweep) and
  4.5 at 4K, so the headroom is 16–110×. Integer sums are also order-independent, so a
  frame always renders the same.
* **Two FFTs where torch does five.** Torch does three real forward FFTs
  and three inverse ones. Packing two real fields into one complex FFT
  needs two forward and two inverse 2D FFTs. The convolution is circular
  over the same `Hp×Wp` grid as torch, so wide glows wrap exactly as they
  do in Python. `soft_sigma[1]` reaches ~178 trace px, far beyond the pad.
* **Twiddles from a table.** WGSL `sin`/`cos` are only specified to 2^-11
  absolute error, so the twiddles are computed in float64 in JS and read
  from a table.
* **GPU memory (exact).** About 115 MB at 1080p and 460 MB at 4K, mostly four
  complex `Hp×Wp` buffers. The largest single binding (the 4K
  accumulators, 117 MB) fits WebGPU's default 128 MB
  `maxStorageBufferBindingSize`.

## Fidelity
`tools/web/check_webgpu.js` serves the repo, renders frames in headless
Chromium and writes raw RGBA to `out/webgpu/`. `tools/web/compare.py`
compares them with `python -m src.traces --still N` (torch 2.16.0 on CPU, the
same `.npz` files). It reports per-channel uint8 differences and
`tools/score.py`'s frame metrics, with Python as the reference and both
area-downscaled to 960×540. The `ref/` trailer frames aren't used.

```
.venv/bin/python -m src.traces --cpu --still 251          # (repeat per frame; --scale 1/4 for other sizes)
node tools/web/check_webgpu.js --scale 2 --exact 21 101 251 345 421
.venv/bin/python -m tools.web.compare --scale 2 21 101 251 345 421
```

### Fast renderer
Frames 21, 101, 251, 345 and 421:

| pack | scale | max abs diff | mean abs diff | pixels off by >1 (5 frames) | min fine SSIM |
|---|---|---|---|---|---|
| full | 960×540 | 1 | 0.0020 | 0 | 0.9998 |
| full | 1080p | 1 | 0.0016 | 0 | 0.9999 |
| full | 4K | 2 | 0.0061 | 1129 | 0.9997 |
| quantised (default) | 960×540 | 2 | 0.0077 | 38 | 0.9998 |
| quantised (default) | 1080p | 3 | 0.0089 | 415 | 0.9998 |
| quantised (default) | 4K | 5 | 0.0125 | 5858 | 0.9997 |

Every third content frame (90 in all) at 960×540 on the full pack: max 1,
min fine SSIM 0.9998.

### Exact renderer (`--exact`)
1920×1080 (scale 2):

| frame | max abs diff | mean abs diff | channel values differing | pixels off by >1 | fine SSIM | ssim_blur | color | energy |
|---|---|---|---|---|---|---|---|---|
| 21 | 1 | 1.13e-06 | 0.0001% | 0 | 1.000000 | 1.000000 | 0.999999 | 1.000000 |
| 101 | 1 | 2.57e-06 | 0.0003% | 0 | 1.000000 | 1.000000 | 0.999999 | 0.999999 |
| 251 | 1 | 2.57e-06 | 0.0003% | 0 | 1.000000 | 1.000000 | 0.999999 | 0.999999 |
| 345 | 1 | 3.38e-06 | 0.0003% | 0 | 1.000000 | 1.000000 | 1.000000 | 0.999999 |
| 421 | 1 | 3.22e-06 | 0.0003% | 0 | 1.000000 | 1.000000 | 1.000000 | 1.000000 |

960×540 (frames 21, 251, 345) and 3840×2160 (frames 251, 345) give the
same picture: max |diff| 1 in at most 0.0005% of channel values, and no
pixel off by more than 1.

**Full clip, all 270 content frames at 960×540** (Python from
`python -m src.traces --cpu --scale 1 --out out/py_s1_all`, then
`compare.py --scale 1 --png-dir out/py_s1_all --summary $(seq 1 2 539)`):
max |diff| 1, mean |diff| 1.7e-06, 0.0002% of channel values differ, no
pixel is off by more than 1, and the lowest fine SSIM is 0.999999. The
highest accumulator mass in the sweep is 31.8, 16× below the fixed-point
ceiling of 512.

The off-by-one values are float32 rounding landing on the other side of a
`.5` boundary. Their sources are FMA contraction on the GPU, a different
FFT algorithm from pocketfft, `exp` precision and f32 summation order. No
values differ systematically.

## Performance
Measured here only on Chromium's **SwiftShader** adapter. SwiftShader is a
CPU implementation of WebGPU, on 4 cores in this container, so these
numbers say nothing about real GPUs:

| size | frame | exact | fast | |
|---|---|---|---|---|
| 960×540 | 21 / 251 / 421 | 1756 / 1837 / 1921 ms | 623 / 393 / 503 ms | 2.8–4.7× |
| 1920×1080 | 21 / 421 | 7258 / 7760 ms | 1221 / 1815 ms | 4.3–5.9× |
| 3840×2160 | 21 / 421 | timed out (~27 s when first measured) | 3249 / 3707 ms | about 7× |

Best of 3 per frame (`--time`), render plus GPU wait, one run after another.
The exact renderer spends its time in four 2D FFTs over the whole padded
canvas.

**On a real GPU** (Apple M5, macOS 27.3, Chrome 159), the page's ms/content frame
during playback, median (highest) of five readings. It includes some waiting:

| renderer | 1920×1080 | 3840×2160 |
|---|---|---|
| fast, shared reads (default) | 15.5 (18.1) ms | 19.6 (22.0) ms |
| fast, direct reads | 12.1 (21.4) ms | 21.5 (23.5) ms |
| exact | 24.2 (28.4) ms | 104.7 (114.5) ms |

The budget is 33 ms per content frame (29.97 fps). Only exact at 4K misses it,
with about 8% of page updates late.

## Browser support
WebGPU ships in Chrome and Edge (desktop since 113, Android since 121) and in
Safari 26. Firefox has shipped it on Windows and is rolling it out on other
platforms. Linux Chrome still often needs `chrome://flags` for WebGPU on
real GPUs. Check current support before depending on it. The page needs a
secure context (https or localhost).

### Headless
Playwright's bundled Chromium (headless shell) exposes WebGPU through
SwiftShader with `--enable-unsafe-webgpu --use-webgpu-adapter=swiftshader`,
but only on an http(s) page (`navigator.gpu` is missing on `about:blank`).
In this container, compute, `mapAsync` readback and validation all work.
But calling `getCurrentTexture()` / presenting a WebGPU canvas destroys
the device ("Device was destroyed"), and adding `--use-angle=swiftshader`
or `--enable-features=Vulkan` made the page hang. So the check runs with
`?nopresent=1` and reads the compute output back. The `PRESENT` render
pass is the one part of the page not exercised by the automated check. It does
draw in Chrome on an Apple M5.

## Known gaps
* Only one real GPU has been tried (Apple M5), for speed and drawing, not for
  pixel accuracy.
* No fallback renderer: without WebGPU, the page shows a message.
* The whole pack downloads before the first frame: 34 MB, or 76 MB for exact.
* There is no frame interpolation: each content frame is held for 2 output
  frames, as in the video.
