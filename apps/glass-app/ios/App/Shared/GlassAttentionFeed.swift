import Foundation

struct WaitingItem: Decodable, Hashable {
    let kind: String
    let title: String
    let detail: String?
    let boat: String?
    let route: String

    var label: String {
        let name: String
        switch kind {
        case "question": name = "Question"
        case "permission": name = "Permission"
        case "report": name = "Report"
        default: name = "Decision"
        }
        return boat.map { "\(name) · \($0)" } ?? name
    }
}

struct AttentionFeed: Decodable {
    let count: Int
    let items: [WaitingItem]

    init(count: Int, items: [WaitingItem]) {
        self.count = count
        self.items = items
    }

    private enum CodingKeys: String, CodingKey { case total, decisions, count, items }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        count = try values.decodeIfPresent(Int.self, forKey: .total) ?? values.decode(Int.self, forKey: .count)
        items = try values.decodeIfPresent([WaitingItem].self, forKey: .decisions) ?? values.decode([WaitingItem].self, forKey: .items)
    }
}


enum AttentionRead {
    case signedOut(glassOrigin: URL?)
    case current(AttentionFeed, glassOrigin: URL?)
    case unreachable(lastKnown: AttentionFeed?, glassOrigin: URL?)
}

enum GlassAttentionFeed {
    static func read() async -> AttentionRead {
        guard let connection = GlassWidgetStore.connection() else { return .signedOut(glassOrigin: nil) }
        let origin = URL(string: "/", relativeTo: connection.feed)?.absoluteURL
        var request = URLRequest(url: connection.feed, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 401 || status == 403 {
                GlassWidgetStore.disconnect()
                return .signedOut(glassOrigin: origin)
            }
            if status == 200, let feed = try? JSONDecoder().decode(AttentionFeed.self, from: data) {
                GlassWidgetStore.remember(data)
                return .current(feed, glassOrigin: origin)
            }
        } catch {}
        let lastKnown = GlassWidgetStore.lastFeed().flatMap { try? JSONDecoder().decode(AttentionFeed.self, from: $0) }
        return .unreachable(lastKnown: lastKnown, glassOrigin: origin)
    }
}
