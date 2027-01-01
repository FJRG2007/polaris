import SwiftUI

extension Agent {
    var stateKey: String { "state.\(state)" }
    var symbol: String {
        switch state {
        case "waiting": return "hand.raised.fill"
        case "working": return "circle.dotted"
        case "failed": return "exclamationmark.triangle.fill"
        default: return "checkmark.circle"
        }
    }
    var colour: Color {
        switch state {
        case "waiting": return .orange
        case "working": return .polaris
        case "failed": return .red
        default: return .secondary
        }
    }
    var ago: String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parser.date(from: at) ?? ISO8601DateFormatter().date(from: at) else { return "" }
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .abbreviated
        return formatter.localizedString(for: date, relativeTo: Date())
    }
}

/// The agents, the ones waiting first.
struct HomeView: View {
    @EnvironmentObject private var store: Store

    var body: some View {
        List {
            if let error = store.error {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            NavigationLink { TalkView() } label: { Label("home.talk", systemImage: "waveform") }
            NavigationLink { NewTaskView() } label: { Label("home.new", systemImage: "plus") }
            if !store.loaded {
                ProgressView()
            } else if store.home.agents.isEmpty {
                Text("home.empty").foregroundStyle(.secondary)
            }
            ForEach(store.home.agents) { agent in
                NavigationLink { AgentView(id: agent.id) } label: { AgentRow(agent: agent) }
            }
            NavigationLink { UsageView() } label: { Label("home.usage", systemImage: "gauge") }
            Button("home.signOut", role: .destructive) { store.signOut() }
        }
        .navigationTitle("Polaris")
        .navigationDestination(isPresented: Binding(get: { store.opened != nil }, set: { if !$0 { store.opened = nil } })) {
            if let agent = store.opened { AgentView(id: agent.id) }
        }
        .task { await store.refresh() }
        .refreshable { await store.refresh() }
    }
}

struct AgentRow: View {
    let agent: Agent

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: agent.symbol).foregroundStyle(agent.colour).accessibilityHidden(true)
            VStack(alignment: .leading) {
                Text(agent.title).lineLimit(2)
                Text([NSLocalizedString(agent.stateKey, comment: ""), agent.project, agent.ago].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
