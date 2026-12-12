// Offline routing checks. The fixtures never start helpers or open audio devices.
import CoreAudio
import Foundation

@main
struct RoutingTests {
    static func fixture(_ uid: String, alive: Bool = true) -> AudioDeviceInfo {
        AudioDeviceInfo(id: 1, uid: uid, name: "Fixture", transport: kAudioDeviceTransportTypeBuiltIn,
                        inChannels: 2, outChannels: 2, inRate: 48000, outRate: 48000,
                        isDefaultInput: false, isDefaultOutput: false, isAlive: alive)
    }

    static func main() {
        let uids = ["mic", "mic-sink", "speaker", "speaker-tap"].map { "app.crisp-local.driver." + $0 }
        let legacy = [fixture("BlackHole2ch_UID"), fixture("BlackHole16ch_UID")]
        let all = uids.map { fixture($0) } + legacy
        precondition(CoreAudioMonitor.driverLoaded(all))
        precondition(!CoreAudioMonitor.driverLoaded(legacy))
        for uid in uids {
            let partial = all.filter { $0.uid != uid }
            precondition(!CoreAudioMonitor.driverLoaded(partial))
            precondition(!CoreAudioMonitor.driverLoaded(partial + [fixture(uid, alive: false)]))
        }

        let engines = Engines(root: FileManager.default.currentDirectoryPath)
        let physical = fixture("physical")
        for native in [true, false] {
            var settings = AudioSettings()
            settings.speakerMix = Mix(strength: 80, focus: true, agc: false)
            // Speaker caller-audio policy must always force focus = false
            precondition(!settings.mix(.speaker).focus)
            let sink = native ? "Crisp Mic Sink" : "BlackHole 2ch"
            let tap = native ? "Crisp Speaker Tap" : "BlackHole 16ch"
            let sinkUID = native ? uids[1] : "BlackHole2ch_UID"
            let tapUID = native ? uids[3] : "BlackHole16ch_UID"

            var modes: [AccentMode?] = [nil]
            if engines.hasAccent { modes += [.fast, .v2Accent, .clarity] }
            if engines.hasCloneAccent { modes.append(.cloneAccent) }
            for mode in modes {
                settings.micAccent = mode != nil
                settings.speakerAccent = mode != nil
                if let mode { settings.mode = mode }
                for side in Side.allCases {
                    let route = engines.pipeline(settings, side: side, device: physical, native: native)
                    let args = route.command.args
                    precondition(args[args.firstIndex(of: "--in-device")! + 1] == (side == .mic ? "Fixture" : tap))
                    precondition(args[args.firstIndex(of: "--out-device")! + 1] == (side == .mic ? sink : "Fixture"))
                    precondition(route.virtualUID == (side == .mic ? sinkUID : tapUID))
                    if mode == .cloneAccent {
                        precondition(route.command.path.hasSuffix("/crisp-clone-accent"))
                        precondition(route.signalBypass)
                        if side == .speaker {
                            // Never clone remote callers into the user's own enrolled voice
                            precondition(args.contains("--preserve-caller-voice"))
                            precondition(!args.contains("--voice-ref"))
                        }
                    }
                    if mode == nil && side == .speaker {
                        precondition(args.contains("--no-focus"))
                        precondition(args.contains("--no-agc"))
                    }
                    if mode == nil && side == .mic {
                        precondition(args.contains("--agc"))
                        precondition(!args.contains("--no-focus"))
                    }
                }
            }
            settings.micAccent = false
            settings.backend = .werman
            let args = engines.pipeline(settings, side: .mic, device: physical, native: native).command.args
            precondition(args[args.firstIndex(of: "--sink")! + 1] == sinkUID)
        }
        print("PASS complete, partial, offline, coinstalled devices, DF (+AGC/focus), accent, Werman and bypass UIDs")
    }
}
