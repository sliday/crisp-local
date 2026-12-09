> **Historical fixture for the retired independent-microphone engine (through 0.7.5).** It is not a test of the current recorder. Use the [meeting-only browser test](oneclick-README.md) instead.

# Synthetic background-engine rehearsal

From the repository root, run:

```sh
node tests/browser/smoke.mjs
```

Requires Node 22+, `ffprobe`, `ffmpeg` (or `FFPROBE` / `FFMPEG` executable paths), and an **already open**, ordinary Chrome-family browser supporting silent AudioContext sinks. The command starts two HTTP listeners on **random IPv4 loopback ports** and prints the fixture URL. It never launches a browser, opens a tab, installs an extension, or connects to an existing helper. Navigate to the printed URL yourself and click **Run synthetic engine test**. Leave the page in front for about 10 seconds. A device, capture-picker or extension-permission prompt is **not** expected; stop rather than granting one.

## What runs

- The browser loads the actual background recorder ES module, worker-command listener, worklet and Werman WASM from this fixture's origin. Simulated worker commands exercise the normal engine message handler. A fake worker answers native pairing refresh with a **non-secret sentinel**, not a real native host. The fixture supplies generated vowel-like sine harmonics as genuine `MediaStream`s; it never uses an input device, system audio, a Meet page or a meeting recording. Production code on disk is not rewritten.
- The document's Permissions Policy denies microphone, camera and display capture. Throwing tripwires replace platform capture/enumeration methods. Only two exact synthetic stream requests are accepted. Real Web Audio contexts use a `type: none` output sink. The harness fails if the browser lacks this feature; it does not fall back to speakers.
- Both cases run real MediaRecorder/Opus encoding, IndexedDB journaling, chunk delivery, and finalization over HTTP into the production receiver implementation **under a fresh private temporary CRISP_HOME**. An allowlisted same-origin relay rewrites the engine's fixed URL; only Node sees the generated receiver secret. Neither the fixture nor the relay forwards anything to port 47832. No transcription, review or downstream jobs run.
- The first case omits mic authorization. The second explicitly requests a different synthetic mic and sends `mic-off` during recording. Both check input acquisition/release, journal state before/after delivery, stop response, worker state-change notification and final idle/saved status. Node checks that each session was fully finalized, both files contain multiple decodable Opus frames (`ffprobe -count_frames`), and the durations agree. `ffmpeg` decodes PCM to measure remote output, silence in the always-off self track, signal inside the explicit mic window and silence after closure.

**Pass criteria:** the page displays **PASS** after both cases show decoded frame counts, lengths, RMS levels and mic windows. The terminal prints the results and exits, deleting the temporary receiver token and synthetic audio. Closing the page alone does not finish a failed run: stop Node with Ctrl-C, or let its one-hour expiry clean up. Restart the command for a new empty run. Unexpected termination (e.g. SIGKILL) can leave a `crisp-synthetic-engine-*` directory in the OS temp folder. Browser-only origin storage can be cleared in site settings.

This is a real audio/IDB/HTTP test with **simulated Chrome capture, service worker and native pairing**. It does not establish toolbar user activation, offscreen permission/context creation, real Meet capture, actual microphone access, OS playback or widget rendering. HTTP reachability, JS syntax and browser-free broker tests are not a browser PASS. The obsolete visible-controller/Chrome-for-Testing launcher has been retired.

Observed 2026-12-08 in a normal browser against this isolated receiver, including the final saved-state notification check: the default-off case produced 53 decoded Opus frames (3.18 s) per track, remote RMS 0.143, self RMS 0 and no mic windows. The explicit-mic case produced 80 frames (4.80 s) per track, one mic window `[0, 2.60]` s, mic-on RMS 0.152 and trailing mic-off RMS 0. These are measured results, not fixed thresholds or evidence about hardware.
