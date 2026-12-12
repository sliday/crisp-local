import Foundation

enum Side: CaseIterable {
    case mic, speaker
    var title: String { self == .mic ? "Microphone" : "Speaker" }
    var direction: String { self == .mic ? "Input" : "Output" }
    var symbol: String { self == .mic ? "mic.fill" : "speaker.wave.2.fill" }
    var channels: String { self == .mic ? "2ch" : "16ch" }
    var cable: String { "BlackHole " + channels }
    func endpoint(native: Bool) -> (name: String, uid: String) {
        if native {
            return self == .mic ? ("Crisp Mic Sink", CoreAudioMonitor.crispDriverMicSinkUID)
                                : ("Crisp Speaker Tap", CoreAudioMonitor.crispDriverSpeakerTapUID)
        }
        return (cable, self == .mic ? CoreAudioMonitor.blackHole2chUID : CoreAudioMonitor.blackHole16chUID)
    }
    var aliasTool: String { self == .mic ? "live-mic/.build/crisp-mic-alias" : "live-speaker/speaker-alias" }
}

enum Backend: String, Codable {
    case deepFilter = "DeepFilterNet3"
    case werman = "Werman"
    case bvc = "Personal-Voice BVC"
}

enum AccentMode: String, CaseIterable, Codable {
    case cloneAccent = "clone-accent"
    case fast = "fast"
    case v2Accent = "v2-accent"
    case clarity = "clarity"

    var label: String {
        switch self {
        case .cloneAccent: return "Cloned Voice + Accent (Parakeet Core ML + Kokoro)"
        case .fast: return "Fast Streaming (Seed-VC v1 · ~370 ms)"
        case .v2Accent: return "v2 Accent (Seed-VC v2 · ~635 ms)"
        case .clarity: return "Clarity (Whisper + BigVGAN · ~670 ms)"
        }
    }
}

struct Mix: Codable, Equatable {
    var strength = 100.0
    var focus = true
    var agc = true
}

struct AudioSettings: Codable, Equatable {
    var micUID = "auto", speakerUID = "auto"
    var micEnabled = true, speakerEnabled = true
    var autoDetect = true
    var focus = true, agc = true
    var attenuation = 100.0
    private var inputMix: Mix?
    private var outputMix: Mix?

    var micMix: Mix {
        get { inputMix ?? Mix(strength: attenuation, focus: focus, agc: agc) }
        set { inputMix = newValue }
    }
    var speakerMix: Mix {
        get { outputMix ?? Mix(strength: attenuation, focus: false, agc: agc) }
        set { outputMix = newValue }
    }

    func mix(_ side: Side) -> Mix {
        if side == .mic { return micMix }
        // Caller audio must never use near-field voice focus (avoids ducking quieter callers).
        var mix = speakerMix
        mix.focus = false
        return mix
    }

    var backend = Backend.deepFilter
    var micAccent = false, speakerAccent = false
    var mode = AccentMode.cloneAccent
    var target = "", voice = "", lora = ""
    var preservation = 0.75

    func enabled(_ side: Side) -> Bool { side == .mic ? micEnabled : speakerEnabled }
    func accent(_ side: Side) -> Bool { side == .mic ? micAccent : speakerAccent }
    func uid(_ side: Side) -> String { side == .mic ? micUID : speakerUID }

    var accentArguments: [String] {
        var args = ["--preset", mode.rawValue, "--voice-preserve", String(format: "%.2f", preservation)]
        if !target.isEmpty { args += ["--ref", target] }
        if !lora.isEmpty { args += ["--lora", lora] }
        return args
    }

    func cloneAccentArguments(side: Side) -> [String] {
        var args: [String] = []
        if !target.isEmpty { args += ["--ref", target] }
        if side == .mic && !voice.isEmpty && FileManager.default.isReadableFile(atPath: voice) {
            args += ["--voice-ref", voice]
        } else {
            // Preserve caller's own voice on Speaker (and auto-lock first clean clause on Mic if un-enrolled)
            args.append("--preserve-caller-voice")
        }
        return args
    }

    static func load(_ file: URL, root: String) -> Self {
        _ = root
        let data = try? Data(contentsOf: file)
        let dict = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let stored = dict["menuAudio"] as? [String: Any]
        var s = AudioSettings()
        if let stored, let encoded = try? JSONSerialization.data(withJSONObject: stored),
           let saved = try? JSONDecoder().decode(Self.self, from: encoded) {
            s = saved
        } else {
            s.autoDetect = dict["menuAutoDetect"] as? Bool ?? true
            if let micEn = dict["menuMicEnabled"] as? Bool { s.micEnabled = micEn }
            if let spkEn = dict["menuSpeakerEnabled"] as? Bool { s.speakerEnabled = spkEn }
            if let mm = dict["micMode"] as? String, mm == "room-focus" || mm == "clean" {
                s.backend = .werman
                s.micMix = Mix(strength: 100, focus: mm == "room-focus", agc: true)
            }
            if let sa = dict["speakerAccent"] as? String, let parsed = AccentMode(rawValue: sa) {
                s.speakerAccent = true
                s.mode = parsed
            }
            s.target = dict["accentRefPath"] as? String ?? ""
            s.lora = dict["accentLoraPath"] as? String ?? ""
            s.preservation = dict["accentVoicePreserve"] as? Double ?? 0.75
            let defaultVoice = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("CrispLocal/my_voice_ref.wav").path
            if FileManager.default.isReadableFile(atPath: defaultVoice) { s.voice = defaultVoice }
        }
        s.micUID = (dict["mic"] as? [String: Any])?["uid"] as? String ?? "auto"
        s.speakerUID = (dict["speaker"] as? [String: Any])?["uid"] as? String ?? "auto"
        s.attenuation = min(100, max(20, s.attenuation))
        s.preservation = min(1, max(0, s.preservation))
        return s
    }

    func save(_ file: URL, devices: [AudioDeviceInfo]) throws {
        let fm = FileManager.default
        let dir = file.deletingLastPathComponent()
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if let attrs = try? fm.attributesOfItem(atPath: file.path),
           (attrs[.type] as? FileAttributeType) == .typeSymbolicLink {
            throw CocoaError(.fileWriteNoPermission)
        }
        var dict: [String: Any] = [:]
        if fm.fileExists(atPath: file.path) {
            dict = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any] ?? [:]
        }
        dict["menuAudio"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(self))
        dict["menuAutoDetect"] = autoDetect
        dict["menuMicEnabled"] = micEnabled
        dict["menuSpeakerEnabled"] = speakerEnabled
        dict["micMode"] = backend == .werman ? (micMix.focus ? "room-focus" : "clean") : "deepfilter3"
        dict["speakerAccent"] = speakerAccent ? mode.rawValue : "deepfilter3"
        dict["accentRefPath"] = target
        dict["accentVoicePreserve"] = preservation
        dict["accentLoraPath"] = lora
        for (key, uid) in [("mic", micUID), ("speaker", speakerUID)] {
            if uid == "auto" { dict.removeValue(forKey: key) }
            else if let device = devices.first(where: { $0.uid == uid }) {
                dict[key] = ["uid": uid, "name": device.name]
            }
        }
        let encoded = try JSONSerialization.data(withJSONObject: dict, options: [.prettyPrinted, .sortedKeys])
        let tmp = dir.appendingPathComponent(".devices.\(UUID().uuidString).tmp")
        defer { try? fm.removeItem(at: tmp) }
        try encoded.write(to: tmp, options: [])
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
        _ = try fm.replaceItemAt(file, withItemAt: tmp)
    }
}

struct Engine {
    let path: String
    let signalBypass: Bool
    let gainOn, gainOff: Bool
    let available: Bool

    init(root: String, name: String) {
        let fm = FileManager.default
        let folder = root + "/audio/live-" + name
        let python = folder + "/.venv/bin/python"
        let script = folder + "/engine.py"
        let nativeBin = folder + "/native/target/release/crisp-df-native"
        let hasNative = name == "df" && fm.isExecutableFile(atPath: nativeBin)
        let hasPython = fm.isExecutableFile(atPath: python) && fm.isReadableFile(atPath: script)
        if hasNative {
            path = nativeBin
            signalBypass = true
            gainOn = true
            gainOff = true
            available = true
        } else {
            path = folder + "/crisp-" + name
            let source = hasPython ? (try? String(contentsOfFile: script, encoding: .utf8)) ?? "" : ""
            signalBypass = source.contains("--bypass") && source.contains("SIGUSR1") && source.contains("SIGUSR2")
            gainOn = source.contains("--agc")
            gainOff = source.contains("--no-agc")
            available = fm.isExecutableFile(atPath: path) && hasPython
        }
    }
}

struct Pipeline: Equatable {
    let command: Command
    let signalBypass: Bool
    let accent: Bool
    let device: String
    let virtualUID: String
}

struct Engines {
    let root: String
    let df, accent: Engine

    var hasNativeDF: Bool { FileManager.default.isExecutableFile(atPath: root + "/audio/live-df/native/target/release/crisp-df-native") }
    var hasAccent: Bool { accent.available }
    var hasCloneAccent: Bool {
        let fm = FileManager.default
        return accent.available
            && fm.isExecutableFile(atPath: root + "/audio/live-accent/crisp-clone-accent")
            && fm.isExecutableFile(atPath: root + "/asr/worker")
            && fm.isExecutableFile(atPath: root + "/asr/.build/release/LocalASR")
    }
    var bvc: String { root + "/audio/live-bvc/crisp-bvc" }
    var hasBVC: Bool { FileManager.default.isExecutableFile(atPath: bvc) }
    var hasWerman: Bool { FileManager.default.isExecutableFile(atPath: root + "/audio/live-mic/.build/werman/live-mic") }

    init(root: String) {
        self.root = root
        df = Engine(root: root, name: "df")
        accent = Engine(root: root, name: "accent")
    }

    func pipeline(_ s: AudioSettings, side: Side, device: AudioDeviceInfo, native: Bool) -> Pipeline {
        let endpoint = side.endpoint(native: native)
        let live = ["--live", "--in-device", side == .mic ? device.name : endpoint.name,
                    "--out-device", side == .mic ? endpoint.name : device.name]
        var args = live
        let engine: Engine
        if s.accent(side) && accent.available {
            if s.mode == .cloneAccent && hasCloneAccent {
                let cmd = Command(path: root + "/audio/live-accent/crisp-clone-accent",
                                  args: live + s.cloneAccentArguments(side: side))
                return Pipeline(command: cmd, signalBypass: true, accent: true,
                                device: device.uid, virtualUID: endpoint.uid)
            }
            engine = accent
            args += s.accentArguments
        } else if side == .mic && s.backend == .werman {
            let cmd = Command(path: root + "/audio/live-mic/live-mic",
                              args: ["--backend", "werman", "run", "--mic", device.uid, "--sink", endpoint.uid,
                                     "--mode", s.micMix.focus ? "room-focus" : "clean", "--consent"])
            return Pipeline(command: cmd, signalBypass: false, accent: false, device: device.uid, virtualUID: endpoint.uid)
        } else if side == .mic && s.backend == .bvc && hasBVC {
            return Pipeline(command: Command(path: bvc, args: args), signalBypass: false,
                            accent: false, device: device.uid, virtualUID: endpoint.uid)
        } else if side == .speaker && !df.available && !native {
            let cmd = Command(path: root + "/audio/live-speaker/live-speaker",
                              args: ["run", "--output", device.uid, "--consent"])
            return Pipeline(command: cmd, signalBypass: false, accent: false, device: device.uid, virtualUID: endpoint.uid)
        } else {
            engine = df
            let mix = s.mix(side)
            args += ["--atten-lim", String(Int(mix.strength))]
            if !mix.focus { args.append("--no-focus") }
            if mix.agc && engine.gainOn { args.append("--agc") }
            if !mix.agc && engine.gainOff { args.append("--no-agc") }
        }
        return Pipeline(command: Command(path: engine.path, args: args),
                        signalBypass: engine.signalBypass, accent: s.accent(side) && accent.available,
                        device: device.uid, virtualUID: endpoint.uid)
    }
}
