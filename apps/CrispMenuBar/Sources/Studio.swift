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
    private(set) var source: String?  // the microphone of the last recording
    private var clip: Clip?
    private var task: Process?
    private var capture: AudioCapture?
    private var take: (folder: URL, root: String, settings: AudioSettings)?
    private var players: [Track: AVAudioPlayer] = [:]
    private var ending: PlaybackEnd?
    private var timer: Timer?
    private var token = UUID()
    private var began = Date()
    private var deadline = Date()
    private var diagnostics = [String]()
    private var progress = ""
    private var made: Command?  // produced the processed take
    private var loudest = 0.0  // of the recording so far
    private var clipped = 0    // moments at the limit of the microphone
    private var kept: (clip: Clip, made: Command?, status: String)?  // returns when a second test does not finish

    var busy: Bool { phase != .idle && phase != .ready }

    func record(root: String, settings: AudioSettings, device: AudioDeviceInfo?, directory: URL) {
        guard !busy else { return }
        guard let device else { error = "Connect a microphone to record a test."; return }
        stopPlayback()
        source = device.name + ", " + Date().formatted(.dateTime.weekday().hour().minute())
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
            recorder.start(source: device.uid) { [weak self] elapsed, rms, peak in
                guard let self, self.token == id, self.capture != nil else { return }
                if self.phase == .opening { self.receive("STATE:RECORDING") }
                self.level = Metric.level(rms)
                self.loudest = max(self.loudest, rms)
                if peak >= 0.99 { self.clipped += 1 }
                if elapsed >= 8 { self.finishEarly() }
            } failure: { [weak self] message in
                guard let self, self.token == id else { return }
                self.cancel(message)
            }
        }
    }

    private func command(_ settings: AudioSettings, _ engines: Engines, original: String, processed: String) -> (Command, loads: Bool) {
        if settings.micAccent && engines.hasAccent {
            if settings.mode == .cloneAccent && engines.hasCloneAccent {
                var args = ["--benchmark", "--input", original, "--output", processed]
                if !settings.target.isEmpty { args += ["--ref", settings.target] }
                let vref = (!settings.voice.isEmpty && FileManager.default.isReadableFile(atPath: settings.voice))
                    ? settings.voice : original
                args += ["--voice-ref", vref]
                return (Command(path: engines.root + "/audio/live-accent/crisp-clone-accent", args: args), true)
            }
            let args = settings.accentArguments + ["--benchmark", "--input", original, "--output", processed]
            return (Command(path: engines.root + "/audio/live-accent/crisp-accent", args: args), true)
        }
        var args = ["--benchmark", "--atten-lim", String(Int(settings.micMix.strength)),
                    "--input", original, "--output", processed]
        if !settings.micMix.focus { args.append("--no-focus") }
        args.append(settings.micMix.agc ? "--agc" : "--no-agc")
        return (Command(path: engines.df.path, args: args), false)
    }

    /// One bump on the desk is not a loud voice.
    static func recording(_ elapsed: Double, _ loudest: Double, _ clipped: Int = 0) -> String {
        String(format: clipped >= 3 ? "Too loud · %.1fs / 8s" : elapsed >= 3 && loudest < NoiseDrop.faintLevel ? "Speak louder · %.1fs / 8s" : "Recording %.1fs / 8s", min(8, elapsed))
    }

    /// Shows the last test again after a restart of Crisp, for one day.
    func restore(_ directory: URL, now: Date = Date()) {
        guard phase == .idle, clip == nil else { return }
        let files = ["original.wav", "processed.wav"].map { directory.appendingPathComponent("studio-test/" + $0) }
        let dates = files.compactMap { (try? FileManager.default.attributesOfItem(atPath: $0.path))?[.modificationDate] as? Date }
        // An older processed take belongs to an earlier recording.
        guard dates.count == 2, dates[1] >= dates[0], now.timeIntervalSince(dates[1]) < 86_400, let sound = try? AVAudioFile(forReading: files[0]),
              (try? AVAudioFile(forReading: files[1])) != nil else { return }
        clip = Clip(original: files[0].path, processed: files[1].path, durationSec: Double(sound.length) / sound.processingFormat.sampleRate)
        phase = .ready
        status = "Last test: " + CallLabel.day(dates[1])
    }

    /// True when the settings now would give another processed take.
    func changed(_ settings: AudioSettings, _ engines: Engines) -> Bool {
        guard phase == .ready, let clip else { return false }
        guard let made else { return true }  // a test from before a restart: its settings are not known
        return command(settings, engines, original: clip.original, processed: clip.processed).0 != made
    }

    /// Processes the last recording again. The microphone stays closed.
    func retest(root: String, settings: AudioSettings) {
        guard phase == .ready, let clip else { return }
        stopPlayback()
        let last = (clip, made, status)
        begin()
        kept = last
        processTake(root: root, settings: settings, folder: clip.urls[0].deletingLastPathComponent(), duration: clip.durationSec)
    }

    func processTake(root: String, settings: AudioSettings, folder: URL, duration: Double) {
        if !busy { begin() }
        let original = folder.appendingPathComponent("original.wav").path
        let processed = folder.appendingPathComponent("processed.wav").path
        clip = Clip(original: original, processed: processed, durationSec: duration)
        let next = command(settings, Engines(root: root), original: original, processed: processed)
        receive(next.loads ? "STATE:LOADING_MODEL" : "STATE:PROCESSING")
        made = next.0
        // The engine writes beside the finished take, so a stopped test cannot damage it.
        launch(Command(path: next.0.path, args: next.0.args.map { $0 == processed ? Self.draft(processed) : $0 }), root: root)
    }

    private static func draft(_ path: String) -> String { path.replacingOccurrences(of: "processed.wav", with: ".processed-new.wav") }

    private static func samples(_ url: URL) -> [Float] {
        guard let file = try? AVAudioFile(forReading: url),
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buffer)) != nil, let data = buffer.floatChannelData?[0] else { return [] }
        return Array(UnsafeBufferPointer(start: data, count: Int(buffer.frameLength)))
    }

    private func begin() {
        phase = .opening
        status = "Opening microphone…"
        error = nil
        clip = nil
        kept = nil
        diagnostics = []
        progress = ""
        elapsed = 0
        level = 0
        loudest = 0
        clipped = 0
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
            status = Self.recording(elapsed, loudest, clipped)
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
        let fm = FileManager.default
        if code == 0, let clip, fm.fileExists(atPath: Self.draft(clip.processed)) {
            _ = try? fm.replaceItemAt(URL(fileURLWithPath: clip.processed), withItemAt: URL(fileURLWithPath: Self.draft(clip.processed)))
        }
        guard code == 0, let clip, !fm.fileExists(atPath: Self.draft(clip.processed)), clip.urls.allSatisfy({ FileManager.default.isReadableFile(atPath: $0.path) }) else {
            cancel((code == 0 ? "Missing test recording." : "Processor exited (\(code)).") + details)
            return
        }
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: clip.processed)
        phase = .ready
        kept = nil
        let takes = clip.urls.map(Self.samples)
        let loads = made?.path.contains("/live-accent/") == true
        let strength = made.flatMap { m in m.args.firstIndex(of: "--atten-lim").flatMap { Double(m.args[$0 + 1]) } }
        let removed = loads ? nil : NoiseDrop.decibels(takes[0], takes[1], rate: 48000)
        status = !takes[0].contains { abs($0) > 1e-6 } ? "Silent recording. Mic muted?"
            : NoiseDrop.faint(takes[0], rate: 48000) ? "Very quiet voice. Speak closer to the mic"
            : NoiseDrop.loud(takes[0], rate: 48000) ? "Too loud at times. Lower the mic level"
            : String(format: "%.1fs · ", clip.durationSec) + (removed.map { "−\($0) dB noise" } ?? "Compare both takes") + (strength.flatMap(Strength.note).map { " · " + $0 } ?? "")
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
        if let clip { try? FileManager.default.removeItem(atPath: Self.draft(clip.processed)) }
        level = 0
        if let kept {
            (clip, made, status) = kept
            phase = .ready
        } else {
            phase = .idle
            status = reason == nil ? "Cancelled" : "Test failed"
        }
        kept = nil
        error = reason
    }

    /// Plays a take through the chosen speaker. While the other take plays, it switches at the same moment.
    func play(_ track: Track, on speaker: String?) {
        if playing == track { stopPlayback(); return }
        guard let clip else { return }
        error = nil
        let last = playing.flatMap { players[$0] }
        do {
            let player = try AVAudioPlayer(contentsOf: clip.urls[track == .original ? 0 : 1])
            player.currentDevice = speaker
            let end = PlaybackEnd { [weak self] in self?.stopPlayback() }
            player.delegate = end
            if let last { player.currentTime = min(last.currentTime, max(0, player.duration - 0.1)) }
            last?.delegate = nil
            guard player.play() else { throw CocoaError(.fileReadCorruptFile) }
            last?.stop()
            players = [track: player]
            ending = end
            playing = track
        } catch {
            stopPlayback()
            self.error = "Couldn’t play \(track.rawValue)."
        }
    }

    func stopPlayback() {
        players.values.forEach { $0.delegate = nil; $0.stop() }
        players = [:]
        ending = nil
        if playing != nil { playing = nil }
    }

    func discard() {
        guard phase == .ready, let clip else { return }
        stopPlayback()
        do {
            for url in clip.urls { try FileManager.default.removeItem(at: url) }
            self.clip = nil
            phase = .idle
            status = "Compare your voice before and after."
        } catch { self.error = error.localizedDescription }
    }

    func reveal() {
        if let clip { NSWorkspace.shared.activateFileViewerSelecting(clip.urls) }
    }
}

private final class PlaybackEnd: NSObject, AVAudioPlayerDelegate {
    private let done: @MainActor () -> Void
    init(_ done: @escaping @MainActor () -> Void) { self.done = done }
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let done = done
        DispatchQueue.main.async { done() }
    }
}
