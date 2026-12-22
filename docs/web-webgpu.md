# WebGPU port of the trace renderer

`web/webgpu/` renders the fitted traces (`out/traces/`) live in the browser
with WebGPU compute shaders. It reproduces `src/traces.py` (`Canvas`,
`exposure`, `tonemap` and `render_trace`'s uint8 rounding) step for step,
so its frames match the Python renderer to rounding error at any scale.

## Run
```
.venv/bin/python -m tools.web.pack_traces_webgpu      # out/traces/*.npz -> web/data/webgpu/{traces.bin,manifest.json} (76 MB)
python3 -m http.server 8000                    # from the repo root
# open http://localhost:8000/web/webgpu/
```
`web/data/webgpu/` is derived from the local source, like `out/traces/`, so it is
gitignored because of its size; the GitHub Pages build generates it. WebGPU needs a secure context:
`localhost` or https.

The page has play/pause, a frame scrubber and a resolution menu (960×540,
1920×1080, 3840×2160). The strands are vectors, so every resolution is drawn
natively, not upscaled. Query parameters: `?frame=N` sets the start frame,
`?data=URL/` loads packed data from somewhere else, and `?nopresent=1` runs
compute and readback without drawing to the canvas (see "Headless" below).
Without WebGPU, the page says so and stops.

## Data (`tools/web/pack_traces_webgpu.py`)
`traces.bin`, little-endian and 4-byte aligned. Per content frame:
`lens int32[strands]`, `verts float32[verts×4]` (interleaved x, y, b, u in
trace px, full precision) and `haze float32[68×120]`. `manifest.json`
holds each frame's offsets and counts and its look. The look comes from the
per-frame look in the fit's info JSON, otherwise from `look.json` /
`DEFAULT_LOOK`, chosen exactly as `render_trace` chooses it. Python's
float64 scalars (`1/n`, the Gaussian exponent and amplitude coefficients,
the bicubic scale) are rounded to f32 in JS the same way torch rounds them.

## Pipeline (`web/webgpu/renderer.js`, `shaders.js`)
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
* **GPU memory.** About 115 MB at 1080p and 460 MB at 4K, mostly four
  complex `Hp×Wp` buffers. The largest single binding (the 4K
  accumulators, 117 MB) fits WebGPU's default 128 MB
  `maxStorageBufferBindingSize`.

## Exactness
`tools/web/check_webgpu.js` serves the repo, renders frames in headless
Chromium and writes raw RGBA to `out/webgpu/`. `tools/web/compare.py`
compares them with `python -m src.traces --still N` (torch 2.16.0 on CPU, the
same `.npz` files). It reports per-channel uint8 differences and
`tools/score.py`'s frame metrics, with Python as the reference and both
area-downscaled to 960×540. The `ref/` trailer frames aren't used.

```
.venv/bin/python -m src.traces --cpu --still 251          # (repeat per frame; --scale 1/4 for other sizes)
node tools/web/check_webgpu.js --scale 2 21 101 251 345 421
.venv/bin/python -m tools.web.compare --scale 2 21 101 251 345 421
```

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

| size | per content frame (render + GPU wait) |
|---|---|
| 960×540 | ~1.0 s (mean of 270 frames: 1.03 s) |
| 1920×1080 | 4.3–6.8 s |
| 3840×2160 | ~27 s |

At 960×540, timing each stage separately showed each 2D FFT taking about
220 ms of the ~0.93 s, with the splat at 40 ms. The four 2D FFTs over a
2.4M-element (1080p) complex grid dominate. On a discrete GPU the same
work is a few tens of MFLOP, so real-time 1080p (one new content frame
every 33 ms) is plausible, but it has **not been measured**. If a real GPU
turns out too slow, real-to-complex FFTs (half the grid) and fusing the
FFT passes in workgroup memory are the obvious next steps.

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
pass is the one part of the page not exercised by the automated check.

## Known gaps
* Canvas presentation and real-GPU frame rates are unverified (see above).
* No fallback renderer: without WebGPU, the page shows a message.
* The whole 76 MB `traces.bin` downloads before the first frame. Range
  requests per frame, or a quantised variant, would cut the wait.
  Quantising gives up exactness.
* Each content frame re-uploads its vertices and re-runs the FFTs. The
  60 fps output simply holds each content frame for 2 frames, as the
  video does.
