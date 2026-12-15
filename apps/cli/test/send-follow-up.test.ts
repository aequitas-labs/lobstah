import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  answeredAt, appendStatus, claimNext, complete, ensureLayout, laneDirs, queuedDescriptor,
  storedDescriptor, readExpectation, takeHelm, standingQuestion, readMessageMeta, unhandled, unhandledTrapMessages, mergeEvidence, acknowledge, enqueue,
} from '@lobstah/core';
import { pendingNotifications } from '@lobstah/supervisor';
import { removeTempDir } from '../../../test/temp-dir.js';
import { buildTendReport } from '../src/tend.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-send-follow-up-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function lobstah(...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, LOBSTAH_HOME: home };
  delete env.CLAUDE_CODE_SESSION_ID;
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, timeout: 10_000 });
}

function dispatch(id: string, followUp?: string) {
  const res = lobstah('dispatch', '--repo', 'r', '--id', id, '--brief-text', 'work', ...(followUp ? ['--follow-up', followUp] : []));
  expect(res.status, res.stdout).toBe(0);
}

function finish(id: string) {
  expect(claimNext('work')).toBe(id);
  appendStatus(id, 'work', 'done', 'finished');
  complete(id, 'work');
}

function startedId(stdout: string): string {
  const id = /started: follow-up ([0-9a-f-]+) of/.exec(stdout)?.[1];
  expect(id, stdout).toBeDefined();
  return id!;
}

describe('send wakes a finished dispatch', () => {
  it.each(['active', 'done'] as const)('wakes failed work in %s even while its runner is still alive', (bucket) => {
    dispatch(A);
    expect(claimNext('work')).toBe(A);
    fs.writeFileSync(path.join(laneDirs('work').active, A, 'runner.json'), JSON.stringify({ pid: process.pid }));
    appendStatus(A, 'work', 'failed', 'worker ended');
    if (bucket === 'done') complete(A, 'work');
    const sent = lobstah('send', A, 'resume the work');
    expect(sent.status, sent.stdout + sent.stderr).toBe(0);
    const next = startedId(sent.stdout);
    expect(queuedDescriptor(next, 'work')).toMatchObject({ followUp: A, sessionMode: 'continue' });
    expect(readExpectation(A)).toBeUndefined();
    expect(readExpectation(next)?.line).toBe('resume the work');
    expect(unhandled(A, 'work')).toHaveLength(0);
  });

  it('refuses a stranded unfinished worker without leaving a send behind', () => {
    dispatch(A);
    expect(claimNext('work')).toBe(A);
    const sent = lobstah('send', A, 'resume');
    expect(sent.status).not.toBe(0);
    expect(sent.stdout).toContain('wait for reconciliation');
    expect(readExpectation(A)).toBeUndefined();
    expect(unhandled(A, 'work')).toHaveLength(0);
  });

  it('delivers to a live runner, then to queued work, without creating a dispatch', () => {
    dispatch(A);
    expect(claimNext('work')).toBe(A);
    fs.writeFileSync(path.join(laneDirs('work').active, A, 'runner.json'), JSON.stringify({ pid: process.pid }));
    const active = lobstah('send', A, 'steer');
    expect(active.status, active.stdout).toBe(0);
    expect(active.stdout).toContain(`delivered: inbox of ${A}`);
    expect(unhandled(A, 'work')[0]?.text).toContain('steer');

    dispatch(B, A);
    fs.rmSync(path.join(laneDirs('work').active, A, 'runner.json'));
    const queued = lobstah('send', A, 'next');
    expect(queued.status, queued.stdout).toBe(0);
    expect(queued.stdout).toContain(`delivered: inbox of ${B} (queued)`);
    expect(unhandled(B, 'work')[0]?.text).toContain('next');
  });

  it('follows the newest finished chain member, carries the brief and attachments, and reuses the queued follow-up', () => {
    dispatch(A);
    finish(A);
    expect(lobstah('status', A).stdout).toContain(`lobstah send ${A} "<instruction>"`);
    expect(lobstah('catch', A).stdout).toContain(`lobstah send ${A} "<instruction>"`);
    dispatch(B, A);
    finish(B);
    const file = path.join(home, 'note.txt');
    fs.writeFileSync(file, 'evidence');
    const first = lobstah('send', A, 'continue', '--attach', file);
    expect(first.status, first.stdout).toBe(0);
    const next = startedId(first.stdout);
    const descriptor = queuedDescriptor(next, 'work')!;
    expect(descriptor.followUp).toBe(B);
    expect(descriptor.brief).toBe(`Follow-up instruction from terminal on dispatch ${B}:\ncontinue`);
    expect(descriptor.attachments?.some((a) => a.name === 'note.txt')).toBe(true);
    expect(descriptor.harnessExplicit).not.toBe(true);
    expect(descriptor.model).toBeUndefined();
    const second = lobstah('send', A, 'one more');
    expect(second.stdout).toContain(`delivered: inbox of ${next} (queued)`);
    expect(second.stdout).toContain(`joined: follow-up ${next} of ${A}`);
    expect(unhandled(next, 'work')[0]?.text).toContain('one more');
    expect(unhandled(next, 'work')).toHaveLength(1);
    expect(storedDescriptor(next, 'work')).toBeDefined();
  });

  it('keeps a signed-on trap sticky, and falls back to a headless worker when it is gone', () => {
    dispatch(A);
    finish(A);
    dispatch(B); expect(claimNext('work')).toBe(B); appendStatus(B, 'work', 'working', 'unrelated work');
    const done = path.join(laneDirs('work').done, A);
    fs.writeFileSync(path.join(done, 'claim.json'), JSON.stringify({ by: 'wt:seat' }));
    fs.writeFileSync(path.join(home, 'soaking', 'seat.json'), JSON.stringify({
      trapId: 'seat', worktree: home, cwd: home, repo: 'r', harness: 'codex', sessionId: 's',
      signedOnAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), firstParkedAt: new Date().toISOString(), claimed: B,
    }));
    const sticky = lobstah('send', A, 'again');
    expect(sticky.stdout).toContain('delivery: wt:seat');
    expect(sticky.stdout).toContain('queued behind 1 running dispatch on r · wt:seat (0 ahead)');
    expect(lobstah('status', startedId(sticky.stdout)).stdout).toContain('queued behind 1 running dispatch on r · wt:seat (0 ahead)');
    expect(queuedDescriptor(startedId(sticky.stdout), 'work')?.for).toBe('wt:seat');
    expect(queuedDescriptor(startedId(sticky.stdout), 'work')?.sessionMode).toBe('continue');
    fs.rmSync(path.join(home, 'soaking', 'seat.json'));
    const queuedId = startedId(sticky.stdout);
    expect(claimNext('work')).toBe(queuedId);
    appendStatus(queuedId, 'work', 'done');
    complete(queuedId, 'work');
    const headless = lobstah('send', A, 'third');
    expect(headless.stdout).toContain('headless worker');
    expect(queuedDescriptor(startedId(headless.stdout), 'work')?.for).toBeUndefined();
  });

  it('does not address a headless continuation to its stale earlier trap receipt, and names the pool', () => {
    dispatch(A); finish(A);
    fs.writeFileSync(path.join(home, 'soaking', 'seat.json'), JSON.stringify({ trapId: 'seat', sessionId: 's', repo: 'r',
      harness: 'codex', worktree: home, cwd: home, heartbeatAt: new Date().toISOString(), claimed: B }));
    mergeEvidence(A, 'work', { deliveredTo: 'wt:seat', deliveredAt: '2026-10-01T00:00:00.000Z',
      worker: { harness: 'codex', model: null, config: { effort: null, permissionMode: null }, observedAt: '2026-10-02T00:00:00.000Z' } });
    const file = path.join(laneDirs('work').done, A, 'descriptor.json');
    fs.writeFileSync(file, JSON.stringify({ ...storedDescriptor(A, 'work'), pool: 'warm' }));
    const sent = lobstah('send', A, 'again');
    expect(sent.status, sent.stderr).toBe(0);
    const d = queuedDescriptor(startedId(sent.stdout), 'work')!;
    expect(d.for).toBeUndefined(); expect(d.pool).toBe('warm');
    expect(d.sessionMode).toBe('continue');
    expect(sent.stdout).toContain('delivery: unaddressed (pool warm)');
  });

  it('delivers to a live trap claim; dispatch chooses an explicit follow-up address', () => {
    dispatch(A);
    expect(claimNext('work')).toBe(A);
    fs.writeFileSync(path.join(laneDirs('work').active, A, 'claim.json'), JSON.stringify({ by: 'wt:seat' }));
    fs.writeFileSync(path.join(home, 'soaking', 'seat.json'), JSON.stringify({
      trapId: 'seat', worktree: home, cwd: home, repo: 'r', harness: 'codex', sessionId: 's', claimed: A,
      signedOnAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), firstParkedAt: new Date().toISOString(),
    }));
    const active = lobstah('send', A, 'steer trap');
    expect(active.stdout).toContain(`delivered: inbox of ${A}`);
    expect(unhandled(A, 'work')[0]?.text).toContain('steer trap');
    expect(lobstah('send', 'wt:seat', 'direct').status).toBe(0);
    expect(lobstah('send', 'session:s', 'alias').status).toBe(0);
    expect(unhandledTrapMessages('seat').map((message) => message.text).join(' ')).toContain('alias');
    appendStatus(A, 'work', 'done');
    complete(A, 'work');
    const sent = lobstah('dispatch', '--repo', 'r', '--follow-up', A, '--brief-text', 'next', '--for', 'wt:seat', '--harness', 'codex', '--model', 'm', '--id', B);
    expect(sent.status, sent.stdout).toBe(0);
    expect(queuedDescriptor(B, 'work')?.for).toBe('wt:seat');
    expect(queuedDescriptor(B, 'work')?.harness).toBe('codex');
    expect(queuedDescriptor(B, 'work')?.model).toBe('m');
  });

  it.each(['active', 'queue'] as const)('settles the original question after delivering its answer to a %s follow-up', (recipientBucket) => {
    dispatch(A);
    expect(claimNext('work')).toBe(A);
    fs.writeFileSync(path.join(laneDirs('work').active, A, 'claim.json'), JSON.stringify({ by: 'wt:stowed-seat', sessionId: 'old-session' }));
    const askedAt = new Date(Date.now() - 1000).toISOString();
    appendStatus(A, 'work', 'needs-decision', 'Choose?', askedAt);
    dispatch(B, A);
    if (recipientBucket === 'active') {
      expect(claimNext('work')).toBe(B);
      fs.writeFileSync(path.join(laneDirs('work').active, B, 'runner.json'), JSON.stringify({ pid: process.pid }));
    }
    expect(standingQuestion(A, 'work')).toBeDefined();
    expect(pendingNotifications(A, 'work').map((event) => event.entry.verb)).toContain('needs-decision');
    const answer = lobstah('send', A, 'choose blue');
    expect(answer.status, answer.stdout + answer.stderr).toBe(0);
    expect(answer.stdout).toContain(`delivered: inbox of ${B}`);
    expect(unhandled(B, 'work')[0]?.text).toContain('choose blue');
    expect(readExpectation(B)?.line).toBe('choose blue');
    expect(readExpectation(A)).toBeUndefined();
    const audit = unhandled(A, 'work');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.text).toContain(`Answer delivered to dispatch ${B}`);
    expect(readMessageMeta(A, 'work', audit[0]!.file)?.questionAt).toBe(askedAt);
    expect(answeredAt(A, 'work', askedAt)).toBeDefined();
    expect(standingQuestion(A, 'work')).toBeUndefined();
    expect(pendingNotifications(A, 'work')).toEqual([]);
    appendStatus(A, 'work', 'needs-decision', 'Another choice?');
    expect(standingQuestion(A, 'work')).toBeDefined();
  });

  it('turns an answer to a stranded question into a follow-up and clears the question', () => {
    dispatch(A);
    expect(claimNext('work')).toBe(A);
    const at = new Date(Date.now() - 1000).toISOString();
    appendStatus(A, 'work', 'needs-decision', 'Choose?', at);
    const answer = lobstah('send', A, 'choose blue');
    expect(answer.status, answer.stdout).toBe(0);
    expect(queuedDescriptor(startedId(answer.stdout), 'work')?.brief).toContain('choose blue');
    expect(answeredAt(A, 'work', at)).toBeDefined();
  });

  it.each([
    ['needs-decision', 'queue'], ['needs-decision', 'unclaimed'], ['needs-decision', 'runner'],
    ['blocked', 'queue'], ['blocked', 'unclaimed'], ['blocked', 'runner'],
  ] as const)('answers a live trap in %s before its %s follow-up', (verb, followUpState) => {
    enqueue({ id: A, repo: 'r', brief: 'work' });
    expect(claimNext('work')).toBe(A);
    fs.writeFileSync(path.join(laneDirs('work').active, A, 'claim.json'), JSON.stringify({ by: 'wt:seat' }));
    const at = new Date(Date.now() - 1000).toISOString();
    fs.writeFileSync(path.join(home, 'soaking', 'seat.json'), JSON.stringify({
      trapId: 'seat', worktree: home, cwd: home, repo: 'r', harness: 'codex', sessionId: 's', claimed: A,
      signedOnAt: at, heartbeatAt: new Date().toISOString(), firstParkedAt: at,
    }));
    appendStatus(A, 'work', verb, 'Choose?', at);
    enqueue({ id: B, repo: 'r', brief: 'follow-up', followUp: A });
    if (followUpState !== 'queue') {
      expect(claimNext('work')).toBe(B);
      appendStatus(B, 'work', 'working', 'No new notes', new Date(Date.now() - 3600_000).toISOString());
    }
    if (followUpState === 'runner') {
      fs.writeFileSync(path.join(laneDirs('work').active, B, 'runner.json'), JSON.stringify({ pid: process.pid }));
    }
    expect(buildTendReport().attention.some((item) => item.id === A && item.kind === 'question')).toBe(true);

    const answer = lobstah('send', A, 'choose blue');

    expect(answer.status, answer.stdout + answer.stderr).toBe(0);
    expect(answer.stdout).toContain(`delivered: inbox of ${A}`);
    const messages = unhandled(A, 'work');
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toContain('choose blue');
    expect(unhandled(B, 'work')).toHaveLength(0);
    expect(readExpectation(A)?.line).toBe('choose blue');
    expect(readExpectation(B)).toBeUndefined();
    acknowledge(A, 'work', messages[0]!.file);
    expect(answeredAt(A, 'work', at)).toBeDefined();
    for (let pass = 0; pass < 2; pass++) {
      expect(buildTendReport().attention.some((item) => item.id === A && item.kind === 'question')).toBe(false);
    }
  });

  it('clears the parent question when the live follow-up receives its answer', () => {
    enqueue({ id: A, repo: 'r', brief: 'work' });
    expect(claimNext('work')).toBe(A);
    const at = new Date(Date.now() - 1000).toISOString();
    appendStatus(A, 'work', 'needs-decision', 'Choose?', at);
    enqueue({ id: B, repo: 'r', brief: 'follow-up', followUp: A });
    expect(claimNext('work')).toBe(B);
    fs.writeFileSync(path.join(laneDirs('work').active, B, 'runner.json'), JSON.stringify({ pid: process.pid }));

    const answer = lobstah('send', A, 'choose blue');

    expect(answer.status, answer.stdout + answer.stderr).toBe(0);
    expect(unhandled(B, 'work')[0]?.text).toContain('choose blue');
    expect(readExpectation(B)?.line).toBe('choose blue');
    expect(answeredAt(A, 'work', at)).toBeDefined();
    expect(buildTendReport().attention.some((item) => item.id === A && item.kind === 'question')).toBe(false);
  });

  it('rejects removed send flags and preserves the helm gate', () => {
    dispatch(A);
    finish(A);
    for (const flags of [['--no-wake'], ['--harness', 'codex'], ['--model', 'm'], ['--for', 'wt:seat']]) {
      const rejected = lobstah('send', A, 'note', ...flags);
      expect(rejected.status).toBe(2);
      expect(rejected.stdout).toContain('unknown flag');
    }
    takeHelm({ sessionId: 'helm-session', grounds: { name: 'fleet', repos: ['r'] }, ttlMs: 60_000 });
    const refused = lobstah('send', A, 'cannot');
    expect(refused.status).not.toBe(0);
    expect(refused.stdout).toContain('helm');
    const allowed = lobstah('send', A, 'can', '--session', 'helm-session');
    expect(allowed.status, allowed.stdout).toBe(0);
    expect(queuedDescriptor(startedId(allowed.stdout), 'work')).toBeDefined();
  });

  it('rejects an unknown dispatch', () => {
    const sent = lobstah('send', A, 'hello');
    expect(sent.status).not.toBe(0);
    expect(sent.stdout).toContain(`unknown dispatch ${A}`);
  });
});
