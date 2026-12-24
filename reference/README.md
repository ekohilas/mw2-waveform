# Reference clip

`teaser-waveform.mp4` is the original footage that this project re-creates: the
[*Modern Warfare 2* teaser trailer](https://www.youtube.com/watch?v=iXEQTZEizaQ)
from 12.012 s to 21.004 s. 1280x720, 540 frames at 60000/1001 fps, no audio.

It is the trailer's own H.264 stream, copied rather than re-encoded, so every
decoded frame is bit-identical to the source.

## Which clip frame matches which player frame

The clip holds each of the 270 drawings for two frames: frames 0-1, 2-3, ...
The player and `out/traces/` start one frame later, because they show the first
drawing for three frames (0-2) and the last for one (539).

| from | clip frame |
|---|---|
| player / render / `ref/frames` frame `i` | `max(i - 1, 0)` |
| trace `out/traces/c<c>.npz` (`c` odd) | `c - 1` (and its repeat, `c`) |

`tools/extract_ref.sh` applies this shift, so `ref/frames/<i>.png` can be
compared with player frame `i` directly.

## Decoding

H.264 can only be cut at a keyframe, so the file also carries the 60 frames
before the clip, hidden by an MP4 edit list. ffmpeg and browsers skip them.
A tool that ignores edit lists would report 600 frames; drop its first 60.

## How it was made

```
ffmpeg -ss 12 -i trailer.mkv -t 9 -an -c copy -map_metadata -1 \
  -bsf:v "setts=time_base=1/60000:pts=(round((PTS+12000)*60/1001)-720)*1001:dts=(N-61)*1001" \
  -video_track_timescale 60000 -movflags +faststart reference/teaser-waveform.mp4
```

The footage is Activision's and is not covered by this repository's licences.
