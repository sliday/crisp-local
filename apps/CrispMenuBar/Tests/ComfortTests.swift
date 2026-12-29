// Offline checks for the small decisions behind the menu bar UI.
import Combine
import Foundation

@main
struct ComfortTests {
    static func session(_ dir: URL, _ name: String, _ json: String) throws {
        let folder = dir.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(json.utf8).write(to: folder.appendingPathComponent("session.json"), options: .atomic)
    }

    @MainActor
    static func main() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crisp-comfort-\(getpid())")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        var scanner = ReviewScanner()
        precondition(scanner.count(dir.appendingPathComponent("missing")) == 0)
        let sessions = dir.appendingPathComponent("sessions")
        try session(sessions, "a", #"{"state":"reviewed"}"#)
        try session(sessions, "b", #"{"state":"needs_attention","phase":"ingest"}"#)
        try session(sessions, "c", #"{"state":"needs_attention","phase":"review"}"#)
        try session(sessions, "d", "broken")
        precondition(scanner.count(sessions) == 2 && scanner.parsed == 4)
        precondition(scanner.count(sessions) == 2 && scanner.parsed == 4, "unchanged sessions are not read again")
        try session(sessions, "a", #"{"state":"archived"}"#)
        precondition(scanner.count(sessions) == 1 && scanner.parsed == 5, "a changed session is read once")
        try FileManager.default.removeItem(at: sessions.appendingPathComponent("b"))
        precondition(scanner.count(sessions) == 0)

        // The newest recording, in plain words.
        precondition(scanner.latest == nil, "a broken session file is not a recording")
        try session(sessions, "old", #"{"state":"ingested","title":"Old","createdAt":"2026-12-01T10:00:00.000Z"}"#)
        try session(sessions, "new", #"{"state":"processing","title":"Meet abc-defg-hij 2026-12-08T17:09:34.915Z","createdAt":"2026-12-08T17:09:34.917Z"}"#)
        _ = scanner.count(sessions)
        precondition(scanner.latest == Recording(id: "new", title: "Meet abc-defg-hij", state: "processing") && scanner.latest?.label == "Processing")
        try session(sessions, "new", #"{"state":"reviewed","title":"Meet x","libraryTitle":"Budget","createdAt":"2026-12-08T17:09:34.917Z"}"#)
        _ = scanner.count(sessions)
        precondition(scanner.latest?.title == "Budget" && scanner.latest?.label == "Review ready")

        precondition(scanner.recent(at: ISO8601DateFormatter().date(from: "2026-12-15T17:00:00Z")!)?.title == "Budget")
        precondition(scanner.recent(at: ISO8601DateFormatter().date(from: "2026-12-15T18:00:00Z")!) == nil, "a week later the line leaves")

        // A call finds the recording made during it.
        try session(sessions, "old", #"{"state":"ingested","title":"Old","createdAt":"2026-12-01T10:00:00.000Z","endedAt":"2026-12-01T10:30:00.000Z"}"#)
        _ = scanner.count(sessions)
        func call(_ from: String, _ to: String) -> Call { Call(began: ISO8601DateFormatter().date(from: from)!, ended: ISO8601DateFormatter().date(from: to)!, drops: 0) }
        precondition(scanner.during(call("2026-12-01T09:59:00Z", "2026-12-01T10:31:00Z"))?.title == "Old")
        precondition(scanner.during(call("2026-12-01T10:31:00Z", "2026-12-01T11:00:00Z")) == nil && scanner.during(call("2026-12-01T09:00:00Z", "2026-12-01T09:50:00Z")) == nil)

        precondition(FolderSize.bytes(dir.appendingPathComponent("missing")) == 0)
        let sized = dir.appendingPathComponent("sized/deep")
        try FileManager.default.createDirectory(at: sized, withIntermediateDirectories: true)
        try Data(count: 70_000).write(to: sized.appendingPathComponent("x"))
        precondition((70_000...90_000).contains(FolderSize.bytes(dir.appendingPathComponent("sized"))))

        precondition(SyncProgress.parse("Saving recording 2 of 7") == "2 of 7" && SyncProgress.parse("other 2 of 7") == nil)

        let plist = dir.appendingPathComponent("login.plist")
        precondition(LoginItem.target(plist) == nil)
        try PropertyListSerialization.data(fromPropertyList: ["ProgramArguments": ["/old/Crisp"]], format: .xml, options: 0).write(to: plist)
        precondition(LoginItem.target(plist) == "/old/Crisp")
        precondition(LoginItem.note("/old/Crisp") == "The app that login opens is gone: /old/Crisp. Turn this on to use the copy you see.")
        precondition(LoginItem.note("/bin/ls") == "Login now opens another copy: /bin/ls. Turn this on to use the copy you see.")

        let t = Date()
        var watch = SilenceWatch()
        precondition(!watch.silent(at: t))
        watch.hear(0, at: t)
        watch.hear(0, at: t.addingTimeInterval(5))
        precondition(!watch.silent(at: t.addingTimeInterval(7.9)) && watch.silent(at: t.addingTimeInterval(8)))
        watch.hear(0.0001, at: t.addingTimeInterval(9))
        precondition(!watch.silent(at: t.addingTimeInterval(20)), "a quiet room is not a muted microphone")

        var mute = SilenceWatch()
        mute.hear(0, at: t.addingTimeInterval(-90))
        mute.begin(at: t)  // silence before the call does not count
        for (second, level) in [(5.0, 0.1), (10, 0), (15, 0.1), (20, 0), (80, 0), (90, 0.1), (100, 0)] { mute.hear(level, at: t.addingTimeInterval(second)) }
        precondition(mute.total(at: t.addingTimeInterval(105)) == 70 && mute.total(at: t.addingTimeInterval(110)) == 80)
        mute.reset(at: t.addingTimeInterval(110))
        precondition(mute.total(at: t.addingTimeInterval(200)) == 80, "a new engine keeps the count")

        func label(_ s: Double, app: String? = "Zoom", silent: Bool = false) -> String {
            CallLabel.active(app: app, since: t, silent: silent, now: t.addingTimeInterval(s))
        }
        precondition(label(59) == "Active · Zoom" && label(60) == "Active · Zoom · 1 min")
        precondition(label(3720) == "Active · Zoom · 1 h 2 min" && label(600, app: nil) == "Active")
        precondition(label(60, silent: true).hasPrefix("No sound"))

        precondition(CallLabel.uncleaned(since: t, now: t.addingTimeInterval(59)) == "Not cleaned: engine problem")
        precondition(CallLabel.uncleaned(since: t, now: t.addingTimeInterval(185)) == "Not cleaned for 3 min")

        precondition(DeviceName.short("MacBook Pro Microphone") == "MacBook Pro" && DeviceName.short("MacBook Pro Speakers") == "MacBook Pro")
        precondition(DeviceName.short("Microphone") == "Microphone" && DeviceName.short("AirPods Pro") == "AirPods Pro")

        var drops = DropCount()
        drops.hear("DF3 live |  0.60 ms/10ms | LSNR  +5.1 dB | bypass=0 agc=1 | in_over=1 out_under=2")
        drops.hear("DF3 live | in_over=1 out_under=4")
        drops.hear("other line")
        precondition(drops.total == 5)
        drops.restart()  // a new engine counts from zero
        drops.hear("DF3 live | in_over=0 out_under=1")
        precondition(drops.total == 6)
        drops.hear("DF3 live | in_over=0 out_under=1 | max=7.25")
        drops.hear("DF3 live | in_over=0 out_under=1 | max=2.10")
        precondition(drops.slowest == 7.25)
        drops.begin()    // the next call, same engine
        drops.hear("DF3 live | in_over=0 out_under=1")
        precondition(drops.total == 0)

        // Both sides of one call make one line. Ten calls stay.
        let calls = dir.appendingPathComponent("calls.json")
        func call(_ start: Double, _ minutes: Double, removed: Int? = nil, drops: Int = 0, app: String? = "Zoom") -> Call {
            Call(began: t.addingTimeInterval(start * 60), ended: t.addingTimeInterval((start + minutes) * 60), app: app, removed: removed, drops: drops)
        }
        var history = CallLog(file: calls)
        history.add(call(0, 30, removed: nil, drops: 1, app: nil))
        history.add(call(1, 31, removed: 20, drops: 2))
        precondition(history.calls == [call(0, 32, removed: 20, drops: 3)])
        precondition(call(0, 180, drops: 39).hourly == 13 && call(0, 180, drops: 39).line.contains("13 dropouts an hour"))
        precondition(call(0, 59, drops: 9).hourly == nil && call(0, 60).hourly == nil)
        precondition(history.calls[0].summary == "Zoom · 32 min · −20 dB noise · 3 dropouts" && call(0, 1).summary == "Zoom · 1 min")
        history.clear()
        for part in [call(0, 10, drops: 1), call(15, 10, drops: 1), call(0, 30)] { history.add(part) }
        precondition(history.calls == [call(0, 30, drops: 2)], "a microphone change in a call does not split it")
        var rough = call(0, 30)
        precondition(!rough.rough)
        rough.drops = 3
        precondition(!rough.rough, "a few lost blocks are not audible trouble")
        rough.uncleaned = 45
        precondition(rough.rough && rough.summary == "Zoom · 30 min · 3 dropouts · 45 s not cleaned")
        rough.uncleaned = 200
        precondition(rough.summary.hasSuffix("3 min not cleaned"))
        rough.why = "the engine started slowly"
        rough.removed = 20
        precondition(rough.spoken == "Rough call, Zoom, 30 min, 20 decibels less noise, 3 dropouts, 3 min not cleaned", rough.spoken)
        precondition(rough.line.hasSuffix("3 min not cleaned (the engine started slowly)") && rough.line.contains(" UTC · Zoom"), rough.line)
        rough.why = nil; rough.mic = "USB Mic"; rough.slowest = 7.25
        precondition(rough.line.hasSuffix("not cleaned · USB Mic · slowest block 7.2 ms") || rough.line.hasSuffix("7.3 ms"), rough.line)
        precondition(!rough.tight)
        rough.slowest = 8.6
        precondition(rough.tight && rough.line.hasSuffix("slowest block 8.6 ms of 10"), rough.line)
        rough.moved = 2; rough.muted = 200
        precondition(rough.micNotes == "USB Mic, changed 2 times, no sound for 3 min" && rough.line.contains(" · USB Mic, changed 2 times"), rough.micNotes)
        rough.mics = ["USB Mic"]
        precondition(rough.micNotes.hasPrefix("USB Mic, changed"))
        rough.mics = ["AirPods", "USB Mic"]
        precondition(rough.micNotes.hasPrefix("AirPods and USB Mic, changed 2 times"), rough.micNotes)
        precondition(rough.joined(call(0, 5)).mics == rough.mics && call(0, 5).joined(rough).mics == rough.mics)
        rough.mics = nil
        rough.moved = 0; rough.muted = 20
        precondition(rough.micNotes == "USB Mic")
        precondition(LastUsed.add("b", to: ["a", "b", "c", "d", "e", "f"]) == ["b", "a", "c", "d", "e"])
        precondition(LastUsed.sort(["x", "a", "b"], by: ["b", "gone", "a"]) { $0 } == ["b", "a", "x"])
        for (name, value) in Strength.presets { precondition(Strength.label(value) == name) }
        precondition(Strength.note(100) == nil && Strength.note(40) == "Light cleaning")
        precondition(Spoken.text("Waiting for call") == "Waiting for call")
        let old = #"[{"began":0,"ended":60,"drops":0}]"#
        precondition((try? JSONDecoder().decode([Call].self, from: Data(old.utf8)))?.first?.uncleaned == nil)
        precondition(CallLog.overview([call(0, 30)]) == nil)
        precondition(CallLog.overview([call(0, 1.75), call(9, 1.75)]) == "2 calls · 3 min", "seconds count too")
        precondition(CallLog.overview([call(0, 30, removed: 20), call(40, 45, removed: 31, drops: 25), call(90, 5)]) == "3 calls · 1 h 20 min · −26 dB noise on average · 1 rough")
        let left = CGRect(x: 0, y: 0, width: 1000, height: 800), right = left.offsetBy(dx: 1000, dy: 0), window = CGRect(x: 100, y: 100, width: 600, height: 560)
        precondition(WindowPlace.origin(window, on: left) == nil && WindowPlace.origin(window, on: right) == CGPoint(x: 1200, y: 120))
        for i in 1...11 { history.add(call(Double(i) * 100, 5)) }
        precondition(history.calls.count == 10 && history.calls[0].began == t.addingTimeInterval(66_000), "newest first")
        precondition(CallLog(file: calls).calls.count == 10)
        precondition((try? FileManager.default.attributesOfItem(atPath: calls.path))?[.posixPermissions] as? Int == 0o600)
        history.clear()
        precondition(history.calls.isEmpty && CallLog(file: calls).calls.isEmpty && !FileManager.default.fileExists(atPath: calls.path))

        precondition(MenuState(running: [false, false], bypass: [false, false], problem: [false, false]) == .idle)
        precondition(MenuState(running: [true, true], bypass: [true, false], problem: [false, false]) == .active)
        precondition(MenuState(running: [true, false], bypass: [true, false], problem: [false, false]) == .bypass)
        precondition(MenuState(running: [true, true], bypass: [false, false], problem: [false, true]) == .problem)

        precondition(CallApp.name("com.google.Chrome.helper") == "Google Chrome" && CallApp.name("us.zoom.xos") == "Zoom")
        precondition(CallApp.name("com.apple.VoiceMemos") == nil && CallApp.name("") == nil)

        precondition(EngineError.plain("Audio engine exited (3).").contains("starts it again"))
        precondition(EngineError.plain("Failed to open input stream on X: busy").contains("did not open"))
        precondition(EngineError.plain("odd new problem") == "odd new problem")

        precondition(CallLabel.active(app: "Zoom", since: t, silent: false, loud: true, now: t).hasPrefix("Too loud"))
        precondition(MenuState(running: [false, false], bypass: [false, false], problem: [false, false], cleaning: false) == .bypass)
        precondition(Strength.label(20) == "Light" && Strength.label(60) == "Balanced" && Strength.label(100) == "Full")

        func frame(_ input: Double, _ output: Double, snr: Double = -5, bypass: Bool = false, peak: Double? = nil) -> Metric {
            Metric(inRms: input, outRms: output, lsnr: snr, bypass: bypass, inBands: nil, outBands: nil, inPeak: peak)
        }
        var stats = CallStats()
        for _ in 0..<19 { stats.hear(frame(0.1, 0.01)) }
        precondition(stats.removed == nil, "too little noise to judge")
        stats.hear(frame(0.1, 0.01))
        precondition(stats.removed == 20)
        for _ in 0..<50 { stats.hear(frame(0.3, 0.3, snr: 20)); stats.hear(frame(0.1, 0.1, bypass: true)) }
        precondition(stats.removed == 20, "speech and pass-through are not noise")
        precondition(CallStats.summary(seconds: 59, removed: 20) == nil)
        precondition(CallStats.summary(seconds: 1920, removed: 20) == "Last call 32 min · −20 dB noise")
        precondition(CallStats.summary(seconds: 3720, removed: nil) == "Last call 1 h 2 min")

        precondition(MenuState.active.help(mic: 38, speaker: nil) == "Crisp, cleaning call audio\nMicrophone −38 dB noise")
        precondition(MenuState.active.help(mic: 38, speaker: 12) == "Crisp, cleaning call audio\nMicrophone −38 dB noise, speaker −12 dB noise")
        precondition(MenuState.active.help(mic: 38, speaker: nil, minutes: 62) == "Crisp, cleaning call audio · 1 h 2 min\nMicrophone −38 dB noise")
        precondition(MenuState.idle.help(mic: nil, speaker: nil) == "Crisp, waiting for a call")

        // One second of noise, then one second of speech over it. Only the quiet part counts.
        var seed: UInt64 = 7
        func random() -> Float { seed = seed &* 6364136223846793005 &+ 1; return Float(seed >> 40) / 8_388_608 - 1 }
        let noise = (0..<96_000).map { _ in random() * 0.01 }
        let speech = (0..<96_000).map { $0 < 48_000 ? Float(0) : sin(Float($0) * 0.05) * 0.5 }
        let before = zip(noise, speech).map { $0 + $1 }, after = zip(noise, speech).map { $0 * 0.1 + $1 }
        precondition(NoiseDrop.decibels(before, after, rate: 48_000) == 20)
        precondition(NoiseDrop.decibels(before, before, rate: 48_000) == nil, "nothing removed")
        precondition(NoiseDrop.decibels([], [], rate: 48_000) == nil)
        precondition(NoiseDrop.decibels(before, [Float](repeating: 0, count: 96_000), rate: 48_000) == 60, "full silence stays readable")
        precondition(NoiseDrop.decibels([Float](repeating: 0, count: 96_000), before, rate: 48_000) == nil, "a silent recording has no noise")

        precondition(!NoiseDrop.faint(before, rate: 48_000) && NoiseDrop.faint(before.map { $0 * 0.005 }, rate: 48_000), "a normal and a far voice")
        precondition(!NoiseDrop.faint([], rate: 48_000))
        precondition(NoiseDrop.loud(before.map { $0 * 3 }.map { max(-1, min(1, $0)) }, rate: 48_000) && !NoiseDrop.loud(before + [1, -1, 1], rate: 48_000), "a loud voice, not one bump")

        var trouble = TroubleWatch()
        func later(_ s: Double) -> Date { t.addingTimeInterval(s) }
        precondition(trouble.hear(.uncleaned, inCall: true, at: t) == nil && trouble.hear(nil, inCall: true, at: later(5)) == nil)
        precondition(trouble.hear(.uncleaned, inCall: true, at: later(6)) == nil && trouble.hear(.uncleaned, inCall: true, at: later(15)) == nil, "a short gap is no news")
        precondition(trouble.hear(.uncleaned, inCall: true, at: later(16)) == .uncleaned)
        precondition(trouble.hear(.silent, inCall: true, at: later(17)) == nil && trouble.hear(.silent, inCall: true, at: later(60)) == nil, "one notification for each call")
        var fixed = TroubleWatch()
        precondition(fixed.hear(.silent, inCall: true, at: t) == nil && fixed.hear(.silent, inCall: true, at: later(3)) == .silent)
        precondition(fixed.hear(nil, inCall: true, at: later(4)) == nil && fixed.hear(.silent, inCall: true, at: later(8)) == nil && fixed.hear(nil, inCall: true, at: later(9)) == nil && fixed.hear(nil, inCall: true, at: later(13)) == nil, "a loose plug is not the end")
        precondition(fixed.hear(nil, inCall: true, at: later(14)) == .over && fixed.hear(nil, inCall: true, at: later(30)) == nil && fixed.hear(.silent, inCall: true, at: later(40)) == nil)
        var well = TroubleWatch()
        precondition(well.hear(nil, inCall: true, at: t) == nil && well.hear(nil, inCall: true, at: later(60)) == nil, "no trouble, no end")
        precondition(trouble.hear(.silent, inCall: false, at: later(61)) == nil && trouble.hear(.silent, inCall: true, at: later(62)) == nil)
        precondition(trouble.hear(.silent, inCall: true, at: later(65)) == .silent)
        precondition(CallLabel.day(Date()).hasPrefix("Today, ") && CallLabel.day(Date().addingTimeInterval(-10 * 86_400)).contains("day") == false)
        precondition(CallLabel.day(Calendar.current.date(byAdding: .day, value: -1, to: Date())!).hasPrefix("Yesterday, "))

        var clip = ClipWatch()
        clip.hear(1, at: t); clip.hear(1, at: t.addingTimeInterval(1))
        precondition(!clip.loud(at: t.addingTimeInterval(1)), "two peaks can be a knock on the desk")
        clip.hear(1, at: t.addingTimeInterval(2))
        precondition(clip.loud(at: t.addingTimeInterval(2)) && !clip.loud(at: t.addingTimeInterval(9)))

        // Closed panel: one report in four, but a switch arrives at once and no peak is lost.
        var thin = MetricThinner()
        let kept = (0..<9).map { thin.pass(frame(0.1, 0.1, peak: $0 == 2 ? 1 : 0.2), visible: false) }
        precondition(kept.map { $0 != nil } == [true, false, false, false, true, false, false, false, true])
        precondition(kept[4]?.inPeak == 1 && kept[8]?.inPeak == 0.2)
        precondition(thin.pass(frame(0.1, 0.1, bypass: true), visible: false) != nil)
        precondition(thin.pass(frame(0.1, 0.1, bypass: true), visible: true) != nil)
        precondition(Metric.parse(#"METRIC {"inRms":0.1,"outRms":0.1,"bypass":false,"inPeak":0.5}"#)?.inPeak == 0.5)

        let source = dir.appendingPathComponent("a.swift"), built = dir.appendingPathComponent("built")
        try Data().write(to: built); try Data().write(to: source)
        try FileManager.default.setAttributes([.modificationDate: t.addingTimeInterval(-60)], ofItemAtPath: source.path)
        precondition(!Freshness.newer(sources: dir, than: built))
        try FileManager.default.setAttributes([.modificationDate: t.addingTimeInterval(60)], ofItemAtPath: source.path)
        precondition(Freshness.newer(sources: dir, than: built))

        // The spectrum keeps its history while the panel is closed but redraws nothing.
        let spectrum = Spectrum()
        var redraws = 0
        let watchRedraws = spectrum.objectWillChange.sink { redraws += 1 }
        let metric = Metric(inRms: 0.1, outRms: 0.05, lsnr: 10, bypass: false, inBands: nil, outBands: nil)
        Spectrum.visible = false
        for i in 0..<20 { spectrum.feed(metric, at: t.addingTimeInterval(Double(i) * 0.05)) }
        precondition(redraws == 0 && spectrum.raster(input: true) != nil)
        Spectrum.visible = true
        spectrum.feed(metric, at: t.addingTimeInterval(1))
        precondition(redraws == 1)
        withExtendedLifetime(watchRedraws) {}
        print("PASS session scan, login item, silence, call label, menu state, call apps, hidden spectrum")
    }
}
