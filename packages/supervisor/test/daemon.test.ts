import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendEvent,
  appendStatus,
  claimNext,
  enqueue,
  ensureLayout,
  eventsPath,
  laneDirs,
  readStatusLog,
  requestCancel,
  signOnTrap,
  heartbeatTrap,
  touchEvents,
} from '@lobstah/core';
import { reconcileOne, tick } from '../src/daemon.js';
import type { ActiveState } from '../src/daemon.js';
import { DEFAULT_LIMITS, DEFAULT_SOAK } from '@lobstah/core';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-test-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const cfg = { repos: {}, harness: {}, limits: DEFAULT_LIMITS, soak: DEFAULT_SOAK };

const DEAD_PID = 2 ** 30;

function claimed(id: string): ActiveState {
  enqueue({ id, repo: 'r', brief: 'do the thing' });
  claimNext('work');
  return { id, lane: 'work', dir: path.join(laneDirs('work').active, id) };
}

describe('reconcileOne — cancellation never enters the restart ladder', () => {
  it('cancel with a dead runner finalizes as failed instead of respawning', () => {
    const st = claimed('c1');
    appendStatus('c1', 'work', 'working', 'attempt 1');
    fs.writeFileSync(
      path.join(st.dir, 'runner.json'),
      JSON.stringify({ pid: DEAD_PID, startedAt: new Date().toISOString(), attempts: 1 }),
    );
    st.runner = { pid: DEAD_PID, startedAt: new Date().toISOString(), attempts: 1 };
    requestCancel('c1', 'work');

    reconcileOne(st, cfg, () => {});

    expect(fs.existsSync(st.dir)).toBe(false);
    expect(fs.existsSync(path.join(laneDirs('work').done, 'c1'))).toBe(true);
    const last = readStatusLog('c1', 'work').at(-1);
    expect(last?.verb).toBe('failed');
    expect(last?.note).toMatch(/cancelled/);
  });

  it('cancel before any runner spawned finalizes without spawning', () => {
    const st = claimed('c2');
    requestCancel('c2', 'work');

    reconcileOne(st, cfg, () => {});

    expect(fs.existsSync(st.dir)).toBe(false);
    expect(fs.existsSync(path.join(laneDirs('work').done, 'c2'))).toBe(true);
    expect(readStatusLog('c2', 'work').at(-1)?.verb).toBe('failed');
  });

  it('cancel on an already-terminal dispatch finalizes without rewriting the verb', () => {
    const st = claimed('c3');
    appendStatus('c3', 'work', 'done', 'finished before the cancel landed');
    requestCancel('c3', 'work');

    reconcileOne(st, cfg, () => {});

    expect(fs.existsSync(path.join(laneDirs('work').done, 'c3'))).toBe(true);
    expect(readStatusLog('c3', 'work').at(-1)?.verb).toBe('done');
  });
});

describe('reconcileOne — session-claimed catches are not the daemon\'s children', () => {
  function sessionClaimed(id: string): ActiveState {
    const st = claimed(id);
    fs.writeFileSync(
      path.join(st.dir, 'claim.json'),
      JSON.stringify({ by: 'wt:trap-1', sessionId: 'trap-session', harness: 'codex', worktree: '/wt', at: new Date().toISOString() }),
    );
    return st;
  }

  it('never spawns a runner for a trap-claimed dispatch', () => {
    const st = sessionClaimed('sc1');
    reconcileOne(st, cfg, () => {});
    expect(fs.existsSync(path.join(st.dir, 'runner.json'))).toBe(false);
    expect(fs.existsSync(st.dir)).toBe(true);
  });

  it('finalizes a session-claimed dispatch once its verb is terminal', () => {
    const st = sessionClaimed('sc2');
    appendStatus('sc2', 'work', 'done', 'the session finished it');
    reconcileOne(st, cfg, () => {});
    expect(fs.existsSync(path.join(laneDirs('work').done, 'sc2'))).toBe(true);
  });

  it('leaves a cancelled dispatch with a signed-on claimant for the park notice', () => {
    const st = sessionClaimed('sc3');
    const trap = signOnTrap({ trapId: 'trap-1', sessionId: 'trap-session', harness: 'codex', repo: 'r', worktree: home, cwd: home, ttlMs: 60000 });
    if (!('ok' in trap)) throw new Error('trap not available');
    heartbeatTrap(trap.ok.trapId, { claimed: st.id });
    appendStatus('sc3', 'work', 'working', 'mid-flight');
    requestCancel('sc3', 'work');
    reconcileOne(st, cfg, () => {});
    expect(fs.existsSync(st.dir)).toBe(true);
    expect(readStatusLog('sc3', 'work').at(-1)?.verb).toBe('working');
  });

  it('ignores an active snapshot already finalized by cancellation after its claimant disappeared', () => {
    const st = sessionClaimed('orphaned-question');
    appendStatus(st.id, 'work', 'needs-decision', 'Which option?');
    expect(requestCancel(st.id, 'work')).toBe(true);
    const spawned: string[] = [];
    expect(() => reconcileOne(st, cfg, () => {}, (next) => { spawned.push(next.id); })).not.toThrow();
    expect(spawned).toEqual([]);
    expect(fs.existsSync(st.dir)).toBe(false);
    expect(fs.existsSync(path.join(laneDirs('work').done, st.id))).toBe(true);
    expect(readStatusLog(st.id, 'work').at(-1)?.verb).toBe('failed');
  });
});

describe('reconcileOne — a budget stop cannot restart', () => {
  it('finalizes saved work even when the dead runner has restart attempts available', () => {
    const st = claimed('budget-stop');
    appendStatus('budget-stop', 'work', 'failed', 'budget: out of time; work saved; send continue to resume');
    st.runner = { pid: DEAD_PID, startedAt: new Date().toISOString(), attempts: 1 };
    const logs: string[] = [];
    reconcileOne(st, cfg, (m) => logs.push(m));
    expect(fs.existsSync(path.join(laneDirs('work').done, 'budget-stop'))).toBe(true);
    expect(logs.some((line) => /respawn|restart/i.test(line))).toBe(false);
    expect(readStatusLog('budget-stop', 'work').at(-1)?.note).toMatch(/^budget:/);
  });
});

describe('reconcileOne — a headless runner waiting on a question is not a wedge', () => {
  it('a live runner parked on needs-decision whose wait heartbeats the stream is left alone', () => {
    const st = claimed('wq');
    appendStatus('wq', 'work', 'working');
    appendStatus('wq', 'work', 'needs-decision', 'proceed?');
    appendEvent('wq', 'work', { at: new Date().toISOString(), type: 'turn-end', data: {} });
    const stale = new Date(Date.now() - 3_600_000);
    fs.utimesSync(eventsPath('wq', 'work'), stale, stale);
    touchEvents('wq', 'work');
    st.runner = { pid: process.pid, startedAt: stale.toISOString(), attempts: 1 };
    const logs: string[] = [];

    reconcileOne(st, cfg, (m) => logs.push(m));

    expect(logs).toEqual([]);
    expect(fs.existsSync(st.dir)).toBe(true);
    expect(readStatusLog('wq', 'work').at(-1)?.verb).toBe('needs-decision');
  });
});

describe('reconcileOne — a runner paused on something external is not a wedge', () => {
  it('a live runner paused --waiting-on review with a stale stream is left alone', () => {
    const st = claimed('wp');
    appendStatus('wp', 'work', 'working');
    appendStatus('wp', 'work', 'paused', 'in review', undefined, { waitingOn: 'review', link: 'https://github.com/o/r/pull/1' });
    appendEvent('wp', 'work', { at: new Date().toISOString(), type: 'turn-end', data: {} });
    const stale = new Date(Date.now() - 3_600_000);
    fs.utimesSync(eventsPath('wp', 'work'), stale, stale);
    st.runner = { pid: process.pid, startedAt: stale.toISOString(), attempts: 1 };
    const logs: string[] = [];

    reconcileOne(st, cfg, (m) => logs.push(m));

    expect(logs).toEqual([]);
    expect(readStatusLog('wp', 'work').at(-1)?.verb).toBe('paused');
  });
});

describe('tick — a failed PR poll', () => {
  it('is logged, and the rest of the tick still runs', () => {
    const st = claimed('t1');
    fs.writeFileSync(
      path.join(st.dir, 'runner.json'),
      JSON.stringify({ pid: DEAD_PID, startedAt: new Date().toISOString(), attempts: 1 }),
    );
    requestCancel('t1', 'work');
    const log: string[] = [];
    expect(() =>
      tick((m) => log.push(m), {
        prWatches: () => {
          throw new Error("ENOENT: no such file or directory, rmdir 'acme_web.json.lock'");
        },
        spawnRunner: () => {
          throw new Error('no runner may start');
        },
      }),
    ).not.toThrow();
    expect(log).toContain("pr watches: ENOENT: no such file or directory, rmdir 'acme_web.json.lock'");
    expect(fs.existsSync(path.join(laneDirs('work').done, 't1'))).toBe(true);
  });
});
