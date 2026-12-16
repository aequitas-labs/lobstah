import Foundation

enum GlassLinks {
    static let signInBeginPath = "/app-auth/begin"
    static let signInReturnPath = "/app-auth/return"
    static let widgetFeedPath = "/api/widget/attention"
    static let helmMessagesPath = "/api/helm/messages"
    private static let appPaths: Set<String> = ["/", "/device", "/passkey", signInReturnPath]
    private static let reportPath = try! NSRegularExpression(pattern: "^/report/[A-Za-z0-9._%-]{1,300}$")

    static func appRoute(_ link: URL, server: URL) -> URL? {
        guard sameOrigin(link, server) else { return nil }
        let path = link.path(percentEncoded: true).isEmpty ? "/" : link.path(percentEncoded: true)
        let range = NSRange(path.startIndex..., in: path)
        guard !path.contains(".."), appPaths.contains(path) || reportPath.firstMatch(in: path, range: range) != nil else { return nil }
        return link
    }

    static func isSignInStart(_ link: URL, server: URL) -> Bool {
        sameOrigin(link, server) && link.path(percentEncoded: true) == signInBeginPath
    }

    static func isWidgetFeed(_ link: URL, server: URL) -> Bool {
        sameOrigin(link, server) && link.path(percentEncoded: true) == widgetFeedPath && link.query == nil && link.fragment == nil
    }

    static func isHelmMessages(_ link: URL, server: URL) -> Bool {
        sameOrigin(link, server) && link.path(percentEncoded: true) == helmMessagesPath && link.query == nil && link.fragment == nil
    }

    static func shortcutRoute(_ route: GlassShortcutRoute, server: URL) -> URL? {
        guard let origin = URL(string: "/", relativeTo: server)?.absoluteURL else { return nil }
        return URL(string: route.rawValue, relativeTo: origin)?.absoluteURL
    }

    private static func sameOrigin(_ link: URL, _ server: URL) -> Bool {
        guard link.user == nil, link.password == nil,
              let host = link.host(), let serverHost = server.host() else { return false }
        return link.scheme == server.scheme
            && host.caseInsensitiveCompare(serverHost) == .orderedSame
            && effectivePort(link) == effectivePort(server)
    }

    private static func effectivePort(_ url: URL) -> Int? {
        url.port ?? (url.scheme == "https" ? 443 : url.scheme == "http" ? 80 : nil)
    }
}
