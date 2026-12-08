import { checkWithIdleHost as checkHeavyLine } from '../../../test/heavy-host.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirLock } from '../src/dir-lock.js';
import {
  heavyDir, heavyView, joinHeavyLine, leaveHeavyLineUnslotted, recentHeavyRuns, releaseHeavyTicket, tryDirLock,
} from '../src/index.js';
import type { HeavyTicket } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

vi.mock('../src/dir-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/dir-lock.js')>();
  return {
    ...real,
    withDirLock: <T>(lock: string, action: () => T, opts: Parameters<typeof real.withDirLock>[2]): T =>
      real.withDirLock(lock, action, { ...opts, waitMs: 50 }),
  };
});

let home: string;
const prior = process.env.LOBSTAH_HOME;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-heavy-fallback-'));
  process.env.LOBSTAH_HOME = home;
  fs.writeFileSync(path.join(home, 'config.toml'), '[heavy]\nmaxRunning = 1\n');
});
afterEach(() => {
  if (prior === undefined) delete process.env.LOBSTAH_HOME;
  else process.env.LOBSTAH_HOME = prior;
  removeTempDir(home);
});

const join = (command: string): HeavyTicket => joinHeavyLine({ pid: process.pid, command, repo: 'r' });
const readTicket = (seq: number): HeavyTicket | undefined => {
  try {
    return JSON.parse(fs.readFileSync(path.join(heavyDir(), 'line', `${String(seq).padStart(10, '0')}.json`), 'utf8')) as HeavyTicket;
  } catch {
    return undefined;
  }
};
const holdLineLock = (): DirLock => {
  const held = tryDirLock(path.join(heavyDir(), 'lock'), { staleMs: 30_000 });
  if (!held) throw new Error('could not hold the heavy line lock');
  return held;
};

describe('a busy heavy line', () => {
  it('asks the waiter to check again, and keeps its place', () => {
    const waiter = join('pnpm test');
    const held = holdLineLock();
    expect(checkHeavyLine(waiter.seq)).toEqual({ kind: 'busy' });
    expect(readTicket(waiter.seq)).toMatchObject({ state: 'waiting' });
    held.release();
    expect(checkHeavyLine(waiter.seq)).toEqual({ kind: 'run', slot: 1, slots: 1 });
  });
});

describe('a run that falls back to no slot', () => {
  it('keeps a known unqueued command in the safety cap until it finishes', () => {
    const unslotted = join('pnpm test');
    const next = join('pnpm build');
    leaveHeavyLineUnslotted(unslotted.seq);
    expect(checkHeavyLine(next.seq).kind).toBe('wait');
    expect(heavyView().over).toEqual([expect.objectContaining({ seq: unslotted.seq, reason: 'ran without a slot' })]);
    releaseHeavyTicket(unslotted.seq);
    expect(checkHeavyLine(next.seq)).toEqual({ kind: 'run', slot: 1, slots: 1 });
  });

  it('is recorded in history like a slotted run when it ends', () => {
    const unslotted = join('pnpm test');
    leaveHeavyLineUnslotted(unslotted.seq);
    releaseHeavyTicket(unslotted.seq, 1);
    expect(readTicket(unslotted.seq)).toBeUndefined();
    expect(recentHeavyRuns()).toEqual([expect.objectContaining({ seq: unslotted.seq, command: 'pnpm test', exit: 1 })]);
  });

  it('leaves the line even when the line lock stays busy', () => {
    const unslotted = join('pnpm test');
    const next = join('pnpm build');
    const held = holdLineLock();
    leaveHeavyLineUnslotted(unslotted.seq);
    held.release();
    expect(readTicket(unslotted.seq)).toBeUndefined();
    expect(checkHeavyLine(next.seq)).toEqual({ kind: 'run', slot: 1, slots: 1 });
  });
});
