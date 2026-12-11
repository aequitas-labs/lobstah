import Foundation

enum GlassWidgetStore {
    static let appGroup = "group.dev.lobstah.glass"
    static let tokenPrefix = "w."
    private static let tokenKey = "widget-token"
    private static let feedKey = "widget-feed"
    private static let lastFeedKey = "widget-last-feed"

    struct Connection {
        let token: String
        let feed: URL
    }

    private static var shared: UserDefaults? { UserDefaults(suiteName: appGroup) }

    static func connect(token: String, feed: URL) {
        shared?.set(token, forKey: tokenKey)
        shared?.set(feed.absoluteString, forKey: feedKey)
        shared?.removeObject(forKey: lastFeedKey)
    }

    static func disconnect() {
        for key in [tokenKey, feedKey, lastFeedKey] { shared?.removeObject(forKey: key) }
    }

    static func connection() -> Connection? {
        guard let token = shared?.string(forKey: tokenKey), token.hasPrefix(tokenPrefix),
              let feed = shared?.string(forKey: feedKey).flatMap(URL.init(string:)) else { return nil }
        return Connection(token: token, feed: feed)
    }

    static func remember(_ feed: Data) {
        shared?.set(feed, forKey: lastFeedKey)
    }

    static func lastFeed() -> Data? {
        shared?.data(forKey: lastFeedKey)
    }
}
