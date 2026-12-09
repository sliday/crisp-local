# Local speakers: distinguish, name, recognize

**Anonymous labels are not identities.** The offline engine extracts normalized voice embeddings from Parakeet timing windows on the mixed or remote channel; this layer groups them by voice. To name `Speaker 1` for the current call, listen to examples and assign the name. To recognize that person in future calls, separately enroll a clean solo clip **with their permission**. Invite lists, account emails, wording, predicted gender/accent, screenshots and calendar rosters are not voice evidence. A gallery must exist before automatic names are possible.

## Setup and operations

The model is an optional one-time download; see the [engine setup](engine/README.md). Runtime does not transmit audio or query a voice service. Use a private local `CRISP_HOME` (default `~/Library/Application Support/CrispLocal`). `SESSION_DIR` is the full directory printed by `bin/crisp show ID`, not a meeting name. For example, from the project directory:

```sh
node speakers/manage.mjs list "$SESSION_DIR"
# Listen to several timestamps in player.html first.
node speakers/manage.mjs name "$SESSION_DIR" remote-01 'Alex Doe'
node speakers/manage.mjs turn "$SESSION_DIR" 19 'Casey Doe'   # 1-based display row; overrides cluster
./bin/crisp process "$SESSION_ID"                          # update local exports before ingest

# Separate, opt-in. Use 12–30s clean solo speech, not a whole meeting.
node speakers/manage.mjs enroll 'Alex Doe' '/path/solo.wav' --consent
node speakers/manage.mjs profiles
node speakers/manage.mjs forget PROFILE_UUID
```

The `--consent` flag records your confirmation that this speaker agreed to retaining a voiceprint for cross-call matching; it is **not** participant notification. A confirmed per-call name **does not** create a voiceprint or imply consent. Includes safeguards against duplicate names, ambiguous near-identical enrollments, too-short samples, and clips with inconsistent vectors. They cannot detect all mixed samples: the operator must check the audio. Enrollment uses up to 30 seconds; its short WAV/MP3/WebM input must be a local prerecorded file. It does not open a mic. Existing transcripts still contain prior labels after `forget`; correct or delete those independently if needed.

## Output semantics

Each row preserves the source text, timestamps and track. `speakerId` is a deterministic session-local ID, not a reusable identity, e.g. `remote-01`. `speakerSource` is `own-mic`, `imported-label`, `voice-cluster`, `voice-match`, `manual` or `uncertain`. For an enrolled match `speakerConfidence` is a cosine similarity, **not a probability**. `speakerTrust` is `estimated` for automatic matches and `unresolved` for anonymous or unclear speech. The voice system never verifies the identity of someone who is merely near the owner's physical mic: `own-mic` assumes the owner alone controls that track. A separate mic, a human-confirmed self label, or explicitly imported source labels can support self-coaching. An automatic voice match by itself is **not** confirmation for coaching. Shared room or echo? Correct the affected rows or use a mono mixed import rather than trusting near-mic identity. The review should never attribute someone else's anonymous speech to the owner.

Voice recognition infers a likely speaker for each **whole ASR span**. Windows 1.05–2.7s wide partition spans; insufficient homogeneous speech, conflicting cluster evidence, or very short replies get `Unknown`, not the previous talker's name. It does not align individual words, transcribe two people speaking simultaneously, or reliably detect overlapping speakers within a window. Anonymous speaker numbers are stable only with the same audio, ASR rows, model and algorithm. Thresholds rely on the current embedding model. Default clustering is conservative; meeting-specific acoustics, accents, devices, noise suppression, short utterances, similar voices, and voice changes affect results. No authentication or access-control decisions should depend on this feature. Enrollment/profile comparison checks model ID, cosine, minimum margin over the next identity, and agreement across multiple windows. Unknown identities can still be mistaken for enrolled ones: always replay consequential attributions.

## Privacy and recovery

`speakers.json` records per-session cluster IDs, example timestamps, attribution sources and correction fingerprints; `speaker-labels.json` records explicit cluster/turn corrections. Neither stores numeric voice vectors. Editing the transcript or changing the cluster partition invalidates stale mappings rather than applying a name to a different person. If necessary, inspect and move the stale labels file outside the session, reprocess, listen, and reapply the relevant names. The manager edits sidecars, not an already committed gbrain snapshot. Regenerate and follow the brain's revision policy for previously ingested pages.

Only an explicit `enroll` writes reusable biometrics: `${CRISP_HOME}/voiceprints/<uuid>.json` with mode 0600 under a private 0700 directory. Single-clip centroids, names, model ID and consent timestamp remain there, **not in meeting handoffs or gbrain**. Numeric vectors used during inference and enrollment are restricted to process memory and temporary private `crisp-voices-*` folders; ordinary success/errors remove them. A force-kill or power loss can leave scratch in the system temp directory. The source audio and visible meeting names remain personal data; FileVault, account permissions, backups and deletion policy still matter. `forget` removes only the selected reusable voiceprint. No auto-enrollment, external lookup, silent clip export or remote model calls.

## Measured, not assumed

`node --test speakers/test-speakers.mjs` verifies deterministic anonymous separation on controlled vectors, low-margin rejection, abstention on conflicting/short spans, explicit enrollment consent, human corrections, stable hashes, and no new voice gallery on imported/anonymous runs. These are logic tests, not accuracy estimates.

On the attached 23:10 recording, 585 real model windows covering 305 raw Parakeet spans produced two anonymous clusters with 69 and 187 spans, and 49 unknowns. No enrollee names, reference transcript or roster entered the recognition run. Comparing *afterward* to the imported labels by each span's midpoint, 301 spans had reference coverage. Among 255 assigned/scorable spans, 241 agreed with the best post-hoc mapping (94.5%); 14 disagreed and 46 scorable spans were unassigned. Four spans extended beyond the final reference marker, including one assigned. This is a one-call span count, not a verified cross-call identification rate or duration-weighted diarization error rate. Name assignment needs a human or an independently enrolled profile; the metric deliberately doesn't hide the unknowns.
