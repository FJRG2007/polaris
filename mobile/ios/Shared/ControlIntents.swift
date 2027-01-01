import AppIntents
import Foundation
import WidgetKit

/// The controls an intent can name: the last list read, refreshed when the instance answers.
private func known(_ matching: (Control) -> Bool) async -> [Control] {
    let controls = (try? await ControlsApi.refresh()) ?? SharedStore.controls()
    return controls.filter(matching)
}

/// Anything that can be worked without Face ID: a light, a switch, a lock to lock, a scene, a routine.
struct ControlEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Control" }
    static var defaultQuery = ControlQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct ControlQuery: EntityQuery {
    private func rows(_ matching: (Control) -> Bool) async -> [ControlEntity] {
        await known(matching).map { ControlEntity(id: $0.id, name: $0.name) }
    }

    func entities(for identifiers: [String]) async throws -> [ControlEntity] {
        await rows { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [ControlEntity] {
        await rows { !$0.actions.isEmpty }
    }
}

/// A door: something that can be unlocked or opened.
struct DoorEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Door" }
    static var defaultQuery = DoorQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct DoorQuery: EntityQuery {
    private func rows(_ matching: (Control) -> Bool) async -> [DoorEntity] {
        await known(matching).map { DoorEntity(id: $0.id, name: $0.name) }
    }

    func entities(for identifiers: [String]) async throws -> [DoorEntity] {
        await rows { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [DoorEntity] {
        await rows { $0.entryAction != nil }
    }
}

/// A press that needs no proof: from a widget button, Siri or a shortcut.
struct RunControlIntent: AppIntent {
    static var title: LocalizedStringResource = "Toggle a control"
    static var description = IntentDescription("Switches a light or switch, locks a lock, or runs a scene or routine.")

    @Parameter(title: "Control")
    var target: ControlEntity

    init() {}

    init(id: String, name: String) {
        target = ControlEntity(id: id, name: name)
    }

    func perform() async throws -> some IntentResult {
        // Read again: what a press does depends on the state now, not on what a widget drew.
        guard let control = await known({ $0.id == target.id }).first, let action = control.primaryAction else {
            throw ControlsApi.Failure(status: 404, message: String(localized: "controls.gone"))
        }
        // Unlocking is never done from here: it goes to the app, which asks for Face ID.
        if Control.isProtected(action) {
            throw ControlsApi.Failure(status: 403, message: String(localized: "controls.needsApp"))
        }
        try await ControlsApi.run(id: control.id, kind: control.kind, action: action)
        _ = try? await ControlsApi.refresh()
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

/// Unlock or open a door. Opens the app, which asks for Face ID before anything is sent: a lock screen widget, a
/// shortcut or an NFC tag never opens a door by itself.
struct OpenDoorIntent: AppIntent {
    static var title: LocalizedStringResource = "Unlock a door"
    static var description = IntentDescription("Unlocks or opens a door after Face ID.")
    static var openAppWhenRun = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Door")
    var target: DoorEntity

    init() {}

    init(id: String, name: String) {
        target = DoorEntity(id: id, name: name)
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        let action = SharedStore.controls().first { $0.id == target.id }?.entryAction ?? "unlock"
        SharedStore.ask(SharedStore.Pending(id: target.id, kind: "device", action: action, name: target.name))
        return .result()
    }
}
