#!/usr/bin/env bash
# Make web/calls/: the clips and stills of the story page's five calls. Each is drawn by the
# version of this project it stands for, checked out from git, so nothing in them is staged.
# Takes about 10 minutes without a GPU. Needs ffmpeg, Playwright, and the branch of PR 38.
#
#   tools/web/make_calls.sh [WORK_DIR]
set -euo pipefail
cd "$(dirname "$0")/../.."
work=${1:-$(mktemp -d)} out=web/calls
mkdir -p "$work" "$out"

#        jagged       smooth       sharper  now      PR 38, not merged
declare -A at=([jagged]=332b0fb^1 [smooth]=ac1eb9a^1 [sharper]=ac1eb9a [now]=8bc8e1b [green]=d316831)
draw() {  # version scale first count crop name
  [ -d "$work/$1" ] || git worktree add -q --detach "$work/$1" "${at[$1]}"
  [ -d "$work/$6" ] || node tools/web/render_version.mjs "$work/$1" "$2" "$3" "$4" "$5" "$work/$6"
}
peak=400,170,180,150 net=345,165,180,150 near=430,195,120,100 arch=276,205,72,60 all=0,0,960,540
draw jagged  6 129 32 $peak c1a
draw smooth  6 129 32 $peak c1b
draw sharper 7 129 24 $near c2a
draw smooth  7 129 24 $near c2b
draw sharper 6 433 28 $net  c3a
draw now     6 433 28 $net  c3b
draw now     7 403 4  $arch c5a
draw green   7 403 4  $arch c5b
draw jagged  2.5 1 270 $all y0
draw smooth  2.5 1 270 $all y1
draw sharper 2.5 1 270 $all y2

# What web/footage.js can read: pictures in order, a key frame every second.
x264=(-c:v libx264 -preset slow -profile:v high -pix_fmt yuv420p -bf 0 -refs 1 -g 30 -keyint_min 30 -sc_threshold 0
  -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -map_metadata -1 -movflags +faststart)
rgb=scale=out_color_matrix=bt709:out_range=tv
pair() {  # name upper lower pictures still [rate]: both versions in one picture, there and back
  local rate=${6:-30000/1001}
  ffmpeg -v error -y -framerate $rate -i "$work/$2/%03d.png" -framerate $rate -i "$work/$3/%03d.png" -filter_complex \
    "[0][1]vstack,format=rgb24,split[a][b];[b]reverse,trim=start_frame=1:end_frame=$(($4 - 1)),setpts=N/($rate)/TB[r];[a][r]concat,scale=1080:1800:flags=lanczos,$rgb" \
    -r 30000/1001 "${x264[@]}" -crf 24 "$out/$1.mp4"
  ffmpeg -v error -y -i "$work/$2/$5.png" -i "$work/$3/$5.png" -filter_complex "[0][1]vstack,scale=720:-2" -q:v 4 "$out/$1.jpg"
}
pair smooth c1a c1b 32 006
pair sharp  c2a c2b 24 006
pair rich   c3a c3b 28 004
pair green  c5a c5b 4  001 5000/1001
for i in 0 1 2; do
  ffmpeg -v error -y -framerate 30000/1001 -i "$work/y$i/%03d.png" -vf "$rgb" -r 30000/1001 "${x264[@]}" -crf 27 "$out/yours-$i.mp4" &
done
wait
# The original, until its clip has loaded.
ffmpeg -v error -y -i web/original.mp4 -vf "select=eq(n\,70)" -frames:v 1 -q:v 3 "$out/original.jpg"
ls -l "$out"
