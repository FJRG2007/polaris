import AppIntents
import SwiftUI
import WidgetKit

/// Polaris on the home and lock screens: the person's controls, one press each. A press that unlocks or opens goes
/// to the app for Face ID.
@main
struct PolarisWidgets: WidgetBundle {
    var body: some Widget { ControlsWidget() }
}

/// Which controls this widget shows. Left empty, the ones starred in Places.
struct PickControlsIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose controls"
    static var description = IntentDescription("Pick what this widget shows.")

    @Parameter(title: "Controls")
    var controls: [ControlEntity]?
}

struct ControlsEntry: TimelineEntry {
    let date: Date
    let controls: [Control]
    let signedIn: Bool
}

struct ControlsProvider: AppIntentTimelineProvider {
    private func entry(_ configuration: PickControlsIntent, _ all: [Control]) -> ControlsEntry {
        let picked = configuration.controls?.map(\.id) ?? []
        let shown: [Control]
        if picked.isEmpty {
            let starred = all.filter(\.favorite)
            shown = starred.isEmpty ? all : starred
        } else {
            shown = picked.compactMap { id in all.first { $0.id == id } }
        }
        return ControlsEntry(date: Date(), controls: shown, signedIn: SharedStore.session() != nil)
    }

    func placeholder(in context: Context) -> ControlsEntry {
        ControlsEntry(date: Date(), controls: [], signedIn: true)
    }

    func snapshot(for configuration: PickControlsIntent, in context: Context) async -> ControlsEntry {
        entry(configuration, SharedStore.controls())
    }

    func timeline(for configuration: PickControlsIntent, in context: Context) async -> Timeline<ControlsEntry> {
        // The last answer stands when the instance cannot be reached.
        let all = (try? await ControlsApi.refresh()) ?? SharedStore.controls()
        return Timeline(entries: [entry(configuration, all)], policy: .after(Date().addingTimeInterval(15 * 60)))
    }
}

struct ControlsWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "app.polaris.controls", intent: PickControlsIntent.self, provider: ControlsProvider()) {
            ControlsView(entry: $0)
                .containerBackground(for: .widget) { Color(red: 0x0B / 255, green: 0x0C / 255, blue: 0x0E / 255) }
        }
        .configurationDisplayName("Controls")
        .description("Lights, locks, scenes and routines of your Polaris.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular])
    }
}

private func symbol(_ control: Control) -> String {
    switch control.type {
    case "light": return control.state == "on" ? "lightbulb.fill" : "lightbulb"
    case "lock": return control.state == "locked" ? "lock.fill" : "lock.open.fill"
    case "opener": return "door.left.hand.closed"
    case "scene": return "sparkles"
    case "routine": return "play.fill"
    default: return "power"
    }
}

/// One control as a button: the intent that does its one action.
private struct ControlButton<Label: View>: View {
    let control: Control
    @ViewBuilder let label: () -> Label

    var body: some View {
        if let action = control.primaryAction {
            if Control.isProtected(action) {
                Button(intent: OpenDoorIntent(id: control.id, name: control.name), label: label)
                    .buttonStyle(.plain)
            } else {
                Button(intent: RunControlIntent(id: control.id, name: control.name), label: label)
                    .buttonStyle(.plain)
            }
        } else {
            label()
        }
    }
}

struct ControlsView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ControlsEntry

    private var limit: Int {
        switch family {
        case .systemSmall: return 2
        case .systemMedium: return 4
        case .systemLarge: return 8
        default: return 1
        }
    }

    var body: some View {
        let shown = Array(entry.controls.prefix(limit))
        if !entry.signedIn {
            note("controls.signedOut")
        } else if shown.isEmpty {
            note("controls.empty")
        } else if family == .accessoryCircular {
            ControlButton(control: shown[0]) {
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: symbol(shown[0])).font(.title2)
                }
            }
        } else if family == .accessoryRectangular {
            ControlButton(control: shown[0]) {
                HStack {
                    Image(systemName: symbol(shown[0]))
                    Text(shown[0].name).lineLimit(2)
                }
            }
        } else {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: family == .systemSmall ? 1 : 2)) {
                ForEach(shown) { control in
                    ControlButton(control: control) { tile(control) }
                }
            }
        }
    }

    private func tile(_ control: Control) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol(control)).frame(width: 22)
            Text(control.name).font(.footnote.weight(.medium)).lineLimit(2)
            Spacer(minLength: 0)
        }
        .padding(8)
        .frame(maxWidth: .infinity, minHeight: 44)
        .foregroundStyle(.white)
        .background(
            control.state == "on" ? Color(red: 0x7E / 255, green: 0x4F / 255, blue: 0xEE / 255).opacity(0.45)
                : Color.white.opacity(0.08),
            in: RoundedRectangle(cornerRadius: 10)
        )
        .opacity(control.online ? 1 : 0.45)
    }

    private func note(_ key: LocalizedStringKey) -> some View {
        Text(key).font(.caption).multilineTextAlignment(.center).foregroundStyle(.secondary)
    }
}
