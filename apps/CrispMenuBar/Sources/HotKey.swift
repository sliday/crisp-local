import Carbon.HIToolbox

/// A system-wide shortcut. Needs no Accessibility permission and sees no other key.
@MainActor
final class HotKey {
    static let label = "⌃⌥⌘0"
    private static var action: () -> Void = {}
    private static var handler: EventHandlerRef?
    private var key: EventHotKeyRef?

    /// Nil when another app already owns the shortcut.
    init?(_ action: @escaping () -> Void) {
        Self.action = action
        if Self.handler == nil {
            var kind = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
                MainActor.assumeIsolated { HotKey.action() }
                return noErr
            }, 1, &kind, nil, &Self.handler)
        }
        let id = EventHotKeyID(signature: 0x43525350, id: 1)  // "CRSP"
        guard RegisterEventHotKey(UInt32(kVK_ANSI_0), UInt32(controlKey | optionKey | cmdKey), id,
                                  GetApplicationEventTarget(), 0, &key) == noErr else { return nil }
    }

    func remove() {
        if let key { UnregisterEventHotKey(key) }
        key = nil
    }
}
