import Foundation
import AVFoundation
import Darwin

let usage="""
crisp-audio list                 List input/output devices; does not open streams.
crisp-audio record --consent --out NEW_DIR [--mic UID] [--return UID] [--seconds N]
  Choose at least one input UID. --return selects a loopback INPUT fed by the call app.
  --consent confirms participants were informed and you want to open these inputs now.
  Records until Ctrl-C/SIGTERM or limit (default 3600s, max 14400s). Never changes defaults.
crisp-audio self-test            Tests WAV writing using synthetic samples only.
"""
func json<T:Encodable>(_ x:T) throws -> Data { let e=JSONEncoder(); e.outputFormatting=[.prettyPrinted,.sortedKeys]; return try e.encode(x) }
func log(_ s:String) { FileHandle.standardError.write(Data((s+"\n").utf8)) }
func authorize() throws {
    let state=AVCaptureDevice.authorizationStatus(for:.audio)
    if state == .authorized { return }
    if state == .notDetermined {
        AVCaptureDevice.requestAccess(for:.audio) { _ in }
        while AVCaptureDevice.authorizationStatus(for:.audio) == .notDetermined { RunLoop.current.run(until:Date(timeIntervalSinceNow:0.1)) }
        if AVCaptureDevice.authorizationStatus(for:.audio) == .authorized { return }
    }; throw Problem("Microphone permission denied. Check System Settings > Privacy & Security > Microphone for the terminal/launcher; then rerun.")
}
struct Args {
    var mic:String?, remote:String?, dir:URL?, seconds:Int=3600
    init(_ args:[String]) throws {
        var it=args.makeIterator(), seen=Set<String>()
        while let a=it.next() {
            guard seen.insert(a).inserted else { throw Problem("Repeated option: \(a)") }
            if a == "--consent" { continue }
            guard ["--mic","--return","--out","--seconds"].contains(a),let value=it.next(),!value.hasPrefix("--"),!value.isEmpty else { throw Problem("Unknown/missing option: \(a)") }
            switch a {
            case "--mic":mic=value
            case "--return":remote=value
            case "--out":dir=URL(fileURLWithPath:value,isDirectory:true).standardizedFileURL
            default: guard let n=Int(value), (1...14400).contains(n) else { throw Problem("--seconds must be 1..14400") }; seconds=n
            }
        }
        guard seen.contains("--consent") else { throw Problem("Recording requires explicit --consent after informing participants") }
        guard dir != nil, mic != nil || remote != nil else { throw Problem("Select input UID(s) and a NEW --out folder") }
        if let mic, mic == remote { throw Problem("Refusing duplicate mic and return device") }
    }
}
struct Session:Encodable { let schema=1; let started:String, ended:String, status:String, tracks:[TrackInfo], errors:[String] }
func requireSpace(_ url:URL) throws {
    var s=statfs(); guard statfs(url.path,&s)==0 else { throw Problem("Cannot read destination free space") }
    if UInt64(s.f_bavail)*UInt64(s.f_bsize) < 256*1024*1024 { throw Problem("Less than 256 MiB available on recording volume") }
}
func record(_ args:Args) throws {
    let list=try devices(), dir=args.dir!; var choices:[(Device,String)]=[]
    for (uid,role) in [(args.mic,"mic"),(args.remote,"remote")] { if let uid {
        guard let d=list.first(where:{$0.uid==uid && $0.inputChannels > 0 && $0.sampleRate.isFinite && (8_000...384_000).contains($0.sampleRate)}) else { throw Problem("No usable input UID for \(role). Run list. An output-only device cannot be recorded by this CLI.") }
        choices.append((d,role))
    } }
    guard !FileManager.default.fileExists(atPath:dir.path) else { throw Problem("--out must not exist") }
    try requireSpace(dir.deletingLastPathComponent()); try authorize(); guard mkdir(dir.path,0o700) == 0 else { throw Problem("Create NEW --out folder: \(String(cString:strerror(errno)))") }
    let partial=dir.appendingPathComponent("INCOMPLETE"), iso=ISO8601DateFormatter(), start=iso.string(from:Date()); try Data("Not yet finalized\n".utf8).write(to:partial)
    var stop=false; let signals=[SIGINT,SIGTERM,SIGHUP].map { n -> DispatchSourceSignal in
        signal(n,SIG_IGN); let s=DispatchSource.makeSignalSource(signal:n,queue:.main); s.setEventHandler { stop=true }; s.resume(); return s
    }; defer { for s in signals { s.cancel() } }
    var tracks:[Track]=[], infos:[TrackInfo]=[], errors:[String]=[]
    do {
        for (d,role) in choices { tracks.append(try Track(d,role,dir)) }
        for t in tracks { try t.start() }; log("RECORDING: \(choices.map{$0.1+"="+$0.0.name}.joined(separator:", ")). Ctrl-C to stop.")
        let deadline=DispatchTime.now() + .seconds(args.seconds); var diskCheck=DispatchTime.now() + .seconds(5)
        while !stop && DispatchTime.now() < deadline { RunLoop.current.run(until:Date(timeIntervalSinceNow:0.1)); for t in tracks { try t.monitor() }; if DispatchTime.now() >= diskCheck { try requireSpace(dir); diskCheck=DispatchTime.now() + .seconds(5) } }
    } catch { errors.append(String(describing:error)) }
    for t in tracks { do { infos.append(try t.finish()) } catch { errors.append(String(describing:error)) } }
    for i in infos where i.peakAmplitude < 0.0001 { log("WARNING: \(i.file) is silent/nearly silent; verify routing and mic permission before importing.") }
    try json(Session(started:start,ended:iso.string(from:Date()),status:errors.isEmpty ? "complete":"partial",tracks:infos,errors:errors)).write(to:dir.appendingPathComponent("session.json"),options:.atomic)
    guard errors.isEmpty else { throw Problem("Partial recording at \(dir.path): \(errors.joined(separator:"; "))") }; try FileManager.default.removeItem(at:partial); print(dir.path)
}
func selfTest() throws {
    let u=FileManager.default.temporaryDirectory.appendingPathComponent("crisp-audio-\(UUID().uuidString).wav"); defer { try? FileManager.default.removeItem(at:u) }
    let samples=(0..<16000).map{Int16(2000*sin(2*Double.pi*440*Double($0)/16000))}; let w=try Wave(u,pcm(rate:16000,channels:1)); try samples.withUnsafeBytes { try w.append(UInt32($0.count),$0.baseAddress!) }; try w.close()
    let f=try AVAudioFile(forReading:u), fmt=f.processingFormat
    guard f.length==16000, fmt.sampleRate==16000, fmt.channelCount==1,let b=AVAudioPCMBuffer(pcmFormat:fmt,frameCapacity:16000) else { throw Problem("Synthetic WAV header mismatch") }; try f.read(into:b); guard let sample=b.floatChannelData?[0][9],sample>0.05 else { throw Problem("Synthetic waveform mismatch") }; print("PASS: one-second synthetic WAV round-trip (no device opened)")
}
do {
    _=umask(0o077); let args=Array(CommandLine.arguments.dropFirst()); switch args.first {
    case nil,"--help","-h":print(usage)
    case "list" where args.count==1: print(String(decoding:try json(devices()),as:UTF8.self))
    case "self-test" where args.count==1:try selfTest()
    case "record":try record(Args(Array(args.dropFirst())))
    default:throw Problem(usage)
    }
} catch { log("Error: \(error)"); exit(1) }
