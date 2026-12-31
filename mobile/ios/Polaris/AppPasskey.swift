import AuthenticationServices
import UIKit
import WebKit

/// Passkeys inside the app. A web view runs WebAuthn only for a domain listed in the app's signed entitlements, so
/// the page's `navigator.credentials` calls come here instead (`shim`).
///
/// A build whose signature carries associated domains (a paid Apple Developer account) shows the system's own passkey
/// sheet. A free Apple ID cannot sign that entitlement, and nor can any account for a domain the app was not signed
/// with: the same ceremony then runs on the instance's own page in the system sign-in sheet
/// (`/oauth/app-passkey`). Either way only the authenticator's answer comes back, and the web view posts it to Polaris
/// with its own challenge cookie, so the session is made where it is used.
final class AppPasskey: NSObject, WKScriptMessageHandlerWithReply, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding, ASWebAuthenticationPresentationContextProviding {
    static let callbackScheme = "polaris-passkey"
    private static let maxText = 64 * 1024

    private let origin: String
    private weak var presenter: UIViewController?
    private var reply: ((Any?, String?) -> Void)?
    private var options: [String: Any] = [:]
    private var type = ""
    private var controller: ASAuthorizationController?
    private var sheet: ASWebAuthenticationSession?

    init(origin: String, presenter: UIViewController) {
        self.origin = origin
        self.presenter = presenter
    }

    /// Whether this install was signed with associated domains. Only a provisioning profile can say: a free Apple ID's
    /// never carries the entitlement.
    static let signedForDomains: Bool = {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url),
              let text = String(data: data, encoding: .isoLatin1) else { return false }
        return text.contains("com.apple.developer.associated-domains")
    }()

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, ServerAddress.sameOrigin(origin, message.frameInfo.request.url),
              reply == nil,
              let text = message.body as? String, text.utf8.count <= Self.maxText,
              let body = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let type = body["type"] as? String, type == "get" || type == "create",
              let options = body["publicKey"] as? [String: Any] else {
            return replyHandler(Self.refusal(), nil)
        }
        reply = replyHandler
        self.type = type
        self.options = options
        // The system sheet signs for `https://<domain>` and nothing else, so a Polaris on another port goes to the page.
        if Self.signedForDomains, URL(string: origin)?.port == nil, let request = nativeRequest() {
            let authorization = ASAuthorizationController(authorizationRequests: request)
            authorization.delegate = self
            authorization.presentationContextProvider = self
            self.controller = authorization
            authorization.performRequests()
        } else {
            openSheet()
        }
    }

    // MARK: The system's own passkey sheet

    private func nativeRequest() -> [ASAuthorizationRequest]? {
        let party = options["rp"] as? [String: Any]
        guard let rpId = (options["rpId"] as? String) ?? (party?["id"] as? String) ?? URL(string: origin)?.host,
              let challenge = Self.data(options["challenge"]) else { return nil }
        let platform = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let keys = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        if type == "get" {
            let allowed = Self.ids(options["allowCredentials"])
            let onDevice = platform.createCredentialAssertionRequest(challenge: challenge)
            onDevice.allowedCredentials = allowed.map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
            let onKey = keys.createCredentialAssertionRequest(challenge: challenge)
            onKey.allowedCredentials = allowed.map {
                ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor(
                    credentialID: $0, transports: ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor.Transport.allSupported
                )
            }
            if let wanted = options["userVerification"] as? String {
                onDevice.userVerificationPreference = ASAuthorizationPublicKeyCredentialUserVerificationPreference(rawValue: wanted)
                onKey.userVerificationPreference = ASAuthorizationPublicKeyCredentialUserVerificationPreference(rawValue: wanted)
            }
            return [onDevice, onKey]
        }
        guard let user = options["user"] as? [String: Any], let userId = Self.data(user["id"]),
              let name = user["name"] as? String else { return nil }
        let selection = options["authenticatorSelection"] as? [String: Any]
        let excluded = Self.ids(options["excludeCredentials"])
        let onDevice = platform.createCredentialRegistrationRequest(challenge: challenge, name: name, userID: userId)
        let onKey = keys.createCredentialRegistrationRequest(
            challenge: challenge, displayName: (user["displayName"] as? String) ?? name, name: name, userID: userId
        )
        onKey.credentialParameters = [ASAuthorizationPublicKeyCredentialParameters(algorithm: .ES256)]
        if #available(iOS 17.4, *) {
            onDevice.excludedCredentials = excluded.map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
            onKey.excludedCredentials = excluded.map {
                ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor(
                    credentialID: $0, transports: ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor.Transport.allSupported
                )
            }
        }
        if let wanted = selection?["userVerification"] as? String {
            onDevice.userVerificationPreference = ASAuthorizationPublicKeyCredentialUserVerificationPreference(rawValue: wanted)
            onKey.userVerificationPreference = ASAuthorizationPublicKeyCredentialUserVerificationPreference(rawValue: wanted)
        }
        if let wanted = selection?["residentKey"] as? String {
            onKey.residentKeyPreference = ASAuthorizationPublicKeyCredentialResidentKeyPreference(rawValue: wanted)
        }
        // "This device only" or "a security key only", when the page says which.
        switch selection?["authenticatorAttachment"] as? String {
        case "platform": return [onDevice]
        case "cross-platform": return [onKey]
        default: return [onDevice, onKey]
        }
    }

    func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        let platform = authorization.credential is ASAuthorizationPlatformPublicKeyCredentialAssertion
            || authorization.credential is ASAuthorizationPlatformPublicKeyCredentialRegistration
        if let found = authorization.credential as? ASAuthorizationPublicKeyCredentialAssertion {
            var response = [
                "clientDataJSON": Self.text(found.rawClientDataJSON),
                "authenticatorData": Self.text(found.rawAuthenticatorData),
                "signature": Self.text(found.signature)
            ]
            if let user = found.userID, !user.isEmpty { response["userHandle"] = Self.text(user) }
            return answer(found.credentialID, response, platform: platform)
        }
        if let made = authorization.credential as? ASAuthorizationPublicKeyCredentialRegistration,
           let attestation = made.rawAttestationObject {
            return answer(made.credentialID, [
                "clientDataJSON": Self.text(made.rawClientDataJSON),
                "attestationObject": Self.text(attestation)
            ], platform: platform)
        }
        finish(Self.refusal())
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        // A cancel is the person's choice. Anything else is mostly a domain this build was not signed with, which the
        // sign-in sheet still answers.
        if (error as? ASAuthorizationError)?.code == .canceled { return finish(Self.refusal()) }
        openSheet()
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        presenter?.view.window ?? ASPresentationAnchor()
    }

    // MARK: The system sign-in sheet

    private func openSheet() {
        let payload: [String: Any] = ["type": type, "why": Self.signedForDomains ? "domain" : "free", "publicKey": options]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let url = URL(string: origin + "/oauth/app-passkey#" + Self.text(data)) else { return finish(Self.refusal()) }
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.callbackScheme) { [weak self] back, _ in
            Task { @MainActor in self?.finish(Self.answered(back)) }
        }
        session.presentationContextProvider = self
        // Nothing of Safari's is needed: the page signs a challenge and holds no session.
        session.prefersEphemeralWebBrowserSession = true
        sheet = session
        if !session.start() { finish(Self.refusal()) }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        presenter?.view.window ?? ASPresentationAnchor()
    }

    /// What the page sent back in `polaris-passkey://done#<base64url JSON>`; the page's own scripts read it.
    private static func answered(_ url: URL?) -> String {
        guard let fragment = url?.fragment, fragment.utf8.count <= maxText, let raw = data(fragment),
              let body = try? JSONSerialization.jsonObject(with: raw) as? [String: Any], body["ok"] is Bool,
              let text = String(data: raw, encoding: .utf8) else { return refusal() }
        return text
    }

    // MARK: The answer

    private func answer(_ id: Data, _ response: [String: String], platform: Bool) {
        let body: [String: Any] = ["ok": true, "credential": [
            "id": Self.text(id), "rawId": Self.text(id), "type": "public-key",
            "authenticatorAttachment": platform ? "platform" : "cross-platform",
            "response": response
        ]]
        guard let data = try? JSONSerialization.data(withJSONObject: body),
              let text = String(data: data, encoding: .utf8) else { return finish(Self.refusal()) }
        finish(text)
    }

    private func finish(_ text: String) {
        let waiting = reply
        reply = nil
        controller = nil
        sheet = nil
        options = [:]
        waiting?(text, nil)
    }

    private static func refusal() -> String { #"{"ok":false,"name":"NotAllowedError"}"# }

    private static func ids(_ list: Any?) -> [Data] {
        (list as? [[String: Any]] ?? []).compactMap { data($0["id"]) }
    }

    private static func data(_ value: Any?) -> Data? {
        guard let value = value as? String else { return nil }
        var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64 += "=" }
        return Data(base64Encoded: base64)
    }

    private static func text(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // MARK: The page's side

    /// `navigator.credentials` as the page sees it inside the app. Left alone for autofill (conditional) requests and
    /// for a Polaris that does not serve the sheet's page, and nothing opens without a tap in the last minute, so a
    /// prompt the page raises by itself never throws a sheet over the screen.
    static let shim = #"""
    (function () {
        var box = navigator.credentials;
        var app = window.webkit.messageHandlers.polarisPasskey;
        if (!box || !app) return;
        var own = { get: box.get.bind(box), create: box.create.bind(box) };
        var touched = 0;
        ["pointerup", "keydown"].forEach(function (name) {
            window.addEventListener(name, function () { touched = Date.now(); }, true);
        });
        function text(value) {
            var bytes = ArrayBuffer.isView(value)
                ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
            var out = "";
            for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
            return btoa(out).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        }
        function buffer(value) {
            var raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
            var out = new Uint8Array(raw.length);
            for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
            return out.buffer;
        }
        function refused(name) { return new DOMException("The request was not completed.", name || "NotAllowedError"); }
        function listed(items) {
            return (items || []).map(function (item) {
                return { type: item.type, id: text(item.id), transports: item.transports };
            });
        }
        function json(options) {
            var out = Object.assign({}, options, { challenge: text(options.challenge) });
            delete out.extensions;
            if (out.allowCredentials) out.allowCredentials = listed(out.allowCredentials);
            if (out.excludeCredentials) out.excludeCredentials = listed(out.excludeCredentials);
            if (out.user) out.user = Object.assign({}, out.user, { id: text(out.user.id) });
            return out;
        }
        function credential(made) {
            var response = {};
            Object.keys(made.response).forEach(function (key) { response[key] = buffer(made.response[key]); });
            if (response.attestationObject) {
                response.getTransports = function () { return made.authenticatorAttachment === "platform" ? ["internal", "hybrid"] : []; };
            }
            return {
                id: made.id, rawId: buffer(made.rawId), type: "public-key",
                authenticatorAttachment: made.authenticatorAttachment, response: response,
                getClientExtensionResults: function () { return {}; },
                toJSON: function () { return made; }
            };
        }
        function run(type, options) {
            if (!options || !options.publicKey || options.mediation === "conditional"
                || !document.querySelector('meta[name="polaris-app-passkey"]')) return own[type](options);
            if (Date.now() - touched > 60000) return Promise.reject(refused());
            var body;
            try { body = JSON.stringify({ type: type, publicKey: json(options.publicKey) }); }
            catch (error) { return Promise.reject(refused()); }
            return app.postMessage(body).then(function (reply) {
                var answer = JSON.parse(reply);
                if (!answer.ok) throw refused(answer.name);
                return credential(answer.credential);
            });
        }
        box.get = function (options) { return run("get", options); };
        box.create = function (options) { return run("create", options); };
        if (!window.PublicKeyCredential) window.PublicKeyCredential = function PublicKeyCredential() {};
    })();
    """#
}
