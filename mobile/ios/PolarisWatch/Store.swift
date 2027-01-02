import Foundation
import Security
import WatchConnectivity
import WidgetKit

/// The key the watch holds, in the Keychain; the server's address beside it.
enum Credential {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "app.polaris.watch",
        kSecAttrAccount as String: "key"
    ]

    static var token: String? {
        var out: AnyObject?
        let read = query.merging([kSecReturnData as String: true]) { a, _ in a }
        guard SecItemCopyMatching(read as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String?) {
        SecItemDelete(query as CFDictionary)
        guard let token else { return }
        var add = query
        add[kSecValueData as String] = Data(token.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}

@MainActor
final class Store: NSObject, ObservableObject {
    static let group = "group.app.polaris.mobile"

    @Published var origin: String = UserDefaults.standard.string(forKey: "origin") ?? ""
    @Published var signedIn = Credential.token != nil
    @Published var home = Home.empty
    @Published var loaded = false
    @Published var code: String?
    @Published var error: String?
    /// The agent the complication opened.
    @Published var opened: Agent?

    var api: Api { Api(origin: origin, token: Credential.token) }

    private var pairing: Task<Void, Never>?

    override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func refresh() async {
        guard signedIn else { return }
        do {
            let read = try await api.get("home", as: Home.self)
            home = read
            error = nil
            share(read)
        } catch let refused as ApiError {
            if refused.status == 401 { signOut() }
            error = refused.text
        } catch {}
        loaded = true
    }

    func openFirstWaiting() {
        opened = home.agents.first { $0.state == "waiting" }
    }

    /// Ask the server for a code, show it, and wait for somebody signed in to accept it.
    func pair(address: String) {
        guard let origin = serverOrigin(address) else {
            error = NSLocalizedString("error.address", comment: "")
            return
        }
        pairing?.cancel()
        self.origin = origin
        error = nil
        pairing = Task {
            let open = Api(origin: origin, token: nil)
            do {
                let data = try await open.post("authorize", ["deviceName": "Apple Watch"])
                let said = try open.decode(data, as: Opened.self)
                code = said.userCode
                try await wait(for: said.deviceCode, on: open, every: Double(said.pollMs) / 1000)
            } catch let refused as ApiError {
                error = refused.text
            } catch {}
            code = nil
        }
    }

    func cancelPairing() {
        pairing?.cancel()
        code = nil
    }

    private struct Opened: Decodable {
        let userCode: String
        let deviceCode: String
        let pollMs: Int
    }

    private struct Claim: Decodable {
        let status: String
        let token: String?
    }

    private func wait(for deviceCode: String, on open: Api, every seconds: Double) async throws {
        while !Task.isCancelled {
            let data = try await open.post("authorize/claim", ["deviceCode": deviceCode])
            let claim = try open.decode(data, as: Claim.self)
            if claim.status == "approved", let token = claim.token { return signIn(open.origin, token) }
            if claim.status != "pending" {
                error = NSLocalizedString("pair.refused", comment: "")
                return
            }
            try await Task.sleep(nanoseconds: UInt64(max(seconds, 1) * 1_000_000_000))
        }
    }

    private func signIn(_ origin: String, _ token: String) {
        Credential.save(token)
        UserDefaults.standard.set(origin, forKey: "origin")
        self.origin = origin
        signedIn = true
        loaded = false
        error = nil
        Task { await refresh() }
    }

    func signOut() {
        Credential.save(nil)
        signedIn = false
        home = .empty
        loaded = false
        share(.empty)
    }

    private func share(_ home: Home) {
        UserDefaults(suiteName: Self.group)?.set(home.waiting, forKey: "waiting")
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// A code the phone sent: claimed here, so the watch gets a key of its own.
    fileprivate func take(_ message: [String: Any]) {
        guard let raw = message["origin"] as? String, let origin = serverOrigin(raw),
              let code = message["code"] as? String, code.count <= 256, !signedIn else { return }
        pairing?.cancel()
        pairing = Task {
            do { try await wait(for: code, on: Api(origin: origin, token: nil), every: 2) }
            catch let refused as ApiError { error = refused.text }
            catch {}
        }
    }
}

extension Store: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor in self.take(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        Task { @MainActor in self.take(userInfo) }
    }
}
