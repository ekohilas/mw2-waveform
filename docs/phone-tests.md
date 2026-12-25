# Phone tests

`tests/phone/` measures the published pages in Safari on a real iPhone, rented
from BrowserStack. `tests/speed/` can't do that: it draws in software.

Run it from GitHub: Actions, **phone**, *Run workflow*. The numbers appear in
the run's summary. It never starts by itself, because each run uses up testing
time: BrowserStack's help page says a free trial has 60 minutes. A page takes
one to two minutes.

| page | what it does |
|---|---|
| `story=URL` | scrolls through a story page twice, 24 s each, and lists the resolutions it draws at |
| `still=URL` | watches a story page for 60 s from its first picture, without scrolling |
| `parts=URL` | runs `webgl2/phonetest.html`, on the PR 9 preview only |

The story page needs no hooks: `story.mjs` counts the renderer's
`drawArrays(POINTS)` calls, one per picture. While scrolling, the page may also
redraw a picture for the new view, so `pictures/s` can exceed 30. With `still`,
30 is full speed.

It needs the repository secrets `BROWSERSTACK_USERNAME` and
`BROWSERSTACK_ACCESS_KEY`. Locally, set them as environment variables and run
`node tests/phone/measure.mjs --check`, which lists the iPhones on offer and
uses no testing time.

## Results, 2026-12-25

PR 9's preview at commit 6cec912:

| phone | connection | scrolling | full ms, 1080p on-screen |
|---|---|---|---|
| iPhone 15, iOS 26 | full speed | 48–60 fps at 1080p | 19, 20, 20 |
| iPhone 15, iOS 26 | 18 Mbit/s | 51–60 fps, 1080p then 540p | – |
| iPhone 13, iOS 17 | full speed | 48–60 fps, 1080p then 540p | – |
| iPhone 12, iOS 17 | full speed | 57–60 fps at 540p | 32 |

At 7 Mbit/s, the iPhone 15 showed 9–13 new pictures a second for about 23 s,
until the traces (21.6 MB) had arrived, and 30 after that. The page holds the
clock while it waits for them. Playing at full speed during the first load takes
about 19 Mbit/s. From commit 6b94c7a, PR 9 plays the part that has arrived back
and forth instead: 29–30 new pictures a second from the first five seconds on,
on the same phone and connection.

## How far to trust it

- **Frame rates repeat well** between two passes and between sessions, but stop
  at 60, so a phone with time to spare hides a slowdown.
- **`full ms` varies more:** 1080p whole took 28, 28 and 20 ms in three runs of
  the same page on an iPhone 15. It shows large changes, not a few percent.
- `phonetest.html`'s split into parts reads about 0 for most passes, so don't
  rely on it here.
- Scrolling is done by script, not by a finger. Low Power Mode and a hot phone
  aren't covered.
