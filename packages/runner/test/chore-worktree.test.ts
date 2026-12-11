import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { appendStatus, claimNext, complete, enqueue, ensureLayout, laneDirs, listNotices, mergeEvidence, prRecordFile, readEvidence, readReleasedRevisions, readStatusLog, storedDescriptor } from '@lobstah/core';
import type { Descriptor, NormalizedEvent } from '@lobstah/core';
import { AsyncQueue } from '@lobstah/adapters';
import type { Adapter } from '@lobstah/adapters';
import { choreWorktreesAwaitingRelease, releaseAwaitingChoreWorktrees, releaseChoreWorktree, worktreePath } from '@lobstah/worktree';
import type { WorkingDirectoryLister } from '@lobstah/worktree';
import { main } from '../src/run.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const noProcesses: WorkingDirectoryLister = async () => [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-chore-worktree-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  repo = path.join(home, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const origin = path.join(home, 'origin.git');
  git(home, 'clone', '-q', '--bare', repo, origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  fs.writeFileSync(path.join(home, 'config.toml'), `[repos.r]\npath = ${JSON.stringify(repo)}\ntrunk = "main"\n[limits]\npushEarly = false\ndraftPr = false\ncheckpointOnStop = false\n`);
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

function chore(id: string, fields: Partial<Descriptor> = {}): string {
  enqueue({ id, repo: 'r', brief: 'chore', ...fields }, 'chore');
  expect(claimNext('chore')).toBe(id);
  const dir = path.join(laneDirs('chore').active, id);
  const wt = worktreePath(id);
  git(repo, 'worktree', 'add', '-q', '--no-track', '-b', `lobstah/${id}`, wt, 'origin/main');
  fs.writeFileSync(path.join(dir, 'worktree.json'), JSON.stringify({ path: wt }));
  return dir;
}

function review(id: string): string {
  return chore(id, { brief: 'review this PR', readOnly: true });
}

function finish(id: string, verb: 'done' | 'failed' = 'done'): void {
  appendStatus(id, 'chore', verb);
  complete(id, 'chore');
}

function repairOnPrBranch(id: string, fields: Partial<Descriptor> = {}): string {
  chore(id, { brief: 'fix the failing check', pr: { url: 'https://github.com/o/r/pull/1', headRefName: 'feature' }, ...fields });
  const wt = worktreePath(id);
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'fix the check');
  return wt;
}

function finishedPr(n: number, state: 'OPEN' | 'MERGED' | 'CLOSED'): void {
  const key = `pr:o/r#${n}`;
  fs.mkdirSync(path.dirname(prRecordFile(key)), { recursive: true });
  fs.writeFileSync(prRecordFile(key), JSON.stringify({
    key, repo: 'o/r', url: `https://github.com/o/r/pull/${n}`, number: n, state, draft: false, reviewDecision: '', mergeStateStatus: 'UNKNOWN',
    headSha: 'x', headRefName: 'feature', checks: { total: 0, passed: 0, failed: 0, pending: 0 }, dispatches: [], standingSince: {}, observedAt: new Date().toISOString(),
  }));
}

const keptNotices = (id: string) => listNotices(50).filter((n) => n.kind === 'chore-worktree-kept' && n.refId === id);

function terminalAdapter(verb: 'done' | 'failed'): Adapter {
  return {
    name: 'claude',
    async start(opts) {
      const events = new AsyncQueue<NormalizedEvent>();
      const at = new Date().toISOString();
      events.push({ at, type: 'session', data: { sessionId: 'review-session' } });
      const report = path.join(laneDirs('chore').state, opts.id, 'report.md');
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, 'Review findings');
      appendStatus(opts.id, 'chore', verb, 'review finished');
      events.push({ at, type: 'turn-end', data: { subtype: 'success' } });
      events.close();
      return { events, send() {}, end() {}, kill() {}, done: Promise.resolve({ sessionId: 'review-session' }) };
    },
  };
}

describe('chore worktree release on finish', () => {
  it.each(['done', 'failed'] as const)('removes a clean %s review checkout and preserves its report, records and branch', async (verb) => {
    const dir = review('review1');
    await main(dir, 'chore', { loadAdapter: () => terminalAdapter(verb) });
    expect(fs.existsSync(worktreePath('review1'))).toBe(false);
    expect(fs.existsSync(path.join(laneDirs('chore').done, 'review1'))).toBe(true);
    expect(storedDescriptor('review1', 'chore')?.readOnly).toBe(true);
    expect(readStatusLog('review1', 'chore').at(-1)?.verb).toBe(verb);
    expect(fs.readFileSync(path.join(laneDirs('chore').state, 'review1', 'report.md'), 'utf8')).toBe('Review findings');
    expect(git(repo, 'branch', '--list', 'lobstah/review1')).toContain('lobstah/review1');
  });

  describe.each(['rebase', 'repair'] as const)('%s chore runner cleanup', (kind) => {
    const descriptor: Partial<Descriptor> = kind === 'repair'
      ? { systemRepair: {} }
      : { brief: 'Bring the PR branch up to date with its base' };

    it('releases a completed and pushed checkout while keeping its branch', async () => {
      const id = `${kind}1`;
      const wt = repairOnPrBranch(id, descriptor);
      git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
      const head = git(wt, 'rev-parse', 'HEAD');
      await main(path.join(laneDirs('chore').active, id), 'chore', {
        loadAdapter: () => terminalAdapter('done'),
        collectEvidence: async () => ({}),
        prState: () => 'OPEN',
      });
      expect(fs.existsSync(wt)).toBe(false);
      expect(readEvidence(id, 'chore').worktreeFreed).toBeDefined();
      expect(git(repo, 'rev-parse', `refs/heads/lobstah/${id}`)).toBe(head);
      expect(git(repo, 'rev-parse', 'refs/remotes/origin/feature')).toBe(head);
    });

    it.each(['done', 'failed'] as const)('preserves unpublished commits after a rejected push when reported %s', async (verb) => {
      const id = `${kind}1`;
      const wt = repairOnPrBranch(id, descriptor);
      const head = git(wt, 'rev-parse', 'HEAD');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'remote work');
      git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
      expect(() => git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/feature')).toThrow();
      await main(path.join(laneDirs('chore').active, id), 'chore', {
        loadAdapter: () => terminalAdapter(verb),
        collectEvidence: async () => ({}),
        prState: () => 'OPEN',
      });
      expect(fs.existsSync(wt)).toBe(verb === 'failed');
      if (verb === 'done') {
        expect(readEvidence(id, 'chore').worktreeFreed).toBeDefined();
        expect(git(repo, 'rev-parse', `refs/lobstah/released/${id}`)).toBe(head);
      } else expect(readEvidence(id, 'chore').worktreeFreed).toBeUndefined();
      expect(git(repo, 'rev-parse', `refs/heads/lobstah/${id}`)).toBe(head);
      expect(readStatusLog(id, 'chore').at(-1)?.verb).toBe(verb);
    });
  });

  it('removes a repair chore whose commit is on the PR branch and records it', async () => {
    const wt = repairOnPrBranch('repair1');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    finish('repair1');
    expect(await releaseChoreWorktree('repair1', 'chore', () => {}, noProcesses)).toEqual({ outcome: 'removed' });
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain(wt);
    expect(readEvidence('repair1', 'chore').worktreeFreed).toBeDefined();
    expect(listNotices(50).some((n) => n.kind === 'worktree-released' && n.refId === 'repair1')).toBe(true);
    expect(git(repo, 'branch', '--list', 'lobstah/repair1')).toContain('lobstah/repair1');
  });

  it('releases a done chore that pushed nothing and keeps its local commit under a released ref', async () => {
    const wt = repairOnPrBranch('repair1');
    const localMerge = git(wt, 'rev-parse', 'HEAD');
    git(wt, 'push', '-q', 'origin', 'origin/main:refs/heads/feature');
    finish('repair1');
    expect(await releaseChoreWorktree('repair1', 'chore', () => {}, noProcesses)).toEqual({ outcome: 'removed' });
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/lobstah/released/repair1')).toBe(localMerge);
    expect(readReleasedRevisions()).toEqual([expect.objectContaining({ worktree: 'repair1', ref: 'refs/lobstah/released/repair1', head: localMerge })]);
    expect(git(repo, 'branch', '--list', 'lobstah/repair1')).toContain('lobstah/repair1');
  });

  it('releases a done chore whose PR merged and whose branch is gone, keeping its local merge commit', async () => {
    const wt = repairOnPrBranch('repair1');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'local merge of main');
    const localMerge = git(wt, 'rev-parse', 'HEAD');
    git(repo, 'push', '-q', 'origin', '--delete', 'feature');
    mergeEvidence('repair1', 'chore', { pushes: [{ branch: 'feature', at: new Date().toISOString() }] });
    finishedPr(1, 'MERGED');
    finish('repair1');
    expect(await releaseChoreWorktree('repair1', 'chore', () => {}, noProcesses)).toEqual({ outcome: 'removed' });
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/lobstah/released/repair1')).toBe(localMerge);
  });

  it('keeps a done chore that pushed to an open PR but left a commit off the PR branch, and tells the helm once', async () => {
    const wt = repairOnPrBranch('repair1');
    git(wt, 'push', '-q', 'origin', 'origin/main:refs/heads/feature');
    mergeEvidence('repair1', 'chore', { pushes: [{ branch: 'feature', at: new Date().toISOString() }] });
    finishedPr(1, 'OPEN');
    finish('repair1');
    const result = await releaseChoreWorktree('repair1', 'chore', () => {}, noProcesses);
    expect(result.outcome).toBe('kept');
    expect(result.outcome === 'kept' && result.reason).toMatch(/is not on origin\/feature/);
    await releaseChoreWorktree('repair1', 'chore', () => {}, noProcesses);
    expect(fs.existsSync(wt)).toBe(true);
    expect(keptNotices('repair1')).toHaveLength(1);
    expect(keptNotices('repair1')[0]!.text).toContain('is not on origin/feature');
  });

  it('keeps a dirty chore checkout and names why', async () => {
    const wt = repairOnPrBranch('repair1');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    fs.writeFileSync(path.join(wt, 'unsaved.txt'), 'unsaved work');
    finish('repair1');
    expect(await releaseChoreWorktree('repair1', 'chore', () => {}, noProcesses)).toEqual({ outcome: 'kept', reason: 'it has uncommitted or untracked changes' });
    expect(fs.existsSync(wt)).toBe(true);
    expect(keptNotices('repair1')).toHaveLength(1);
  });

  it('waits while a process runs inside the checkout, then removes it on a later pass', async () => {
    const wt = repairOnPrBranch('repair1');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    finish('repair1');
    const busy: WorkingDirectoryLister = async () => [fs.realpathSync(wt)];
    expect((await releaseChoreWorktree('repair1', 'chore', () => {}, busy)).outcome).toBe('retry');
    expect(fs.existsSync(wt)).toBe(true);
    expect(choreWorktreesAwaitingRelease()).toEqual(['repair1']);
    expect(keptNotices('repair1')).toHaveLength(0);
    await releaseAwaitingChoreWorktrees(() => {}, busy);
    expect(choreWorktreesAwaitingRelease()).toEqual(['repair1']);
    await releaseAwaitingChoreWorktrees(() => {}, noProcesses);
    expect(fs.existsSync(wt)).toBe(false);
    expect(choreWorktreesAwaitingRelease()).toEqual([]);
  });

  it('removes a chore without a PR branch once its commits are on a remote', async () => {
    chore('rebase1');
    finish('rebase1');
    expect((await releaseChoreWorktree('rebase1', 'chore', () => {}, noProcesses)).outcome).toBe('removed');
  });

  it('leaves a failed chore that is not a review to the person', async () => {
    chore('rebase1');
    finish('rebase1', 'failed');
    expect(await releaseChoreWorktree('rebase1', 'chore', () => {}, noProcesses)).toEqual({ outcome: 'out-of-scope' });
    expect(fs.existsSync(worktreePath('rebase1'))).toBe(true);
  });

  it.each(['dirty', 'unpushed'] as const)('keeps a %s review and logs why', async (kind) => {
    review('review1');
    if (kind === 'dirty') fs.writeFileSync(path.join(worktreePath('review1'), 'findings.txt'), 'unsaved work');
    else git(worktreePath('review1'), 'commit', '-q', '--allow-empty', '-m', 'local work');
    finish('review1', 'failed');
    const logs: string[] = [];
    expect((await releaseChoreWorktree('review1', 'chore', (m) => logs.push(m), noProcesses)).outcome).toBe('kept');
    expect(fs.existsSync(worktreePath('review1'))).toBe(true);
    expect(logs.join('\n')).toMatch(kind === 'dirty' ? /uncommitted or untracked/ : /1 commit\(s\) are on no remote branch/);
  });

  it('keeps the checkout while a queued follow-up may reuse it', async () => {
    review('review1');
    finish('review1');
    enqueue({ id: 'followup', repo: 'r', brief: 'continue', followUp: 'review1' }, 'chore');
    const logs: string[] = [];
    expect(await releaseChoreWorktree('review1', 'chore', (m) => logs.push(m), noProcesses)).toEqual({ outcome: 'out-of-scope' });
    expect(logs.join('\n')).toContain('in use by followup');
    expect(fs.existsSync(worktreePath('review1'))).toBe(true);
  });

  it('keeps a chore that ran in a shared checkout', async () => {
    const dir = review('review1');
    fs.writeFileSync(path.join(dir, 'worktree.json'), JSON.stringify({ path: repo, of: 'origin' }));
    finish('review1');
    const logs: string[] = [];
    expect(await releaseChoreWorktree('review1', 'chore', (m) => logs.push(m), noProcesses)).toEqual({ outcome: 'out-of-scope' });
    expect(logs.join('\n')).toContain('shared or externally managed');
    expect(fs.existsSync(repo)).toBe(true);
    expect(keptNotices('review1')).toHaveLength(0);
  });
});
