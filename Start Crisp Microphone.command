#!/bin/bash
set -eu
cd "$(dirname "$0")"
live=./audio/live-mic/live-mic
alias_bin=./audio/live-mic/.build/crisp-mic-alias
"$live" --backend werman check --mic auto --sink BlackHole2ch_UID
make -s -C audio/live-mic .build/crisp-mic-alias
printf '\nIMPORTANT DEVICE ROUTING:\n  • Meet Microphone: Crisp Microphone (only while LIVE below)\n  • Meet Speaker:    Physical headphones or MacBook speakers (NEVER Crisp Microphone or BlackHole!)\n\nUses your automatic macOS default physical microphone -> Werman filter -> BlackHole 2ch with a live signal meter. Meet mute does not stop this helper. Press Control-C here to stop it and automatically remove Crisp Microphone from Meet.\n\nPress Return to turn on your filtered mic, or Control-C to cancel: '
read -r _
cleanup() {
  "$alias_bin" remove >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
"$alias_bin" ensure
"$live" --backend werman run --mic auto --sink BlackHole2ch_UID --consent
