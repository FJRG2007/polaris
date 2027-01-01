import UIKit
import WebKit
import WidgetKit

/// `polaris://places/action?device=<id>&action=unlock`, what a written NFC tag or a link holds. It only names a door:
/// the app asks before anything, then for Face ID.
struct DoorLink: Equatable {
    let device: String
    let action: String

    static func read(_ value: String) -> DoorLink? {
        guard value.count <= 512, let parts = URLComponents(string: value), parts.scheme?.lowercased() == "polaris",
              parts.host?.lowercased() == "places", parts.path == "/action" else { return nil }
        let items = parts.queryItems ?? []
        guard let device = items.first(where: { $0.name == "device" })?.value, UUID(uuidString: device) != nil,
              let action = items.first(where: { $0.name == "action" })?.value, Control.isProtected(action)
        else { return nil }
        return DoorLink(device: device.lowercased(), action: action)
    }

    static func url(device: String, action: String) -> URL? {
        URL(string: "polaris://places/action?device=\(device)&action=\(action)")
    }
}

/// The app's side of the widgets: it hands them the session, and it finishes the presses that open a door.
@MainActor
enum DoorOpening {
    /// Keep the widgets' copy of the session as the page has it now, and read the controls again.
    static func share(_ web: WKWebView, host: Host) {
        Task { @MainActor in
            let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
            let name = URL(string: host.origin)?.host ?? ""
            let cookie = cookies
                .filter { $0.domain == name || ($0.domain.hasPrefix(".") && name.hasSuffix($0.domain)) }
                .map { "\($0.name)=\($0.value)" }
                .joined(separator: "; ")
            let agent = (try? await web.evaluateJavaScript("navigator.userAgent")) as? String
            guard !cookie.isEmpty, let agent else { return SharedStore.saveSession(nil) }
            SharedStore.saveSession(SharedStore.Session(origin: host.origin, cookie: cookie, userAgent: agent))
            // Signed out or no house: what the widgets remember goes too.
            do { _ = try await ControlsApi.refresh() } catch let failure as ControlsApi.Failure {
                if failure.status == 401 || failure.status == 403 { SharedStore.saveControls([]) }
            } catch {}
            WidgetCenter.shared.reloadAllTimelines()
            if #available(iOS 17.0, *) { PolarisShortcuts.updateAppShortcutParameters() }
        }
    }

    /// Recognize the owner, then send: register the key, take a challenge for this very action, sign it.
    static func open(_ pending: SharedStore.Pending, tell: @escaping (String) -> Void) {
        Task { @MainActor in
            do {
                let reason = String(format: String(localized: "controls.reason"), pending.name)
                let target = "\(pending.action):\(pending.id)"
                var challenge = ""
                let proof = try await DoorKey.sign(reason: reason) { publicKey in
                    _ = try await ControlsApi.send(
                        "/api/mobile/device-key", method: "POST", body: ["publicKey": publicKey, "platform": "ios"]
                    )
                    let answer = try await ControlsApi.send(
                        "/api/mobile/controls/run?id=\(pending.id)&kind=device&action=\(pending.action)"
                    )
                    let body = try JSONSerialization.jsonObject(with: answer) as? [String: Any]
                    challenge = body?["challenge"] as? String ?? ""
                    return "control-run:\(target):\(challenge)"
                }
                let answer = try await ControlsApi.send("/api/mobile/controls/run", method: "POST", body: [
                    "id": pending.id, "kind": "device", "action": pending.action,
                    "proof": ["challenge": challenge, "publicKey": proof.publicKey, "signature": proof.signature]
                ])
                let said = (try? JSONSerialization.jsonObject(with: answer) as? [String: Any])?["text"] as? String
                tell("\(pending.name): \(said ?? "")")
                _ = try? await ControlsApi.refresh()
                WidgetCenter.shared.reloadAllTimelines()
            } catch let failure as ControlsApi.Failure {
                tell(failure.message)
            } catch {
                // A canceled Face ID is the person's choice, said plainly.
                tell(String(localized: "controls.notRecognized"))
            }
        }
    }
}
