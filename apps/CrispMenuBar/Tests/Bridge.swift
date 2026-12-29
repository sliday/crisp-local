// Supervisor checks for AudioBridge with fake shell helpers. No audio device is opened.
import Foundation

// Stands in for the pass-through capture and delivers sound levels as the real one does.
final class FakeCapture: AudioCapture {
    nonisolated(unsafe) static var open = 0, opened = 0
    nonisolated(unsafe) static var works = true
    nonisolated(unsafe) static var broken = false  // an open capture ends with an error
    private var live = false
    private var fail: Failure?

    override func start(source: String, destination: String?, update: @escaping Update, failure: @escaping Failure) {
        guard Self.works else { DispatchQueue.main.async { failure("no such device") }; return }
        live = true
        fail = failure
        Self.open += 1
        Self.opened += 1
        beat(update)
    }
    private func beat(_ update: @escaping Update) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [self] in
            guard live else { return }
            if Self.broken { stop(); fail?("capture lost"); return }
            update(0, 0.1, 0.1)
            beat(update)
        }
    }
    override func stop(saveTo url: URL? = nil, completion: (@MainActor (Result<Double, Error>) -> Void)? = nil) {
        if live { Self.open -= 1 }
        live = false
    }
}

@main
@MainActor
struct BridgeTests {
    static let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crisp-bridge-\(getpid())")
    static var failures = 0
    static let metric = #"METRIC {"inRms":0.1,"outRms":0.1,"lsnr":5,"bypass":false,"inBands":[],"outBands":[]}"#
    static let bypassed = metric.replacingOccurrences(of: "false", with: "true")

    static func expect(_ ok: Bool, _ name: String) {
        print("\(ok ? "PASS" : "FAIL")  \(name)")
        if !ok { failures += 1 }
    }

    // Every start appends its pid to NAME.starts, so tests count launches and find leaked processes.
    static func pipeline(_ name: String, _ body: String, signalBypass: Bool = true) -> Pipeline {
        let file = dir.appendingPathComponent(name)
        try! "#!/bin/bash\necho $$ >> '\(file.path).starts'\n\(body)\n".write(to: file, atomically: true, encoding: .utf8)
        try! FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
        return Pipeline(command: Command(path: file.path, args: []), signalBypass: signalBypass,
                        accent: false, device: "test", virtualUID: "test")
    }

    static func starts(_ name: String) -> [pid_t] {
        let text = (try? String(contentsOf: dir.appendingPathComponent(name + ".starts"), encoding: .utf8)) ?? ""
        return text.split(separator: "\n").compactMap { pid_t($0) }
    }

    static func bridge() -> AudioBridge {
        AudioBridge(.mic, root: dir.path, timing: BridgeTiming(stall: 0.8, slowStall: 0.8, healthy: 0.6, quickRetry: 0.1, retry: 2, linger: 0.4, start: 4, fallback: 0.8),
                    capture: { FakeCapture() })
    }

    // Polls the bridge as the app timer does, until the condition holds or time runs out.
    static func drive(_ b: AudioBridge, _ p: Pipeline, enabled: Bool = true, needed: Bool = true,
                      seconds: Double, until done: () -> Bool = { false }) async -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            b.reconcile(p, enabled: enabled, needed: needed, app: "Meet")
            if done() { return true }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return done()
    }

    static func alive(_ pid: pid_t) -> Bool { kill(pid, 0) == 0 }

    static func main() async {
        setvbuf(stdout, nil, _IOLBF, 0)
        DispatchQueue.global().asyncAfter(deadline: .now() + 90) {
            print("FAIL  timed out: a supervisor call never returned")
            exit(1)
        }
        try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let healthy = "while :; do echo '\(metric)' >&2; sleep 0.05; done"

        do {
            Spectrum.visible = true
            defer { Spectrum.visible = false }
            let noisy = metric.replacingOccurrences(of: #""outRms":0.1,"lsnr":5"#, with: #""outRms":0.01,"lsnr":-5"#)
            let b = bridge(), p = pipeline("noisy", "while :; do echo '\(noisy)' >&2; sleep 0.02; done")
            expect(await drive(b, p, seconds: 4) { b.removed == 20 }, "a call shows how much noise is removed")
            _ = await drive(b, p, needed: false, seconds: 2) { !b.running }
            expect(b.removed == nil && b.status == "Waiting for call", "a short call leaves no summary")
        }
        do {
            var calls = [Call]()
            let b = bridge(), p = pipeline("drops", "for i in 1 2 3; do echo '\(metric)' >&2; echo \"DF3 live | LSNR +5.0 dB | in_over=0 out_under=$i\" >&2; done; " + healthy)
            b.shortestCall = 0.3
            b.onCall = { calls.append($0) }
            _ = await drive(b, p, seconds: 1.5)
            expect(b.call?.drops == 3 && b.call?.app == "Meet" && b.call?.mic == "test" && calls.isEmpty, "the call that goes on is readable")
            _ = await drive(b, p, needed: false, seconds: 2) { !b.running }
            expect(b.call == nil && calls.count == 1 && calls.first?.drops == 3 && calls.first?.app == "Meet" && calls.first?.mic == "test", "a finished call reports its app and dropouts")
        }
        do {
            var calls = [Call]()
            let b = bridge(), p = pipeline("always", healthy)
            b.shortestCall = 0.3
            b.onCall = { calls.append($0) }
            for (app, seconds) in [("Zoom", 1.0), (nil, 1.0), ("Teams", 1.0), (nil, 1.0)] {
                let end = Date().addingTimeInterval(seconds)
                while Date() < end { b.reconcile(p, enabled: true, needed: true, app: app); try? await Task.sleep(for: .milliseconds(50)) }
            }
            b.stop("Off")
            expect(calls.map(\.app) == ["Zoom", "Teams"] && calls.allSatisfy { $0.ended.timeIntervalSince($0.began) < 1.2 },
                   "without auto-detect, two calls stay two calls")
        }
        do {
            var calls = [Call]()
            let b = bridge(), flag = dir.appendingPathComponent("fixed3").path
            let p = pipeline("late", "[ -f '\(flag)' ] || exit 1; " + healthy)
            b.shortestCall = 0.3
            b.onCall = { calls.append($0) }
            var shown = [String]()
            _ = await drive(b, p, seconds: 1.5) { if shown.last != b.status { shown.append(b.status) }; return false }
            expect(!shown.contains("Couldn’t start audio") && shown.last == "Not cleaned: engine problem", "a fallback that works shows no failure first")
            FileManager.default.createFile(atPath: flag, contents: nil)
            _ = await drive(b, p, seconds: 4) { b.running && !b.bypass }
            _ = await drive(b, p, seconds: 0.5)
            b.shutdown()
            let time = calls.first?.uncleaned ?? 0
            expect(calls.count == 1 && time > 1 && time < 3.5 && calls.first?.why == "the engine did not start", "quitting in a call still reports it, with the time without cleaning")
            expect(b.starts == 2, "engine starts are counted for diagnostics")
        }
        do {
            var calls = [Call]()
            let b = bridge(), p = pipeline("unplugged", healthy)
            b.shortestCall = 0.3
            b.onCall = { calls.append($0) }
            _ = await drive(b, p, seconds: 1)
            for blocked in [true, false] {
                let end = Date().addingTimeInterval(1)
                while Date() < end { b.stop("Disconnected", blocked: blocked); try? await Task.sleep(for: .milliseconds(50)) }
            }
            let length = calls.first.map { $0.ended.timeIntervalSince($0.began) } ?? 0
            expect(calls.count == 1 && length > 1.7 && length < 2.4, "a call that ends while its device is unplugged is still closed")
        }
        do {
            var calls = [Call]()
            let b = bridge(), p = pipeline("never", "echo '\(metric.replacingOccurrences(of: "\"inRms\":0.1", with: "\"inRms\":0"))' >&2; exit 1")
            b.shortestCall = 0.3
            b.onCall = { calls.append($0) }
            _ = await drive(b, p, seconds: 1)
            expect(b.call.map { ($0.muted ?? 9) == 0 } == true && b.soundless == false, "sound that passes without an engine is not silence")
            _ = await drive(b, p, needed: false, seconds: 2) { !b.running }
            let call = calls.first
            expect(call.map { ($0.uncleaned ?? 9) <= $0.ended.timeIntervalSince($0.began) } == true, "time without cleaning is never longer than the call")
        }
        do {
            var calls = [Call]()
            let b = bridge(), two = ["one", "two"].map { name in
                let p = pipeline(name, healthy)
                return Pipeline(command: p.command, signalBypass: true, accent: false, device: name, virtualUID: "test")
            }
            b.shortestCall = 0.3
            b.onCall = { calls.append($0) }
            for i in 0..<10 { _ = await drive(b, two[i % 2], seconds: 0.15) }
            let up = await drive(b, two[1], seconds: 4) { b.running && !b.bypass }
            _ = await drive(b, two[1], seconds: 0.5)
            let left = (starts("one") + starts("two")).filter(alive)
            expect(up && left == [b.pid], "after ten fast microphone changes one engine runs")
            _ = await drive(b, two[1], needed: false, seconds: 2) { !b.running }
            expect(calls.count == 1 && calls.first?.moved == 9 && calls.first?.mic == "two" && calls.first?.mics == ["one", "two"], "ten microphones in one call stay one call")
        }
        do {
            let b = bridge(), p = pipeline("deaf", "trap '' TERM; for i in $(seq 20); do echo '\(metric)' >&2; sleep 0.05; done; while :; do sleep 0.1; done")
            _ = await drive(b, p, seconds: 6) { starts("deaf").count >= 2 }
            let pids = starts("deaf")
            expect(pids.count >= 2 && !alive(pids[0]), "a stalled engine is gone before the next one opens the microphone")
            b.shutdown()
        }
        do {
            let b = bridge(), p = pipeline("healthy", healthy)
            expect(await drive(b, p, seconds: 5) { b.running && b.status == "Active · Meet" }, "healthy helper becomes active")
            _ = await drive(b, p, seconds: 2)
            expect(starts("healthy").count == 1, "healthy helper is never restarted")
            _ = await drive(b, p, needed: false, seconds: 1) { !b.running }
            expect(!b.running && b.status == "Waiting for call", "helper stops after the call ends")
        }
        do {
            let b = bridge(), p = pipeline("hang", "for i in 1 2 3 4 5; do echo '\(metric)' >&2; sleep 0.05; done; exec sleep 60")
            expect(await drive(b, p, seconds: 6) { starts("hang").count >= 2 }, "helper that hangs mid-call is replaced")
            b.stop("Off")
        }
        do {
            let b = bridge(), p = pipeline("crash", "for i in $(seq 20); do echo '\(metric)' >&2; sleep 0.05; done; exit 3")
            _ = await drive(b, p, seconds: 5) { b.running }
            _ = await drive(b, p, seconds: 5) { !b.running }
            expect(b.error == nil && b.status == "Reconnecting…", "a quick restart is not shown as an error")
            let lost = Date()
            expect(await drive(b, p, seconds: 5) { starts("crash").count >= 2 } && -lost.timeIntervalSinceNow < 1,
                   "helper that dies mid-call is restarted at once")
            b.stop("Off")
        }
        do {
            FakeCapture.opened = 0
            // The first engine dies after a second; the next one needs a while before it is ready.
            let flag = dir.appendingPathComponent("died").path
            let p = pipeline("gap", "[ -f '\(flag)' ] && sleep 0.5; touch '\(flag)'; for i in $(seq 20); do echo '\(metric)' >&2; sleep 0.05; done; [ $(wc -l < '\(dir.path)/gap.starts') -gt 1 ] || exit 3; " + healthy)
            let b = bridge()
            _ = await drive(b, p, seconds: 5) { b.running }
            _ = await drive(b, p, seconds: 5) { FakeCapture.open == 1 || starts("gap").count >= 2 }
            let lost = Date()
            var shown = Set<String>(), errors = 0
            expect(await drive(b, p, seconds: 1) { b.running && b.bypass } && -lost.timeIntervalSinceNow < 0.3, "sound passes while a dead engine is replaced")
            expect(await drive(b, p, seconds: 5) { if b.bypass { shown.insert(b.status) }; errors += b.error == nil ? 0 : 1; return b.running && !b.bypass }
                   && errors == 0 && shown == ["Reconnecting…"], "the short bridge is not shown as an engine problem")
            expect(FakeCapture.open == 0 && FakeCapture.opened == 1 && starts("gap").count == 2, "the new engine takes over from the bridge")
            b.stop("Off")
        }
        do {
            FakeCapture.works = false
            let p = pipeline("nobridge", "for i in $(seq 20); do echo '\(metric)' >&2; sleep 0.05; done; [ $(wc -l < '\(dir.path)/nobridge.starts') -gt 1 ] || exit 3; " + healthy)
            let b = bridge()
            _ = await drive(b, p, seconds: 5) { b.running }
            var errors = 0
            expect(await drive(b, p, seconds: 5) { errors += b.error == nil ? 0 : 1; return starts("nobridge").count >= 2 && b.running } && errors == 0,
                   "a bridge that cannot open does not delay the new engine")
            FakeCapture.works = true
            FakeCapture.opened = 0
            b.stop("Off")
            let c = bridge(), q = pipeline("preview", "for i in $(seq 20); do echo '\(metric)' >&2; sleep 0.05; done; exit 3")
            for _ in 0..<30 { c.reconcile(q, enabled: true, needed: true, app: "Mic preview"); try? await Task.sleep(for: .milliseconds(50)) }
            c.stop("Off")
            expect(FakeCapture.opened == 0, "a mic preview gets no bridge")
        }
        do {
            FakeCapture.opened = 0
            let made = pipeline("voice", "echo 'Standstill: the noise engine paused for 40 ms' >&2; sleep 1.6; " + healthy)
            let p = Pipeline(command: made.command, signalBypass: true, accent: true, device: "test", virtualUID: "test")
            let b = bridge()
            expect(await drive(b, p, seconds: 1.4) { b.running && b.bypass && b.status == "Loading voice model…" && b.loading } && b.error == nil, "sound passes while a voice model loads")
            expect(b.why == "the voice model was loading" && b.log.last?.contains("40 ms") == true, "the reason and engine pauses are noted")
            expect(await drive(b, p, seconds: 4) { b.running && !b.bypass && !b.loading } && FakeCapture.open == 0 && FakeCapture.opened == 1 && starts("voice").count == 1, "the voice model takes over when it is ready")
            b.stop("Off")
        }
        do {
            let b = bridge(), p = pipeline("broken", "echo 'Error: no device' >&2; exit 1")
            _ = await drive(b, p, seconds: 1.5)
            expect(starts("broken").count == 1 && b.error == "Error: no device", "helper that never starts backs off and shows its error")
            expect(b.log.last?.hasSuffix("Error: no device") == true, "engine messages are kept for diagnostics")
            b.retryNow()
            expect(await drive(b, p, seconds: 1.5) { starts("broken").count == 2 }, "a device change retries at once")
            b.stop("Off")
        }
        do {
            let b = bridge()
            let p = pipeline("bypass", "a='\(metric)'; b='\(bypassed)'; m=$a; trap 'm=$b' USR1; trap 'm=$a' USR2; while :; do echo \"$m\" >&2; sleep 0.05; done")
            _ = await drive(b, p, seconds: 5) { b.running }
            expect(await drive(b, p, enabled: false, seconds: 3) { b.bypass && b.status == "Passing sound through unchanged" }, "switching off passes sound through")
            expect(await drive(b, p, seconds: 3) { !b.bypass }, "switching on resumes cleaning")
            expect(starts("bypass").count == 1, "bypass switch keeps the same helper")
            b.stop("Off")
        }
        do {
            FakeCapture.opened = 0
            let b = bridge(), flag = dir.appendingPathComponent("fixed").path
            let p = pipeline("later", "[ -f '\(flag)' ] || { echo 'Error: bad model' >&2; exit 1; }; " + healthy)
            expect(await drive(b, p, seconds: 1.5) { b.running && b.bypass } && b.error == "Error: bad model"
                   && b.status == "Not cleaned: engine problem", "a noise engine that cannot start does not silence the call")
            FileManager.default.createFile(atPath: flag, contents: nil)
            var shown = Set<String?>(), sound = true
            expect(await drive(b, p, seconds: 4) { shown.insert(b.status); sound = sound && b.running; return b.running && !b.bypass },
                   "cleaning returns when the engine works again")
            expect(sound && !shown.contains("Connecting…"), "sound continues through every new try")
            expect(b.error == nil && FakeCapture.open == 0 && FakeCapture.opened == 1, "pass-through ends when cleaning starts")
            b.stop("Off")
        }
        do {
            let b = bridge(), p = pipeline("mute", "exec sleep 60")
            expect(await drive(b, p, seconds: 2) { b.running && b.bypass }, "sound passes while a slow engine starts")
            _ = await drive(b, p, needed: false, seconds: 1) { !b.running }
            expect(!b.running && FakeCapture.open == 0, "the call end closes the pass-through")
        }
        do {
            FakeCapture.works = false
            let b = bridge(), p = pipeline("nothing", "echo 'Error: no device' >&2; exit 1")
            _ = await drive(b, p, seconds: 1)
            expect(!b.running && b.error == "Error: no device", "the engine's own error stays when pass-through fails too")
            FakeCapture.works = true
            FakeCapture.opened = 0
            for _ in 0..<20 { b.reconcile(p, enabled: true, needed: true, app: "Mic preview"); try? await Task.sleep(for: .milliseconds(50)) }
            b.stop("Off")
            expect(FakeCapture.opened == 0, "a mic preview never falls back")
        }
        do {
            let b = bridge(), p = pipeline("stuck", "exec sleep 60")
            _ = await drive(b, p, seconds: 2) { b.running }
            FakeCapture.works = false
            FakeCapture.broken = true
            expect(await drive(b, p, seconds: 1) { !b.running }, "lost pass-through is not shown as running")
            expect(await drive(b, p, seconds: 8) { starts("stuck").count >= 2 }, "a stuck engine is replaced even when pass-through fails too")
            FakeCapture.works = true
            FakeCapture.broken = false
            b.stop("Off")
        }
        do {
            FakeCapture.works = false
            let b = bridge(), p = pipeline("slow", "sleep 1.5; " + healthy)
            _ = await drive(b, p, seconds: 1.3) { b.error != nil }
            FakeCapture.works = true
            expect(b.error != nil, "a failed pass-through is reported")
            expect(await drive(b, p, seconds: 5) { b.running && !b.bypass && b.error == nil }, "the report leaves when cleaning starts")
            b.stop("Off")
        }
        do {
            let b = bridge(), flag = dir.appendingPathComponent("fixed2").path
            let p = pipeline("off", "[ -f '\(flag)' ] || exit 1; sleep 0.3; while :; do echo '\(bypassed)' >&2; sleep 0.05; done")
            _ = await drive(b, p, seconds: 2) { b.running && b.bypass }
            FileManager.default.createFile(atPath: flag, contents: nil)
            let before = starts("off").count
            var shown = Set<String>()
            _ = await drive(b, p, enabled: false, seconds: 4) { shown.insert(b.status); return false }
            expect(starts("off").count == before + 1 && FakeCapture.open == 0, "switched off during a problem, one engine takes over")
            expect(!shown.contains("Connecting…") && b.status == "Passing sound through unchanged", "the state stays readable meanwhile")
            b.stop("Off")
        }
        do {
            let b = bridge(), p = pipeline("stubborn", "trap '' TERM; " + healthy)
            _ = await drive(b, p, seconds: 5) { b.running }
            let pid = starts("stubborn")[0]
            b.shutdown()
            expect(!alive(pid), "quit leaves no helper that ignores SIGTERM")
        }
        do {
            let result = await runCaptured("/bin/bash", ["-c", "head -c 300000 /dev/zero | tr '\\0' 'x'; echo; echo last line"], root: dir.path)
            expect(result.code == 0 && result.lastLine == "last line", "large command output does not block")
            var lines = [String]()
            let live = await runCaptured("/bin/bash", ["-c", "echo one; sleep 0.2; echo two"], root: dir.path) { lines.append($0) }
            expect(lines == ["one", "two"] && live.lastLine == "two", "output lines arrive while the command runs")
        }
        try? FileManager.default.removeItem(at: dir)  // exit() runs no defer
        exit(failures == 0 ? 0 : 1)
    }
}
