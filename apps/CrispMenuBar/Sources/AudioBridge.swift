import Combine
import Foundation

struct BridgeTiming {
    var stall = 3.0        // engines that send METRIC lines every ~50 ms
    var slowStall = 15.0   // engines that report only every few seconds, or infer in long blocks
    var healthy = 10.0     // ran this long before failing: worth an immediate restart
    var quickRetry = 0.05
    var retry = 5.0
    var linger = 4.0
    var start = 20.0       // an engine that is not ready by then is replaced
    var fallback = 3.0     // a call hears unprocessed sound when the engine needs longer than this
}

@MainActor
final class AudioBridge: ObservableObject {
    let side: Side
    let spectrum = Spectrum()
    @Published private(set) var status = "Waiting for call"
    @Published private(set) var running = false
    @Published private(set) var bypass = false
    @Published private(set) var error: String?
    @Published private(set) var blocked = false  // a call is active but no device can serve it
    private(set) var log: [String] = []
    @Published private(set) var removed: Int?  // decibels of noise taken out of this call so far
    private var silence = SilenceWatch()
    private var clip = ClipWatch()
    private var stats = CallStats()
    private var lastCall: (text: String, ended: Date)?
    private var callBegan: Date?
    private var callApp: String?
    private var callDevice: String?
    private var moved = 0
    private var used = [String]()  // devices of this call
    private var drops = DropCount()
    private var uncleanedSince: Date?
    private var uncleanedTotal = 0.0
    private(set) var why: String?  // the last reason for sound without noise reduction
    private(set) var starts = 0
    var onCall: ((Call) -> Void)?
    var shortestCall = 60.0
    private var helper: Process?
    private var raw: AudioCapture?
    private var bridging = false  // unprocessed sound fills the moment in which a new engine starts
    private var pipeline: Pipeline?
    private var appName: String?
    private var lastUse = Date.distantPast
    private var lastApp = Date.distantPast
    private var retry = Date.distantPast
    private var lastLine = ""
    private var desiredBypass = false
    private var sentBypass = false
    private var receivedMetric = false
    private var generation = UUID()
    private var launched = Date.distantPast
    private var ready: Date?
    private var lastHeard = Date.distantPast
    private var silentTicks = 0
    private var reports = false
    private let root: String

    private let timing: BridgeTiming
    private let makeCapture: () -> AudioCapture
    var uncleaned: Bool { raw != nil && !desiredBypass }
    /// A voice model needs time to load. That is normal, not trouble.
    var loading: Bool { uncleaned && pipeline?.accent == true && helper != nil && error == nil }

    init(_ side: Side, root: String, timing: BridgeTiming = BridgeTiming(), capture: @escaping () -> AudioCapture = { AudioCapture() }) {
        makeCapture = capture
        self.side = side
        self.root = root
        self.timing = timing
    }

    var engine: String? { pipeline?.engine }
    var pid: pid_t? { helper?.processIdentifier }
    var callMinutes: Int { callBegan.map { Int(-$0.timeIntervalSinceNow / 60) } ?? 0 }

    func reconcile(_ next: Pipeline, enabled: Bool, needed: Bool, app: String?,
                   idle: String = "Waiting for call") {
        if spectrum.timestamp != .distantPast && -spectrum.timestamp.timeIntervalSinceNow > 1.65 {
            spectrum.expire()
        }
        if !needed && appName == "Mic preview" { lastUse = .distantPast }
        if app == "Mic preview" || (app != nil && -lastUse.timeIntervalSinceNow > timing.linger + 1) { endCall() }
        // Without auto-detect the engine always runs, so only the app shows where a call ends.
        if app != nil { lastApp = Date() } else if -lastApp.timeIntervalSinceNow > timing.linger { endCall() }
        if app != nil && app != "Mic preview" && callBegan == nil { callBegan = Date(); callApp = nil; callDevice = nil; moved = 0; used = []; silence.begin(); stats = CallStats(); drops.begin(); uncleanedTotal = 0; uncleanedSince = nil; why = nil }
        if callBegan != nil && callApp == nil { callApp = app }
        if callBegan != nil {
            if let callDevice, callDevice != next.device { moved += 1 }
            callDevice = next.device
            if !used.contains(next.device) { used.append(next.device) }
        }
        appName = app
        desiredBypass = !enabled
        if needed { lastUse = Date() }
        if !needed && -lastUse.timeIntervalSinceNow > timing.linger {
            endCall()
            let recent = lastCall.map { -$0.ended.timeIntervalSinceNow < 600 } == true
            stop(recent && idle == "Waiting for call" ? lastCall!.text : idle)
            return
        }
        if pipeline != next {
            stop("Connecting…")
            pipeline = next
            retry = .distantPast
        }
        if !uncleaned { closeUncleaned() } else if uncleanedSince == nil { uncleanedSince = Date() }
        guard Date() >= retry else { updateStatus(); return }
        if desiredBypass && (!next.signalBypass || (next.accent && !receivedMetric)) {
            if raw != nil && silent(for: timing.stall) {
                raw?.stop()
                raw = nil
            }
            if raw == nil { startRaw(next) }
            return
        }
        if helper == nil {
            start(next)
        } else if (!running || raw != nil) && -launched.timeIntervalSinceNow > (next.accent ? 180 : timing.start) {
            fail(lastLine.isEmpty ? "The audio engine did not start in time." : lastLine)
        } else if !running && raw == nil && app != "Mic preview" && -launched.timeIntervalSinceNow > (next.accent ? min(1, timing.fallback) : timing.fallback) {
            why = next.accent ? "the voice model was loading" : "the engine started slowly"
            startRaw(next)
        } else if running && raw == nil && reports
                    && silent(for: receivedMetric && !next.accent ? timing.stall : timing.slowStall) {
            fail("Audio engine stopped responding. Restarting…")
        } else {
            applySwitch()
            updateStatus()
        }
    }

    var soundless: Bool { silence.quiet }
    /// The call that goes on now, as it would stand in the list if it ended here.
    var call: Call? {
        guard let began = callBegan else { return nil }
        let bad = uncleanedTotal + (uncleanedSince.map { max(0, -$0.timeIntervalSinceNow) } ?? 0)
        return Call(began: began, ended: Date(), app: callApp, removed: stats.removed, drops: drops.total, uncleaned: bad,
                    why: bad >= 1 ? why ?? "the engine was starting" : nil, mic: side == .mic ? callDevice : nil, moved: side == .mic ? moved : nil,
                    muted: side == .mic ? silence.total() : nil, slowest: drops.slowest, mics: side == .mic ? used : nil)
    }

    private func closeUncleaned(at end: Date = Date()) {
        if let since = uncleanedSince { uncleanedTotal += max(0, end.timeIntervalSince(since)) }
        uncleanedSince = nil
    }

    private func endCall() {
        guard let began = callBegan else { return }
        let lastUse = min(lastUse, lastApp)
        closeUncleaned(at: lastUse)
        callBegan = nil
        if lastUse.timeIntervalSince(began) >= shortestCall {
            onCall?(Call(began: began, ended: lastUse, app: callApp, removed: stats.removed, drops: drops.total, uncleaned: uncleanedTotal,
                         why: uncleanedTotal >= 1 ? why ?? "the engine was starting" : nil,
                         mic: side == .mic ? callDevice : nil, moved: side == .mic ? moved : nil,
                         muted: side == .mic ? silence.total(at: lastUse) : nil, slowest: drops.slowest, mics: side == .mic ? used : nil))
        }
        if let text = CallStats.summary(seconds: lastUse.timeIntervalSince(began), removed: stats.removed) { lastCall = (text, lastUse) }
        if removed != nil { removed = nil }
    }

    // Telemetry arrives on the main queue, so a busy main thread also delays it.
    // Require two quiet polls as well as elapsed time before calling a helper dead.
    private func silent(for limit: Double) -> Bool {
        silentTicks += 1
        return silentTicks > 2 && -lastHeard.timeIntervalSinceNow > limit
    }

    private func heard() {
        lastHeard = Date()
        silentTicks = 0
    }

    private func start(_ next: Pipeline) {
        var command = next.command
        if desiredBypass && next.signalBypass { command.args.append("--bypass") }
        sentBypass = desiredBypass
        receivedMetric = false
        reports = false
        ready = nil
        heard()
        lastLine = ""
        if raw == nil { error = nil }
        blocked = false
        silence.reset()
        clip = ClipWatch()
        launched = Date()
        if raw == nil { status = next.accent ? "Loading voice model…" : "Connecting…" }
        let token = UUID()
        generation = token
        drops.restart()
        starts += 1
        do {
            helper = try command.start(root: root, onMetric: { [weak self] metric in
                guard let self, self.generation == token else { return }
                self.heard()
                self.receive(metric, live: true)
            }) { [weak self] line in
                guard let self, self.generation == token else { return }
                self.receive(line)
            } onExit: { [weak self] code in
                guard let self, self.generation == token else { return }
                self.fail(self.lastLine.isEmpty ? "Audio engine exited (\(code))." : self.lastLine)
            }
        } catch { fail(error.localizedDescription) }
    }

    private func receive(_ line: String) {
        heard()
        drops.hear(line)
        if let metric = Metric.parse(line) {
            receive(metric, live: line.contains("METRIC "))
        } else if line.hasPrefix("LIVE") && pipeline?.signalBypass != true {
            markReady()
            updateStatus()
        } else if !line.isEmpty {
            // A short pause is worth a note, but it is not the reason when the engine stops.
            if !line.hasPrefix("Standstill") { lastLine = line }
            note(line)
            if line.hasPrefix("ERROR:") { error = line }
        }
    }

    func note(_ line: String) {
        log.append(Date().formatted(date: .omitted, time: .standard) + " " + line)
        if log.count > 50 { log.removeFirst() }
    }

    private func receive(_ metric: Metric, live: Bool) {
        reports = true
        if live {
            receivedMetric = true
            if bypass != metric.bypass { bypass = metric.bypass }
            applySwitch()
        } else if receivedMetric {
            return
        }
        if !running || raw != nil { markReady() }
        if metric.activityOnly != true { silence.hear(metric.inRms) }
        if let peak = metric.inPeak { clip.hear(peak) }
        if callBegan != nil {
            stats.hear(metric)
            if removed != stats.removed { removed = stats.removed }
        }
        spectrum.feed(metric)
        updateStatus()
    }

    private func applySwitch() {
        // SIGUSR1/2 have a fatal default action; first METRIC proves handlers are installed.
        guard receivedMetric, pipeline?.signalBypass == true, desiredBypass != sentBypass,
              let helper, helper.isRunning else { return }
        if kill(helper.processIdentifier, desiredBypass ? SIGUSR1 : SIGUSR2) == 0 {
            sentBypass = desiredBypass
        } else {
            error = String(cString: strerror(errno))
        }
    }

    private func updateStatus() {
        guard running else { return }
        if bridging && -launched.timeIntervalSinceNow > timing.fallback { bridging = false }
        let label = uncleaned ? bridging ? "Reconnecting…" : loading ? "Loading voice model…" : CallLabel.uncleaned(since: uncleanedSince) : bypass ? "Passing sound through unchanged" : CallLabel.active(
            app: appName, since: appName == "Mic preview" ? nil : callBegan, silent: side == .mic && silence.silent(),
            loud: side == .mic && clip.loud())
        if status != label { status = label }
    }

    private func markReady() {
        if pipeline?.signalBypass != true {
            if desiredBypass { return }
            bypass = false
        }
        if error != nil { error = nil }
        raw?.stop()
        raw = nil
        bridging = false
        running = true
        if ready == nil { ready = Date() }
    }

    private func startRaw(_ next: Pipeline) {
        let capture = makeCapture()
        raw = capture
        heard()
        capture.start(source: side == .mic ? next.device : next.virtualUID,
                      destination: side == .mic ? next.virtualUID : next.device) { [weak self, weak capture] _, level, _ in
            guard let self, let capture, self.raw === capture else { return }
            self.heard()
            // An engine that can pass sound through itself takes over when it is ready.
            if self.desiredBypass && self.helper != nil && (!next.signalBypass || next.accent) {
                self.generation = UUID()
                stopProcess(self.helper)
                self.helper = nil
            }
            if !self.running { self.running = true }
            if !self.bypass { self.bypass = true }
            self.silence.hear(level)
            self.updateStatus()
            self.spectrum.feed(Metric(inRms: level, outRms: level, lsnr: nil, bypass: true,
                                      inBands: nil, outBands: nil))
        } failure: { [weak self, weak capture] message in
            guard let self, let capture, self.raw === capture else { return }
            self.raw = nil
            // The new engine is on its way and does not wait for this.
            if self.bridging {
                self.bridging = false
                if self.ready == nil { self.running = false; self.status = "Reconnecting…" }
                return
            }
            if self.helper == nil || self.ready == nil { self.running = false; self.status = "Couldn’t start audio" }
            if self.desiredBypass || self.error == nil { self.error = message }
            self.retry = Date().addingTimeInterval(timing.retry)
        }
    }

    private func fail(_ message: String) {
        generation = UUID()
        let wasHealthy = ready.map { -$0.timeIntervalSinceNow > timing.healthy } ?? false
        bridging = false
        if !wasHealthy { why = ready == nil ? "the engine did not start" : "the engine stopped soon after its start" }
        // The next engine starts at once, so a stalled one must not hold the microphone any longer.
        if wasHealthy, let helper, helper.isRunning { kill(helper.processIdentifier, SIGKILL) } else { stopProcess(helper) }
        helper = nil
        running = raw != nil
        if !running { spectrum.expire() }
        error = wasHealthy ? nil : message
        status = uncleaned ? CallLabel.uncleaned(since: uncleanedSince) : running ? "Passing sound through unchanged" : wasHealthy ? "Reconnecting…" : "Couldn’t start audio"
        ready = nil
        retry = Date().addingTimeInterval(wasHealthy ? timing.quickRetry : timing.retry)
        // The app looks only every 0.75 s. A call should not be silent for that long.
        if wasHealthy {
            Task { [weak self, quick = timing.quickRetry] in
                try? await Task.sleep(for: .seconds(quick))
                guard let self, self.helper == nil, !self.desiredBypass, let pipeline = self.pipeline else { return }
                self.start(pipeline)
            }
        }
        // A call without noise reduction is better than a silent call.
        if raw == nil, appName != "Mic preview", let pipeline {
            bridging = wasHealthy
            if wasHealthy { why = "the engine was replaced"; launched = Date() } else { status = "Trying again…" }
            startRaw(pipeline)
        }
    }

    /// A device came or went: do not wait out the back-off of an earlier failure.
    func retryNow() { retry = .distantPast }

    func stop(_ message: String, blocked: Bool = false) {
        // A call can go on, and end, while its device is unplugged.
        if callBegan != nil {
            if blocked { lastUse = Date(); lastApp = Date() } else if -lastUse.timeIntervalSinceNow > timing.linger { endCall() }
        }
        if helper != nil || raw != nil {
            generation = UUID()
            stopProcess(helper)
            helper = nil
            raw?.stop()
            raw = nil
            spectrum.expire()
        }
        pipeline = nil
        bridging = false
        receivedMetric = false
        if status != message { status = message }
        if running { running = false }
        if bypass { bypass = false }
        if error != nil { error = nil }
        if self.blocked != blocked { self.blocked = blocked }
    }

    // The app exits right after this, so the delayed SIGKILL in stopProcess would never run.
    func shutdown() {
        endCall()
        let last = helper
        stop("Off")
        guard let last else { return }
        let deadline = Date().addingTimeInterval(0.5)
        while last.isRunning && Date() < deadline { usleep(10_000) }
        if last.isRunning {
            kill(last.processIdentifier, SIGKILL)
            last.waitUntilExit()
        }
    }
}
