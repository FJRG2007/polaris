import UIKit
import UserNotifications

/// An agent asking permission, shown by iOS (and on the watch) with Allow and Deny, and answered from the
/// notification through the same route the browser's buttons use. Sent only where the Polaris has an Apple key
/// (Admin > Integrations > Apple push).
final class Approvals: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Approvals()
    private static let category = "POLARIS_APPROVAL"
    private var token: String?
    private var sent: [String: Date] = [:]
    private var asked = false

    func start() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let allow = UNNotificationAction(identifier: "allow", title: String(localized: "approval.allow"), options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: "deny", title: String(localized: "approval.deny"), options: [.authenticationRequired, .destructive])
        center.setNotificationCategories([UNNotificationCategory(identifier: Self.category, actions: [allow, deny], intentIdentifiers: [])])
    }

    /// Called once a Polaris is open: asks to notify, then hands it this phone's token.
    @MainActor
    func register(with host: Host) {
        if !asked {
            asked = true
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
                if granted { Task { @MainActor in UIApplication.shared.registerForRemoteNotifications() } }
            }
        }
        guard let token else { return }
        if let last = sent[host.id], Date().timeIntervalSince(last) < 600 { return }
        sent[host.id] = Date()
        Task { _ = await post(host, "/api/mobile/voip-token", ["token": token, "alert": true]) }
    }

    @MainActor
    func took(token data: Data) {
        token = data.map { String(format: "%02x", $0) }.joined()
        sent = [:]
        if let host = ServerStore.active { register(with: host) }
    }

    @MainActor
    private func post(_ host: Host, _ path: String, _ body: [String: Any]) async -> [String: Any]? {
        guard let url = URL(string: host.origin + path),
              var request = await IncomingCalls.shared.authorized(url, for: host) else { return nil }
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let (data, response) = try? await URLSession.shared.data(for: request, delegate: IpAccess.Trust(followRedirects: false)),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    @MainActor
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let choice = response.actionIdentifier
        guard choice == "allow" || choice == "deny", let requestId = info["requestId"] as? String, requestId.count == 36,
              let host = ServerStore.find(origin: info["origin"] as? String ?? "") ?? ServerStore.active else { return }
        let said = await post(host, "/api/agents/sessions/permission", ["requestId": requestId, "choice": choice])
        let value = said?["value"] as? [String: Any]
        if value?["status"] != nil { return }
        // Not taken: say why, so nobody believes the agent went on.
        let content = UNMutableNotificationContent()
        content.title = (value?["error"] as? String) ?? String(localized: "approval.failed")
        try? await center.add(UNNotificationRequest(identifier: requestId, content: content, trigger: nil))
    }
}
