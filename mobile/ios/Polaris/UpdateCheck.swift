import UIKit

/// Asks the Polaris open now whether it has a newer build of this app, for a copy it installed itself with the
/// operator's Apple account (an ad hoc build, `/account/downloads`). A copy signed by SideStore, AltStore or Xcode
/// is left alone: those renew it themselves. The same is offered when the signature is about to run out.
enum UpdateCheck {
    private static let askedKey = "update.askedAt"
    private static let interval: TimeInterval = 24 * 60 * 60
    private static let renewWithin: TimeInterval = 30 * 24 * 60 * 60

    private struct Latest: Decodable { let version: String }

    /// The profile iOS installed this copy with, when it is an ad hoc one: listed devices, no debugger.
    static func adHocExpiry(_ profile: Data) -> Date? {
        guard let start = profile.range(of: Data("<?xml".utf8)),
              let end = profile.range(of: Data("</plist>".utf8)),
              start.lowerBound < end.upperBound,
              let plist = try? PropertyListSerialization.propertyList(
                  from: profile.subdata(in: start.lowerBound..<end.upperBound), format: nil
              ) as? [String: Any],
              plist["ProvisionedDevices"] != nil,
              (plist["Entitlements"] as? [String: Any])?["get-task-allow"] as? Bool != true
        else { return nil }
        return plist["ExpirationDate"] as? Date
    }

    static func newer(_ offered: String, than installed: String) -> Bool {
        offered.compare(installed, options: .numeric) == .orderedDescending
    }

    static func run(presenting present: @escaping (UIAlertController) -> Void) {
        guard let path = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let profile = try? Data(contentsOf: path), let expires = adHocExpiry(profile),
              let origin = ServerStore.active?.origin,
              let latest = URL(string: origin + "/api/mobile/ios/latest"),
              let page = URL(string: origin + "/account/downloads?ios=paid#mobile"),
              Date().timeIntervalSince1970 - UserDefaults.standard.double(forKey: askedKey) > interval
        else { return }
        let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        URLSession.shared.dataTask(with: latest) { data, response, _ in
            guard (response as? HTTPURLResponse)?.statusCode == 200, let data,
                  let answer = try? JSONDecoder().decode(Latest.self, from: data),
                  newer(answer.version, than: installed) || expires.timeIntervalSinceNow < renewWithin
            else { return }
            DispatchQueue.main.async {
                UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: askedKey)
                let note = UIAlertController(
                    title: String(localized: "update.title"), message: String(localized: "update.body"),
                    preferredStyle: .alert
                )
                note.addAction(UIAlertAction(title: String(localized: "update.later"), style: .cancel))
                note.addAction(UIAlertAction(title: String(localized: "update.open"), style: .default) { _ in
                    UIApplication.shared.open(page)
                })
                present(note)
            }
        }.resume()
    }
}
