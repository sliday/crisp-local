import AppKit
import AVFoundation
import Combine

@MainActor
final class Studio: ObservableObject {
    enum Phase { case idle, opening, recording, loading, processing, ready }
    enum Track: String { case original = "Original", processed = "Processed" }
    struct Clip: Decodable {
        let original, processed: String
        let durationSec: Double
        var urls: [URL] { [original, processed].map { URL(fileURLWithPath: $0) } }
    }

    @Published private(set) var phase = Phase.idle
    @Published private(set) var status = "Compare your voice before and after."
    @Published private(set) var error: String?
    @Published private(set) var level = 0.0
    @Published private(set) var elapsed = 0.0
    @Published private(set) var playing: Track?
    private var clip: Clip?
    private var task: Process?
    private var capture: AudioCapture?
    private var take: (folder: URL, root: String, settings: AudioSettings)?
    private var playback: Process?
    private var timer: Timer?
    private var token = UUID()
    private var began = Date()
    private var deadline = Date()
    private var diagnostics = [String]()
    private var progress = ""

    var busy: Bool { phase != .idle && phase != .ready }

    func record(root: String, settings: AudioSettings, device: AudioDeviceInfo?, directory: URL) {
        guard !busy else { return }
        guard let device else { error = "Connect a microphone to record a test."; return }
        stopPlayback()
        let folder = directory.appendingPathComponent("studio-test", isDirectory: true)
        begin()
        let id = token
        take = (folder, root, settings)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
        } catch { cancel(error.localizedDescription); return }
        Task { [weak self] in
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            guard let self, self.token == id else { return }
            guard granted else { self.cancel("Allow Crisp in System Settings → Privacy & Security → Microphone."); return }
            let recorder = AudioCapture()
            self.capture = recorder
            recorder.start(source: device.uid) { [weak self] elapsed, rms in
                guard let self, self.token == id, self.capture != nil else { return }
                if self.phase == .opening { self.receive("STATE:RECORDING") }
                self.level = Metric.level(rms)
                if elapsed >= 8 { self.finishEarly() }
            } failure: { [weak self] message in
                guard let self, self.token == id else { return }
                self.cancel(message)
            }
        }
    }

    private func processTake(root: String, settings: AudioSettings, folder: URL, duration: Double) {
        if !busy { begin() }
        let original = folder.appendingPathComponent("original.wav").path
        let processed = folder.appendingPathComponent("processed.wav").path
        clip = Clip(original: original, processed: processed, durationSec: duration)
        let engines = Engines(root: root)
        if settings.micAccent && engines.hasAccent {
            receive("STATE:LOADING_MODEL")
            if settings.mode == .cloneAccent && engines.hasCloneAccent {
                var args = ["--benchmark", "--input", original, "--output", processed]
                if !settings.target.isEmpty { args += ["--ref", settings.target] }
                let vref = (!settings.voice.isEmpty && FileManager.default.isReadableFile(atPath: settings.voice))
                    ? settings.voice : original
                args += ["--voice-ref", vref]
                launch(Command(path: root + "/audio/live-accent/crisp-clone-accent", args: args), root: root)
                return
            }
            let args = settings.accentArguments + ["--benchmark", "--input", original, "--output", processed]
            launch(Command(path: root + "/audio/live-accent/crisp-accent", args: args), root: root)
            return
        }
        receive("STATE:PROCESSING")
        var args = ["--benchmark", "--atten-lim", String(Int(settings.micMix.strength)),
                    "--input", original, "--output", processed]
        if !settings.micMix.focus { args.append("--no-focus") }
        args.append(settings.micMix.agc ? "--agc" : "--no-agc")
        launch(Command(path: engines.df.path, args: args), root: root)
    }

    private func begin() {
        phase = .opening
        status = "Opening microphone…"
        error = nil
        clip = nil
        diagnostics = []
        progress = ""
        elapsed = 0
        level = 0
        token = UUID()
        began = Date()
        deadline = began.addingTimeInterval(20)
        let clock = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        RunLoop.main.add(clock, forMode: .common)
        timer = clock
    }

    private func launch(_ command: Command, root: String) {
        let id = token
        do {
            task = try command.start(root: root, mergeOutput: true) { [weak self] line in
                guard let self, self.token == id else { return }
                self.receive(line)
            } onExit: { [weak self] code in
                guard let self, self.token == id else { return }
                self.finish(code)
            }
        } catch { cancel(error.localizedDescription) }
    }

    private func tick() {
        guard busy else { return }
        if Date() >= deadline {
            cancel("Timed out while \(phase == .opening ? "opening the microphone" : phase == .recording ? "recording" : "processing the test")." + details)
            return
        }
        elapsed = -began.timeIntervalSinceNow
        switch phase {
        case .recording:
            status = String(format: "Recording %.1fs / 8s", min(8, elapsed))
            level *= 0.87
        case .loading, .processing:
            let label = progress.isEmpty ? (phase == .loading ? "Loading model" : "Processing") : progress
            status = "\(label) · \(Int(elapsed))s"
        default: break
        }
    }

    private func receive(_ line: String) {
        if line.hasPrefix("STATE:RECORDING") {
            phase = .recording
            began = Date()
            deadline = began.addingTimeInterval(15)
            tick()
        } else if line.hasPrefix("STATE:LOADING_MODEL") || line.hasPrefix("STATE:PROCESSING") || line.hasPrefix("PROGRESS:") {
            if phase == .recording || phase == .opening {
                began = Date()
                deadline = began.addingTimeInterval(100)
            }
            phase = line.hasPrefix("STATE:LOADING_MODEL") ? .loading : .processing
            progress = line.hasPrefix("PROGRESS:") ? String(line.dropFirst(9)) : ""
            tick()
        } else if line.hasPrefix("ERROR:") {
            cancel(line)
        } else if phase == .loading || phase == .processing, line.contains("%") && line.contains("|") {
            progress = String(line.prefix(65))
        } else if phase == .loading && (line.contains("cfm") || line.contains("infer")) {
            receive("STATE:PROCESSING")
        } else if let metric = Metric.parse(line) {
            level = Metric.level(metric.inRms)
        } else {
            diagnostics.append(line)
            if diagnostics.count > 20 { diagnostics.removeFirst() }
        }
    }

    private var details: String {
        diagnostics.isEmpty ? "" : "\n" + diagnostics.joined(separator: "\n")
    }

    private func finish(_ code: Int32) {
        task = nil
        timer?.invalidate()
        timer = nil
        guard code == 0, let clip, clip.urls.allSatisfy({ FileManager.default.isReadableFile(atPath: $0.path) }) else {
            cancel((code == 0 ? "Missing test recording." : "Processor exited (\(code)).") + details)
            return
        }
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: clip.processed)
        phase = .ready
        status = String(format: "%.1fs · Compare both takes", clip.durationSec)
    }

    func finishEarly() {
        guard phase == .recording else { return }
        if let capture, let take {
            let id = token
            self.capture = nil
            self.take = nil
            receive("STATE:PROCESSING")
            capture.stop(saveTo: take.folder.appendingPathComponent("original.wav")) { [weak self] result in
                guard let self, self.token == id else { return }
                switch result {
                case .success(let duration):
                    self.processTake(root: take.root, settings: take.settings, folder: take.folder, duration: duration)
                case .failure(let error): self.cancel(error.localizedDescription)
                }
            }
        }
    }

    func cancel(_ reason: String? = nil) {
        token = UUID()
        capture?.stop()
        capture = nil
        take = nil
        timer?.invalidate()
        timer = nil
        if let task, task.isRunning {
            let pid = task.processIdentifier
            if getpgid(pid) == pid { kill(-pid, SIGKILL) }
            else { stopProcess(task) }
        }
        task = nil
        phase = .idle
        level = 0
        status = reason == nil ? "Cancelled" : "Test failed"
        error = reason
    }

    func play(_ track: Track) {
        if playing == track { stopPlayback(); return }
        stopPlayback()
        guard let clip else { return }
        error = nil
        let player = Process()
        player.executableURL = URL(fileURLWithPath: "/usr/bin/afplay")
        player.arguments = [track == .original ? clip.original : clip.processed]
        player.terminationHandler = { [weak self] finished in
            Task { @MainActor in
                guard let self, self.playback === finished else { return }
                self.playback = nil
                self.playing = nil
                if finished.terminationStatus != 0 { self.error = "Couldn’t play \(track.rawValue)." }
            }
        }
        do {
            try player.run()
            playback = player
            playing = track
        } catch { self.error = error.localizedDescription }
    }

    func stopPlayback() {
        stopProcess(playback)
        playback = nil
        playing = nil
    }

    func reveal() {
        if let clip { NSWorkspace.shared.activateFileViewerSelecting(clip.urls) }
    }
}
