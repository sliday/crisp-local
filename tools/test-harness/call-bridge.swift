// Runs the app's own AudioBridge between two virtual cables, as in a call. live.mjs starts it.
// Usage: call-bridge mic|speaker ENGINE_SCRIPT IN_NAME IN_UID OUT_NAME OUT_UID SECONDS [engine arguments]
import Foundation

@main
struct CallBridge {
    @MainActor
    static func main() async {
        setvbuf(stdout, nil, _IOLBF, 0)
        var args = CommandLine.arguments
        let side: Side = args.count > 1 && args.remove(at: 1) == "speaker" ? .speaker : .mic
        guard args.count >= 7, let seconds = Double(args[6]) else { exit(64) }
        let bridge = AudioBridge(side, root: FileManager.default.currentDirectoryPath)
        let pipeline = Pipeline(command: Command(path: args[1], args: ["--live", "--in-device", args[2], "--out-device", args[4]] + args[7...]),
                                signalBypass: true, accent: false, device: args[side == .mic ? 3 : 5], virtualUID: args[side == .mic ? 5 : 3])
        let began = Date()
        var shown = ""
        while -began.timeIntervalSinceNow < seconds {
            bridge.reconcile(pipeline, enabled: true, needed: true, app: "Test")
            if bridge.status != shown {
                shown = bridge.status
                print(String(format: "STATE %.2f %@", -began.timeIntervalSinceNow, shown))
            }
            if getppid() == 1 { break }  // the test died
            try? await Task.sleep(for: .milliseconds(750))  // as often as the app looks
        }
        bridge.shutdown()
        var used = rusage()
        getrusage(RUSAGE_SELF, &used)
        let cpu = Double(used.ru_utime.tv_sec + used.ru_stime.tv_sec) + Double(used.ru_utime.tv_usec + used.ru_stime.tv_usec) / 1e6
        print(String(format: "CPU %.2f", cpu / -began.timeIntervalSinceNow * 100))
    }
}
