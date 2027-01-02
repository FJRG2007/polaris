import Foundation

/// What `/api/v1/watch` answers, and the few decisions the watch makes on it. Foundation only: the iOS test target
/// compiles this file, so it is tested without a watch.
struct Agent: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let project: String
    let state: String
    let at: String
}

struct Project: Codable, Identifiable, Equatable {
    let id: String
    let name: String
}

struct Home: Codable, Equatable {
    let waiting: Int
    let agents: [Agent]
    let projects: [Project]

    static let empty = Home(waiting: 0, agents: [], projects: [])
}

struct Question: Codable, Equatable {
    let requestId: String
    let kind: String
    let text: String
    let options: [String]
}

struct Detail: Codable, Equatable {
    let id: String
    let title: String
    let project: String
    let state: String
    let doing: String
    let answer: String
    let question: Question?
    let canReply: Bool
    let canStop: Bool
}

struct Usage: Codable, Equatable {
    struct Window: Codable, Equatable {
        let kind: String
        let label: String?
        let used: Double?
        let resetsAt: Double?
    }
    struct Account: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        let status: String
        let windows: [Window]
    }
    let accounts: [Account]
}

/// What is left of a plan window, 0 to 100; nil when the provider named no figure.
func percentLeft(_ used: Double?) -> Int? {
    used.map { Int((100 - min(max($0, 0), 100)).rounded()) }
}

/// The address somebody said or typed, as an origin to call. Plain http only for a server on this network, as in the
/// phone app.
func serverOrigin(_ raw: String) -> String? {
    var text = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().replacingOccurrences(of: " ", with: "")
    if text.isEmpty { return nil }
    if !text.contains("://") { text = "https://" + text }
    guard let url = URLComponents(string: text), let scheme = url.scheme, scheme == "https" || scheme == "http",
          let host = url.host, !host.isEmpty, url.user == nil else { return nil }
    if scheme == "http" && !isLocalHost(host) { return nil }
    return "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "")
}

func isLocalHost(_ host: String) -> Bool {
    if host == "localhost" || host.hasSuffix(".local") || host.hasSuffix(".lan") || !host.contains(".") { return true }
    let parts = host.split(separator: ".").compactMap { Int($0) }
    guard parts.count == 4, host.split(separator: ".").count == 4 else { return false }
    return parts[0] == 10 || parts[0] == 127 || (parts[0] == 192 && parts[1] == 168)
        || (parts[0] == 172 && (16...31).contains(parts[1]))
}

/// Takes whole sentences off the front of an answer still being written, so each is said as soon as it ends.
struct Sentences {
    private var pending = ""

    mutating func add(_ chunk: String) -> [String] {
        pending += chunk
        var out: [String] = []
        while let end = boundary(pending) {
            let sentence = pending[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
            if !sentence.isEmpty { out.append(sentence) }
            pending = String(pending[end...])
        }
        return out
    }

    mutating func rest() -> String? {
        let last = pending.trimmingCharacters(in: .whitespacesAndNewlines)
        pending = ""
        return last.isEmpty ? nil : last
    }

    /// Just past the first mark that ends a sentence and is followed by a space or a new line.
    private func boundary(_ text: String) -> String.Index? {
        var index = text.startIndex
        while index < text.endIndex {
            let next = text.index(after: index)
            if text[index] == "\n" { return next }
            if ".!?".contains(text[index]), next < text.endIndex, text[next].isWhitespace { return next }
            index = next
        }
        return nil
    }
}

/// The string key of the sentence for a refusal, by the server's `error` code.
func errorKey(status: Int, code: String?) -> String {
    switch code {
    case "signed_out": return "error.signedOut"
    case "not_allowed": return "error.notAllowed"
    case "slow_down": return "error.slowDown"
    case "gone": return "error.gone"
    case "answered": return "error.answered"
    case "expired": return "error.expired"
    case "ended": return "error.ended"
    case "no_project": return "error.noProject"
    case "usage_limit": return "error.usageLimit"
    case "no_model", "no_voice_provider": return "error.noVoice"
    default: return status == 401 ? "error.signedOut" : "error.failed"
    }
}
