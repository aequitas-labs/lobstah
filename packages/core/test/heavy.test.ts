import { checkWithIdleHost as checkHeavyLine } from '../../../test/heavy-host.js';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_HEAVY, dropHeavyTickets, formatHeavyView, HEAVY_WAITER_GRACE_MS, heavyDaemonPass, heavyDir, heavyGlassView, heavyView, heavyWorkerEnv,
  heavyWorkers, joinHeavyLine, listNotices, loadConfig, ordinal, releaseHeavyTicket, setHeavyGroup, tickHeavyTicket,
  automaticUpgradeRunning, reserveAutomaticUpgrade,
} from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const prior = process.env.LOBSTAH_HOME;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-heavy-'));
  process.env.LOBSTAH_HOME = home;
});
afterEach(() => {
  if (prior === undefined) delete process.env.LOBSTAH_HOME;
  else process.env.LOBSTAH_HOME = prior;
  removeTempDir(home);
});

const setConfig = (toml: string) => fs.writeFileSync(path.join(home, 'config.toml'), toml);
const ticketPath = (seq: number) => path.join(heavyDir(), 'line', `${String(seq).padStart(10, '0')}.json`);
const editTicket = (seq: number, change: Record<string, unknown>) =>
  fs.writeFileSync(ticketPath(seq), JSON.stringify({ ...JSON.parse(fs.readFileSync(ticketPath(seq), 'utf8')), ...change }));
const join = (extra: Partial<Parameters<typeof joinHeavyLine>[0]> = {}) =>
  joinHeavyLine({ pid: process.pid, command: 'git push', repo: 'r', ...extra });

function deadPid(): number {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

describe('heavy limits', () => {
  it('uses a third of the cores as workers', () => {
    expect(heavyWorkers(DEFAULT_HEAVY, 14)).toBe(4);
    expect(heavyWorkers(DEFAULT_HEAVY, 4)).toBe(2);
    expect(heavyWorkers({ ...DEFAULT_HEAVY, workers: 6 }, 4)).toBe(6);
  });

  it('sets the worker limit under every name vitest reads, keeping one already set', () => {
    expect(heavyWorkerEnv(4, {})).toEqual({ VITEST_MAX_WORKERS: '4', VITEST_MAX_FORKS: '4', VITEST_MAX_THREADS: '4' });
    expect(heavyWorkerEnv(4, { VITEST_MAX_FORKS: '1' }).VITEST_MAX_FORKS).toBe('1');
  });

  it('reads [heavy] from the config and refuses nonsense', () => {
    setConfig('[heavy]\nmaxRunning = 3\nholdLimitMins = 10\n');
    expect(loadConfig().heavy).toMatchObject({ maxRunning: 3, workers: 'auto', holdLimitMins: 10 });
    setConfig('[heavy]\nmaxRunning = 0\n');
    expect(() => loadConfig()).toThrow(/maxRunning/);
    setConfig('[heavy]\nholdLimitMins = "soon"\n');
    expect(() => loadConfig()).toThrow(/holdLimitMins/);
  });
});

describe('the line', () => {
  it('defers automatic upgrades while heavy work is running, including over-limit work', () => {
    const ticket = join();
    expect(checkHeavyLine(ticket.seq).kind).toBe('run');
    expect(reserveAutomaticUpgrade()).toBeUndefined();
    editTicket(ticket.seq, { state: 'over' });
    expect(reserveAutomaticUpgrade()).toBeUndefined();
    releaseHeavyTicket(ticket.seq);
    const release = reserveAutomaticUpgrade();
    expect(release).toBeTypeOf('function');
    release!();
  });

  it('holds new heavy work until an automatic upgrade releases its reservation', () => {
    const ticket = join();
    const release = reserveAutomaticUpgrade();
    expect(automaticUpgradeRunning()).toBe(true);
    expect(checkHeavyLine(ticket.seq).kind).toBe('wait');
    expect(reserveAutomaticUpgrade()).toBeUndefined();
    release!();
    expect(automaticUpgradeRunning()).toBe(false);
    expect(checkHeavyLine(ticket.seq).kind).toBe('run');
  });

  it('ignores an upgrade reservation left by another process with a reused pid', () => {
    const ticket = join();
    fs.writeFileSync(path.join(heavyDir(), 'upgrade.json'), JSON.stringify({ pid: process.pid, startedAt: 'old process' }));
    expect(automaticUpgradeRunning()).toBe(false);
    expect(checkHeavyLine(ticket.seq).kind).toBe('run');
  });

  it('starts first in, first out, up to the limit', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    const b = join();
    expect(checkHeavyLine(b.seq)).toMatchObject({ kind: 'wait', position: 2 });
    expect(checkHeavyLine(a.seq)).toEqual({ kind: 'run', slot: 1, slots: 1 });
    expect(checkHeavyLine(b.seq)).toMatchObject({ kind: 'wait', position: 1, running: [expect.objectContaining({ seq: a.seq })] });
    releaseHeavyTicket(a.seq);
    expect(checkHeavyLine(b.seq)).toMatchObject({ kind: 'run' });
  });

  it('reads the limit on every check, and holders already running carry on', () => {
    setConfig('[heavy]\nmaxRunning = 2\n');
    const a = join();
    const b = join();
    const c = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    expect(checkHeavyLine(b.seq).kind).toBe('run');
    expect(checkHeavyLine(c.seq).kind).toBe('wait');
    setConfig('[heavy]\nmaxRunning = 3\n');
    expect(checkHeavyLine(c.seq).kind).toBe('run');
    setConfig('[heavy]\nmaxRunning = 1\n');
    expect(heavyView().running).toHaveLength(3);
  });

  it('keeps the last good limit while the config is mid-edit', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    const b = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    setConfig('[heavy\nmaxRunning = ');
    expect(checkHeavyLine(b.seq).kind).toBe('wait');
  });

  it('clears a holder whose process died, once its group is gone too', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    const b = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    editTicket(a.seq, { pid: deadPid(), startedAt: undefined });
    expect(checkHeavyLine(b.seq).kind).toBe('run');
    expect(fs.existsSync(ticketPath(a.seq))).toBe(false);
  });

  it('clears a ticket whose pid now belongs to a later process', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    const b = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    editTicket(a.seq, { startedAt: 'Mon Jan  1 00:00:00 2001' });
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    try {
      editTicket(a.seq, { pid: other.pid });
      expect(checkHeavyLine(b.seq).kind).toBe('run');
      expect(fs.existsSync(ticketPath(a.seq))).toBe(false);
    } finally {
      other.kill('SIGKILL');
    }
  });

  it.skipIf(process.platform === 'win32')('keeps the slot while a dead wrapper\'s command still runs', async () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    const b = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    const cmd = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', detached: true });
    try {
      setHeavyGroup(a.seq, cmd.pid!);
      editTicket(a.seq, { pid: deadPid(), startedAt: undefined });
      expect(checkHeavyLine(b.seq).kind).toBe('wait');
      await new Promise<void>((resolve) => {
        cmd.once('close', () => resolve());
        process.kill(-cmd.pid!, 'SIGKILL');
      });
      expect(checkHeavyLine(b.seq).kind).toBe('run');
    } finally {
      try {
        process.kill(-cmd.pid!, 'SIGKILL');
      } catch {
      }
    }
  });

  it('skips a dead waiter, keeps its place for a retry from the same session, then forgets it', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const now = Date.now();
    const a = join({ session: 's1' });
    const b = join({ session: 's2' });
    editTicket(a.seq, { pid: deadPid(), startedAt: undefined });
    expect(checkHeavyLine(b.seq, now)).toMatchObject({ kind: 'run' });
    releaseHeavyTicket(b.seq);

    const retry = join({ session: 's1' });
    expect(retry.seq).toBe(a.seq);

    editTicket(a.seq, { pid: deadPid(), startedAt: undefined, deadAt: now - HEAVY_WAITER_GRACE_MS });
    const c = join({ session: 's1' });
    expect(c.seq).toBeGreaterThan(a.seq);
    expect(fs.existsSync(ticketPath(a.seq))).toBe(false);
  });

  it('a retry with no killed waiter goes to the back', () => {
    const a = join({ session: 's1' });
    const b = join({ session: 's1' });
    expect(b.seq).toBeGreaterThan(a.seq);
  });

  it('a waiter alive again is not skipped', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    const b = join();
    editTicket(a.seq, { deadAt: Date.now() });
    expect(checkHeavyLine(b.seq)).toMatchObject({ kind: 'wait', position: 2 });
  });

  it('counts an over-limit command against the safety cap until it ends', () => {
    setConfig('[heavy]\nmaxRunning = 1\nholdLimitMins = 1\n');
    const now = Date.now();
    const a = join();
    const b = join();
    expect(checkHeavyLine(a.seq, now).kind).toBe('run');
    expect(tickHeavyTicket(a.seq, now + 8 * 3600_000)).toBe(false);
    expect(JSON.parse(fs.readFileSync(ticketPath(a.seq), 'utf8')).activeMs).toBe(30_000);
    expect(checkHeavyLine(b.seq, now + 8 * 3600_000).kind).toBe('wait');
    expect(tickHeavyTicket(a.seq, now + 8 * 3600_000 + 30_000)).toBe(true);
    expect(tickHeavyTicket(a.seq, now + 8 * 3600_000 + 40_000)).toBe(false);
    expect(heavyView().over).toEqual([expect.objectContaining({ seq: a.seq })]);
    expect(checkHeavyLine(b.seq, now + 8 * 3600_000 + 40_000).kind).toBe('wait');
    releaseHeavyTicket(a.seq);
    expect(checkHeavyLine(b.seq, now + 8 * 3600_000 + 40_000).kind).toBe('run');
  });

  it('drops a stopped owner\'s waiters and retains running commands in the cap', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join({ trap: 't1' });
    const b = join({ trap: 't1', dispatch: 'd1' });
    const c = join({ trap: 't2' });
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    expect(dropHeavyTickets({ trap: 't1' }, 'trap stowed')).toBe(2);
    expect(checkHeavyLine(b.seq)).toEqual({ kind: 'cancelled', reason: 'trap stowed' });
    expect(fs.existsSync(ticketPath(b.seq))).toBe(false);
    expect(checkHeavyLine(c.seq).kind).toBe('wait');
    releaseHeavyTicket(a.seq);
    expect(checkHeavyLine(c.seq).kind).toBe('run');
    expect(heavyView().over).toEqual([]);
  });

  it('a corrupt ticket blocks no one', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join();
    fs.writeFileSync(path.join(heavyDir(), 'line', '0000000000.json'), '{nope');
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    expect(fs.existsSync(path.join(heavyDir(), 'line', '0000000000.json'))).toBe(false);
  });

  it('reports a ticket that vanished as lost, which is not a cancellation', () => {
    const a = join();
    fs.rmSync(ticketPath(a.seq));
    expect(checkHeavyLine(a.seq)).toEqual({ kind: 'lost' });
  });

  it('keeps each run\'s time for measuring the defaults', () => {
    const a = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    releaseHeavyTicket(a.seq, 3);
    const [line] = fs.readFileSync(path.join(heavyDir(), 'history.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(line!)).toMatchObject({ repo: 'r', command: 'git push', exit: 3 });
  });
});

describe('the daemon pass', () => {
  const notices = () => listNotices(50).map((n) => ({ kind: n.kind, quiet: n.quiet }));

  it('clears the dead with nobody waiting to notice', () => {
    const a = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    editTicket(a.seq, { pid: deadPid(), startedAt: undefined });
    heavyDaemonPass();
    expect(fs.existsSync(ticketPath(a.seq))).toBe(false);
  });

  it('says nothing for joining, starting or finishing', () => {
    const a = join();
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    heavyDaemonPass();
    releaseHeavyTicket(a.seq);
    heavyDaemonPass();
    expect(notices()).toEqual([]);
  });

  it('posts one waking notice per ticket over its limit', () => {
    setConfig('[heavy]\nmaxRunning = 1\nholdLimitMins = 1\n');
    const now = Date.now();
    const a = join({ repo: 'homebase', label: 'fresh-cove' });
    expect(checkHeavyLine(a.seq, now).kind).toBe('run');
    tickHeavyTicket(a.seq, now + 30_000);
    expect(tickHeavyTicket(a.seq, now + 60_000)).toBe(true);
    heavyDaemonPass(now + 60_000);
    heavyDaemonPass(now + 70_000);
    expect(notices()).toEqual([{ kind: 'heavy-over-limit', quiet: undefined }]);
    expect(listNotices(1)[0]!.text).toContain('homebase · fresh-cove: git push passed the 1 minute limit');
  });

  it('a slot lost because its owner stopped is not an overrun', () => {
    const a = join({ trap: 't1' });
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    dropHeavyTickets({ trap: 't1' }, 'its trap was stowed');
    heavyDaemonPass();
    expect(notices()).toEqual([]);
  });

  it('posts one quiet notice for a long line, until the line empties', () => {
    setConfig('[heavy]\nmaxRunning = 1\nlineNoticeMins = 10\n');
    const now = Date.now();
    const a = join();
    const b = join();
    expect(checkHeavyLine(a.seq, now).kind).toBe('run');
    heavyDaemonPass(now + 9 * 60_000);
    expect(notices()).toEqual([]);
    heavyDaemonPass(now + 10 * 60_000);
    heavyDaemonPass(now + 11 * 60_000);
    expect(notices()).toEqual([{ kind: 'heavy-line-long', quiet: true }]);
    releaseHeavyTicket(b.seq);
    heavyDaemonPass(now + 12 * 60_000);
    const c = join();
    heavyDaemonPass(now + 40 * 60_000 + (Date.parse(JSON.parse(fs.readFileSync(ticketPath(c.seq), 'utf8')).joinedAt) - now));
    expect(notices().filter((n) => n.kind === 'heavy-line-long')).toHaveLength(2);
  });
});

describe('the view', () => {
  it('shows who runs and who waits, in order', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join({ repo: 'homebase', label: 'fresh-cove' });
    join({ repo: 'lobstah', label: 'amber-gull', command: 'vitest run' });
    join({ repo: 'homebase', dispatch: '03e2d892-aaaa' });
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    const text = formatHeavyView({ ...heavyView(), cpuBusyPercent: 31 });
    expect(text.split('\n')[0]).toBe('heavy: 1 of 1 running · 2 waiting · CPU 31% busy · memory normal');
    expect(text).toMatch(/running\s+homebase · fresh-cove\s+git push\s+0m/);
    expect(text).toMatch(/waiting\s+lobstah · amber-gull\s+vitest run\s+0m\s+1st/);
    expect(text).toMatch(/waiting\s+homebase · worker 03e2d892\s+git push\s+0m\s+2nd/);
  });

  it('gives the glass counts and each ticket\'s place', () => {
    setConfig('[heavy]\nmaxRunning = 1\n');
    const a = join({ trap: 't1', dispatch: 'd1' });
    join({ trap: 't2' });
    join({ dispatch: 'd3' });
    expect(checkHeavyLine(a.seq).kind).toBe('run');
    expect(heavyGlassView()).toMatchObject({
      slots: 1, running: 1, waiting: 2,
      tickets: [
        { state: 'running', trap: 't1', dispatch: 'd1', command: 'git push' },
        { state: 'waiting', trap: 't2', position: 1 },
        { state: 'waiting', dispatch: 'd3', position: 2 },
      ],
    });
  });

  it('writes ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
  });
});
