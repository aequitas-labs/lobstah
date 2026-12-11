import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, beatTrap, claimBait, enqueue, ensureLayout, heartbeatTrap, joinHeavyLine, listNotices, loadConfig, noticeStalledTraps, readTrap, sendMessage, sendTrapMessage, signOnTrap, sweepGhostTraps, unseenNotices, type TrapRegistration } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import * as soak from '../src/soak.js';
import * as harness from '../src/harness-process.js';

let home: string;
let trap: TrapRegistration;
let start: number;
const alerts = () => listNotices(100).filter(notice => notice.kind === 'trap-stalled');
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-stalls-'));
  process.env.LOBSTAH_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, 'claude');
  ensureLayout();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  start = Date.now();
  const signed = signOnTrap({ worktree: home, cwd: home, repo: 'web', harness: 'codex', sessionId: 'thread', ttlMs: 1800_000 });
  if (!('ok' in signed)) throw new Error('held');
  trap = signed.ok;
  vi.spyOn(soak, 'trapSessionLiveness').mockReturnValue('alive');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete process.env.LOBSTAH_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  removeTempDir(home);
});
function report(verb: 'working' | 'paused' | 'needs-decision' | 'blocked' | 'done' | 'failed'): void {
  enqueue({ id: 'dispatch', repo: 'web', for: `wt:${trap.trapId}`, brief: 'work' });
  claimBait(trap);
  appendStatus('dispatch', 'work', verb, 'last report', undefined, undefined, true);
  trap = readTrap(trap.trapId)!;
}
function check(after = 300_001): void { noticeStalledTraps(start + after); }

it('alerts only after five minutes, once per episode across calls, and rearms on the next park', () => {
  check(300_000);
  expect(alerts()).toHaveLength(0);
  check();
  check(600_000);
  expect(alerts()).toHaveLength(1);
  expect(alerts()[0].text).toContain('with no dispatch');
  expect(alerts()[0].refId).toBe(trap.trapId);
  expect(unseenNotices(false).some(notice => notice.kind === 'trap-stalled')).toBe(true);
  vi.setSystemTime(start + 600_000);
  heartbeatTrap(trap.trapId, { parked: true });
  check(600_001);
  expect(alerts()).toHaveLength(1);
  check(900_001);
  expect(alerts()).toHaveLength(2);
});
it.each(['paused', 'needs-decision', 'blocked', 'done', 'failed'] as const)('alerts for a live %s catch and names its dispatch', verb => {
  report(verb);
  check();
  expect(alerts()).toHaveLength(1);
  expect(alerts()[0].text).toContain('dispatch dispatch');
});
it('never alerts while working, even when its catch has ended', () => {
  report('working');
  check();
  expect(alerts()).toHaveLength(0);
});
it.each(['dead', 'unknown'] as const)('does not alert for a %s harness', liveness => {
  vi.mocked(soak.trapSessionLiveness).mockReturnValue(liveness);
  check();
  expect(alerts()).toHaveLength(0);
});
it.each(['park', 'report', 'beat'] as const)('a fresh %s prevents a false stall on review', signal => {
  report('paused');
  vi.setSystemTime(start + 290_000);
  if (signal === 'park') heartbeatTrap(trap.trapId, { parked: true });
  if (signal === 'report') appendStatus('dispatch', 'work', 'paused', 'review', undefined, undefined, true);
  if (signal === 'beat') beatTrap({ cwd: home, sessionId: trap.sessionId, now: Date.now() });
  check();
  expect(alerts()).toHaveLength(0);
});
it('waits for awake time and at least two ticks after resume', () => {
  const resumed = start + 86400_000;
  noticeStalledTraps(resumed, loadConfig(), { machineResumedAt: resumed, ticksSinceResume: 0 });
  noticeStalledTraps(resumed + 300_001, loadConfig(), { machineResumedAt: resumed, ticksSinceResume: 1 });
  expect(alerts()).toHaveLength(0);
  noticeStalledTraps(resumed + 300_001, loadConfig(), { machineResumedAt: resumed, ticksSinceResume: 2 });
  expect(alerts()).toHaveLength(1);
});
it('honors the configured threshold and disable value', () => {
  const cfg = loadConfig();
  cfg.watch.stallSecs = 600;
  noticeStalledTraps(start + 300_001, cfg);
  expect(alerts()).toHaveLength(0);
  cfg.watch.stallSecs = 0;
  noticeStalledTraps(start + 900_001, cfg);
  expect(alerts()).toHaveLength(0);
});
it('does not alert while its trap holds a live heavy ticket', () => {
  joinHeavyLine({ command: 'test', pid: process.pid, trap: trap.trapId });
  check();
  expect(alerts()).toHaveLength(0);
});
it.each(['dispatch', 'trap'] as const)('escalates unread %s messages older than the last park poll', target => {
  report('paused');
  if (target === 'dispatch') sendMessage('dispatch', 'work', 'answer', 'helm');
  else sendTrapMessage(trap.trapId, 'helm', 'answer');
  vi.setSystemTime(start + 1000);
  heartbeatTrap(trap.trapId, { parked: true });
  check(301_001);
  expect(alerts()[0].text).toContain('unread message predates');
});
it('names Codex plugin changes as the cause', () => {
  fs.writeFileSync(path.join(home, 'codex-hook-restarts.json'), JSON.stringify({ [trap.trapId]: new Date(start).toISOString() }));
  check();
  expect(alerts()[0].text).toContain('Codex refuses its hooks since the plugin changed');
});
it('names a timed out Claude park after its last poll', () => {
  signOnTrap({ ...trap, harness: 'claude', ttlMs: 1800_000 });
  const directory = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', home.replace(/[^A-Za-z0-9-]/g, '-'));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${trap.sessionId}.jsonl`), JSON.stringify({ attachment: { type: 'hook_cancelled', command: 'lobstah: park and wait for the fleet', timedOut: true }, timestamp: new Date(start + 1).toISOString() }));
  check();
  expect(alerts()[0].text).toContain('Claude Code timed out its park during sleep');
});
it('does not name a timeout from before a subsequent park', () => {
  signOnTrap({ ...trap, harness: 'claude', ttlMs: 1800_000 });
  const directory = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', home.replace(/[^A-Za-z0-9-]/g, '-'));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${trap.sessionId}.jsonl`), JSON.stringify({ attachment: { type: 'hook_cancelled', command: 'lobstah: park and wait for the fleet', timedOut: true }, timestamp: new Date(start - 1).toISOString() }));
  check();
  expect(alerts()[0].text).not.toContain('timed out');
});
it('flags a live trap that never parked as defective before skipping its living harness', () => {
  signOnTrap({ ...trap, harnessProcess: { pid: process.pid, startedAt: 'test' }, ttlMs: 1800_000 });
  vi.spyOn(harness, 'harnessProcessAlive').mockReturnValue(true);
  expect(sweepGhostTraps(60_000, start + 60_001)).toMatchObject([{ defective: true }]);
  expect(readTrap(trap.trapId)).toBeDefined();
});
