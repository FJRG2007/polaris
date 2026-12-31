import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// The key that says "this phone, and its owner just now": made in the Secure Enclave, usable only after Face ID,
/// Touch ID or the passcode. Polaris keeps its public half and opens a door only against a fresh challenge signed
/// with it (`/api/mobile/controls/run`).
enum DoorKey {
    private static let account = "app.polaris.door-key"

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: account,
         kSecAttrAccount as String: account]
    }

    /// The key, made the first time. The stored bytes are only a handle the Enclave of this phone can use.
    private static func key(_ context: LAContext) throws -> SecureEnclave.P256.Signing.PrivateKey {
        var read = query
        read[kSecReturnData as String] = true
        var found: CFTypeRef?
        if SecItemCopyMatching(read as CFDictionary, &found) == errSecSuccess, let data = found as? Data {
            return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: data, authenticationContext: context)
        }
        var failure: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .userPresence], &failure
        ) else { throw failure!.takeRetainedValue() as Error }
        let made = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access, authenticationContext: context)
        var add = query
        add[kSecValueData as String] = made.dataRepresentation
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
        SecItemDelete(query as CFDictionary)
        SecItemAdd(add as CFDictionary, nil)
        return made
    }

    /// The public half (SubjectPublicKeyInfo, base64), and a signature over `text` once the owner is recognized.
    /// `text` is asked for after the recognition, so the challenge in it is still fresh.
    static func sign(
        reason: String, text: (_ publicKey: String) async throws -> String
    ) async throws -> (publicKey: String, signature: String) {
        let context = LAContext()
        // Every press asks again.
        context.touchIDAuthenticationAllowableReuseDuration = 0
        _ = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        let key = try key(context)
        let publicKey = key.publicKey.derRepresentation.base64EncodedString()
        let signed = try await text(publicKey)
        let signature = try key.signature(for: Data(signed.utf8))
        return (publicKey, signature.derRepresentation.base64EncodedString())
    }
}
