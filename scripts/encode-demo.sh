#!/usr/bin/env bash
# Turns artifacts/demo.webm (scripts/record-demo.ts) into docs/demo.mp4 and a
# smaller docs/demo.gif for the README. Uses ffmpeg from PATH, or from the
# linuxserver/ffmpeg image when there is none.
set -euo pipefail

cd "$(dirname "$0")/.."

if command -v ffmpeg >/dev/null; then
	encode() { ffmpeg -hide_banner -loglevel error -y "$@"; }
else
	encode() {
		docker run --rm -v "$PWD:/w" -w /w linuxserver/ffmpeg:latest \
			-hide_banner -loglevel error -y "$@"
	}
fi

encode -i artifacts/demo.webm \
	-vf "scale=1920:-2:flags=lanczos" \
	-c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart \
	docs/demo.mp4
encode -i artifacts/demo.webm \
	-vf "fps=10,scale=1280:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" \
	docs/demo.gif

ls -lh docs/demo.mp4 docs/demo.gif
