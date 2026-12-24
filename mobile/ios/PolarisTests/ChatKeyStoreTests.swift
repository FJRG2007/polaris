import Security
import WebKit
import XCTest
@testable import Polaris

/// The chat key's device lock in the real Keychain of an iOS simulator, and the page's bridge to it in a real
/// WKWebView: what the page seals opens again, only for its own server, never after a byte changed.
final class ChatKeyStoreTests: XCTestCase {
    private let origin = "https://polaris.example.test"

    private func bytes(_ count: Int) -> Data {
        Data((0..<count).map { UInt8(truncatingIfNeeded: $0 * 31 + 7) })
    }

    func testOpensWhatItSealedForTheSameServerOnly() throws {
        let bound = Data(origin.utf8)
        let lock = bytes(96)
        let sealed = try XCTUnwrap(ChatKeyStore.seal(lock, bound: bound), "the Keychain key could not be made")
        XCTAssertEqual(ChatKeyStore.open(sealed, bound: bound), lock)
        XCTAssertNil(ChatKeyStore.open(sealed, bound: Data("https://elsewhere.example.test".utf8)))
        XCTAssertNotEqual(ChatKeyStore.seal(lock, bound: bound), sealed, "a fresh nonce every time")
    }

    func testRefusesEveryChangedByte() throws {
        let bound = Data(origin.utf8)
        let sealed = try XCTUnwrap(ChatKeyStore.seal(bytes(48), bound: bound))
        for index in 0..<sealed.count {
            var changed = sealed
            changed[index] ^= 1
            XCTAssertNil(ChatKeyStore.open(changed, bound: bound), "byte \(index)")
        }
    }

    func testOpensTheLongestValueItSeals() throws {
        let bound = Data(origin.utf8)
        let longest = ChatKeyStore.encode(bytes(3072))
        XCTAssertEqual(longest.count, ChatKeyStore.maxText)
        let input = try XCTUnwrap(ChatKeyStore.decode(longest))
        let sealed = ChatKeyStore.encode(try XCTUnwrap(ChatKeyStore.seal(input, bound: bound)))
        let back = try XCTUnwrap(ChatKeyStore.decode(sealed, limit: ChatKeyStore.maxSealed), "the sealed text is refused on the way back")
        XCTAssertEqual(ChatKeyStore.open(back, bound: bound), input)
        XCTAssertNil(ChatKeyStore.decode(ChatKeyStore.encode(bytes(3073))), "longer than the page ever sends")
        XCTAssertNil(ChatKeyStore.decode("not base64url!"))
    }

    func testKeepsTheKeyOnThisDeviceOnly() throws {
        _ = ChatKeyStore.seal(bytes(16), bound: Data(origin.utf8))
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: ChatKeyStore.service,
            kSecAttrAccount as String: ChatKeyStore.account,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var found: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &found), errSecSuccess)
        let attributes = try XCTUnwrap(found as? [String: Any])
        XCTAssertEqual(attributes[kSecAttrAccessible as String] as? String, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    }

    @MainActor
    func testThePageSealsAndOpensThroughTheBridge() async throws {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addScriptMessageHandler(ChatKeyStore(origin: origin), contentWorld: .page, name: "polarisKeyStore")
        let view = WKWebView(frame: .zero, configuration: configuration)
        let loaded = expectation(description: "page loaded")
        final class Loaded: NSObject, WKNavigationDelegate {
            let done: XCTestExpectation
            init(_ done: XCTestExpectation) { self.done = done }
            func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done.fulfill() }
        }
        let delegate = Loaded(loaded)
        view.navigationDelegate = delegate
        view.loadHTMLString("<!DOCTYPE html><title>bridge</title>", baseURL: URL(string: origin + "/"))
        await fulfillment(of: [loaded], timeout: 30)
        let sealed = try await bridge(view, op: "seal", data: "AAECAwQFBgcICQoLDA0ODw")
        let opened = try await bridge(view, op: "open", data: try XCTUnwrap(sealed))
        XCTAssertEqual(opened, "AAECAwQFBgcICQoLDA0ODw")
        withExtendedLifetime(delegate) {}
    }

    /// Asks the bridge from the page and reads its answer back. Only the
    /// Objective-C `evaluateJavaScript(_:completionHandler:)` is used: the async
    /// and Result forms come from WebKit's Swift overlay, a library the
    /// simulator runtimes on the runners no longer ship, so a bundle that links
    /// it does not load.
    @MainActor
    private func bridge(_ view: WKWebView, op: String, data: String) async throws -> String? {
        let start = """
        window.__answer = undefined;
        window.webkit.messageHandlers.polarisKeyStore.postMessage({ op: "\(op)", data: "\(data)" })
            .then((value) => { window.__answer = { value: value }; }, () => { window.__answer = { value: null }; });
        0;
        """
        _ = try await evaluate(view, start)
        for _ in 0..<300 {
            if let answer = try await evaluate(view, "window.__answer === undefined ? 'pending' : JSON.stringify(window.__answer)") as? String, answer != "pending" {
                let parsed = try JSONSerialization.jsonObject(with: Data(answer.utf8)) as? [String: Any]
                return parsed?["value"] as? String
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTFail("the bridge never answered \(op)")
        return nil
    }

    @MainActor
    private func evaluate(_ view: WKWebView, _ script: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            view.evaluateJavaScript(script) { value, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: value) }
            }
        }
    }
}
