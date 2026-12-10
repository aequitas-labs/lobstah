import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  appendStatus,
  claimNext,
  enqueue,
  ensureLayout,
  laneDirs,
  mergeEvidence,
  prRecordFile,
  readReleasedRevisions,
  signOnTrap,
} from '@lobstah/core';
import type { Lane } from '@lobstah/core';
import { applyCull, planCull } from '../src/cull.js';
import type { WorktreeVerdict } from '../src/cull.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const DAY = 86_400_000;
let root: string;
let home: string;
let repo: string;
let origin: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const wtOf = (id: string) => path.join(home, 'worktrees', id);
const refExists = (ref: string) => {
  try { git(repo, 'rev-parse', '--verify', '-q', ref); return true; } catch { return false; }
};

function commit(dir: string, message: string): string {
  fs.writeFileSync(path.join(dir, `${message.replace(/\W+/g, '-')}.txt`), message);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

function squashMergeAndDeleteBranch(branch: string): void {
  git(repo, 'push', '-q', 'origin', '--delete', branch);
  git(repo, 'fetch', '-q', '--prune', 'origin');
}

function prRecord(n: number, state: 'OPEN' | 'MERGED' | 'CLOSED', headSha: string, headRefName: string, dispatches: string[] = []): string {
  const key = `pr:o/r#${n}`;
  fs.mkdirSync(path.dirname(prRecordFile(key)), { recursive: true });
  fs.writeFileSync(prRecordFile(key), JSON.stringify({
    key, repo: 'o/r', url: `https://github.com/o/r/pull/${n}`, number: n, state, draft: false, reviewDecision: '', mergeStateStatus: 'UNKNOWN',
    headSha, headRefName, observedHeadShas: [headSha], checks: { total: 0, passed: 0, failed: 0, pending: 0 }, dispatches, standingSince: {},
    observedAt: new Date().toISOString(),
  }));
  return `https://github.com/o/r/pull/${n}`;
}

function stowedTrapWorktree(id: string, branch: string): string {
  const wt = wtOf(id);
  git(repo, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/main');
  fs.writeFileSync(path.join(wt, '.lobstah-trap'), JSON.stringify({ trapId: id, createdBy: 'soak' }));
  const head = commit(wt, `work on ${branch}`);
  git(wt, 'push', '-q', '-u', 'origin', branch);
  return head;
}

function finishedDispatch(id: string, lane: Lane, fields: { pushed?: boolean; prUrl?: string; verb?: 'done' | 'failed' } = {}): string {
  const wt = wtOf(id);
  git(repo, 'worktree', 'add', '-q', '-b', `lobstah/${id}`, wt, 'origin/main');
  enqueue({ id, repo: 'r', brief: 'b' }, lane);
  expect(claimNext(lane)).toBe(id);
  fs.writeFileSync(path.join(laneDirs(lane).active, id, 'worktree.json'), JSON.stringify({ path: wt }));
  mergeEvidence(id, lane, {
    worktree: wt,
    branch: `lobstah/${id}`,
    ...(fields.pushed ? { pushes: [{ branch: `lobstah/${id}`, at: new Date().toISOString() }] } : {}),
    ...(fields.prUrl ? { prUrl: fields.prUrl } : {}),
  });
  appendStatus(id, lane, fields.verb ?? 'done', 'finished');
  fs.renameSync(path.join(laneDirs(lane).active, id), path.join(laneDirs(lane).done, id));
  return wt;
}

function plan(now = Date.now() + DAY): { items: ReturnType<typeof planCull>; verdicts: WorktreeVerdict[] } {
  const verdicts: WorktreeVerdict[] = [];
  const items = planCull(0, now, { measure: false, keepOpenPrs: true, verdicts });
  return { items, verdicts };
}

const verdictOf = (verdicts: WorktreeVerdict[], id: string) => verdicts.find((v) => v.id === id);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-released-'));
  home = path.join(root, 'home');
  fs.mkdirSync(home);
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  origin = path.join(root, 'origin.git');
  repo = path.join(root, 'clone');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, repo);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(home, 'config.toml'), `[repos.r]\npath = ${JSON.stringify(repo)}\ntrunk = "main"\n`);
});
afterEach(() => {
  removeTempDir(root);
  delete process.env.LOBSTAH_HOME;
});

describe('worktrees of squash-merged PRs', () => {
  it('frees a stowed trap worktree whose squash-merged PR branch was deleted, keeping its head under a released ref', () => {
    const head = stowedTrapWorktree('soak-merged', 'feature');
    prRecord(1, 'MERGED', head, 'feature');
    squashMergeAndDeleteBranch('feature');

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'soak-merged')).toEqual({ id: 'soak-merged', outcome: 'freed', reason: 'merged-pr-head' });
    expect(applyCull(items).map((i) => i.id)).toContain('soak-merged');
    expect(fs.existsSync(wtOf('soak-merged'))).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/lobstah/released/soak-merged')).toBe(head);
    expect(git(repo, 'branch', '--list', 'feature')).toContain('feature');
  });

  it('keeps a trap worktree with commits past its merged PR head as unpushed work', () => {
    const head = stowedTrapWorktree('soak-ahead', 'feature');
    prRecord(1, 'MERGED', head, 'feature');
    squashMergeAndDeleteBranch('feature');
    commit(wtOf('soak-ahead'), 'local follow-up');

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'soak-ahead')).toEqual({ id: 'soak-ahead', outcome: 'kept', reason: 'unpushed-work' });
    expect(items.some((i) => i.id === 'soak-ahead')).toBe(false);
    expect(refExists('refs/lobstah/released/soak-ahead')).toBe(false);
  });

  it('never touches a live trap, even at a merged PR head', () => {
    const head = stowedTrapWorktree('soak-live', 'feature');
    prRecord(1, 'MERGED', head, 'feature');
    squashMergeAndDeleteBranch('feature');
    expect('ok' in signOnTrap({ worktree: wtOf('soak-live'), cwd: wtOf('soak-live'), repo: 'r', harness: 'claude', sessionId: 's', ttlMs: 3_600_000 })).toBe(true);

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'soak-live')).toEqual({ id: 'soak-live', outcome: 'kept', reason: 'live-trap' });
    expect(items.some((i) => i.id === 'soak-live')).toBe(false);
    applyCull([{ kind: 'worktree', id: 'soak-live', target: wtOf('soak-live'), ageDays: 1, bytes: 0 }]);
    expect(fs.existsSync(wtOf('soak-live'))).toBe(true);
    expect(refExists('refs/lobstah/released/soak-live')).toBe(false);
  });
});

describe('worktrees of finished chores', () => {
  it('frees a done chore that pushed nothing and keeps its local merge commit under a released ref', () => {
    const wt = finishedDispatch('chore-local', 'chore');
    const localMerge = commit(wt, 'merge origin/main locally');

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'chore-local')).toEqual({ id: 'chore-local', outcome: 'freed', reason: 'chore-no-push' });
    applyCull(items);
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/lobstah/released/chore-local')).toBe(localMerge);
  });

  it('frees a done chore whose PR merged even with a local commit past the PR head', () => {
    const wt = finishedDispatch('chore-merged', 'chore', { pushed: true, prUrl: 'https://github.com/o/r/pull/2' });
    const pushed = commit(wt, 'repair the check');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/lobstah/chore-merged');
    prRecord(2, 'MERGED', pushed, 'lobstah/chore-merged', ['chore-merged']);
    const localMerge = commit(wt, 'merge origin/main locally');
    squashMergeAndDeleteBranch('lobstah/chore-merged');

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'chore-merged')).toEqual({ id: 'chore-merged', outcome: 'freed', reason: 'chore-pr-merged' });
    applyCull(items);
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/lobstah/released/chore-merged')).toBe(localMerge);
  });

  it('keeps a failed chore whose PR merged when it left a local merge commit past the PR head', () => {
    const wt = finishedDispatch('chore-failed', 'chore', { pushed: true, prUrl: 'https://github.com/o/r/pull/4', verb: 'failed' });
    const pushed = commit(wt, 'repair attempt');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/lobstah/chore-failed');
    prRecord(4, 'MERGED', pushed, 'lobstah/chore-failed', ['chore-failed']);
    commit(wt, 'merge origin/main locally');

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'chore-failed')).toEqual({ id: 'chore-failed', outcome: 'kept', reason: 'unpushed-work' });
    expect(items.some((i) => i.id === 'chore-failed')).toBe(false);
  });

  it('keeps a work dispatch whose PR merged when it has a local commit past the PR head', () => {
    const wt = finishedDispatch('work-ahead', 'work', { pushed: true, prUrl: 'https://github.com/o/r/pull/3' });
    const pushed = commit(wt, 'feature work');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/lobstah/work-ahead');
    prRecord(3, 'MERGED', pushed, 'lobstah/work-ahead', ['work-ahead']);
    commit(wt, 'unpublished follow-up');
    squashMergeAndDeleteBranch('lobstah/work-ahead');

    const { items, verdicts } = plan();
    expect(verdictOf(verdicts, 'work-ahead')).toEqual({ id: 'work-ahead', outcome: 'kept', reason: 'unpushed-work' });
    expect(items.some((i) => i.id === 'work-ahead')).toBe(false);
  });
});

describe('released refs', () => {
  it('expire after releasedRefDays and are deleted by the cleanup pass', () => {
    fs.appendFileSync(path.join(home, 'config.toml'), '[cull]\nreleasedRefDays = 14\n');
    const wt = finishedDispatch('chore-expiring', 'chore');
    commit(wt, 'local only');
    const releasedAt = Date.now() + DAY;
    applyCull(plan(releasedAt).items);
    expect(refExists('refs/lobstah/released/chore-expiring')).toBe(true);

    expect(plan(releasedAt + 13 * DAY).items.some((i) => i.kind === 'released-ref')).toBe(false);
    const expired = plan(releasedAt + 15 * DAY).items.filter((i) => i.kind === 'released-ref');
    expect(expired).toEqual([expect.objectContaining({ id: 'chore-expiring', target: 'refs/lobstah/released/chore-expiring' })]);
    applyCull(expired);
    expect(refExists('refs/lobstah/released/chore-expiring')).toBe(false);
    expect(readReleasedRevisions()).toEqual([]);
  });
});
