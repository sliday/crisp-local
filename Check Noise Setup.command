#!/bin/bash
# Read-only metadata inspection. Does not open a microphone or change audio settings.
set -eu
cd "$(dirname "$0")"
printf '\nCrisp Local: live noise suppression preflight (no recording)\n\n'
./audio/live-mic/live-mic list
printf '\nSelect a physical input whose physicalInput48k is true. To clean OUTGOING audio, virtualSinkCandidate must be true on BlackHole 2ch. If absent, the full two-sided requirement is NOT ready. See NOISE.md and audio/live-mic/README.md.\n'

printf '\nWerman v1.22 filter availability:\n'
if [ -s extension/dsp/werman.wasm ]; then echo 'Browser: bundled Werman available. Reload extension before recording.'; else echo 'Browser: Werman missing. Restore source package or rebuild; use Classic intentionally.'; fi
if [ -x audio/live-mic/.build/werman/live-mic ]; then echo 'Native: Werman helper built; select --backend werman when running it.'; else echo 'Native: run make -C audio/live-mic werman to build from the bundled source.'; fi
