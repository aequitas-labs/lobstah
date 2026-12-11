import SwiftUI
import UIKit
import UniformTypeIdentifiers

@MainActor
final class SharedToHelm: ObservableObject {
    enum Stage {
        case loading
        case signedOut
        case composing
        case sending
        case failed(String)
    }

    @Published var stage: Stage = GlassHelmMessages.connection() == nil ? .signedOut : .loading
    @Published var note = ""
    @Published var image: UIImage?
    var attachment: GlassHelmMessages.Attachment?

    var canSend: Bool {
        if case .sending = stage { return false }
        return !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || attachment != nil
    }
}

final class ShareViewController: UIViewController {
    private static let convertedImageQuality: CGFloat = 0.9
    private let shared = SharedToHelm()

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = UIColor(red: 22 / 255, green: 27 / 255, blue: 34 / 255, alpha: 1)
        let sheet = UIHostingController(rootView: ShareSheet(shared: shared, send: { [weak self] in self?.send() },
                                                             cancel: { [weak self] in self?.close() }))
        addChild(sheet)
        sheet.view.translatesAutoresizingMaskIntoConstraints = false
        sheet.view.backgroundColor = .clear
        view.addSubview(sheet.view)
        NSLayoutConstraint.activate([
            sheet.view.topAnchor.constraint(equalTo: view.topAnchor),
            sheet.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            sheet.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            sheet.view.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        sheet.didMove(toParent: self)
        guard case .loading = shared.stage else { return }
        Task { await load() }
    }

    private func load() async {
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        var link: String?
        var text: String?
        for provider in providers {
            if link == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
               let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, !url.isFileURL {
                link = url.absoluteString
            } else if text == nil, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                      let plain = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                text = plain
            } else if shared.attachment == nil, provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                shared.attachment = await imageAttachment(provider)
                shared.image = shared.attachment.flatMap { UIImage(data: $0.bytes) }
            }
        }
        let subject = items.first?.attributedContentText?.string
        let body = [text, link].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
        shared.note = HelmShareText.message(subject: subject, text: body)
        shared.stage = .composing
    }

    private func imageAttachment(_ provider: NSItemProvider) async -> GlassHelmMessages.Attachment? {
        if provider.hasItemConformingToTypeIdentifier(UTType.png.identifier),
           let png = try? await provider.loadItem(forTypeIdentifier: UTType.png.identifier) {
            if let data = png as? Data { return GlassHelmMessages.Attachment(name: "screenshot.png", bytes: data) }
            if let url = png as? URL, let data = try? Data(contentsOf: url) { return GlassHelmMessages.Attachment(name: "screenshot.png", bytes: data) }
        }
        guard let item = try? await provider.loadItem(forTypeIdentifier: UTType.image.identifier) else { return nil }
        let image: UIImage?
        switch item {
        case let data as Data: image = UIImage(data: data)
        case let url as URL: image = (try? Data(contentsOf: url)).flatMap(UIImage.init(data:))
        case let picture as UIImage: image = picture
        default: image = nil
        }
        return image?.jpegData(compressionQuality: Self.convertedImageQuality).map { GlassHelmMessages.Attachment(name: "photo.jpg", bytes: $0) }
    }

    private func send() {
        guard shared.canSend else { return }
        shared.stage = .sending
        let note = shared.note.trimmingCharacters(in: .whitespacesAndNewlines)
        let attachment = shared.attachment
        Task {
            switch await GlassHelmMessages.send(text: note, attachment: attachment) {
            case .sent: close()
            case .signedOut: shared.stage = .signedOut
            case .failed: shared.stage = .failed("This couldn't be sent. Check your connection and try again.")
            }
        }
    }

    private func close() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}

struct ShareSheet: View {
    @ObservedObject var shared: SharedToHelm
    let send: () -> Void
    let cancel: () -> Void
    @FocusState private var writingNote: Bool

    private let ink = Color(red: 242 / 255, green: 244 / 255, blue: 248 / 255)
    private let coral = Color(red: 232 / 255, green: 104 / 255, blue: 63 / 255)

    var body: some View {
        NavigationStack {
            content
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background(Color(red: 22 / 255, green: 27 / 255, blue: 34 / 255))
                .navigationTitle("Send to the helm")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if case .signedOut = shared.stage {
                        ToolbarItem(placement: .confirmationAction) { Button("Done", action: cancel) }
                    } else {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: cancel) }
                        ToolbarItem(placement: .confirmationAction) { confirm }
                    }
                }
        }
        .preferredColorScheme(.dark)
        .tint(coral)
    }

    @ViewBuilder private var content: some View {
        switch shared.stage {
        case .signedOut:
            Text("Open spyglass and sign in to send things to the helm.")
                .foregroundStyle(ink)
        case .loading:
            ProgressView()
        default:
            VStack(alignment: .leading, spacing: 12) {
                TextField("Add a note", text: $shared.note, axis: .vertical)
                    .lineLimit(2...6)
                    .foregroundStyle(ink)
                    .focused($writingNote)
                    .onAppear { writingNote = true }
                if let image = shared.image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(maxHeight: 200)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .accessibilityLabel("Image you are sending")
                }
                if case .failed(let reason) = shared.stage {
                    Text(reason).foregroundStyle(Color(red: 242 / 255, green: 139 / 255, blue: 130 / 255))
                }
            }
        }
    }

    @ViewBuilder private var confirm: some View {
        switch shared.stage {
        case .sending:
            Text("Sending…").foregroundStyle(ink.opacity(0.7))
        default:
            Button("Send", action: send).bold().disabled(!shared.canSend)
        }
    }
}
