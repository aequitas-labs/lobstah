import Foundation

public struct AckInfo: Decodable, Equatable {
  public let at: String
  public let by: String
}

public struct AttentionItem: Decodable, Equatable {
  public let id: String
  public let verb: String
  public let note: String?
  public var key: String? = nil
  public var acked: AckInfo? = nil
  public var quiet: Bool? = nil
  public var kind: String? = nil
  public var prUrl: String? = nil
  public var reviewUrl: String? = nil
  public var headline: String? = nil
  public var petOpen: String? = nil
  public var stateHash: String? = nil
  public var grounds: String? = nil
  public var glass: String? = nil

  public init(id: String, verb: String, note: String?, key: String? = nil, acked: AckInfo? = nil, kind: String? = nil, prUrl: String? = nil, stateHash: String? = nil, grounds: String? = nil, glass: String? = nil) {
    self.id = id
    self.verb = verb
    self.note = note
    self.key = key
    self.acked = acked
    self.kind = kind
    self.prUrl = prUrl
    self.stateHash = stateHash
    self.grounds = grounds
    self.glass = glass
  }

  public var identity: String { "\(kind ?? "question"):\(key ?? id)" }

  public var prLink: URL? { ((kind?.hasPrefix("pr:") ?? false) || kind == "stack-ready" || kind == "review" ) ? (reviewUrl ?? prUrl).flatMap(URL.init(string:)) : nil }

  public func glassAddress(local: URL) -> GlassAddress {
    guard let glass, let url = URL(string: glass), let host = url.host, url.user == nil, url.password == nil else {
      return GlassAddress(url: local, hosted: false)
    }
    let loopback = url.scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(host)
    guard url.scheme == "https" || loopback else { return GlassAddress(url: local, hosted: false) }
    return GlassAddress(url: url, hosted: true)
  }

  public func reportLink(glass: URL) -> URL? {
    guard kind == "report", let key, let encoded = key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
    return URL(string: "\(glass.absoluteString)/report/\(encoded)")
  }

  public func decisionLink(glass: URL) -> URL? {
    guard kind == "decision", let key, let encoded = key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
    return URL(string: "\(glass.absoluteString)/#decision/\(encoded)")
  }

  public func glassTarget(glass: URL) -> GlassTarget? {
    let address = glassAddress(local: glass)
    if address.hosted && (kind == "report" || kind == "decision") {
      return GlassTarget(hash: address.url.fragment.map { "#\($0)" } ?? "", url: address.url)
    }
    guard let key, let encoded = key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
    if kind == "review" || kind == "pr:draft" {
      let prKey = key.replacingOccurrences(of: "review:", with: "pr:")
      guard let prEncoded = prKey.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
      var components = URLComponents(url: address.url, resolvingAgainstBaseURL: false)
      components?.percentEncodedFragment = "pr/\(prEncoded)"
      if let url = components?.url { return GlassTarget(hash: "#pr/\(prEncoded)", url: url) }
    }
    if let url = reportLink(glass: glass) { return GlassTarget(hash: "#report/\(encoded)", url: url) }
    if let url = decisionLink(glass: glass) { return GlassTarget(hash: "#decision/\(encoded)", url: url) }
    return nil
  }


  public var ackArguments: [String]? {
    key.map { ["attention", "ack", $0, "--by", "pet"] }
  }

  public var kindLabel: String? {
    switch kind {
    case "pr:draft": return "draft"
    case "pr:review": return "review"
    case "pr:checks": return "checks"
    case "pr:conflict": return "conflicts"
    case "pr:ready": return "ready"
    case "stack-ready": return "stack ready"
    case "landed": return "landed"
    case "watch": return "watch"
    case "report": return "report"
    case "review": return nil
    default: return nil
    }
  }

  public var bubbleText: String {
    let body = headline ?? note ?? verb
    return kindLabel.map { "\($0) · \(body)" } ?? body
  }

  public var bubbleLine: String {
    let text = bubbleText
    return text.count > 80 ? String(text.prefix(79)) + "…" : text
  }

  public func standingFor(extra: Int) -> AttentionItem {
    var item = AttentionItem(id: id, verb: verb, note: (headline ?? note ?? verb) + " (+\(extra) more)", key: key, kind: kind, prUrl: prUrl, stateHash: stateHash)
    item.petOpen = petOpen
    item.reviewUrl = reviewUrl
    return item
  }
}

public func clickAttentionItem(
  _ item: AttentionItem,
  glass: URL,
  helmLive: Bool = false,
  open: @escaping (URL) -> Void,
  focusHelm: @escaping (URL) -> Void,
  showGlass: (GlassTarget, @escaping () -> Void) -> Void = { _, otherwise in otherwise() },
  showApp: (GlassTarget, @escaping () -> Void) -> Void = { _, otherwise in otherwise() },
  acknowledge: ([String]) -> Void
) {
  let address = item.glassAddress(local: glass)
  if let url = item.prLink, item.kind != "pr:draft" && item.kind != "review" {
    open(url)
  } else if let target = item.glassTarget(glass: glass) {
    let isDecision = item.kind == "decision"
    switch item.petOpen {
    case "tab":
      open(target.url)
    case "app":
      showApp(target) { open(target.url) }
    case "helm":
      focusHelm(target.url)
    default:
      if address.hosted {
        open(target.url)
      } else {
        showGlass(target) {
          if isDecision && helmLive { focusHelm(target.url) } else { open(target.url) }
        }
      }
    }
  } else if address.hosted {
    open(address.url)
  } else {
    focusHelm(glass)
  }
  if item.kind != "review" && item.kind != "pr:draft", let args = item.ackArguments { acknowledge(args) }
}

public struct ClickedItems {
  private var hidden: [String: String] = [:]

  public init() {}

  public mutating func hide(_ item: AttentionItem) {
    if let hash = item.stateHash { hidden[item.identity] = hash }
  }

  public mutating func walking(_ items: [AttentionItem]) -> [AttentionItem] {
    var read: [String: String] = [:]
    for item in items { if let hash = item.stateHash { read[item.identity] = hash } }
    hidden = hidden.filter { read[$0.key] == $0.value }
    return items.filter { item in item.stateHash == nil || hidden[item.identity] != item.stateHash }
  }
}

public struct AttentionReport: Decodable {
  public let attention: [AttentionItem]
}

public func lobstahHome() -> URL {
  if let home = ProcessInfo.processInfo.environment["LOBSTAH_HOME"] {
    return URL(fileURLWithPath: home)
  }
  return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".lobstah")
}

public typealias LobstahRunner = ([String]) -> CommandOutcome

public let readTimeout: TimeInterval = 10

public let defaultRunner: LobstahRunner = { args in
  execute("/usr/bin/env", ["lobstah"] + args, timeout: readTimeout).outcome
}

public let attentionCommands: [[String]] = [
  ["attention", "--json"],
  ["man", "tend", "--json"],
]

public struct AttentionRead: Equatable {
  public let items: [AttentionItem]?
  public let command: String?
  public let failure: String?
}

public func decodeAttention(_ outcome: CommandOutcome) -> Result<[AttentionItem], ReadFailure> {
  switch outcome {
  case .timedOut:
    return .failure(.timeout)
  case .launchFailed(let why):
    return .failure(.launch(why))
  case let .exited(status, data):
    if status != 0 { return .failure(.exit(status)) }
    guard let report = try? JSONDecoder().decode(AttentionReport.self, from: data) else {
      return .failure(.undecodable(data.count))
    }
    return .success(report.attention)
  }
}

public enum ReadFailure: Error, Equatable, CustomStringConvertible {
  case timeout
  case exit(Int32)
  case undecodable(Int)
  case launch(String)

  public var description: String {
    switch self {
    case .timeout: return "timed out"
    case .exit(let status): return "exited with status \(status)"
    case .undecodable(let bytes): return "output does not decode (\(bytes) bytes)"
    case .launch(let why): return "did not start (\(why))"
    }
  }
}

public func readAttention(run: LobstahRunner = defaultRunner) -> AttentionRead {
  var reasons: [String] = []
  for args in attentionCommands {
    let label = args.joined(separator: " ")
    switch decodeAttention(run(args)) {
    case .success(let items):
      return AttentionRead(items: items.filter { $0.acked == nil && $0.quiet != true }, command: label, failure: nil)
    case .failure(let why):
      reasons.append("`lobstah \(label)` \(why)")
    }
  }
  return AttentionRead(items: nil, command: nil, failure: reasons.joined(separator: "; "))
}

public func ackOutcome(_ outcome: CommandOutcome) -> Result<Void, ReadFailure> {
  switch outcome {
  case .timedOut: return .failure(.timeout)
  case .launchFailed(let why): return .failure(.launch(why))
  case let .exited(status, _): return status == 0 ? .success(()) : .failure(.exit(status))
  }
}
