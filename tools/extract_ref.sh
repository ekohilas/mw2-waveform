#!/usr/bin/env bash
# Extract reference frames from the trimmed clip into ref/frames (gitignored).
# Frames are scaled to the 960x540 scoring resolution. Output frame i is clip
# frame max(i - 1, 0), so that ref/frames/i lines up with frame i of the
# renderers and the player (see reference/README.md).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p ref/frames
ffmpeg -v error -y -i reference/teaser-waveform.mp4 \
  -vf "scale=960:540:flags=area,tpad=start=1:start_mode=clone" -fps_mode passthrough \
  -frames:v 540 -start_number 0 ref/frames/%04d.png
ls ref/frames | wc -l
