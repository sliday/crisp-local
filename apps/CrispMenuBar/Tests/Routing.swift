// Offline routing checks. The fixtures never start helpers or open audio devices.
import CoreAudio
import Foundation

extension AudioSnapshot {
    static func fixture(_ devices: [AudioDeviceInfo]) -> AudioSnapshot {
        AudioSnapshot(devices: devices, hasCrispDriver: false, hasCrispDriverOnDisk: false,
                      hasBlackHole2ch: true, hasBlackHole2chOnDisk: true, hasBlackHole16ch: true,
                      hasBlackHole16chOnDisk: true, hasCrispMicAlias: true, hasCrispSpeakerAlias: true,
                      crispMicInUse: false, crispSpeakerInUse: false, activeInputAppNames: [],
                      activeOutputAppNames: [], defaultInputUID: nil, defaultOutputUID: nil)
    }
}

@main
struct RoutingTests {
    static func fixture(_ uid: String, alive: Bool = true, input: Bool = false) -> AudioDeviceInfo {
        AudioDeviceInfo(id: 1, uid: uid, name: "Fixture", transport: kAudioDeviceTransportTypeBuiltIn,
                        inChannels: 2, outChannels: 2, inRate: 48000, outRate: 48000,
                        isDefaultInput: input, isDefaultOutput: false, isAlive: alive)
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

        // The harness opens the same cables as a call app. It must not wake the real microphone.
        precondition(CoreAudioMonitor.isTestProcess("/x/crisp/tools/test-harness/.build/crisp-df-native"))
        precondition(!CoreAudioMonitor.isTestProcess("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
        precondition(!CoreAudioMonitor.isTestProcess(""))

        let builtIn = fixture("built-in", input: true), usb = fixture("usb")
        let snapshot = AudioSnapshot.fixture([usb, builtIn])
        var choice = AudioSettings()
        precondition(choice.device(.mic, in: snapshot)?.uid == "built-in")
        choice.micUID = "usb"
        precondition(choice.device(.mic, in: snapshot)?.uid == "usb")
        choice.micUID = "unplugged"
        precondition(choice.device(.mic, in: snapshot) == nil)

        // Each microphone keeps its own noise settings, also across a restart of the app.
        var mixes = AudioSettings()
        mixes.adopt(mic: "built-in")
        mixes.micMix.strength = 40
        mixes.adopt(mic: "usb")
        precondition(mixes.micMix.strength == 40, "a new microphone starts with the current settings")
        mixes.micMix.strength = 90
        mixes = try! JSONDecoder().decode(AudioSettings.self, from: JSONEncoder().encode(mixes))
        mixes.adopt(mic: "built-in")
        precondition(mixes.micMix.strength == 40)
        mixes.adopt(mic: "usb")
        precondition(mixes.micMix.strength == 90)

        mixes.adopt(speaker: "headset")
        mixes.speakerMix.strength = 30
        mixes.adopt(speaker: "desk")
        mixes.speakerMix.strength = 80
        mixes = try! JSONDecoder().decode(AudioSettings.self, from: JSONEncoder().encode(mixes))
        mixes.adopt(speaker: "headset")
        precondition(mixes.speakerMix.strength == 30 && mixes.micMix.strength == 90, "speakers keep their own settings too")
        mixes.adopt(speaker: "desk")
        precondition(mixes.speakerMix.strength == 80)

        var mine = AudioSettings()
        mine.micUID = "my-mic"
        var other = AudioSettings()
        other.micUID = "their-mic"
        other.micMix.strength = 500
        other.target = "/missing.wav"
        let merged = try! mine.importing(JSONEncoder().encode(other))
        precondition(merged.micUID == "my-mic" && merged.micMix.strength == 100 && merged.target.isEmpty)
        precondition((try? mine.importing(Data("{}".utf8))) == nil)
        let voice = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".crisp-routing-\(getpid()).wav")
        try! Data().write(to: voice)
        defer { try? FileManager.default.removeItem(at: voice) }
        mine.voice = voice.path
        let file = try! mine.exported()
        precondition(!String(decoding: file, as: UTF8.self).contains(NSUserName()), "a settings file does not show the account name")
        precondition(try! AudioSettings().importing(file).voice == voice.path)

        func bluetooth(_ rate: Int) -> AudioDeviceInfo {
            AudioDeviceInfo(id: 2, uid: "bt", name: "AirPods", transport: kAudioDeviceTransportTypeBluetooth, inChannels: 1, outChannels: 0,
                            inRate: rate, outRate: 0, isDefaultInput: false, isDefaultOutput: false, isAlive: true)
        }
        precondition(bluetooth(24000).lowQualityMic && !bluetooth(48000).lowQualityMic && !builtIn.lowQualityMic)

        let engines = Engines(root: FileManager.default.currentDirectoryPath)
        let physical = fixture("physical")
        precondition(engines.pipeline(AudioSettings(), side: .speaker, device: physical, native: false).engine == "DeepFilterNet3")
        var werman = AudioSettings()
        werman.backend = .werman
        precondition(engines.pipeline(werman, side: .mic, device: physical, native: false).engine == "Werman")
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
