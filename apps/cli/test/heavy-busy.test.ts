import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HeavyStep } from '@lobstah/core';
import { removeTempDir } from '../../../test/temp-dir.js';

const SEQ = 7;
const LOCK_WAIT_MS = 15_000;
const line = vi.hoisted(() => ({ steps: [] as HeavyStep[], checks: 0 }));
vi.mock('@lobstah/core', async (importOriginal) => {
  const real = await importOriginal<typeof import('@lobstah/core')>();
  return {
    ...real,
    joinHeavyLine: vi.fn(() => ({ seq: SEQ })),
    checkHeavyLine: vi.fn((): HeavyStep => {
      line.checks++;
      const step = line.steps.shift() ?? { kind: 'busy' };
      if (step.kind === 'busy') vi.setSystemTime(Date.now() + LOCK_WAIT_MS);
      return step;
    }),
    leaveHeavyLineUnslotted: vi.fn(),
    releaseHeavyTicket: vi.fn(),
    setHeavyGroup: vi.fn(),
    tickHeavyTicket: vi.fn(),
    heavyWorkers: vi.fn(() => 0),
  };
});

const core = await import('@lobstah/core');
const { LINE_BUSY_MS, runInLine } = await import('../src/heavy.js');

let home: string;
const priorHome = process.env.LOBSTAH_HOME;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-heavy-busy-'));
  process.env.LOBSTAH_HOME = home;
  line.steps = []; line.checks = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  if (priorHome === undefined) delete process.env.LOBSTAH_HOME;
  else process.env.LOBSTAH_HOME = priorHome;
  removeTempDir(home);
});

const command = [process.execPath, '-e', 'process.exit(3)'];
const env = (): NodeJS.ProcessEnv => {
  const out: NodeJS.ProcessEnv = { ...process.env, LOBSTAH_HOME: home };
  delete out.LOBSTAH_HEAVY_TICKET;
  delete out.CLAUDE_CODE_SESSION_ID;
  return out;
};

it('a line lock that stays busy is given up after a bound, and the command runs without a slot', async () => {
  const outcome = await runInLine(command, env(), home);
  expect(outcome).toEqual({ exit: 3, ranCommand: true, seq: SEQ });
  expect(line.checks).toBe(Math.ceil(LINE_BUSY_MS / LOCK_WAIT_MS) + 1);
  expect(core.leaveHeavyLineUnslotted).toHaveBeenCalledWith(SEQ);
  expect(core.releaseHeavyTicket).toHaveBeenCalledWith(SEQ, 3);
});

it('a line lock that frees up inside the bound gives the waiter its slot', async () => {
  line.steps = [{ kind: 'busy' }, { kind: 'busy' }, { kind: 'run', slot: 1, slots: 1 }];
  const outcome = await runInLine(command, env(), home);
  expect(outcome).toMatchObject({ exit: 3, ranCommand: true, seq: SEQ });
  expect(line.checks).toBe(3);
  expect(core.leaveHeavyLineUnslotted).not.toHaveBeenCalled();
});
