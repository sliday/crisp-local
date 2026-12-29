<p align="center">
  <img src="docs/hero.png" alt="Crisp Local — 100% On-Device Voice Denoising, Live Accent & Private Meeting Recorder" width="100%" />
</p>

# Crisp Local

**100% on-device bidirectional voice denoising, live English accent clarity, and a bot-free private meeting recorder for macOS (Apple Silicon).**

No cloud audio uploads. No meeting bots joining your calls. No subscriptions. Everything runs natively on your Mac via our MIT CoreAudio HAL driver (`CrispVirtualAudio.driver`, with automatic BlackHole fallback), native Rust DeepFilterNet3 (`0.66 ms/frame`), SwiftUI, Seed-VC (MPS), local Core ML ASR, local Ollama coaching, and an isolated offline `gbrain` archive.

---

## Install with an AI Coding Agent

Point any coding agent (**Claude Code**, **Codex**, **Antigravity**, **Cursor**, etc.) at this repository with this prompt:

```text
Clone https://github.com/sliday/crisp-local into a local folder and install it on this Mac following the "Agent Installation Runbook" in README.md.
Install missing CLI prerequisites (Node 22+, uv, ffmpeg), build and test the native MIT CoreAudio driver, native Rust DeepFilterNet3 engine, native helpers, and Crisp.app, set up optional live accent, register the Chrome/Aside native messaging bridge, run the verification tests, launch Crisp.app, and guide me through installing the audio driver, loading the unpacked extension, and selecting Crisp Microphone / Crisp Speaker in my call app.
```

### Agent Installation Runbook (Deterministic Steps)

> **Platform:** macOS 14+ on Apple Silicon (`arm64`), Xcode Command Line Tools (`xcode-select --install`), Homebrew.  
> **Never** change the user's macOS default audio devices, open a live microphone without consent, or write to a cloud-synced brain.

#### 1. Prerequisites
```bash
# Core toolchain
brew install ffmpeg uv node@22

# Build and verify our MIT CoreAudio virtual audio driver locally (no Homebrew BlackHole needed;
# BlackHole 2ch/16ch remain supported automatically as a fallback if already installed)
make -C audio/driver test

# Optional: local LLM review + offline gbrain archive
brew install ollama oven-sh/bun/bun
ollama pull gemma4:e4b-mlx
```

#### 2. Build Native Audio Helpers, ASR, and Menu Bar App
```bash
# 1. Native CoreAudio virtual mic & speaker helpers + alias tools
make -C audio/live-mic all werman
make -C audio/live-speaker all

# 2. Native DeepFilterNet3 (48 kHz) engine + Rust CoreAudio binary (~0.66 ms/10 ms frame)
./audio/live-df/setup.sh
./audio/live-df/native/build.sh

# 3. Optional: Live English Accent clarity engine (Seed-VC on Apple Silicon MPS)
./audio/live-accent/setup.sh

# 4. Local Swift ASR binary (Parakeet CoreML)
./asr/build

# 5. Native SwiftUI Menu Bar App (Crisp.app)
./apps/CrispMenuBar/build.sh
```

#### 3. Register Browser Extension Bridge & Start Local Receiver
```bash
# Generates an install-specific ECDSA verification key (extension/meet-authority.js)
# and registers NativeMessagingHosts for Aside and Google Chrome
node lib/install-bridge.mjs

# Optional: set your display name for personal coaching sections (default: "Me")
export CRISP_SELF_NAME="Your Name"

# Optional: enable automatic ingestion into isolated local Crisp Private Brain
./bin/crisp settings --auto-ingest on
```

#### 4. Verify Installation (Offline & Hardware Checks)
```bash
# Everything in one command: builds, unit tests, noise benchmarks and live CoreAudio lanes (~3 min).
# Opens no physical microphone or speaker, and skips the live lanes during a call.
./bin/crisp-test                # exit 0 = passed; report in artifacts/test-report.json
./bin/crisp-test --quick        # no benchmarks, no live audio
./bin/crisp-test --only signal  # one job; --list shows the names
./bin/crisp-test --failed       # only what failed in the last run
./bin/crisp-test --soak 3600    # one-hour engine soak
./Crisp.app/Contents/MacOS/Crisp --self-test  # are both call routes ready right now?
```

The individual suites behind it:
```bash
# Full JS / security / extension / review regression suite (204 tests)
node --test extension/tests/*.test.mjs tests/*.test.mjs tests/browser/broker.test.mjs review/test.mjs
node speakers/test-speakers.mjs
/usr/bin/ruby audio/setup/test.rb

# Native HAL driver, Rust DF3, Python DF3, and offline Swift routing checks
make -C audio/driver test
cargo test --manifest-path audio/live-df/native/Cargo.toml --offline
audio/live-df/.venv/bin/python audio/live-df/test_engine.py
./apps/CrispMenuBar/Tests/run.sh

# Full 5-stage CoreAudio + DSP + loopback + zero-crosstalk verification harness (for BlackHole setups)
./bin/crisp-test-audio

# Optional: verify isolated offline gbrain adapter (creates & deletes synthetic temp DB)
./review/smoke

# Check all local binary dependencies
./bin/crisp doctor
```

#### 5. Launch & Final User Steps
```bash
./bin/install-app   # builds, installs /Applications/Crisp.app and restarts it; refuses during a call, or waits with --wait
./bin/install-app --list       # earlier copies; --rollback puts the newest one back
```
The installed app still uses the engines in this folder, so keep the folder in place.

Then guide the user through the **manual GUI steps**:
1. **Install the native MIT audio driver (outside a call):** In `Crisp → Settings (⌘,) → Devices & Routing`, click **Install Crisp Audio Driver…** (or run `./audio/driver/install.sh` in Terminal). Existing BlackHole 2ch/16ch setups continue to work automatically if you skip this step.
2. **Load the unpacked browser extension:** Open `chrome://extensions` (or `aside://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `extension/` folder inside this repo.
3. **Select virtual devices in your call app** (Google Meet, Zoom, Slack):
   - **Microphone:** `Crisp Microphone`
   - **Speaker:** `Crisp Speaker`
   - Keep **macOS System Output / Input** on your real physical headphones or MacBook speakers — `Crisp.app` tracks macOS default device switches (AirPods, Bluetooth headsets, USB mics) automatically in `Auto` mode.

---

## How It Works

### 1. Isolated Dual-Pipe CoreAudio Routing (`-∞ dB` Native / `-120 dB` Zero Crosstalk)
Two completely separate virtual audio buses prevent echo and ensure caller audio never leaks back into your outgoing microphone. `Crisp.app` prefers our MIT-licensed [`CrispVirtualAudio.driver`](audio/driver/README.md) (with hardware Volume/Mute on `Crisp Speaker` and non-default helper endpoints `Crisp Mic Sink` / `Crisp Speaker Tap`) and automatically falls back to BlackHole 2ch / 16ch if absent:

```text
OUTGOING (Microphone)
  Physical Mic (Auto: MacBook / AirPods / Bluetooth 8–96 kHz)
    ──▶ Native Rust DeepFilterNet3 + Near-Field Focus + C¹ AGC (48 kHz, 0.66 ms/frame)
    ──▶ "Crisp Mic Sink" (or BlackHole 2ch) ──▶ "Crisp Microphone" ──▶ Meet / Zoom / Slack

INCOMING (Speaker)
  Meet / Zoom / Slack ──▶ "Crisp Speaker" ──▶ "Crisp Speaker Tap" (or BlackHole 16ch, ch 1–2)
    ──▶ Native Rust DeepFilterNet3 Denoise  OR  Seed-VC Live EN Accent (MPS GPU)
    ──▶ Physical Headphones / Speakers (Auto-follows macOS default)
```

- **Auto-detect live calls & seamless bypass (`Crisp.app`):** Sits idle in your menu bar with ~0% CPU. Process-matched CoreAudio detection wakes the pipelines only when a call app actually opens `Crisp Microphone` or `Crisp Speaker`, shows live 4-second IN/OUT spectrograms, and toggles clean pass-through via `SIGUSR1`/`SIGUSR2` without dropping active calls.
- **Multi-rate Bluetooth support:** Built-in click-free stateful resampler (`8–96 kHz` Float32/Int16/Int32) handles Bluetooth HFP headsets seamlessly without sample-rate dropouts.

### 2. Autoresearch-Tuned Voice Denoising (`audio/live-df/`)
Native arm64 **DeepFilterNet3 (48 kHz)** paired with zero-phase LSNR gating and a smoothed near-field secondary-voice expander (`room-focus`). Optimized across 9 automated benchmark iterations against real public-domain noise clips (ESC-50 / Archive.org):

| Metric | Measured Result |
| --- | --- |
| Real dog bark suppression | **-67.0 dB** |
| Siren suppression | **-70.7 dB** |
| Mechanical keyboard suppression | **-65.4 dB** |
| Distant background speaker suppression | **-24.5 dB** |
| Whisper / quiet-speech continuity loss | **-0.13 dB** |
| Processing cost per 10 ms frame (M4 Max, Rust native) | **0.66 ms** |
| Dual-bus crosstalk (Mic ↔ Speaker loopback) | **-120 dB** (`corr = 1.0000`) |

### 3. Live English Accent Clarity (`audio/live-accent/`)
Optional on-device English accent clarity on Apple Silicon (`Core ML` + `ONNX` + `MPS`):

| Preset | Architecture | Latency | RTF (M4 Max) | Intelligibility (WER) |
| --- | --- | --- | --- | --- |
| `clone-accent` (`crisp-clone-accent`) | **Core ML Parakeet → Kokoro-82M → Seed-VC v2 CFM** | **~0.9–1.5 s post-clause** | `0.72` | **0.0%** (24/24) |
| `fast` (Seed-VC v1) | XLSR-tiny + DiT + HiFT | **~372 ms** | `0.298` | **0.0%** |
| `v2-accent` (Seed-VC v2) | HuBERT-BSQ2048 + CFM + BigVGAN | **~635 ms** | `0.596` | **0.0%** |
| `clarity` (Seed-VC v1) | Whisper-small + DiT + BigVGAN | **~674 ms** | `0.62` | **0.0%** |

Run `./audio/live-accent/setup-clone-accent.sh` (after `./audio/live-accent/setup.sh` and `./asr/build`) to enable studio-quality Kokoro-82M + UK/AU/IE references for Cloned-Voice Accent, or test it directly via **Test Mic** in `Crisp.app`. Also includes training kits for custom **Accent LoRAs** (`tools/training/accent-lora/`) and **Personal-Voice BVC** (`tools/training/personal-voice/`) with zero-overhead weight merging and ONNX opset 17 export.

### 4. Bot-Free Meet Recorder, Local Coaching & Private `gbrain` Archive
- **Consent-first Meet extension (`extension/`):** Captures only real Google Meet WebRTC receivers (authorized via install-specific ECDSA P-256 proofs and strict room/nonce bindings) plus your optional local mic track — never system alerts or other browser tabs.
- **Local post-call pipeline (`lib/pipeline.mjs`):**
  1. Durable chunked upload to `127.0.0.1:47832` (Bearer HMAC pairing via native messaging, `0600` files).
  2. Selectable local ASR (**Parakeet TDT v3 CoreML** or **Whisper `whisper-cli`** `.bin` models) and conservative acoustic speaker clustering (`speakers/`).
  3. Optional local **Ollama transcript cleanup** (`lib/cleanup.mjs`) with selectable installed models and editable prompt/glossary — stores refined `cleanText` alongside immutable verbatim ASR (`text`).
  4. Local Ollama coaching review (`review/process`) anchored verbatim to original ASR timestamps.
  5. Self-contained offline HTML review player (`player.html`) with strict CSP, **`Cleaned | Original`** transcript toggle, inline search, and clickable audio playback.
- **Isolated offline `gbrain` archive (`review/brain.mjs`):**
  - Toggle **Auto-ingest to gbrain** directly from `Crisp.app` or the extension's **Recordings** control panel.
  - Writes transcripts, reviews, and SHA-256-verified original audio into a dedicated local PGLite store at `~/Library/Application Support/Crisp Private Brain` (`--db-only --no-embedding`).
  - Runs inside a macOS `sandbox-exec` profile with `deny network*` and filesystem writes restricted strictly to the private brain directory — guaranteeing zero cloud uploads or accidental sync.

---

## Everyday CLI Commands

```bash
./bin/crisp doctor [--json]               # Check local dependencies, call routes and the last call; exit code 1 when not ready
eval "$(./bin/crisp completion)"          # Tab completion of commands and recording titles in zsh
./bin/crisp models                        # List installed Parakeet, Whisper & local Ollama models
./bin/crisp list [WORDS | --all] [--since 7d] [--json] # Last ten recordings; WORDS filter the titles; --largest shows what fills the disk
./bin/crisp calls [--rough] [--since 7d] [--nameless] [--copy | --json]  # Last ten calls: trouble only, new only, or without names
./bin/crisp search WORDS                 # Find words in recent titles and transcripts
./bin/crisp play [ID | TITLE WORDS]       # Open local HTML review player (Cleaned | Original toggle)
./bin/crisp how [ID | TITLE WORDS]        # Print local coaching report; the first 8 characters of an ID are enough
./bin/crisp clean ID --model gemma4:e4b-mlx # Re-clean a transcript with a local Ollama model
./bin/crisp settings --auto-ingest on --asr parakeet --cleanup-model gemma4:e4b-mlx
./bin/crisp ingest-all                    # Ingest all reviewed recordings into private gbrain
./bin/crisp voices list                   # Manage consented voice profiles
./bin/crisp import --title NAME --transcript FILE --audio MIXED
./review/search "roadmap"                 # Keyword search in Crisp Private Brain
./bin/crisp-test                          # Run every automated check
./bin/crisp-test-audio                    # Run full audio + DSP + loopback test suite
```

---

## Security & Privacy Guarantees

- **100% local trust boundary:** No outbound telemetry, no cloud ASR/LLM fallback, no external API keys required for live audio or recording.
- **Strict filesystem hygiene:** Session folders are `0700`, files are `0600` atomic writes, and all readers use `O_NOFOLLOW` / `lstat` checks to reject symlink redirection.
- **Origin-pinned native bridge:** `lib/install-bridge.mjs` pins `NativeMessagingHosts` to the exact canonical path-derived extension origin and proves receiver identity via HMAC challenge before sending credentials.
- **Network-denied archive sandbox:** `review/brain.mjs` verifies `sandbox-exec` network denial before opening or initializing `Crisp Private Brain` and refuses to proceed if configuration drifts.

---

## Project Map & Further Documentation

| Path | Description |
| --- | --- |
| [`apps/CrispMenuBar/`](apps/CrispMenuBar/) | Native SwiftUI menu bar app (`Crisp.app`), live spectrograms, `Test Mic` & Settings |
| [`audio/driver/`](audio/driver/README.md) | MIT C11 CoreAudio HAL virtual audio driver (`CrispVirtualAudio.driver`) |
| [`audio/live-df/`](audio/live-df/README.md) | DeepFilterNet3 48 kHz + near-field room-focus real-time denoiser |
| [`audio/live-accent/`](audio/live-accent/README.md) | Seed-VC v1/v2 live English accent clarity on Apple Silicon MPS |
| [`audio/live-mic/`](audio/live-mic/README.md) | CoreAudio virtual mic helper (Werman / RNNoise + multi-rate resampler) |
| [`audio/live-speaker/`](audio/live-speaker/README.md) | CoreAudio virtual speaker helper + BlackHole 16ch alias manager |
| [`extension/`](extension/README.md) | Consent-based Chrome/Aside Meet recorder + Recordings dashboard |
| [`asr/`](asr/README.md) | Local Swift/CoreML Parakeet speech-to-text |
| [`speakers/`](speakers/README.md) | Acoustic speaker clustering & optional consented voice matching |
| [`review/`](review/README.md) | Local Ollama coaching + sandboxed offline `gbrain` adapter |
| [`tools/test-harness/`](tools/test-harness/) | 5-stage CoreAudio loopback, DSP & real-noise verification harness |
| [`tools/training/`](tools/training/) | Accent LoRA & Personal-Voice BVC training kits (Colab / RunPod / ONNX) |
| [`LIVE-AUDIO.md`](LIVE-AUDIO.md) | Dual-route setup, live checks, and instant rollback guide |
| [`NOISE.md`](NOISE.md) | Noise suppression behavior, limits, and listening checks |
| [`SPEAKERS.md`](SPEAKERS.md) | Speaker labeling, provenance, and voice enrollment rules |
| [`VALIDATION.md`](VALIDATION.md) | Automated test and verification record |

---

## License & Third-Party Notices

- Project source code: MIT (unless otherwise noted in component subdirectories).
- Bundled Werman RNNoise DSP (`extension/dsp/werman.wasm`, `tools/werman/upstream-source.tar.gz`, `audio/live-mic/werman/`): **GPL-3.0** — see [`tools/werman/COPYING`](tools/werman/COPYING) and [`tools/werman/README.md`](tools/werman/README.md) for reproducible build instructions and corresponding source.
- RNNoise reference sources (`audio/live-mic/vendor/rnnoise/`): BSD-3-Clause — see [`audio/live-mic/vendor/rnnoise/LICENSE`](audio/live-mic/vendor/rnnoise/LICENSE).
