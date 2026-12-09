# Live outbound noise suppression for Meet (macOS, offline)

**Changes the audio other participants hear.** A native helper binds to a specific physical mic by Core Audio UID, denoises speech with the default Xiph RNNoise model or the opt-in [Werman backend](#optional-werman-native-backend), then sends the cleaned mono signal, duplicated onto both channels, to a dedicated BlackHole 2ch virtual cable. Meet consumes that cable as its microphone. No cloud, ASR, recording, virtual-driver install, automatic launch, global device selection, or physical-speaker monitoring in this program. No audio is stored by this helper. It does **not** clean the remote side, change accents/voices, or provide echo cancellation. Incoming playback/capture is a separate signal path.

```
physical microphone -> local RNNoise -> BlackHole 2ch output
                                         |
                                   BlackHole 2ch input -> Meet microphone -> other people
Meet speaker -> physical headphones                 (never back to BlackHole)
```

## Setup for a consenting call

1. Build on a Mac with Xcode Command Line Tools: `make -C audio/live-mic test`. The RNNoise v0.1.1 source **and its default model weights are vendored**; the build/inference need no network. No Homebrew runtime required. `audio/live-mic/live-mic list` enumerates device names and UIDs **without opening a mic**.
2. If the list has no `BlackHole2ch_UID`, install the official [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) **yourself** before using the live route (Homebrew option: `brew install --cask blackhole-2ch`; this is an OS driver install and may require admin/reboot). Do not reuse BlackHole 16ch or a Multi-Output/Aggregate device as the mic bus. If you already use BlackHole 2ch for other audio, **do not share the cable**: that other audio could be transmitted to the call.
3. Set the Mac default **sound output and sound-effects output** to a physical device. In Meet, explicitly select **physical headphones as speaker**, **BlackHole 2ch as microphone**. Never select BlackHole as speaker/system return, including through other routing tools. This is a physical routing decision in Meet: the helper cannot inspect per-app output choices, prevent a second app from writing to the cable, or stop another app from hearing the virtual mic. Prefer wired headphones + built-in/USB mic. Silence or squeal? Stop the helper immediately; check for output-to-input routing.
4. Check the route without mic permission or capture:
   ```sh
   audio/live-mic/live-mic check --mic BuiltInMicrophoneDevice --sink BlackHole2ch_UID
   ```
   Use the **actual** UID in `list` marked `physicalInput48k`. Only the stock BlackHole 2ch UID/name/transport with 2-channel input and output is accepted. 48 kHz native Float32 is required on both sides; no sample-rate changes are made for you. If necessary use Audio MIDI Setup manually. Bluetooth hands-free inputs commonly fail the sample-rate check; use a different input. `check` certifies only Core Audio metadata, not wiring or sound quality.
5. Start only when you intend to run your virtual mic:
   ```sh
   audio/live-mic/live-mic run --mic BuiltInMicrophoneDevice --sink BlackHole2ch_UID --consent
   ```
   Allow the Terminal microphone permission when prompted. Keep it open. It prints **LIVE** and stops on Ctrl-C, route changes, or lost callbacks. Do not select physical mic as the Meet mic at the same time: that bypasses the denoiser. For the bundled recorder select the original physical mic: its recording filter is independent. Do not feed BlackHole into that filter; it would denoise the same signal twice. For A/B testing, turn Meet's own optional noise cancellation off; mandatory browser/device processing may still apply.
6. **Meet mute only stops Meet transmission. It does not stop the native helper, close the physical mic, mute other consumers of BlackHole, or toggle the extension's independent recorder mic.** For private asides, mute the recorder and stop the native helper (Ctrl-C) as appropriate. Do not rely on leaving a Meet tab to stop native processing. On completion, stop helper, stop recorder, and select the normal mic again. No uninstaller for this helper: remove this directory; remove the optional driver separately using its official instructions if desired.

## Optional Werman native backend

An explicit offline source build adds **Werman v1.22**, without changing the existing RNNoise command or installing a driver, AU, VST, service or system package. Both binaries use the same physical-input, BlackHole-only output, consent and route-change guards. The Werman binary links only Werman's own RNNoise version/model, never the default classic DSP. This affects **outgoing** audio only. It does not improve the remote person's transmitted signal. For recording both sides, use the recorder's independent incoming and outgoing capture paths.

From the project root (Xcode Command Line Tools; Node also needed for tests):

```sh
make -C audio/live-mic werman                        # local build only, no network
make -C audio/live-mic test-werman                   # generated fixture + metadata guards, no input opened
audio/live-mic/live-mic --backend werman backend     # prints Werman without accessing devices
audio/live-mic/live-mic --backend werman check --mic BuiltInMicrophoneDevice --sink BlackHole2ch_UID
# Only after setup and consent; substitute your validated physical input UID:
audio/live-mic/live-mic --backend werman run --mic BuiltInMicrophoneDevice --sink BlackHole2ch_UID --consent
```

To compare, **stop the first helper** (Ctrl-C) before running again with `--backend rnnoise`. Omitting the switch is identical to selecting `rnnoise`. Never start two helpers on the same cable. A missing Werman binary or unknown selector refuses to start; no silent substitution. Select BlackHole as Meet microphone and physical headphones as Meet speaker. Meet mute is *not* a native helper mute: Ctrl-C stops physical input, and the extension's independent mic must be muted separately when appropriate.

**Profile and latency.** Werman balanced: 48 kHz mono; voice probability threshold 85%, 20 blocks/200 ms hold, zero extra lookback, zero dry mix. Upstream reports 1440 samples (30 ms) algorithmic delay. The existing output ring adds approximately 20 ms of preroll; worker scheduling, hardware and Meet buffering are additional and unmeasured. The upstream implementation preallocates its channel vectors/rings in init, but uses compound atomic stats, not guaranteed lock-free. Accordingly, a dedicated pthread runs *all* Werman frame processing. Capture only stages complete blocks in an eight-slot bounded SPSC queue; the output callback plays already-filtered samples or zeroes. Worker errors or input-queue exhaustion silence output and stop the route, never replay a raw alternative. This is not a hard-real-time performance guarantee.

**Native test results (Apple Silicon, offline).** A generated modulated vowel plus 180 Hz hum and seeded white noise gave 23.69 dB noise-only attenuation, 0.9131 aligned correlation, -4.21 dB projected voice gain; 46/400 active 10 ms frames fell below 20% reference RMS. On the first 12 s of a separate local speech reference mixed with the same noise: 25.64 dB, 0.9833, -0.30 dB and 0/649 such frames; 0.054 ms mean DSP compute per 10 ms input block in one run. These figures are *not* a live-call score or a promise to preserve whispers: the strong speech gate can remove speech-like sound. Both fixtures ran through the actual asynchronous worker; its output matched an independently initialized direct core bit-for-bit, including split/stereo callback input. Underrun and forced failure output were silent. To supply your own mono float32-LE/48 kHz speech test, set `CRISP_SPEECH_F32=/absolute/path/to/your-consented-reference.f32` for `make -C audio/live-mic test-werman`; no reference audio is shipped or uploaded. This test assumes a speech-bearing reference and its numeric threshold may fail for quiet/atypical material.

**Source and redistribution.** [Werman upstream](https://github.com/werman/noise-suppression-for-voice/tree/0b8c03b368ca609247a0cb65b0c8eb651759dd69) uses GPLv3. The build checksum-verifies the shared [pinned source archive](../../tools/werman/upstream-source.tar.gz), then compiles its unmodified `RnNoiseCommonPlugin` and bundled `external/rnnoise` source/embedded model with quantized weights where available (no external model file). Neither JUCE, FST, Catch2, CMake nor a plugin host is required. Full [GPL](werman/notices/WERMAN-GPL-3.0.txt), [RNNoise BSD notices](werman/notices/RNNOISE-COPYING.txt), and [authors](werman/notices/RNNOISE-AUTHORS.txt) are retained and copied beside the optional local binaries. Treat the combined Werman binary as GPLv3; do not redistribute it as a BSD-only helper or without satisfying the corresponding-source and notice obligations. The default classic binary does not link the Werman common core. Remove both local builds with `make -C audio/live-mic clean`; no settings are changed.

## Implementation / what is not guaranteed

- `src/main.m`: binds two `AudioDeviceIOProcID` callbacks to exact resolved device IDs; never falls back to default input/output. Input channel 1 is used for multichannel physical mics; output is mono → stereo. Rejects virtual/aggregate input, physical or unknown output, and default playback through virtual/aggregate devices. Binds only a real, explicitly opted-in run; checks authorization after non-invasive route validation. Device/format change causes stop instead of following a different mic. No macOS default devices, samples rates or volumes are altered.
- `src/bridge.c`: fixed 480-sample/10 ms RNNoise frames at 48 kHz; retains partial input frames across Core Audio callbacks, all state allocated upfront, no files/network or allocations in our callback loops. Single-producer/single-consumer ring buffers independent clocks. Targets ~20 ms preroll; underrun outputs silence and reprimes, stale backlog trimmed instead of accumulating latency. Stats show silent/dropped/delivered frames. Independent clocks may occasionally cause a click; this is **not** a measured/promise of exact live latency. Algorithmic analysis/synthesis adds roughly one frame plus ring/OS/device/Meet buffering. Listening tests determine quality; never promise total noise removal, especially loud transients or acoustic echo.
- [Xiph.Org RNNoise](vendor/rnnoise/ORIGIN.md): unmodified release source plus its embedded default model; BSD-3-Clause, full notices in [vendor/rnnoise/LICENSE](vendor/rnnoise/LICENSE). No BlackHole code/driver is bundled. No voice replacement or accent normalization by design.

## Verified vs. acceptance gate

On this Apple Silicon Mac, `make -C audio/live-mic test` built the hardware helper and actual DSP. Deterministic generated five-second fixture: stationary white noise alone attenuated **30.61 dB**; during modulated formant/harmonic “voice-like” input mixed with noise, correlation to aligned clean signal **0.991**, projected gain **−0.36 dB**. Mean compute **~0.08 ms per 10 ms frame** in this run; not a hardware/Meet latency benchmark. Frame carry, bounded queue, silence on underrun and preflight guard tests pass. Results are fixture-specific, not real speech recognition, perceived quality, or universal noise reduction.

Before relying on the live route in critical calls, listen from a second consenting computer/headset. Compare raw vs clean at the same fixed position and level, including quiet speech, fan, typing, overlap, silence and stop/mute. Have the other participant confirm background reduction, intelligibility, and that your mic switch really silences the call. Check no remote audio returns through your virtual mic, no accumulating delay/dropouts during a full call, and no unexpected system sounds. This test is essential: a clean local recording does not establish that Meet sent the clean mic.

### Meet display name on this Mac

Double-click `Start Crisp Microphone.command` after installing the signed BlackHole 2ch driver. The launcher checks the physical-to-BlackHole route, then creates or validates a public Core Audio aggregate called **Crisp Microphone** with **only BlackHole 2ch** as a member. Select Crisp Microphone as the Meet **microphone** and physical headphones as the **speaker**. This name is an additional device: the underlying BlackHole 2ch remains visible and the native helper still writes to its exact original UID. No raw microphone or playback device is added to the aggregate. Creating the alias neither sets a system default nor starts capture; the launcher waits for Return before activating the filter. Builds and the missing-driver guard have been checked. The positive device registration and Meet selection require the installed driver and have not yet been verified here.
