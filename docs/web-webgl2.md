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
python3 tools/web/pack_traces.py              # only if out/traces/ changed -> web/data/traces.bin (34 MB, numpy only)
python3 tools/web/pack_traces.py --float32    # optional lossless pack -> web/data/traces_f32.bin (77 MB)
```

`web/data/traces.bin` is committed, so there is no build step. Re-pack and
commit it only when `out/traces/` changes: each version adds about 34 MB to
the history. The rest of `web/data/` is gitignored.

On a push to `main`, `.github/workflows/deploy.yaml` publishes the player to
GitHub Pages at <https://ekohilas.github.io/mw2-waveform/>. The workflows come
from `static-website-template`; only `.github/actions/build` is specific to
this repo. PR previews on surge.sh run only if a `SURGE_TOKEN` secret is set.

Controls: play/pause (or Space), the scrub bar, the ← → keys to step one
frame, a loop checkbox, and a resolution selector (960×540, 1920×1080,
3840×2160). Output runs at 60000/1001 fps, and each content frame is held for
two output frames, as in the video. A content frame is drawn once and the
canvas is reused for its second output frame.

URL options: `?scale=1|2|4`, `?frame=N` (output frame), `?autoplay=1`,
`?data=../data/traces_f32.bin`, `?fast=1` (short small-sigma kernels, see
below), `?fp16=1` (force a half-float splat buffer), `?D=N` (force the bin
factor of the wide glow).

Requirements: WebGL2 with `EXT_color_buffer_float`. With `EXT_float_blend`
the splat buffer is RGBA32F; without it, RGBA16F. GPU memory for the padded
canvas is about 20 MB at 960×540, 78 MB at 1080p and 311 MB at 4K
(32 bytes per padded pixel).

## Pack format (`tools/web/pack_traces.py`)

The file is a header, a JSON index, then one blob per content frame:
- **lens:** u32 strand lengths.
- **x, y:** u16 of `(v + 48) · 64`, so 1/64 trace px. The largest error over
  the clip is 0.0078 px.
- **b:** u16 of `b / 3`.
- **u:** u8 of `u / 2`.
- **haze:** a 68×120 f16 grid.

The index holds each frame's look (`sigma`, `A`, `soft_sigma`, `offset`,
`haze_rgb`). The pack is 34.2 MB, or 26.9 MB with gzip -9; the f32 pack is
76.6 MB. `python -m http.server` sends neither compressed, so a real host
should serve them with gzip or Brotli. Deltas or entropy coding of x (about
one vertex per column) would shrink the pack further. That hasn't been done.

## Rendering (`web/webgl2/renderer.js`)

All full-size buffers have the size of the Python `Canvas` padded canvas:
pad `ceil(24.32 s)`, rounded up to the next 2·3·5 FFT size. That way pixel
geometry and the FFT's wrap-around periods are the same as in Python.

1. **Strand samples on the GPU.** Each content frame, the CPU computes the
   PCHIP tangents and the per-segment sample counts,
   `n = ceil(1.3 · chord / 0.5 render px)`. That's O(vertices), 1–2 ms. It
   uploads them as vertex and segment tables. One `POINTS` draw issues a
   vertex per arc-length sample (0.13–1.9 M). The vertex shader finds its
   segment from `gl_VertexID` by binary search and evaluates the Hermite
   curve, `|dp/dt|`, `b·ds` and the width split, in float32 as torch does.
2. **Splat.** Each sample is a 2×2 point sprite centred on `floor(p) + 1`.
   The fragment weight is `(1 − |dx|)(1 − |dy|)`, which is exactly the
   bilinear splat, accumulated with additive float blending. The splat
   buffer's r, g and b channels hold width layers 0, 1 and 2.
3. **Wide glow (layer 2, `soft_sigma[1]`, 20–180 trace px).** The layer is
   box-binned by D, a power of 2 with `S / D ≥ 8`. It is blurred on the
   binned grid with a periodic kernel, then bilinearly upsampled. The bin and
   upsample variances (D²/12 + D²/6) are subtracted from the kernel. Python
   also applies the line kernel `σ_k`, under 1 px, after this blur; here it
   is folded into a gain, `Σ_k A_kc n_k`.
4. **Layer 1 pre-blur and line kernel.** Separable passes compute
   `S = L0 + G(soft_sigma[0]) * L1`, then the three `G(σ_k) * S`. When two
   σ_k are equal, which is true for every fitted look (`σ[1] = σ[2]`), they
   share one blur.
5. **Compose.** Crop the pad. Then `E = Σ_k A_kc n_k K_k + gain · wide +
   haze_rgb · haze`, with `n_k = √(2π) s · σ_k s`, the peak normalisation.
   The haze is upsampled with PyTorch's bicubic (A = −0.75, `align_corners`
   false, clamped edges, then clamped ≥ 0). Then
   `255 · (1 − e^−E − offset)`, rounded as Python rounds.

**Kernel taps match the FFT.** Python multiplies the spectrum by
`exp(−2π² S² f²)`. That filter is separable, so each 1-D kernel is the
inverse DFT of that spectrum (`kernels.js`), not a sampled Gaussian. Below
about 1.5 px the spectrum is not band-limited, and the kernel rings with a
`(−1)ⁿ/n²` tail. A tail cut at 4.5σ loses about 0.3 % of the mass per axis.
The first version made lines about 0.6 % darker this way, which cost about
0.005 of colour and energy against Python. The default keeps taps down to
3e-5, which needs about 45 taps for σ = 0.6 px at 1080p. `?fast=1` keeps the
short 4.5σ kernel renormalised to unit sum, which needs 5–8 taps. At 4K,
σ_k ≥ 1.2 px, so the two modes are identical.

## Fidelity vs `src/traces.py`

Checked with `node tools/web/check_webgl2.cjs`, which runs headless Chromium
and reads the canvas back, then `python tools/web/compare_webgl2.py`. The
reference is `render_trace()` of the same output frame at the same scale on
CPU torch. The trailer frames (`ref/`) are not needed and were not used.
Metrics are `tools/score.py`'s `frame_metrics` at 960×540 after an area
downscale, with Python in the reference slot.

Lossless pack (`traces_f32.bin`), default exact kernels:

| scale | frame | max abs diff | mean abs diff | PSNR | fine SSIM | ssim_blur | color | energy |
|---|---|---|---|---|---|---|---|---|
| 960×540 | 21 / 101 / 251 / 345 / 421 | 1 | ≤ 0.001 | 78–83 dB | 1.0000 | 1.0000 | 0.9999 | 0.9999–1.0000 |
| 1080p | same | 1 | ≤ 0.001 | 77–82 dB | 1.0000 | 1.0000 | 0.9998–0.9999 | 0.9999 |
| 4K | same | 1 | ≤ 0.001 | 80–84 dB | 1.0000 | 1.0000 | 0.9999 | 0.9999–1.0000 |

Default quantised pack (`traces.bin`), 1080p:

| frame | max abs diff | mean abs diff | PSNR | fine SSIM | color | energy |
|---|---|---|---|---|---|---|
| 21 | 3 | 0.004 | 71.7 dB | 0.9999 | 0.9996 | 0.9997 |
| 101 | 2 | 0.007 | 69.4 dB | 0.9999 | 0.9997 | 0.9998 |
| 251 | 2 | 0.007 | 69.9 dB | 0.9999 | 0.9997 | 0.9998 |
| 345 | 3 | 0.015 | 66.4 dB | 0.9999 | 0.9996 | 0.9998 |
| 421 | 2 | 0.010 | 68.2 dB | 0.9999 | 0.9996 | 0.9998 |

The quantised pack at 960×540 and 4K gives the same picture: max 2–5, fine
SSIM 0.9999. A half-float splat buffer (`?fp16=1`) changes nothing in these
numbers. `?fast=1` with the quantised pack at 1080p gives max 2–4 and colour
0.9991–0.9997.

Not checked: the other 535 output frames, and any real GPU. Every number
here comes from SwiftShader, so a driver's own float rounding could differ
slightly.

## Performance

**What was measured.** There is no GPU in this container. Chromium falls back
to SwiftShader, software Vulkan on 4 CPU cores, which is orders of magnitude
slower than any real GPU. Measured times per content frame, synced by a 1-px
readback (`--time`, best of 3):

| scale | exact kernels | `?fast=1` | CPU prep + upload |
|---|---|---|---|
| 960×540 | 0.4–0.6 s | 0.18–0.37 s | 1–2 ms |
| 1080p | 1.4–1.6 s | 0.7–1.0 s | 1–2 ms |
| 4K | 3.7–6.0 s | 3.3–6.0 s | 1–2 ms |

Per-pass profile at 4K, frame 421, on SwiftShader: splat 0.5 s, layer-1
pre-blur 4.1 s, line kernel 1.2 s, wide glow 0.05 s, compose 0.36 s.

**Estimates for a real GPU (not measured).** The cost is dominated by texel
fetches in the separable blurs:
- **1080p:** the median frame has a pre-blur radius of 19 and an exact line
  kernel radius of 44. That's about 0.5 G source fetches plus as many tap
  fetches per content frame.
- **4K:** radii 36 and 11, about 1.9 G source fetches plus tap fetches.
- **Other passes:** the splat (up to 1.9 M points) and the compose pass are
  small by comparison.

A desktop GPU doing a few hundred Gtexel/s should take a few ms per content
frame at 1080p and roughly 10–20 ms at 4K. At 4K that sits within the
33 ms budget of a 29.97 fps content frame. Integrated or mobile GPUs may not
hold 4K.

**Ways to speed it up, if needed (not done):**
- Read the taps from uniforms instead of a texture, which halves the fetches.
- Use linear-filtering tap pairs where `OES_texture_float_linear` exists.
- Run the layer-1 pre-blur at half resolution when `soft_sigma[0]·s` is
  large.

## Known gaps

- **Fidelity is against the Python renderer, not the trailer.** The player
  has not been scored against `ref/` (not available here). It should match
  the trailer as well as the uncompressed Python render does: fit fine SSIM
  0.984 over the clip, slightly above `out/traces.mp4`, because there is no
  codec and no YUV level shift (`Mp4Writer(compensate=True)` existed only
  to undo that shift). Canvas output is raw RGB.
- **Colour management.** The browser shows the canvas as sRGB. The Python
  PNGs are untagged RGB, so they should look the same, but this wasn't
  checked on a colour-managed display.
- **Layer-2 approximation.** Binning plus bilinear upsampling, and skipping
  `σ_k` on that layer, are approximations. Forcing `?D=1` (full-resolution
  periodic blur) gave identical metrics on frames 21 and 101.
- **Frame rate.** There is no frame interpolation: content steps at
  29.97 fps.
- **Headless crash.** One headless SwiftShader run of the multi-frame check
  crashed the page mid-run, with the target closed. Re-runs passed every
  time, so it looks like a SwiftShader or headless watchdog issue, not a
  bug in the player.
