import AppKit
import LobstahPetCore

let glassPort: Int = ProcessInfo.processInfo.environment["LOBSTAH_GLASS_PORT"].flatMap { Int($0) } ?? 4949
let glassURL = URL(string: "http://127.0.0.1:\(glassPort)")!

func defaultBrowserBundle() -> String? {
  guard let app = NSWorkspace.shared.urlForApplication(toOpen: glassURL) else { return nil }
  return Bundle(url: app)?.bundleIdentifier
}

func activateFirstRunning(_ bundles: [String]) -> String? {
  for bundle in bundles {
    if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first, app.activate() {
      return bundle
    }
  }
  return nil
}

func showGlass(_ target: GlassTarget, otherwise: @escaping () -> Void) {
  DispatchQueue.global().async {
    let result = decodeGlassShow(execute("/usr/bin/env", ["lobstah"] + glassShowArguments(target.hash, port: glassPort), timeout: 4).outcome)
    DispatchQueue.main.async {
      showInGlass(target, helm: readHelm(), defaultBrowser: defaultBrowserBundle(),
        show: { _ in result },
        activate: activateFirstRunning,
        open: { NSWorkspace.shared.open($0) },
        otherwise: otherwise)
    }
  }
}

func showInstalledGlass(_ target: GlassTarget, otherwise: @escaping () -> Void) {
  let roots = [FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Chrome Apps.localized"),
               FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
               URL(fileURLWithPath: "/Applications")]
  DispatchQueue.global().async {
    let apps = roots.flatMap { (try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil)) ?? [] }
    let candidate = apps.sorted { $0.path < $1.path }.first { app in
      guard app.pathExtension == "app", let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")) as? [String: Any] else { return false }
      return isInstalledChromeGlass(info, glass: target.url)
    }
    DispatchQueue.main.async {
      guard let candidate else { otherwise(); return }
      var finished = false
      func finish(_ delivered: Bool) {
        guard !finished else { return }
        finished = true
        if !delivered { otherwise() }
      }
      let launchCallbackGiveUpSeconds: TimeInterval = 8
      DispatchQueue.main.asyncAfter(deadline: .now() + launchCallbackGiveUpSeconds) { finish(false) }
      let config = NSWorkspace.OpenConfiguration()
      config.activates = true
      if !usesLocalGlassShow(target, local: glassURL) {
        NSWorkspace.shared.open([target.url], withApplicationAt: candidate, configuration: config) { app, error in
          DispatchQueue.main.async {
            guard !finished else { return }
            guard error == nil, let app, app.activate() else { finish(false); return }
            finish(NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier)
          }
        }
        return
      }
      NSWorkspace.shared.openApplication(at: candidate, configuration: config) { app, error in
        DispatchQueue.main.async {
          guard !finished else { return }
          guard error == nil, let app, app.activate() else { finish(false); return }
          DispatchQueue.global().async {
            let deadline = Date().addingTimeInterval(5)
            var delivered = false
            while Date() < deadline {
              let result = decodeGlassShow(execute("/usr/bin/env", ["lobstah"] + glassShowArguments(target.hash, port: glassPort, installedOnly: true), timeout: 2).outcome)
              if result?.delivered == true { delivered = true; break }
              Thread.sleep(forTimeInterval: 0.25)
            }
            DispatchQueue.main.async { finish(delivered && NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier) }
          }
        }
      }
    }
  }
}

func openSpyglass() {
  showGlass(GlassTarget(hash: "", url: glassURL)) { NSWorkspace.shared.open(glassURL) }
}

func ackItem(_ item: AttentionItem) {
  guard let args = item.ackArguments else { return }
  ackAttention(args)
}

func ackAttention(_ args: [String]) {
  DispatchQueue.global().async {
    if case let .failure(why) = ackOutcome(defaultRunner(args)) {
      petLog("ack failed for \(args[2]): `lobstah attention ack` \(why)")
    }
  }
}

func readHelm() -> HelmRegistration? {
  let dir = lobstahHome().appendingPathComponent("helm")
  guard let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else { return nil }
  for f in files where f.pathExtension == "json" {
    if let data = try? Data(contentsOf: f),
       let helm = try? JSONDecoder().decode(HelmRegistration.self, from: data) {
      return helm
    }
  }
  return nil
}

func osascript(_ source: String) -> Bool {
  var error: NSDictionary?
  let script = NSAppleScript(source: source)
  script?.executeAndReturnError(&error)
  return error == nil
}

func focusHelm(fallback: URL = glassURL) {
  for step in helmFocusSteps(readHelm(), glass: fallback) {
    if runFocusStep(step) { return }
  }
}

func runFocusStep(_ step: HelmFocusStep) -> Bool {
  switch step {
  case .itermSession(let uuid):
    return osascript("""
      tell application "iTerm2"
        repeat with w in windows
          repeat with t in tabs of w
            repeat with s in sessions of t
              if id of s contains "\(uuid)" then
                select t
                select w
                activate
                return
              end if
            end repeat
          end repeat
        end repeat
      end tell
      """)
  case .terminalTab(let tty):
    return osascript("""
      tell application "Terminal"
        repeat with w in windows
          repeat with t in tabs of w
            if (tty of t as string) ends with "\(tty)" then
              set selected of t to true
              set frontmost of w to true
              activate
              return
            end if
          end repeat
        end repeat
      end tell
      """)
  case .editor(let bundle, let cwd):
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    p.arguments = ["-b", bundle, cwd]
    try? p.run()
    return true
  case .activateApp(let bundle):
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { return false }
    app.activate()
    return true
  case .revive(let cwd, let command):
    _ = osascript("""
      tell application "Terminal"
        do script "cd \(cwd) && \(command)"
        activate
      end tell
      """)
    return true
  case .openGlass(let url):
    NSWorkspace.shared.open(url)
    return true
  }
}

final class PetView: NSView {
  weak var pet: Pet?
  override func mouseDown(with event: NSEvent) {
    guard let item = pet?.item else { focusHelm(); return }
    if item.kind != "review" && item.kind != "pr:draft" { delegate.hideClicked(item) }
    clickAttentionItem(item, glass: glassURL,
      helmLive: helmIsLive(readHelm()),
      open: { NSWorkspace.shared.open($0) },
      focusHelm: { focusHelm(fallback: $0) },
      showGlass: showGlass,
      showApp: showInstalledGlass,
      acknowledge: ackAttention)
  }
  override func updateTrackingAreas() {
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.cursorUpdate, .mouseEnteredAndExited, .activeAlways], owner: self, userInfo: nil))
    super.updateTrackingAreas()
  }
  override func cursorUpdate(with event: NSEvent) { NSCursor.pointingHand.set() }
  @objc func acknowledge() {
    guard let item = pet?.item else { return }
    delegate.hideClicked(item)
    ackItem(item)
  }

  override func rightMouseDown(with event: NSEvent) {
    let menu = NSMenu()
    if let url = pet?.item.prLink {
      let open = NSMenuItem(title: "Open PR", action: #selector(NSApplication.petOpenURL(_:)), keyEquivalent: "")
      open.target = NSApp
      open.representedObject = url
      menu.addItem(open)
    }
    if pet?.item.key != nil {
      let ack = NSMenuItem(title: "Acknowledge", action: #selector(PetView.acknowledge), keyEquivalent: "")
      ack.target = self
      menu.addItem(ack)
    }
    let glass = NSMenuItem(title: "Open spyglass", action: #selector(NSApplication.petOpenGlass), keyEquivalent: "")
    glass.target = NSApp
    menu.addItem(glass)
    menu.addItem(.separator())
    let quit = NSMenuItem(title: "Quit Lobstah Pet", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
    quit.target = NSApp
    menu.addItem(quit)
    NSMenu.popUpContextMenu(menu, with: event, for: self)
  }
}

extension NSApplication {
  @objc func petOpenGlass() {
    openSpyglass()
  }
  @objc func petOpenURL(_ sender: NSMenuItem) {
    if let url = sender.representedObject as? URL { NSWorkspace.shared.open(url) }
  }
}

final class Pet {
  static let spriteSheet: NSImage? = Bundle.module.url(forResource: "lob-sprite", withExtension: "png").flatMap { NSImage(contentsOf: $0) }
  static let starImage: NSImage? = Bundle.module.url(forResource: "star", withExtension: "png").flatMap { NSImage(contentsOf: $0) }

  var item: AttentionItem
  let panel: NSPanel
  let spriteLayer = CALayer()
  var x: CGFloat
  let speed: CGFloat
  var entryAfter: Date?
  var frame = 0
  let screens: [NSScreen]
  var screenIndex = 0
  var hiddenUntil: Date?
  var entryX: CGFloat = -10_000
  var hovered = false { didSet { bubble?.isHidden = !hovered } }
  weak var bubble: NSView?
  weak var label: NSTextField?

  static func walkingSpeed(for key: String) -> CGFloat {
    let fnv1aOffsetBasis: UInt32 = 2_166_136_261
    let fnv1aPrime: UInt32 = 16_777_619
    var stableAcrossProcessesHash = fnv1aOffsetBasis
    for byte in key.utf8 { stableAcrossProcessesHash = (stableAcrossProcessesHash ^ UInt32(byte)) &* fnv1aPrime }
    return CGFloat(90 + stableAcrossProcessesHash % 71)
  }

  init(item: AttentionItem, entryIndex: Int) {
    self.item = item
    self.screens = NSScreen.screens.sorted { $0.frame.minX < $1.frame.minX }
    self.speed = Pet.walkingSpeed(for: item.identity)
    let delay = Double.random(in: 0...2)
    self.entryAfter = Date().addingTimeInterval(delay)
    let first = screens.first?.frame ?? .zero
    self.x = first.minX - 200 - CGFloat(entryIndex) * 140
    self.entryX = self.x

    let panelW: CGFloat = 300
    let panelH: CGFloat = 150
    panel = NSPanel(
      contentRect: NSRect(x: x, y: 0, width: panelW, height: panelH),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false
    )
    panel.level = .floating
    panel.backgroundColor = .clear
    panel.isOpaque = false
    panel.hasShadow = false
    panel.ignoresMouseEvents = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.acceptsMouseMovedEvents = true

    let root = PetView(frame: NSRect(x: 0, y: 0, width: panelW, height: panelH))
    root.wantsLayer = true
    panel.contentView = root

    let spriteW: CGFloat = 108, spriteH: CGFloat = 84
    spriteLayer.frame = CGRect(x: 168, y: 0, width: spriteW, height: spriteH)
    if let sheet = Pet.spriteSheet {
      var rect = CGRect(origin: .zero, size: sheet.size)
      spriteLayer.contents = sheet.cgImage(forProposedRect: &rect, context: nil, hints: nil)
    }
    let framesInSpriteSheet: CGFloat = 4
    spriteLayer.contentsRect = CGRect(x: 0, y: 0, width: 1 / framesInSpriteSheet, height: 1)
    spriteLayer.magnificationFilter = .nearest
    root.layer?.addSublayer(spriteLayer)

    let bubble = NSView(frame: NSRect(x: 40, y: 88, width: 236, height: 58))
    bubble.isHidden = true
    bubble.wantsLayer = true
    bubble.layer?.backgroundColor = NSColor(calibratedRed: 0.086, green: 0.106, blue: 0.133, alpha: 0.96).cgColor
    bubble.layer?.borderColor = NSColor(calibratedWhite: 0.35, alpha: 1).cgColor
    bubble.layer?.borderWidth = 1
    bubble.layer?.cornerRadius = 10

    let star = NSImageView(frame: NSRect(x: 168 + 82, y: spriteH - 9, width: 22, height: 22))
    star.image = Pet.starImage
    star.imageScaling = .scaleProportionallyUpOrDown
    star.wantsLayer = true
    star.layer?.magnificationFilter = .nearest

    let label = NSTextField(wrappingLabelWithString: item.bubbleLine)
    label.font = NSFont.monospacedSystemFont(ofSize: 10, weight: .regular)
    let fitted = label.sizeThatFits(NSSize(width: 216, height: 120))
    bubble.setFrameSize(NSSize(width: min(236, fitted.width + 20), height: fitted.height + 12))
    bubble.setFrameOrigin(NSPoint(x: 276 - bubble.frame.width, y: 88))
    label.frame = NSRect(x: 10, y: 6, width: fitted.width, height: fitted.height)
    label.textColor = NSColor(calibratedRed: 0.86, green: 0.89, blue: 0.92, alpha: 1)
    label.maximumNumberOfLines = 3
    label.cell?.truncatesLastVisibleLine = true
    bubble.addSubview(label)
    root.addSubview(bubble)
    root.addSubview(star)
    root.pet = self
    self.bubble = bubble
    self.label = label

    panel.orderOut(nil)
  }

  func update(item: AttentionItem) {
    guard self.item != item else { return }
    self.item = item
    guard let label, let bubble else { return }
    label.stringValue = item.bubbleLine
    let fitted = label.sizeThatFits(NSSize(width: 216, height: 120))
    bubble.setFrameSize(NSSize(width: min(236, fitted.width + 20), height: fitted.height + 12))
    bubble.setFrameOrigin(NSPoint(x: 276 - bubble.frame.width, y: 88))
    label.frame = NSRect(x: 10, y: 6, width: fitted.width, height: fitted.height)
  }

  func tick(_ dt: CGFloat) {
    if let until = entryAfter {
      if Date() < until { return }
      entryAfter = nil
      panel.orderFrontRegardless()
    }
    let inside = panel.frame.contains(NSEvent.mouseLocation) && panel.isVisible
    if inside != hovered {
      hovered = inside
      if !inside { NSCursor.arrow.set() }
    }
    if inside { NSCursor.pointingHand.set() }
    if let until = hiddenUntil {
      if Date() < until { return }
      hiddenUntil = nil
      panel.orderFrontRegardless()
    }
    if !hovered { x += speed * dt }
    let current = screens[screenIndex]
    let cutoff = current.frame.maxX - panel.frame.width
    if x > cutoff {
      panel.orderOut(nil)
      screenIndex = (screenIndex + 1) % screens.count
      x = screens[screenIndex].frame.minX + 2
      entryX = x
      hiddenUntil = Date().addingTimeInterval(2.5)
      return
    }
    let fadeOut = max(0, min(1, (cutoff - x) / 110))
    let fadeIn = max(0, min(1, (x - entryX) / 40))
    panel.alphaValue = min(fadeOut, fadeIn)
    panel.setFrameOrigin(NSPoint(x: x, y: screens[screenIndex].visibleFrame.minY + 2))
  }

  func step() {
    frame = (frame + 1) % 4
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    spriteLayer.contentsRect = CGRect(x: CGFloat(frame) / 4, y: 0, width: 0.25, height: 1)
    CATransaction.commit()
  }

  func close() { panel.orderOut(nil) }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  var petsByKey: [String: Pet] = [:]
  var clicked = ClickedItems()
  var statusItem: NSStatusItem?
  var preview = ProcessInfo.processInfo.environment["LOBSTAH_PET_PREVIEW"] != nil
  let diagnostics = ProcessInfo.processInfo.environment["LOBSTAH_PET_DIAGNOSTICS"] != nil
  var polling = false
  let monitor = ReadMonitor()

  var activity: NSObjectProtocol?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    activity = ProcessInfo.processInfo.beginActivity(options: .userInitiated, reason: "pet animation")

    if ProcessInfo.processInfo.environment["LOBSTAH_PET_MENUBAR"] != nil {
      statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
      statusItem?.button?.title = "🦞"
      let menu = NSMenu()
      menu.addItem(NSMenuItem(title: "Preview pet", action: #selector(togglePreview), keyEquivalent: "p"))
      menu.addItem(NSMenuItem(title: "Open spyglass", action: #selector(openGlass), keyEquivalent: "g"))
      menu.addItem(.separator())
      menu.addItem(NSMenuItem(title: "Quit Lobstah Pet", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
      for item in menu.items { item.target = self }
      statusItem?.menu = menu
    }

    var lastTick = CACurrentMediaTime()
    let walker = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { _ in
      let now = CACurrentMediaTime()
      let dt = CGFloat(min(0.35, now - lastTick))
      lastTick = now
      for pet in self.petsByKey.values { pet.tick(dt) }
    }
    walker.tolerance = 0.002
    Timer.scheduledTimer(withTimeInterval: 0.14, repeats: true) { _ in
      for pet in self.petsByKey.values { pet.step() }
    }
    let attentionPollSeconds: TimeInterval = 6
    Timer.scheduledTimer(withTimeInterval: attentionPollSeconds, repeats: true) { _ in self.poll() }
    poll()
  }

  func hideClicked(_ item: AttentionItem) {
    clicked.hide(item)
    guard item.stateHash != nil else { return }
    DispatchQueue.main.async { self.petsByKey.removeValue(forKey: item.identity)?.close() }
  }

  @objc func togglePreview() {
    preview.toggle()
    poll()
  }

  @objc func openGlass() {
    openSpyglass()
  }

  func poll() {
    guard !polling else { return }
    polling = true
    DispatchQueue.global().async {
      let read = readAttention()
      self.monitor.record(read)
      let snapshot = read.items
      DispatchQueue.main.async {
        self.polling = false
        guard let fresh = snapshot else { return }
        var items = self.clicked.walking(fresh)
        if items.isEmpty && self.preview {
          items = [AttentionItem(id: "preview", verb: "needs-decision", note: "the lobster preview — questions crawl in here")]
        }
        let maxWalkingPets = 4
        let extra = items.count > maxWalkingPets ? items.count - maxWalkingPets : 0
        var shown = Array(items.prefix(maxWalkingPets))
        if extra > 0 {
          let last = shown.removeLast()
          shown.append(last.standingFor(extra: extra))
        }
        let visibleKeys = Set(shown.map(\.identity))
        for key in self.petsByKey.keys.filter({ !visibleKeys.contains($0) }) {
          self.petsByKey.removeValue(forKey: key)?.close()
        }
        let entering = shown.filter { self.petsByKey[$0.identity] == nil }
        for (index, item) in entering.enumerated() {
          self.petsByKey[item.identity] = Pet(item: item, entryIndex: index)
        }
        for item in shown {
          self.petsByKey[item.identity]?.update(item: item)
          if self.diagnostics, let pet = self.petsByKey[item.identity] {
            NSLog("lobstah pet: %@ window=%@ speed=%@ label=%@", item.identity,
                  String(pet.panel.windowNumber), String(format: "%.1f", Double(pet.speed)), item.bubbleText)
          }
        }
      }
    }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
