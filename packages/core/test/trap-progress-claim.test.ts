import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  activeIds, appendStatus, beatTrap, claimNext, dispatchProgress, enqueue, ensureLayout, heartbeatTrap,
  laneDirs, listNotices, loadConfig, localBackend, noticeDispatchProgress, noticeStands, pendingIds,
  readSessionClaim, readStatusLog, readTrap, recoverTrapClaim, requestCancel, signOnTrap, unreportedTrapBait,
} from '../src/index.js';
import type { Lane, TrapRegistration } from '../src/index.js';
import { tryDirLock } from '../src/dir-lock.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-progress-claim-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
  fs.writeFileSync(path.join(home, 'config.toml'), '[repos.r]\npath = "/unused"\n');
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function trap(sessionId = 'worker'): TrapRegistration {
  const worktree = path.join(home, sessionId);
  fs.mkdirSync(worktree);
  const signed = signOnTrap({ sessionId, harness: 'codex', repo: 'r', worktree, cwd: worktree, ttlMs: 1800_000 });
  if ('held' in signed) throw new Error('unexpected hold');
  return signed.ok;
}

function addressed(reg: TrapRegistration, lane: Lane = 'work'): void {
  enqueue({ id: 'brief', repo: 'r', brief: 'work', for: `wt:${reg.trapId}`, harness: 'codex' }, lane);
}

const advance = (secs: number): void => vi.setSystemTime(Date.now() + secs * 1000);

it.each(['work', 'chore'] as const)('recovers a missed %s claim from a working report, preserving the report', async (lane) => {
  const reg = trap();
  addressed(reg, lane);
  advance(180);
  noticeDispatchProgress();
  const notice = listNotices().find((entry) => entry.kind === 'dispatch-progress')!;
  expect(noticeStands(notice)).toBe(true);
  await localBackend(reg).report('brief', { verb: 'working', note: 'implementing the brief' });
  expect(pendingIds(lane)).toEqual([]);
  expect(activeIds(lane)).toEqual(['brief']);
  expect(readSessionClaim('brief', lane)).toMatchObject({ by: `wt:${reg.trapId}`, sessionId: reg.sessionId });
  expect(readTrap(reg.trapId)?.claimed).toBe('brief');
  expect(unreportedTrapBait(readTrap(reg.trapId)!)).toBeUndefined();
  expect(readStatusLog('brief', lane)).toEqual([expect.objectContaining({ verb: 'working', note: 'implementing the brief',
    reportedBy: { trapId: reg.trapId, sessionId: reg.sessionId } })]);
  expect(noticeStands(notice)).toBe(false);
  expect(dispatchProgress()).toEqual([]);
  const claim = readSessionClaim('brief', lane);
  advance(1);
  await localBackend(reg).report('brief', { verb: 'paused', note: 'waiting on deploy', waitingOn: 'deploy' });
  expect(readSessionClaim('brief', lane)).toEqual(claim);
});

it('recovers when the first progress report is paused', async () => {
  const reg = trap();
  addressed(reg);
  await localBackend(reg).report('brief', { verb: 'paused', note: 'waiting on deploy', waitingOn: 'deploy' });
  expect(activeIds('work')).toEqual(['brief']);
  expect(readStatusLog('brief', 'work').at(-1)?.verb).toBe('paused');
});

it('uses the report timestamp for the recovered claim so the brief is not delivered again', () => {
  const reg = trap();
  addressed(reg);
  const at = new Date().toISOString();
  advance(1);
  appendStatus('brief', 'work', 'working', 'implementing', at, undefined, true, false, reg);
  expect(readSessionClaim('brief', 'work')?.at).toBe(at);
  expect(unreportedTrapBait(readTrap(reg.trapId)!)).toBeUndefined();
});

it('keeps recent progress quiet while the claim lock is busy, then retries on the next report', async () => {
  const reg = trap();
  addressed(reg);
  advance(180);
  noticeDispatchProgress();
  const notice = listNotices().find((entry) => entry.kind === 'dispatch-progress')!;
  const lock = tryDirLock(path.join(home, 'soaking', `.${reg.trapId}.lifecycle-lock`), { staleMs: 30_000 })!;
  try {
    await localBackend(reg).report('brief', { verb: 'working', note: 'already implementing' });
    expect(pendingIds('work')).toEqual(['brief']);
    expect(dispatchProgress()).toEqual([]);
    expect(noticeStands(notice)).toBe(false);
    advance(loadConfig().helm.queuedNoticeSecs);
    expect(dispatchProgress()[0]?.state).toBe('queued-too-long');
  } finally { lock.release(); }
  await localBackend(reg).report('brief', { verb: 'working', note: 'still implementing' });
  expect(activeIds('work')).toEqual(['brief']);
});

it('recovers a dispatch-associated heartbeat and retries it on a tool beat', () => {
  const reg = trap();
  addressed(reg);
  fs.appendFileSync(path.join(home, 'config.toml'), 'cacheDirs = ["node_modules"]\n');
  fs.mkdirSync(path.join(home, 'cache-locks'));
  const lock = tryDirLock(path.join(home, 'cache-locks', `trap-${reg.trapId}`), { staleMs: 5000 })!;
  try {
    heartbeatTrap(reg.trapId, { claimed: 'brief' });
    expect(pendingIds('work')).toEqual(['brief']);
    advance(181);
    heartbeatTrap(reg.trapId, { claimed: 'brief' });
    expect(dispatchProgress()).toEqual([]);
  } finally { lock.release(); }
  beatTrap({ cwd: reg.worktree, sessionId: reg.sessionId });
  expect(activeIds('work')).toEqual(['brief']);
  expect(readSessionClaim('brief', 'work')?.sessionId).toBe(reg.sessionId);
});

it('still notices a trap that heartbeats without reporting or accepting its dispatch', () => {
  const reg = trap();
  addressed(reg);
  advance(181);
  heartbeatTrap(reg.trapId);
  beatTrap({ cwd: reg.worktree, sessionId: reg.sessionId });
  noticeDispatchProgress();
  expect(dispatchProgress()).toEqual([expect.objectContaining({ id: 'brief', state: 'queued-too-long' })]);
  expect(listNotices().filter((entry) => entry.kind === 'dispatch-progress')).toHaveLength(1);
});

it('does not accept another trap or a stale session as progress from the addressee', async () => {
  const reg = trap();
  const other = trap('other-worker');
  addressed(reg);
  advance(181);
  await localBackend(other).report('brief', { verb: 'working', note: 'wrong trap' });
  appendStatus('brief', 'work', 'working', 'old session', undefined, undefined, true, false,
    { trapId: reg.trapId, sessionId: 'old-session' });
  expect(pendingIds('work')).toEqual(['brief']);
  expect(dispatchProgress()[0]?.state).toBe('queued-too-long');
});

it('does not claim unaddressed work, cancelled work, or overwrite a foreign active claim', () => {
  const reg = trap();
  enqueue({ id: 'general', repo: 'r', brief: 'work' });
  expect(recoverTrapClaim(reg, 'general', 'work')).toBe(false);
  addressed(reg);
  claimNext('work', (d) => d.id !== 'brief');
  requestCancel('brief', 'work');
  expect(recoverTrapClaim(reg, 'brief', 'work')).toBe(false);
  enqueue({ id: 'foreign', repo: 'r', brief: 'work', for: `wt:${reg.trapId}` });
  claimNext('work', (d) => d.id !== 'foreign');
  const claimFile = path.join(laneDirs('work').active, 'foreign', 'claim.json');
  const foreign = { by: `wt:${reg.trapId}`, sessionId: 'other-session' };
  fs.writeFileSync(claimFile, JSON.stringify(foreign));
  expect(recoverTrapClaim(reg, 'foreign', 'work')).toBe(false);
  expect(readSessionClaim('foreign', 'work')).toEqual(foreign);
});

it('does not replace a trap catch that is already open', () => {
  const reg = trap();
  addressed(reg);
  expect(recoverTrapClaim(reg, 'brief', 'work')).toBe(true);
  enqueue({ id: 'next', repo: 'r', brief: 'next', for: `wt:${reg.trapId}` });
  expect(recoverTrapClaim(reg, 'next', 'work')).toBe(false);
  expect(pendingIds('work')).toEqual(['next']);
  expect(readTrap(reg.trapId)?.claimed).toBe('brief');
});
