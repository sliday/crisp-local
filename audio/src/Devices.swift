import Foundation
import CoreAudio

struct Problem: Error, CustomStringConvertible { let description: String; init(_ s: String) { description = s } }
func check(_ s: OSStatus, _ operation: String) throws { if s != noErr { throw Problem("\(operation): Core Audio status \(s)") } }
func addr(_ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector:s, mScope:scope, mElement:kAudioObjectPropertyElementMain)
}
struct Device: Codable {
    let uid: String, name: String, inputChannels: Int, outputChannels: Int, sampleRate: Double
    let isDefaultInput: Bool, isDefaultOutput: Bool
}
private func text(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
    var a = addr(selector), v: Unmanaged<CFString>?, n = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(id,&a,0,nil,&n,&v) == noErr else { return nil }; return v?.takeRetainedValue() as String?
}
private func countChannels(_ id: AudioObjectID, _ scope: AudioObjectPropertyScope) -> Int {
    var a = addr(kAudioDevicePropertyStreamConfiguration, scope), n: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(id,&a,0,nil,&n) == noErr, n >= 4 else { return 0 }
    let p = UnsafeMutableRawPointer.allocate(byteCount:Int(n), alignment:MemoryLayout<AudioBufferList>.alignment); defer { p.deallocate() }
    guard AudioObjectGetPropertyData(id,&a,0,nil,&n,p) == noErr else { return 0 }
    return UnsafeMutableAudioBufferListPointer(p.assumingMemoryBound(to: AudioBufferList.self)).reduce(0) { $0 + Int($1.mNumberChannels) }
}
func devices() throws -> [Device] {
    let sys = AudioObjectID(kAudioObjectSystemObject)
    func defaultID(_ sel: AudioObjectPropertySelector) -> UInt32 { var a = addr(sel), n:UInt32=4, v:UInt32=0; _ = AudioObjectGetPropertyData(sys,&a,0,nil,&n,&v); return v }
    var a = addr(kAudioHardwarePropertyDevices), n:UInt32=0
    try check(AudioObjectGetPropertyDataSize(sys,&a,0,nil,&n),"Get device count")
    var ids=[AudioDeviceID](repeating:0,count:Int(n)/4)
    if ids.isEmpty { return [] }
    try ids.withUnsafeMutableBytes { try check(AudioObjectGetPropertyData(sys,&a,0,nil,&n,$0.baseAddress!),"Get devices") }
    let di=defaultID(kAudioHardwarePropertyDefaultInputDevice), dout=defaultID(kAudioHardwarePropertyDefaultOutputDevice)
    return ids.compactMap { id in
        guard let uid=text(id,kAudioDevicePropertyDeviceUID), let name=text(id,kAudioObjectPropertyName) else { return nil }
        var r=addr(kAudioDevicePropertyNominalSampleRate), rate:Double=0, size:UInt32=8
        _ = AudioObjectGetPropertyData(id,&r,0,nil,&size,&rate)
        return Device(uid:uid,name:name,inputChannels:countChannels(id,kAudioDevicePropertyScopeInput),outputChannels:countChannels(id,kAudioDevicePropertyScopeOutput),sampleRate:rate,isDefaultInput:id==di,isDefaultOutput:id==dout)
    }
}
