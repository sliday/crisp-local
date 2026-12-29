import AVFoundation
import SwiftUI

struct CrispSettings: View {
    @ObservedObject var controller: CrispController
    @AppStorage("settingsTab") private var tab = 0
    private var settings: Binding<AudioSettings> { $controller.settings }

    var body: some View {
        VStack(spacing: 0) {
            TabView(selection: $tab) {
                quality.tabItem { Label("Audio & Quality", systemImage: "slider.horizontal.3") }.tag(0)
                routing.tabItem { Label("Devices & Routing", systemImage: "hifispeaker.2") }.tag(1)
                recordings.tabItem { Label("Recordings", systemImage: "tray.full") }.tag(2)
                experimental.tabItem { Label("Voice & Accent", systemImage: "flask") }.tag(3)
            }
            .formStyle(.grouped)
            .toggleStyle(.switch)
            .tint(CrispStyle.button)
            .padding(14)
            if let message = controller.lastBanner {
                Notice(text: message) { controller.lastBanner = nil }.padding(.horizontal)
            }
        }
        .frame(width: 600, height: 560)
    }

    private var quality: some View {
        Form {
            Section("Microphone") {
                QuickMix(mix: settings.micMix, side: .mic, showStrength: true)
                if let mic = controller.resolved(.mic) {
                    Text("For \(mic.name). Each microphone keeps its own settings.").font(.callout).foregroundStyle(.secondary)
                }
                others(.mic)
                if controller.settings.micMix != recommended.micMix { reset(.mic) } else if controller.canUndo(.mic) { undo(.mic) }
            }
            Section("Speaker") {
                QuickMix(mix: settings.speakerMix, side: .speaker, showStrength: true)
                if let speaker = controller.resolved(.speaker) {
                    Text("For \(speaker.name). Each speaker keeps its own settings.").font(.callout).foregroundStyle(.secondary)
                }
                others(.speaker)
                if controller.settings.speakerMix != recommended.speakerMix { reset(.speaker) } else if controller.canUndo(.speaker) { undo(.speaker) }
            }
            Section("Noise Engine") {
                Picker("Microphone engine", selection: settings.backend) {
                    Text("DeepFilterNet3 (recommended)").tag(Backend.deepFilter)
                    Text("Werman (older)").tag(Backend.werman).disabled(!controller.engines.hasWerman)
                    if controller.engines.hasBVC { Text("Personal-Voice BVC").tag(Backend.bvc) }
                }
                Text("One choice for all microphones. DeepFilterNet3 removes the most noise and suits every call. Werman is an older, lighter engine: use it only if your voice sounds wrong with the first.")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    private let recommended = AudioSettings()

    private func reset(_ side: Side) -> some View {
        Button("Reset to Recommended") { controller.resetMix(side) }
            .accessibilityLabel("Reset \(side.title) to Recommended")
            .help(side == .mic ? "Full noise reduction, Voice Focus and Auto Volume" : "Full noise reduction and Auto Volume")
    }

    /// Noise settings kept for devices that are not in use now.
    @ViewBuilder private func others(_ side: Side) -> some View {
        let kept = controller.settings.others(side).map { (uid: $0.key, name: controller.name($0.key), mix: $0.value) }.sorted { ($0.name, $0.uid) < ($1.name, $1.uid) }
        if !kept.isEmpty {
            DisclosureGroup("Settings of \(kept.count) other \(side == .mic ? "microphone" : "speaker")\(kept.count == 1 ? "" : "s")") {
                ForEach(kept, id: \.uid) { device in
                    LabeledContent {
                        Button("Use Here") { controller.useMix(side, of: device.uid) }
                            .disabled(device.mix == (side == .mic ? controller.settings.micMix : controller.settings.speakerMix))
                            .accessibilityLabel("Use the settings of \(device.name) here")
                        Button("Forget") { controller.forgetMix(side, of: device.uid) }.accessibilityLabel("Forget the settings of \(device.name)")
                    } label: {
                        Text(device.name)
                        Text(device.mix.summary(side))
                    }
                }
            }
        }
        if let last = controller.forgotten[side] {
            Button("Undo Forget") { controller.undoForget(side) }.accessibilityLabel("Undo Forget of \(controller.name(last.device ?? ""))")
                .help("Bring back the settings of \(controller.name(last.device ?? "")). Possible for 10 seconds.")
        }
    }

    private func undo(_ side: Side) -> some View {
        Button("Undo Reset") { controller.undoReset(side) }.accessibilityLabel("Undo reset of \(side.title)")
    }

    private var routing: some View {
        Form {
            Section("Physical devices") {
                devicePicker(.mic, controller.snapshot.eligibleMics, settings.micUID)
                devicePicker(.speaker, controller.snapshot.eligibleSpeakers, settings.speakerUID)
            }
            Section("Microphone permission") {
                let access = AVCaptureDevice.authorizationStatus(for: .audio)
                LabeledContent {
                    if access == .authorized {
                        Label("Allowed", systemImage: "checkmark.circle.fill").foregroundStyle(CrispStyle.green)
                    } else {
                        Button(access == .notDetermined ? "Allow…" : "Open System Settings…", action: controller.openMicrophonePrivacy)
                    }
                } label: {
                    Text(access == .authorized ? "Crisp can use your microphone" : "Without access, callers hear silence")
                }
            }
            Section("Virtual devices") {
                ForEach(Side.allCases, id: \.self) { side in
                    HStack {
                        Text("Crisp " + side.title)
                        Spacer()
                        if controller.snapshot.hasCrispDriver {
                            Label("Connected", systemImage: "checkmark.circle.fill")
                                .help("Crisp Native Driver")
                                .foregroundStyle(CrispStyle.green)
                        } else if controller.installed(side) {
                            let ready = side == .mic ? controller.snapshot.hasCrispMicAlias : controller.snapshot.hasCrispSpeakerAlias
                            Text(ready ? "Connected" : "Connecting " + side.cable + "…")
                                .help(side.cable)
                                .foregroundStyle(ready ? CrispStyle.green : Color.secondary)
                        } else {
                            Text(controller.onDisk(side) ? "Restart audio to finish setup" : "Not installed")
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                if !controller.snapshot.hasCrispDriver {
                    Button("Install Crisp Audio Driver…") { controller.installDriver() }
                        .help("Opens Terminal to build, test, and install CrispVirtualAudio.driver (restarts CoreAudio).")
                }
                Text("In your call app, select Crisp Microphone and Crisp Speaker. With a switch off, the sound passes through unchanged.")
                    .font(.callout).foregroundStyle(.secondary)
                if !controller.quietApps.isEmpty {
                    LabeledContent("No “bypasses Crisp” hint for " + controller.quietApps.formatted()) {
                        Button("Show Again") { controller.setQuietApps([]) }
                    }
                }
            }
            Section("Advanced") {
                Toggle(isOn: settings.autoDetect) {
                    Text("Auto-detect live calls")
                    Text("Crisp works only while a call app uses it. This saves power.")
                }
                Toggle(isOn: Binding(get: { controller.launchAtLogin }, set: controller.setLogin)) {
                    Text("Launch at login")
                    if let other = controller.otherLoginApp {
                        Text(LoginItem.note(other))
                    }
                }
                Toggle(isOn: Binding(get: { controller.globalShortcut }, set: controller.setGlobalShortcut)) {
                    Text("Shortcut \(HotKey.label) in every app")
                    Text("Switches cleaning on and off for both sides without opening Crisp")
                }
                Toggle(isOn: Binding(get: { controller.alerts }, set: controller.setAlerts)) {
                    Text("Notify me of trouble in a call")
                    Text("When a device is unplugged or the noise stays. At most one for each side in a call, and one when it is over.")
                }
                if controller.alerts && controller.alertsBlocked {
                    LabeledContent {
                        Button("Open System Settings", action: controller.openNotificationSettings)
                    } label: {
                        Text("macOS blocks notifications of Crisp").foregroundStyle(.orange)
                    }
                }
                LabeledContent("Settings file") {
                    Button("Export…", action: controller.exportSettings)
                    if controller.beforeImport != nil { Button("Undo Import", action: controller.undoImport).help("Possible for 30 seconds after an import") }
                    else { Button("Import…", action: controller.importSettings) }
                }
                LabeledContent {
                    Button("Copy Diagnostics", action: controller.copyDiagnostics)
                } label: {
                    Text("Version " + SelfTest.version)
                    if controller.newerBuild { Text("The project has newer code. Run bin/install-app to update.") }
                }
            }
        }
    }

    private var recordings: some View {
        Form {
            Section("Browser Extension & Session Files") {
                HStack {
                    Button("Open Recordings Dashboard") { controller.openRecordingsDashboard() }
                    Button("Open Sessions Folder") { controller.openRecordingsFolder() }
                }
                Text("Read transcripts and coaching notes, and play the sound, in Chrome or Aside.")
                    .font(.callout).foregroundStyle(.secondary)
                if let size = controller.recordingsSize {
                    LabeledContent("Space used on this Mac", value: size.formatted(.byteCount(style: .file)))
                }
            }
            lastCalls
            Section("Private Offline gbrain Archive") {
                Toggle(isOn: $controller.autoIngestGbrain) {
                    Text("Auto-ingest to Crisp Private Brain")
                    Text(controller.gbrainReady
                         ? "Save finished transcripts, reviews and sound in a private archive on this Mac, without network access."
                         : "Requires local gbrain CLI and Bun installed on this Mac.")
                }
                .disabled(!controller.gbrainReady)

                HStack {
                    Text("Archive status")
                    Spacer()
                    if controller.isIngestingGbrain {
                        ProgressView().controlSize(.small)
                        Text(controller.syncProgress.map { "Syncing \($0)…" } ?? "Syncing…").foregroundStyle(.secondary)
                    } else if controller.pendingReviewCount > 0 && controller.gbrainReady {
                        Button("Sync \(controller.pendingReviewCount) Pending") {
                            controller.ingestReviewedNow()
                        }
                    } else if controller.gbrainReady {
                        Label("Ready", systemImage: "checkmark.shield.fill")
                            .help("Local PGLite store. Crisp checks each sound file with SHA-256.")
                            .foregroundStyle(CrispStyle.green)
                    } else {
                        Text("Not configured").foregroundStyle(.secondary)
                    }
                }
            }
            stored
        }
    }

    private var lastCalls: some View {
        Section("Last calls") {
            Toggle(isOn: Binding(get: { controller.keepCalls }, set: controller.setKeepCalls)) {
                Text("Keep a list of the last ten calls")
                Text("App, time and sound quality. No sound, no names. Off deletes the list.")
            }
            if controller.settingsOpen, controller.snapshot.crispMicInUse || controller.snapshot.crispSpeakerInUse {
                TimelineView(.periodic(from: .now, by: 5)) { _ in
                    LabeledContent("Now") {
                        Text(controller.currentCall?.summary ?? "Starting…").foregroundStyle(controller.currentCall?.rough == true ? .orange : .secondary)
                            .accessibilityLabel(controller.currentCall?.spoken ?? "Starting")
                    }
                }
            }
            if let overview = CallLog.overview(controller.callLog.calls) {
                LabeledContent("Together") { Text(overview).foregroundStyle(.secondary).accessibilityLabel(Spoken.text(overview)) }
            }
            ForEach(controller.callLog.calls, id: \.began) { call in
                LabeledContent(CallLabel.day(call.began)) {
                    HStack {
                        Text(call.summary).foregroundStyle(call.rough ? .orange : .secondary)
                            .accessibilityLabel(call.spoken)
                        if let recording = controller.recording(of: call) {
                            Button { controller.open(recording) } label: { Image(systemName: "waveform") }
                                .buttonStyle(.borderless).accessibilityLabel("Open recording \(recording.title)")
                                .help("\(recording.title). \(recording.label). Click to open.")
                        }
                    }
                }
                .help((call.hourly.map { "\($0) dropouts an hour. " } ?? "") + (call.why.map { "Not cleaned: \($0). " } ?? "") + (call.micNotes.isEmpty ? "" : "Microphone: \(call.micNotes). ")
                      + (call.tight ? "The noise engine came close to its limit. Close heavy apps before a call. " : "") + "Right-click to copy.")
                .contextMenu { Button("Copy") { controller.copyCall(call) } }
            }
            if !controller.callLog.calls.isEmpty {
                HStack {
                    Button("Copy List", action: controller.copyCalls)
                    Button("Clear List", action: controller.clearCalls)
                }
            }
        }
    }

    private var stored: some View {
        Section("What Crisp keeps") {
            Text("Noise reduction runs on this Mac and saves no sound. Crisp keeps your settings, your last microphone test, your voice sample if you made one, the call list, and your Meet recordings.")
                .font(.callout).foregroundStyle(.secondary)
            Button("Show Files", action: controller.showStoredFiles).help("Open the two folders of Crisp in Finder")
        }
    }

    private func devicePicker(_ side: Side, _ devices: [AudioDeviceInfo], _ uid: Binding<String>) -> some View {
        Picker("Physical " + side.title, selection: uid) {
            Text("Automatic").tag("auto")
            if uid.wrappedValue != "auto" && !devices.contains(where: { $0.uid == uid.wrappedValue }) {
                Text(controller.missing(side)).tag(uid.wrappedValue)
            }
            ForEach(devices) { device in
                Text("\(device.name) · \(device.transportBadge)").tag(device.uid)
            }
        }
    }

    private var experimental: some View {
        Form {
            Section {
                Toggle("Microphone", isOn: settings.micAccent).disabled(!controller.engines.hasAccent)
                Toggle("Speaker", isOn: settings.speakerAccent).disabled(!controller.engines.hasAccent)
                Text(controller.engines.hasAccent
                     ? "Replaces noise reduction on the chosen side with a voice model on this Mac."
                     : "Run ./audio/live-accent/setup.sh to install local Seed-VC weights first.")
                    .font(.callout).foregroundStyle(.secondary)
            } header: {
                Label("Experimental: Live EN Accent Clarity", systemImage: "flask").foregroundStyle(.purple)
            }
            Section("Voice & Accent") {
                Picker("Mode", selection: settings.mode) {
                    ForEach(AccentMode.allCases, id: \.self) { mode in
                        if mode != .cloneAccent || controller.engines.hasCloneAccent {
                            Text(mode.label).tag(mode)
                        }
                    }
                }
                asset("Target Accent Reference", paths: controller.references, key: \.target, empty: "Default (US English)")
                if controller.settings.mode == .cloneAccent {
                    asset("My Cloned Voice", paths: controller.voices, key: \.voice, empty: "Auto-lock first utterance")
                    if controller.canEnrollFromLastTest {
                        HStack {
                            Spacer()
                            Button("Use Last Test Mic Clip as My Voice") {
                                controller.enrollVoiceFromLastTest()
                            }
                        }
                    }
                    Text("Says each sentence again in your cloned voice, 1 to 2 seconds after you pause. Callers keep their own voice.")
                        .font(.callout).foregroundStyle(.secondary)
                        .help("Core ML Parakeet, then Kokoro-82M, then Seed-VC v2")
                } else {
                    LabeledContent("Voice Preservation") {
                        Slider(value: settings.preservation, in: 0...1, step: 0.01)
                            .accessibilityLabel("Voice Preservation")
                        Text(controller.settings.preservation, format: .percent.precision(.fractionLength(0)))
                            .monospacedDigit().frame(width: 45)
                    }
                    asset("LoRA adapter", paths: controller.adapters, key: \.lora, empty: "None")
                }
            }
        }
    }

    private func displayName(_ path: String) -> String {
        switch URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent {
        case "neutral-en-us": return "US English (Samantha)"
        case "en-us-ralph": return "US English (Ralph)"
        case "en-gb-daniel": return "British English (Daniel)"
        case "en-au-karen": return "Australian English (Karen)"
        case "en-ie-moira": return "Irish English (Moira)"
        case "my_voice_ref": return "My Voice (Enrolled)"
        default: return URL(fileURLWithPath: path).lastPathComponent
        }
    }

    private func asset(_ title: String, paths: [String], key: WritableKeyPath<AudioSettings, String>, empty: String) -> some View {
        LabeledContent(title) {
            Picker(title, selection: settings[dynamicMember: key]) {
                Text(empty).tag("")
                ForEach(paths, id: \.self) { path in
                    Text(displayName(path)).tag(path)
                }
            }
            .labelsHidden()
            .frame(maxWidth: 200)
            if key != \.lora {
                let path = controller.settings[keyPath: key], playing = !path.isEmpty && controller.playingSample == path
                Button { controller.playSample(path) } label: { Image(systemName: playing ? "stop.fill" : "speaker.wave.2").frame(width: 18) }
                    .disabled(path.isEmpty || (controller.inCall && !playing)).accessibilityLabel(playing ? "Stop \(title)" : "Play \(title)")
                    .help(playing ? "Stop" : controller.inCall ? "Not during a call: callers could hear it." : "Hear this sample")
            }
            Button(key == \.lora ? "Choose…" : "Choose WAV…") { controller.chooseAsset(key) }
        }
    }
}
