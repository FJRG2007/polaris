import SwiftUI

extension Color {
    /// The dashboard's primary (packages/ui/src/styles/tokens.css).
    static let polaris = Color(red: 0x7E / 255, green: 0x4F / 255, blue: 0xEE / 255)
}

@main
struct PolarisWatchApp: App {
    @StateObject private var store = Store()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                if store.signedIn {
                    HomeView()
                } else {
                    PairView()
                }
            }
            .environmentObject(store)
            .tint(.polaris)
            .onChange(of: phase) { _, next in
                if next == .active { Task { await store.refresh() } }
            }
            .onOpenURL { _ in
                Task {
                    await store.refresh()
                    store.openFirstWaiting()
                }
            }
        }
    }
}
