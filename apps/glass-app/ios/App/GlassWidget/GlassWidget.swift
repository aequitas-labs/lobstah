import AppIntents
import SwiftUI
import WidgetKit

enum Attention: Hashable {
    case signedOut
    case clear
    case waiting(count: Int, item: WaitingItem?)
}

struct AttentionEntry: TimelineEntry {
    let date: Date
    let attention: Attention
    let glassOrigin: URL?
    var position: Int = 0
    var pageCount: Int = 0

    var link: URL? {
        guard let glassOrigin else { return nil }
        if case .waiting(_, let item?) = attention, item.route.range(of: #"^#card/c\d{1,15}$"#, options: .regularExpression) != nil {
            return URL(string: item.route, relativeTo: glassOrigin)?.absoluteURL
        }
        return glassOrigin
    }
}

enum AttentionTimeline {
    static let refresh: TimeInterval = 5 * 60

    static func entries(_ feed: AttentionFeed?, glassOrigin: URL?, from start: Date, page: DecisionPage = GlassWidgetStore.decisionPage()) -> [AttentionEntry] {
        guard let feed else { return [AttentionEntry(date: start, attention: .signedOut, glassOrigin: glassOrigin)] }
        guard feed.count > 0 else { return [AttentionEntry(date: start, attention: .clear, glassOrigin: glassOrigin)] }
        let position = page.position(in: feed.items.map(\.route))
        let item = feed.items.isEmpty ? nil : feed.items[position]
        return [AttentionEntry(date: start, attention: .waiting(count: feed.count, item: item),
                               glassOrigin: glassOrigin, position: position, pageCount: feed.items.count)]
    }
}

struct AttentionProvider: TimelineProvider {
    func placeholder(in context: Context) -> AttentionEntry {
        AttentionEntry(date: .now, attention: .clear, glassOrigin: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (AttentionEntry) -> Void) {
        Task { completion(await current().first ?? placeholder(in: context)) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<AttentionEntry>) -> Void) {
        Task {
            let entries = await current()
            let next = (entries.last?.date ?? .now).addingTimeInterval(AttentionTimeline.refresh)
            completion(Timeline(entries: entries, policy: .after(next)))
        }
    }

    private func current() async -> [AttentionEntry] {
        switch await GlassAttentionFeed.read() {
        case .signedOut(let origin):
            return AttentionTimeline.entries(nil, glassOrigin: origin, from: .now)
        case .current(let feed, let origin):
            return AttentionTimeline.entries(feed, glassOrigin: origin, from: .now)
        case .unreachable(let lastKnown, let origin):
            return AttentionTimeline.entries(lastKnown ?? AttentionFeed(count: 0, items: []), glassOrigin: origin, from: .now)
        }
    }
}

struct MoveDecision: AppIntent {
    static var title: LocalizedStringResource = "Browse decisions"
    static var isDiscoverable: Bool = false

    @Parameter(title: "Direction") var direction: Int

    init() {}
    init(direction: Int) { self.direction = direction }

    func perform() async throws -> some IntentResult {
        if let data = GlassWidgetStore.lastFeed(), let feed = try? JSONDecoder().decode(AttentionFeed.self, from: data) {
            var page = GlassWidgetStore.decisionPage()
            page.move(by: direction, in: feed.items.map(\.route))
            GlassWidgetStore.rememberDecisionPage(page)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "GlassAttention")
        return .result()
    }
}

struct Waves: Shape {
    var crest: CGFloat
    var swell: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let level = rect.minY + rect.height * crest
        let step = rect.width / 4
        path.move(to: CGPoint(x: rect.minX, y: level))
        for index in 0..<4 {
            let start = rect.minX + CGFloat(index) * step
            let lift: CGFloat = index.isMultiple(of: 2) ? -swell : swell
            path.addQuadCurve(to: CGPoint(x: start + step, y: level), control: CGPoint(x: start + step / 2, y: level + lift))
        }
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

private enum Palette {
    static let deep = Color(red: 14 / 255, green: 17 / 255, blue: 22 / 255)
    static let backWave = Color(red: 27 / 255, green: 53 / 255, blue: 80 / 255)
    static let frontWave = Color(red: 36 / 255, green: 83 / 255, blue: 122 / 255)
    static let coral = Color(red: 232 / 255, green: 104 / 255, blue: 63 / 255)
    static let ink = Color(red: 242 / 255, green: 244 / 255, blue: 248 / 255)
}

struct Sea: View {
    var body: some View {
        ZStack(alignment: .bottom) {
            Waves(crest: 0.35, swell: 6).fill(Palette.backWave)
            Waves(crest: 0.6, swell: 5).fill(Palette.frontWave)
        }
        .frame(height: 40)
    }
}

struct HomeAttentionView: View {
    let entry: AttentionEntry

    var body: some View {
        ZStack(alignment: .bottom) {
            Sea()
            Group {
                switch entry.attention {
                case .signedOut:
                    Text("Sign in to spyglass")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.ink)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                case .clear:
                    Image("WidgetLobstah")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 78, height: 78)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .padding(.bottom, 14)
                        .accessibilityLabel("Nothing is waiting on you")
                case .waiting(let count, let item):
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .top) {
                            Text("\(count) waiting")
                                .font(.title3.weight(.bold))
                                .foregroundStyle(Palette.ink)
                                .contentTransition(.numericText(value: Double(count)))
                            Spacer(minLength: 0)
                            Image("WidgetLobstah").resizable().scaledToFit().frame(width: 30, height: 30)
                        }
                        if let item {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.label).font(.caption).foregroundStyle(Palette.coral).lineLimit(1)
                                Text(item.title).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(2)
                                if let detail = item.detail, !detail.isEmpty {
                                    Text(detail).font(.caption).foregroundStyle(Palette.ink).lineLimit(1)
                                }
                            }
                            .id(item)
                            .transition(.push(from: .bottom))
                        }
                        Spacer(minLength: 0)
                        if entry.pageCount > 1 {
                            HStack {
                                Button(intent: MoveDecision(direction: -1)) {
                                    Image(systemName: "chevron.left").frame(width: 28, height: 28)
                                }
                                .accessibilityLabel("Previous decision")
                                Spacer(minLength: 0)
                                Text("\(entry.position + 1) of \(entry.pageCount)").font(.caption)
                                Spacer(minLength: 0)
                                Button(intent: MoveDecision(direction: 1)) {
                                    Image(systemName: "chevron.right").frame(width: 28, height: 28)
                                }
                                .accessibilityLabel("Next decision")
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(Palette.ink)
                        }
                    }
                    .padding(.bottom, entry.pageCount > 1 ? 0 : 12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
            .padding(16)
        }
        .animation(.smooth, value: entry.attention)
        .widgetURL(entry.link)
        .containerBackground(Palette.deep, for: .widget)
    }
}

struct LockAttentionView: View {
    @Environment(\.widgetFamily) private var family
    let entry: AttentionEntry

    private var count: Int? {
        if case .waiting(let count, _) = entry.attention { return count }
        return nil
    }

    private var summary: String {
        switch entry.attention {
        case .signedOut: return "Sign in"
        case .clear: return "Nothing waiting"
        case .waiting(let count, _): return "\(count) waiting"
        }
    }

    var body: some View {
        Group {
            switch family {
            case .accessoryInline:
                Text(summary)
            case .accessoryRectangular:
                HStack(spacing: 6) {
                    Image("WidgetLobstah").resizable().scaledToFit().frame(width: 26, height: 26).widgetAccentable()
                    Text(summary).font(.headline)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            default:
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Image("WidgetLobstah").resizable().scaledToFit().frame(width: 20, height: 20).widgetAccentable()
                        if let count { Text("\(count)").font(.headline).contentTransition(.numericText(value: Double(count))) }
                    }
                }
            }
        }
        .widgetURL(entry.glassOrigin)
        .containerBackground(.clear, for: .widget)
    }
}

struct AttentionWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: AttentionEntry

    var body: some View {
        switch family {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: LockAttentionView(entry: entry)
        default: HomeAttentionView(entry: entry)
        }
    }
}

struct AttentionWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "GlassAttention", provider: AttentionProvider()) { entry in
            AttentionWidgetView(entry: entry)
        }
        .configurationDisplayName("Waiting on you")
        .description("What needs you, from your boats")
        .contentMarginsDisabled()
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

@main
struct GlassWidgetBundle: WidgetBundle {
    var body: some Widget {
        AttentionWidget()
    }
}
