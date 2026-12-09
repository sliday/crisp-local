#!/bin/sh
# All audio is synthetic; negative tests terminate before permission/stream creation.
set -eu
exe=./.build/crisp-audio
tmp=$(mktemp -d "${TMPDIR:-/tmp}/crisp-audio-test.XXXXXXXX"); trap 'rm -rf "$tmp"' EXIT
"$exe" self-test
"$exe" list > "$tmp/devices.json"
/usr/bin/ruby -rjson -e 'd=JSON.parse(File.read(ARGV[0])); abort "bad device list" unless d.is_a?(Array) && d.all?{|x| x["uid"].is_a?(String) && x["inputChannels"].is_a?(Integer)}; puts "PASS: enumerated #{d.size} devices without opening streams"' "$tmp/devices.json"
reject() { if "$@" >"$tmp/reject" 2>&1; then echo 'Expected rejection' >&2; exit 1; fi; }
reject "$exe" record --mic mock --out "$tmp/record"
grep -q -- '--consent' "$tmp/reject"
reject "$exe" record --consent --mic duplicate --return duplicate --out "$tmp/record"
grep -q 'duplicate' "$tmp/reject"
reject "$exe" record --consent --mic not-a-real-UID --out "$tmp/record"
grep -q 'No usable input' "$tmp/reject"
reject "$exe" record --consent --mic mock --out "$tmp/record" --seconds 0
grep -q '1..14400' "$tmp/reject"; test ! -e "$tmp/record"
printf '%s\n' 'PASS: consent, distinct UID, missing UID, and duration guards before permission request'
