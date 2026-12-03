import Foundation

public func petLog(_ message: String) {
  let stamp = ISO8601DateFormatter().string(from: Date())
  FileHandle.standardOutput.write(Data("\(stamp) lobstah pet: \(message)\n".utf8))
}

public struct PetState: Codable, Equatable {
  public let pid: Int32
  public let at: String
  public let ok: Bool
  public let command: String?
  public let reason: String?
  public let consecutiveFailures: Int
  public let items: Int?
  public let lastOkAt: String?
}

public func petStateFile(home: URL = lobstahHome()) -> URL {
  home.appendingPathComponent("pet").appendingPathComponent("state.json")
}

public final class ReadMonitor {
  public let threshold: Int
  public private(set) var consecutiveFailures = 0
  private var lastOkAt: Date?
  private var lastCommand: String?
  private let log: (String) -> Void
  private let stateFile: URL?
  private var writeFailed = false

  public init(threshold: Int = 3, stateFile: URL? = petStateFile(), log: @escaping (String) -> Void = petLog) {
    self.threshold = threshold
    self.stateFile = stateFile
    self.log = log
  }

  public func record(_ read: AttentionRead, now: Date = Date()) {
    if let items = read.items {
      if consecutiveFailures >= threshold {
        log("attention read works again after \(consecutiveFailures) failures")
      }
      if read.command != lastCommand, let command = read.command {
        log("reading attention with `lobstah \(command)`")
        lastCommand = command
      }
      consecutiveFailures = 0
      lastOkAt = now
      write(PetState(pid: getpid(), at: iso(now), ok: true, command: read.command, reason: nil,
                     consecutiveFailures: 0, items: items.count, lastOkAt: iso(now)))
    } else {
      consecutiveFailures += 1
      let reason = read.failure ?? "unknown"
      if consecutiveFailures == threshold {
        log("attention read failed \(consecutiveFailures) times in a row: \(reason)")
      }
      write(PetState(pid: getpid(), at: iso(now), ok: false, command: nil, reason: reason,
                     consecutiveFailures: consecutiveFailures, items: nil, lastOkAt: lastOkAt.map(iso)))
    }
  }

  private func iso(_ date: Date) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: date)
  }

  private func write(_ state: PetState) {
    guard let stateFile else { return }
    do {
      try FileManager.default.createDirectory(at: stateFile.deletingLastPathComponent(), withIntermediateDirectories: true)
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
      try encoder.encode(state).write(to: stateFile, options: .atomic)
      writeFailed = false
    } catch {
      if !writeFailed { log("cannot write \(stateFile.path): \(error.localizedDescription)") }
      writeFailed = true
    }
  }
}
