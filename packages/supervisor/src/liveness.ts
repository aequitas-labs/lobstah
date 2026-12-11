import { execFileSync } from 'node:child_process';
import { TERMINAL_VERBS } from '@lobstah/core';
import type { Verb } from '@lobstah/core';

export type Classification = 'terminal' | 'busy' | 'wedged' | 'dead' | 'parked' | 'unclaimed' | 'unknown';

export interface ClassifyInput {
  parked?: boolean;
  hasRunner: boolean;
  alive?: boolean;
  lastVerb?: Verb;
  pausedWaiting?: boolean;
  lastEventAt?: number;
  startedAt?: number;
  now: number;
  wedgeThresholdMs: number;
}

export function classify(input: ClassifyInput): Classification {
  const { hasRunner, alive, lastVerb, lastEventAt, startedAt, now, wedgeThresholdMs } = input;
  if (lastVerb && TERMINAL_VERBS.includes(lastVerb)) return 'terminal';
  if (!hasRunner) return input.parked ? 'parked' : 'unclaimed';
  if (alive === undefined) return 'unknown';
  const runnerExitedBecauseWorkerPaused = lastVerb === 'paused' || input.parked;
  if (!alive) return runnerExitedBecauseWorkerPaused ? 'parked' : 'dead';
  const waitingOnSomethingExternal = input.pausedWaiting;
  if (waitingOnSomethingExternal) return 'busy';
  const lastSignOfActivityAt = lastEventAt ?? startedAt;
  if (lastSignOfActivityAt === undefined || !Number.isFinite(lastSignOfActivityAt)) return 'unknown';
  return now - lastSignOfActivityAt > wedgeThresholdMs ? 'wedged' : 'busy';
}

export function processStartTime(pid: number): string | undefined {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.Ticks`],
        { encoding: 'utf8' },
      ).trim();
      return out || undefined;
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function pidAlive(pid: number, recordedStart?: string): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (!recordedStart) return true;
  const currentStart = processStartTime(pid);
  const pidNotReusedSinceRecorded = currentStart !== undefined && currentStart === recordedStart;
  return pidNotReusedSinceRecorded;
}

export function killGroup(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
    }
    return;
  }
  const wholeProcessGroup = -pid;
  try {
    process.kill(wholeProcessGroup, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
    }
  }
}
