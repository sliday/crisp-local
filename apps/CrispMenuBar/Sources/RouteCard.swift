import SwiftUI

struct RouteCard: View {
    @ObservedObject var controller: CrispController
    @ObservedObject var bridge: AudioBridge
    @AppStorage("hideBluetoothHint") private var hideHint = false
    @Environment(\.accessibilityReduceMotion) private var still
    private var side: Side { bridge.side }
    private var settings: Binding<AudioSettings> { $controller.settings }
    private var enabled: Binding<Bool> { side == .mic ? settings.micEnabled : settings.speakerEnabled }
    private var accentOn: Bool { controller.settings.accent(side) && controller.engines.hasAccent }
    private var problem: Bool { bridge.blocked || bridge.error != nil }
    private var uid: Binding<String> { side == .mic ? settings.micUID : settings.speakerUID }

    private var explanation: String {
        let heard = side == .mic ? "Callers hear you with your background noise." : "You hear callers with their background noise."
        if bridge.loading { return heard + " The voice model is loading and takes over when it is ready." }
        if bridge.uncleaned { return heard + (bridge.why.map { " Reason: \($0)." } ?? "") + " Crisp keeps trying to start the noise engine." }
        if bridge.status.hasPrefix("Last call") { return "Show the last calls" }
        return bridge.running && bridge.bypass ? heard + " Turn the switch on to clean the sound."
            : bridge.running ? bridge.status + (bridge.engine.map { ". Processed by \($0) on this Mac." } ?? "") : bridge.status
    }

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: problem ? "exclamationmark.triangle.fill" : side.symbol)
                    .foregroundStyle(problem ? .orange : enabled.wrappedValue ? CrispStyle.green : .secondary)
                    .font(.system(size: 14, weight: .semibold))
                    .frame(width: 18)

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(side.title)
                            .font(.system(size: 13.5, weight: .semibold))
                        if accentOn {
                            Text("Accent")
                                .font(.system(size: 9.5, weight: .semibold))
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Color.purple.opacity(0.18), in: Capsule())
                                .foregroundStyle(.purple)
                        }
                    }
                    HStack(spacing: 4) {
                        if bridge.status.hasPrefix("Last call") {
                            Button(action: controller.showCalls) { status }.buttonStyle(.plain).accessibilityHint("Shows the last calls in Settings")
                        } else { status }
                        if side == .mic, !bridge.running, let app = controller.directApp {
                            Button { controller.setQuietApps(controller.quietApps + [app]) } label: { Image(systemName: "xmark").font(.system(size: 9)).padding(6).contentShape(Rectangle()) }
                                .padding(-6)
                                .buttonStyle(.plain)
                                .accessibilityLabel("Do not say this about \(app) again")
                                .help("\(app) may use the real microphone. Do not show this again. Settings → Devices & Routing brings it back.")
                        }
                    }
                        .font(.system(size: 11))
                        .foregroundStyle(bridge.uncleaned ? .orange : bridge.running && !bridge.bypass ? CrispStyle.green : .secondary)
                        .lineLimit(1)
                        .help(explanation)
                }

                Spacer(minLength: 0)

                Toggle(side.title, isOn: enabled)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .keyboardShortcut(side == .mic ? "1" : "2", modifiers: .command)
                    .help("On: clean the sound. Off: pass it through, the call stays connected. (⌘\(side == .mic ? 1 : 2))")
            }

            HStack(spacing: 6) {
                deviceMenu
                if let removed = bridge.removed, bridge.running, !bridge.bypass {
                    Text("−\(removed) dB noise").font(.system(size: 10.5)).monospacedDigit().foregroundStyle(.secondary).fixedSize()
                        .help("Average noise removed in this call. At 20 dB the noise sounds about a quarter as loud, at 40 dB it is almost gone.")
                        .accessibilityLabel("\(removed) decibels of noise removed in this call")
                } else if let note = strengthNote {
                    Button(note, action: controller.showQuality).buttonStyle(.plain).font(.system(size: 10.5)).foregroundStyle(.secondary).fixedSize()
                        .help("You chose less than full noise reduction for this device. Click to change it in Settings.")
                }
            }

            if let device = controller.standIn(side) {
                HStack {
                    Text("Until it is back:").foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Button(side == .mic ? "Use Mac Mic" : "Use Mac Speakers") { controller.useStandIn(side) }
                        .help("Use \(device.name) now. Crisp goes back to your own device when it is connected again.")
                }
                .buttonStyle(.plain)
                .font(.system(size: 11))
            }

            if let own = controller.waitingFor(side) {
                Text("Stands in until \(own) is back").font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .help("Crisp goes back to \(own) when it is connected again. Choose another device in the menu to stop this.")
            }

            if side == .mic, !hideHint, controller.resolved(.mic)?.lowQualityMic == true,
               let better = controller.snapshot.eligibleMics.first(where: { $0.transportBadge == "Built-in" }) {
                HStack(spacing: 6) {
                    Text("Bluetooth mic: phone quality").foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Button("Use Mac Mic") { controller.settings.micUID = better.uid }.help("Use \(better.name). Your headset still plays the call, in better quality.")
                    Button { hideHint = true } label: { Image(systemName: "xmark") }.accessibilityLabel("Do not show this hint again")
                }
                .buttonStyle(.plain)
                .font(.system(size: 11))
            }

            Spectrogram(
                meter: bridge.spectrum,
                active: bridge.running,
                bypass: bridge.bypass
            )

            if let message = bridge.error {
                ErrorDetail(message: message)
            }
        }
        .card()
    }

    private var status: some View {
        Text(bridge.status)
            .accessibilityLabel(Spoken.text(bridge.status))
            .contentTransition(.opacity)
            .animation(still ? nil : .easeOut(duration: 0.2), value: bridge.status)
    }

    private var strengthNote: String? {
        guard enabled.wrappedValue, !accentOn, controller.engines.df.available, side == .speaker || controller.settings.backend == .deepFilter, controller.resolved(side) != nil else { return nil }
        return Strength.note(controller.settings.mix(side).strength)
    }

    private var deviceMenu: some View {
        let devices = controller.choices(side)
        let current = controller.resolved(side)?.name ?? "No device"
        return Menu {
            Picker(side.title, selection: uid) {
                Text("Automatic").tag("auto")
                if uid.wrappedValue != "auto" && controller.resolved(side) == nil {
                    Text(controller.missing(side)).tag(uid.wrappedValue)
                }
                Divider()
                ForEach(devices) { device in
                    Text("\(device.name) · \(device.transportBadge)").tag(device.uid)
                }
            }
            .pickerStyle(.inline)
        } label: {
            Text((uid.wrappedValue == "auto" ? "Auto · " : "") + DeviceName.short(current))
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .help(current)
        .menuStyle(.borderlessButton)
        .menuIndicator(.visible)
        .tint(.secondary)
        .font(.system(size: 11.5))
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .frame(height: 22)
        .background(.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 6))
        .accessibilityLabel("Physical " + side.title)
        .accessibilityValue(current)
    }
}

struct MixSlider: View {
    let title: String
    @Binding var value: Double
    var range: ClosedRange<Double> = 20...100
    var unit = "dB"
    var presets: [(String, Double)] = []
    var body: some View {
        HStack(spacing: 8) {
            Text(title)
            Spacer(minLength: 8)
            Slider(value: Binding(get: { value }, set: { value = $0.rounded() }), in: range)
                .frame(width: 150)
                .controlSize(.small)
            Text("\(Int(value)) \(unit)")
                .monospacedDigit()
                .frame(width: 48, alignment: .trailing)
                .foregroundStyle(.secondary)
            ForEach(presets, id: \.0) { name, preset in
                let on = Strength.label(value) == name
                Button { value = preset } label: {
                    // The wider bold name keeps its room, so the slider does not move.
                    Text(name).fontWeight(.semibold).hidden().overlay { Text(name).fontWeight(on ? .semibold : .regular).fixedSize() }
                }
                    .buttonStyle(.plain)
                    .foregroundStyle(on ? AnyShapeStyle(CrispStyle.button) : AnyShapeStyle(.secondary))
                    .help("\(Int(preset)) \(unit)")
                    .accessibilityLabel("\(name) \(title), \(Int(preset)) \(unit)")
                    .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .font(.callout)
    }
}

struct QuickMix: View {
    @Binding var mix: Mix
    let side: Side
    let showStrength: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if showStrength {
                MixSlider(title: "Noise Reduction", value: $mix.strength, range: 20...100, presets: Strength.presets)
            }
            if side == .mic {
                Toggle(isOn: $mix.focus) {
                    Text("Voice Focus")
                    Text("Reduce distant voices and room echo")
                }
            }
            Toggle(isOn: $mix.agc) {
                Text("Auto Volume")
                Text("Raise quiet speech to an even level")
            }
        }
        .tint(CrispStyle.button)
    }
}
