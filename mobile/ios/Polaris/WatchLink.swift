import WatchConnectivity

/// The watch beside this iPhone: the page asks whether there is one, and hands it a one-use code from which the watch
/// gets its own key. The phone's session never goes to the watch.
final class WatchLink: NSObject, WCSessionDelegate {
    static let shared = WatchLink()

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    var name: String {
        guard WCSession.isSupported() else { return "" }
        let session = WCSession.default
        return session.activationState == .activated && session.isPaired && session.isWatchAppInstalled ? "Apple Watch" : ""
    }

    func send(code: String, origin: String) {
        guard !name.isEmpty, code.count <= 256 else { return }
        let message = ["origin": origin, "code": code]
        // Both: at once when the watch app is open, kept for it when it is not. The code works once.
        if WCSession.default.isReachable { WCSession.default.sendMessage(message, replyHandler: nil) }
        WCSession.default.transferUserInfo(message)
    }

    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
