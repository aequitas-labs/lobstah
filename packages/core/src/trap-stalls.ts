import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadConfig, type Config } from './config.js';
import { liveHeavyTickets } from './heavy.js';
import { readMessageMeta, unhandled, unhandledTrapMessages } from './inbox.js';
import { postNotice } from './notices.js';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import { claudeTranscriptFile } from './remote-link.js';
import { hasOpenCatch, listTraps, readBeat, trapRepoLabel, trapSessionLiveness, type TrapRegistration } from './soak.js';
import { readStatusLog } from './status.js';
import { laneOf } from './worktrees.js';

export interface TrapStallTiming {
  machineResumedAt?: number;
  ticksSinceResume: number;
}

const timestamp = (value: string | undefined): number => Date.parse(value ?? '') || 0;

function claudeParkTimedOut(trap: TrapRegistration, parkDiedAt: number): boolean {
  if (trap.harness !== 'claude') return false;
  const file = claudeTranscriptFile(trap.sessionId, [trap.worktree, trap.cwd]);
  if (!file) return false;
  try {
    return fs.readFileSync(file, 'utf8').split('\n').some((line) => {
      if (!line.includes('hook_cancelled')) return false;
      try {
        const record = JSON.parse(line) as { timestamp?: string; attachment?: { type?: string; command?: string; timedOut?: boolean } };
        const cancelled = record.attachment;
        return cancelled?.type === 'hook_cancelled' && cancelled.timedOut === true &&
          cancelled.command === 'lobstah: park and wait for the fleet' && timestamp(record.timestamp) >= parkDiedAt;
      } catch { return false; }
    });
  } catch { return false; }
}

function codexHooksChanged(trapId: string): boolean {
  try {
    const pending = JSON.parse(fs.readFileSync(path.join(lobstahHome(), 'codex-hook-restarts.json'), 'utf8')) as Record<string, string>;
    return typeof pending[trapId] === 'string';
  } catch { return false; }
}

function stallCauses(trap: TrapRegistration, parkDiedAt: number): string[] {
  const causes: string[] = [];
  const lane = trap.claimed ? laneOf(trap.claimed) ?? 'work' : 'work';
  const messageTimes = [
    ...unhandledTrapMessages(trap.trapId).map((message) => timestamp(message.at)),
    ...(trap.claimed ? unhandled(trap.claimed, lane).map((message) => timestamp(readMessageMeta(trap.claimed!, lane, message.file)?.at)) : []),
  ];
  if (messageTimes.some((at) => at > 0 && at <= parkDiedAt)) causes.push('An unread message predates its last park poll.');
  if (claudeParkTimedOut(trap, parkDiedAt)) causes.push('Claude Code timed out its park during sleep.');
  if (codexHooksChanged(trap.trapId)) causes.push('Codex refuses its hooks since the plugin changed.');
  return causes;
}

export function noticeStalledTraps(now = Date.now(), cfg: Config = loadConfig(), timing: TrapStallTiming = { ticksSinceResume: 2 }): void {
  if (cfg.watch.stallSecs <= 0 || timing.ticksSinceResume < 2) return;
  for (const trap of listTraps()) {
    const lastReport = trap.claimed ? readStatusLog(trap.claimed, laneOf(trap.claimed) ?? 'work').at(-1) : undefined;
    if (lastReport?.verb === 'working') continue;
    if (hasOpenCatch(trap) && (!lastReport || !['paused', 'needs-decision', 'blocked', 'done', 'failed'].includes(lastReport.verb))) continue;
    const parkDiedAt = timestamp(trap.parkedAt ?? trap.signedOnAt);
    const lastSignal = Math.max(parkDiedAt, timestamp(lastReport?.at), timestamp(readBeat(trap.trapId)?.at), timing.machineResumedAt ?? 0);
    if (now - lastSignal <= cfg.watch.stallSecs * 1000 || liveHeavyTickets({ trap: trap.trapId }, now).length > 0) continue;
    if (trapSessionLiveness(trap) !== 'alive') continue;
    const episode = `${trap.sessionId}:${trap.signedOnAt}:${trap.parkedAt ?? ''}`;
    const file = path.join(lobstahHome(), 'trap-stalls', `${encodeURIComponent(trap.trapId)}.json`);
    try { if (fs.readFileSync(file, 'utf8') === episode) continue; } catch {}
    const causes = stallCauses(trap, parkDiedAt);
    postNotice({
      kind: 'trap-stalled',
      text: `Trap ${trapRepoLabel(trap)} stalled${trap.claimed ? ` on dispatch ${trap.claimed}` : ' with no dispatch'}: its harness is alive but its park stopped polling. ` +
        `${causes.length ? causes.join(' ') : 'Its Stop hook or park listener likely stopped.'} Check its session before choosing how to restore it.`,
      refId: trap.trapId,
      repo: trap.repo,
      grounds: trap.configured?.grounds,
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = uniqueTempPath(file);
    fs.writeFileSync(tmp, episode);
    atomicRenameSync(tmp, file);
  }
}
