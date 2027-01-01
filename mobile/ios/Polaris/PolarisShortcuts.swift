import AppIntents

/// What Siri and the Shortcuts app offer with no setup. The unlock one is what an NFC automation runs: Shortcuts >
/// Automation > NFC > the tag > "Unlock <door> with Polaris".
@available(iOS 17.0, *)
struct PolarisShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: OpenDoorIntent(),
            phrases: [
                "Unlock \(\.$target) with \(.applicationName)",
                "Open \(\.$target) with \(.applicationName)"
            ],
            shortTitle: "Unlock a door",
            systemImageName: "lock.open"
        )
        AppShortcut(
            intent: RunControlIntent(),
            phrases: [
                "Toggle \(\.$target) with \(.applicationName)",
                "Run \(\.$target) with \(.applicationName)"
            ],
            shortTitle: "Toggle a control",
            systemImageName: "power"
        )
    }
}
