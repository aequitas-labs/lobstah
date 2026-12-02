import Foundation

public struct GlassShowResult: Decodable, Equatable {
  public var delivered: Bool
  public var host: String?
  public var visible: Bool?
  public var seenAgoMs: Double?

  public init(delivered: Bool, host: String? = nil, visible: Bool? = nil, seenAgoMs: Double? = nil) {
    self.delivered = delivered
    self.host = host
    self.visible = visible
    self.seenAgoMs = seenAgoMs
  }
}

public struct GlassAddress: Equatable {
  public let url: URL
  public let hosted: Bool

  public init(url: URL, hosted: Bool) {
    self.url = url
    self.hosted = hosted
  }
}

public struct GlassTarget: Equatable {
  public let hash: String
  public let url: URL

  public init(hash: String, url: URL) {
    self.hash = hash
    self.url = url
  }
}

public let claudeDesktopBundle = "com.anthropic.claudefordesktop"

public func glassHostBundles(_ host: String?) -> [String] {
  switch host {
  case "claude": return [claudeDesktopBundle]
  case "chrome":
    return ["com.google.Chrome", "company.thebrowser.Browser", "com.brave.Browser", "com.vivaldi.Vivaldi",
            "com.operasoftware.Opera", "org.chromium.Chromium", "com.google.Chrome.canary"]
  case "edge": return ["com.microsoft.edgemac"]
  case "firefox": return ["org.mozilla.firefox", "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly"]
  case "safari": return ["com.apple.Safari", "com.apple.SafariTechnologyPreview"]
  default: return []
  }
}

public enum GlassRoute: Equatable {
  case raise(bundleIds: [String], sessionLink: URL?)
  case fallback
}

public func glassRoute(_ result: GlassShowResult?, helm: HelmRegistration?, defaultBrowser: String? = nil) -> GlassRoute {
  guard let result, result.delivered else { return .fallback }
  if result.host == "claude" {
    let link = helm?.link.flatMap { $0.hasPrefix("claude://claude.ai/") ? URL(string: $0) : nil }
    return .raise(bundleIds: [claudeDesktopBundle], sessionLink: link)
  }
  var bundles = glassHostBundles(result.host)
  if let defaultBrowser {
    if bundles.isEmpty { bundles = [defaultBrowser] }
    else if let at = bundles.firstIndex(of: defaultBrowser) { bundles.insert(bundles.remove(at: at), at: 0) }
  }
  return .raise(bundleIds: bundles, sessionLink: nil)
}

public func glassShowArguments(_ hash: String, port: Int, installedOnly: Bool = false) -> [String] {
  ["glass", "show", hash, "--port", String(port), "--json"] + (installedOnly ? ["--app"] : [])
}

public func isInstalledChromeGlass(_ info: [String: Any], glass: URL) -> Bool {
  guard info["CrBundleIdentifier"] as? String == "com.google.Chrome",
        let bundle = info["CFBundleIdentifier"] as? String, bundle.hasPrefix("com.google.Chrome.app."),
        let shortcut = info["CrAppModeShortcutURL"] as? String, let url = URL(string: shortcut) else { return false }
  let safe = url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(url.host ?? ""))
  return safe && url.scheme == glass.scheme && url.host == glass.host && url.port == glass.port
    && (url.path.isEmpty || url.path == "/") && url.user == nil && url.password == nil && url.query == nil
}

public func usesLocalGlassShow(_ target: GlassTarget, local: URL) -> Bool {
  target.url.scheme == local.scheme && target.url.host == local.host && target.url.port == local.port
}

public func decodeGlassShow(_ outcome: CommandOutcome) -> GlassShowResult? {
  guard case let .exited(status, data) = outcome, status == 0 else { return nil }
  return try? JSONDecoder().decode(GlassShowResult.self, from: data)
}

public enum GlassClickOutcome: Equatable {
  case raised(String)
  case fellBack
}

@discardableResult
public func showInGlass(
  _ target: GlassTarget,
  helm: HelmRegistration?,
  defaultBrowser: String?,
  show: (String) -> GlassShowResult?,
  activate: ([String]) -> String?,
  open: (URL) -> Void,
  otherwise: () -> Void
) -> GlassClickOutcome {
  switch glassRoute(show(target.hash), helm: helm, defaultBrowser: defaultBrowser) {
  case .fallback:
    otherwise()
    return .fellBack
  case let .raise(bundles, link):
    guard let raised = activate(bundles) else {
      otherwise()
      return .fellBack
    }
    if let link { open(link) }
    return .raised(raised)
  }
}
