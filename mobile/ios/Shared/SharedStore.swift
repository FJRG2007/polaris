import Foundation
import Security

/// What the app and its widgets both read: the signed-in session of the Polaris open now, the last list of controls,
/// and a press waiting for the app to finish it.
///
/// The two are one signed bundle with one App Group. An install re-signed by SideStore or AltStore gets the group
/// renamed and lists the new name in `ALTAppGroups`.
enum SharedStore {
    /// The session of one Polaris, as the app's own page sends it.
    struct Session: Codable, Equatable {
        let origin: String
        let cookie: String
        let userAgent: String
    }

    /// A press that has to be finished in the app: opening or unlocking, which needs Face ID.
    struct Pending: Codable, Equatable {
        let id: String
        let kind: String
        let action: String
        let name: String
        var made = Date()

        /// A press nobody finished is forgotten, so a door never opens long after it was asked for.
        var isFresh: Bool { abs(made.timeIntervalSinceNow) < 60 }
    }

    static let pendingPosted = Notification.Name("app.polaris.pending-control")

    static let group: String = {
        let renamed = Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String]
        return renamed?.first(where: { $0.contains("app.polaris.mobile") }) ?? "group.app.polaris.mobile"
    }()

    private static var defaults: UserDefaults { UserDefaults(suiteName: group) ?? .standard }

    // MARK: Session (Keychain)

    private static func query(shared: Bool) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.polaris.widgets",
            kSecAttrAccount as String: "session"
        ]
        if shared { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    /// Nil forgets it. A build signed without the group keeps it for the app alone: Siri and Shortcuts still work.
    static func saveSession(_ session: Session?) {
        for shared in [true, false] { SecItemDelete(query(shared: shared) as CFDictionary) }
        guard let session, let data = try? JSONEncoder().encode(session) else { return }
        for shared in [true, false] {
            var item = query(shared: shared)
            item[kSecValueData as String] = data
            // Widgets refresh while the phone is locked. Never in a backup, never on another phone.
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { return }
        }
    }

    static func session() -> Session? {
        for shared in [true, false] {
            var item = query(shared: shared)
            item[kSecReturnData as String] = true
            var found: CFTypeRef?
            if SecItemCopyMatching(item as CFDictionary, &found) == errSecSuccess, let data = found as? Data {
                return try? JSONDecoder().decode(Session.self, from: data)
            }
        }
        return nil
    }

    // MARK: Controls and the pending press

    static func saveControls(_ controls: [Control]) {
        if let data = try? JSONEncoder().encode(controls) { defaults.set(data, forKey: "controls") }
    }

    static func controls() -> [Control] {
        guard let data = defaults.data(forKey: "controls") else { return [] }
        return (try? JSONDecoder().decode([Control].self, from: data)) ?? []
    }

    static func ask(_ pending: Pending) {
        if let data = try? JSONEncoder().encode(pending) { defaults.set(data, forKey: "pending") }
        NotificationCenter.default.post(name: pendingPosted, object: nil)
    }

    /// The press waiting, taken once.
    static func takePending() -> Pending? {
        guard let data = defaults.data(forKey: "pending") else { return nil }
        defaults.removeObject(forKey: "pending")
        guard let pending = try? JSONDecoder().decode(Pending.self, from: data), pending.isFresh else { return nil }
        return pending
    }
}
