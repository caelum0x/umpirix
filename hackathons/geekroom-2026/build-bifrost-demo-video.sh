#!/usr/bin/env bash
# Build hackathons/geekroom-2026/demo.mp4 (the Bifrost demo) from real
# material only: a real Playwright screen recording of the /leaderboard
# page's Gateway badge (record-bifrost-demo.mjs -> bifrost-demo-raw.webm)
# plus plain typographic/code-rendered stat cards (build-bifrost-cards.py)
# showing the real numbers from bifrost-run-results.json. No AI-generated
# footage anywhere, per this repo's video doctrine.
#
# Prerequisites:
#   python3 -m pip install pillow   # card rendering
#   a dev server running + a real bifrost-demo-raw.webm (see
#   record-bifrost-demo.mjs's own header for how to record it)
#
# Usage: run from this directory (hackathons/geekroom-2026/):
#   bash build-bifrost-demo-video.sh
set -euo pipefail
cd "$(dirname "$0")"

python3 build-bifrost-cards.py

BUILD=.bifrost-video-build
CARDS=.bifrost-cards
FPS=25
mkdir -p "$BUILD"

make_card_clip() {
  local img=$1 dur=$2 out=$3
  ffmpeg -y -loop 1 -framerate "$FPS" -t "$dur" -i "$CARDS/$img" \
    -vf "scale=1280:800:force_original_aspect_ratio=decrease,pad=1280:800:(ow-iw)/2:(oh-ih)/2:color=0x0a0a0e,fps=$FPS,format=yuv420p" \
    -c:v libx264 -pix_fmt yuv420p "$BUILD/$out"
}

make_card_clip 01-title.png 4 c01.mp4
make_card_clip 02-setup.png 5 c02.mp4
make_card_clip 03-run.png 5 c03.mp4
make_card_clip 04-fault.png 5 c04.mp4
make_card_clip 05-fallback.png 5 c05.mp4
make_card_clip 06-outro.png 4 c06.mp4

ffmpeg -y -i bifrost-demo-raw.webm -vf "fps=$FPS,format=yuv420p" -c:v libx264 -pix_fmt yuv420p -an "$BUILD/screen.mp4"

cat > "$BUILD/concat.txt" << EOF
file 'c01.mp4'
file 'c02.mp4'
file 'screen.mp4'
file 'c03.mp4'
file 'c04.mp4'
file 'c05.mp4'
file 'c06.mp4'
EOF

ffmpeg -y -f concat -safe 0 -i "$BUILD/concat.txt" -c:v libx264 -pix_fmt yuv420p -r "$FPS" demo.mp4

echo "Wrote demo.mp4 ($(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 demo.mp4)s)"
