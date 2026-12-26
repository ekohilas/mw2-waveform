# Phone tests

`tests/phone/` measures the story page in Safari on a real iPhone, rented from
BrowserStack. `tests/speed/` can't do that: it draws in software.

The phone is an iPhone 12 mini if BrowserStack has one, and otherwise an iPhone
12, which has the same chip and a slightly larger screen. On 2026-12-25 there
was no mini.

## When to run it

When a change to `web/` can affect speed on a phone: drawing, resolution,
scrolling, or the size or order of the download. Run it once the change is ready
to judge, on the pull request's preview, not at every step. Each run uses up
testing time, about one to two minutes a page, and BrowserStack's help page says
a free trial has 60 minutes. That is also why it never starts by itself.

## How to run it

On GitHub: Actions, **phone**, *Run workflow*. Or from a shell, here for the
preview of pull request 14:

```
gh api -X POST repos/ekohilas/mw2-waveform/actions/workflows/phone.yaml/dispatches \
  -f ref=main -f 'inputs[pages]=story=https://ekohilas-mw2-waveform-preview-pr-14.surge.sh/'
gh api 'repos/ekohilas/mw2-waveform/actions/workflows/phone.yaml/runs?per_page=1' \
  --jq '.workflow_runs[0] | "\(.id) \(.status) \(.conclusion)"'
gh api repos/ekohilas/mw2-waveform/actions/runs/RUN_ID/jobs --jq '.jobs[0].id'
gh api repos/ekohilas/mw2-waveform/actions/jobs/JOB_ID/logs
```

Wait for the preview to have the commit you mean to measure. The numbers are in
the log and in the run's summary.

| input | |
|---|---|
| `pages` | one or more of the pages below, separated by spaces |
| `network` | a slower connection, such as `3.5g-hspa-plus-good` (7 Mbit/s) or `4g-lte-good` (18 Mbit/s) |
| `rest` | seconds to stay at the top before scrolling |
| `passes` | how many times to scroll through, 24 s each; 2 by default |
| `at` | where to photograph the page, as shares of it scrolled: `0,0.5` is the top and the middle |

| page | what it does |
|---|---|
| `story=URL` | scrolls through the story page |
| `still=URL` | watches it for 60 s from its first picture, without scrolling |
| `look=URL` | photographs it at the places in `at`; the pictures are in the run's `phone-pictures` artifact, and small grey copies in the log |

It needs the repository secrets `BROWSERSTACK_USERNAME` and
`BROWSERSTACK_ACCESS_KEY`, which only workflow runs can read.

## Reading the numbers

- **`fps`** is how often the screen updates; 60 is the most.
- **`pictures/s`** is how many pictures the renderer draws. The animation has 30
  a second. While scrolling, the page may also redraw a picture for the new
  view, so only `still` and `rest` show whether the animation keeps its speed.
- **`worst ms`** is the longest gap between two screen updates. 17 is normal.
- **`canvas`** is the resolution at the end of that part. The line below the
  table lists every change.

- **`After opening the page`** says when the text, the first picture and the
  moving waveform appeared, and when the traces had arrived. The page reports
  the first picture and the start itself, with `performance.mark()`; the other
  two come from the browser. `network` makes the differences visible.

For the rest, the page needs no hooks: `story.mjs` counts the renderer's `drawArrays(POINTS)`
calls, one per picture. If the renderer stops using them, update it.

## How far to trust it

- Nothing fails on slow numbers: compare them with a run of the live site.
- Frame rates repeat well between passes and sessions. They stop at 60, so a
  phone with time to spare hides a slowdown.
- Scrolling is done by script, not by a finger. Low Power Mode and a hot phone
  aren't covered.

## Example: the slow first load, 2026-12-25

At 7 Mbit/s, the preview of pull request 9 showed 9–13 new pictures a second for
about 23 s (measured on an iPhone 15), because the page held the clock until the
21.6 MB of traces had arrived. From commit 6b94c7a it plays the part that has
arrived back and forth, and showed 29–30 from the first five seconds on.
