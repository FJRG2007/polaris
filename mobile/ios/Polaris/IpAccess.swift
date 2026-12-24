import CryptoKit
import Foundation
import Security
import WebKit

/// An access link pasted as the address of a Polaris, the same reading as the desktop app's
/// (clients/desktop/src/shared/access-link.ts) and the Android app's AccessLink.java - keep them in step.
///
/// A Polaris with no domain yet is reached on its server's bare public IP, and that address refuses anything that does
/// not carry an access credential. An administrator creates an access link for it in Admin > Domains:
///
///     https://203.0.113.10/oauth/setup?access=<token>&ca=<sha256>
///
/// It is read as the address (the origin) plus the token, which the app exchanges once for the credential it then
/// sends with every request to that address (`IpAccess`). `ca` is the SHA-256 of the instance's local CA: the address
/// only has the certificate that CA issued, and the link, which came from a signed-in administrator, vouches for it.
struct AccessLink {
    /// `https://<address>[:port]`, the address to save.
    let origin: String
    /// The link's token, exchanged once for the credential.
    let token: String
    /// The local CA's SHA-256, lowercase hex, or nil when the link carries none.
    let ca: String?

    private static let tokenPattern = "^a1\\.\\d{1,15}\\.\\d{1,15}\\.[A-Za-z0-9_-]{8,32}\\.[A-Za-z0-9_-]{43}$"
    private static let namePattern = "^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$"

    /// The text as an access link, or nil when it is anything else - an address included.
    static func parse(_ raw: String?) -> AccessLink? {
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text.count <= 2048,
              let parts = URLComponents(string: text), parts.scheme?.lowercased() == "https",
              parts.user == nil, parts.password == nil, parts.percentEncodedPath == "/oauth/setup",
              let host = parts.host, isIpv4(host) else { return nil }
        let items = parts.queryItems ?? []
        guard let token = items.first(where: { $0.name == "access" })?.value,
              token.range(of: tokenPattern, options: .regularExpression) != nil else { return nil }
        let ca = items.first(where: { $0.name == "ca" })?.value?.lowercased()
        let port = parts.port
        let origin = "https://\(host)" + (port == nil || port == 443 ? "" : ":\(port!)")
        let pin = ca.flatMap { $0.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil ? $0 : nil }
        return AccessLink(origin: origin, token: token, ca: pin)
    }

    /// Whether `host` is a bare IPv4 address.
    static func isIpv4(_ host: String?) -> Bool {
        guard let host else { return false }
        let octets = host.split(separator: ".", omittingEmptySubsequences: false)
        return octets.count == 4 && octets.allSatisfy { octet in
            (1...3).contains(octet.count) && octet.allSatisfy(\.isASCII) && octet.allSatisfy(\.isNumber)
                && (Int(octet) ?? 256) <= 255
        }
    }

    /// The address to offer instead of `origin`: only when `origin` is a bare IPv4 address and the instance answered
    /// with a public name of its own.
    static func domainToOffer(origin: String, domain: String?) -> String? {
        guard var name = domain?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !name.isEmpty,
              isIpv4(URLComponents(string: origin)?.host) else { return nil }
        if name.hasSuffix(".") { name.removeLast() }
        guard name.range(of: namePattern, options: .regularExpression) != nil, !isIpv4(name) else { return nil }
        return "https://\(name)"
    }
}

/// A Polaris reached on its bare public IP through an access link: the credential the link was exchanged for, kept
/// per address in the Keychain (this device only, never in a backup, like `ChatKeyStore`'s key), sent with every
/// request to that address, and the local CA the link named trusted for that host alone.
///
/// Native requests carry it as `X-Polaris-Ip-Access` (`authorize`). The page cannot have a header added to every
/// request it makes, so it carries the same value the way Safari does, as the `polaris.ip_access` cookie
/// (`giveCookie`), which the instance verifies exactly like the header.
///
/// The pin is scoped to the host its link named: everywhere else - and on that host whenever the system already trusts
/// the chain - verification is the system's own.
enum IpAccess {
    static let header = "X-Polaris-Ip-Access"
    static let cookieName = "polaris.ip_access"
    static let path = "/api/polaris/ip-access"
    /// The credential's own lifetime on the instance.
    private static let cookieLifetime: TimeInterval = 400 * 24 * 60 * 60
    private static let service = "app.polaris.mobile.ip-access"

    struct Entry: Codable {
        let credential: String
        let ca: String?
    }

    private static let lock = NSLock()
    private static var cache: [String: Entry] = [:]
    private static var loaded = Set<String>()

    /// The entry kept for the origin `url` belongs to, or nil.
    static func entry(for url: URL?) -> Entry? {
        guard let url, let origin = ServerAddress.origin(url.absoluteString) else { return nil }
        return entry(origin: origin)
    }

    static func entry(origin: String) -> Entry? {
        lock.lock()
        defer { lock.unlock() }
        if loaded.contains(origin) { return cache[origin] }
        let (entry, settled) = read(origin)
        // A Keychain still locked (before the first unlock since boot) is asked again next time.
        if settled { loaded.insert(origin) }
        cache[origin] = entry
        return entry
    }

    /// Adds the credential to a request for an address reached by an access link; any other request is left as is.
    static func authorize(_ request: inout URLRequest) {
        if let entry = entry(for: request.url) { request.setValue(entry.credential, forHTTPHeaderField: header) }
    }

    /// Text typed where an address goes: an access link is exchanged for its credential and read as its address;
    /// anything else comes back as typed.
    static func fromTyped(_ text: String?) async -> (address: String?, error: String?) {
        guard let link = AccessLink.parse(text) else { return (text, nil) }
        if let error = await redeem(link) { return (nil, error) }
        return (link.origin, nil)
    }

    /// Exchanges the link's token for the credential and keeps it. The words to show when that failed, else nil. The
    /// token rides in the header for this one call: it is what lets the edge pass it.
    static func redeem(_ link: AccessLink) async -> String? {
        let host = URL(string: link.origin)?.host ?? link.origin
        let ca = link.ca ?? entry(origin: link.origin)?.ca
        guard let url = URL(string: link.origin + path) else { return String(localized: "access.refused") }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(link.token, forHTTPHeaderField: header)
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["token": link.token])
        let session = URLSession(configuration: .ephemeral, delegate: Trust(pins: ca.map { [host: $0] } ?? [:]), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            if status == 200, let credential = json?["credential"] as? String, wellFormed(credential) {
                keep(link.origin, Entry(credential: credential, ca: ca))
                return nil
            }
            if let said = json?["error"] as? String, !said.isEmpty { return String(said.prefix(200)) }
            return String(localized: "access.refused")
        } catch let error as URLError where [.serverCertificateUntrusted, .serverCertificateHasBadDate,
                                              .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
                                              .secureConnectionFailed, .cancelled].contains(error.code) {
            return String(format: String(localized: "access.certificate"), host)
        } catch {
            return String(format: String(localized: "access.unreachable"), host)
        }
    }

    /// The domain to offer instead of `origin`, or nil. Asked only of an address kept here.
    static func domainOffer(_ origin: String) async -> String? {
        guard entry(origin: origin) != nil, let url = URL(string: origin + path) else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        authorize(&request)
        let session = URLSession(configuration: .ephemeral, delegate: Trust(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let domain = json["domain"] as? String
        return AccessLink.domainToOffer(origin: origin, domain: domain.map { String($0.prefix(253)) })
    }

    /// Puts the credential where the page sends it from: the cookie Safari would hold for the address.
    @MainActor
    static func giveCookie(to store: WKWebsiteDataStore, origin: String) async {
        guard let entry = entry(origin: origin), let host = URL(string: origin)?.host,
              let cookie = HTTPCookie(properties: [
                  .name: cookieName, .value: entry.credential, .domain: host, .path: "/", .secure: "TRUE",
                  .expires: Date().addingTimeInterval(cookieLifetime)
              ]) else { return }
        await store.httpCookieStore.setCookie(cookie)
    }

    /// Forgets what is kept for an address (a host removed from the phone).
    static func forget(_ origin: String) {
        lock.lock()
        defer { lock.unlock() }
        cache[origin] = nil
        loaded.insert(origin)
        SecItemDelete([
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: origin
        ] as CFDictionary)
    }

    // MARK: Trust

    /// The answer to a server-trust challenge: the system's own verdict everywhere, except that on a host whose link
    /// named a CA, a chain the system refuses is accepted when it ends in that CA (`pinnedChainHolds`).
    static func answer(
        _ challenge: URLAuthenticationChallenge, pins extra: [String: String] = [:]
    ) -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust,
              let pin = extra[space.host.lowercased()] ?? pin(for: space.host)
        else { return (.performDefaultHandling, nil) }
        if SecTrustEvaluateWithError(trust, nil) { return (.performDefaultHandling, nil) }
        return pinnedChainHolds(trust, host: space.host, pin: pin)
            ? (.useCredential, URLCredential(trust: trust))
            : (.cancelAuthenticationChallenge, nil)
    }

    /// The CA pin kept for a host, from the entry of the address its link named.
    private static func pin(for host: String) -> String? {
        let name = host.lowercased()
        guard AccessLink.isIpv4(name) else { return nil }
        lock.lock()
        let known = cache.first { origin, entry in entry.ca != nil && URL(string: origin)?.host == name }
        lock.unlock()
        if let known { return known.value.ca }
        // Not read yet this run: the usual port first, then whatever the saved hosts name.
        let origins = ["https://\(name)"] + ServerStore.all.map(\.origin).filter { URL(string: $0)?.host == name }
        return origins.lazy.compactMap { entry(origin: $0)?.ca }.first
    }

    /// The chain the server sent, from its leaf up to the first certificate after it whose SHA-256 is the pin,
    /// evaluated with that certificate as the only anchor and the SSL policy for `host` (name, dates, signatures).
    static func pinnedChainHolds(_ trust: SecTrust, host: String, pin: String) -> Bool {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], chain.count >= 2,
              let anchor = chain.indices.dropFirst().first(where: { sha256(chain[$0]) == pin }) else { return false }
        var pinned: SecTrust?
        let policy = SecPolicyCreateSSL(true, host as CFString)
        guard SecTrustCreateWithCertificates(Array(chain[0...anchor]) as CFArray, policy, &pinned) == errSecSuccess,
              let pinned else { return false }
        SecTrustSetAnchorCertificates(pinned, [chain[anchor]] as CFArray)
        SecTrustSetAnchorCertificatesOnly(pinned, true)
        return SecTrustEvaluateWithError(pinned, nil)
    }

    private static func sha256(_ certificate: SecCertificate) -> String {
        SHA256.hash(data: SecCertificateCopyData(certificate) as Data).map { String(format: "%02x", $0) }.joined()
    }

    /// A session or task delegate that answers trust challenges with `answer` and, unless asked, follows no redirect:
    /// a request that follows one would carry the credential, or vouch for, wherever it landed.
    final class Trust: NSObject, URLSessionTaskDelegate {
        private let pins: [String: String]
        private let followRedirects: Bool

        init(pins: [String: String] = [:], followRedirects: Bool = false) {
            self.pins = pins
            self.followRedirects = followRedirects
        }

        func urlSession(
            _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let (disposition, credential) = IpAccess.answer(challenge, pins: pins)
            completionHandler(disposition, credential)
        }

        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(followRedirects ? request : nil)
        }
    }

    // MARK: Keychain

    private static func wellFormed(_ credential: String) -> Bool {
        !credential.isEmpty && credential.count <= 512 && credential.unicodeScalars.allSatisfy { (0x21...0x7e).contains($0.value) }
    }

    private static func keep(_ origin: String, _ entry: Entry) {
        guard let data = try? JSONEncoder().encode(entry) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: origin
        ]
        lock.lock()
        defer { lock.unlock() }
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecValueData as String] = data
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { return }
        cache[origin] = entry
        loaded.insert(origin)
    }

    /// The entry kept for `origin`, and whether that answer is final (found, or certainly not there).
    private static func read(_ origin: String) -> (Entry?, Bool) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: origin,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        guard status == errSecSuccess else { return (nil, status == errSecItemNotFound) }
        guard let data = found as? Data, let entry = try? JSONDecoder().decode(Entry.self, from: data),
              wellFormed(entry.credential) else { return (nil, true) }
        return (entry, true)
    }
}
