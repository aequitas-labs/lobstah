import Foundation

enum GlassHelmMessages {
    static let tokenPrefix = "h."
    private static let tokenKey = "helm-message-token"
    private static let messagesKey = "helm-messages"

    struct Connection {
        let token: String
        let messages: URL
    }

    struct Attachment {
        let name: String
        let bytes: Data
    }

    enum Outcome {
        case sent
        case signedOut
        case failed
    }

    private struct UploadedFile: Decodable {
        let id: String
    }

    private static var shared: UserDefaults? { UserDefaults(suiteName: GlassWidgetStore.appGroup) }

    static func connect(token: String, messages: URL) {
        shared?.set(token, forKey: tokenKey)
        shared?.set(messages.absoluteString, forKey: messagesKey)
    }

    static func disconnect() {
        for key in [tokenKey, messagesKey] { shared?.removeObject(forKey: key) }
    }

    static func connection() -> Connection? {
        guard let token = shared?.string(forKey: tokenKey), token.hasPrefix(tokenPrefix),
              let messages = shared?.string(forKey: messagesKey).flatMap(URL.init(string:)) else { return nil }
        return Connection(token: token, messages: messages)
    }

    static func send(text: String, attachment: Attachment?) async -> Outcome {
        guard let connection = connection() else { return .signedOut }
        let id = UUID().uuidString.lowercased()
        do {
            var files: [String] = []
            if let attachment {
                let upload = connection.messages.appendingPathComponent(id).appendingPathComponent("files")
                let (data, status) = try await post(upload, connection: connection, idempotencyKey: "\(id)-file",
                                                    contentType: "application/octet-stream", fileName: attachment.name, body: attachment.bytes)
                if status == 401 || status == 403 { return signedOut() }
                guard (200..<300).contains(status), let file = try? JSONDecoder().decode(UploadedFile.self, from: data) else { return .failed }
                files.append(file.id)
            }
            var message: [String: Any] = ["id": id, "files": files]
            if !text.isEmpty { message["text"] = text }
            let body = try JSONSerialization.data(withJSONObject: message)
            let (_, status) = try await post(connection.messages, connection: connection, idempotencyKey: id,
                                             contentType: "application/json", fileName: nil, body: body)
            if status == 401 || status == 403 { return signedOut() }
            return (200..<300).contains(status) ? .sent : .failed
        } catch {
            return .failed
        }
    }

    private static func signedOut() -> Outcome {
        disconnect()
        return .signedOut
    }

    private static func post(_ url: URL, connection: Connection, idempotencyKey: String, contentType: String, fileName: String?, body: Data) async throws -> (Data, Int) {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        if let fileName { request.setValue(fileName, forHTTPHeaderField: "X-File-Name") }
        let (data, response) = try await URLSession.shared.upload(for: request, from: body)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
}

enum HelmShareText {
    static func message(subject: String?, text: String?) -> String {
        let body = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let title = (subject ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if title.isEmpty || body.contains(title) { return body }
        return body.isEmpty ? title : "\(title)\n\(body)"
    }
}
