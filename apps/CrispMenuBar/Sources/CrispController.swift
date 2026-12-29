import AppKit
import AVFoundation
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
    @Published var showShortcuts = false
    @Published private(set) var launchAtLogin: Bool
    @Published private(set) var otherLoginApp: String?  // login opens this older copy instead
    @Published private(set) var otherCopy: NSRunningApplication?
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
    @Published private(set) var syncProgress: String?  // "2 of 7"
    @Published private(set) var latestRecording: Recording?
    @Published private(set) var recordingsSize: Int?
    @Published private(set) var newerBuild = false  // the project holds newer code than this app
    @Published private(set) var globalShortcut = false
    @Published private(set) var callLog: CallLog
    @Published private(set) var alerts = UserDefaults.standard.bool(forKey: "callAlerts")
    @Published private(set) var alertsBlocked = UserDefaults.standard.bool(forKey: "callAlertsBlocked") {  // by macOS
        didSet { if alertsBlocked != oldValue { UserDefaults.standard.set(alertsBlocked, forKey: "callAlertsBlocked") } }  // for bin/crisp doctor
    }
    private var troubles: [Side: TroubleWatch] = [.mic: TroubleWatch(), .speaker: TroubleWatch()]
    @Published private(set) var keepCalls = !UserDefaults.standard.bool(forKey: "noCallList")
    @Published private(set) var quietApps = UserDefaults.standard.stringArray(forKey: "directMicApps") ?? []  // may use the real microphone without a hint
    @Published private(set) var undo: [Side: Undo] = [:]
    struct Undo { let mix: Mix; let device: String?; let id = UUID() }
    @Published private(set) var forgotten = [Side: Undo]()  // settings of another device, for ten seconds
    @Published private(set) var beforeImport: AudioSettings?
    private var sample: NSSound?
    private lazy var sampleEnd = SoundEnd { [weak self] ended in
        if let sample = self?.sample, ObjectIdentifier(sample) == ended { self?.playingSample = nil }
    }
    @Published private(set) var playingSample: String?
    private var names = [String: String]()  // devices seen so far, by UID
    private var gone = [Side: String]()  // the chosen device that is unplugged now
    private var lent = [Side: (own: String, other: String)]()  // a stand-in works until your own device is back
    private var back = [Side: Date]()  // since when your own device is there again
    static var steady = 2.0
    private var testEnd: AnyCancellable?
    private var hotKey: HotKey?
    private var announced: MenuState?
    private var copies: AnyCancellable?

    let mic, speaker: AudioBridge
    let studio = Studio()
    @Published private(set) var engines: Engines
    @Published private(set) var filesMissing = false  // the folder with the engines is not there, e.g. its drive is unplugged
    private let prefsFile, launchAgentURL, crispLocalDir, recorderSettingsFile: URL
    private var pollTimer: Timer?
    private var settingsWindow: NSWindow?
    @Published private(set) var settingsOpen = false
    private var pendingSettings: Task<Void, Never>?
    private var sleeping = false
    private var quitting = false
    private var loadingRecorderSettings = false
    private var syncScanTicks = 0
    private var idleTicks = 0
    private var polling = false
    private var pollAgain = false
    private var events: AudioEvents?
    private let pollQueue = DispatchQueue(label: "app.crisp-local.poll", qos: .userInitiated)
    private var reviews = ReviewScanner()
    private var awake: NSObjectProtocol?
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
        let root = SelfTest.root
        let fm = FileManager.default
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        prefsFile = SelfTest.prefsFile
        crispLocalDir = support.appendingPathComponent("CrispLocal", isDirectory: true)
        recorderSettingsFile = crispLocalDir.appendingPathComponent("settings.json")
        callLog = CallLog(file: crispLocalDir.appendingPathComponent("calls.json"))
        launchAgentURL = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/app.crisp-local.menubar.plist")
        launchAtLogin = false
        engines = Engines(root: root)
        mic = AudioBridge(.mic, root: root)
        speaker = AudioBridge(.speaker, root: root)
        settings = AudioSettings.load(prefsFile, root: root)
        snapshot = CoreAudioMonitor.snapshot(excludingPIDs: [])
        names = (UserDefaults.standard.dictionary(forKey: "deviceNames") as? [String: String] ?? [:]).merging(AudioSettings.names(prefsFile)) { $1 }
        remember(snapshot.devices)
        for side in Side.allCases {
            if let pair = UserDefaults.standard.stringArray(forKey: "standIn" + side.title), pair.count == 2 { lent[side] = (pair[0], pair[1]) }
        }
        filesMissing = !hasFiles
        refreshLoginItem()
        studio.restore(crispLocalDir)
        testEnd = studio.$phase.removeDuplicates().dropFirst().filter { $0 == .ready }.receive(on: DispatchQueue.main).sink { [weak self] _ in
            MainActor.assumeIsolated { if let self { Self.speak("Test ready. " + Spoken.text(self.studio.status)) } }
        }
        // Crisp has no Dock icon, and macOS posts no launch notification for such apps.
        copies = NSWorkspace.shared.publisher(for: \.runningApplications).receive(on: DispatchQueue.main).sink { [weak self] _ in
            MainActor.assumeIsolated { self?.refreshOtherCopy() }
        }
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
        timer.tolerance = 0.1
        RunLoop.main.add(timer, forMode: .common)
        // App Nap would delay this poll by many seconds, so a call would start without sound.
        awake = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Watching for calls")
        pollTimer = timer
        events = AudioEvents { [weak self] devices, restarted in
            MainActor.assumeIsolated {
                if restarted { for bridge in [self?.mic, self?.speaker] { bridge?.note("macOS restarted its sound service") } }
                if devices { self?.mic.retryNow(); self?.speaker.retryNow() }
                self?.poll()
            }
        }
        events?.watch(snapshot.cables)
        for bridge in [mic, speaker] { bridge.onCall = { [weak self] call in
            guard let self, self.keepCalls else { return }
            var call = call
            call.mic = call.mic.flatMap { self.names[$0] }
            call.mics = call.mics?.compactMap { self.names[$0] }
            self.callLog.add(call)
        } }
        QuitGuard.callActive = { [weak self] in self?.callActive ?? false }
        if UserDefaults.standard.bool(forKey: "globalShortcut") { setGlobalShortcut(true) }
        CallAlert.listen { [weak self] in self?.openPanel() }
        checkAlerts()
        reconcile()
    }

    func resolved(_ side: Side) -> AudioDeviceInfo? { settings.device(side, in: snapshot) }

    private func remember(_ devices: [AudioDeviceInfo]) {
        let known = names
        for device in devices { names[device.uid] = device.name }
        if names != known { UserDefaults.standard.set(names, forKey: "deviceNames") }
    }
    func name(_ uid: String) -> String { names[uid] ?? "Unknown device" }

    /// The device that a stand-in replaces now.
    func waitingFor(_ side: Side) -> String? { lent[side].flatMap { settings.uid(side) == $0.other ? names[$0.own] : nil } }

    func useMix(_ side: Side, of uid: String) { if let mix = settings.others(side)[uid] { setMix(side, mix) } }
    func forgetMix(_ side: Side, of uid: String) {
        guard let mix = settings.others(side)[uid] else { return }
        let last = Undo(mix: mix, device: uid)
        settings.forget(side, uid)
        forgotten[side] = last
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            if self?.forgotten[side]?.id == last.id { self?.forgotten[side] = nil }
        }
    }
    func undoForget(_ side: Side) {
        guard let last = forgotten[side], let uid = last.device else { return }
        forgotten[side] = nil
        settings.recall(side, uid, last.mix)
    }

    func setAlerts(_ on: Bool) {
        alerts = on
        alertsBlocked = false
        UserDefaults.standard.set(on, forKey: "callAlerts")
        guard on else { return }
        watchAgain()
        Task { [weak self] in
            let allowed = await CallAlert.allow()
            guard let self, self.alerts else { return }
            self.alertsBlocked = !allowed
            self.watchAgain()  // macOS showed nothing while it asked
            if allowed { CallAlert.deliver("on", "Notifications are on", "Crisp tells you here when a call has trouble. A click opens Crisp.") }
        }
    }

    /// Trouble that goes on now counts too.
    private func watchAgain() { for side in Side.allCases { troubles[side] = TroubleWatch() } }

    func checkAlerts() {
        guard alerts else { return }
        Task { [weak self] in
            let blocked = await CallAlert.blocked()
            guard let self, self.alerts, self.alertsBlocked != blocked else { return }
            self.alertsBlocked = blocked
            self.watchAgain()
        }
    }

    func openNotificationSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension") { NSWorkspace.shared.open(url) }
    }

    private func openPanel() {
        guard !Spectrum.visible else { return }  // a click would close it
        NSApp.activate()
        Self.menuButton?.performClick(nil)
    }

    private func watchTrouble(_ side: Side) {
        let bridge = side == .mic ? mic : speaker
        tell(side, bridge.blocked ? .silent : bridge.uncleaned && !bridge.loading ? .uncleaned : nil, bridge.status,
             inCall: side == .mic ? snapshot.crispMicInUse : snapshot.crispSpeakerInUse)
    }

    func tell(_ side: Side, _ trouble: TroubleWatch.Trouble?, _ status: String, inCall: Bool, at time: Date = Date()) {
        guard alerts, let trouble = troubles[side]?.hear(trouble, inCall: inCall, at: time) else { return }
        if trouble == .over {
            CallAlert.deliver(side.title, side == .mic ? "Your microphone works again" : "The sound of callers works again", "The trouble in this call is over.")
            return
        }
        let silent = side == .mic ? "Callers do not hear you" : "You do not hear callers"
        CallAlert.deliver(side.title, trouble == .silent ? silent : side == .mic ? "Your microphone is not cleaned" : "Callers are not cleaned",
                          trouble == .silent ? status + ". Open Crisp to choose another device." : "The call goes on with background noise. Crisp keeps trying.")
    }

    /// Devices for the menu. While the chosen one is unplugged, those that you used last come first.
    func choices(_ side: Side) -> [AudioDeviceInfo] {
        let devices = side == .mic ? snapshot.eligibleMics : snapshot.eligibleSpeakers
        return resolved(side) == nil ? LastUsed.sort(devices, by: lastUsed(side)) { $0.uid } : devices
    }
    private func lastUsed(_ side: Side) -> [String] { UserDefaults.standard.stringArray(forKey: "lastUsed" + side.title) ?? [] }

    private func watchDevice(_ side: Side) {
        guard let device = resolved(side) else {
            gone[side] = settings.uid(side)
            return
        }
        let last = lastUsed(side)
        if last.first != device.uid { UserDefaults.standard.set(LastUsed.add(device.uid, to: last), forKey: "lastUsed" + side.title) }
        if gone.removeValue(forKey: side) == device.uid {
            let text = device.name + " is connected again."
            if lastBanner == nil { flash(text) }
            Self.speak(text)
        }
    }

    /// The device of this Mac itself, while the chosen one is unplugged.
    func standIn(_ side: Side) -> AudioDeviceInfo? {
        settings.uid(side) != "auto" && resolved(side) == nil ? choices(side).first { $0.transportBadge == "Built-in" } : nil
    }

    func useStandIn(_ side: Side) {
        guard let device = standIn(side) else { return }
        let own = names[settings.uid(side)] ?? "your own device"
        lend(side, device.uid, insteadOf: settings.uid(side))
        flash("Crisp uses \(device.name) until \(own) is back.")
    }

    func lend(_ side: Side, _ other: String, insteadOf own: String) {
        lent[side] = (own, other)
        UserDefaults.standard.set([own, other], forKey: "standIn" + side.title)
        setDevice(side, other)
    }

    private func setDevice(_ side: Side, _ uid: String) {
        if side == .mic { settings.micUID = uid } else { settings.speakerUID = uid }
    }

    /// Ends a stand-in: your own device is back, or you chose another one.
    private func takeBack(_ side: Side) -> Bool {
        guard let pair = lent[side] else { return false }
        let own = (side == .mic ? snapshot.eligibleMics : snapshot.eligibleSpeakers).first { $0.uid == pair.own }
        let chosen = settings.uid(side) != pair.other
        // A loose plug comes and goes. Two calm seconds show that the device stays.
        if own == nil { back[side] = nil } else if back[side] == nil { back[side] = Date() }
        guard chosen || back[side].map({ -$0.timeIntervalSinceNow >= Self.steady }) == true else { return false }
        back[side] = nil
        lent[side] = nil
        UserDefaults.standard.removeObject(forKey: "standIn" + side.title)
        guard !chosen, let own else { return false }
        let text = own.name + " is connected again. Crisp uses it."
        if lastBanner == nil || lastBanner?.hasPrefix("Crisp uses ") == true { flash(text) }
        Self.speak(text)
        setDevice(side, own.uid)
        return true
    }

    /// The call that goes on now.
    var currentCall: Call? {
        let sides = [mic.call, speaker.call].compactMap { $0 }
        guard var call = sides.first else { return nil }
        sides.dropFirst().forEach { call = call.joined($0) }
        call.mic = call.mic.flatMap { names[$0] }
        call.mics = call.mics?.compactMap { names[$0] }
        return call
    }

    /// What to say while the chosen device is not there.
    func missing(_ side: Side) -> String { names[settings.uid(side)].map { $0 + " is disconnected" } ?? "Disconnected. Choose a device." }

    func installed(_ side: Side) -> Bool { snapshot.hasCrispDriver || (side == .mic ? snapshot.hasBlackHole2ch : snapshot.hasBlackHole16ch) }
    func onDisk(_ side: Side) -> Bool { snapshot.hasCrispDriverOnDisk || (side == .mic ? snapshot.hasBlackHole2chOnDisk : snapshot.hasBlackHole16chOnDisk) }

    private func saveSettings() {
        pendingSettings = nil
        do { try settings.save(prefsFile, devices: snapshot.devices) }
        catch { lastBanner = error.localizedDescription }
    }

    private func tick() {
        guard !sleeping, !quitting else { return }
        if filesMissing == hasFiles {
            filesMissing.toggle()
            // At login the app can start before its drive is mounted.
            engines = Engines(root: repoRoot)
            refreshAssets()
        }
        // Events report changes at once. The poll is only a safety net while nothing runs.
        idleTicks = mic.pid == nil && speaker.pid == nil ? idleTicks + 1 : 0
        if idleTicks % 3 == 0 { poll() }
        syncScanTicks += 1
        if syncScanTicks >= 7 {
            syncScanTicks = 0
            loadRecorderSettings()
            refreshPendingReviewCount()
        }
        reconcile()
    }

    private var hasFiles: Bool { FileManager.default.fileExists(atPath: repoRoot + "/audio") }
    private var helperPIDs: Set<pid_t> { Set([mic.pid, speaker.pid].compactMap { $0 }) }

    // coreaudiod can answer slowly on a busy Mac, so the main thread never waits for it.
    private func poll() {
        guard !sleeping, !quitting else { return }
        guard !polling else { pollAgain = true; return }
        polling = true
        let helpers = helperPIDs
        pollQueue.async { [weak self] in
            let current = CoreAudioMonitor.snapshot(excludingPIDs: helpers)
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self?.apply(current, helpers: helpers) }
            }
        }
    }

    private func apply(_ current: AudioSnapshot, helpers: Set<pid_t>) {
        polling = false
        // A helper that started meanwhile would look like a call app.
        let stale = helpers != helperPIDs
        if !stale, current != snapshot {
            snapshot = current
            remember(current.devices)
            if inCall, let playingSample { playSample(playingSample) }  // the same sample again stops it
            events?.watch(current.cables)
            reconcile()
        }
        if pollAgain || stale { pollAgain = false; poll() }
    }

    private func reconcile() {
        guard !sleeping, !quitting else { return }
        if Side.allCases.contains(where: takeBack) { return }  // the change runs this method again
        var next = settings
        if let device = resolved(.mic) { next.adopt(mic: device.uid) }
        if let device = resolved(.speaker) { next.adopt(speaker: device.uid) }
        if next != settings { settings = next; return }  // the change runs this method again
        defer { Side.allCases.forEach(watchTrouble); announce() }
        Side.allCases.forEach(watchDevice)
        for bridge in [mic, speaker] {
            let side = bridge.side
            guard installed(side) else {
                bridge.stop(onDisk(side) ? "Restart audio to finish setup" : "Set up in Settings")
                continue
            }
            if !snapshot.hasCrispDriver && !(side == .mic ? snapshot.hasCrispMicAlias : snapshot.hasCrispSpeakerAlias) {
                ensureAlias(side)
            }
            let active = side == .mic ? snapshot.crispMicInUse : snapshot.crispSpeakerInUse
            if filesMissing && !bridge.running {
                bridge.stop("Crisp’s drive is not connected", blocked: active)
                continue
            }
            guard let device = resolved(side) else {
                bridge.stop(missing(side), blocked: active)
                continue
            }
            let names = side == .mic ? snapshot.activeInputAppNames : snapshot.activeOutputAppNames
            let preview = side == .mic && previewMic && !active
            bridge.reconcile(engines.pipeline(settings, side: side, device: device, native: snapshot.hasCrispDriver),
                             enabled: settings.enabled(side), needed: active || preview || !settings.autoDetect,
                             app: preview ? "Mic preview" : names.first,
                             idle: side == .mic ? directApp.map { $0 + " bypasses Crisp" } ?? "Waiting for call" : "Waiting for call")
        }
    }

    /// A call app that uses the real microphone, unless you said that this is fine.
    var directApp: String? { snapshot.directMicApp.flatMap { quietApps.contains($0) ? nil : $0 } }

    func setQuietApps(_ apps: [String]) {
        UserDefaults.standard.set(apps, forKey: "directMicApps")
        quietApps = apps
        reconcile()
    }

    var menuState: MenuState {
        let bridges = [mic, speaker]
        return MenuState(running: bridges.map(\.running), bypass: bridges.map(\.bypass),
                         problem: bridges.map { $0.blocked || $0.error != nil }, cleaning: cleaning)
    }

    private func announce() {
        let state = menuState
        let help = state.help(mic: mic.running ? mic.removed : nil, speaker: speaker.running ? speaker.removed : nil,
                              minutes: max(mic.callMinutes, speaker.callMinutes))
        if let button = Self.menuButton, button.toolTip != help { button.toolTip = help }
        guard state != announced else { return }
        let first = announced == nil
        announced = state
        if !first { Self.speak(state.label) }
    }

    private static func speak(_ text: String) {
        guard NSWorkspace.shared.isVoiceOverEnabled else { return }
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text, .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }

    // MenuBarExtra gives no access to its button, and .help() on its label shows nothing.
    private static weak var foundButton: NSStatusBarButton?
    private static var menuButton: NSStatusBarButton? {
        if let foundButton, foundButton.window != nil { return foundButton }
        func find(_ view: NSView?) -> NSStatusBarButton? {
            guard let view else { return nil }
            return view as? NSStatusBarButton ?? view.subviews.lazy.compactMap(find).first
        }
        foundButton = NSApp?.windows.lazy.compactMap { find($0.contentView) }.first
        return foundButton
    }

    func clearCalls() { callLog.clear() }

    func setKeepCalls(_ on: Bool) {
        UserDefaults.standard.set(!on, forKey: "noCallList")
        keepCalls = on
        if !on { callLog.clear() }
    }

    func resetMix(_ side: Side) {
        let last = Undo(mix: side == .mic ? settings.micMix : settings.speakerMix, device: resolved(side)?.uid)
        setMix(side, side == .mic ? AudioSettings().micMix : AudioSettings().speakerMix)
        undo[side] = last
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            if self?.undo[side]?.id == last.id { self?.undo[side] = nil }
        }
    }

    func canUndo(_ side: Side) -> Bool { undo[side].map { $0.device == resolved(side)?.uid } ?? false }

    func undoReset(_ side: Side) {
        guard canUndo(side), let last = undo[side] else { return }
        undo[side] = nil
        setMix(side, last.mix)
    }

    private func setMix(_ side: Side, _ mix: Mix) {
        if side == .mic { settings.micMix = mix } else { settings.speakerMix = mix }
    }

    func copyCall(_ call: Call) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("Crisp \(SelfTest.version) · " + call.line, forType: .string)
    }

    func copyCalls() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString((["Crisp " + SelfTest.version] + callLog.calls.map(\.line)).joined(separator: "\n"), forType: .string)
        flash("Copied \(callLog.calls.count) call\(callLog.calls.count == 1 ? "" : "s").")
    }

    func setGlobalShortcut(_ on: Bool) {
        hotKey?.remove()
        hotKey = on ? HotKey { [weak self] in self?.cleaning.toggle() } : nil
        globalShortcut = hotKey != nil
        UserDefaults.standard.set(globalShortcut, forKey: "globalShortcut")
        if on && hotKey == nil { lastBanner = "Another app already uses \(HotKey.label)." }
    }

    func exportSettings() {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "Crisp Settings.json"
        panel.allowedContentTypes = [.json]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do { try settings.exported().write(to: url, options: .atomic); flash(Self.exported(settings.tuned.compactMap { names[$0] })) }
        catch { lastBanner = error.localizedDescription }
    }

    func importSettings() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let last = settings
            try load(Data(contentsOf: url))
            flash(Self.imported(settings.changes(from: last)))
        }
        catch { lastBanner = "This file holds no Crisp settings." }
    }

    static func exported(_ devices: [String]) -> String {
        devices.isEmpty ? "Settings saved." : "Settings saved, with the noise settings of " + devices.joined(separator: ", ") + "."
    }

    static func imported(_ names: [String]) -> String {
        guard !names.isEmpty else { return "This file holds the settings you already have." }
        let more = names.count > 4 ? " and \(names.count - 3) more" : ""
        return "Changed: " + names.prefix(more.isEmpty ? 4 : 3).joined(separator: ", ") + more + ". Your devices stay as they were."
    }

    func load(_ data: Data) throws {
        let last = settings, next = try settings.importing(data)
        settings = next
        refreshAssets()
        guard next != last else { return }
        beforeImport = last
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(30))
            if self?.beforeImport == last { self?.beforeImport = nil }
        }
    }

    func undoImport() {
        guard var last = beforeImport else { return }
        beforeImport = nil
        (last.micUID, last.speakerUID) = (settings.micUID, settings.speakerUID)
        settings = last
        refreshAssets()
        flash("Your earlier settings are back.")
    }

    private func ensureAlias(_ side: Side) {
        guard !filesMissing, !snapshot.hasCrispDriver, !ensuring.contains(side), Date() >= nextEnsure[side, default: .distantPast] else { return }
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
        mic.shutdown()
        speaker.shutdown()
        guard !snapshot.hasCrispDriver else { return }
        for side in Side.allCases {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: repoRoot + "/audio/" + side.aliasTool)
            process.arguments = ["remove"]
            process.standardOutput = FileHandle.nullDevice
            try? process.run()
        }
    }

    func showCalls() { showSettings(tab: 2) }
    func showQuality() { showSettings(tab: 0) }

    private func showSettings(tab: Int) {
        UserDefaults.standard.set(tab, forKey: "settingsTab")
        showSettings()
    }

    func showSettings() {
        refreshLoginItem()
        if let app = Bundle.main.executableURL {
            newerBuild = Freshness.newer(sources: URL(fileURLWithPath: repoRoot + "/apps/CrispMenuBar/Sources"), than: app)
        }
        refreshAssets()
        loadRecorderSettings()
        refreshPendingReviewCount()
        measureRecordings()
        if settingsWindow == nil {
            let window = SettingsWindow(contentViewController: NSHostingController(rootView: CrispSettings(controller: self)))
            window.title = "Crisp Settings"
            window.styleMask = [.titled, .closable, .miniaturizable]
            window.isReleasedWhenClosed = false
            window.center()
            window.setFrameAutosaveName("CrispSettings")
            settingsWindow = window
            NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.settingsOpen = false }
            }
            // Also when you come back from System Settings.
            NotificationCenter.default.addObserver(forName: NSWindow.didBecomeKeyNotification, object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.checkAlerts() }
            }
        }
        settingsOpen = true
        if let window = settingsWindow, !window.isVisible, let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }),
           let origin = WindowPlace.origin(window.frame, on: screen.visibleFrame) { window.setFrameOrigin(origin) }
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
            flash("Saved your voice reference (0600) for Cloned-Voice Accent.")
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
        } catch { lastBanner = error.localizedDescription }
        refreshLoginItem()
    }

    private func refreshLoginItem() {
        let target = LoginItem.target(launchAgentURL)
        launchAtLogin = target == Bundle.main.executableURL?.path
        otherLoginApp = launchAtLogin ? nil : target
    }

    // Two copies would open the same microphone and cables in a call.
    private func refreshOtherCopy() {
        let other = Bundle.main.bundleIdentifier.flatMap { id in
            NSRunningApplication.runningApplications(withBundleIdentifier: id).first {
                $0.processIdentifier != getpid() && $0.bundleURL?.path.contains("/apps/CrispMenuBar/.build/") != true
            }
        }
        if other != otherCopy { otherCopy = other }
    }

    func quitOtherCopy() {
        otherCopy?.terminate()  // the warning leaves when the copy has really quit
    }

    /// One switch for both sides: off passes all sound through and keeps the call connected.
    var cleaning: Bool {
        get { settings.micEnabled || settings.speakerEnabled }
        set {
            var next = settings
            next.micEnabled = newValue
            next.speakerEnabled = newValue
            settings = next
        }
    }

    var callActive: Bool { (snapshot.crispMicInUse || snapshot.crispSpeakerInUse) && (mic.running || speaker.running) }

    /// A message that needs no action. It leaves by itself; errors stay until dismissed.
    func flash(_ text: String) {
        lastBanner = text
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            if self?.lastBanner == text { self?.lastBanner = nil }
        }
    }

    func openMicrophonePrivacy() {
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            Task { [weak self] in
                _ = await AVCaptureDevice.requestAccess(for: .audio)
                self?.objectWillChange.send()
            }
        } else if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") {
            NSWorkspace.shared.open(url)
        }
    }

    /// A sample from the speakers would reach the callers through the microphone.
    var inCall: Bool { snapshot.crispMicInUse || snapshot.crispSpeakerInUse }

    /// Plays a voice sample, or stops it. Another sample replaces it.
    func playSample(_ path: String) {
        let last = playingSample
        sample?.delegate = nil
        sample?.stop()
        playingSample = nil
        guard last != path, !inCall else { return }
        sample = NSSound(contentsOfFile: path, byReference: true)
        sample?.delegate = sampleEnd
        if sample?.play() == true { playingSample = path } else { flash("Crisp cannot play this sample.") }
    }

    func copyDiagnostics() {
        flash("Checking…")
        Task {
            let report = await Task.detached { SelfTest.report().text }.value
            let logs = [mic, speaker].map { "\n\n\($0.side.title) engine, started \($0.starts) times:\n" + ($0.log.isEmpty ? "no messages" : $0.log.joined(separator: "\n")) }
            let calls = (currentCall.map { "\n\nCall now:\n" + $0.line } ?? "") + "\n\nLast calls:\n" + (callLog.calls.isEmpty ? "none" : callLog.calls.map(\.line).joined(separator: "\n"))
            let text = (report + calls + logs.joined()).replacingOccurrences(of: NSHomeDirectory(), with: "~")
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            flash("Copied. It lists your devices, settings and last calls, no audio.")
        }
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

    func retest() { studio.retest(root: repoRoot, settings: settings) }

    // --- Private gbrain Archive & Recordings ---

    private func measureRecordings() {
        let folder = crispLocalDir.appendingPathComponent("sessions", isDirectory: true)
        Task {
            let size = await Task.detached(priority: .utility) { FolderSize.bytes(folder) }.value
            recordingsSize = size
        }
    }

    func openLatestRecording() {
        if let latestRecording { open(latestRecording) }
    }

    func recording(of call: Call) -> Recording? { reviews.during(call) }

    func open(_ recording: Recording) {
        let folder = crispLocalDir.appendingPathComponent("sessions/" + recording.id, isDirectory: true)
        let review = folder.appendingPathComponent("player.html")
        NSWorkspace.shared.open(FileManager.default.fileExists(atPath: review.path) ? review : folder)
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
                flash("Auto-ingest is on. New recordings save to Crisp Private Brain.")
            }
        }
    }

    func refreshPendingReviewCount() {
        let sessionsDir = crispLocalDir.appendingPathComponent("sessions", isDirectory: true)
        let count = reviews.count(sessionsDir)
        if pendingReviewCount != count { pendingReviewCount = count }
        let recent = reviews.recent()
        if latestRecording != recent { latestRecording = recent }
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
        Task { [weak self] in
            guard let self else { return }
            let result = await runCaptured("\(root)/bin/crisp", ["ingest-all"], root: root) { line in
                if let progress = SyncProgress.parse(line) { self.syncProgress = progress }
            }
            isIngestingGbrain = false
            syncProgress = nil
            refreshPendingReviewCount()
            if result.code == 0 { flash(result.lastLine ?? "Saved to Crisp Private Brain.") }
            else { lastBanner = result.lastLine ?? "Private gbrain ingest failed." }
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
            flash("Copied the Recordings address. Paste it into Aside or Chrome.")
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
            flash("Copied the Recordings address. Paste it into Aside or Chrome.")
        }
    }

    func showStoredFiles() {
        NSWorkspace.shared.activateFileViewerSelecting([crispLocalDir, prefsFile.deletingLastPathComponent()])
    }

    func openRecordingsFolder() {
        let url = crispLocalDir.appendingPathComponent("sessions", isDirectory: true)
        guard FileManager.default.fileExists(atPath: url.path) else {
            flash("No recordings yet. They appear here after your first recorded call.")
            return
        }
        NSWorkspace.shared.open(url)
    }
}

private final class SoundEnd: NSObject, NSSoundDelegate {
    private let done: @MainActor (ObjectIdentifier) -> Void
    init(_ done: @escaping @MainActor (ObjectIdentifier) -> Void) { self.done = done }
    func sound(_ sound: NSSound, didFinishPlaying flag: Bool) {
        let done = done, ended = ObjectIdentifier(sound)
        DispatchQueue.main.async { done(ended) }
    }
}
