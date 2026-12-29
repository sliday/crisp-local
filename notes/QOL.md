# Crisp quality-of-life list

Ranked by RICE: reach (1-10) x impact (0.5-3) x confidence (0-1) / effort (days). The inputs are estimates, not usage data.
Edit `qol.tsv`, then run `node notes/rank-qol.mjs`. 431 ideas: 295 done, 78 open, 1 waiting for a decision, 57 dropped.
Open ideas come first.

| Rank | RICE | Status | Area | Improvement | ID |
|---:|---:|---|---|---|---:|
| 1 | 16.8 | decide | Calls | Use the automatic device while a chosen device is unplugged (privacy choice: may open another mic) | 23 |
| 2 | 7.0 | next | Command line | process, clean, ingest and unlock accept a short ID too | 428 |
| 3 | 6.5 | next | Setup | First-run checklist: driver, permission, select Crisp in the call app | 25 |
| 4 | 6.3 | next | Calls | Detect echo when the speaker plays on open MacBook speakers | 105 |
| 5 | 6.3 | next | Calls | Count engine pauses in the call list, beside the dropouts | 429 |
| 6 | 6.0 | next | Access | Larger text sizes in the panel | 74 |
| 7 | 6.0 | next | Performance | Stop engine reports at the source when nobody looks, not only in the app | 156 |
| 8 | 6.0 | next | Performance | Panel first layout under 50 ms (measured: 100 ms) | 357 |
| 9 | 6.0 | next | Calls | Show how long the voice model still needs, from its last load | 431 |
| 10 | 5.6 | next | Recordings | Badge when a review is ready | 67 |
| 11 | 5.3 | next | Controls | Hold a key to hear unprocessed sound for a moment | 122 |
| 12 | 5.3 | next | Setup | Put engines and models inside the app, so it works without the external drive (measured: 23 MB without the 14 GB accent models) | 26 |
| 13 | 5.2 | next | Recordings | Name a recording from its calendar title, locally | 68 |
| 14 | 5.2 | next | Support | UI snapshot check in the harness | 93 |
| 15 | 5.2 | next | Controls | Mute button for Crisp Microphone in the panel | 119 |
| 16 | 5.2 | next | Controls | Scroll on a card to change noise strength | 120 |
| 17 | 5.2 | next | Test Mic | Keep the last three tests for comparison | 128 |
| 18 | 5.2 | next | Test Mic | Draw both takes as small waveforms | 129 |
| 19 | 5.2 | next | Recordings | Retry button for a failed review | 133 |
| 20 | 5.2 | next | Support | Weekly check that runs crisp-test --quick when idle | 135 |
| 21 | 5.2 | next | Access | Clear focus ring on the panel buttons | 139 |
| 22 | 5.2 | next | Controls | Choose your own key for the global shortcut | 161 |
| 23 | 5.2 | next | Controls | Global key that starts and stops a mic preview | 162 |
| 24 | 5.2 | next | Test Mic | Loop a short part while you switch between takes | 164 |
| 25 | 5.2 | next | Recordings | Copy a link to one turn of a review | 245 |
| 26 | 5.1 | next | Recordings | Suggest old recordings to delete, never delete alone | 63 |
| 27 | 5.0 | next | Performance | Test both engines at the same time under full CPU load | 252 |
| 28 | 5.0 | next | Calls | Warn when macOS voice isolation runs on top of Crisp | 257 |
| 29 | 5.0 | next | Calls | Say when the call app has muted its own microphone | 258 |
| 30 | 5.0 | next | Performance | Fewer context switches of the app while no call runs | 358 |
| 31 | 4.8 | next | Calls | Match the speaker volume keys to Crisp Speaker | 107 |
| 32 | 4.8 | next | Calls | Keep the engine warm for one minute after a call for quick rejoins | 108 |
| 33 | 4.8 | next | Clarity | Small dot in the menu bar icon while the Meet recorder runs | 114 |
| 34 | 4.8 | next | Calls | Lower Auto Volume by itself when the microphone clips | 152 |
| 35 | 4.8 | next | Test Mic | Compare a new test with the last call, in dB | 259 |
| 36 | 4.8 | next | Test Mic | Say which background sound was found: fan, keys or voices | 261 |
| 37 | 4.8 | next | Support | crisp-test runs only checks that the changed files can break | 282 |
| 38 | 4.8 | next | Performance | Measure the first sound of a call after a night of sleep | 287 |
| 39 | 4.8 | next | Test Mic | Play the same second of both takes one after the other | 323 |
| 40 | 4.7 | next | Calls | bin/crisp calls shows the call that goes on now | 317 |
| 41 | 4.5 | next | Controls | Right-click menu on the icon: Settings, Pass through, Quit | 121 |
| 42 | 4.5 | next | Test Mic | Add sample noise to a test, to hear the cleaning in a quiet room | 130 |
| 43 | 4.5 | next | Setup | Update button in Settings when the project is newer | 167 |
| 44 | 4.5 | next | Recordings | Skip pauses uses measured sound, not only the transcript | 274 |
| 45 | 4.5 | next | Access | Dynamic Type sizes in the settings captions | 312 |
| 46 | 4.5 | next | Recordings | Copy several turns that you select, with their times | 327 |
| 47 | 4.5 | next | Access | VoiceOver label for the running call row with minutes only when they change | 359 |
| 48 | 4.5 | next | Privacy | Show in Settings when the call list file was last written | 361 |
| 49 | 4.5 | next | Setup | Offer Launch at login once when another copy opens at login | 363 |
| 50 | 4.5 | next | Clarity | Short text under the spectrum the first time the panel opens in a call | 364 |
| 51 | 4.2 | next | Test Mic | Show the noise number of both takes when you change settings | 175 |
| 52 | 4.2 | next | Support | Test the panel in dark mode and high contrast for cut text | 384 |
| 53 | 4.2 | next | Performance | Measure how long a microphone change takes in a call, with a limit | 386 |
| 54 | 4.0 | next | Access | Keyboard focus order through the panel | 73 |
| 55 | 4.0 | next | Setup | Uninstall command that removes the app, login item and cables | 127 |
| 56 | 4.0 | next | Calls | Keep sound through a change of sample rate on the real device, with a test | 256 |
| 57 | 4.0 | next | Support | Test that a call survives a restart of the macOS sound service, on request only | 307 |
| 58 | 4.0 | next | Calls | Warn before a call when another app uses most of the processor | 313 |
| 59 | 3.8 | next | Calls | Lighter noise model when the Mac is hot or in Low Power Mode | 109 |
| 60 | 3.8 | next | Performance | Memory limit check for the app and engines in the one-hour soak test | 253 |
| 61 | 3.8 | next | Support | Test the panel texts with the longest device names that macOS allows | 413 |
| 62 | 3.6 | next | Calls | Lower the speaker cleaning when music is shared in a call | 98 |
| 63 | 3.6 | next | Recordings | Mark turns with a star and list them on top | 247 |
| 64 | 3.5 | next | Recordings | Old review pages get the new keys and the saved position on demand | 176 |
| 65 | 3.5 | next | Design | Same height of the panel while a call starts and ends | 194 |
| 66 | 3.5 | next | Design | Spectrum colours for Increase Contrast | 216 |
| 67 | 3.0 | next | Command line | bin/crisp how opens the notes tab with --open | 305 |
| 68 | 3.0 | next | Recordings | Cancel button during sync | 183 |
| 69 | 3.0 | next | Calls | Suggest a wired microphone when Bluetooth calls show many dropouts | 208 |
| 70 | 3.0 | next | Performance | Slower spectrum updates on battery, not only in Low Power Mode | 217 |
| 71 | 3.0 | next | Setup | Name the call app in the hint and show where its microphone menu is | 219 |
| 72 | 2.8 | next | Calls | Shortcuts app actions for on, off and pass-through | 99 |
| 73 | 2.8 | next | Privacy | Show and clear the saved positions of review pages | 197 |
| 74 | 2.4 | next | Engine | Keep the noise model unpacked on disk, so the engine starts sooner | 430 |
| 75 | 2.4 | next | Calls | Turn on a Focus mode during a call | 100 |
| 76 | 2.4 | next | Calls | Hint for Auto Volume when several calls in a row were too quiet | 206 |
| 77 | 2.4 | next | Test Mic | Choose the length of a test: 4, 8 or 15 seconds | 224 |
| 78 | 2.4 | next | Performance | Count wakeups of the idle app in the harness, with a limit | 311 |
| 79 | 2.0 | next | Calls | Restart an engine whose dropouts rise steadily | 220 |
| 80 | 64.0 | done | Calls | Restart sound faster after AirPods reconnect | 22 |
| 81 | 60.8 | done | Setup | Find the engines again when the drive mounts after login | 102 |
| 82 | 56.0 | done | Clarity | Mark which card has the problem when the menu icon shows one | 24 |
| 83 | 54.0 | done | Calls | Ask before Quit cuts the sound of a running call | 1 |
| 84 | 50.0 | done | Controls | Settings window remembers its position | 16 |
| 85 | 48.0 | done | Calls | Keep App Nap away from call detection, so a call starts with sound | 2 |
| 86 | 47.5 | done | Performance | Check devices in the background with a third of the queries, so a busy Mac never freezes the panel | 101 |
| 87 | 40.0 | done | Recordings | Recordings folder button explains itself before the first recording | 20 |
| 88 | 36.0 | done | Clarity | Menu bar icon shows waiting, cleaning, pass-through or problem | 4 |
| 89 | 36.0 | done | Performance | Real-time scheduling for the noise engine, so a busy Mac does not make speech jump (measured: 20 drops before, 0 after) | 110 |
| 90 | 35.0 | done | Clarity | Device menus show Bluetooth, USB or Built-in | 14 |
| 91 | 34.2 | done | Performance | Draw no spectrum while the panel is closed | 3 |
| 92 | 33.6 | done | Setup | Warn when two copies of Crisp are open, with a button to quit the other | 6 |
| 93 | 32.4 | done | Engine | When the engine dies in a call, your unprocessed voice passes at once until the new engine is ready | 423 |
| 94 | 32.0 | done | Setup | Launch at login shows when it opens another copy, and one click repairs it | 5 |
| 95 | 32.0 | done | Setup | Tell the user when the project drive is not connected | 27 |
| 96 | 32.0 | done | Design | Same new icon in the browser extension | 75 |
| 97 | 31.5 | done | Calls | React to device changes through CoreAudio events instead of the 0.75 s poll | 21 |
| 98 | 30.0 | done | Controls | Esc and Cmd-W close Settings | 15 |
| 99 | 28.0 | done | Calls | Notifications also show while a Crisp window is in front | 405 |
| 100 | 27.0 | done | Setup | Show microphone permission in Settings, with a button to fix it | 10 |
| 101 | 27.0 | done | Controls | Reset to Recommended for noise settings | 17 |
| 102 | 26.7 | done | Clarity | Quiet messages leave by themselves; errors stay | 11 |
| 103 | 26.7 | done | Controls | Cmd-1 and Cmd-2 switch microphone and speaker cleaning | 13 |
| 104 | 25.6 | done | Calls | Say when the microphone sends exact silence (muted or no permission) | 7 |
| 105 | 25.6 | done | Calls | Say when a call app uses your microphone without Crisp | 8 |
| 106 | 24.0 | done | Engine | Find the audio devices with fewer questions to macOS, so the engine starts sooner after a device change | 424 |
| 107 | 24.0 | done | Clarity | Show how long the call has been cleaned | 12 |
| 108 | 24.0 | done | Privacy | Accent stops when its microphone or output is unplugged, so a call never hears the default microphone instead | 143 |
| 109 | 22.5 | done | Performance | Read a recording's status file only when it changed | 9 |
| 110 | 22.5 | done | Support | Copy Diagnostics button and version in Settings | 18 |
| 111 | 22.5 | done | Support | Keep the last 200 engine lines for diagnostics | 41 |
| 112 | 21.6 | done | Setup | bin/install-app: build, verify, swap and restart; refuses during a call | 19 |
| 113 | 21.3 | done | Support | bin/crisp doctor warns when less than 5 GB is free | 391 |
| 114 | 21.0 | done | Performance | Slow the idle poll on battery once device events exist | 42 |
| 115 | 20.0 | done | Clarity | Plain words for engine errors, raw text behind Details | 39 |
| 116 | 19.2 | done | Support | Automatic test of install-app: call on pass-through, call that starts during the copy, --wait | 226 |
| 117 | 18.7 | done | Calls | No lost notification when you answer the macOS permission question late | 406 |
| 118 | 18.0 | done | Support | install-app says when the last test run did not hold all checks | 366 |
| 119 | 18.0 | done | Tests | The test report names a failed test of a long list | 425 |
| 120 | 18.0 | done | Support | Rollback command for the last installed app | 90 |
| 121 | 17.5 | done | Calls | Notification when a device is unplugged in a call (off until you turn it on) | 393 |
| 122 | 16.0 | done | Support | install-app says when the last test run is days old | 368 |
| 123 | 16.0 | done | Test Mic | Short live hint that fits in the panel at its normal width | 394 |
| 124 | 16.0 | done | Calls | A newer notification takes the place of the old one of the same side | 415 |
| 125 | 15.0 | done | Support | Copy button on error text | 40 |
| 126 | 14.0 | done | Clarity | Say "Reconnecting" instead of an error during a quick restart | 29 |
| 127 | 13.5 | done | Controls | One switch for both sides | 31 |
| 128 | 13.5 | done | Support | crisp-test prints the slowest checks | 91 |
| 129 | 13.5 | done | Support | No false alarm about engine speed on a quiet Mac | 417 |
| 130 | 13.3 | done | Calls | Copy one line of the call list, to paste in a message to support | 227 |
| 131 | 12.0 | done | Recordings | bin/crisp list names the command that tries a failed review again | 416 |
| 132 | 12.0 | done | Access | Spectrum has a spoken level value | 70 |
| 133 | 12.0 | done | Access | Respect Increase Contrast in cards | 71 |
| 134 | 12.0 | done | Access | Respect Reduce Transparency | 72 |
| 135 | 11.7 | done | Controls | Global shortcut for pass-through | 33 |
| 136 | 11.3 | done | Clarity | Summary after a call: length and noise removed | 36 |
| 137 | 10.7 | done | Test Mic | Say when the test recording was silent | 54 |
| 138 | 10.7 | done | Settings | Open Settings on the tab used last | 81 |
| 139 | 10.7 | done | Support | Build number from the Git commit | 88 |
| 140 | 10.7 | done | Support | doctor shows how much of the last call was not cleaned and why | 228 |
| 141 | 10.7 | done | Support | install-app --wait says how long the call has run | 231 |
| 142 | 10.7 | done | Command line | bin/crisp calls names all microphones, changes and silence, like the app | 367 |
| 143 | 10.7 | done | Settings | Device names survive a restart, also when the device is not connected | 392 |
| 144 | 10.5 | done | Calls | Show the time since a call started in the tooltip of the menu bar icon | 230 |
| 145 | 10.0 | done | Performance | Decode telemetry off the main thread | 43 |
| 146 | 10.0 | done | Performance | Send telemetry at 5 Hz while the panel is closed | 44 |
| 147 | 10.0 | done | Test Mic | Keys ⌘O and ⌘P play the takes (Space would block keyboard use of the switches) | 52 |
| 148 | 10.0 | done | Calls | Show the noise removed on both sides as one number in the menu bar help text | 148 |
| 149 | 9.6 | done | Clarity | Steady readout of removed noise, averaged over the call | 35 |
| 150 | 9.6 | done | Calls | Remember noise settings for each microphone | 37 |
| 151 | 9.6 | done | Performance | Real-time scheduling for the Werman microphone engine (measured under full load: slowest block 29-56 ms to 1 ms) | 145 |
| 152 | 9.6 | done | Support | install-app runs the app self test on the new copy before it replaces the old one | 233 |
| 153 | 9.0 | done | Settings | Export and import settings | 83 |
| 154 | 9.0 | done | Clarity | Show key shortcuts in one help popover | 158 |
| 155 | 9.0 | done | Calls | A loading voice model is shown as loading, not as an engine problem, and sends no notification | 427 |
| 156 | 9.0 | done | Performance | Find why the live noise engine got slower (macOS lowers the clock between blocks: up to 3.5 ms of 10 is normal on a quiet Mac) | 414 |
| 157 | 8.8 | done | Calls | Show the input level warning when speech clips | 103 |
| 158 | 8.8 | done | Support | install-app checks free disk space before the build | 232 |
| 159 | 8.6 | done | Calls | Warn when AirPods run in low-quality headset mode, suggest the MacBook mic | 38 |
| 160 | 8.0 | done | Test Mic | Play tests through the chosen speaker, not the system default | 58 |
| 161 | 8.0 | done | Recordings | Keyboard control in the review page (J, K, L) | 66 |
| 162 | 8.0 | done | Design | Label the strength slider Light, Balanced, Full | 80 |
| 163 | 8.0 | done | Settings | Hide BlackHole names when all is connected | 82 |
| 164 | 8.0 | done | Settings | Explain Werman and DeepFilterNet3 in one line each | 84 |
| 165 | 8.0 | done | Settings | Show expected delay for each accent mode | 85 |
| 166 | 8.0 | done | Support | crisp-test reuses builds when no source changed | 92 |
| 167 | 8.0 | done | Privacy | Delete the test recording on request | 96 |
| 168 | 8.0 | done | Setup | Say when the installed app is older than the project | 125 |
| 169 | 8.0 | done | Support | Keep only the five newest rollback copies | 137 |
| 170 | 8.0 | done | Privacy | Same device guard in the backup Python noise engine (the app does not use it) | 144 |
| 171 | 8.0 | done | Calls | List the last five calls with length and noise removed, on this Mac only | 151 |
| 172 | 8.0 | done | Support | Automatic test of the shortcut and the player, now checked by hand | 168 |
| 173 | 8.0 | done | Support | install-app --list shows the earlier copies with their dates | 234 |
| 174 | 8.0 | done | Access | VoiceOver says rough call for orange lines in the call list | 239 |
| 175 | 8.0 | done | Command line | bin/crisp suggests the nearest command after a typing error | 249 |
| 176 | 8.0 | done | Settings | Undo after an import of settings | 269 |
| 177 | 8.0 | done | Command line | bin/crisp list accepts title words as a filter | 277 |
| 178 | 8.0 | done | Command line | bin/crisp help COMMAND shows one command | 278 |
| 179 | 8.0 | done | Test Mic | Switch between Original and Processed without restarting playback | 51 |
| 180 | 8.0 | done | Test Mic | Retest last clip with new settings, no new recording | 55 |
| 181 | 8.0 | done | Recordings | Show the last recording and its state in the panel | 59 |
| 182 | 8.0 | done | Recordings | Progress count during sync | 60 |
| 183 | 8.0 | done | Recordings | Open the newest review directly | 61 |
| 184 | 8.0 | done | Recordings | Show space used by recordings | 62 |
| 185 | 8.0 | done | Access | VoiceOver announces state changes | 69 |
| 186 | 8.0 | done | Support | bin/crisp doctor lists the installed app and its version | 87 |
| 187 | 8.0 | done | Clarity | Shorter name for long device names in the card | 116 |
| 188 | 8.0 | done | Calls | Say in Settings when macOS blocks notifications of Crisp, with a button to its settings | 396 |
| 189 | 8.0 | done | Calls | Notification says when the trouble of a call is over | 407 |
| 190 | 7.0 | done | Calls | Keep pass-through sound while an engine restarts | 49 |
| 191 | 7.0 | done | Performance | Report dropouts per call in diagnostics | 111 |
| 192 | 7.0 | done | Calls | Name the reason beside not cleaned: engine, model load or switch by hand | 229 |
| 193 | 7.0 | done | Settings | Undo for Reset to Recommended for ten seconds | 235 |
| 194 | 7.0 | done | Calls | Show the reason for not cleaned in the card during the call, not only after it | 264 |
| 195 | 7.0 | done | Calls | Say which device was unplugged, by name | 265 |
| 196 | 7.0 | done | Calls | Warn in the call list when the slowest engine block came close to the limit | 288 |
| 197 | 7.0 | done | Calls | Show the call list line of the running call, not only finished calls | 289 |
| 198 | 7.0 | done | Test Mic | Show the last test again after a restart of Crisp | 369 |
| 199 | 7.0 | done | Calls | Say in the device menu which device a stand-in replaces | 370 |
| 200 | 7.0 | done | Test Mic | Show noise removed in the last test | 56 |
| 201 | 7.0 | done | Design | Shorter technical text in Settings, details behind an info button | 79 |
| 202 | 7.0 | done | Calls | Remember the call app and skip the hint for apps you exclude | 104 |
| 203 | 7.0 | done | Clarity | Explain what pass-through means at first use | 115 |
| 204 | 7.0 | done | Performance | Pause the spectrum drawing in Low Power Mode | 154 |
| 205 | 7.0 | done | Performance | Skip the check for a second copy while no app starts | 157 |
| 206 | 7.0 | done | Settings | Show which microphones have their own noise settings | 166 |
| 207 | 7.0 | done | Access | VoiceOver reads minus dB as decibels less noise | 240 |
| 208 | 7.0 | done | Recordings | Skip long silences while a review plays | 244 |
| 209 | 7.0 | done | Recordings | Show the time left at the chosen speed | 246 |
| 210 | 7.0 | done | Command line | bin/crisp calls prints the last five calls, with --json | 248 |
| 211 | 7.0 | done | Calls | Offer the last used device first in the menu after an unplug | 266 |
| 212 | 7.0 | done | Calls | Show in the call list which microphone was used | 267 |
| 213 | 7.0 | done | Recordings | Warn in the page when the sound file was moved or deleted | 276 |
| 214 | 7.0 | done | Command line | doctor names the login item and where it points | 280 |
| 215 | 7.0 | done | Calls | Say Connected again for a moment when an unplugged device returns | 290 |
| 216 | 7.0 | done | Settings | Say how many settings an import changed | 293 |
| 217 | 7.0 | done | Settings | Light, Balanced and Full as buttons beside the slider | 294 |
| 218 | 7.0 | done | Recordings | Digits 0 to 9 jump to tenths of the recording | 301 |
| 219 | 7.0 | done | Command line | bin/crisp list shows the newest recordings last ten first, with --all | 304 |
| 220 | 7.0 | done | Support | crisp-test names leftovers in the home folder after a run | 308 |
| 221 | 7.0 | done | Calls | Copy the whole call list, not only one line | 315 |
| 222 | 7.0 | done | Settings | Keep the slider in place when the preset names change weight | 320 |
| 223 | 7.0 | done | Recordings | List of all keys in the review page behind the question mark key | 325 |
| 224 | 7.0 | done | Support | crisp-test keeps the slowest engine frame of each run, to see a trend | 332 |
| 225 | 7.0 | done | Calls | Go back to the chosen device by itself after Use Mac Mic, when it returns | 337 |
| 226 | 7.0 | done | Calls | Go back to the own device only after it stays connected for two seconds | 371 |
| 227 | 7.0 | done | Calls | A click on a trouble notification opens the panel | 395 |
| 228 | 7.0 | done | Settings | Undo after Forget of device settings | 398 |
| 229 | 7.0 | done | Command line | bin/crisp calls --since for the calls of a day or a week | 399 |
| 230 | 7.0 | done | Support | Test that the short texts of Test Mic and the call state fit in the panel | 402 |
| 231 | 6.9 | done | Calls | Notification when noise cleaning stops in a call (off until you turn it on) | 28 |
| 232 | 6.8 | done | Design | Soft fade between card states | 76 |
| 233 | 6.8 | done | Design | Steadier spectrum colours in light mode | 77 |
| 234 | 6.8 | done | Clarity | Same wording for on, off and pass-through everywhere | 118 |
| 235 | 6.4 | done | Calls | Live test: break the noise engine in a call with test cables and measure the silence | 170 |
| 236 | 6.4 | done | Clarity | Say how long sound has been uncleaned, if longer than a minute | 172 |
| 237 | 6.0 | done | Clarity | Tooltip on the menu bar icon with the current state | 32 |
| 238 | 6.0 | done | Recordings | Remember playback position in the review page | 65 |
| 239 | 6.0 | done | Recordings | Search all transcripts from bin/crisp | 131 |
| 240 | 6.0 | done | Recordings | Speed button goes back with Shift-click | 275 |
| 241 | 6.0 | done | Support | Test for the undo of Reset and for hidden hints in the app controller | 283 |
| 242 | 6.0 | done | Performance | Catch the rare standstill of the engine (seen once in about 10 test runs): log when a loop round takes more than 25 ms | 418 |
| 243 | 6.0 | done | Settings | Open Settings on the tab used last (was already there) | 238 |
| 244 | 6.0 | done | Calls | Say in the call list that the microphone changed during the call | 314 |
| 245 | 6.0 | done | Command line | bin/crisp doctor exit code 1 when a call cannot start | 330 |
| 246 | 6.0 | done | Settings | Settings window opens on the screen where the pointer is | 344 |
| 247 | 6.0 | done | Recordings | Copy button gives the cleaned or original text and says which | 350 |
| 248 | 6.0 | done | Command line | bin/crisp list --largest adds the sum of all recordings | 352 |
| 249 | 6.0 | done | Command line | bin/crisp calls --copy puts the list on the clipboard | 353 |
| 250 | 6.0 | done | Test Mic | Live hint while you record: louder, good, too loud | 373 |
| 251 | 6.0 | done | Settings | Show the time of a call in its row when the call was yesterday or today in words | 383 |
| 252 | 6.0 | done | Command line | Tab completion for title words of list and search options | 388 |
| 253 | 6.0 | done | Command line | bin/crisp doctor names what uses most space when the disk is nearly full | 404 |
| 254 | 6.0 | done | Support | bin/crisp doctor says when notifications are on but macOS blocks them | 408 |
| 255 | 6.0 | done | Command line | bin/crisp list --since, with the same words as calls | 409 |
| 256 | 6.0 | done | Recordings | Playing turn button says how far away the turn is, up or down | 410 |
| 257 | 6.0 | done | Command line | bin/crisp play and how accept the ID that calls shows, also shortened | 420 |
| 258 | 6.0 | done | Settings | Sample button shows a stop symbol while it plays | 421 |
| 259 | 6.0 | done | Clarity | Explain the noise number: what 20 dB and 40 dB mean | 159 |
| 260 | 6.0 | done | Settings | Reset buttons only when something differs (was already there) | 237 |
| 261 | 6.0 | done | Settings | Backend choice without the word backend | 271 |
| 262 | 6.0 | done | Calls | Keep the last ten calls when the list is opened from the panel | 291 |
| 263 | 6.0 | done | Calls | Say in the call list how long the microphone was silent | 316 |
| 264 | 6.0 | done | Calls | Offer the built-in microphone with one click while the chosen one is unplugged | 318 |
| 265 | 6.0 | done | Support | install-app shows the test result of the code that it installs | 333 |
| 266 | 6.0 | done | Performance | No call list timer while the settings window is hidden | 335 |
| 267 | 6.0 | done | Calls | Say in the call list which two microphones were used in one call | 338 |
| 268 | 6.0 | done | Calls | bin/crisp calls names the recording of a call | 339 |
| 269 | 6.0 | done | Test Mic | Say when the test voice was too quiet for a fair comparison | 345 |
| 270 | 6.0 | done | Support | crisp-test warns when the slowest frame doubles against the last runs | 354 |
| 271 | 6.0 | done | Support | app-logic test builds its programs again only when sources changed | 355 |
| 272 | 6.0 | done | Test Mic | Say when the recording is too loud and distorts | 397 |
| 273 | 6.0 | done | Calls | Mark recorded calls in the call list of Settings, with a click to the review | 419 |
| 274 | 6.0 | done | Engine | Load the noise model while the engine looks for its devices (measured: model 0.3 s of 0.75 s) | 426 |
| 275 | 5.6 | done | Calls | Keep sound during the short gap when a healthy engine is replaced | 171 |
| 276 | 5.6 | done | Performance | Measure app CPU during a call in the harness, with a limit | 155 |
| 277 | 5.6 | done | Performance | Report the slowest engine block of a call in diagnostics | 255 |
| 278 | 5.6 | done | Recordings | Show how much time Skip pauses saves | 272 |
| 279 | 5.6 | done | Support | install-app says in one line what changed since the installed copy | 281 |
| 280 | 5.6 | done | Calls | Show dropouts for each hour from one hour on, so long and short calls compare fairly | 374 |
| 281 | 5.3 | done | Recordings | bin/crisp list shows date and length | 134 |
| 282 | 5.3 | done | Support | crisp-test --failed repeats only the failed checks | 138 |
| 283 | 5.2 | done | Settings | Hear an accent reference or voice sample before you choose it | 86 |
| 284 | 5.2 | done | Privacy | Show a line: all audio stays on this Mac | 95 |
| 285 | 5.2 | done | Privacy | List what the app stores and where | 97 |
| 286 | 5.2 | done | Clarity | Show which engine cleans the sound now | 117 |
| 287 | 5.2 | done | Setup | Remove a login item that points to a deleted app | 126 |
| 288 | 5.2 | done | Support | Test that a drive mounted after login makes Crisp ready | 136 |
| 289 | 5.2 | done | Calls | Keep separate speaker settings for each output device | 153 |
| 290 | 5.2 | done | Settings | Reset only the noise settings of the current microphone | 165 |
| 291 | 5.2 | done | Privacy | Export without file paths, so a settings file can be shared | 169 |
| 292 | 5.2 | done | Recordings | Escape closes the search in the review page and keeps the position | 243 |
| 293 | 5.2 | done | Command line | Shell completion for commands and titles | 250 |
| 294 | 5.2 | done | Support | Note in the log when macOS restarts its sound service | 262 |
| 295 | 5.2 | done | Settings | Say in the card when this device has its own noise strength | 270 |
| 296 | 5.2 | done | Command line | doctor says how much space recordings use | 279 |
| 297 | 5.2 | done | Access | Announce the end of a test recording in VoiceOver | 284 |
| 298 | 5.2 | done | Settings | One line that says which settings apply to all devices | 295 |
| 299 | 5.2 | done | Settings | Open the matching settings tab from Light cleaning in the card | 296 |
| 300 | 5.2 | done | Recordings | Show the title of the recording in the browser tab while it plays | 299 |
| 301 | 5.2 | done | Recordings | Copy one turn with its time from the review page | 300 |
| 302 | 5.2 | done | Test Mic | Say the microphone name in the test result | 324 |
| 303 | 5.2 | done | Command line | bin/crisp doctor --json for scripts | 329 |
| 304 | 5.2 | done | Settings | Export names the devices whose noise settings are in the file | 342 |
| 305 | 5.2 | done | Command line | bin/crisp calls --rough shows only calls with trouble | 375 |
| 306 | 5.2 | done | Command line | bin/crisp doctor names the microphone that a stand-in waits for | 376 |
| 307 | 5.2 | done | Recordings | Follow the turn that plays with the page, until you scroll | 377 |
| 308 | 5.2 | done | Recordings | Copy only the turns that the search or the speaker filter shows | 379 |
| 309 | 5.0 | done | Clarity | Open the call list from the Last call line in the panel | 203 |
| 310 | 5.0 | done | Settings | Send a test notification when you turn notifications on | 403 |
| 311 | 5.0 | done | Test Mic | Finished test says when the voice was too loud at times | 411 |
| 312 | 5.0 | done | Calls | No sample playback into a running call without a warning | 422 |
| 313 | 4.9 | done | Clarity | Mark a call with dropouts in orange in the call list | 201 |
| 314 | 4.8 | done | Calls | Sound also passes while an accent model loads | 173 |
| 315 | 4.8 | done | Support | doctor says whether the running app is the installed one | 185 |
| 316 | 4.8 | done | Calls | Live test of the fallback on the speaker side too | 198 |
| 317 | 4.8 | done | Support | Test that quitting in a call still writes the call to the list | 209 |
| 318 | 4.8 | done | Settings | List the devices with their own noise settings, with a way to forget one | 268 |
| 319 | 4.8 | done | Test Mic | Test Mic says when the test used less than full cleaning | 297 |
| 320 | 4.8 | done | Performance | Limit for the slowest engine block in the live test | 310 |
| 321 | 4.8 | done | Calls | Average noise and dropouts of the last ten calls in one line | 340 |
| 322 | 4.8 | done | Settings | Say beside Import what the undo time is | 382 |
| 323 | 4.5 | done | Test Mic | Return key starts a test | 57 |
| 324 | 4.5 | done | Access | Larger click area for the small x beside a hint | 285 |
| 325 | 4.5 | done | Recordings | Slash key goes to the search field | 302 |
| 326 | 4.5 | done | Recordings | Arrow keys go through search results | 303 |
| 327 | 4.5 | done | Command line | doctor ends with one line: ready for a call, or what to do first | 306 |
| 328 | 4.5 | done | Settings | Copy the noise settings of one device to another | 321 |
| 329 | 4.5 | done | Recordings | Number of hits for each speaker while you search | 326 |
| 330 | 4.5 | done | Support | install-app says when the project has code that never passed crisp-test | 334 |
| 331 | 4.5 | done | Access | Announce the found turn to VoiceOver in the review page | 336 |
| 332 | 4.5 | done | Test Mic | Date of the last test in the card | 346 |
| 333 | 4.5 | done | Recordings | Search also marks hits in the speaker lanes | 348 |
| 334 | 4.5 | done | Recordings | Go to the turn that plays now with one key | 349 |
| 335 | 4.5 | done | Command line | Tab completion of recording titles for play and how | 351 |
| 336 | 4.5 | done | Support | crisp-test shows the time that is left, from the last run | 356 |
| 337 | 4.5 | done | Access | High contrast colours for the found turn in the review page | 360 |
| 338 | 4.5 | done | Setup | doctor says how to select Crisp in Meet, Zoom and Teams when both routes are ready | 362 |
| 339 | 4.5 | done | Recordings | Previous and next hit buttons for the search on touch screens | 378 |
| 340 | 4.5 | done | Access | Announce a new speed and a jump to VoiceOver in the review page | 380 |
| 341 | 4.5 | done | Privacy | bin/crisp calls --nameless leaves out app and device names, for a public report | 389 |
| 342 | 4.5 | done | Clarity | Say in Test Mic that the result has no effect on a running call | 390 |
| 343 | 4.5 | done | Recordings | Button to go back to the turn that plays after you scroll away | 401 |
| 344 | 4.2 | done | Support | doctor runs the app self test and prints one line per route | 186 |
| 345 | 4.2 | done | Calls | Show in the call list how long a call was not cleaned | 202 |
| 346 | 4.2 | done | Recordings | bin/crisp play shows a short list when several titles match | 212 |
| 347 | 4.2 | done | Recordings | bin/crisp show and process accept title words too | 213 |
| 348 | 4.2 | done | Access | Check colour contrast of the review page in the tests | 381 |
| 349 | 4.0 | done | Test Mic | Keep the finished take when you cancel a retest | 174 |
| 350 | 4.0 | done | Recordings | Show the review keys in the page itself | 177 |
| 351 | 4.0 | done | Support | crisp-test prints the changed time of slow checks against the last run | 189 |
| 352 | 4.0 | done | Clarity | Say Trying again, not Couldn’t start audio, for the first moment of a fallback | 204 |
| 353 | 4.0 | done | Privacy | Switch to keep no call list at all | 205 |
| 354 | 4.0 | done | Performance | Test of ten fast microphone changes in one call | 254 |
| 355 | 4.0 | done | Performance | Measure how long the panel needs to open, with a limit | 286 |
| 356 | 3.6 | done | Design | Smaller error area when the text has one line | 193 |
| 357 | 3.6 | done | Performance | Measure memory of the app after 40 openings of the panel, with a limit in the tests | 387 |
| 358 | 3.5 | done | Recordings | Previous and next turn keys in the review page | 179 |
| 359 | 3.5 | done | Support | doctor prints the last call and its dropouts | 207 |
| 360 | 3.5 | done | Recordings | Scroll to the turn that plays after a jump with [ or ] | 211 |
| 361 | 3.2 | done | Recordings | Speed keys in the review page | 178 |
| 362 | 3.2 | done | Recordings | bin/crisp list --json for scripts | 181 |
| 363 | 3.2 | done | Recordings | bin/crisp play finds a recording by title words | 182 |
| 364 | 3.2 | done | Performance | Look for the menu bar button once, not at every check | 192 |
| 365 | 3.2 | done | Access | Read the shortcut list as key and action pairs in VoiceOver | 195 |
| 366 | 3.0 | done | Clarity | Tooltip with the full title on the newest recording line | 225 |
| 367 | 3.0 | done | Recordings | List the three largest recordings beside the space used | 180 |
| 368 | 3.0 | done | Support | install-app waits for the end of a call with --wait | 188 |
| 369 | 3.0 | done | Clarity | Orange status text, not grey, while sound is uncleaned | 196 |
| 370 | 2.8 | done | Recordings | Hide the newest recording line when it is older than a week | 184 |
| 371 | 2.6 | done | Recordings | Remember the playback speed between reviews | 214 |
| 372 | 2.6 | done | Settings | Say which settings an import changed | 218 |
| 373 | 2.6 | done | Support | Diagnostics say how often an engine restarted since the app started | 221 |
| 374 | 2.2 | done | Recordings | Print view of a review without player and controls | 223 |
| 375 | 12.6 | dropped | Controls | Option-click the menu bar icon to pass all sound through (one switch in the panel covers it) | 30 |
| 376 | 12.0 | dropped | Performance | Cache the app-path check for each process (runs only for apps on a Crisp cable) | 46 |
| 377 | 12.0 | dropped | Performance | Check the driver folder only at start and after a device change (now off the main thread, no gain left) | 47 |
| 378 | 12.0 | dropped | Test Mic | Show recording time left (already there) | 53 |
| 379 | 9.8 | dropped | Clarity | Level meter beside the device name before a call (would open the microphone outside a call; the preview button does it on request) | 34 |
| 380 | 9.6 | dropped | Performance | Shorter wait at the start of the first call, after a measurement of what takes the time (measured: the engine loads in 0.13 s, nothing to win) | 45 |
| 381 | 9.0 | dropped | Support | Open log folder button (Crisp keeps no logs on disk; Copy Diagnostics has the messages) | 89 |
| 382 | 8.0 | dropped | Performance | Budget test: device check stays under a set number of queries (the idle CPU limit in the harness covers it) | 112 |
| 383 | 8.0 | dropped | Setup | Offer to move Crisp to Applications when it runs from elsewhere (bin/install-app does this) | 124 |
| 384 | 8.0 | dropped | Calls | Stop cleanly when the lid closes during a call and resume on open (already there: Crisp stops at sleep and starts again at wake) | 50 |
| 385 | 8.0 | dropped | Design | Short words for Full, Balanced and Light on the noise slider ticks (the word is already beside the slider) | 241 |
| 386 | 7.2 | dropped | Calls | Fade in when cleaning starts (already in the engine) | 48 |
| 387 | 7.0 | dropped | Calls | install-app sees the end of a call when auto-detect is off too (with auto-detect off the engine always runs, so no script can see the end of a call) | 263 |
| 388 | 7.0 | dropped | Calls | Tell when both sides of the call use different sample rates (the engines convert sample rates themselves) | 106 |
| 389 | 7.0 | dropped | Calls | Say in plain words when a caller, not you, is too quiet (Auto Volume already raises quiet callers) | 149 |
| 390 | 7.0 | dropped | Clarity | Short sound or blink of the icon after the global shortcut (the icon already changes shape at once) | 160 |
| 391 | 7.0 | dropped | Test Mic | Remove the test recording by itself after one day (Crisp never deletes recordings by itself) | 163 |
| 392 | 7.0 | dropped | Settings | Mark settings that differ from the recommended value (the Reset button already shows it) | 236 |
| 393 | 7.0 | dropped | Settings | Name the settings that an import would change before it changes them (the import names the changes and Undo Import takes them back) | 319 |
| 394 | 7.0 | dropped | Calls | Mark in the call list that a stand-in microphone was used | 372 |
| 395 | 6.0 | dropped | Recordings | Copy transcript button in the review page (already there: Copy Markdown) | 64 |
| 396 | 6.0 | dropped | Design | Hide the spectrum until a call starts (the panel would jump in height) | 78 |
| 397 | 6.0 | dropped | Command line | No colour in output when NO_COLOR is set (no output uses colour) | 251 |
| 398 | 6.0 | dropped | Recordings | Copy These Turns says how many turns it copied (it already did) | 400 |
| 399 | 6.0 | dropped | Settings | Copy settings of all devices for a support message (Copy Diagnostics already does) | 412 |
| 400 | 6.0 | dropped | Calls | Warn before a call when the chosen microphone sends only silence in Test Mic (Test Mic already says Silent recording) | 150 |
| 401 | 6.0 | dropped | Support | Old test takes and logs in artifacts are removed after ten runs (each run replaces the logs of the last one; no takes stay) | 309 |
| 402 | 6.0 | dropped | Calls | Tell when the microphone was silent for the whole start of a call (the card already says No sound after 8 seconds, also at the start) | 341 |
| 403 | 5.6 | dropped | Setup | Check that Meet or Zoom has Crisp Microphone selected (the "bypasses Crisp" hint already does) | 123 |
| 404 | 5.6 | dropped | Calls | Compare microphones in the call list by noise removed (more noise removed can also mean a noisier microphone, so the numbers mislead) | 292 |
| 405 | 5.6 | dropped | Calls | Start pass-through in the half second while a dead engine restarts (pass-through needs as long as the engine restart) | 199 |
| 406 | 5.3 | dropped | Design | Same date style in the call list, tests and recordings (only the call list shows dates in the app) | 242 |
| 407 | 5.2 | dropped | Performance | Read recorder settings only when the file changes (idle CPU is 0.2 %, no gain) | 113 |
| 408 | 5.2 | dropped | Recordings | Export a review as Markdown to a chosen folder (the review page already exports .md) | 132 |
| 409 | 5.2 | dropped | Access | State by shape as well as colour in every card (a slash icon would look like mute) | 140 |
| 410 | 5.2 | dropped | Privacy | Show which app hears Crisp Microphone now (the card already says Active and the name of the app) | 141 |
| 411 | 5.2 | dropped | Performance | Start audio input only after the noise model is warm, so a call starts without a backlog (the engine already warms up first) | 146 |
| 412 | 5.2 | dropped | Clarity | Small note when a device was unplugged and Crisp stopped for it (the card already says Disconnected) | 147 |
| 413 | 5.2 | dropped | Recordings | Mark pauses on the time bar (the speaker lanes already show them) | 273 |
| 414 | 5.2 | dropped | Test Mic | Space bar switches between both takes (⌘O and ⌘P already switch at the same moment, and Space presses the focused button) | 298 |
| 415 | 5.2 | dropped | Support | crisp-test ends early when a call starts, before the live checks | 385 |
| 416 | 4.8 | dropped | Support | install-app says that rounds of changes wait, with the list of new files (install-app names the changed files since round 9) | 222 |
| 417 | 4.8 | dropped | Support | Live test of the Werman path with a test cable (Werman refuses virtual microphones by design) | 94 |
| 418 | 4.5 | dropped | Test Mic | Save both takes as sound files from a menu (Show test files already opens both sound files in Finder) | 260 |
| 419 | 4.5 | dropped | Recordings | Keep the search words when you go from the notes tab back to the transcript (the search words already stay when you change the tab) | 328 |
| 420 | 4.5 | dropped | Command line | Newest recording marked in bin/crisp list (the newest recording is always the last line) | 331 |
| 421 | 4.5 | dropped | Settings | Double-click on the slider goes back to Full (the Full button is beside the slider) | 343 |
| 422 | 4.5 | dropped | Recordings | Keys work on the notes tab too, with a visible player (already there: the player and its keys work on both tabs) | 347 |
| 423 | 4.5 | dropped | Support | crisp-test shows how many programs it did not need to build (the test log is enough) | 365 |
| 424 | 4.0 | dropped | Settings | Forget devices that you did not use for a year | 322 |
| 425 | 4.0 | dropped | Support | install-app shows what is new since the installed version (install-app names the changed files since round 9) | 187 |
| 426 | 4.0 | dropped | Performance | Measure the silent gap in every full test and warn when it grows (the 1 s limit in the live test covers it) | 200 |
| 427 | 3.5 | dropped | Privacy | Clear old engine messages when Crisp quits, and say so (messages live only in memory) | 142 |
| 428 | 3.2 | dropped | Test Mic | Say Kept the earlier test after a cancelled second test (the take and its number are visible) | 210 |
| 429 | 3.2 | dropped | Access | Read the state of the card before the device name in VoiceOver (the card already reads in this order) | 215 |
| 430 | 3.0 | dropped | Performance | Read the recordings folder only when it changes, not every five seconds (idle CPU is 0.2 %, no gain) | 190 |
| 431 | 3.0 | dropped | Performance | Slower app timer while nothing runs, because events report changes (idle CPU is 0.2 %, no gain) | 191 |
