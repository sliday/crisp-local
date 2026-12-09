# macOS audio devices: what to select, and when

**For a Google Meet in Chrome/Aside, use the browser recorder. You do not need a driver, BlackHole, or this CLI.** The tab provides the remote side of the conversation; a *separate* local microphone provides your side. Keeping them separate is what lets coaching distinguish your words from everyone else's. A mixed track or a speaker captured by the mic is not an adequate substitute.

| Scenario | Call microphone | Call speaker | Recorder |
| --- | --- | --- | --- |
| Meet, ordinary use | Specific physical mic | Wired/USB headphones | Extension: that same physical mic + the active Meet tab |
| Native Zoom/Teams/other app | Specific physical mic | Multi-Output Device consisting of headphones + BlackHole 2ch | This CLI: physical mic + BlackHole **input** |
| Dictation / mic check | Not needed | Not needed | This CLI with `--mic` only |

Use a **single** recorder path at a time. Switch both selectors in Meet's Settings → Audio to your physical devices (or Crisp virtual devices) for acceptance tests, avoiding other third-party virtual audio cables. Select the same real microphone in the extension's recorder wherever it offers mic selection; beware that device names and defaults can change after docking or plugging in a headset.

## Native capture, no background agent

Requires macOS, Apple Command Line Tools (`xcrun swiftc`, `make`). Standard Apple frameworks only. Run from the project root:

```sh
audio/crisp-audio list              # JSON: names, stable Core Audio UIDs, channel counts, defaults
audio/crisp-audio self-test         # synthesized tone -> WAV -> verified samples; no mic prompt
make -C audio test                 # includes enumeration + negative capture checks
make -C audio test-import          # optional: isolated synthetic two-track import; Node 22+, ffmpeg/ffprobe
```

`audio/crisp-audio` builds into `audio/.build` on first use. Listing uses Core Audio metadata, not audio. Only the explicit `record --consent` path requests microphone access. Inform participants and get permission as appropriate before recording. `--consent` is your confirmation, not a notification to anyone else. No network calls, background auto-start, installation or changes to system audio settings. Run in an interactive terminal so you can see the recording status and stop it. To remove the built CLI, `make -C audio clean`.

1. List devices, then copy `uid` from the exact entry you want; `inputChannels` must exceed zero. Names are **not** UIDs. Keep UIDs local. Output-only speakers cannot be opened as inputs. This CLI selects devices for its own streams only.
2. Plug in headphones and disable speaker playback/monitoring of your own mic. For a call, configure the optional return path below **before** starting. First test on a consenting throwaway call, not a client call.
3. Set `MIC_UID` and `LOOP_UID` to the actual selected UIDs. The parent of `OUT` must exist; the final folder must not. Prefer a local, non-cloud-synced location such as `~/Library/Application Support/CrispCaptures`.

```sh
BASE="$HOME/Library/Application Support/CrispCaptures"
mkdir -p -m 700 "$BASE"
OUT="$BASE/$(date +%Y%m%d-%H%M%S)"
MIC_UID='paste-physical-mic-uid-here'
LOOP_UID='paste-loopback-input-uid-here'
audio/crisp-audio record --consent --mic "$MIC_UID" --return "$LOOP_UID" --out "$OUT" --seconds 3600
```

Allow macOS microphone permission for the terminal/launcher if prompted. Refusal fails closed. Stop with Ctrl-C or SIGTERM, or let the deadline expire (1 hour by default, hard maximum 4 hours). **Mic capture is independent of the call's Mute button** and this CLI does not detect hang-up. It can hear room audio/side conversations when you are muted. Stop the recorder to stop collecting that audio. The return can also contain anything else sent into the same virtual device. This is not a covert or unattended recorder.

The result is `mic.wav` (your physical device), `remote.wav` (other audio, not separately diarized), and `session.json`. Either input can be omitted. WAV: signed 16-bit, requested at the device's nominal rate, 1 or 2 channels; if an aggregate/multichannel device has >2 channels, select a dedicated 1/2-channel device instead of relying on its channel mapping. At 48 kHz, one mono mic + stereo return takes roughly 1 GB per hour. This uses 100 ms input buffers; stopping immediately can trim a final buffer. Files are created in a new private directory with a restrictive umask; encryption depends on your disk/FileVault. Do not select a shared/cloud folder if local-only is required.

An `INCOMPLETE` marker remains on interruption, device/write errors, or less than 256 MiB free. A forced kill/power failure can leave an unreadable or truncated WAV. No claim of crash-safe recovery. Inline checks catch missing buffers, a short write, and a WAV approaching 4 GB. Final metadata includes frames, peak amplitude, first/last timestamp (when supplied by Core Audio), rate, and maximum observed timestamp gap. Do not assume a completed file means someone spoke; listen to both tracks. A near-zero peak produces a warning. A disconnected/replaced headset requires a new recording, not an automatic switch. Data is retained until you delete it.

### Feed a native recording into Crisp

```sh
audio/import-session "$OUT" 'Planning call'
# This prints the new session ID. Unless already processed by the queue:
bin/crisp process SESSION_ID
# With the local gbrain adapter configured, explicitly opt in:
bin/crisp ingest SESSION_ID
```

This wrapper rejects incomplete and silent captures, treats `mic.wav` as `me` and `remote.wav` as `remote`, and compensates for initial start skew from device host timestamps. It passes aligned WAV files to the same importer as the extension, not straight to gbrain. It preserves the native originals. Re-running import currently creates another session; retry with `bin/crisp process EXISTING_ID` instead. A remote-only capture can be imported, but **do not use it to assess your performance**. Mic-only capture is useful for device tests or `asr/transcribe "$OUT/mic.wav" OUTPUT.json`; it is not presented as a two-party meeting. An ordinary WAV import does not automatically reconcile independent device clock drift or missing audio. Check timing near the end of long calls, especially with Bluetooth devices.

## Optional return for native Zoom / Teams / other apps

macOS cannot record speaker output as if it were a mic. One manual option is the open-source [BlackHole 2ch loopback driver](https://github.com/ExistentialAudio/BlackHole) + Audio MIDI Setup. This project neither bundles BlackHole nor installs a driver. A known, already-configured 2-channel loopback device is also fine. No custom Core Audio HAL driver is needed for this design.

1. If desired, obtain BlackHole 2ch from its official project. In **Audio MIDI Setup → Window → Show Audio Devices**, create a **Multi-Output Device** with only your hardware headphones and BlackHole 2ch. Set the same supported sample rate on both (typically 48 kHz). Choose the headphones as primary/clock source and enable drift correction on the non-primary member where available. Do not include your mic or add a path back to the virtual device. A **Multi-Output** duplicates playback; it is not an Aggregate Device that combines inputs.
2. In the native call app, set **Microphone = physical mic**, **Speaker = that Multi-Output**. Leave the system output alone if possible. App playback now goes simultaneously to headphones and the BlackHole return. If the app only follows system output, either use another route or consciously set the system output temporarily, silence notifications/other media, then restore it. Everything sent there is recordable, not just the call.
3. In `crisp-audio`, use the physical mic UID for `--mic` and the BlackHole **input** UID for `--return`. Never use the Multi-Output as the capture input. Never select BlackHole return as the outgoing mic: that feeds other participants' voices back to them. Do not monitor BlackHole back into itself. Keep system audio and browser tabs out of this route unless intended. If using the extension instead, don't capture BlackHole or system audio in addition to the tab.
4. Split-track test: speak a unique phrase with the remote side silent, then have them say a different phrase while you are quiet. Stop, listen to each WAV in headphones, confirm phrases appear *only* on their intended track. Confirm the remote person hears no echo. Test mute, unplug and stop on a disposable call, then a 30–60 minute call for clock drift before relying on it. If leakage occurs, fix routing/headphones and repeat; do not infer speaker identity from leaked audio.
5. Afterward restore the app's speaker to headphones (and system output if changed). To roll back, remove the Multi-Output configuration in Audio MIDI Setup; see BlackHole's official uninstall instructions if you installed it. Nothing in this repo requires it for Meet.

## Noise isolation and routing are separate

Update: the **extension** now uses independent neural noise reduction on both recorded tracks and on remote playback. The [live-mic helper](live-mic/README.md) can feed a denoised outgoing physical mic into BlackHole 2ch for Meet. The `crisp-audio` raw device capture described on this page is unchanged; [offline archive cleanup](cleanup/README.md) is available separately. See [NOISE.md](../NOISE.md) for what has actually been tested.

`crisp-audio` is a recorder with source separation, **not** by itself a system-wide noise-cancelling virtual device. BlackHole routes audio unchanged; live bidirectional noise suppression is provided by `audio/live-df`, `audio/live-mic`, `audio/live-speaker`, and `Crisp.app`. Prefer a close physical mic + headphones; avoid stacking multiple processing layers.
