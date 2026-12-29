import Foundation

// `Crisp --self-test`: reports as JSON whether both call routes can start with the saved settings.
// Reads metadata only. It opens no audio device and changes no setting.
// The noise engine runs once with --check, which loads the model and processes one silent frame.
enum SelfTest {
    static var root: String {
        (Bundle.main.object(forInfoDictionaryKey: "CrispRepoRoot") as? String)
            ?? Bundle.main.bundleURL.deletingLastPathComponent().path
    }

    static var version: String {
        let info = { Bundle.main.object(forInfoDictionaryKey: $0) as? String }
        return (info("CFBundleShortVersionString") ?? "?") + (info("CrispCommit").map { " (\($0))" } ?? "")
    }

    static var prefsFile: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Crisp Audio Setup/devices.json")
    }

    private static func passes(_ path: String, _ args: [String]) -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = args
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return false }
        process.waitUntilExit()
        return process.terminationStatus == 0
    }

    static func runIfRequested() {
        guard CommandLine.arguments.contains("--self-test") else { return }
        let (text, ready) = report()
        print(text)
        exit(ready ? 0 : 1)
    }

    static func report() -> (text: String, ready: Bool) {
        let engines = Engines(root: root)
        let settings = AudioSettings.load(prefsFile, root: root)
        let snapshot = CoreAudioMonitor.snapshot(excludingPIDs: [])
        var ready = true
        var report: [String: Any] = ["root": root, "version": version, "macOS": ProcessInfo.processInfo.operatingSystemVersionString,
                                      "nativeDriver": snapshot.hasCrispDriver, "nativeEngine": engines.hasNativeDF]
        let engineLoads = passes(engines.df.path, ["--check"])
        report["engineLoads"] = engineLoads
        for side in Side.allCases {
            let cable = snapshot.hasCrispDriver || (side == .mic ? snapshot.hasBlackHole2ch : snapshot.hasBlackHole16ch)
            var route: [String: Any] = ["virtualCable": cable, "inUse": side == .mic ? snapshot.crispMicInUse : snapshot.crispSpeakerInUse]
            var ok = false
            if let device = settings.device(side, in: snapshot) {
                let pipeline = engines.pipeline(settings, side: side, device: device, native: snapshot.hasCrispDriver)
                let executable = (pipeline.command.path != engines.df.path || engineLoads)
                    && FileManager.default.isExecutableFile(atPath: pipeline.command.path)
                    && (!pipeline.command.args.contains("werman") || engines.hasWerman)
                route["device"] = device.name
                route["helper"] = pipeline.command.path
                route["arguments"] = pipeline.command.args
                route["helperRuns"] = executable
                ok = cable && executable
            }
            route["ready"] = ok
            ready = ready && ok
            report[side == .mic ? "microphone" : "speaker"] = route
        }
        report["ready"] = ready
        let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        return (data.map { String(decoding: $0, as: UTF8.self) } ?? "{}", ready)
    }
}
