import Foundation
import AudioToolbox
import CoreAudio

func pcm(rate: Double, channels: UInt32) -> AudioStreamBasicDescription {
    AudioStreamBasicDescription(mSampleRate:rate,mFormatID:kAudioFormatLinearPCM,mFormatFlags:kLinearPCMFormatFlagIsSignedInteger|kLinearPCMFormatFlagIsPacked,mBytesPerPacket:channels*2,mFramesPerPacket:1,mBytesPerFrame:channels*2,mChannelsPerFrame:channels,mBitsPerChannel:16,mReserved:0)
}
final class Wave {
    private var file: AudioFileID?
    let format: AudioStreamBasicDescription
    private(set) var frames:Int64=0
    init(_ url:URL, _ f:AudioStreamBasicDescription) throws {
        format=f; var desc=f
        try check(AudioFileCreateWithURL(url as CFURL,kAudioFileWAVEType,&desc,[],&file),"Create \(url.lastPathComponent)")
    }
    func append(_ bytes:UInt32, _ p:UnsafeRawPointer) throws {
        guard let file, bytes % format.mBytesPerFrame == 0 else { throw Problem("Unaligned or closed WAV") }
        if bytes == 0 { return }; let expected=bytes/format.mBytesPerFrame; var n=expected
        guard (frames+Int64(n))*Int64(format.mBytesPerFrame) < 4_290_000_000 else { throw Problem("WAV size limit reached; start a new session") }
        try check(AudioFileWritePackets(file,false,bytes,nil,frames,&n,p),"Write WAV"); frames += Int64(n)
        if n != expected { throw Problem("Short disk write") }
    }
    func close() throws { if let f=file { file=nil; try check(AudioFileClose(f),"Finalize WAV") } }
    deinit { try? close() }
}
struct TrackInfo: Codable {
    let file: String, device: Device, frames: Int64, channels: UInt32, sampleRate: Double, firstBufferHostNs: UInt64?, lastBufferHostNs: UInt64?, maxObservedGapMs: Double, peakAmplitude: Double
}
final class Track {
    let device:Device, name:String, wave:Wave
    private let io=DispatchQueue(label:"crisp.audio.track")
    private var aq:AudioQueueRef?, first:UInt64?, last:UInt64?, expectedNext:UInt64?, gapMs:Double=0, peak:Int=0, lastSeen=DispatchTime.now(), fault:Error?, closing=false
    init(_ d:Device,_ role:String,_ dir:URL) throws {
        device=d; name=role+".wav"; var f=pcm(rate:d.sampleRate,channels:UInt32(min(d.inputChannels,2)))
        wave=try Wave(dir.appendingPathComponent(name),f)
        do {
            try check(AudioQueueNewInputWithDispatchQueue(&aq,&f,0,io) { [weak self] q, buf, ts, _, _ in
                guard let self, !self.closing, self.fault == nil else { return }
                do {
                    let n=buf.pointee.mAudioDataByteSize
                    if n > 0 {
                        if ts.pointee.mFlags.contains(.hostTimeValid) {
                            let ns=AudioConvertHostTimeToNanos(ts.pointee.mHostTime)
                            self.first=self.first ?? ns; self.last=ns
                            if let next=self.expectedNext { self.gapMs=max(self.gapMs, abs(Double(ns)-Double(next))/1e6) }
                            self.expectedNext=ns + UInt64(1e9*Double(n/self.wave.format.mBytesPerFrame)/self.wave.format.mSampleRate)
                        }
                        let samples=buf.pointee.mAudioData.assumingMemoryBound(to:Int16.self)
                        for i in 0..<Int(n/2) { self.peak=max(self.peak,abs(Int(samples[i]))) }
                        try self.wave.append(n,buf.pointee.mAudioData); self.lastSeen = .now()
                    }
                    try check(AudioQueueEnqueueBuffer(q,buf,0,nil),"Requeue input")
                } catch { self.fault=error }
            },"Create input queue")
            guard let q=aq else { throw Problem("No input queue") }
            var uid=d.uid as CFString
            try check(withUnsafePointer(to:&uid){ AudioQueueSetProperty(q,kAudioQueueProperty_CurrentDevice,$0,UInt32(MemoryLayout<CFString>.size)) },"Select \(d.name)")
            for _ in 0..<4 {
                var b:AudioQueueBufferRef?; let bytes=UInt32(max(256,Int(d.sampleRate/10)))*f.mBytesPerFrame
                try check(AudioQueueAllocateBuffer(q,bytes,&b),"Allocate capture buffer"); try check(AudioQueueEnqueueBuffer(q,b!,0,nil),"Prepare capture")
            }
        } catch { if let q=aq { AudioQueueDispose(q,true); aq=nil }; throw error }
    }
    func start() throws { guard let q=aq else { throw Problem("Queue closed") }; io.sync { lastSeen = .now() }; try check(AudioQueueStart(q,nil),"Start \(device.name)") }
    func monitor() throws { try io.sync { if let fault { throw fault }; if DispatchTime.now().uptimeNanoseconds - lastSeen.uptimeNanoseconds > 8_000_000_000 { throw Problem("No audio buffers for 8s: \(device.name). Device disconnected or stalled.") } } }
    func finish() throws -> TrackInfo {
        if let q=aq { io.sync { closing=true }; let stop=AudioQueueStop(q,true); let disposed=AudioQueueDispose(q,true); aq=nil; try check(stop,"Stop queue"); try check(disposed,"Dispose queue") }
        try wave.close(); if let fault { throw fault }; guard wave.frames > 0 else { throw Problem("No audio captured: \(device.name)") }
        return TrackInfo(file:name,device:device,frames:wave.frames,channels:wave.format.mChannelsPerFrame,sampleRate:wave.format.mSampleRate,firstBufferHostNs:first,lastBufferHostNs:last,maxObservedGapMs:gapMs,peakAmplitude:Double(peak)/32768)
    }
    deinit { if let q=aq { AudioQueueDispose(q,true) }; try? wave.close() }
}
