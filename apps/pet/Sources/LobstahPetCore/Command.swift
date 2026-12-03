import Foundation

public enum CommandOutcome: Equatable {
  case exited(status: Int32, stdout: Data)
  case timedOut
  case launchFailed(String)
}

public struct CommandResult {
  public let outcome: CommandOutcome
  public let pid: Int32
}

private final class OutputCollector {
  private let lock = NSLock()
  private var data = Data()
  private var ended = false
  let eof = DispatchSemaphore(value: 0)

  func append(_ chunk: Data) {
    lock.lock()
    defer { lock.unlock() }
    if chunk.isEmpty {
      if !ended { ended = true; eof.signal() }
    } else {
      data.append(chunk)
    }
  }

  var collected: Data {
    lock.lock()
    defer { lock.unlock() }
    return data
  }
}

public func execute(_ launch: String, _ args: [String], timeout: TimeInterval = 10) -> CommandResult {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: launch)
  p.arguments = args
  let out = Pipe()
  p.standardOutput = out
  p.standardError = FileHandle.nullDevice
  p.standardInput = FileHandle.nullDevice
  let exited = DispatchSemaphore(value: 0)
  p.terminationHandler = { _ in exited.signal() }

  let collector = OutputCollector()
  let reader = out.fileHandleForReading
  reader.readabilityHandler = { handle in collector.append(handle.availableData) }
  let stopReading = {
    reader.readabilityHandler = nil
    try? reader.close()
  }

  do { try p.run() } catch {
    stopReading()
    return CommandResult(outcome: .launchFailed(error.localizedDescription), pid: 0)
  }
  let pid = p.processIdentifier
  let deadline = DispatchTime.now() + timeout

  let graceBeforeSigkillSeconds: TimeInterval = 1
  let eofMayTrailExitSeconds: TimeInterval = 1
  if exited.wait(timeout: deadline) == .timedOut {
    p.terminate()
    if exited.wait(timeout: .now() + graceBeforeSigkillSeconds) == .timedOut {
      kill(pid, SIGKILL)
      _ = exited.wait(timeout: .now() + 1)
    }
    stopReading()
    return CommandResult(outcome: .timedOut, pid: pid)
  }
  let eofDeadline = max(deadline, DispatchTime.now() + eofMayTrailExitSeconds)
  if collector.eof.wait(timeout: eofDeadline) == .timedOut {
    stopReading()
    return CommandResult(outcome: .timedOut, pid: pid)
  }
  stopReading()
  let status = p.terminationReason == .uncaughtSignal ? 128 + p.terminationStatus : p.terminationStatus
  return CommandResult(outcome: .exited(status: status, stdout: collector.collected), pid: pid)
}

public func runCommand(_ launch: String, _ args: [String], timeout: TimeInterval = 10) -> String? {
  guard case let .exited(status, data) = execute(launch, args, timeout: timeout).outcome, status == 0 else { return nil }
  return String(data: data, encoding: .utf8)
}
