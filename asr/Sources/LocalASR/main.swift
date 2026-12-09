import Foundation
import FluidAudio
import AVFoundation

struct Segment: Codable { let start: Double; let end: Double; let text: String }
struct Failure: LocalizedError { let why: String; var errorDescription: String? { why } }
func transcribe() async throws {
    let args = CommandLine.arguments
    guard args.count == 4 else { throw Failure(why: "usage: LocalASR MODEL_DIR INPUT_WAV OUTPUT_JSON") }
    let input = URL(fileURLWithPath: args[2]); let wav = try AVAudioFile(forReading: input)
    let duration = Double(wav.length) / wav.fileFormat.sampleRate
    guard duration > 0 else { throw Failure(why: "Empty audio file") }
    let models = try AsrModels.loadLocal(from: URL(fileURLWithPath: args[1]), version: .v3)
    let manager = AsrManager(config: .default)
    try await manager.loadModels(models)
    var state = TdtDecoderState.make(decoderLayers: await manager.decoderLayerCount)
    let result = try await manager.transcribe(input, decoderState: &state)
    let words = buildWordTimings(from: result.tokenTimings ?? [])
    if words.isEmpty && !result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        throw Failure(why: "Decoder returned text without timestamps; refusing to invent evidence anchors")
    }
    // Group word-time spans at natural pauses/sentence boundaries, with a ceiling for long monologues.
    var segments: [Segment] = []; var phrase: [String] = []; var first = 0.0, last = 0.0
    func flush() {
        if !phrase.isEmpty { segments.append(Segment(start: first, end: max(first, last), text: phrase.joined(separator: " "))); phrase.removeAll(keepingCapacity: true) }
    }
    for w in words {
        guard w.startTime.isFinite && w.endTime.isFinite else { throw Failure(why: "Invalid decoder timestamps") }
        let t = min(duration, max(0, w.startTime)); let e = min(duration, max(t, w.endTime))
        if !phrase.isEmpty && (t - last >= 0.75 || e - first >= 16) { flush() }
        if phrase.isEmpty { first = t; last = e }
        phrase.append(w.word); last = max(last, e)
        if let c = w.word.last, ".!?…".contains(c) { flush() }
    }
    flush()
    let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(segments).write(to: URL(fileURLWithPath: args[3]), options: .atomic)
}
do { try await transcribe() } catch { FileHandle.standardError.write(Data("LocalASR: \(error.localizedDescription)\n".utf8)); exit(1) }
