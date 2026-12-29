import AppKit
import SwiftUI

// Confirms a quit that would cut the sound of a running call. Logout and restart are never held up.
@MainActor
final class QuitGuard: NSObject, NSApplicationDelegate {
    static var callActive: () -> Bool = { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let reason = NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason))
        guard reason == nil, Self.callActive() else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "Quit Crisp during a call?"
        alert.informativeText = "Your call loses Crisp Microphone and Crisp Speaker until you choose other devices."
        alert.addButton(withTitle: "Keep Running")
        alert.addButton(withTitle: "Quit")
        NSApp.activate()
        return alert.runModal() == .alertSecondButtonReturn ? .terminateNow : .terminateCancel
    }
}

final class SettingsWindow: NSWindow {
    override func cancelOperation(_ sender: Any?) { performClose(sender) }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "w" {
            performClose(nil)
            return true
        }
        return super.performKeyEquivalent(with: event)
    }
}

// SwiftUI does not report every open and close of a menu bar panel. The window does.
private struct PanelVisibility: NSViewRepresentable {
    final class Probe: NSView {
        private var observer: NSObjectProtocol?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let observer { NotificationCenter.default.removeObserver(observer) }
            observer = nil
            guard let window else { Spectrum.visible = false; return }
            Spectrum.visible = true
            observer = NotificationCenter.default.addObserver(
                forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) { [weak window] _ in
                MainActor.assumeIsolated { Spectrum.visible = window?.occlusionState.contains(.visible) == true }
            }
        }
    }
    func makeNSView(context: Context) -> Probe { Probe() }
    func updateNSView(_ view: Probe, context: Context) {}
}

@main
struct CrispMenuBarApp: App {
    @NSApplicationDelegateAdaptor(QuitGuard.self) private var quitGuard
    @StateObject private var controller = CrispController()

    init() {
        SelfTest.runIfRequested()
        NSApplication.shared.setActivationPolicy(.accessory)
    }

    var body: some Scene {
        MenuBarExtra {
            CrispPopoverView(controller: controller)
                .background(PanelVisibility())
        } label: {
            MenuIcon(controller: controller, mic: controller.mic, speaker: controller.speaker)
        }
        .menuBarExtraStyle(.window)
    }
}

private struct MenuIcon: View {
    @ObservedObject var controller: CrispController
    @ObservedObject var mic: AudioBridge
    @ObservedObject var speaker: AudioBridge

    var body: some View {
        let state = controller.menuState
        Image(systemName: state.symbol).accessibilityLabel(state.label)
    }
}

private struct Card: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var solid
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        content.padding(12)
            .background(.background.opacity(solid ? 1 : 0.65), in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(.primary.opacity(contrast == .increased ? 0.45 : 0.07)))
    }
}

extension View {
    func card() -> some View { modifier(Card()) }
}

struct CrispPopoverView: View {
    @ObservedObject var controller: CrispController

    var body: some View {
        let height = max(360, (NSScreen.main?.visibleFrame.height ?? 800) - 48)
        ViewThatFits(in: .vertical) {
            content.fixedSize(horizontal: false, vertical: true)
            ScrollView { content }.frame(height: height)
        }
        .frame(width: 326)
        .frame(maxHeight: height)
        .fixedSize(horizontal: false, vertical: true)
        .tint(CrispStyle.button)
        .onDisappear { controller.previewMic = false; controller.showShortcuts = false }
    }

    private var content: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                if let icon = CrispStyle.icon {
                    Image(nsImage: icon).resizable().frame(width: 24, height: 24)
                }
                Text("Crisp").font(.system(size: 16, weight: .semibold, design: .rounded))
                Spacer()
                Button {
                    controller.previewMic.toggle()
                } label: {
                    Image(systemName: controller.previewMic ? "stop.circle.fill" : "waveform")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(controller.previewMic ? CrispStyle.green : .secondary)
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(controller.previewMic ? "Stop mic preview" : "Preview mic")
                .help(controller.previewMic ? "Stop live mic monitor" : "Monitor live mic spectrum without a call")
                Button {
                    controller.cleaning.toggle()
                } label: {
                    Image(systemName: controller.cleaning ? "power.circle.fill" : "power.circle")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(controller.cleaning ? CrispStyle.green : .secondary)
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.plain)
                .keyboardShortcut("0", modifiers: .command)
                .accessibilityLabel(controller.cleaning ? "Pass all sound through" : "Clean all sound")
                .help(controller.cleaning ? "Pass all sound through unchanged (⌘0)" : "Clean microphone and speaker (⌘0)")
                Button(action: controller.showSettings) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Settings")
                .help("Settings (⌘,)")
                .keyboardShortcut(",", modifiers: .command)
            }
            .padding(.horizontal, 2)

            if let other = controller.otherCopy {
                HStack(alignment: .top) {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                    Text("Another copy of Crisp is open. Two copies fight over your microphone.")
                        .font(.callout).fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button("Quit It", action: controller.quitOtherCopy).controlSize(.small)
                }
                .padding(8)
                .help(other.bundleURL?.path ?? "")
            }
            RouteCard(controller: controller, bridge: controller.mic)
            RouteCard(controller: controller, bridge: controller.speaker)
            StudioCard(studio: controller.studio, record: controller.record, retest: controller.retest,
                       settings: controller.settings, engines: controller.engines, speaker: controller.resolved(.speaker)?.uid,
                       preview: controller.settings.micAccent && controller.engines.hasAccent ? "Accent" : "Noise Cancellation")
            if let message = controller.lastBanner {
                Notice(text: message) { controller.lastBanner = nil }
            }

            if let latest = controller.latestRecording {
                Button(action: controller.openLatestRecording) {
                    HStack(spacing: 6) {
                        Text(latest.title).lineLimit(1).truncationMode(.tail)
                        Spacer(minLength: 0)
                        Text(latest.label).fixedSize()
                            .foregroundStyle(latest.label == "Review ready" ? CrispStyle.green : latest.label == "Needs attention" ? .orange : .secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 4)
                .help("Open your newest recording: " + latest.title)
                .accessibilityLabel("Newest recording, \(latest.title), \(latest.label)")
            }

            HStack(spacing: 8) {
                Button(action: controller.openRecordingsDashboard) {
                    Label("Recordings", systemImage: "list.bullet.rectangle")
                }
                .help("Open Recordings & Reviews control panel in browser")

                Button(action: controller.openRecordingsFolder) {
                    Image(systemName: "folder")
                }
                .accessibilityLabel("Open Recordings Folder")
                .help("Show raw session files in Finder")

                if controller.isIngestingGbrain {
                    Text(controller.syncProgress.map { "Syncing \($0)…" } ?? "Syncing…")
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                } else if controller.pendingReviewCount > 0 && controller.gbrainReady {
                    Button("Sync (\(controller.pendingReviewCount))") {
                        controller.ingestReviewedNow()
                    }
                    .foregroundStyle(CrispStyle.green)
                    .help("Ingest reviewed recordings into Crisp Private Brain")
                }

                Spacer()
                Button { controller.showShortcuts.toggle() } label: { Image(systemName: "keyboard") }
                    .accessibilityLabel("Keyboard shortcuts")
                    .help("Keyboard shortcuts")
                    .popover(isPresented: $controller.showShortcuts, arrowEdge: .bottom) { ShortcutList(global: controller.globalShortcut) }
                Button("Quit") { NSApp.terminate(nil) }
                    .keyboardShortcut("q")
            }
            .buttonStyle(.plain)
            .font(.system(size: 11.5))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
            .padding(.top, 2)
        }
        .padding(12)
    }
}

struct ShortcutList: View {
    let global: Bool
    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
            ForEach(Shortcut.all) { row($0.keys, $0.action) }
            row(HotKey.label, global ? "Clean or pass through, in every app" : "In every app: turn on in Settings")
        }
        .font(.system(size: 12))
        .padding(14)
    }
    private func row(_ keys: String, _ action: String) -> some View {
        GridRow {
            Text(keys).monospaced().foregroundStyle(.secondary).accessibilityHidden(true)
            Text(action).accessibilityLabel(action + ", " + keys)
        }
    }
}

struct Notice: View {
    let text: String
    let dismiss: () -> Void
    var body: some View {
        HStack(alignment: .top) {
            Image(systemName: "info.circle")
            Text(text).font(.callout).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button(action: dismiss) { Image(systemName: "xmark") }
                .buttonStyle(.plain).accessibilityLabel("Dismiss")
        }.padding(8)
    }
}

struct ErrorDetail: View {
    let message: String
    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            ViewThatFits(in: .vertical) {
                text
                ScrollView { text }
            }
            .foregroundStyle(.red)
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(message, forType: .string)
            } label: { Image(systemName: "doc.on.doc") }
                .buttonStyle(.plain).foregroundStyle(.secondary)
                .accessibilityLabel("Copy error details").help("Copy the full error")
        }
        .frame(maxHeight: 48)
        .fixedSize(horizontal: false, vertical: true)
        .help(message)
    }
    private var text: some View {
        Text(EngineError.plain(message)).font(.caption).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct StudioCard: View {
    @ObservedObject var studio: Studio
    let record, retest: () -> Void
    let settings: AudioSettings
    let engines: Engines
    let speaker: String?
    let preview: String

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Test Mic")
                        .font(.system(size: 13, weight: .semibold))
                    Text(studio.phase == .idle && studio.error == nil && studio.status != "Cancelled"
                         ? "Record & compare (\(preview))"
                         : studio.status)
                        .monospacedDigit()
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .help(studio.phase == .ready ? studio.source.map { "Recorded with " + $0 } ?? "" : "")
                }
                Spacer()
                if studio.busy {
                    if studio.phase == .recording {
                        Button("Stop", action: studio.finishEarly)
                    } else {
                        ProgressView().controlSize(.small)
                    }
                    Button("Cancel") { studio.cancel() }
                } else {
                    if studio.changed(settings, engines) {
                        Button("Retest", action: retest)
                            .help("Process the same recording with your new settings")
                    }
                    Button(studio.phase == .ready ? "Again" : "Record", action: record)
                        .buttonStyle(.bordered)
                        .keyboardShortcut("r", modifiers: .command)
                        .help("Record up to 8 seconds, then compare before and after (⌘R). A running call goes on unchanged.")
                }
            }
            if studio.phase == .recording {
                ProgressView(value: studio.level).tint(CrispStyle.button)
            }
            if let error = studio.error { ErrorDetail(message: error) }
            if studio.phase == .ready {
                HStack(spacing: 6) {
                    playback(.original)
                    playback(.processed)
                    Spacer(minLength: 0)
                    Button(action: studio.reveal) { Image(systemName: "folder") }
                        .accessibilityLabel("Show test files")
                        .help("Reveal in Finder")
                    Button(action: studio.discard) { Image(systemName: "trash") }
                        .accessibilityLabel("Delete test")
                        .help("Delete this test recording")
                }
            }
        }
        .controlSize(.small)
        .card()
    }

    private func playback(_ track: Studio.Track) -> some View {
        let playing = studio.playing == track
        return Button { studio.play(track, on: speaker) } label: {
            Label(track.rawValue, systemImage: playing ? "stop.fill" : "play.fill")
                .foregroundStyle(playing ? CrispStyle.green : .primary)
        }
        .accessibilityLabel((playing ? "Stop " : "Play ") + track.rawValue)
        .keyboardShortcut(track == .original ? "o" : "p", modifiers: .command)
        .help(track == .original ? "Play your voice as recorded (⌘O). Switches at the same moment." : "Play your voice after Crisp (⌘P). Switches at the same moment.")
    }
}
