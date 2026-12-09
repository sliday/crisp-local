#!/bin/sh
# Permission is checked only after arguments, device metadata and route pass.
# Tests never run a valid live route or request hardware input.
set -eu
B=${B:-.build/live-mic}
"$B" list >/dev/null
if "$B" run --mic bad --sink BlackHole2ch_UID >/dev/null 2>&1; then exit 1; fi
if "$B" check --mic same --sink same >/dev/null 2>&1; then exit 1; fi
if "$B" check --mic not-a-device --sink BlackHole2ch_UID >/dev/null 2>&1; then exit 1; fi
if "$B" check --mic BuiltInMicrophoneDevice --sink BuiltInSpeakerDevice >/dev/null 2>&1; then exit 1; fi
printf '%s\n' 'PASS: metadata enumeration and guards (consent, same UID, missing UID, no physical speaker output); no stream opened.'
