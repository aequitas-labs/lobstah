import AppIntents
import Foundation

enum GlassShortcutRoute: String {
    case deck = "#deck"
    case messageHelm = "#message"
}

@MainActor
enum GlassShortcutRoutes {
    private static weak var glass: GlassViewController?
    private static var pending: GlassShortcutRoute?

    static func open(_ route: GlassShortcutRoute) {
        if let glass, glass.isViewLoaded { glass.open(route) } else { pending = route }
    }

    static func attach(_ viewController: GlassViewController) {
        glass = viewController
        if let route = pending {
            pending = nil
            viewController.open(route)
        }
    }
}

enum WaitingReply {
    static func text(for read: AttentionRead) -> String {
        switch read {
        case .signedOut:
            return "Open spyglass and sign in to see what's waiting on you."
        case .unreachable:
            return "spyglass can't check right now. Try again in a moment."
        case .current(let feed, _):
            guard feed.count > 0 else { return "Nothing is waiting on you." }
            let things = feed.count == 1 ? "1 thing is" : "\(feed.count) things are"
            guard let newest = feed.items.first else { return "\(things) waiting on you." }
            return "\(things) waiting on you. The newest: \(newest.title)"
        }
    }
}

struct WaitingOnMeIntent: AppIntent {
    static let title: LocalizedStringResource = "What's waiting on me"
    static let description = IntentDescription("Hear how many things are waiting on you.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: IntentDialog(stringLiteral: WaitingReply.text(for: await GlassAttentionFeed.read())))
    }
}

struct OpenDeckIntent: AppIntent {
    static let title: LocalizedStringResource = "Open the deck"
    static let description = IntentDescription("Open spyglass on Deck.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        GlassShortcutRoutes.open(.deck)
        return .result()
    }
}

struct MessageHelmIntent: AppIntent {
    static let title: LocalizedStringResource = "Message the helm"
    static let description = IntentDescription("Open spyglass ready to message the helm.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        GlassShortcutRoutes.open(.messageHelm)
        return .result()
    }
}

struct GlassShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: WaitingOnMeIntent(),
                    phrases: ["What's waiting on me in \(.applicationName)", "What's waiting in \(.applicationName)"],
                    shortTitle: "What's waiting", systemImageName: "tray.full")
        AppShortcut(intent: OpenDeckIntent(),
                    phrases: ["Open the deck in \(.applicationName)", "Open \(.applicationName) deck"],
                    shortTitle: "Open the deck", systemImageName: "rectangle.stack")
        AppShortcut(intent: MessageHelmIntent(),
                    phrases: ["Message the helm in \(.applicationName)", "Message the helm with \(.applicationName)"],
                    shortTitle: "Message the helm", systemImageName: "bubble.left")
    }
}
