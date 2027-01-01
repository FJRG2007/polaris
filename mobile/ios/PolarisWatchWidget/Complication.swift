import SwiftUI
import WidgetKit

/// How many agents wait for you; a tap opens the first. The app writes the number and reloads this.
struct Waiting: TimelineEntry {
    let date: Date
    let count: Int?
}

struct WaitingProvider: TimelineProvider {
    private func entry() -> Waiting {
        Waiting(date: Date(), count: UserDefaults(suiteName: "group.app.polaris.mobile")?.object(forKey: "waiting") as? Int)
    }

    func placeholder(in context: Context) -> Waiting { Waiting(date: Date(), count: 0) }

    func getSnapshot(in context: Context, completion: @escaping (Waiting) -> Void) { completion(entry()) }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Waiting>) -> Void) {
        completion(Timeline(entries: [entry()], policy: .never))
    }
}

struct ComplicationView: View {
    let entry: Waiting

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Image(systemName: "hand.raised.fill").font(.caption2)
                Text(entry.count.map(String.init) ?? "-").font(.headline)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("widget.name") + Text(": \(entry.count ?? 0)"))
        .widgetURL(URL(string: "polariswatch://waiting"))
        .containerBackground(.clear, for: .widget)
    }
}

@main
struct PolarisComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.polaris.waiting", provider: WaitingProvider()) { ComplicationView(entry: $0) }
            .configurationDisplayName(Text("widget.name"))
            .description(Text("widget.about"))
            .supportedFamilies([.accessoryCircular, .accessoryCorner])
    }
}
