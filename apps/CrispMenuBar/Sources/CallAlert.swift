import Foundation
import UserNotifications

/// macOS notifications for trouble in a call. Off until you turn them on, because macOS asks for permission.
@MainActor
enum CallAlert {
    // Without a bundle the notification center stops the program.
    private static var center: UNUserNotificationCenter? { Bundle.main.bundleIdentifier == nil ? nil : .current() }
    private static var clicks: Clicks?
    /// Topic, title and text. A newer notification takes the place of an older one with the same topic.
    static var deliver: (String, String, String) -> Void = send

    static func allow() async -> Bool { (try? await center?.requestAuthorization(options: [.alert])) ?? false }

    /// You or macOS turned notifications of Crisp off in System Settings.
    static func blocked() async -> Bool { await center?.notificationSettings().authorizationStatus == .denied }

    /// A click on a notification calls `open`.
    static func listen(_ open: @escaping @MainActor () -> Void) {
        clicks = Clicks(open)
        center?.delegate = clicks
    }

    private static func send(_ topic: String, _ title: String, _ text: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = text
        center?.add(UNNotificationRequest(identifier: "call-" + topic, content: content, trigger: nil))
    }

    private final class Clicks: NSObject, UNUserNotificationCenterDelegate {
        let open: @MainActor () -> Void
        init(_ open: @escaping @MainActor () -> Void) { self.open = open }

        // macOS hides notifications of the app in front, for example while its Settings are open.
        func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) { done([.banner, .list]) }

        func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                    withCompletionHandler done: @escaping () -> Void) {
            if response.actionIdentifier == UNNotificationDefaultActionIdentifier { DispatchQueue.main.async { [open] in open() } }
            done()
        }
    }
}
