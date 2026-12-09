#!/bin/sh
set -eu
B=./live-speaker
# No test invokes a consented run, even with invalid devices. list/check are metadata-only.
refuse(){ if "$B" "$@" >/dev/null 2>&1; then echo 'guard accepted invalid CLI/metadata' >&2; exit 1; fi; }
refuse run --output BuiltInSpeakerDevice
refuse run --output BuiltInSpeakerDevice --yes
refuse run --consent --output BuiltInSpeakerDevice
refuse check --output BlackHole2ch_UID
refuse check --output BlackHole16ch_UID
refuse check --output app.crisp-local.blackhole2ch.mic
refuse check --output NOT_A_REAL_CRISP_UID
refuse check --output BuiltInMicrophoneDevice
refuse check --output
refuse list --consent
"$B" list | node -e 'const rows=JSON.parse(require("fs").readFileSync(0,"utf8")); if (!Array.isArray(rows) || !rows.length || !rows.every(r=>typeof r.uid==="string" && typeof r.outputSupported==="boolean")) process.exit(1)'
printf '%s\n' 'PASS: metadata JSON and strict CLI/route refusal; no streams opened.'
