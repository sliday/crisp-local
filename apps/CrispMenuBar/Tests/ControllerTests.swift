// The app controller with an empty home folder and no engines. It opens no audio device.
import AppKit
import SwiftUI

@main
@MainActor
struct ControllerTests {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        precondition(NSHomeDirectory() != "/Users/" + NSUserName(), "needs its own home folder")
        let c = CrispController()
        precondition(c.filesMissing && c.settings == { var s = AudioSettings(); c.resolved(.mic).map { s.adopt(mic: $0.uid) }; c.resolved(.speaker).map { s.adopt(speaker: $0.uid) }; return s }())

        for side in Side.allCases {
            func strength() -> Double { side == .mic ? c.settings.micMix.strength : c.settings.speakerMix.strength }
            precondition(!c.canUndo(side))
            if side == .mic { c.settings.micMix.strength = 40 } else { c.settings.speakerMix.strength = 40 }
            c.resetMix(side)
            precondition(strength() == 100 && c.canUndo(side))
            c.undoReset(side)
            precondition(strength() == 40 && !c.canUndo(side))
            c.undoReset(side)
            precondition(strength() == 40, "a second undo changes nothing")
        }

        let before = c.settings
        var other = AudioSettings()
        other.micMix.strength = 70
        other.autoDetect = false
        try c.load(JSONEncoder().encode(other))
        precondition(c.settings.micMix.strength == 70 && !c.settings.autoDetect && c.beforeImport == before)
        precondition(c.settings.changes(from: before) == ["Auto-detect", "Microphone Noise Reduction", "Speaker Noise Reduction"] && before.changes(from: before).isEmpty)
        precondition(CrispController.imported([]).hasPrefix("This file") && CrispController.imported(["A", "B", "C", "D"]).hasPrefix("Changed: A, B, C, D. "))
        precondition(CrispController.imported(["A", "B", "C", "D", "E"]).hasPrefix("Changed: A, B, C and 2 more. "))
        precondition(CrispController.exported([]) == "Settings saved." && CrispController.exported(["A", "B"]).hasSuffix("of A, B."))
        var tuned = AudioSettings()
        tuned.adopt(mic: "a"); tuned.adopt(mic: "b"); tuned.adopt(speaker: "s")
        precondition(tuned.tuned == ["a", "b", "s"])
        c.settings.micUID = "chosen-later"
        c.undoImport()
        precondition(c.settings.micMix.strength == 40 && c.settings.autoDetect && c.beforeImport == nil)
        precondition(c.settings.micUID == "chosen-later", "a device chosen after the import stays")
        precondition(c.missing(.mic) == "Disconnected. Choose a device.")
        precondition((try? c.load(Data("{}".utf8))) == nil && c.beforeImport == nil)

        c.setQuietApps(["Zoom"])
        precondition(CrispController().quietApps == ["Zoom"], "a hidden hint stays hidden after a restart")
        c.setQuietApps([])
        precondition(CrispController().quietApps.isEmpty)

        let prefs = SelfTest.prefsFile
        try FileManager.default.createDirectory(at: prefs.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"mic":{"uid":"x","name":"USB Mic"}}"#.utf8).write(to: prefs)
        let unplugged = CrispController()
        precondition(unplugged.resolved(.mic) == nil && unplugged.missing(.mic) == "USB Mic is disconnected")
        precondition(unplugged.choices(.mic).count == unplugged.snapshot.eligibleMics.count && unplugged.currentCall == nil)
        if let real = unplugged.snapshot.eligibleMics.last {
            unplugged.settings.micUID = real.uid
            precondition(unplugged.lastBanner == nil, "another device is not the old one back")
            unplugged.settings.micUID = "x"
            precondition(unplugged.choices(.mic).first?.uid == real.uid, "the last used device comes first")
            let own = unplugged.snapshot.eligibleMics.contains { $0.transportBadge == "Built-in" }
            precondition((unplugged.standIn(.mic) != nil) == own)
            unplugged.settings.micUID = "auto"
            precondition(unplugged.standIn(.mic) == nil)
            // A stand-in works until your own device is there, also after a restart of Crisp.
            unplugged.lend(.mic, "other", insteadOf: "not-here")
            precondition(unplugged.settings.micUID == "other")
            precondition(unplugged.waitingFor(.mic) == nil, "no name is known")
            unplugged.lend(.mic, "second", insteadOf: real.uid)
            precondition(unplugged.settings.micUID == "second" && unplugged.waitingFor(.mic) == real.name, "a loose plug does not count yet")
            unplugged.settings.micUID = "auto"
            CrispController.steady = 0
            unplugged.lend(.mic, "second", insteadOf: real.uid)
            precondition(unplugged.settings.micUID == real.uid && unplugged.lastBanner?.hasSuffix("Crisp uses it.") == true)
            unplugged.lastBanner = nil
            unplugged.settings.micUID = "other"
            precondition(unplugged.settings.micUID == "other", "it goes back only once")
            unplugged.lend(.mic, "other", insteadOf: "not-here")
            unplugged.settings.micUID = "third"
            precondition(UserDefaults.standard.stringArray(forKey: "standInMicrophone") == nil, "your own choice ends it")
            UserDefaults.standard.set([real.uid, "x"], forKey: "standInMicrophone")
            precondition(CrispController().settings.micUID == real.uid)
            unplugged.settings.micUID = "auto"
        }
        // Settings of other devices: copy them here, forget them. Their names stay after a restart.
        let many = CrispController()
        many.settings.micUID = "none"
        many.settings.adopt(mic: "one"); many.settings.micMix = Mix(strength: 40, focus: false, agc: true)
        many.settings.adopt(mic: "two"); many.settings.micMix = Mix()
        precondition(many.settings.others(.mic)["one"]?.summary(.mic) == "Light, no Voice Focus" && many.settings.others(.mic)["two"] == nil)
        many.useMix(.mic, of: "one")
        precondition(many.settings.micMix.strength == 40)
        many.forgetMix(.mic, of: "one")
        precondition(many.settings.others(.mic)["one"] == nil && many.settings.micMix.strength == 40)
        many.undoForget(.mic)
        precondition(many.settings.others(.mic)["one"]?.strength == 40 && many.forgotten[.mic] == nil, "Forget can be undone")
        many.forgetMix(.mic, of: "one")
        many.settings.adopt(mic: "one"); many.settings.micMix.strength = 70; many.settings.adopt(mic: "two")
        many.undoForget(.mic)
        precondition(many.settings.others(.mic)["one"]?.strength == 70, "newer settings stay")
        UserDefaults.standard.set(["old": "Old Mic"], forKey: "deviceNames")
        precondition(CrispController().name("old") == "Old Mic" && many.name("never") == "Unknown device")

        // Trouble that began before you turned notifications on still gives one.
        var sent = [String](), now = Date()
        CallAlert.deliver = { _, title, text in sent.append(title + ": " + text) }
        for _ in 0..<5 { many.tell(.mic, .silent, "USB Mic is disconnected", inCall: true, at: now); now += 2 }
        precondition(sent.isEmpty && !many.alerts)
        many.setAlerts(true)
        for _ in 0..<5 { many.tell(.mic, .silent, "USB Mic is disconnected", inCall: true, at: now); now += 2 }
        precondition(sent == ["Callers do not hear you: USB Mic is disconnected. Open Crisp to choose another device."], "\(sent)")
        RunLoop.main.run(until: Date() + 0.2)
        precondition(many.alerts && many.alertsBlocked && sent.count == 1, "without permission Settings says so, and no sample is sent")
        let restarted = CrispController()
        precondition(UserDefaults.standard.bool(forKey: "callAlertsBlocked") && restarted.alertsBlocked)
        RunLoop.main.run(until: Date() + 0.2)
        precondition(!restarted.alertsBlocked && !UserDefaults.standard.bool(forKey: "callAlertsBlocked"), "allowed while Crisp was closed: the start of Crisp corrects it")
        many.checkAlerts()
        RunLoop.main.run(until: Date() + 0.2)
        for _ in 0..<5 { many.tell(.mic, .silent, "USB Mic is disconnected", inCall: true, at: now); now += 2 }
        precondition(!many.alertsBlocked && sent.count == 2, "a notification that macOS did not show comes when it is allowed")
        for _ in 0..<5 { many.tell(.mic, nil, "Active", inCall: true, at: now); now += 2 }
        precondition(sent.last == "Your microphone works again: The trouble in this call is over." && sent.count == 3, "\(sent)")
        many.setAlerts(false)
        precondition(!many.alertsBlocked)

        many.playSample("/no/such/sample.wav")
        precondition(many.playingSample == nil && !many.inCall, "a sample that cannot play shows no stop symbol")

        // Every short text fits in one line of the panel. Widths measured from the panel, 326 points wide.
        func width(_ text: String) -> CGFloat { (text as NSString).size(withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)]).width }
        let hour = Date(timeIntervalSinceNow: -4 * 3600 - 59 * 60)
        for text in [Studio.recording(8, 1), Studio.recording(8, 0), Studio.recording(8, 1, 9), "Loading model · 120s", "Processing · 120s", "Opening microphone…", "Test failed", "Cancelled"] {
            precondition(width(text) <= 166, "\(text) needs \(width(text)) points beside two buttons")
        }
        for text in [CallLabel.active(app: "Microsoft Teams", since: hour, silent: false), CallLabel.active(app: nil, since: nil, silent: true), CallLabel.active(app: nil, since: nil, silent: false, loud: true),
                     CallLabel.uncleaned(since: hour), CallLabel.uncleaned(since: nil), "Disconnected. Choose a device."] {
            precondition(width(text) <= 204, "\(text) needs \(width(text)) points beside the switch")
        }

        // The panel opens fast. The first layout is the slowest one.
        let began = Date()
        let panel = NSHostingView(rootView: CrispPopoverView(controller: unplugged))
        panel.frame.size = panel.fittingSize
        panel.layoutSubtreeIfNeeded()
        let time = Date().timeIntervalSince(began)
        precondition(panel.frame.height > 200 && time < 1, "the panel needs \(time) s")
        print(String(format: "PASS the panel is laid out in %.0f ms", time * 1000))

        func memory() -> Double {
            var info = task_vm_info_data_t(), count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
            _ = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) } }
            return Double(info.phys_footprint) / 1_048_576
        }
        func open(_ times: Int) {
            for _ in 0..<times { autoreleasepool { let view = NSHostingView(rootView: CrispPopoverView(controller: unplugged)); view.frame.size = view.fittingSize; view.layoutSubtreeIfNeeded() } }
            RunLoop.main.run(until: Date() + 0.1)
        }
        open(10)
        let small = memory()
        open(40)
        let grown = memory() - small
        precondition(grown < 20, "40 openings of the panel need \(grown) MB more")
        print(String(format: "PASS 40 openings of the panel need %.1f MB more", grown))

        // Login can be faster than the drive with the engines. Without a device nothing can start in this test.
        let late = CrispController()
        late.settings.micUID = "none"
        late.settings.speakerUID = "none"
        let audio = URL(fileURLWithPath: SelfTest.root + "/audio")
        precondition(late.filesMissing && !FileManager.default.fileExists(atPath: audio.path))
        try FileManager.default.createDirectory(at: audio, withIntermediateDirectories: false)
        RunLoop.main.run(until: Date() + 2)
        let found = !late.filesMissing
        try FileManager.default.removeItem(at: audio)
        precondition(found && late.mic.pid == nil && late.speaker.pid == nil, "a drive that comes later is found")
        print("PASS a drive that is connected after login is found")
        print("PASS undo of a reset and an import, hidden hints, name of an unplugged device")
        exit(0)
    }
}
