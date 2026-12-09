# Offline cleanup of already-recorded audio

This is a **post-recording** utility. Run it on each saved near-end and far-end file, or once on a legacy mixed recording. It reduces stationary background noise such as a steady broadband hiss. It **does not** change the microphone sent to other participants, what you hear live, speakers’ accents, or a call already in progress. A mixed file remains mixed. Use `Crisp.app` (`audio/live-df` / `audio/live-mic` / `audio/live-speaker`) for live two-sided noise cancellation.

```sh
./audio/cleanup/denoise '/path/to/session/me.webm' '/path/to/session/me-clean.wav'
./audio/cleanup/denoise '/path/to/session/remote.webm' '/path/to/session/remote-clean.wav'
# For a legacy meeting instead:
./audio/cleanup/denoise '/path/to/old-call.webm' '/path/to/old-call-clean.wav'
```

- Needs the existing local `ffmpeg` (with `afftdn`) and `ffprobe`; no model, downloads, account, daemon or network use at runtime. Works on regular local files, first audio stream only, including WebM/Opus, WAV, FLAC, M4A and common alternatives. Multiple audio **streams** are not combined. Channels within the selected stream are all retained.
- Outputs a new float32 PCM WAV; no downmix, silence stripping, gain normalization or resampling to a different rate. Privacy: no copied source metadata, `0600` output, no-clobber publication. Keep the original unchanged to listen for artifacts. The normal recorder does **not** substitute these files automatically. Optional direct transcription: `./asr/transcribe /path/to/clean.wav /path/to/new-segments.json`.
- Processing keeps separate per-channel spectral statistics, using FFmpeg’s overlap-add spectral noise suppression, 12 dB requested reduction, fixed −35 dB floor and frequency smoothing. It does not adapt perfectly to varying noise levels; this preset deliberately sacrifices complete noise removal to retain speech. Expect less benefit for clicks, typing, music, competing speech, echoes, clipping, wind and reverberation. It may soften quiet consonants or harmonics. No accent conversion or speaker isolation.
- The first audio sample is time zero. Larger timestamp gaps are filled with silence via `aresample=async=1`, subject to FFmpeg's timestamp resolution, rather than collapsing the recording. The denoiser’s filter delay is flushed and trimmed, and output channel count, sample rate and frame count must match the decoded timeline before publication. This does not align separately recorded devices or preserve a global meeting offset. Use the existing native track alignment step for independent device captures.
- Work files live in a temporary private directory **beside your destination**; use an unsynced, encrypted local volume with hard-link support (e.g. APFS). Peak headroom: approximately **2.8 GB per hour** for 48 kHz stereo (temporary decoded PCM plus cleaned PCM, before source). Normal completion/failure cleans scratch. Force-kill or a power loss can leave `.crisp-cleanup.*` in that directory. Nothing touches your audio devices.

## Verification

Run `node audio/cleanup/test.mjs`. It generates its own speech-like, time-varying harmonic signals plus deterministic independent white noise. No real voices, microphone, browser or meeting is used. On FFmpeg 9.0.2 (arm64 macOS):

- 16 kHz mono, 44.1 kHz stereo and 48 kHz stereo: **7.94–8.35 dB less noise-only RMS**; voiced projection **−1.11 to −0.37 dB**; processed voiced-region correlation with the clean proxy **0.947–0.967**. Active-region SNR improved **4.92–6.87 dB**.
- Every tested PCM output had the original frame and channel count. Independent per-channel transient markers (including as few as 31 samples from the end) remained at exactly the input sample positions. Stereo WebM/Opus decoded to the same number of frames before and after cleanup. A synthetic Matroska packet gap stayed on the playback timeline.
- These are engineering checks of **stationary noise reduction, timing and signal retention**, not evidence of speech intelligibility, transcription accuracy, echo cancellation, or perceptual quality. A/B listen with actual consenting near/far recordings before using cleaned audio for coaching. Rerun tests on other FFmpeg versions, especially timing at the final marker.
