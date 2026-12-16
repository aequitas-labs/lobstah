import Foundation

struct DecisionPage: Codable, Equatable {
    var route: String?
    var index: Int = 0

    func position(in decisionRoutes: [String]) -> Int {
        guard !decisionRoutes.isEmpty else { return 0 }
        return decisionRoutes.firstIndex(where: { $0 == route }) ?? min(max(index, 0), decisionRoutes.count - 1)
    }

    mutating func move(by step: Int, in decisionRoutes: [String]) {
        guard !decisionRoutes.isEmpty else { route = nil; index = 0; return }
        index = ((position(in: decisionRoutes) + step) % decisionRoutes.count + decisionRoutes.count) % decisionRoutes.count
        route = decisionRoutes[index]
    }
}

enum GlassWidgetStore {
    static let appGroup = "group.dev.lobstah.glass"
    static let tokenPrefix = "w."
    private static let tokenKey = "widget-token"
    private static let feedKey = "widget-feed"
    private static let pageKey = "widget-decision-page"
    private static let lastFeedKey = "widget-last-feed"

    struct Connection {
        let token: String
        let feed: URL
    }

    private static var shared: UserDefaults? { UserDefaults(suiteName: appGroup) }

    static func connect(token: String, feed: URL) {
        if shared?.string(forKey: feedKey) != feed.absoluteString { shared?.removeObject(forKey: pageKey) }
        shared?.set(token, forKey: tokenKey)
        shared?.set(feed.absoluteString, forKey: feedKey)
        shared?.removeObject(forKey: lastFeedKey)
    }

    static func disconnect() {
        for key in [tokenKey, feedKey, lastFeedKey, pageKey] { shared?.removeObject(forKey: key) }
    }

    static func connection() -> Connection? {
        guard let token = shared?.string(forKey: tokenKey), token.hasPrefix(tokenPrefix),
              let feed = shared?.string(forKey: feedKey).flatMap(URL.init(string:)) else { return nil }
        return Connection(token: token, feed: feed)
    }

    static func remember(_ feed: Data) {
        shared?.set(feed, forKey: lastFeedKey)
    }

    static func decisionPage() -> DecisionPage {
        shared?.data(forKey: pageKey).flatMap { try? JSONDecoder().decode(DecisionPage.self, from: $0) } ?? DecisionPage()
    }

    static func rememberDecisionPage(_ page: DecisionPage) {
        if let data = try? JSONEncoder().encode(page) { shared?.set(data, forKey: pageKey) }
    }

    static func lastFeed() -> Data? {
        shared?.data(forKey: lastFeedKey)
    }
}
