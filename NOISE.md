# Two-sided noise removal: pilot setup

**Current live-device setup:** see [Crisp Audio Setup](LIVE-AUDIO.md) for the independent incoming playback helper. The recorder itself still leaves live playback untouched. Older references below to physical Meet speakers describe operation **without** the speaker helper.

**Recorder 0.8:** Only incoming Meet audio is recorded and filtered. Your mic never enters the recording, even when unmuted. Your headphones still play normal Meet audio. The tests below are historical unless labeled otherwise.

**Current Mac:** BlackHole 2ch and its Crisp Microphone alias are now recognized. Start the optional native mic with Start Crisp Microphone.command. In Meet select **Crisp Microphone as microphone** and physical headphones or speakers as **speaker**. Starting the mic does not start recording. Use the bottom-left recorder widget. The setup and test notes below describe the initial pilot.

**v0.4 default browser filter is now Werman balanced.** Werman gentle and Classic RNNoise are selectable before capture; original numbers below are explicitly for the Classic engine. The new [Werman measurements and guide](tools/werman/README.md) supersede earlier default-engine assumptions. The generic native command below selects Classic; add `--backend werman` before `run` to select the optional native Werman build.

If the extension was already loaded, click **Reload** in the regular browser’s extensions manager. Run `./"Check Noise Setup.command"` for a metadata-only device preflight. There are three routes to test. Two cleaned recording tracks alone would not satisfy the requirement.

1. **Their voice → your ears.** The one-click widget observes receiver tracks for the archive only. Your headphones still play normal Meet audio. Toolbar and widget use the same receive-only path. Do not select BlackHole as Meet speaker, system output or recorder playback.
2. **Your voice → their ears.** For the native route, the live-mic helper reads one explicitly selected physical mic and writes the locally denoised signal to **BlackHole 2ch**. Set Meet **microphone** to that virtual device and Meet **speaker** to physical headphones. BlackHole alone does no filtering. It is now installed on this Mac. If you skip this route and leave Meet on the physical mic, the extension cannot promise cleaner audio to the other person. Do not route other system sounds into the same virtual device. See [exact driver and helper commands](audio/live-mic/README.md). Use one denoiser per signal path; when comparing, turn off other noise cancellation where possible. If the helper stops, the virtual mic can go silent: switch Meet back to the physical mic to roll back.
3. **Meeting → your archive.** Incoming receiver audio only; the recorder has no mic setting. Older captures and explicitly imported recordings can contain a self track.

Neural suppression reduces background noise; it can't remove every sound, recover clipped words, reliably remove competing voices, or guarantee no distortion. Headphones and a close mic still help. Evaluate latency and speech clarity on a real consenting call. RNNoise changes the noise floor, not pronunciation, and Parakeet produces text, not a resynthesized voice. If intelligibility is the issue, consider captions or the live accent conversion pipeline. The local transcript here is post-call, **not live captions**.

## Evidence and how to accept

- Bundled browser RNNoise, real WASM via Node without launching Chrome: synthetic stationary hum/hiss reduced **14.4 dB** after warm-up; two independent filter states. In one 12-second speech excerpt from the supplied call mixed with injected noise, output correlation with the original excerpt was **0.983**, aligned at **20 ms**. That's a waveform check, not an intelligibility score or full call latency. [Local DSP code and license notices](extension/dsp/NOTICE.md).
- The 21-second A/B artifact contains **the same speech twice**, each time preceded by a second of noise: **0–10 s** manually mixed test noise, **10–11 s** silence, **11–21 s** the processed version. Same gain, no loudness normalization. This is not a live microphone demo.
- Browser controller lifecycle test, capture-host and source tests ran without launching Chrome. [Native DSP/route test and limitations](audio/live-mic/README.md). The regular browser, real device, partner's headphones and virtual driver round trip have **not** been verified. No system devices or subscriptions changed.
- Before relying on this in production calls: on a short consenting call, turn on a fan at your end, then at theirs. Have the other person independently compare **what they hear** with physical mic vs clean virtual mic; compare **what you hear** before and after starting the recorder. Listen to both saved tracks afterward. Repeat with typing, overlapping voices, quiet first syllables and a normal-length call. If either listener reports pumping, missed words, excessive delay, or silence, switch back to your physical devices directly. Never assume a quieter recording proves the other end heard it.

Native outgoing RNNoise was also bench-tested independently with a synthetic voiced signal and noise: 30.61 dB noise-only attenuation, 0.991 projected speech correlation, and -0.36 dB projected voice gain. This is a different fixture from the browser test; do not compare the two numbers as a quality ranking. The on-device probe found a compatible MacBook Pro microphone but **no BlackHole 2ch**. The preflight and tests never opened a real stream.

## Outgoing microphone: Terminal commands

Install [BlackHole 2ch from the publisher](https://github.com/ExistentialAudio/BlackHole) if you want to use this route. Keep it off macOS default output. In the project folder replace `PHYSICAL_UID` below with the exact eligible UID shown by `list`. `check` is metadata-only. Only the last command opens your mic; leave that Terminal running during the call, then stop with Ctrl-C. Meet mute stops Meet transmission, not the native process feeding the virtual device.

```sh
./audio/live-mic/live-mic list
./audio/live-mic/live-mic check --mic 'PHYSICAL_UID' --sink BlackHole2ch_UID
./audio/live-mic/live-mic run --mic 'PHYSICAL_UID' --sink BlackHole2ch_UID --consent
```

Select **BlackHole 2ch** as Meet microphone, physical headphones as Meet speaker. The recorder does not use a mic. To roll back, change Meet back to the physical mic and stop the native helper.
