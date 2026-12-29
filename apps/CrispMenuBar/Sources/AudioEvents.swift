import CoreAudio
import Foundation

/// Calls back when a device, a default, an audio app or a Crisp cable changes, so the poll can stay slow.
/// Create and use on the main thread.
final class AudioEvents {
    private let queue = DispatchQueue(label: "app.crisp-local.events")
    private let handler: AudioObjectPropertyListenerBlock
    private var cables = Set<AudioObjectID>()

    /// `devices` is true when the device list or a default device changed, `restarted` when macOS started its sound service again.
    init(_ changed: @escaping (_ devices: Bool, _ restarted: Bool) -> Void) {
        handler = { count, addresses in
            let devices = (0..<Int(count)).contains {
                [kAudioHardwarePropertyDevices, kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDefaultOutputDevice]
                    .contains(addresses[$0].mSelector)
            }
            let restarted = (0..<Int(count)).contains { addresses[$0].mSelector == kAudioHardwarePropertyServiceRestarted }
            DispatchQueue.main.async { changed(devices || restarted, restarted) }
        }
        let system = AudioObjectID(kAudioObjectSystemObject)
        for selector in [kAudioHardwarePropertyDevices, kAudioHardwarePropertyDefaultInputDevice,
                         kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyProcessObjectList, kAudioHardwarePropertyServiceRestarted] {
            listen(system, selector)
        }
    }

    /// The cables get new IDs when CoreAudio restarts or the aliases are made again.
    func watch(_ ids: Set<AudioObjectID>) {
        for id in ids.subtracting(cables) { listen(id, kAudioDevicePropertyDeviceIsRunningSomewhere) }
        for id in cables.subtracting(ids) {
            var address = Self.address(kAudioDevicePropertyDeviceIsRunningSomewhere)
            AudioObjectRemovePropertyListenerBlock(id, &address, queue, handler)
        }
        cables = ids
    }

    private func listen(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) {
        var address = Self.address(selector)
        AudioObjectAddPropertyListenerBlock(id, &address, queue, handler)
    }

    private static func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }
}
