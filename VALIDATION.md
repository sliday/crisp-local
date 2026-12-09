# Acceptance record: Apple Silicon macOS, 8 December 2026

**Validated for consenting local calls and private recording.**

| Path | Observed result |
| --- | --- |
| Full attached real recording → local Parakeet | 1,390.56 s of stereo Opus decoded; 305 timestamped segments in 67.57 s (~20.6× real time). Earliest timestamp 12.08s, final 1,389.52s. One spot-check error: GuardDuty → WarDuty. This is not a WER benchmark. |
| Speaker provenance | Legacy stereo file was effectively dual mono, not two people on separate channels. Calendar invites do not prove who spoke; actual labels were 24 turns per speaker. Raw ASR deliberately has no speaker names. |
| Labeled reference → actual local coach | Local Ollama processed all 3 windows of the 48-turn import. Qwen 4 35B accepted 11 quote-anchored items. Its observations about communication were useful; a literal quote check alone did not prevent overconfident inferences about a deadline and a product idea. Accompanying sample review distinguishes hand-checked conclusions from machine output. |
| Host → real ASR → review, player, handoff | Replayed two distinct 14s excerpts of the supplied file as explicitly labeled test tracks through authenticated HTTP. Checked different recognized phrases on the correct tracks, state, both audio files and player/handoff output. This is a coded-track test, **not** evidence that live browser capture works. Deterministic evidence-only review used for this test. |
| Chrome client → actual host | Two generated tones encoded in WebM/Opus; simulated lost response, retry, byte equality of both outputs, decoding, mic-window persistence and final queued state passed. |
| Automated regressions | 18 browser-free tests for host, extension delivery, URL/stream broker and review. Separate controller lifecycle mock passed (dev-only fake IndexedDB); no browser in these tests. |
| macOS device CLI | Compiled, enumerated seven actual devices without opening a stream. Synthetic WAV round-trip and permission/consent guards passed. Native two-track import corrected an injected 200ms offset; incomplete session rejected. No driver installed or default device changed. |
| gbrain | Synthetic disposable PGLite: idempotent same-revision commit, modified payload rejected, get and keyword search passed, no embeddings or write-through. Enforced deny-network wrapper rejected nested sandboxing here before DB access. **First strict Terminal round-trip is pending**: run `./review/smoke`. Neither the user's regular brain nor the private production brain received the attached meeting. |
| Live browser/hardware | **Not verified.** Chrome for Testing aborted during macOS application registration before extension startup. Browser launches stopped; we did not change crash-reporting settings, launch another browser, or access an actual Meet/microphone. Verify real toolbar activation, permission, playback, mute, disconnect, overlap, full-length call quality and durable finish before cutover. |

## v0.6: background recorder and Meet widget

The installed regular Aside browser showed extension 0.6.0 with a real offscreen background-recorder.html context and a single bottom-left Record control in the existing Meet tab. Zero active/pending tab captures were reported before upgrade. No live call or physical microphone was recorded as part of this test. The on-Mac recording list contained the existing reviewed import only.

A separate real-browser localhost rehearsal used the production engine, noise worklet, two MediaRecorders, durable IDB and receiver, but substituted generated audio for Chrome tab capture and used an isolated temporary receiver. Off by default: 3.78 seconds on both tracks, 63 decodable Opus frames each, mic RMS exactly zero. Explicit synthetic mic: 5.70 seconds on both tracks, 95 frames each, one 2.728-second mic interval, mic RMS 0.149 while enabled and zero after off. Both sessions finalized and were removed from the temporary store. No hardware capture requests. This is not a recording of a real Meet or proof of browser permission on a particular future call.

## Repeat without launching Chrome

```sh
node --test tests/core.test.mjs tests/browser/broker.test.mjs review/test.mjs extension/tests/delivery.test.mjs
node extension/tests/helper.integration.mjs   # ffmpeg on PATH
make -C audio test test-import
```

`tests/acceptance.mjs` exercises the entire recorder backend using either two caller-supplied speech clips or synthesized speech. Pass `CRISP_TEST_ME`/`CRISP_TEST_REMOTE` (paths to actual WebM files), `CRISP_TEST_ME_TERM`/`CRISP_TEST_REMOTE_TERM` (distinct regex fragments in the corresponding speech). The default macOS `say` fixture produced an empty audio file in this sandbox; the successful test used explicit clips. This does not open a browser, microphone or brain. The default tests never start Chrome for Testing. See `tests/browser/README.md` for limits of the optional lab harness.

## The go/no-go call

1. Start the regular browser and helper yourself, on a short, consenting call. Verify both visible meters and use headphones. Speak distinct phrases on each side, alternate and overlap, then turn the recorder mic **off**, not just Meet mute. Closing a tab should not lose a known final phrase after normal stop.
2. Replay both tracks. Check the right voice owns each phrase, no remote-audio echo leaks into self, no private aside appears, start and tail match, and timestamps are useful. Turn off helper mid-call, restore it, verify delivery once. An interrupted prefix must be labeled partial, not complete.
3. Run normal Terminal `./review/smoke`, then ingest a non-sensitive test call. Verify receipt plus `./review/search`/`./review/get`; do not target any cloud-synced brain. Only then enable `--auto-ingest`.
4. Shadow a normal-length real call, review at least one challenging moment against its audio and secure your historical exports. **Only then** decide whether to cancel. No subscription changes were made.

## v0.2 live noise upgrade

`extension/dsp/` contains the unmodified RNNoise WASM model/library and a new local AudioWorklet. Remote denoising feeds both the remote recording and physical playback; the mic recording has an independent filter. `audio/live-mic/` supplies the **separate** outgoing macOS physical-mic → RNNoise → BlackHole 2ch path needed for the person on the other end. BlackHole 2ch was absent on the test Mac. `Check Noise Setup.command` only builds the helper and lists metadata, never opens a mic. Existing extensions must be reloaded before the new DSP is available. The [noise checklist](NOISE.md) supersedes the earlier capture-only behavior.

Browser-free tests used the actual WASM, rendering silence, independent states, noise, and the supplied speech excerpt plus injected noise. A stationary synthetic noise bed fell by 14.4 dB. Aligned noisy-speech output correlation to the reference excerpt was 0.983 with 960 samples (20 ms) of algorithmic delay. An additional offline archive cleanup option preserves sample counts; its synthetic stationary noise tests measure about 8 dB of attenuation. These are **not** benchmarks of noise removal in real Meet or guarantees about speech intelligibility or call latency. No real device, browser, OS noise setting or account was touched. No accent conversion is implemented.

## v0.3: names, recoverable audio, and a Meet control surface

See [speaker test and workflow](SPEAKERS.md). New end-to-end paths distinguish anonymous acoustic groups, provisional enrolled-voice names, and imported/human-confirmed names. The local player supports group/turn correction, named Markdown, playback and timeline filtering. The [private native files backend](review/audio-storage.md) passed a real disposable gbrain storage, dedup and source-deleted restoration test. The browser widget at bottom left uses isolated Meet-only UI; page gestures cannot grant tab capture, consent, or mic-on. Its message authorization and state lifecycle passed mocks.

## v0.4: Werman speech filter

Pinned upstream Werman v1.22 browser WASM rebuilt byte-identically from included corresponding source. Real worklet initialization, both gate presets, arbitrary render quanta, state independence, startup errors, speech/noise A/B/C and classic rollback covered without opening Chrome. Browser-free combined regressions: 40/40 passed plus controller lifecycle simulation. Noise-only interval in one local call excerpt with added hum/hiss: 26.09 dB attenuation (Werman balanced) versus 13.13 dB (Classic); 30 ms versus 20 ms algorithmic alignment. No claim about live latency, all noise types or listener preference. See [settings and evidence](tools/werman/README.md) and native backend docs.

## v0.5.0: no manual pairing

The installed Aside browser reloaded v0.5.0. With the new receiver port initially unused, opening the installed extension in recovery mode started its native companion and reported **Connected** and **Local delivery ready**. The v2 health check then succeeded; the existing reviewed session was unchanged. This check did not start a recording, request tab audio or open a microphone. The new receiver uses loopback port 47832 and can coexist with the idle legacy receiver on 47831. On this Mac the user-scoped host registration is already installed. No login, token entry, pasted secret or Terminal is needed for normal use. Tests cover origin checks, cold startup, host identity proof, rejection of a wrong receiver, loss of a connection and automatic retry. A live end-to-end consenting recording remains a separate acceptance check.

The final v0.6 synthetic rerun also verified the worker notification saw idle/saved after Stop. Default mic off: 53 Opus frames/3.18 seconds per track, mic RMS zero. Explicit synthetic mic: 80 frames/4.80 seconds per track, mic interval [0,2.60], RMS zero after mic-off. The browser worker/capture source and pairing were simulated for these audio runs. The real installed library, in-call widget and Chrome offscreen context were checked independently without recording the call.

## v0.6.1: Local mic default

Every explicitly started recording defaults to including the owner's independent recording microphone (labeled via `CRISP_SELF_NAME`, default **Me**). The widget and direct toolbar/shortcut now default to mic included. A call-specific mic exclusion is honored when Chrome requires the toolbar gesture; live Mic off remains available. The engine still requires a genuine start command and does not silently substitute remote-only if mic permission is denied. A remote or mixed voice is not assigned the owner's name based on this preference. All automated tests passed; the real-browser synthetic tests covered explicit local-mic capture and mute boundaries.

## v0.7.0: Record starts this call directly

The bottom-left Record button uses the current Meet document's signed inbound receiver path, not Chrome tabCapture. No pinned icon, chooser or deferred toolbar intent. A first-use browser microphone permission continues that specific Record action; cancellation or denial does not silently record remote-only. A zero-source report means no observed remote receiver yet, not verified remote sound. Widget speaker playback stays native. No original speaker output is muted or replaced.

143 automated checks passed across extension, worker, native authority, receiver and review suites. Two hardware-free recordings in normal Aside exercised real local WebRTC receivers, Werman, encoding, IndexedDB and local HTTP delivery. The final run decoded 15.96 seconds per Opus track: zero solo/self RMS and remote RMS 0.1413 and 0.1459 for two successive peers. Ending capture left the second peer alive. No mic, desktop, tabCapture or speaker output used. The fixture simulated Chrome runtime/worker transport and used an ephemeral signing key; these are not results from an actual Google Meet call or physical microphone. One-time mic permission and the actual recording flow still require user consent in the real browser.

## v0.7.2: installed recorder verification and local start trace

A real read-only probe in the installed Aside profile reproduced an unbound idle/error response from the recorder. Its genuine verification message had the correct extension URL and no tab, but no sender.documentId, even though Chrome listed the actual offscreen context with its own documentId. The original widget flattened this error into ordinary idle. No new session, pending journal, or capture lease was found for the failed test. The browser reported microphone permission already granted.

When sender.documentId is absent, the new worker accepts a non-tab, top-level engine sender only if an unrestricted same-URL context query returns exactly one context and it is Chrome's offscreen document with tabId -1 and a nonempty document ID. A supplied identity must still match. Real tabs and ambiguous contexts are rejected. The same installed probe subsequently returned verified=true, phase=idle, unboundFailure=false in v0.7.2. No live call, device or session was opened by this verification. 156 automated checks passed. Recordings → Recording diagnostics shows failure stages for the most recent 80 events. The trace retains only local timestamps and fixed stage labels; it is not telemetry and is not retroactive.

## v0.7.3: pre-join controls

The recognized English Meet pre-join page now shows “Join the meeting to record” instead of a Record button. A stale click is checked again. If admission is pending, the widget waits for the visible in-call leave control. Joining does not start capture; a solo participant can click Record after joining. All 157 regression tests passed, including a simulated lobby-to-call transition. The release check did not join a meeting or use a microphone.

## v0.7.4: no recorder widget before admission

The existing room URL no longer suffices to show idle recording controls. The widget is hidden from the first paint until a visible in-call leave control is detected and no join control is visible. The same test runs again on Record. An unknown layout or an admission screen with no join button cannot start capture. Live Stop remains available during temporary control redraws. The simulated transition, stale-click and live-Stop checks passed as part of 159 automated tests. No real call was joined by the test.

## v0.7.5: consent and recording outcomes

The mic choice is visible before capture and independent of Meet mute. Each new recording is a separate session. The toolbar now verifies the foreground top-frame document and the widget's joined-state/mic choice, including immediately before engine dispatch. The inbound widget path does its final check before the time-sensitive MAIN-to-engine handoff. A refused, closed or timed-out first-use prompt cannot start capture. If the Meet window does not regain focus in time, retry from the call. A confirmed end screen can show a dismissible receipt only for a locally witnessed attempt or recording; it cannot start capture. Unknown state never becomes mic off. These changes do not merge sessions or alter stored audio.

162 automated tests passed (worker, widget, broker, engine, library and helper). Browser-rendered widget fixtures use simulated status only, and were checked at desktop and phone widths. No real Meet admission, live capture, hardware playback, or first-use focus restoration was verified for this release. The v0.7.4 state atlas is a historical artifact.

## v0.8.0: meeting receivers only

The recorder never opens a microphone and never taps a sender track, tab or desktop. The worker, widget and offscreen engine require the same meeting-receivers-v1 policy. Old mic-grant pages and device selectors are removed. A silent legacy self container is not a recording of your voice. **This release omits unmuted self speech too. It is not a verified post-mute, two-sided call recorder.** Already saved recordings are unchanged. A real self track would require an authoritative post-mute source; polling the Meet toolbar and copying a sender track is not sufficient. Importing an authorized native full-call recording is a separate workflow.

The synthetic browser rehearsal decoded 162 Opus frames (9.72 s) per track. Self RMS and peak were exactly 0, with no mic windows. Remote RMS stayed nonzero during simulated unmute, mute, resume and peer replacement. The generated outgoing marker remained active independently of the simulated mute UI. No actual user audio, microphone, system capture or speaker output was used. This is not a live Google Meet test. The regression suite, including 172 tests, passed. Version 0.8.0 and removal of tabCapture were confirmed in the installed browser, with no active Meet room and an empty pending journal before reload.

## Local recording search

Verified on the installed Recordings page, without restarting the recorder: the same search returned a title and a spoken match. Opening the latter focused turn 24 of 48 in its existing file review; audio remained paused. A title-only recording without a transcript offered Finder, not a broken review action. A missing phrase returned no results. Clear restored the recent list and keyboard focus. At 375 px and 1280 px the two results and their actions fit without horizontal overflow. A synthetic playable review honored initial and subsequent turn fragments, reset an active filter, ignored an out-of-range turn and did not play audio.

Search contacts only the origin-checked native helper. It scans at most 40 recent recording entries and returns at most 40 matches, preferring title hits. Oversized files, metadata and transcripts have separate read limits; old players with no turn anchors are not offered as turn matches. No new permissions, transcript database, cloud integration or recording migration. The local test suite (`node --test extension/tests/*.test.mjs tests/*.test.mjs tests/browser/broker.test.mjs review/test.mjs`) passed 181 tests.

## Markdown review and copy actions

The installed browser rendered a synthetic local report with real headings, list, bold, code, and quote nodes. A test clipboard sink verified the full Markdown document and exact local review link without changing the user’s clipboard. A denied clipboard exposed selected text for manual copy; the link preserved `#turn-2` without playing audio. Mobile (375 px) and desktop (1280 px) had no horizontal overflow. Existing completed review players were refreshed separately, with unchanged transcripts, source audio, metadata and staged brain packets; search and turn links still resolved. No ingestion or recorder reload. The expanded suite passed 188 tests.
