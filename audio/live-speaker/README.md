# Local call speaker (macOS)

Hear remote call audio after local **RNNoise** suppression. This helper plays only the app audio explicitly sent to the dedicated `BlackHole16ch_UID` cable. No dependency on a running outgoing microphone helper, browser extension, network service or recorder. It does not create an alias, install a driver, or change defaults, volume, nominal rates or buffer sizes.

## Use from the project root

```sh
audio/live-speaker/live-speaker list
audio/live-speaker/live-speaker check --output 'PHYSICAL_OUTPUT_UID'
```

`list` returns native Core Audio metadata as JSON. Use a row with `outputSupported: true`; copy its **uid**, not its display name. `inputCandidate: true` means the separate, stock BlackHole 16ch cable is present in a supported configuration. `check` validates the pair. Neither command initializes audio units, requests microphone permission, opens a stream or plays anything.

1. Keep macOS default output **and** sound-effects output physical. Choose **Crisp Speaker** (if its separate alias was explicitly created), or **BlackHole 16ch**, as the **speaker inside the call app**. Choose channels 1/2 for stereo. Do not select either one as a microphone. The outgoing **Crisp Microphone** uses a different, 2-channel cable.
2. Reserve the 16-channel cable for call audio. Anything any other app sends to its channels 1/2 is also processed and played. Keep the hardware volume low initially; headphones reduce acoustic feedback. This helper is not an echo canceller.
3. Only when ready to hear the call, run:

   ```sh
   audio/live-speaker/live-speaker run --output 'PHYSICAL_OUTPUT_UID' --consent
   ```

   This can request macOS Microphone permission to **read the virtual cable**, not a physical mic. One instance per listening session. Ctrl-C stops both units. Meet mute and hanging up do not stop the helper. To listen without it, select a physical speaker in the call app yourself. There is intentionally no automatic dry bypass or fallback output.

Builds use Apple Command Line Tools, the existing `../live-mic/src/bridge.c`, and its vendored RNNoise model/source and notices. No outgoing executable is called; build products stay in this directory's ignored `.build/`. The public shell entry point builds only if needed. The separate `speaker-alias` utility manages the optional name; this helper does not invoke it.

## Signal path and guards

* Input-only AUHAL pinned to the live, virtual **BlackHole 16ch** UID, with duplex 16-channel PCM at 44.1 or 48 kHz. No system mix tap and no physical mic input. Mean of channels 1 and 2, ignoring channels 3 through 16; this speech filter does not preserve stereo or surround. Opposite-phase stereo can cancel.
* A bounded-memory polyphase sample-rate converter feeds RNNoise at 48 kHz; a second converter renders at the sink's existing rate (16, 24, 32, 44.1, 48, 88.2 or 96 kHz). Equal rates skip interpolation. Mono is copied to each sink channel. Only live mono or stereo physical PCM outputs on an allowed hardware transport are eligible. No aggregate, Multi-Output, AirPlay, software, unknown or loopback sink.
* Output-only AUHAL is pinned to the explicit UID; both unit device IDs and I/O directions are checked. A missing cable/UID, unsupported format, denied permission, unmonitorable route, render error, layout mismatch, topology/default/format change, or stalled callback stops the route instead of picking another device. Re-run `check` after a change. Some unrelated device connections can stop this conservative monitor.
* The shared FIFO primes roughly 20 ms of audio and bounds drift between independent clocks by trimming backlog or inserting silence. There is additional latency from hardware, RNNoise and Bluetooth. Bluetooth profile switches (e.g. another app opening a headset mic) can interrupt playback. This program does not force the headset profile. RNNoise is tuned for speech, not music or strong wind; it is not guaranteed to remove all unwanted speech or noise.

## Verification

```sh
make -C audio/live-speaker all
make -C audio/live-speaker test
```

Tests use stock synthetic RNNoise fixtures, irregularly chunked multi-channel input, converter frequency/duration checks, injected HAL metadata, and callbacks with a fake render function. They also call the real metadata-only CLI and verify missing-consent rejection, never a valid `run`. Node is used solely to validate the CLI JSON in the test. No test opens hardware streams, invokes the alias creator, installs drivers or needs internet.

Core Audio metadata identifies physical stereo outputs (e.g., 44.1 kHz or 48 kHz built-in speakers and Bluetooth headsets) and resamples cleanly from 48 kHz BlackHole 16ch. Always run a user-consented call-app speaker test after installing BlackHole 16ch to confirm audible quality, latency, and unplug recovery.
