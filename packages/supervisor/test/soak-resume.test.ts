import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claimBait, enqueue, ensureLayout, heartbeatTrap, listNotices, readTrap, signOnTrap } from '@lobstah/core';
import { tick } from '../src/daemon.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const TTL = 60_000;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-resume-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[soak]\nttlSecs = 60\n');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

it.each([false, true])('gives every trap a full resume TTL (heartbeat renewed: %s)', (renewed) => {
  const worktree = path.join(home, 'checkout');
  fs.mkdirSync(worktree);
  const signed = signOnTrap({ worktree, cwd: worktree, harness: 'codex', sessionId: 's', ttlMs: TTL });
  if (!('ok' in signed)) throw new Error('unexpected hold');
  const id = signed.ok.trapId;
  heartbeatTrap(id, { parked: true });
  const start = Date.now();
  tick();
  const resume = start + TTL * 3;
  vi.setSystemTime(resume);
  tick();
  expect(readTrap(id)).toBeDefined();
  expect(listNotices().some((n) => n.kind === 'trap-ghosted')).toBe(false);
  vi.setSystemTime(resume + TTL / 2);
  tick();
  if (renewed) heartbeatTrap(id, { parked: true });
  vi.setSystemTime(resume + TTL);
  tick();
  expect(readTrap(id)).toBeDefined();
  vi.setSystemTime(resume + TTL + 1);
  tick();
  expect(readTrap(id) !== undefined).toBe(renewed);
  expect(listNotices().some((n) => n.kind === 'trap-ghosted')).toBe(!renewed);
});

it.each([undefined, 30, 240])('a tick honors the idle-claim notice grace (%s) despite a fresh park heartbeat', (configured) => {
  if (configured !== undefined) fs.appendFileSync(path.join(home, 'config.toml'), `claimIdleNoticeSecs = ${configured}\n`);
  const worktree = path.join(home, 'checkout');
  fs.mkdirSync(worktree);
  const signed = signOnTrap({ worktree, cwd: worktree, harness: 'codex', repo: 'web', sessionId: 's', ttlMs: TTL });
  if (!('ok' in signed)) throw new Error('unexpected hold');
  enqueue({ id: 'idle-claim', repo: 'web', for: `wt:${signed.ok.trapId}`, brief: 'task' });
  claimBait(signed.ok);
  tick();
  const graceMs = (configured ?? 180) * 1000;
  vi.setSystemTime(Date.now() + graceMs - 1);
  heartbeatTrap(signed.ok.trapId, { parked: true });
  tick();
  expect(listNotices().filter((n) => n.kind === 'trap-claim-idle')).toHaveLength(0);
  vi.setSystemTime(Date.now() + 1);
  heartbeatTrap(signed.ok.trapId, { parked: true });
  tick();
  tick();
  expect(listNotices().filter((n) => n.kind === 'trap-claim-idle')).toHaveLength(1);
  expect(readTrap(signed.ok.trapId)?.claimed).toBe('idle-claim');
});

it('a throwing todo firing hook is logged, and the ghost sweep still runs', () => {
  const worktree = path.join(home, 'checkout');
  fs.mkdirSync(worktree);
  const signed = signOnTrap({ worktree, cwd: worktree, harness: 'codex', repo: 'web', sessionId: 's', ttlMs: TTL });
  if (!('ok' in signed)) throw new Error('unexpected hold');
  const id = signed.ok.trapId;
  heartbeatTrap(id, { parked: true });
  tick();
  const resume = Date.now() + TTL * 3;
  vi.setSystemTime(resume);
  tick();
  vi.setSystemTime(resume + TTL / 2);
  tick();
  vi.setSystemTime(resume + TTL + 1);
  const log: string[] = [];
  tick((message) => log.push(message), {
    todoFiring: () => {
      throw new Error('todo file gone wrong');
    },
  });
  expect(log).toContain('todo firing: todo file gone wrong');
  expect(readTrap(id)).toBeUndefined();
});

it('the todo firing hook runs after the PR watches, so PR records are fresh', () => {
  const order: string[] = [];
  tick(() => {}, { prWatches: () => order.push('pr'), todoFiring: () => order.push('todo') });
  expect(order).toEqual(['pr', 'todo']);
});

it('a throwing Codex server watch is logged, and the tick carries on', () => {
  const log: string[] = [];
  expect(() => tick((message) => log.push(message), { codexServerWatch: () => { throw new Error('socket went away'); } })).not.toThrow();
  expect(log).toContain('codex server watch: socket went away');
});

it('releases a confirmed dead process during daemon resume grace', () => {
  const worktree = path.join(home, 'dead-checkout');
  fs.mkdirSync(worktree);
  const signed = signOnTrap({ worktree, cwd: worktree, harness: 'codex', sessionId: 'dead', harnessProcess: { pid: process.pid, startedAt: 'gone' }, ttlMs: TTL });
  if (!('ok' in signed)) throw new Error('unexpected hold');
  tick();
  vi.setSystemTime(Date.now() + TTL * 3);
  tick();
  expect(readTrap(signed.ok.trapId)).toBeUndefined();
  expect(fs.existsSync(worktree)).toBe(true);
});

it('waits five awake minutes before noticing a live trap with a dead park', () => {
  const claudeHome = path.join(home, 'claude');
  const oldClaudeHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claudeHome;
  try {
    const signed = signOnTrap({ worktree: home, cwd: home, harness: 'claude', sessionId: 'live-thread', ttlMs: TTL });
    if (!('ok' in signed)) throw new Error('held');
    fs.mkdirSync(path.join(claudeHome, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(claudeHome, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'live-thread' }));
    heartbeatTrap(signed.ok.trapId, { parked: true });
    tick();
    const resumed = Date.now() + 86400_000;
    vi.setSystemTime(resumed);
    tick();
    const stalled = () => listNotices(100).filter(notice => notice.kind === 'trap-stalled');
    expect(stalled()).toHaveLength(0);
    for (let elapsed = 50_000; elapsed <= 300_000; elapsed += 50_000) {
      vi.setSystemTime(resumed + elapsed);
      tick();
      expect(stalled()).toHaveLength(0);
    }
    vi.setSystemTime(resumed + 300_001);
    tick();
    expect(stalled()).toHaveLength(1);
    expect(readTrap(signed.ok.trapId)).toBeDefined();
  } finally {
    if (oldClaudeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = oldClaudeHome;
  }
});
