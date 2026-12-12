# Crisp Virtual Audio

This directory is an MIT-licensed C11 HAL plug-in for macOS. It links only system frameworks and libSystem. Each device has one interleaved Float32 stereo stream.

| Bus | Output device (writer) | Input device (reader) |
| --- | --- | --- |
| Outgoing | Crisp Mic Sink · `app.crisp-local.driver.mic-sink` | Crisp Microphone · `app.crisp-local.driver.mic` |
| Incoming | Crisp Speaker · `app.crisp-local.driver.speaker` | Crisp Speaker Tap · `app.crisp-local.driver.speaker-tap` |

Select **Crisp Microphone** and **Crisp Speaker** in the call app. Keep macOS defaults on physical devices. Sink and Tap are for the helpers (`kAudioDevicePropertyDeviceCanBeDefaultDevice = 0` so macOS will never auto-switch default audio to Sink or Tap when headphones unplug). Anything explicitly played to Sink can still reach the call. Device separation does not cancel acoustic echo.

The macOS SDK's `AudioHardwareBase.h` documents that `kAudioDevicePropertyIsHidden` removes devices from `kAudioHardwarePropertyDevices`. Both `cpal` and PortAudio enumerate that list, so all four endpoints remain visible to allow audio engines to open Sink and Tap by name/UID.

## Local verification

From the repository root, run `make -C audio/driver test` and `./apps/CrispMenuBar/Tests/run.sh`. Neither installs anything. The default build produces an ad-hoc signed universal bundle in `.build/CrispVirtualAudio.driver`. Use `make -C audio/driver ARCHS=arm64 test` for Apple Silicon only.

Each bus uses a shared host-time anchor, independent of the order in which the endpoints start. HAL mixes producers into one WriteMix. ReadInput indexes by absolute sample time. Each of 65,536 slots has an atomic stereo pair and a frame tag. Missing, invalidated, stale and stopped data reads as silence. `ZeroTimeStampPeriod` is 4,096 frames (`>= max BufferFrameSize`) while default `BufferFrameSize` stays at 512 frames (~10.7 ms at 48 kHz). Rate changes request host approval for both endpoints. Until their rates agree, reads are silent. The default is 48 kHz.

## Code Signing, Permissions & CoreAudio Restart

- **Local builds (no Developer ID required):** `./audio/driver/build.sh` compiles a universal (`arm64` + `x86_64`) userspace `AudioServerPlugIn` bundle and applies an **ad-hoc signature** (`codesign --force --deep --sign -`). On Apple Silicon macOS (14+), `coreaudiod` loads locally built, ad-hoc signed HAL plug-ins without an Apple Developer ID, notarization, kext, or DriverKit entitlement.
- **External distribution:** Distributing a prebuilt `.driver` / `.pkg` over the internet (triggering Gatekeeper quarantine) requires Apple Developer ID signing and notarization.
- **Sandbox & filesystem ownership:** `Info.plist` sets `AudioServerPlugIn_SandboxSafe = true`, and `./audio/driver/install.sh` installs into `/Library/Audio/Plug-Ins/HAL/CrispVirtualAudio.driver` owned by `root:wheel` (`755`).
- **Restarting CoreAudio (no reboot required):** `install.sh` finishes with `sudo killall -9 coreaudiod`, which `launchd` respawns in <1 second.

## Installation and release checks

End calls first. Quit any old alias-based helpers and Crisp before manual installation to avoid duplicate device names. Run `./audio/driver/install.sh` in Terminal or choose **Install Crisp Audio Driver…** in Crisp's Devices & Routing settings. `./audio/driver/uninstall.sh` removes only the Crisp driver and restarts audio. Neither script changes BlackHole or macOS defaults.
