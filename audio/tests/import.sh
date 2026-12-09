#!/bin/sh
# Requires the sibling Crisp importer, Node 22+, and ffmpeg / ffprobe.
set -eu
# Preserve the caller-selected Node before adding the Homebrew FFmpeg paths.
export CRISP_NODE="${CRISP_NODE:-$(command -v node)}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/crisp-native-ingest.XXXXXXXX"); trap 'rm -rf "$tmp"' EXIT
export CRISP_HOME="$tmp/test-brainless-store"
mkdir "$tmp/native sample"
n="$tmp/native sample"
ffmpeg -nostdin -loglevel error -f lavfi -i 'sine=frequency=340:duration=1:sample_rate=16000' "$n/mic.wav"
ffmpeg -nostdin -loglevel error -f lavfi -i 'sine=frequency=660:duration=1:sample_rate=16000' "$n/remote.wav"
printf '%s' '{"schema":1,"status":"complete","tracks":[{"file":"mic.wav","frames":16000,"peakAmplitude":0.125,"firstBufferHostNs":512345678900},{"file":"remote.wav","frames":16000,"peakAmplitude":0.125,"firstBufferHostNs":512545678900}]}' > "$n/session.json"
touch "$n/INCOMPLETE"; if ./import-session "$n" 'Mock' >"$tmp/log" 2>&1; then exit 1; fi; grep -q 'Refusing incomplete' "$tmp/log"; rm "$n/INCOMPLETE"
./import-session "$n" 'Mock' > "$tmp/log"
d=$(find "$CRISP_HOME/sessions" -mindepth 1 -maxdepth 1 -type d); test -f "$d/remote.wav"; test -f "$d/me.wav"
test "$(ffprobe -v error -select_streams a:0 -show_entries stream=duration_ts -of default=nk=1:nw=1 "$d/remote.wav")" = 19200
test "$(ffprobe -v error -select_streams a:0 -show_entries stream=duration_ts -of default=nk=1:nw=1 "$d/me.wav")" = 16000
printf '%s\n' 'PASS: rejected incomplete capture; correctly imported two synthetic native WAVs, aligning a 200ms offset.'
