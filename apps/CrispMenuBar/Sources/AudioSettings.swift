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
        case .cloneAccent: return "Cloned Voice + Accent (1–2 s after each pause)"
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

    func summary(_ side: Side) -> String {
        [Strength.label(strength), side == .mic && !focus ? "no Voice Focus" : nil, agc ? nil : "no Auto Volume"].compactMap { $0 }.joined(separator: ", ")
    }
}

struct AudioSettings: Codable, Equatable {
    var micUID = "auto", speakerUID = "auto"
    var micEnabled = true, speakerEnabled = true
    var autoDetect = true
    var focus = true, agc = true
    var attenuation = 100.0
    private var inputMix: Mix?
    private var outputMix: Mix?
    private var mixes: [String: Mix]?  // noise settings by microphone
    private var mixOwner: String?      // the microphone that micMix belongs to
    private var outputMixes: [String: Mix]?  // the same two for speakers and headphones
    private var outputOwner: String?

    var micMix: Mix {
        get { inputMix ?? Mix(strength: attenuation, focus: focus, agc: agc) }
        set { inputMix = newValue }
    }
    var speakerMix: Mix {
        get { outputMix ?? Mix(strength: attenuation, focus: false, agc: agc) }
        set { outputMix = newValue }
    }

    /// Call when another microphone comes into use: stores the settings of the last one and restores those of this one.
    mutating func adopt(mic uid: String) {
        guard uid != mixOwner else { return }
        if let mixOwner { mixes = (mixes ?? [:]).merging([mixOwner: micMix]) { $1 } }
        if let saved = mixes?[uid] { micMix = saved }
        mixOwner = uid
    }
    mutating func adopt(speaker uid: String) {
        guard uid != outputOwner else { return }
        if let outputOwner { outputMixes = (outputMixes ?? [:]).merging([outputOwner: speakerMix]) { $1 } }
        if let saved = outputMixes?[uid] { speakerMix = saved }
        outputOwner = uid
    }

    /// Noise settings of the devices that are not in use now, by device.
    func others(_ side: Side) -> [String: Mix] {
        (side == .mic ? mixes : outputMixes)?.filter { $0.key != (side == .mic ? mixOwner : outputOwner) } ?? [:]
    }
    mutating func forget(_ side: Side, _ uid: String) {
        if side == .mic { mixes?[uid] = nil } else { outputMixes?[uid] = nil }
    }
    /// Puts forgotten settings back, unless the device has new ones.
    mutating func recall(_ side: Side, _ uid: String, _ mix: Mix) {
        guard uid != (side == .mic ? mixOwner : outputOwner), others(side)[uid] == nil else { return }
        if side == .mic { mixes = (mixes ?? [:]).merging([uid: mix]) { old, _ in old } } else { outputMixes = (outputMixes ?? [:]).merging([uid: mix]) { old, _ in old } }
    }

    /// Devices that keep their own noise settings in this file.
    var tuned: [String] { Set((mixes ?? [:]).keys).union((outputMixes ?? [:]).keys).union([mixOwner, outputOwner].compactMap { $0 }).sorted() }

    func exported() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        var shown = self  // "~" instead of a home folder with the account name
        for key in Self.files { shown[keyPath: key] = (shown[keyPath: key] as NSString).abbreviatingWithTildeInPath }
        return try encoder.encode(shown)
    }
    private static let files = [\Self.target, \Self.voice, \Self.lora]

    /// Settings from a file. The device choice of this Mac stays, and voice files that are not here are dropped.
    func importing(_ data: Data) throws -> Self {
        var next = try JSONDecoder().decode(Self.self, from: data)
        next.micUID = micUID
        next.speakerUID = speakerUID
        next.mixOwner = mixOwner
        next.outputOwner = outputOwner
        next.micMix.strength = min(100, max(20, next.micMix.strength))
        next.speakerMix.strength = min(100, max(20, next.speakerMix.strength))
        next.preservation = min(1, max(0, next.preservation))
        for key in Self.files {
            let path = (next[keyPath: key] as NSString).expandingTildeInPath
            next[keyPath: key] = FileManager.default.isReadableFile(atPath: path) ? path : ""
        }
        return next
    }

    /// The settings that differ, with their names in the window. The devices do not count.
    func changes(from old: Self) -> [String] {
        [("Microphone switch", micEnabled != old.micEnabled), ("Speaker switch", speakerEnabled != old.speakerEnabled),
         ("Auto-detect", autoDetect != old.autoDetect),
         ("Microphone Noise Reduction", micMix.strength != old.micMix.strength), ("Voice Focus", micMix.focus != old.micMix.focus),
         ("Microphone Auto Volume", micMix.agc != old.micMix.agc),
         ("Speaker Noise Reduction", speakerMix.strength != old.speakerMix.strength), ("Speaker Auto Volume", speakerMix.agc != old.speakerMix.agc),
         ("Microphone engine", backend != old.backend), ("Microphone accent", micAccent != old.micAccent),
         ("Speaker accent", speakerAccent != old.speakerAccent), ("Accent mode", mode != old.mode), ("Accent reference", target != old.target),
         ("Cloned voice", voice != old.voice), ("LoRA adapter", lora != old.lora), ("Voice Preservation", preservation != old.preservation)]
            .compactMap { $0.1 ? $0.0 : nil }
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

    func device(_ side: Side, in snapshot: AudioSnapshot) -> AudioDeviceInfo? {
        let devices = side == .mic ? snapshot.eligibleMics : snapshot.eligibleSpeakers
        let uid = uid(side)
        if uid != "auto" { return devices.first { $0.uid == uid } }
        if let device = devices.first(where: { side == .mic ? $0.isDefaultInput : $0.isDefaultOutput }) { return device }
        return devices.first { $0.transportBadge == "Built-in" } ?? devices.first
    }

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

    /// Names of the chosen devices, also while they are unplugged.
    static func names(_ file: URL) -> [String: String] {
        let dict = (try? Data(contentsOf: file)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        var names = [String: String]()
        for case let device as [String: Any] in [dict["mic"], dict["speaker"]] {
            if let uid = device["uid"] as? String, let name = device["name"] as? String { names[uid] = name }
        }
        return names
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

    /// The engine in plain words, from its program.
    var engine: String {
        let path = command.path
        if path.contains("/live-accent/") { return "the accent engine" }
        if path.hasSuffix("/live-mic") { return "Werman" }
        if path.hasSuffix("/crisp-bvc") { return "Personal-Voice BVC" }
        return path.hasSuffix("/live-speaker") ? "RNNoise" : "DeepFilterNet3"
    }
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
