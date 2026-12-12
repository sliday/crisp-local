import SwiftUI

struct CrispSettings: View {
    @ObservedObject var controller: CrispController
    private var settings: Binding<AudioSettings> { $controller.settings }

    var body: some View {
        VStack(spacing: 0) {
            TabView {
                quality.tabItem { Label("Audio & Quality", systemImage: "slider.horizontal.3") }
                routing.tabItem { Label("Devices & Routing", systemImage: "hifispeaker.2") }
                recordings.tabItem { Label("Recordings", systemImage: "tray.full") }
                experimental.tabItem { Label("Voice & Accent", systemImage: "flask") }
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
            }
            Section("Speaker") {
                QuickMix(mix: settings.speakerMix, side: .speaker, showStrength: true)
            }
            Section("Noise Engine") {
                Picker("Microphone backend", selection: settings.backend) {
                    Text(controller.engines.hasNativeDF ? "DeepFilterNet3 (Native Rust · default)" : "DeepFilterNet3 (default)").tag(Backend.deepFilter)
                    Text("Werman (Legacy)").tag(Backend.werman).disabled(!controller.engines.hasWerman)
                    if controller.engines.hasBVC { Text("Personal-Voice BVC").tag(Backend.bvc) }
                }
                Text("Native Rust DeepFilterNet3 runs 48 kHz voice denoising on Apple Silicon in ~0.66 ms per 10 ms frame with zero Python runtime overhead.")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    private var routing: some View {
        Form {
            Section("Physical devices") {
                devicePicker(.mic, controller.snapshot.eligibleMics, settings.micUID)
                devicePicker(.speaker, controller.snapshot.eligibleSpeakers, settings.speakerUID)
            }
            Section("Virtual devices") {
                ForEach(Side.allCases, id: \.self) { side in
                    HStack {
                        Text("Crisp " + side.title)
                        Spacer()
                        if controller.snapshot.hasCrispDriver {
                            Label("Connected (Crisp Native Driver)", systemImage: "checkmark.circle.fill")
                                .foregroundStyle(CrispStyle.green)
                        } else if controller.installed(side) {
                            let ready = side == .mic ? controller.snapshot.hasCrispMicAlias : controller.snapshot.hasCrispSpeakerAlias
                            Text(ready ? "Connected (" + side.cable + ")" : "Connecting " + side.cable + "…")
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
                Text("In your call app, select Crisp Microphone and Crisp Speaker. Turning a toggle off keeps audio flowing in clean pass-through.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Section("Advanced") {
                Toggle(isOn: settings.autoDetect) {
                    Text("Auto-detect live calls")
                    Text("Only activate audio processing when a call app uses Crisp Microphone/Speaker, saving CPU")
                }
                Toggle("Launch at login", isOn: Binding(get: { controller.launchAtLogin }, set: controller.setLogin))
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
                Text("View transcripts (Cleaned | Original), local Ollama coaching notes, and clickable audio playback in Chrome or Aside.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Section("Private Offline gbrain Archive") {
                Toggle(isOn: $controller.autoIngestGbrain) {
                    Text("Auto-ingest to Crisp Private Brain")
                    Text(controller.gbrainReady
                         ? "Save finished transcripts, coaching reviews, and SHA-256 verified audio inside a network-denied local PGLite store."
                         : "Requires local gbrain CLI and Bun installed on this Mac.")
                }
                .disabled(!controller.gbrainReady)

                HStack {
                    Text("Archive status")
                    Spacer()
                    if controller.isIngestingGbrain {
                        ProgressView().controlSize(.small)
                        Text("Syncing…").foregroundStyle(.secondary)
                    } else if controller.pendingReviewCount > 0 && controller.gbrainReady {
                        Button("Sync \(controller.pendingReviewCount) Pending") {
                            controller.ingestReviewedNow()
                        }
                    } else if controller.gbrainReady {
                        Label("Ready (Offline Private DB)", systemImage: "checkmark.shield.fill")
                            .foregroundStyle(CrispStyle.green)
                    } else {
                        Text("Not configured").foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func devicePicker(_ side: Side, _ devices: [AudioDeviceInfo], _ uid: Binding<String>) -> some View {
        Picker("Physical " + side.title, selection: uid) {
            Text("Automatic").tag("auto")
            if uid.wrappedValue != "auto" && !devices.contains(where: { $0.uid == uid.wrappedValue }) {
                Text("Disconnected").tag(uid.wrappedValue)
            }
            ForEach(devices) { device in
                Text(device.name).tag(device.uid)
            }
        }
    }

    private var experimental: some View {
        Form {
            Section {
                Toggle("Microphone", isOn: settings.micAccent).disabled(!controller.engines.hasAccent)
                Toggle("Speaker", isOn: settings.speakerAccent).disabled(!controller.engines.hasAccent)
                Text(controller.engines.hasAccent
                     ? "Replaces noise cancellation on the selected route using local Seed-VC on Apple Silicon MPS. Switch the route off in Crisp to pass audio through unchanged."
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
                    Text("Clause-buffered (~1.0–1.8 s after pause): native Core ML Parakeet → Kokoro-82M → Seed-VC v2 voice clone. Incoming callers automatically preserve their own voice.")
                        .font(.callout).foregroundStyle(.secondary)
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
            Button(key == \.lora ? "Choose…" : "Choose WAV…") { controller.chooseAsset(key) }
        }
    }
}
