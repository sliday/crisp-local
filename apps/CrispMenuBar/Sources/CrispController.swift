import AppKit
import Combine
import CryptoKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class CrispController: ObservableObject {
    @Published private(set) var snapshot: AudioSnapshot
    @Published var settings: AudioSettings {
        didSet {
            guard settings != oldValue else { return }
            pendingSettings?.cancel()
            pendingSettings = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
                self?.saveSettings()
            }
            reconcile()
        }
    }
    @Published var previewMic = false {
        didSet {
            guard previewMic != oldValue else { return }
            if previewMic { reconcile() } else { tick() }
        }
    }
    @Published var lastBanner: String?
    @Published private(set) var launchAtLogin: Bool
    @Published private(set) var references: [String] = []
    @Published private(set) var voices: [String] = []
    @Published private(set) var adapters: [String] = []
    @Published var autoIngestGbrain = false {
        didSet {
            guard !loadingRecorderSettings, autoIngestGbrain != oldValue else { return }
            persistRecorderSettings()
        }
    }
    @Published private(set) var isIngestingGbrain = false
    @Published private(set) var pendingReviewCount = 0

    let mic, speaker: AudioBridge
    let studio = Studio()
    let engines: Engines
    private let prefsFile, launchAgentURL, crispLocalDir, recorderSettingsFile: URL
    private var pollTimer: Timer?
    private var settingsWindow: NSWindow?
    private var pendingSettings: Task<Void, Never>?
    private var sleeping = false
    private var quitting = false
    private var loadingRecorderSettings = false
    private var syncScanTicks = 0
    private var ensuring = Set<Side>()
    private var nextEnsure: [Side: Date] = [:]
    private var repoRoot: String { engines.root }

    var gbrainReady: Bool {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        let hasBun = ["/opt/homebrew/bin/bun", "\(home)/.bun/bin/bun", "/usr/local/bin/bun"]
            .contains { fm.isExecutableFile(atPath: $0) }
        let hasGbrain = ["\(home)/.bun/bin/gbrain", "/opt/homebrew/bin/gbrain", "/usr/local/bin/gbrain"]
            .contains { fm.isExecutableFile(atPath: $0) }
        return hasBun && hasGbrain
    }

    init() {
        let bundle = Bundle.main
        let root = (bundle.object(forInfoDictionaryKey: "CrispRepoRoot") as? String)
            ?? bundle.bundleURL.deletingLastPathComponent().path
        let fm = FileManager.default
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        prefsFile = support.appendingPathComponent("Crisp Audio Setup/devices.json")
        crispLocalDir = support.appendingPathComponent("CrispLocal", isDirectory: true)
        recorderSettingsFile = crispLocalDir.appendingPathComponent("settings.json")
        launchAgentURL = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/app.crisp-local.menubar.plist")
        launchAtLogin = fm.fileExists(atPath: launchAgentURL.path)
        engines = Engines(root: root)
        mic = AudioBridge(.mic, root: root)
        speaker = AudioBridge(.speaker, root: root)
        settings = AudioSettings.load(prefsFile, root: root)
        snapshot = CoreAudioMonitor.snapshot(excludingPIDs: [])
        refreshAssets()
        loadRecorderSettings()
        refreshPendingReviewCount()
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                self?.sleeping = true
                self?.mic.stop("Off")
                self?.speaker.stop("Off")
            }
        }
        center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                self?.sleeping = false
                self?.tick()
            }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.shutdown() }
        }
        let timer = Timer(timeInterval: 0.75, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        pollTimer = timer
        reconcile()
    }

    func resolved(_ side: Side) -> AudioDeviceInfo? {
        let devices = side == .mic ? snapshot.eligibleMics : snapshot.eligibleSpeakers
        let uid = settings.uid(side)
        if uid != "auto" { return devices.first { $0.uid == uid } }
        if let device = devices.first(where: { side == .mic ? $0.isDefaultInput : $0.isDefaultOutput }) { return device }
        return devices.first { $0.transportBadge == "Built-in" } ?? devices.first
    }

    func installed(_ side: Side) -> Bool { snapshot.hasCrispDriver || (side == .mic ? snapshot.hasBlackHole2ch : snapshot.hasBlackHole16ch) }
    func onDisk(_ side: Side) -> Bool { snapshot.hasCrispDriverOnDisk || (side == .mic ? snapshot.hasBlackHole2chOnDisk : snapshot.hasBlackHole16chOnDisk) }

    private func saveSettings() {
        pendingSettings = nil
        do { try settings.save(prefsFile, devices: snapshot.devices) }
        catch { lastBanner = error.localizedDescription }
    }

    private func tick() {
        guard !sleeping, !quitting else { return }
        let current = CoreAudioMonitor.snapshot(excludingPIDs: Set([mic.pid, speaker.pid].compactMap { $0 }))
        if current != snapshot { snapshot = current }
        syncScanTicks += 1
        if syncScanTicks >= 7 {
            syncScanTicks = 0
            loadRecorderSettings()
            refreshPendingReviewCount()
        }
        reconcile()
    }

    private func reconcile() {
        guard !sleeping, !quitting else { return }
        for bridge in [mic, speaker] {
            let side = bridge.side
            guard installed(side) else {
                bridge.stop(onDisk(side) ? "Restart audio to finish setup" : "Set up in Settings")
                continue
            }
            if !snapshot.hasCrispDriver && !(side == .mic ? snapshot.hasCrispMicAlias : snapshot.hasCrispSpeakerAlias) {
                ensureAlias(side)
            }
            guard let device = resolved(side) else {
                bridge.stop("Choose a connected device in Settings")
                continue
            }
            let active = side == .mic ? snapshot.crispMicInUse : snapshot.crispSpeakerInUse
            let names = side == .mic ? snapshot.activeInputAppNames : snapshot.activeOutputAppNames
            let preview = side == .mic && previewMic && !active
            bridge.reconcile(engines.pipeline(settings, side: side, device: device, native: snapshot.hasCrispDriver),
                             enabled: settings.enabled(side), needed: active || preview || !settings.autoDetect,
                             app: preview ? "Mic preview" : names.first)
        }
    }

    private func ensureAlias(_ side: Side) {
        guard !snapshot.hasCrispDriver, !ensuring.contains(side), Date() >= nextEnsure[side, default: .distantPast] else { return }
        ensuring.insert(side)
        nextEnsure[side] = Date().addingTimeInterval(6)
        let command = Command(path: repoRoot + "/audio/" + side.aliasTool, args: ["ensure"])
        do {
            _ = try command.start(root: repoRoot) { [weak self] line in
                self?.lastBanner = line
            } onExit: { [weak self] _ in self?.ensuring.remove(side) }
        } catch {
            ensuring.remove(side)
            lastBanner = error.localizedDescription
        }
    }

    private func shutdown() {
        guard !quitting else { return }
        quitting = true
        if let pendingSettings { pendingSettings.cancel(); saveSettings() }
        pollTimer?.invalidate()
        studio.cancel()
        studio.stopPlayback()
        mic.stop("Off")
        speaker.stop("Off")
        guard !snapshot.hasCrispDriver else { return }
        for side in Side.allCases {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: repoRoot + "/audio/" + side.aliasTool)
            process.arguments = ["remove"]
            process.standardOutput = FileHandle.nullDevice
            try? process.run()
        }
    }

    func showSettings() {
        refreshAssets()
        loadRecorderSettings()
        refreshPendingReviewCount()
        if settingsWindow == nil {
            let window = NSWindow(contentViewController: NSHostingController(rootView: CrispSettings(controller: self)))
            window.title = "Crisp Settings"
            window.styleMask = [.titled, .closable, .miniaturizable]
            window.isReleasedWhenClosed = false
            window.center()
            settingsWindow = window
        }
        NSApp.activate()
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    func refreshAssets() {
        let directory = URL(fileURLWithPath: repoRoot + "/audio/live-accent/references")
        let entries = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        func files(_ extensions: [String], including paths: [String]) -> [String] {
            var result = entries.filter { extensions.contains($0.pathExtension.lowercased()) }.map(\.path).sorted()
            for path in paths where !path.isEmpty && !result.contains(path) { result.append(path) }
            return result
        }
        references = files(["wav"], including: [settings.target])
        let enrolledVoice = crispLocalDir.appendingPathComponent("my_voice_ref.wav").path
        var voiceList: [String] = []
        if FileManager.default.isReadableFile(atPath: enrolledVoice) { voiceList.append(enrolledVoice) }
        if !settings.voice.isEmpty && !voiceList.contains(settings.voice) { voiceList.append(settings.voice) }
        voices = voiceList
        adapters = files(["pt", "safetensors"], including: [settings.lora])
    }

    var canEnrollFromLastTest: Bool {
        FileManager.default.isReadableFile(atPath: crispLocalDir.appendingPathComponent("studio-test/original.wav").path)
    }

    func enrollVoiceFromLastTest() {
        let src = crispLocalDir.appendingPathComponent("studio-test/original.wav")
        let dst = crispLocalDir.appendingPathComponent("my_voice_ref.wav")
        let fm = FileManager.default
        guard fm.isReadableFile(atPath: src.path) else {
            lastBanner = "Record a short Test Mic clip first."
            return
        }
        do {
            if let attrs = try? fm.attributesOfItem(atPath: dst.path),
               (attrs[.type] as? FileAttributeType) == .typeSymbolicLink {
                lastBanner = "Refused symlinked voice reference path."
                return
            }
            let tmp = crispLocalDir.appendingPathComponent(".my_voice_ref.\(UUID().uuidString).tmp")
            defer { try? fm.removeItem(at: tmp) }
            try fm.copyItem(at: src, to: tmp)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
            _ = try fm.replaceItemAt(dst, withItemAt: tmp)
            settings.voice = dst.path
            refreshAssets()
            lastBanner = "Saved your voice reference (0600) for Cloned-Voice Accent."
        } catch {
            lastBanner = "Could not save voice reference: \(error.localizedDescription)"
        }
    }

    func chooseAsset(_ key: WritableKeyPath<AudioSettings, String>) {
        let panel = NSOpenPanel()
        if key == \.lora {
            panel.allowedContentTypes = ["pt", "safetensors"].compactMap { UTType(filenameExtension: $0) }
        } else { panel.allowedContentTypes = [.wav] }
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url {
            settings[keyPath: key] = url.path
            refreshAssets()
        }
    }

    func setLogin(_ enabled: Bool) {
        do {
            if enabled {
                let item: [String: Any] = ["Label": "app.crisp-local.menubar", "RunAtLoad": true,
                                           "ProgramArguments": [Bundle.main.executableURL!.path]]
                try FileManager.default.createDirectory(at: launchAgentURL.deletingLastPathComponent(), withIntermediateDirectories: true)
                try PropertyListSerialization.data(fromPropertyList: item, format: .xml, options: 0)
                    .write(to: launchAgentURL, options: .atomic)
            } else {
                try FileManager.default.removeItem(at: launchAgentURL)
            }
            launchAtLogin = enabled
        } catch { lastBanner = error.localizedDescription }
    }

    func installDriver() {
        let path = repoRoot + "/audio/driver/install.sh"
        guard FileManager.default.isExecutableFile(atPath: path) else {
            lastBanner = "Missing installer at " + path
            return
        }
        let escaped = path.replacingOccurrences(of: "\\", with: "\\\\")
                          .replacingOccurrences(of: "\"", with: "\\\"")
        let script = """
        tell application "Terminal"
            activate
            do script (quoted form of "\(escaped)")
        end tell
        """
        var problem: NSDictionary?
        NSAppleScript(source: script)?.executeAndReturnError(&problem)
        if let problem { lastBanner = problem[NSAppleScript.errorMessage] as? String ?? problem.description }
    }

    func record() {
        studio.record(root: repoRoot, settings: settings, device: resolved(.mic), directory: crispLocalDir)
    }

    // --- Private gbrain Archive & Recordings ---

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
                lastBanner = "Auto-ingest ON. Click Sync (\(pendingReviewCount)) to archive reviewed calls."
            } else {
                lastBanner = "Auto-ingest ON — new recordings save to Crisp Private Brain."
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

        for c in candidates {
            let execPath = "\(c.appPath)/\(c.execRel)"
            if fm.isExecutableFile(atPath: execPath), let url = originURL(from: c.manifestRel) {
                return (c.appPath, execPath, url)
            }
        }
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
}
