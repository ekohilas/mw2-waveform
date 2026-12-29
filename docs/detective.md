# The story page as a detective case

A prototype of one story angle. `web/index.html` holds the captions, `web/detective.js` the camera
and what is drawn on the clip in each scene, and `web/case/` the pictures and measurements.

Every claim about how the clip was made carries a stamp: *measured*, *best guess*, *on record*
(the makers said it) or *spotted / judged by eye* (a person did).

| clue | stamp | source |
|---|---|---|
| Loud moments make busy pictures (r = 0.88) | measured | `docs/audio.md` |
| The soundtrack's shape doesn't fit the lines | measured | `docs/audio.md` |
| Every fifth step of the ding is missing | measured | `docs/layers.md` (PR 15) |
| It was sped up to 125 % | guess | the same |
| The ghost is a walking person | guess | the same |
| It pulses about every 0.35 s | measured | the same |
| "Revealed and formed by the audio line" | on record | [Stash 57](https://www.stashmedia.tv/pdfs/stash_57_book_web.pdf), 57.16 |
| Compression turns green lines brown | measured | PR 38, with x264, not the clip's own encoder |
| The clip's brown comes from that | guess | the same. The fix is not merged, and the page doesn't say it is |
| Likeness 0.98 (0.9825), then 0.96 (0.9624) | measured | PR 12, `docs/look-tests.md` |

`web/case/evidence.js` was measured from `reference/`:

* `loud` and `busy`: log RMS of 200 ms of sound, and the light more than 11 px from the middle line.
  They correlate at 0.87 here; `docs/audio.md` has 0.88 with its own definition of activity.
* `sound`: 60 ms of the soundtrack around drawing 100, low-passed. An illustration: the search
  over all lengths and offsets is in `docs/audio.md`.
* `outlines`: the top edge of the audio-line layer (PR 15) in drawings 202, 210 and 222.

The colour chips in clue 4 are the average colour of the arch's left side in drawing 203, made equally bright.
`copy-jagged.webp` and `copy-soft.webp` are drawing 125 before and after PR 12, over their exact place.
