import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, claimNext, enqueue, ensureLayout, laneDirs, loadConfig, readStatusLog, storedDescriptor } from '@lobstah/core';
import { reconcileOne, tick } from '../src/daemon.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-daemon-review-fleet-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[limits]\nminFreeGB = 0\n[repos.r]\npath = "/missing"\ntrunk = "main"\n');
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

describe('daemon recovery for reviews', () => {
  it('audit 21 starts an expired trap-first review with no pick process', () => {
    enqueue({ id: 'review', repo: 'r', brief: 'review', trapAny: true, systemRepair: { trapWaitUntil: new Date(0).toISOString() } }, 'chore');
    const spawned: string[] = [];
    tick(() => {}, { spawnRunner: st => { spawned.push(st.id); } });
    expect(spawned).toContain('review');
    expect(storedDescriptor('review', 'chore')?.trapAny).toBeUndefined();
    expect(storedDescriptor('review', 'chore')?.systemRepair?.trapWaitUntil).toBeUndefined();
  });

  it.each(['2099-12-10T00:00:00Z', 'invalid'])('audit 21 preserves an unexpired or invalid trap wait: %s', deadline => {
    enqueue({ id: 'review', repo: 'r', brief: 'review', trapAny: true, systemRepair: { trapWaitUntil: deadline } }, 'chore');
    const spawned: string[] = [];
    tick(() => {}, { spawnRunner: st => { spawned.push(st.id); } });
    expect(spawned).toEqual([]);
    expect(storedDescriptor('review', 'chore')?.trapAny).toBe(true);
  });

  it('audit 22 ends expired preparation while preserving the checkout', () => {
    enqueue({ id: 'review', repo: 'r', brief: 'review' }, 'chore');
    claimNext('chore');
    const dir = path.join(laneDirs('chore').active, 'review');
    const runner = { pid: 2 ** 30, startedAt: new Date(0).toISOString(), attempts: 1, preparationDeadline: new Date(1).toISOString() };
    fs.writeFileSync(path.join(dir, 'runner.json'), JSON.stringify(runner));
    const checkout = path.join(home, 'worktrees', 'review');
    fs.mkdirSync(checkout);
    fs.writeFileSync(path.join(checkout, 'keep'), 'work');
    reconcileOne({ id: 'review', lane: 'chore', dir, runner }, loadConfig(), () => {}, () => { throw new Error('must not respawn'); });
    expect(readStatusLog('review', 'chore').at(-1)).toMatchObject({ verb: 'failed', note: expect.stringContaining('preparation deadline expired') });
    expect(fs.readFileSync(path.join(checkout, 'keep'), 'utf8')).toBe('work');
  });

  it('audit 24 preserves a parked review when runner metadata is missing after restart', () => {
    enqueue({ id: 'review', repo: 'r', brief: 'review' }, 'chore');
    claimNext('chore');
    appendStatus('review', 'chore', 'paused', 'waiting on a decision');
    const dir = path.join(laneDirs('chore').active, 'review');
    reconcileOne({ id: 'review', lane: 'chore', dir }, loadConfig(), () => {}, () => { throw new Error('must not respawn'); });
    expect(readStatusLog('review', 'chore').at(-1)?.verb).toBe('paused');
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('audit 24 preserves an unknown runner state after restart', () => {
    enqueue({ id: 'review', repo: 'r', brief: 'review' }, 'chore');
    claimNext('chore');
    const dir = path.join(laneDirs('chore').active, 'review');
    const runner = { pid: process.pid, startedAt: 'unknown', attempts: 1 };
    const messages: string[] = [];
    reconcileOne({ id: 'review', lane: 'chore', dir, runner }, loadConfig(), message => messages.push(message), () => { throw new Error('must not respawn'); });
    expect(messages).toContain('review: state unknown — leaving untouched');
    expect(fs.existsSync(dir)).toBe(true);
  });
});
