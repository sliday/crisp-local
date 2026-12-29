import Foundation

// Small decisions behind the menu bar UI. No UI, no audio, so Tests/ComfortTests.swift covers them offline.

struct Recording: Equatable {
    let id, title, state: String

    var label: String {
        switch state {
        case "reviewed", "ingested": return "Review ready"
        case "processing", "queued": return "Processing"
        case "recording": return "Recording"
        case "needs_attention": return "Needs attention"
        default: return "Not finished"
        }
    }
}

/// Counts recordings that wait for the private archive. Parses a session file only when it changed.
struct ReviewScanner {
    private struct Entry { let date: Date; let size: Int; let pending: Bool; let created, ended: String; let recording: Recording }
    private var seen: [String: Entry] = [:]
    private(set) var parsed = 0
    private(set) var latest: Recording?
    private var newest = ""  // when the latest recording was made

    /// The latest recording, while it is less than a week old.
    func recent(at now: Date = Date()) -> Recording? {
        let limit = now.addingTimeInterval(-7 * 86_400).formatted(.iso8601)  // both are UTC, so text order is time order
        return newest >= limit ? latest : nil
    }

    /// The recording made during a call.
    func during(_ call: Call) -> Recording? {
        let began = call.began.formatted(.iso8601), ended = call.ended.formatted(.iso8601)
        return seen.values.filter { !$0.created.isEmpty && $0.created.prefix(19) < ended.prefix(19) && $0.ended.prefix(19) > began.prefix(19) }.min { $0.created < $1.created }?.recording
    }

    mutating func count(_ sessions: URL) -> Int {
        let fm = FileManager.default
        var next: [String: Entry] = [:]
        for name in (try? fm.contentsOfDirectory(atPath: sessions.path)) ?? [] {
            let file = sessions.appendingPathComponent(name).appendingPathComponent("session.json")
            guard let info = try? fm.attributesOfItem(atPath: file.path),
                  let date = info[.modificationDate] as? Date, let size = info[.size] as? Int else { continue }
            if let old = seen[name], old.date == date, old.size == size {
                next[name] = old
                continue
            }
            parsed += 1
            next[name] = Self.read(file, name: name, date: date, size: size)
        }
        seen = next
        let last = next.values.filter { !$0.created.isEmpty }.max { ($0.created, $0.recording.id) < ($1.created, $1.recording.id) }
        latest = last?.recording
        newest = last?.created ?? ""
        return next.values.filter(\.pending).count
    }

    private static func read(_ file: URL, name: String, date: Date, size: Int) -> Entry {
        let dict = (try? Data(contentsOf: file)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let state = dict["state"] as? String ?? ""
        let title = dict["libraryTitle"] as? String ?? dict["title"] as? String ?? "Untitled recording"
        // The recorder adds a time stamp to the names it makes itself.
        let short = title.replacingOccurrences(of: #"^(Meet [a-z]{3}-[a-z]{4}-[a-z]{3}) \d{4}-\d\d-\d\dT[\d:.]+Z$"#, with: "$1", options: .regularExpression)
        return Entry(date: date, size: size, pending: state == "reviewed" || (state == "needs_attention" && dict["phase"] as? String == "ingest"),
                     created: dict["createdAt"] as? String ?? "", ended: dict["endedAt"] as? String ?? "", recording: Recording(id: name, title: short, state: state))
    }
}

enum FolderSize {
    /// Space used on disk. Walks the whole folder, so never call it on the main thread.
    static func bytes(_ folder: URL) -> Int {
        let keys: Set<URLResourceKey> = [.totalFileAllocatedSizeKey]
        guard let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: Array(keys)) else { return 0 }
        return files.reduce(0) { $0 + ((($1 as? URL).flatMap { try? $0.resourceValues(forKeys: keys) })?.totalFileAllocatedSize ?? 0) }
    }
}

enum SyncProgress {
    /// "2 of 7" from the line that `bin/crisp ingest-all` prints before each recording.
    static func parse(_ line: String) -> String? {
        let prefix = "Saving recording "
        return line.hasPrefix(prefix) ? String(line.dropFirst(prefix.count)) : nil
    }
}

enum LoginItem {
    /// The app that macOS opens at login, or nil when the login item is off.
    static func target(_ file: URL) -> String? {
        guard let data = try? Data(contentsOf: file),
              let item = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else { return nil }
        return (item["ProgramArguments"] as? [String])?.first
    }
    /// Shown when login opens something else than this app.
    static func note(_ target: String) -> String {
        let path = (target as NSString).abbreviatingWithTildeInPath
        return (FileManager.default.fileExists(atPath: target) ? "Login now opens another copy: " : "The app that login opens is gone: ")
            + path + ". Turn this on to use the copy you see."
    }
}

/// Exact digital silence means a muted microphone or a missing permission. A quiet room never reads as zero.
struct SilenceWatch {
    static let limit = 8.0
    private var since: Date?
    private var past = 0.0  // finished silent parts, in seconds

    mutating func hear(_ rms: Double, at now: Date = Date()) {
        if rms > 1e-6 { reset(at: now) } else if since == nil { since = now }
    }
    mutating func reset(at now: Date = Date()) { past = total(at: now); since = nil }
    mutating func begin(at now: Date = Date()) { past = 0; if since != nil { since = now } }
    /// The last block had no sound at all.
    var quiet: Bool { since != nil }
    /// Seconds without any sound in this call. Short gaps do not count.
    func total(at now: Date = Date()) -> Double {
        let open = since.map { now.timeIntervalSince($0) } ?? 0
        return past + (open >= Self.limit ? open : 0)
    }
    func silent(at now: Date = Date()) -> Bool { since.map { now.timeIntervalSince($0) >= Self.limit } ?? false }
}

/// Decides when trouble in a call is worth a notification: it lasts, and you did not hear of it in this call yet.
/// The end of that trouble is worth one too.
struct TroubleWatch {
    enum Trouble: Equatable { case silent, uncleaned, over }  // nobody hears this side, its noise stays, or all is well again
    private var now: Trouble?
    private var since = Date.distantPast
    private var told = false, ended = false

    mutating func hear(_ trouble: Trouble?, inCall: Bool, at time: Date = Date()) -> Trouble? {
        guard inCall else { self = TroubleWatch(); return nil }
        if trouble != now { now = trouble; since = time }
        if trouble == nil, told, !ended, time.timeIntervalSince(since) >= 5 { ended = true; return .over }
        guard let trouble, !told, time.timeIntervalSince(since) >= (trouble == .silent ? 3 : 10) else { return nil }
        told = true
        return trouble
    }
}

enum CallLabel {
    /// "Today, 14:05" for the last two days, the date for older ones.
    static func day(_ date: Date, calendar: Calendar = .current) -> String {
        let time = date.formatted(.dateTime.hour().minute())
        if calendar.isDateInToday(date) { return "Today, " + time }
        return calendar.isDateInYesterday(date) ? "Yesterday, " + time : date.formatted(.dateTime.day().month().hour().minute())
    }
    static func active(app: String?, since: Date?, silent: Bool, loud: Bool = false, now: Date = Date()) -> String {
        if silent { return "No sound. Is the mic muted?" }
        if loud { return "Too loud. Lower the mic level" }
        guard let app else { return "Active" }
        let minutes = since.map { Int(now.timeIntervalSince($0) / 60) } ?? 0
        guard minutes > 0 else { return "Active · " + app }
        return "Active · \(app) · " + duration(minutes)
    }
    /// The call goes on without noise reduction.
    static func uncleaned(since: Date?, now: Date = Date()) -> String {
        let minutes = since.map { Int(now.timeIntervalSince($0) / 60) } ?? 0
        return minutes > 0 ? "Not cleaned for " + duration(minutes) : "Not cleaned: engine problem"
    }
    static func duration(_ minutes: Int) -> String { minutes < 60 ? "\(minutes) min" : "\(minutes / 60) h \(minutes % 60) min" }
}

/// Noise removed over a whole call. Counts only moments without speech, where the engine reports a negative speech-to-noise ratio.
struct CallStats {
    private var before = 0.0, after = 0.0, count = 0

    mutating func hear(_ metric: Metric) {
        guard !metric.bypass, let snr = metric.lsnr, snr < 0, metric.inRms > 1e-5 else { return }
        before += metric.inRms * metric.inRms
        after += metric.outRms * metric.outRms
        count += 1
    }
    /// Decibels, or nil while there was too little noise to judge.
    var removed: Int? {
        guard count >= 20 else { return nil }
        let db = after > 0 ? 10 * log10(before / after) : 60
        return db >= 1 ? Int(min(60, db).rounded()) : nil
    }
    static func summary(seconds: Double, removed: Int?) -> String? {
        guard seconds >= 60 else { return nil }
        return "Last call " + CallLabel.duration(Int(seconds / 60)) + (removed.map { " · −\($0) dB noise" } ?? "")
    }
}

/// Sound blocks the engine lost, from its own counters. A new engine starts again at zero.
struct DropCount {
    private(set) var total = 0
    private(set) var slowest: Double?  // milliseconds for one 10 ms block
    private var last = 0

    mutating func begin() { total = 0; slowest = nil }
    mutating func restart() { last = 0 }
    mutating func hear(_ line: String) {
        let parts = ["in_over=", "out_under="].compactMap { key in
            line.range(of: key).flatMap { Int(line[$0.upperBound...].prefix(while: \.isNumber)) }
        }
        guard parts.count == 2 else { return }
        let now = parts[0] + parts[1]
        total += max(0, now - last)
        last = now
        if let time = line.range(of: "max=").flatMap({ Double(line[$0.upperBound...].prefix { $0.isNumber || $0 == "." }) }) {
            slowest = max(slowest ?? 0, time)
        }
    }
}

struct Call: Codable, Equatable {
    var began, ended: Date
    var app: String?
    var removed: Int?  // decibels of noise
    var drops: Int
    var uncleaned: Double?  // seconds without noise reduction because of an engine problem
    var why: String?        // the reason for that, in plain words
    var mic: String?
    var moved: Int?         // times that the microphone changed
    var muted: Double?      // seconds without any sound from the microphone
    var slowest: Double?    // milliseconds the noise engine needed for its slowest 10 ms block
    var mics: [String]?     // all microphones of this call, in the order of their first use

    /// The slowest block used most of its 10 ms, so a busier Mac would lose sound.
    var tight: Bool { (slowest ?? 0) >= 8 }
    /// Trouble that you or the callers could hear.
    var rough: Bool { drops >= 20 || (uncleaned ?? 0) >= 1 }
    var summary: String {
        [app, CallLabel.duration(Int(ended.timeIntervalSince(began) / 60)), removed.map { "−\($0) dB noise" },
         drops > 0 ? "\(drops) dropout" + (drops == 1 ? "" : "s") : nil,
         uncleaned.flatMap { $0 < 1 ? nil : ($0 < 60 ? "\(Int($0)) s" : CallLabel.duration(Int($0 / 60))) + " not cleaned" }].compactMap { $0 }.joined(separator: " · ")
    }
    /// Dropouts for each hour, so long and short calls compare fairly. A shorter call says too little.
    var hourly: Int? {
        let hours = ended.timeIntervalSince(began) / 3600
        return drops > 0 && hours >= 1 ? Int((Double(drops) / hours).rounded()) : nil
    }
    /// Facts about the microphone that need no action.
    var micNotes: String {
        [mics.flatMap { $0.count > 1 ? $0.dropLast().joined(separator: ", ") + " and " + $0.last! : nil } ?? mic, moved.flatMap { $0 < 1 ? nil : "changed " + ($0 == 1 ? "once" : "\($0) times") },
         muted.flatMap { $0 < 60 ? nil : "no sound for " + CallLabel.duration(Int($0 / 60)) }].compactMap { $0 }.joined(separator: ", ")
    }
    var spoken: String { (rough ? "Rough call, " : "") + Spoken.text(summary) }
    /// One line for a message to someone who helps.
    var line: String {
        began.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false).dateTimeSeparator(.space)) + " UTC · " + summary + (why.map { " (\($0))" } ?? "") + (hourly.map { " · \($0) dropouts an hour" } ?? "")
            + (micNotes.isEmpty ? "" : " · " + micNotes) + (slowest.map { String(format: " · slowest block %.1f ms", $0) + (tight ? " of 10" : "") } ?? "")
    }
}

extension Call {
    /// Microphone and speaker report the same call separately.
    func joined(_ other: Call) -> Call {
        Call(began: min(began, other.began), ended: max(ended, other.ended), app: app ?? other.app,
             removed: [removed, other.removed].compactMap { $0 }.max(), drops: drops + other.drops,
             uncleaned: [uncleaned, other.uncleaned].compactMap { $0 }.max(), why: why ?? other.why, mic: mic ?? other.mic,
             moved: [moved, other.moved].compactMap { $0 }.max(), muted: [muted, other.muted].compactMap { $0 }.max(),
             slowest: [slowest, other.slowest].compactMap { $0 }.max(), mics: Self.union(mics, other.mics))
    }
    private static func union(_ a: [String]?, _ b: [String]?) -> [String]? {
        guard let a, let b else { return a ?? b }
        return a + b.filter { !a.contains($0) }
    }
}

enum Spoken {
    /// VoiceOver reads "−20 dB noise" as a dash and two letters.
    static func text(_ text: String) -> String {
        text.replacingOccurrences(of: "−([0-9]+) dB noise", with: "$1 decibels less noise", options: .regularExpression)
            .replacingOccurrences(of: " · ", with: ", ")
    }
}

/// The last ten calls, newest first, in a private file on this Mac. No sound and no names of people.
struct CallLog {
    let file: URL
    private(set) var calls: [Call]

    init(file: URL) {
        self.file = file
        calls = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([Call].self, from: $0) } ?? []
    }

    /// Calls that overlap become one.
    mutating func add(_ call: Call) {
        var whole = call
        calls.removeAll { part in
            guard whole.began < part.ended, part.began < whole.ended else { return false }
            whole = part.joined(whole)
            return true
        }
        calls = [whole] + calls.prefix(9)
        guard let data = try? JSONEncoder().encode(calls) else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? data.write(to: file, options: .atomic)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    /// All calls of the list in one line, from two calls on.
    static func overview(_ calls: [Call]) -> String? {
        guard calls.count > 1 else { return nil }
        let minutes = Int(calls.reduce(0) { $0 + $1.ended.timeIntervalSince($1.began) } / 60), noise = calls.compactMap(\.removed), rough = calls.filter(\.rough).count
        return ["\(calls.count) calls", CallLabel.duration(minutes),
                noise.isEmpty ? nil : "−\(Int((Double(noise.reduce(0, +)) / Double(noise.count)).rounded())) dB noise on average",
                rough > 0 ? "\(rough) rough" : nil].compactMap { $0 }.joined(separator: " · ")
    }

    mutating func clear() {
        calls = []
        try? FileManager.default.removeItem(at: file)
    }
}

/// Devices in the order of their last use. The menu shows them first while the chosen one is unplugged.
enum LastUsed {
    static func add(_ uid: String, to list: [String]) -> [String] { [uid] + list.filter { $0 != uid }.prefix(4) }
    static func sort<T>(_ devices: [T], by list: [String], uid: (T) -> String) -> [T] {
        let known = list.compactMap { id in devices.first { uid($0) == id } }
        return known + devices.filter { !list.contains(uid($0)) }
    }
}

enum DeviceName {
    /// The card already says microphone or speaker, so the name does not repeat it.
    static func short(_ name: String) -> String {
        let end = [" Microphone", " Speakers", " Speaker"].first { name.hasSuffix($0) }
        return end.map { String(name.dropLast($0.count)) } ?? name
    }
}

/// Repeated peaks at full scale: the microphone distorts before Crisp can help.
struct ClipWatch {
    private var peaks: [Date] = []

    mutating func hear(_ peak: Double, at now: Date = Date()) {
        if peak >= 0.99 { peaks = peaks.suffix(2) + [now] }
    }
    func loud(at now: Date = Date()) -> Bool {
        guard peaks.count == 3 else { return false }
        return peaks[2].timeIntervalSince(peaks[0]) <= 4 && now.timeIntervalSince(peaks[2]) < 6
    }
}

/// Runs on the reader thread. With the panel closed only every fourth report reaches the main thread.
struct MetricThinner {
    private var skipped = 3
    private var bypass: Bool?
    private var peak = 0.0

    mutating func pass(_ metric: Metric, visible: Bool) -> Metric? {
        peak = max(peak, metric.inPeak ?? 0)
        skipped += 1
        guard visible || skipped >= 4 || metric.bypass != bypass else { return nil }
        var kept = metric
        if metric.inPeak != nil { kept.inPeak = peak }
        skipped = 0
        peak = 0
        bypass = metric.bypass
        return kept
    }
}

/// Noise removed from a test recording: compares the quietest fifth of both takes, where nobody speaks.
enum NoiseDrop {
    static func decibels(_ before: [Float], _ after: [Float], rate: Int) -> Int? {
        guard let was = floor(before, rate), let now = floor(after, rate), was > 1e-10 else { return nil }
        let db = now > 0 ? 10 * log10(was / now) : 60
        return db >= 1 ? Int(min(60, db).rounded()) : nil
    }
    static let faintLevel = 0.00316  // -50 dB of full scale
    /// More than a millisecond at the limit of the microphone: one bump stays below that, a loud voice does not.
    static func loud(_ samples: [Float], rate: Int) -> Bool { samples.lazy.filter { abs($0) >= 0.99 }.count > rate / 1000 }
    /// True when even the loudest fifth of a recording is far below a normal voice.
    static func faint(_ samples: [Float], rate: Int) -> Bool {
        guard let powers = powers(samples, rate) else { return false }
        let loud = powers.suffix(max(1, powers.count / 5))
        return loud.reduce(0, +) / Double(loud.count) < faintLevel * faintLevel
    }
    private static func floor(_ samples: [Float], _ rate: Int) -> Double? {
        guard let powers = powers(samples, rate) else { return nil }
        let quiet = powers.prefix(max(1, powers.count / 5))
        return quiet.reduce(0, +) / Double(quiet.count)
    }
    private static func powers(_ samples: [Float], _ rate: Int) -> [Double]? {
        let size = rate / 20
        guard size > 0, samples.count >= size * 5 else { return nil }
        return stride(from: 0, through: samples.count - size, by: size).map { start in
            samples[start..<start + size].reduce(0.0) { $0 + Double($1) * Double($1) } / Double(size)
        }.sorted()
    }
}

enum WindowPlace {
    /// Where a window opens when it was last on another screen. Nil while its centre is on this one.
    static func origin(_ window: CGRect, on screen: CGRect) -> CGPoint? {
        guard !screen.contains(CGPoint(x: window.midX, y: window.midY)) else { return nil }
        return CGPoint(x: screen.midX - window.width / 2, y: max(screen.minY, screen.midY - window.height / 2))
    }
}

struct Shortcut: Identifiable {
    let keys, action: String
    var id: String { keys }
    static let all = [
        Shortcut(keys: "⌘0", action: "Clean or pass through, both sides"),
        Shortcut(keys: "⌘1", action: "Microphone on or off"),
        Shortcut(keys: "⌘2", action: "Speaker on or off"),
        Shortcut(keys: "⌘R", action: "Record a microphone test"),
        Shortcut(keys: "⌘O", action: "Play the original test"),
        Shortcut(keys: "⌘P", action: "Play the processed test"),
        Shortcut(keys: "⌘,", action: "Settings"),
        Shortcut(keys: "⌘Q", action: "Quit")
    ]
}

enum Strength {
    static let presets = [("Light", 40.0), ("Balanced", 70.0), ("Full", 100.0)]
    /// Shown in the card, so that a weaker setting is not forgotten.
    static func note(_ value: Double) -> String? { value < 85 ? label(value) + " cleaning" : nil }
    static func label(_ value: Double) -> String { value < 50 ? "Light" : value < 85 ? "Balanced" : "Full" }
}

enum Freshness {
    /// True when a source file changed after the app was built.
    static func newer(sources: URL, than app: URL) -> Bool {
        func date(_ url: URL) -> Date? { (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date }
        guard let built = date(app) else { return false }
        let files = (try? FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)) ?? []
        return files.contains { $0.pathExtension == "swift" && (date($0) ?? built) > built }
    }
}

enum MenuState: Equatable {
    case idle, active, bypass, problem

    init(running: [Bool], bypass: [Bool], problem: [Bool], cleaning: Bool = true) {
        if problem.contains(true) { self = .problem }
        else if zip(running, bypass).contains(where: { $0 && !$1 }) { self = .active }
        else { self = running.contains(true) || !cleaning ? .bypass : .idle }
    }

    var symbol: String {
        switch self {
        case .idle: return "waveform"
        case .active: return "waveform.badge.mic"
        case .bypass: return "waveform.slash"
        case .problem: return "waveform.badge.exclamationmark"
        }
    }
    var label: String {
        switch self {
        case .idle: return "Crisp, waiting for a call"
        case .active: return "Crisp, cleaning call audio"
        case .bypass: return "Crisp, passing sound through unchanged"
        case .problem: return "Crisp needs attention"
        }
    }
    /// Help text of the menu bar icon.
    func help(mic: Int?, speaker: Int?, minutes: Int = 0) -> String {
        let label = minutes > 0 ? label + " · " + CallLabel.duration(minutes) : label
        let parts = [mic.map { "microphone −\($0) dB noise" }, speaker.map { "speaker −\($0) dB noise" }].compactMap { $0 }.joined(separator: ", ")
        return parts.isEmpty ? label : label + "\n" + parts.prefix(1).uppercased() + parts.dropFirst()
    }
}

enum CallApp {
    private static let known = [
        ("us.zoom.", "Zoom"), ("com.microsoft.teams", "Teams"), ("com.google.chrome", "Google Chrome"),
        ("com.tinyspeck.slackmacgap", "Slack"), ("com.hnc.discord", "Discord"), ("com.apple.facetime", "FaceTime"),
        ("com.cisco.webex", "Webex"), ("cisco-systems.spark", "Webex"), ("net.whatsapp.", "WhatsApp"),
        ("ru.keepcoder.telegram", "Telegram"), ("at.studio.asidebrowser", "Aside"), ("com.brave.browser", "Brave"),
        ("com.microsoft.edgemac", "Edge"), ("company.thebrowser.", "Arc"), ("org.mozilla.firefox", "Firefox"),
        ("com.apple.webkit.gpu", "Safari")
    ]
    /// Known call apps only: dictation and recorders use the real microphone on purpose.
    static func name(_ bundle: String) -> String? {
        let id = bundle.lowercased()
        return known.first { id.hasPrefix($0.0) }?.1
    }
}

enum EngineError {
    private static let known: [(needle: String, text: String)] = [
        ("did not start in time", "The noise engine took too long to start. Crisp tries again."),
        ("exited (", "The noise engine stopped. Crisp starts it again."),
        ("stopped responding", "The noise engine stopped responding. Crisp starts it again."),
        ("permission", "Crisp has no access to the microphone. Allow it in Settings → Devices & Routing."),
        ("model sha-256", "The noise model file is damaged. Run audio/live-df/native/build.sh."),
        ("not found", "The audio device or a Crisp file is missing. Choose another device."),
        ("failed to open", "The audio device did not open. Another app may hold it; choose another device.")
    ]
    /// Plain words for an engine message, or the message itself when it is unknown.
    static func plain(_ raw: String) -> String {
        let text = raw.lowercased()
        return known.first { text.contains($0.needle) }?.text ?? raw
    }
}
