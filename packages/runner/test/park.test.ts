import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendStatus,
  claimNext,
  enqueue,
  ensureLayout,
  laneDirs,
  readEvidence,
  readStatusLog,
  readWorktreeLock,
  isParked,
  questionPark,
  slotUsage,
  sendMessage,
  unhandled,
} from '@lobstah/core';
import type { NormalizedEvent } from '@lobstah/core';
import { AsyncQueue } from '@lobstah/adapters';
import type { Adapter, AdapterRun, AdapterStartOpts } from '@lobstah/adapters';
import { worktreePath } from '@lobstah/worktree';
import { main } from '../src/run.js';
import type { RunnerDeps } from '../src/run.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-park-test-'));
  process.env.LOBSTAH_HOME = home;
  for (const k of ['LOBSTAH_RESUME', 'LOBSTAH_NUDGE', 'LOBSTAH_WAKE', 'LOBSTAH_ATTEMPTS']) delete process.env[k];
  ensureLayout();
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    `[repos.r]\npath = ${JSON.stringify(path.join(home, 'repo'))}\ntrunk = "main"\n\n` +
      `[limits]\npushEarly = false\ndraftPr = false\ncheckpointOnStop = false\nexitGraceSecs = 2\n`,
  );
});
afterEach(() => {
  for (const k of ['LOBSTAH_RESUME', 'LOBSTAH_NUDGE', 'LOBSTAH_WAKE', 'LOBSTAH_ATTEMPTS']) delete process.env[k];
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const at = () => new Date().toISOString();
const verbs = (id: string) => readStatusLog(id, 'work').map((e) => e.verb);

function harness(turn: (id: string) => void) {
  const calls = { end: 0, kill: 0, starts: [] as AdapterStartOpts[] };
  const adapter: Adapter = {
    name: 'claude',
    async start(s: AdapterStartOpts): Promise<AdapterRun> {
      calls.starts.push(s);
      const events = new AsyncQueue<NormalizedEvent>();
      let resolveDone!: (v: { sessionId?: string; error?: string }) => void;
      const done = new Promise<{ sessionId?: string; error?: string }>((r) => (resolveDone = r));
      const close = () => {
        events.close();
        resolveDone({ sessionId: 'sess' });
      };
      setTimeout(() => {
        events.push({ at: at(), type: 'session', data: { sessionId: 'sess' } });
        events.push({ at: at(), type: 'tool-start', data: { name: 'Bash' } });
        turn(s.id);
        events.push({ at: at(), type: 'turn-end', data: { subtype: 'success' } });
      }, 0);
      return {
        events,
        send: () => {},
        end: () => {
          calls.end++;
          close();
        },
        kill: () => {
          calls.kill++;
          close();
        },
        done,
      };
    },
  };
  return { adapter, calls };
}

function deps(adapter: Adapter, reaps: { n: number }): Partial<RunnerDeps> {
  return {
    loadAdapter: () => adapter,
    allocate: async (_repo, id) => {
      fs.mkdirSync(path.join(worktreePath(id), '.git'), { recursive: true });
      return worktreePath(id);
    },
    collectEvidence: async () => ({ branch: 'lobstah/x', commits: [] }),
    reap: async () => {
      reaps.n++;
      return 0;
    },
  };
}

describe('a paused headless dispatch parks without a harness', () => {
  it('keeps a review pending after its harness exits and resumes the original dispatch on feedback', async () => {
    enqueue({ id: 'review', repo: 'r', brief: 'Write the plan' });
    claimNext('work');
    const dir = path.join(laneDirs('work').active, 'review');
    const adapter: Adapter = {
      name: 'claude',
      start: async s => ({
        events: (async function* (): AsyncGenerator<NormalizedEvent> {
          yield { at: at(), type: 'session', data: { sessionId: 'sess' } };
          const file = path.join(s.cwd, '.ume', 'next.json');
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, JSON.stringify({ park: { artifacts: ['plan'], session: 'sess' } }));
          yield { at: at(), type: 'turn-end', data: { subtype: 'success' } };
          fs.writeFileSync(file, JSON.stringify({ park: null }));
        })(),
        done: Promise.resolve({ sessionId: 'sess' }),
        send: () => {}, end: () => {}, kill: () => {},
      }),
    };
    await main(dir, 'work', deps(adapter, { n: 0 }));
    expect(readStatusLog('review', 'work').at(-1)).toMatchObject({ verb: 'paused', waitingOn: 'review' });
    expect(fs.existsSync(dir)).toBe(true);
    expect(isParked('review', 'work')).toBe(true);
    sendMessage('review', 'work', 'Review received');
    process.env.LOBSTAH_RESUME = 'sess';
    process.env.LOBSTAH_WAKE = 'review feedback arrived';
    const resumed = harness(id => appendStatus(id, 'work', 'done', 'Review addressed'));
    await main(dir, 'work', deps(resumed.adapter, { n: 0 }));
    expect(resumed.calls.starts[0]?.resumeSession).toBe('sess');
    expect(resumed.calls.starts[0]?.prompt).toContain('Review received');
    expect(readStatusLog('review', 'work').at(-1)?.verb).toBe('done');
    expect(fs.existsSync(path.join(laneDirs('work').done, 'review'))).toBe(true);
  });

  it('parks an unanswered question without failing, frees its slot, and resumes its session with a late answer', async () => {
    fs.appendFileSync(path.join(home, 'config.toml'), 'questionWaitSecs = 0\n');
    enqueue({ id: 'question', repo: 'r', brief: 'Do the thing' });
    claimNext('work');
    const dir = path.join(laneDirs('work').active, 'question');
    const first = harness((id) => appendStatus(id, 'work', 'needs-decision', 'Which option?'));
    const reaps = { n: 0 };
    await main(dir, 'work', deps(first.adapter, reaps));
    expect(readStatusLog('question', 'work').at(-1)?.verb).toBe('needs-decision');
    expect(questionPark('question', 'work')?.note).toContain('no answer');
    expect(isParked('question', 'work')).toBe(true);
    expect(slotUsage('work')).toEqual({ headless: 0, traps: 0, parked: 1 });
    expect(readEvidence('question', 'work').sessionId).toBe('sess');
    sendMessage('question', 'work', 'Use the late answer', 'glass');
    process.env.LOBSTAH_RESUME = 'sess'; process.env.LOBSTAH_WAKE = 'operator answer arrived';
    const second = harness((id) => appendStatus(id, 'work', 'done', 'Finished'));
    await main(dir, 'work', deps(second.adapter, reaps));
    expect(second.calls.starts[0]?.resumeSession).toBe('sess');
    expect(second.calls.starts[0]?.prompt).toContain('Use the late answer');
    expect(fs.existsSync(path.join(laneDirs('work').done, 'question'))).toBe(true);
  });
  it('pause, then wake on a message: the same session resumes with the message, and done finishes it', async () => {
    enqueue({ id: 'p1', repo: 'r', brief: 'do the thing' });
    expect(claimNext('work')).toBe('p1');
    const dir = path.join(laneDirs('work').active, 'p1');

    const first = harness((id) => appendStatus(id, 'work', 'paused', 'waiting on review', undefined, { waitingOn: 'review' }));
    const reaps = { n: 0 };
    await main(dir, 'work', deps(first.adapter, reaps));
    expect(verbs('p1')).toEqual(['working', 'paused']);
    expect(first.calls.end).toBe(1);
    expect(first.calls.kill).toBe(0);
    expect(reaps.n).toBe(1);
    expect(fs.existsSync(dir)).toBe(true);
    expect(fs.existsSync(path.join(laneDirs('work').done, 'p1'))).toBe(false);
    expect(readWorktreeLock(worktreePath('p1'))?.id).toBe('p1');
    expect(readEvidence('p1', 'work').sessionId).toBe('sess');

    sendMessage('p1', 'work', 'approved: merge when green');
    process.env.LOBSTAH_RESUME = 'sess';
    process.env.LOBSTAH_WAKE = '1 operator message(s) arrived';
    const second = harness((id) => appendStatus(id, 'work', 'done', 'finished'));
    await main(dir, 'work', deps(second.adapter, { n: 0 }));
    const start = second.calls.starts[0]!;
    expect(start.resumeSession).toBe('sess');
    expect(start.prompt).toContain('You were paused and this dispatch was parked. The wait ended: 1 operator message(s) arrived.');
    expect(start.prompt).toContain('approved: merge when green');
    expect(unhandled('p1', 'work')).toEqual([]);
    const log = readStatusLog('p1', 'work');
    expect(log.map((e) => e.verb)).toEqual(['working', 'paused', 'working', 'done']);
    expect(log[2]?.note).toContain('woke from pause: 1 operator message(s) arrived');
    expect(fs.existsSync(path.join(laneDirs('work').done, 'p1'))).toBe(true);
    expect(readWorktreeLock(worktreePath('p1'))).toBeUndefined();
  }, 15_000);
});
