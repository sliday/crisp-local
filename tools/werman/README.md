# Werman v1.22 in Crisp Local

Crisp uses the **actual `RnNoiseCommonPlugin::process` from werman/noise-suppression-for-voice**, not a lookalike silence gate. Pin: [`v1.22`, commit `0b8c03b368ca609247a0cb65b0c8eb651759dd69`](https://github.com/werman/noise-suppression-for-voice/tree/0b8c03b368ca609247a0cb65b0c8eb651759dd69). We compile its shared DSP and its included RNNoise model. No Chrome download, cloud transcription, hosted filter, AU/VST installation, or access to a mic is needed to build/test. A DAW/plugin installer alone does not make a Meet microphone.

## Which setting to use

- **Werman · balanced** (browser default): 85% VAD threshold, 200 ms grace to avoid chopping word endings, 0 ms retroactive grace, fully wet, 48 kHz mono. The common core reports **30 ms** latency. This is filter latency, not end-to-end delay.
- **Werman · gentle**: 50% VAD threshold, same hold and latency. Prefer it if soft consonants or quiet voices disappear. 50% is a Crisp option, not upstream's recommended starting value. Neither option changes anyone's accent. Loud keyboard clicks or other voices can survive under speech.
- **Classic RNNoise**: previous standalone engine without the extra Werman gate. Select it if gated voices or shared music sound poor. Selection is per recording and applies to both local recorder paths. Failing to load a selected filter prevents capture; it does not silently record raw audio.

**During a consenting Meet call:** reload Crisp Local and refresh Meet between calls. In the recorder choose the filter, select the physical mic and wear headphones. The remote node feeds headphone playback and the saved remote track; a separate node feeds the mic recording. Only one filter is connected on each path. This does not switch Meet's outgoing mic. For **what other participants hear**, build the optional Werman native backend and route it to BlackHole 2ch as described in `audio/live-mic/README.md`. Select the virtual mic in Meet, physical mic in the recorder, physical headphones as playback. Do not select the cleaned virtual mic as the recorder source. The previous native default is still available. BlackHole 2ch is not installed on the development Mac; live hardware and Meet playback remain pilot checks.

## Listen and verify

The handoff A/B/C contains three copies of the **same 15-second fixture** (2 seconds of injected noise alone, 12 seconds of speech with that noise, 1 second tail): **0–15s untreated**, **16–31s classic**, **32–47s Werman balanced**. One-second gaps separate the versions. Identical gain, trimmed for algorithmic delay; no loudness normalization. The speech is an excerpt of the supplied call, not proof either speaker's original recording room sounded like this.

Measured **noise-only** attenuation on the 1–2s pre-speech interval: classic **13.13 dB**, Werman balanced **26.09 dB**. Speech waveform correlation against the original excerpt: **0.9825** vs **0.9832** after delay alignment; projected speech level **-0.14 dB** vs **-0.31 dB**. Reducing the reference voice by another 12 dB produced 13.32 vs 25.62 dB attenuation on that separate run; projected speech levels -0.55 and -0.97 dB. These are measurements of one synthetic mix, **not** an intelligibility score or all-noise rejection guarantee. No live call, attendee, browser or device was opened. Two independently filtered tracks add compute; use a real consenting call to confirm CPU, no glitches, intelligibility and far-end audibility under load.

```sh
node --test extension/tests/werman.test.mjs extension/tests/noise-route.test.mjs
node tools/werman/compare.mjs speech-48k-mono.f32 [local-comparison.f32]
```

## Corresponding source and reproducible build

`extension/dsp/werman.wasm` is a local WASI reactor with fixed 16 MiB memory per instance; OS calls are denied by the JS adapter. No request in the render loop. It is compiled once, then two isolated instances handle near and far audio. It does not install a plugin or alter any system audio settings. WASM SHA-256: `92c9699d571fc81f68bc99ec3bbc5299fff2de74a3430c8c9f4c70cabe01d0b8`.

`upstream-source.tar.gz` contains the exact upstream `LICENSE`, `src/common` and `external/rnnoise` tree, including RNNoise source, weights and notices. SHA-256 `42ffa88e14ff6e8a3e95c126bf3f641f47667ca1b2c9a950f994a44381830863`. Preserve `COPYING` (GPLv3), upstream source, existing notices, adapter and build script with this component when redistributing. No upstream GUI, branding, JUCE plugin binaries or hardware drivers are installed. Browser adapter, worklet integration and native adapter sources are included in this project. The build script replaces the 12-byte atomic statistics cell with a plain private value *for the single-thread, unshared web instance*; it does not change processing, weights or gate math. Native compilation is separate.

With [wasi-sdk 27](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-27), build entirely from the included source:

```sh
WASI_SDK_PATH=/absolute/path/to/wasi-sdk-27.0 ./tools/werman/build-web
shasum -a 256 extension/dsp/werman.wasm
```

Tested from the packaged corresponding source on Apple Silicon. Rebuild matched the distributed wasm byte-for-byte. The WASI macOS arm64 toolchain tarball used for validation had SHA-256 `055c3dc2766772c38e71a05d353e35c322c7b2c6458a36a26a836f9808a550f8`. The toolchain is a build dependency only and is not included in the recorder. For a release tag, do not silently substitute a different git revision or mix modern model parameters with the legacy Classic binary.

### Native far-end setup (opt-in)

```sh
make -C audio/live-mic werman  # from included source, no network or installation
./audio/live-mic/live-mic --backend werman list
./audio/live-mic/live-mic --backend werman check --mic 'PHYSICAL_UID' --sink BlackHole2ch_UID
# Only on an actual consenting call, after the route check succeeds:
./audio/live-mic/live-mic --backend werman run --mic 'PHYSICAL_UID' --sink BlackHole2ch_UID --consent
```

The native balanced preset uses the same 85% threshold, 200 ms grace and zero retroactive grace. Its bounded worker was verified to match native core output bit-for-bit on identical input. On the same supplied speech+noise fixture the native implementation reduced the noise-only interval by **25.64 dB**. A separate generated vowel fixture exposed a limitation: 46/400 synthetic voiced frames fell below 20% of reference RMS at the balanced gate. Listen for quiet speech and word starts; use Classic if the native gate cuts voices. This filter's 30 ms algorithmic latency excludes hardware, queueing, browser, network and playback delays. No driver was installed and the virtual mic cannot be selected until it exists.
