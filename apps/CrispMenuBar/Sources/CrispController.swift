import AppKit
import Combine
import CryptoKit
import Foundation

enum MicMode: String, CaseIterable, Identifiable {
    case deepfilter3 = "deepfilter3"
    case roomFocus = "room-focus"
    case clean = "clean"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .deepfilter3: return "DeepFilterNet3 + Focus (Best)"
        case .roomFocus: return "Werman Room Focus"
        case .clean: return "Werman Clean"
        }
    }
    var subtitle: String {
        switch self {
        case .deepfilter3: return "-67 dB dog bark · -24.5 dB distant voices · 0.76 ms"
        case .roomFocus: return "Werman v1.22 + near-field expander"
        case .clean: return "Werman v1.22 continuous denoise"
        }
    }
}

enum SpeakerMode: String, CaseIterable, Identifiable {
    case deepfilter3 = "deepfilter3"
    case rnnoise = "off"
    case accentFast = "fast"
    case accentV2 = "v2-accent"
    case accentClarity = "clarity"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .deepfilter3: return "DeepFilterNet3 (Best Denoise)"
        case .rnnoise: return "RNNoise (Ultra-low 15 ms)"
        case .accentFast: return "EN Accent — Fast (~300 ms)"
        case .accentV2: return "EN Accent — v2 (~635 ms)"
        case .accentClarity: return "EN Accent — Clarity (~670 ms)"
        }
    }
}

@MainActor
final class CrispController: ObservableObject {
    @Published var snapshot: AudioSnapshot
    @Published var micEnabled: Bool = true { didSet { persistPrefs(); reconcile() } }
    @Published var speakerEnabled: Bool = false { didSet { persistPrefs(); reconcile() } }
    @Published var autoDetectCalls: Bool = true { didSet { persistPrefs(); reconcile() } }

    @Published var selectedMicUID: String = "auto" { didSet { persistPrefs(); handleDeviceOrModeChange(side: "mic") } }
    @Published var selectedSpeakerUID: String = "auto" { didSet { persistPrefs(); handleDeviceOrModeChange(side: "speaker") } }
    @Published var micMode: MicMode = .deepfilter3 { didSet { persistPrefs(); handleDeviceOrModeChange(side: "mic") } }
    @Published var speakerMode: SpeakerMode = .deepfilter3 { didSet { persistPrefs(); handleDeviceOrModeChange(side: "speaker") } }

    @Published var micLive: Bool = false
    @Published var speakerLive: Bool = false
    @Published var micStatusLine: String = "Standby"
    @Published var speakerStatusLine: String = "Off"
    @Published var micActivityLevel: Double = 0.0
    @Published var lastBanner: String? = nil
    @Published var isTestingMic: Bool = false
    @Published var launchAtLogin: Bool = false
    @Published var autoIngestGbrain: Bool = false { didSet { persistRecorderSettings() } }
    @Published var isIngestingGbrain: Bool = false
    @Published var pendingReviewCount: Int = 0

    let repoRoot: String
    private let prefsDir: URL
    private let prefsFile: URL
    private let crispLocalDir: URL
    private let recorderSettingsFile: URL
    private let launchAgentURL: URL

    private var micProc: Process?
    private var speakerProc: Process?
    private var micPipe: Pipe?
    private var speakerPipe: Pipe?
    private var activeMicUID: String?
    private var activeSpeakerUID: String?
    private var pollTimer: Timer?
    private var micIdleTicks = 0
    private var speakerIdleTicks = 0
    private var syncScanTicks = 0
    private var loadingPrefs = false
    private var loadingRecorderSettings = false

    init() {
        // Resolve Crisp project root from bundle Info.plist or fallback to parent of Crisp.app
        let plistRoot = Bundle.main.object(forInfoDictionaryKey: "CrispRepoRoot") as? String
        if let r = plistRoot, FileManager.default.fileExists(atPath: r) {
            self.repoRoot = r
        } else {
            self.repoRoot = URL(fileURLWithPath: Bundle.main.bundlePath).deletingLastPathComponent().path
        }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        self.prefsDir = appSupport.appendingPathComponent("Crisp Audio Setup", isDirectory: true)
        self.prefsFile = prefsDir.appendingPathComponent("devices.json")
        self.crispLocalDir = appSupport.appendingPathComponent("CrispLocal", isDirectory: true)
        self.recorderSettingsFile = crispLocalDir.appendingPathComponent("settings.json")
        let home = FileManager.default.homeDirectoryForCurrentUser
        self.launchAgentURL = home.appendingPathComponent("Library/LaunchAgents/app.crisp-local.menubar.plist")

        self.snapshot = CoreAudioMonitor.snapshot(excludingPIDs: [])
        self.launchAtLogin = FileManager.default.fileExists(atPath: launchAgentURL.path)

        loadPrefs()
        loadRecorderSettings()
        refreshPendingReviewCount()
        setupSleepObservers()
        startPolling()
        reconcile()
    }

    var dfReady: Bool {
        let fm = FileManager.default
        return fm.isExecutableFile(atPath: "\(repoRoot)/audio/live-df/crisp-df")
            && (fm.isExecutableFile(atPath: "\(repoRoot)/audio/live-df/native/target/release/crisp-df-native")
                || fm.isExecutableFile(atPath: "\(repoRoot)/audio/live-df/.venv/bin/python"))
    }

    var accentReady: Bool {
        FileManager.default.isExecutableFile(atPath: "\(repoRoot)/audio/live-accent/.venv/bin/python")
    }

    var gbrainReady: Bool {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        let hasBun = ["/opt/homebrew/bin/bun", "\(home)/.bun/bin/bun", "/usr/local/bin/bun"]
            .contains { fm.isExecutableFile(atPath: $0) }
        let hasGbrain = ["\(home)/.bun/bin/gbrain", "/opt/homebrew/bin/gbrain", "/usr/local/bin/gbrain"]
            .contains { fm.isExecutableFile(atPath: $0) }
        return hasBun && hasGbrain
    }

    var menuBarIconName: String {
        if micLive || speakerLive { return "waveform.badge.mic" }
        return "waveform"
    }

    var overallStateLabel: String {
        if micLive || speakerLive {
            if let app = snapshot.activeInputAppNames.first {
                return "Live · \(app)"
            }
            return "Live"
        }
        if micEnabled || speakerEnabled {
            return autoDetectCalls ? "Standby · Auto" : "Ready"
        }
        return "Paused"
    }

    var isLiveAnywhere: Bool { micLive || speakerLive }

    func resolvedMic() -> AudioDeviceInfo? {
        let mics = snapshot.eligibleMics
        if selectedMicUID != "auto", let match = mics.first(where: { $0.uid == selectedMicUID }) {
            return match
        }
        if let def = mics.first(where: \.isDefaultInput) { return def }
        if let builtIn = mics.first(where: { $0.uid == "BuiltInMicrophoneDevice" }) { return builtIn }
        return mics.first
    }

    func resolvedSpeaker() -> AudioDeviceInfo? {
        let spks = snapshot.eligibleSpeakers
        if selectedSpeakerUID != "auto", let match = spks.first(where: { $0.uid == selectedSpeakerUID }) {
            return match
        }
        if let def = spks.first(where: \.isDefaultOutput) { return def }
        return spks.first
    }

    private func loadPrefs() {
        loadingPrefs = true
        defer { loadingPrefs = false }
        guard let data = try? Data(contentsOf: prefsFile),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            micMode = dfReady ? .deepfilter3 : .roomFocus
            speakerMode = dfReady ? .deepfilter3 : .rnnoise
            return
        }
        if let m = dict["mic"] as? [String: Any], let uid = m["uid"] as? String { selectedMicUID = uid }
        if let s = dict["speaker"] as? [String: Any], let uid = s["uid"] as? String { selectedSpeakerUID = uid }
        if let mm = dict["micMode"] as? String, let parsed = MicMode(rawValue: mm) {
            micMode = (parsed == .deepfilter3 && !dfReady) ? .roomFocus : parsed
        } else {
            micMode = dfReady ? .deepfilter3 : .roomFocus
        }
        if let sm = dict["speakerAccent"] as? String, let parsed = SpeakerMode(rawValue: sm) {
            speakerMode = parsed
        }
        if let en = dict["menuMicEnabled"] as? Bool { micEnabled = en }
        if let en = dict["menuSpeakerEnabled"] as? Bool { speakerEnabled = en }
        if let ad = dict["menuAutoDetect"] as? Bool { autoDetectCalls = ad }
    }

    private func persistPrefs() {
        guard !loadingPrefs else { return }
        try? FileManager.default.createDirectory(at: prefsDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var dict: [String: Any] = [
            "micMode": micMode.rawValue,
            "speakerAccent": speakerMode.rawValue,
            "menuMicEnabled": micEnabled,
            "menuSpeakerEnabled": speakerEnabled,
            "menuAutoDetect": autoDetectCalls
        ]
        if selectedMicUID != "auto", let dev = snapshot.eligibleMics.first(where: { $0.uid == selectedMicUID }) {
            dict["mic"] = ["uid": dev.uid, "name": dev.name]
        }
        if selectedSpeakerUID != "auto", let dev = snapshot.eligibleSpeakers.first(where: { $0.uid == selectedSpeakerUID }) {
            dict["speaker"] = ["uid": dev.uid, "name": dev.name]
        }
        if let data = try? JSONSerialization.data(withJSONObject: dict, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: prefsFile, options: .atomic)
        }
    }

    private func setupSleepObservers() {
        let nc = NSWorkspace.shared.notificationCenter
        nc.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                self?.stopHelper(side: "mic", removeAlias: false)
                self?.stopHelper(side: "speaker", removeAlias: false)
            }
        }
        nc.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                self?.reconcile()
            }
        }
    }

    private func startPolling() {
        pollTimer?.invalidate()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
    }

    private func runningHelperPIDs() -> Set<pid_t> {
        var pids = Set<pid_t>()
        if let p = micProc, p.isRunning { pids.insert(p.processIdentifier) }
        if let p = speakerProc, p.isRunning { pids.insert(p.processIdentifier) }
        return pids
    }

    private func tick() {
        // Reap any crashed child processes
        if let p = micProc, !p.isRunning {
            micProc = nil; micLive = false; activeMicUID = nil; micActivityLevel = 0
        }
        if let p = speakerProc, !p.isRunning {
            speakerProc = nil; speakerLive = false; activeSpeakerUID = nil
        }

        snapshot = CoreAudioMonitor.snapshot(excludingPIDs: runningHelperPIDs())

        // Follow macOS default device switches live when set to Auto
        if micLive, selectedMicUID == "auto", let target = resolvedMic(), target.uid != activeMicUID {
            restartHelper(side: "mic")
        }
        if speakerLive, selectedSpeakerUID == "auto", let target = resolvedSpeaker(), target.uid != activeSpeakerUID {
            restartHelper(side: "speaker")
        }

        syncScanTicks += 1
        if syncScanTicks >= 5 {
            syncScanTicks = 0
            loadRecorderSettings()
            refreshPendingReviewCount()
        }

        reconcile()
    }

    private func handleDeviceOrModeChange(side: String) {
        guard !loadingPrefs else { return }
        if side == "mic" && micLive {
            restartHelper(side: "mic")
        } else if side == "speaker" && speakerLive {
            restartHelper(side: "speaker")
        } else {
            reconcile()
        }
    }

    func reconcile() {
        guard !isTestingMic else { return }

        // --- MICROPHONE ---
        if !snapshot.hasBlackHole2ch {
            stopHelper(side: "mic", removeAlias: true)
            micStatusLine = snapshot.hasBlackHole2chOnDisk ? "Installed · restart audio" : "Needs BlackHole 2ch"
        } else if !micEnabled {
            stopHelper(side: "mic", removeAlias: true)
            micStatusLine = "Off"
        } else {
            ensureAlias(side: "mic")
            if !autoDetectCalls {
                // Always-on mode
                if !micLive { startHelper(side: "mic") }
            } else {
                // Auto-detect live calls
                if snapshot.crispMicInUse {
                    micIdleTicks = 0
                    if !micLive { startHelper(side: "mic") }
                } else if micLive {
                    micIdleTicks += 1
                    if micIdleTicks >= 4 { // 4s grace after call ends
                        stopHelper(side: "mic", removeAlias: false)
                        micStatusLine = "Standby · waiting for call"
                    }
                } else {
                    micStatusLine = "Standby · ready in Meet"
                }
            }
        }

        // --- SPEAKER ---
        if !snapshot.hasBlackHole16ch {
            stopHelper(side: "speaker", removeAlias: true)
            speakerStatusLine = snapshot.hasBlackHole16chOnDisk ? "Installed · restart audio" : "Needs BlackHole 16ch"
        } else if !speakerEnabled {
            stopHelper(side: "speaker", removeAlias: true)
            speakerStatusLine = "Off"
        } else {
            ensureAlias(side: "speaker")
            if !autoDetectCalls {
                if !speakerLive { startHelper(side: "speaker") }
            } else {
                if snapshot.crispSpeakerInUse {
                    speakerIdleTicks = 0
                    if !speakerLive { startHelper(side: "speaker") }
                } else if speakerLive {
                    speakerIdleTicks += 1
                    if speakerIdleTicks >= 4 {
                        stopHelper(side: "speaker", removeAlias: false)
                        speakerStatusLine = "Standby · waiting for call"
                    }
                } else {
                    speakerStatusLine = "Standby · ready in Meet"
                }
            }
        }
    }

    private func aliasBinary(side: String) -> String {
        side == "mic"
            ? "\(repoRoot)/audio/live-mic/.build/crisp-mic-alias"
            : "\(repoRoot)/audio/live-speaker/speaker-alias"
    }

    private func ensureAlias(side: String) {
        if side == "mic" && snapshot.hasCrispMicAlias { return }
        if side == "speaker" && snapshot.hasCrispSpeakerAlias { return }
        let bin = aliasBinary(side: side)
        guard FileManager.default.isExecutableFile(atPath: bin) else { return }
        runQuick(bin, args: ["ensure"])
    }

    private func removeAlias(side: String) {
        let bin = aliasBinary(side: side)
        guard FileManager.default.isExecutableFile(atPath: bin) else { return }
        runQuick(bin, args: ["remove"])
    }

    @discardableResult
    private func runQuick(_ path: String, args: [String]) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do {
            try p.run()
            p.waitUntilExit()
            return p.terminationStatus
        } catch {
            return 1
        }
    }

    private func startHelper(side: String) {
        if side == "mic" {
            guard let dev = resolvedMic() else {
                micStatusLine = "No physical mic available"
                return
            }
            let proc = Process()
            if micMode == .deepfilter3 && dfReady {
                proc.executableURL = URL(fileURLWithPath: "\(repoRoot)/audio/live-df/crisp-df")
                proc.arguments = ["--live", "--in-device", dev.name, "--out-device", "BlackHole 2ch"]
            } else {
                proc.executableURL = URL(fileURLWithPath: "\(repoRoot)/audio/live-mic/live-mic")
                let m = micMode == .clean ? "clean" : "room-focus"
                proc.arguments = ["--backend", "werman", "run", "--mic", dev.uid, "--sink", "BlackHole2ch_UID", "--mode", m, "--consent"]
            }
            proc.currentDirectoryURL = URL(fileURLWithPath: repoRoot)
            let pipe = Pipe()
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = pipe
            pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                if data.isEmpty {
                    handle.readabilityHandler = nil
                    try? handle.close()
                    return
                }
                guard let line = String(data: data, encoding: .utf8) else { return }
                Task { @MainActor in self?.parseMicStderr(line) }
            }
            do {
                try proc.run()
                micPipe = pipe
                micProc = proc
                activeMicUID = dev.uid
                micLive = true
                micIdleTicks = 0
                micStatusLine = "Live · \(dev.name)"
                lastBanner = nil
            } catch {
                micStatusLine = "Start failed"
                lastBanner = error.localizedDescription
            }
        } else {
            guard let dev = resolvedSpeaker() else {
                speakerStatusLine = "No physical output available"
                return
            }
            let proc = Process()
            switch speakerMode {
            case .deepfilter3 where dfReady:
                proc.executableURL = URL(fileURLWithPath: "\(repoRoot)/audio/live-df/crisp-df")
                proc.arguments = ["--live", "--in-device", "BlackHole 16ch", "--out-device", dev.name]
            case .accentFast where accentReady, .accentV2 where accentReady, .accentClarity where accentReady:
                proc.executableURL = URL(fileURLWithPath: "\(repoRoot)/audio/live-accent/crisp-accent")
                proc.arguments = ["--live", "--preset", speakerMode.rawValue, "--in-device", "BlackHole 16ch", "--out-device", dev.name]
            default:
                proc.executableURL = URL(fileURLWithPath: "\(repoRoot)/audio/live-speaker/live-speaker")
                proc.arguments = ["run", "--output", dev.uid, "--consent"]
            }
            proc.currentDirectoryURL = URL(fileURLWithPath: repoRoot)
            let pipe = Pipe()
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = pipe
            pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                if data.isEmpty {
                    handle.readabilityHandler = nil
                    try? handle.close()
                    return
                }
                guard let text = String(data: data, encoding: .utf8) else { return }
                if text.contains("Error:") || text.contains("Traceback") || text.contains("RuntimeError") {
                    let summary = text.split(separator: "\n").last.map(String.init) ?? text
                    Task { @MainActor in self?.lastBanner = "Speaker: \(summary.prefix(120))" }
                }
            }
            do {
                try proc.run()
                speakerPipe = pipe
                speakerProc = proc
                activeSpeakerUID = dev.uid
                speakerLive = true
                speakerIdleTicks = 0
                speakerStatusLine = "Live · \(dev.name)"
                lastBanner = nil
            } catch {
                speakerStatusLine = "Start failed"
                lastBanner = error.localizedDescription
            }
        }
    }

    private func parseMicStderr(_ text: String) {
        // Parse either `LIVE [...] in -22.1 | out -24.0 dB` or `DF3 live | 0.75 ms/10ms | LSNR +12.3 dB`
        if let range = text.range(of: "LSNR ") {
            let tail = text[range.upperBound...].split(separator: " ").first.flatMap { Double($0) }
            if let lsnr = tail {
                micActivityLevel = max(0.05, min(1.0, (lsnr + 10.0) / 30.0))
            }
        } else if let range = text.range(of: "out ") {
            let tail = text[range.upperBound...].split(separator: " ").first.flatMap { Double($0) }
            if let db = tail {
                micActivityLevel = max(0.0, min(1.0, (db + 55.0) / 45.0))
            }
        }
    }

    private func stopHelper(side: String, removeAlias shouldRemove: Bool) {
        if side == "mic" {
            micPipe?.fileHandleForReading.readabilityHandler = nil
            try? micPipe?.fileHandleForReading.close()
            micPipe = nil
            if let p = micProc {
                if p.isRunning {
                    p.terminate()
                    let deadline = Date().addingTimeInterval(0.6)
                    while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
                    if p.isRunning { kill(p.processIdentifier, SIGKILL) }
                }
                micProc = nil
            }
            micLive = false
            activeMicUID = nil
            micActivityLevel = 0
            if shouldRemove { removeAlias(side: "mic") }
        } else {
            speakerPipe?.fileHandleForReading.readabilityHandler = nil
            try? speakerPipe?.fileHandleForReading.close()
            speakerPipe = nil
            if let p = speakerProc {
                if p.isRunning {
                    p.terminate()
                    let deadline = Date().addingTimeInterval(0.6)
                    while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
                    if p.isRunning { kill(p.processIdentifier, SIGKILL) }
                }
                speakerProc = nil
            }
            speakerLive = false
            activeSpeakerUID = nil
            if shouldRemove { removeAlias(side: "speaker") }
        }
    }

    private func restartHelper(side: String) {
        stopHelper(side: side, removeAlias: false)
        startHelper(side: side)
    }

    func toggleLaunchAtLogin() {
        if launchAtLogin {
            try? FileManager.default.removeItem(at: launchAgentURL)
            launchAtLogin = false
        } else {
            let dir = launchAgentURL.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let appExec = Bundle.main.executablePath ?? "\(repoRoot)/Crisp.app/Contents/MacOS/Crisp"
            let plist = """
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0">
            <dict>
                <key>Label</key><string>app.crisp-local.menubar</string>
                <key>ProgramArguments</key>
                <array><string>\(appExec)</string></array>
                <key>RunAtLoad</key><true/>
                <key>KeepAlive</key><false/>
            </dict>
            </plist>
            """
            do {
                try plist.write(to: launchAgentURL, atomically: true, encoding: .utf8)
                launchAtLogin = true
            } catch {
                lastBanner = "Could not save LaunchAgent: \(error.localizedDescription)"
            }
        }
    }

    func runMicSelfTest() {
        guard !isTestingMic, let dev = resolvedMic() else { return }
        let wasLive = micLive
        isTestingMic = true
        lastBanner = "Speak for 5 seconds — recording Crisp Microphone and playing back…"
        stopHelper(side: "mic", removeAlias: false)

        let modeArg = micMode == .clean ? "clean" : "room-focus"
        let root = repoRoot
        let uid = dev.uid
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "\(root)/bin/crisp-test-audio")
            p.arguments = ["--mic-self-test", "--mic", uid, "--mode", modeArg, "--seconds", "5"]
            p.currentDirectoryURL = URL(fileURLWithPath: root)
            let pipe = Pipe()
            p.standardOutput = pipe
            p.standardError = pipe
            try? p.run()
            p.waitUntilExit()
            let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            let summary = out.split(separator: "\n").last(where: { $0.contains("PASS:") || $0.contains("WARN:") || $0.contains("Peak") }).map(String.init) ?? "Mic test finished."
            Task { @MainActor in
                self.isTestingMic = false
                self.lastBanner = summary
                if wasLive { self.startHelper(side: "mic") }
                self.reconcile()
            }
        }
    }

    func copyInstallBlackHole16ch() {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString("brew install --cask blackhole-16ch", forType: .string)
        lastBanner = "Copied: brew install --cask blackhole-16ch (run in Terminal)"
    }

    func restartCoreAudio() {
        stopHelper(side: "mic", removeAlias: false)
        stopHelper(side: "speaker", removeAlias: false)
        lastBanner = "Restarting macOS CoreAudio to load BlackHole…"
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            p.arguments = ["-e", "do shell script \"killall -9 coreaudiod\" with administrator privileges"]
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            try? p.run()
            p.waitUntilExit()
            let ok = p.terminationStatus == 0
            Thread.sleep(forTimeInterval: 2.0)
            Task { @MainActor in
                self.snapshot = CoreAudioMonitor.snapshot(excludingPIDs: self.runningHelperPIDs())
                self.reconcile()
                if ok && self.snapshot.hasBlackHole16ch {
                    self.lastBanner = "BlackHole 16ch is now active! Toggle Speaker ON to use Crisp Speaker."
                } else if ok {
                    self.lastBanner = "Audio restarted. If BlackHole 16ch still isn't visible, reboot your Mac once."
                } else {
                    self.lastBanner = "Cancelled. You can also reboot or run: sudo killall -9 coreaudiod"
                }
            }
        }
    }

    private func loadRecorderSettings() {
        loadingRecorderSettings = true
        defer { loadingRecorderSettings = false }
        guard let data = try? Data(contentsOf: recorderSettingsFile),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let val = dict["autoIngest"] as? Bool else {
            if autoIngestGbrain != false { autoIngestGbrain = false }
            return
        }
        if autoIngestGbrain != val { autoIngestGbrain = val }
    }

    private func persistRecorderSettings() {
        guard !loadingRecorderSettings else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: crispLocalDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if let attrs = try? fm.attributesOfItem(atPath: recorderSettingsFile.path),
           (attrs[.type] as? FileAttributeType) == .typeSymbolicLink {
            lastBanner = "Refused symlinked CrispLocal/settings.json"
            return
        }
        var payload: [String: Any] = [:]
        if let existingData = try? Data(contentsOf: recorderSettingsFile),
           let existingDict = try? JSONSerialization.jsonObject(with: existingData) as? [String: Any] {
            payload = existingDict
        }
        payload["autoIngest"] = autoIngestGbrain
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) {
            let tmp = crispLocalDir.appendingPathComponent(".settings.\(UUID().uuidString).tmp")
            do {
                try data.write(to: tmp, options: [])
                try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
                _ = try fm.replaceItemAt(recorderSettingsFile, withItemAt: tmp)
            } catch {
                try? fm.removeItem(at: tmp)
                lastBanner = "Could not save auto-ingest setting: \(error.localizedDescription)"
                return
            }
        }
        if autoIngestGbrain {
            refreshPendingReviewCount()
            if pendingReviewCount > 0 {
                lastBanner = "Auto-ingest ON for new calls. Click Sync (\(pendingReviewCount)) to archive reviewed calls."
            } else {
                lastBanner = "Auto-ingest ON — new recordings will save to Crisp Private Brain."
            }
        }
    }

    func refreshPendingReviewCount() {
        let sessionsDir = crispLocalDir.appendingPathComponent("sessions", isDirectory: true)
        guard let entries = try? FileManager.default.contentsOfDirectory(at: sessionsDir, includingPropertiesForKeys: nil) else {
            if pendingReviewCount != 0 { pendingReviewCount = 0 }
            return
        }
        var count = 0
        for dir in entries {
            let metaFile = dir.appendingPathComponent("session.json")
            guard let data = try? Data(contentsOf: metaFile),
                  let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let state = dict["state"] as? String else { continue }
            if state == "reviewed" || (state == "needs_attention" && (dict["phase"] as? String) == "ingest") {
                count += 1
            }
        }
        if pendingReviewCount != count { pendingReviewCount = count }
    }

    func ingestReviewedNow() {
        guard !isIngestingGbrain else { return }
        guard gbrainReady else {
            lastBanner = "gbrain CLI or Bun not found. Install gbrain + bun to archive locally."
            return
        }
        isIngestingGbrain = true
        lastBanner = "Ingesting reviewed recordings into Crisp Private Brain…"
        let root = repoRoot
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "\(root)/bin/crisp")
            p.arguments = ["ingest-all"]
            p.currentDirectoryURL = URL(fileURLWithPath: root)
            let pipe = Pipe()
            p.standardOutput = pipe
            p.standardError = pipe
            var exitCode: Int32 = 1
            do {
                try p.run()
                p.waitUntilExit()
                exitCode = p.terminationStatus
            } catch {
                exitCode = 1
            }
            let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            let summary = out.split(separator: "\n").last.map(String.init)
                ?? (exitCode == 0 ? "Ingested into Crisp Private Brain." : "Private gbrain ingest failed.")
            Task { @MainActor in
                self.isIngestingGbrain = false
                self.refreshPendingReviewCount()
                self.lastBanner = summary
            }
        }
    }

    private func derivedExtensionOriginURL() -> String? {
        let extPath = URL(fileURLWithPath: "\(repoRoot)/extension").resolvingSymlinksInPath().path
        guard let data = extPath.data(using: .utf8) else { return nil }
        let digest = SHA256.hash(data: data)
        let hex = digest.prefix(16).map { String(format: "%02x", $0) }.joined()
        let letters = Array("abcdefghijklmnop")
        let extID = String(hex.compactMap { ch -> Character? in
            guard let v = Int(String(ch), radix: 16) else { return nil }
            return letters[v]
        })
        guard extID.count == 32 else { return nil }
        return "chrome-extension://\(extID)/options.html"
    }

    private func resolveDashboardTarget() -> (appPath: String, execPath: String, url: String) {
        let fm = FileManager.default
        let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let fallbackURL = derivedExtensionOriginURL() ?? ""
        let candidates: [(appPath: String, execRel: String, manifestRel: String)] = [
            ("/Applications/Aside.app", "Contents/MacOS/Aside", "Aside/NativeMessagingHosts/app.crisp_local.bridge.json"),
            ("/Applications/Google Chrome.app", "Contents/MacOS/Google Chrome", "Google/Chrome/NativeMessagingHosts/app.crisp_local.bridge.json")
        ]

        func originURL(from manifestRel: String) -> String? {
            let manifestURL = appSupport.appendingPathComponent(manifestRel)
            guard let data = try? Data(contentsOf: manifestURL),
                  let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let origins = dict["allowed_origins"] as? [String],
                  let origin = origins.first,
                  origin.hasPrefix("chrome-extension://"),
                  origin.hasSuffix("/") else { return nil }
            return origin + "options.html"
        }

        // Prefer a browser that is installed and hosts the native messaging manifest
        for c in candidates {
            let execPath = "\(c.appPath)/\(c.execRel)"
            if fm.isExecutableFile(atPath: execPath), let url = originURL(from: c.manifestRel) {
                return (c.appPath, execPath, url)
            }
        }
        // Otherwise pick the first installed Chromium browser with fallback ID
        for c in candidates {
            let execPath = "\(c.appPath)/\(c.execRel)"
            if fm.isExecutableFile(atPath: execPath) {
                return (c.appPath, execPath, fallbackURL)
            }
        }
        return ("", "", fallbackURL)
    }

    func openRecordingsDashboard() {
        let target = resolveDashboardTarget()
        guard !target.execPath.isEmpty else {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(target.url, forType: .string)
            lastBanner = "Copied Recordings URL — paste into Aside or Chrome."
            return
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: target.execPath)
        proc.arguments = [target.url]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            // Bring browser window to front
            let appURL = URL(fileURLWithPath: target.appPath)
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            NSWorkspace.shared.openApplication(at: appURL, configuration: config, completionHandler: nil)
        } catch {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(target.url, forType: .string)
            lastBanner = "Copied Recordings URL — paste into Aside or Chrome."
        }
    }

    func openRecordingsFolder() {
        let url = crispLocalDir.appendingPathComponent("sessions", isDirectory: true)
        NSWorkspace.shared.open(url)
    }

    func shutdownAndQuit() {
        pollTimer?.invalidate()
        stopHelper(side: "mic", removeAlias: true)
        stopHelper(side: "speaker", removeAlias: true)
        NSApplication.shared.terminate(nil)
    }
}
