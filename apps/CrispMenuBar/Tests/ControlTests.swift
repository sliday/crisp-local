// The global shortcut and the Test Mic takes, with a fake engine. No sound is played or recorded.
import AppKit
import AVFoundation
import Carbon.HIToolbox

@main
@MainActor
struct ControlTests {
    static var failures = 0
    static func expect(_ ok: Bool, _ name: String) {
        print("\(ok ? "PASS" : "FAIL")  \(name)")
        if !ok { failures += 1 }
    }
    static func wait(_ seconds: Double, until done: () -> Bool = { false }) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end && !done() { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    }

    static func main() throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        NSApplication.shared.setActivationPolicy(.prohibited)

        var presses = 0
        if let key = HotKey({ presses += 1 }) {
            var event: EventRef?
            CreateEvent(nil, OSType(kEventClassKeyboard), UInt32(kEventHotKeyPressed), 0, 0, &event)
            SendEventToEventTarget(event, GetApplicationEventTarget())
            expect(presses == 1, "the global shortcut runs its action once")
            key.remove()
            let again = HotKey {}
            expect(again != nil, "the shortcut is free again after it is switched off")
            again?.remove()
        } else { print("SKIP  the global shortcut is in use by a running app") }

        let root = FileManager.default.temporaryDirectory.appendingPathComponent("crisp-control-\(getpid())")
        defer { try? FileManager.default.removeItem(at: root) }
        let engine = root.appendingPathComponent("audio/live-df/native/target/release/crisp-df-native"), take = root.appendingPathComponent("take")
        for folder in [engine.deletingLastPathComponent(), take] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        try """
        #!/bin/bash
        echo "$*" >> '\(root.path)/calls'
        while [ $# -gt 0 ]; do case "$1" in --input) in=$2;; --output) out=$2;; esac; shift; done
        [ ! -f '\(root.path)/slow' ] || { echo partial > "$out"; exec sleep 20; }
        cp "$in" "$out"
        """.write(to: engine, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: engine.path)
        let original = take.appendingPathComponent("original.wav")
        do {
            let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 48000)!
            buffer.frameLength = 48000
            try AVAudioFile(forWriting: original, settings: format.settings).write(from: buffer)
        }

        let studio = Studio(), engines = Engines(root: root.path)
        var settings = AudioSettings()
        studio.processTake(root: root.path, settings: settings, folder: take, duration: 7)
        wait(5) { !studio.busy }
        expect(studio.phase == .ready, "a take is processed")
        expect(!studio.changed(settings, engines), "same settings need no second test")
        settings.micMix.strength = 60
        expect(studio.changed(settings, engines), "new settings offer a second test")
        studio.retest(root: root.path, settings: settings)
        wait(5) { !studio.busy }
        let calls = try String(contentsOf: root.appendingPathComponent("calls"), encoding: .utf8).split(separator: "\n")
        expect(studio.phase == .ready && calls.count == 2 && calls[1].contains("--atten-lim 60 ") && !studio.changed(settings, engines),
               "a second test uses the same recording with the new settings")
        FileManager.default.createFile(atPath: root.appendingPathComponent("slow").path, contents: nil)
        settings.micMix.strength = 40
        let kept = studio.status
        studio.retest(root: root.path, settings: settings)
        let processed = take.appendingPathComponent("processed.wav")
        wait(1.5)
        studio.cancel()
        expect(studio.phase == .ready && studio.status == kept && studio.changed(settings, engines), "a cancelled second test keeps the finished take")
        expect((try? Data(contentsOf: processed)) == (try? Data(contentsOf: original)), "the finished take is not damaged")
        studio.play(.original, on: "no-such-device")
        wait(0.3)
        expect(studio.playing == nil && studio.error != nil, "a missing speaker gives an error, not the default speaker")
        // The same files after a restart of the app.
        let folder = root.appendingPathComponent("again"), test = folder.appendingPathComponent("studio-test")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: take, to: test)
        func date(_ name: String, _ ago: Double) { try! FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -ago)], ofItemAtPath: test.appendingPathComponent(name).path) }
        func restored() -> Studio { let s = Studio(); s.restore(folder); return s }
        date("original.wav", 60); date("processed.wav", 50)
        let last = restored()
        expect(last.phase == .ready && last.status.hasPrefix("Last test: ") && last.changed(settings, engines), "the last test is back after a restart and can be processed again")
        date("original.wav", 40)
        expect(restored().phase == .idle, "a processed take of an earlier recording is not shown")
        date("original.wav", 90_000); date("processed.wav", 89_000)
        expect(restored().phase == .idle, "a test from another day is not shown")
        expect(Studio.recording(2, 0) == "Recording 2.0s / 8s" && Studio.recording(4, 0.001) == "Speak louder · 4.0s / 8s" && !Studio.recording(4, 0.05).contains("louder"), "a quiet voice gets a hint while it is recorded")
        expect(Studio.recording(1, 0.5, 3) == "Too loud · 1.0s / 8s" && Studio.recording(1, 0.5, 2).hasPrefix("Recording"), "a loud voice gets a hint, one bump does not")
        studio.discard()
        expect(studio.phase == .idle && (try? FileManager.default.contentsOfDirectory(atPath: take.path))?.isEmpty == true, "delete removes both takes")
        try? FileManager.default.removeItem(at: root)  // exit() runs no defer
        exit(failures == 0 ? 0 : 1)
    }
}
