import Foundation

/// One thing Places lets this person work: a device, a scene or a routine (`GET /api/mobile/controls`).
struct Control: Codable, Equatable, Identifiable {
    let id: String
    let kind: String
    let type: String
    let name: String
    let state: String?
    let online: Bool
    let favorite: Bool
    let actions: [String]

    /// What one press does, or nil when there is nothing to press. The same rule as the Android widgets
    /// (`Controls.primary`).
    var primaryAction: String? {
        if actions.contains("run") { return "run" }
        if kind == "scene" {
            let next = state == "on" ? "turn-off" : "turn-on"
            return actions.contains(next) ? next : nil
        }
        if actions.contains("unlock") || actions.contains("lock") {
            let next = state == "locked" ? "unlock" : "lock"
            if actions.contains(next) { return next }
        }
        if actions.contains("turn-on") {
            return state == "on" && actions.contains("turn-off") ? "turn-off" : "turn-on"
        }
        return actions.contains("open") ? "open" : nil
    }

    /// The action that lets somebody in, when this has one.
    var entryAction: String? {
        actions.contains("unlock") ? "unlock" : actions.contains("open") ? "open" : nil
    }

    static func isProtected(_ action: String) -> Bool { action == "unlock" || action == "open" }
}

/// The controls of the Polaris open in the app, asked as its signed-in session.
enum ControlsApi {
    struct Failure: LocalizedError {
        let status: Int
        let message: String
        var errorDescription: String? { message }
    }

    static var signedOut: Failure { Failure(status: 401, message: String(localized: "controls.signedOut")) }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 15
        return URLSession(configuration: config)
    }()

    /// One request. A refusal carries the instance's own sentence.
    static func send(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        guard let signed = SharedStore.session(), let url = URL(string: signed.origin + path) else { throw signedOut }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue(signed.cookie, forHTTPHeaderField: "Cookie")
        // The session is bound to the app's browser: the same name, or the instance takes this for another one.
        request.setValue(signed.userAgent, forHTTPHeaderField: "User-Agent")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request, delegate: NoRedirect())
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw signedOut }
        guard (200..<300).contains(status) else {
            let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(status: status, message: said ?? String(localized: "controls.failed"))
        }
        return data
    }

    private struct Listing: Decodable { let controls: [Control] }

    /// Read again and kept, so a widget draws the last answer at once.
    static func refresh() async throws -> [Control] {
        let controls = try JSONDecoder().decode(Listing.self, from: await send("/api/mobile/controls")).controls
        SharedStore.saveControls(controls)
        return controls
    }

    /// Do one thing that needs no proof.
    static func run(id: String, kind: String, action: String) async throws {
        _ = try await send("/api/mobile/controls/run", method: "POST", body: ["id": id, "kind": kind, "action": action])
    }

    /// The redirect of a signed-out or moved instance is not followed with the session.
    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }
}
