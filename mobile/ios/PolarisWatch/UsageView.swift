import SwiftUI

/// What is left on each plan, the figures the Usage screen shows.
struct UsageView: View {
    @EnvironmentObject private var store: Store
    @State private var usage: Usage?
    @State private var error: String?

    var body: some View {
        List {
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            if let usage {
                if usage.accounts.isEmpty { Text("usage.none").foregroundStyle(.secondary) }
                ForEach(usage.accounts) { account in
                    Section(account.name) {
                        ForEach(Array(account.windows.enumerated()), id: \.offset) { _, window in
                            row(window)
                        }
                        if account.windows.isEmpty { Text("usage.unknown").foregroundStyle(.secondary) }
                    }
                }
            } else if error == nil {
                ProgressView()
            }
        }
        .navigationTitle("home.usage")
        .task {
            do { usage = try await store.api.get("usage", as: Usage.self) }
            catch let refused as ApiError { error = refused.text }
            catch {}
        }
    }

    @ViewBuilder
    private func row(_ window: Usage.Window) -> some View {
        let name = window.label ?? NSLocalizedString("usage.\(window.kind)", value: window.kind, comment: "")
        if let left = percentLeft(window.used) {
            Gauge(value: Double(left), in: 0...100) {
                Text(name)
            } currentValueLabel: {
                Text(String(format: NSLocalizedString("usage.left", comment: ""), left))
            }
            .gaugeStyle(.accessoryLinearCapacity)
        } else {
            Text(name)
        }
    }
}
