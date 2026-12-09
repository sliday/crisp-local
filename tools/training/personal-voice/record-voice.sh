#!/usr/bin/env bash
# Guided CLI script for recording 3-5 minutes of clean personal voice (48 kHz mono WAV)
# for Crisp Local Personal-Voice BVC ("Delete everyone except Me").
# Never auto-records unless run interactively or passed --yes.

set -euo pipefail

OUT_FILE="data/my_voice_48k.wav"
DURATION=240
DEVICE="0"
LIST_DEVICES=0
CHECK_ONLY=""
AUTO_YES=0

usage() {
  cat <<'EOF'
Usage: ./record-voice.sh [options]

Guided 3-5 minute clean voice enrollment recorder (48 kHz, mono, 16-bit PCM WAV)
with automatic level, clipping, silence, and noise-floor verification.

Options:
  --out <path>          Output WAV path (default: data/my_voice_48k.wav)
  --duration <seconds>  Target duration in seconds (default: 240; recommended 180-300)
  --device <index>      macOS AVFoundation audio input device index (default: 0)
  --list-devices        List available macOS audio input devices and exit
  --check-only <wav>    Run quality/silence/level checks on an existing WAV without recording
  --yes                 Skip interactive Enter prompt before recording (still requires explicit flag)
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT_FILE="$2"; shift 2 ;;
    --duration) DURATION="$2"; shift 2 ;;
    --device) DEVICE="$2"; shift 2 ;;
    --list-devices) LIST_DEVICES=1; shift ;;
    --check-only) CHECK_ONLY="$2"; shift 2 ;;
    --yes) AUTO_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ERROR: ffmpeg is required. Install via: brew install ffmpeg" >&2
  exit 1
fi

if [[ "$LIST_DEVICES" -eq 1 ]]; then
  echo "Available macOS AVFoundation audio input devices:"
  ffmpeg -hide_banner -f avfoundation -list_devices true -i "" 2>&1 | awk '/AVFoundation audio devices:/,0'
  exit 0
fi

verify_wav() {
  local wav_path="$1"
  if [[ ! -f "$wav_path" ]]; then
    echo "ERROR: WAV file not found: $wav_path" >&2
    exit 1
  fi

  python3 - "$wav_path" <<'PY'
import math, sys, wave, struct

path = sys.argv[1]
with wave.open(path, "rb") as w:
    ch = w.getnchannels()
    sr = w.getframerate()
    sw = w.getsampwidth()
    n = w.getnframes()
    raw = w.readframes(n)

dur = n / max(sr, 1)
print(f"\n=== Recording Quality Report: {path} ===")
print(f"Format:       {sr} Hz | {ch} ch | {sw * 8}-bit PCM | {dur:.1f} s ({dur/60:.2f} min)")

errors = []
warnings = []
if sr != 48000:
    warnings.append(f"Sample rate is {sr} Hz (expected 48000 Hz; mix_dataset.py will resample).")
if ch != 1:
    warnings.append(f"Channel count is {ch} (expected mono 1 ch).")
if dur < 10.0:
    errors.append(f"Recording too short ({dur:.1f}s). Record at least 180s (3 min) for strong speaker lock.")
elif dur < 150.0:
    warnings.append(f"Recording is {dur:.1f}s. 180-300s (3-5 min) is recommended for best personal BVC generalization.")

if sw == 2 and n > 0:
    samples = struct.unpack(f"<{n * ch}h", raw)
    if ch > 1:
        samples = samples[::ch]
    scale = 1.0 / 32768.0
    frame_len = max(1, int(sr * 0.05))  # 50 ms frames
    frame_rms = []
    peak = 0.0
    clipped = 0
    total_sq = 0.0
    for i in range(0, len(samples) - frame_len + 1, frame_len):
        sq = 0.0
        for s in samples[i : i + frame_len]:
            v = s * scale
            av = abs(v)
            if av > peak:
                peak = av
            if av >= 0.995:
                clipped += 1
            sq += v * v
        total_sq += sq
        frame_rms.append(math.sqrt(sq / frame_len))

    overall_rms = math.sqrt(total_sq / max(1, len(frame_rms) * frame_len))
    sorted_rms = sorted(frame_rms)
    noise_floor = sorted_rms[max(0, int(len(sorted_rms) * 0.10))]
    active_frames = [r for r in frame_rms if r > 10 ** (-35.0 / 20.0)]
    active_ratio = len(active_frames) / max(1, len(frame_rms))
    active_rms = (
        math.sqrt(sum(r * r for r in active_frames) / len(active_frames))
        if active_frames
        else 1e-7
    )

    def db(x):
        return 20.0 * math.log10(max(x, 1e-7))

    clip_pct = 100.0 * clipped / max(1, len(samples))
    print(f"Overall RMS:  {db(overall_rms):6.1f} dBFS")
    print(f"Active RMS:   {db(active_rms):6.1f} dBFS  (target: -24 to -12 dBFS)")
    print(f"Peak level:   {db(peak):6.1f} dBFS  (clipped: {clip_pct:.3f}%)")
    print(f"Noise floor:  {db(noise_floor):6.1f} dBFS  (quietest 10% frames; target < -45 dBFS)")
    print(f"Active voice: {active_ratio * 100:5.1f}%     (target: 45% - 90%)")

    if active_ratio < 0.20:
        errors.append(f"Too much silence ({(1 - active_ratio) * 100:.1f}% silent). Check mic input / device index.")
    elif active_ratio < 0.40:
        warnings.append(f"Low speech activity ({active_ratio * 100:.1f}%). Consider speaking more continuously.")

    if db(active_rms) < -34.0:
        errors.append(f"Voice level too quiet ({db(active_rms):.1f} dBFS). Move closer to mic or raise input gain.")
    elif db(active_rms) > -6.0:
        warnings.append(f"Voice level very hot ({db(active_rms):.1f} dBFS). Lower mic gain slightly.")

    if clip_pct > 0.2:
        warnings.append(f"Clipping detected ({clip_pct:.2f}% samples >= -0.04 dBFS). Lower input gain.")
    if db(noise_floor) > -38.0:
        warnings.append(f"High room noise floor ({db(noise_floor):.1f} dBFS). Record in a quieter room if possible.")
else:
    warnings.append("Skipping PCM amplitude stats (non-16-bit WAV).")

if warnings:
    print("\nWarnings:")
    for msg in warnings:
        print(f"  [WARN] {msg}")
if errors:
    print("\nFAILED CHECKS:")
    for msg in errors:
        print(f"  [FAIL] {msg}")
    sys.exit(1)

print("\nPASS: Recording passed silence, level, and clipping checks.")
PY
}

if [[ -n "$CHECK_ONLY" ]]; then
  verify_wav "$CHECK_ONLY"
  exit 0
fi

# Safety guard: refuse to auto-record in non-interactive shells without --yes
if [[ ! -t 0 && "$AUTO_YES" -ne 1 ]]; then
  echo "ERROR: Refusing to record in a non-interactive shell without --yes." >&2
  echo "Use --check-only <wav> to validate an existing recording, or run interactively." >&2
  exit 1
fi

mkdir -p "$(dirname "$OUT_FILE")"

cat <<EOF
=====================================================================
  Crisp Local — Personal-Voice BVC Enrollment Recorder
=====================================================================
Target file:  $OUT_FILE
Format:       48 kHz mono 16-bit PCM WAV
Duration:     ${DURATION}s (~$((DURATION / 60)) min)
Input device: AVFoundation :${DEVICE}  (run --list-devices to verify)

Tips for best "Delete everyone except Me" accuracy:
  1. Sit at your normal desk/call distance using your real work mic.
  2. Close windows, pause fans/music, and record alone in a quiet room.
  3. Vary your delivery: normal call tone, energetic explanations,
     numbers/acronyms, softer/whispered remarks, and brief pauses.

Sample reading script (keep speaking naturally until timer ends):
  - "Good morning everyone, let's jump into today's architecture review.
     I want to walk through latency budgets, audio pipelines, and the
     Q4 roadmap before we open it up for questions."
  - "Quick numbers check: forty-eight kilohertz, ten millisecond frame
     hop, under five milliseconds inference on Apple Silicon."
  - "Wait, let me double-check that commit... yeah, that looks solid.
     Ship it behind a feature flag and monitor error rates for an hour."
  - Speak freely for the remaining time: explain your current project,
    read emails aloud, count 1 to 50, ask natural questions ("Can you
    hear me clearly? Could you share your screen?"), and include a few
    quiet/soft sentences so the model preserves your whisper voice too.
=====================================================================
EOF

if [[ "$AUTO_YES" -ne 1 ]]; then
  read -r -p "Press ENTER to start recording (Ctrl+C early to stop & save)... "
fi

echo "Recording for ${DURATION}s from device :${DEVICE} -> ${OUT_FILE} ..."
# Allow Ctrl+C to cleanly finalize WAV header via ffmpeg
set +e
ffmpeg -y -loglevel warning -stats \
  -f avfoundation -i ":${DEVICE}" \
  -t "$DURATION" -ac 1 -ar 48000 -sample_fmt s16 "$OUT_FILE"
FFMPEG_RC=$?
set -e

if [[ ! -s "$OUT_FILE" ]]; then
  echo "ERROR: Recording failed (ffmpeg exit $FFMPEG_RC) and no audio was saved." >&2
  exit 1
fi

verify_wav "$OUT_FILE"
echo ""
echo "Next step: generate paired training data with:"
echo "  python3 tools/training/personal-voice/mix_dataset.py --target-wav \"$OUT_FILE\" --out-dir data/personal-bvc-dataset"
