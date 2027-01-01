import Foundation

/// A refusal, as the string key of what to say about it; `message` is the server's own sentence when it sent one.
struct ApiError: Error {
    let status: Int
    let key: String
    let message: String?

    var text: String { message ?? NSLocalizedString(key, comment: "") }
}

/// The watch's calls. Only `/api/v1/watch`, with the watch's own key.
struct Api {
    let origin: String
    let token: String?

    func request(_ path: String, method: String = "GET", body: Data? = nil, type: String = "application/json") throws -> URLRequest {
        guard let url = URL(string: origin + "/api/v1/watch/" + path) else { throw ApiError(status: 0, key: "error.address", message: nil) }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.httpMethod = method
        request.httpBody = body
        if body != nil { request.setValue(type, forHTTPHeaderField: "Content-Type") }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.setValue("PolarisWatch/1.0 (watchOS)", forHTTPHeaderField: "User-Agent")
        return request
    }

    func data(_ request: URLRequest) async throws -> Data {
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await URLSession.shared.data(for: request)
        } catch {
            throw ApiError(status: 0, key: "error.offline", message: nil)
        }
        try check(response, data)
        return data
    }

    func check(_ response: URLResponse, _ data: Data) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(status) { return }
        let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        throw ApiError(status: status, key: errorKey(status: status, code: said?["error"] as? String), message: said?["message"] as? String)
    }

    func get<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        try decode(await data(request(path)), as: type)
    }

    func decode<T: Decodable>(_ data: Data, as type: T.Type) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) } catch { throw ApiError(status: 200, key: "error.failed", message: nil) }
    }

    @discardableResult
    func post(_ path: String, _ body: [String: Any]) async throws -> Data {
        try await data(request(path, method: "POST", body: JSONSerialization.data(withJSONObject: body)))
    }

    /// A recording as text.
    func hear(_ recording: Data, milliseconds: Int) async throws -> String {
        let data = try await data(request("hear?durationMs=\(milliseconds)", method: "POST", body: recording, type: "audio/mp4"))
        return ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["text"] as? String ?? ""
    }

    /// Polar's answer, sentence by sentence as it is written.
    func talk(_ turns: [[String: String]], sentence: (String) async -> Void) async throws {
        let request = try request("talk", method: "POST", body: JSONSerialization.data(withJSONObject: ["turns": turns]))
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        if (response as? HTTPURLResponse)?.statusCode != 200 {
            var said = Data()
            for try await byte in bytes where said.count < 4096 { said.append(byte) }
            try check(response, said)
        }
        var splitter = Sentences()
        var chunk = Data()
        for try await byte in bytes {
            chunk.append(byte)
            // Only on a space or a new line, so a letter is never cut in half.
            if byte == 0x20 || byte == 0x0A, let text = String(data: chunk, encoding: .utf8) {
                chunk.removeAll()
                for done in splitter.add(text) { await sentence(done) }
            }
        }
        for done in splitter.add(String(decoding: chunk, as: UTF8.self)) { await sentence(done) }
        if let last = splitter.rest() { await sentence(last) }
    }
}
