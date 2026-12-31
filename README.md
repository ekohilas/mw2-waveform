# MW2 Waveform Recreation

Higher-quality code re-creation of the green oscilloscope-style waveform visuals of the
[*Modern Warfare 2* teaser trailer](https://www.youtube.com/watch?v=iXEQTZEizaQ) (time 0:12 to 0:21).

> Unofficial fan project, not affiliated with or endorsed by Activision or
> Infinity Ward. *Modern Warfare* is a trademark of Activision.

## Author's Note

My past self loved these visuals, and always yearned for a future where they could be higher quality.

Today, we're in that future.

I wondered if I could let Claude run overnight, tasked to analyse and re-create the footage using code to ~95% accuracy.

After some attempts, I'm fairly surprised with the result!

That's not to say that there isn't work more that could be done.

I say that because Claude's approach (with unbiased guidance) was to do curve fitting, which it seems like it over-fit.

But what that really means is that this still needs a human element.

There's room to think about:
- How the audio could have contributed to the waveforms
- The code behind the waveforms, such as how they interact, their width, speed, etc.
- The different components, like the base waveform, the foreground waceform, and the ghost figures.

## Results

https://github.com/user-attachments/assets/31d172bf-0020-4b7c-8d95-98a52c842233

| render | command | fine SSIM | score |
|---|---|---|---|
| smooth lines, 1080p, no codec | see `docs/smooth-lines.md` | 0.937 | 0.968 |
| sharper lines, colours and fine lines (current), 960×540 in the player | see `docs/copied-damage.md` | **0.965** | **0.980** |
| one free point per pixel column (overfit, replaced), 1080p, no codec | see `docs/inverse.md` | 0.984 | 0.986 |
| parametric style-only renderer (baseline) | `python -m src.render` | 0.429 | 0.666 |

The older fit scores higher because it copied the 960×540 pictures it is scored
on. In 4K it drew zig-zags, and on detail it had not been fitted to it did worse
than leaving that detail out (`docs/smooth-lines.md`). The video above still
shows the older fit.

Full history, one row per scored commit: `SCORES.md`.

## Rules
- The full source video, extracted frames and audio never get committed
  (`*.mkv`, `*.wav`, `ref/` are gitignored). The only exceptions are
  the two trimmed clips in `reference/`, which hold just the frames being
  re-created: one silent, one with the matching stretch of audio.
  `web/original.mp4` is made from the silent one (`npm run clip`), and the story
  page shows it in a window next to the re-creation.
  Pictures in reports about a pull request may show parts of those same frames.
  They live on the `report-pictures` branch, which never merges into `main`
  (`docs/agents/pull-request-reports.md`).
- The fitted traces in `out/traces/` (vector strands, haze grids, per-frame
  look) are committed and may be distributed, e.g. shipped to a browser
  player. They are regenerated from a local copy of the source by
  `tools/trace/smooth.py`. Other derived data in `out/` (extracted audio,
  renders) stays gitignored.

## Setup
```
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt   # torch 2.8 works on Python 3.9 (MPS)
tools/extract_ref.sh            # reference/teaser-waveform.mp4 -> ref/frames/0000..0539.png (960x540)
# only the audio scripts need the full source .mkv, in the repo root
```

## Reproduce
```
.venv/bin/python -m tools.trace.smooth --all --jobs 4     # fit all 270 drawings -> out/traces/ (~4 h on 4 CPU cores)
.venv/bin/python -m tools.trace.heldout                   # check them on detail the fit never saw
.venv/bin/python -m src.traces --score                    # 1080p -> out/traces.mp4 (~1 min), then score
.venv/bin/python -m src.traces --scale 4 --codec libsvtav1 --out out/traces_4k_av1.mp4   # 4K AV1 (~2.5 min)
.venv/bin/python -m src.traces --still 251                # one frame -> out/trace_still_0251.png
```
An interrupted fit goes on with `--skip-done`.

Live in the browser (WebGL2, see `docs/web-webgl2.md`):
```
python3 -m http.server 8000   # story: http://localhost:8000/web/   player: http://localhost:8000/web/webgl2/
```

## Scoring
```
.venv/bin/python tools/score.py out/traces.mp4
```
Compared at 960x540 (the source is 720p). Four per-frame metrics, all
normalised so an all-black render earns ~0 credit: lit-region SSIM ("fine
SSIM"), lit-region blurred SSIM, blurred colour difference, column-energy
profile. `score` is their mean. Target: fine SSIM 0.95.

Calibration baselines:
| render | score |
|---|---|
| all black | 0.09 |
| flat green line | 0.22 |
| the reference itself shifted by 1 s (right style, wrong timing) | 0.46 |
| the reference itself re-encoded with x264 | 0.975 |
| the same with encoder level compensation (`Mp4Writer(compensate=True)`) | 0.993 |

## Docs
| doc | contents |
|---|---|
| `docs/analysis.md` | measured spec of the look: line profile, colour model, timing (29.97 fps content, each image held 2 frames), events |
| `docs/renderer.md` | the parametric style-only renderer (`src/render.py`) and its scene format |
| `docs/audio.md` | why the waveform is **not** driven by the trailer's audio; the envelope prior it does give |
| `docs/smooth-lines.md` | the current fit: how the old one overfit, the test that shows it, the simpler model, results, limits |
| `docs/copied-damage.md` | what the drawings had copied from the clip's compression, and the steps that take it out |
| `docs/inverse.md` | the older per-frame inverse rendering: model, loss, fitting, results, limits |
| `docs/web-webgl2.md` | live WebGL2 trace player in the browser: pack format, passes, fidelity vs `src/traces.py`, performance |
| `docs/look-tests.md` | tests that fail when a change alters how the player's animation looks |
| `docs/speed-tests.md` | tests that fail when a change makes the player's animation slower |
| `docs/phone-tests.md` | measuring the story page's speed on a real iPhone |
| `docs/offline.md` | how the site is saved for offline, and how it updates |

## Layout
| path | role |
|---|---|
| `reference/` | the original footage, trimmed to the 540 frames used, and how its frames map to the player's |
| `src/traces.py` | trace model shared by fitter and renderer; renders `out/traces/` to video |
| `src/encode.py` | ffmpeg sinks: H.264 or 10-bit SVT-AV1, BT.709 tv-range, optional level compensation; PNG dirs |
| `src/render.py`, `waveform.py`, `frame.py`, `raster.py`, `events.py`, `params/` | parametric renderer |
| `src/fit/` | fitting tools for the parametric renderer |
| `tools/trace/` | fitters (`smooth.py`, then `finish.py`, `detail.py`, `relight.py` and `recolour.py`, current; `falsebrown.py`, `noise.py`, `tidy.py`, `knots.py` and `evencolour.py` take out what the compression left and add light that is missing; `fit.py`, older), check on hidden parts and fine detail (`heldout.py`), torch metrics (validated against the scorer), pipeline check |
| `tools/analysis/`, `tools/audio/` | measurement scripts behind `docs/analysis.md` and `docs/audio.md` |
| `tools/score.py`, `tools/extract_ref.sh` | scorer and reference extraction |
| `web/index.html`, `web/stages.js`, `web/loading.js`, `web/footage.js`, `web/headings.js` | the site's front page: scrolling story of how it was made, over the live waveform |
| `web/wallpaper.js` | the wallpaper offered at the end of the story, drawn in the browser at the size of the visitor's screen; its small preview, `web/wallpaper.jpg`, comes from `npm run still` |
| `web/webgl2/`, `tools/web/` | WebGL2 trace player; trace packer, headless check and comparison scripts |
| `tests/look/` | look tests for the player (`npm run test:look`) and their reference pictures |
| `tests/speed/`, `tests/lib/` | speed tests for the player (`npm run test:speed`) and the harness that opens it |

## Known issues
- The faintest wisps are missing, the hottest spots are pale green instead of
  white, and some thick strokes have softer edges than in the clip (`docs/smooth-lines.md`).
- Each drawing is fitted on its own, so the traces don't say how a line moves.
- The level compensation was measured for 8-bit x264; the 10-bit AV1 render
  loses ~0.005 colour against the 1080p H.264 one.
- That compensation depends on the ffmpeg build: on another machine (Linux) the
  older traces scored 0.959 as H.264 instead of 0.985, so compare H.264 scores
  only between renders made on the same machine.
